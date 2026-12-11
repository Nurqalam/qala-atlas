#!/usr/bin/env node
// Operator-only stopped local instance archives. No HTTP route, remote auth or deployment.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { createLocalOperationLock } from './local-operation-lock.mjs';
import { checkSecrets, exclusionReason, safeRelative } from './package-local-project.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const jsonBytes = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const fold = value => process.platform === 'win32' ? value.toLowerCase() : value;
const same = (a, b) => fold(path.resolve(a)) === fold(path.resolve(b));
const contains = (a, b) => { const rel = path.relative(fold(a), fold(b)); return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel)); };
const exists = async filename => { try { await fs.lstat(filename); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } };
const readJson = async filename => JSON.parse(await fs.readFile(filename, 'utf8'));
const trustedDirectories = new Set(['app', 'components', 'db', 'docs', 'drizzle', 'examples', 'hooks', 'lib', 'offline', 'public', 'scripts', 'tests', 'vendor', 'worker']);
const trustedRootFiles = new Set(['.gitattributes', '.gitignore', '.npmrc', 'BACKUP_QALA.cmd', 'CHECK_QALA.cmd', 'cloudflare-env.d.ts', 'components.json', 'drizzle.config.ts', 'eslint.config.mjs', 'next.config.ts', 'package-lock.json', 'package.json', 'postcss.config.mjs', 'README.md', 'RESTORE_QALA.cmd', 'START_QALA.cmd', 'tsconfig.json', 'UPDATE_QALA_LOCK.cmd', 'VALIDATE_QALA_ARCHIVE.cmd', 'vite.config.ts']);

export function archiveStagePath(command, anchor, operationId) {
  const prefix = command === 'backup' ? '.qb-' : '.qr-';
  return path.join(path.dirname(anchor), prefix + sha(Buffer.from(path.resolve(anchor) + '\0' + operationId)).slice(0, 12) + '.incomplete');
}

export function assertRestorePathSeparation(toolRoot, target, stage) {
  const trusted = path.resolve(toolRoot);
  for (const candidate of [target, stage]) {
    const resolved = path.resolve(candidate);
    if (contains(trusted, resolved) || contains(resolved, trusted)) throw new Error('Конечная папка и staging должны находиться вне доверенного дерева приложения и не содержать его.');
  }
}

async function restorePaths(options) {
  const target = absoluteLocalPath(options.target, 'Конечная папка');
  const stage = archiveStagePath('restore', target, options['operation-id']);
  // This is a preflight, before any journal/lock/registry/staging write. Do not
  // replace it with exclusions in copyTrustedSource: the choice itself is unsafe.
  assertRestorePathSeparation(root, target, stage);
  await unredirectedPath(root);
  await unredirectedPath(path.dirname(target));
  await unredirectedPath(target, false);
  await unredirectedPath(stage, false);
  return { target, stage };
}

function assertArchiveRestoreSeparation(archivePath, target, stage, original) {
  if (contains(target, archivePath) || contains(stage, archivePath)) throw new Error('Архив не может находиться внутри конечной папки или staging восстановления.');
  if (original) {
    const source = absoluteLocalPath(original, 'Исходный путь в архиве');
    if ([target, stage].some(candidate => contains(source, candidate) || contains(candidate, source))) throw new Error('Конечная папка или staging совпадает, вложена в исходный экземпляр либо содержит его.');
  }
}

export function absoluteLocalPath(value, label) {
  if (typeof value !== 'string' || !value || !path.isAbsolute(value) || value.includes('\0') || /^\\\\/u.test(value)) throw new Error(`${label}: требуется явный абсолютный локальный путь, без UNC.`);
  const resolved = path.resolve(value);
  if (same(resolved, path.parse(resolved).root)) throw new Error(`${label}: корень тома не может быть экземпляром или файлом.`);
  const rest = resolved.slice(path.parse(resolved).root.length).replaceAll('\\', '/');
  safeRelative(rest);
  if (rest.normalize('NFC') !== rest) throw new Error(`${label}: путь должен быть в нормализации NFC.`);
  return resolved;
}

export async function unredirectedPath(filename, mustExist = true) {
  const resolved = path.resolve(filename);
  let current = path.parse(resolved).root;
  const parts = resolved.slice(current.length).split(path.sep).filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]);
    let entry;
    try { entry = await fs.lstat(current); }
    catch (error) { if (error.code === 'ENOENT' && !mustExist && i === parts.length - 1) return resolved; throw error; }
    if (entry.isSymbolicLink() || (!entry.isDirectory() && i < parts.length - 1)) throw new Error('Переадресованные пути и ссылки не поддерживаются: ' + current);
  }
  if (!same(await fs.realpath(resolved), resolved)) throw new Error('Переадресованный путь не поддерживается: ' + resolved);
  return resolved;
}

export async function fingerprintTree(directory, { omitRestoreReceipt = false } = {}) {
  const files = [];
  async function visit(relative = '') {
    for (const entry of (await fs.readdir(path.join(directory, relative), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = relative ? relative + '/' + entry.name : entry.name;
      if (omitRestoreReceipt && name === '.sites-runtime/local-restore-receipt.json') continue;
      if (entry.isSymbolicLink()) throw new Error('Ссылка в восстанавливаемом экземпляре: ' + name);
      if (entry.isDirectory()) await visit(name);
      else if (entry.isFile()) { const bytes = await fs.readFile(path.join(directory, name)); files.push({ path: name, bytes: bytes.length, sha256: sha(bytes) }); }
      else throw new Error('Необычный тип файла в восстанавливаемом экземпляре: ' + name);
    }
  }
  await visit();
  const hash = createHash('sha256'); for (const file of files) hash.update(file.path + '\0' + file.sha256 + '\0' + file.bytes + '\n');
  return { files: files.length, bytes: files.reduce((sum, file) => sum + file.bytes, 0), sha256: hash.digest('hex') };
}

async function atomicJson(filename, value, replace = false) {
  const temporary = filename + '.' + randomUUID() + '.tmp';
  await fs.writeFile(temporary, jsonBytes(value), { flag: 'wx', mode: 0o600 });
  if (replace) await fs.rename(temporary, filename);
  else { await fs.link(temporary, filename); await fs.unlink(temporary); }
}

async function operationRegistry(instance, operationId, identity) {
  const directory = path.join(instance, '.sites-runtime/archive-operations');
  await fs.mkdir(directory, { recursive: true });
  const filename = path.join(directory, operationId + '.json');
  if (await exists(filename)) {
    const record = await readJson(filename);
    if (JSON.stringify(record.identity) !== JSON.stringify(identity)) throw new Error('Конфликт operation-id: команда, архив, исходник или конечная папка изменены.');
    return { filename, record };
  }
  const record = { identity, status: 'incomplete', startedAt: new Date().toISOString() };
  await atomicJson(filename, record); return { filename, record };
}

async function copyTrustedSource(target) {
  let count = 0, total = 0;
  async function visit(relative = '') {
    const names = new Set();
    for (const item of (await fs.readdir(path.join(root, relative), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = relative ? relative + '/' + item.name : item.name;
      if (exclusionReason(name)) continue;
      if (!relative && !trustedDirectories.has(item.name) && !trustedRootFiles.has(item.name) && item.name !== '.openai') continue;
      if (name.startsWith('.openai/') && name !== '.openai/hosting.json') continue;
      if (names.has(item.name.normalize('NFC').toLowerCase())) throw new Error('Коллизия доверенных исходных путей: ' + name);
      names.add(item.name.normalize('NFC').toLowerCase());
      if (item.isSymbolicLink()) throw new Error('Ссылка в доверенной копии исходников: ' + name);
      if (item.isDirectory()) { await fs.mkdir(path.join(target, name)); await visit(name); }
      else if (item.isFile()) {
        const bytes = await fs.readFile(path.join(root, name));
        checkSecrets(name, bytes);
        if (++count > 10000 || (total += bytes.length) > 512 * 1024 * 1024) throw new Error('Доверенные исходники превышают предел восстановителя.');
        await fs.writeFile(path.join(target, name), bytes, { flag: 'wx' });
      } else throw new Error('Необычный доверенный исходный файл: ' + name);
    }
  }
  await visit();
  for (const required of ['package.json', 'package-lock.json', 'START_QALA.cmd', 'scripts/local-project.mjs']) if (!await exists(path.join(target, required))) throw new Error('Неполная доверенная копия: ' + required);
  return { files: count, bytes: total };
}

function parse(argv) {
  const command = argv.shift() || 'help', options = {};
  const allowed = { backup: ['source', 'output', 'operation-id', 'log'], validate: ['archive', 'target', 'log'], restore: ['archive', 'target', 'operation-id', 'log'] };
  if (['help', '--help', '-h'].includes(command)) return { command: 'help', options };
  if (!Object.hasOwn(allowed, command)) throw new Error('Неизвестная команда архива: ' + command);
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].slice(2), value = argv[++i];
    if (!argv[i - 1].startsWith('--') || !allowed[command].includes(key) || !value || value.startsWith('--') || Object.hasOwn(options, key)) throw new Error('Некорректный или повторный параметр: ' + argv[i - 1]);
    options[key] = value;
  }
  return { command, options };
}

async function completeOptions(command, options) {
  const needed = command === 'backup' ? [['output', 'Полный путь нового файла архива (.qala.zip): ']] : [['archive', 'Полный путь файла архива: '], ...(command === 'restore' ? [['target', 'Полный путь НОВОЙ папки восстановления: ']] : [])];
  if (process.stdin.isTTY && needed.some(([key]) => !options[key])) {
    const input = createInterface({ input: process.stdin, output: process.stderr });
    try { for (const [key, prompt] of needed) if (!options[key]) options[key] = (await input.question(prompt)).trim().replace(/^"(.*)"$/u, '$1'); }
    finally { input.close(); }
  }
  for (const [key] of needed) if (!options[key]) throw new Error('Требуется --' + key + ' с абсолютным путём.');
}

async function backup(options, event) {
  const source = absoluteLocalPath(options.source || root, 'Исходный экземпляр'), output = absoluteLocalPath(options.output, 'Файл архива');
  await unredirectedPath(source); await unredirectedPath(path.dirname(output));
  if (!output.toLowerCase().endsWith('.zip')) throw new Error('Файл архива должен иметь расширение .zip.');
  if (contains(source, output)) throw new Error('Архив и его временные файлы должны находиться вне исходного экземпляра.');
  const operationId = options['operation-id'] || randomUUID();
  if (!/^[A-Za-z0-9_-]{1,64}$/u.test(operationId)) throw new Error('operation-id: допустимы 1–64 латинских букв, цифр, _ и -.');
  const receiptPath = output + '.operation-' + operationId + '.json', stage = archiveStagePath('backup', output, operationId);
  console.error(`Исходный экземпляр: ${source}\nФайл архива: ${output}\nОперация: ${operationId}`);
  const lock = createLocalOperationLock({ root: source, command: 'backup' }); lock.acquire();
  console.error('Экземпляр остановлен; эксклюзивная локальная блокировка удерживается.');
  try {
    const { validateArchive, serializeArchive } = await import('./local-archive-format.mjs');
    const { exportSnapshot } = await import('./local-archive-runtime.mjs');
    event({ source, archive: output, operationId, stopped: true, lock: lock.filename, stage });
    const registry = await operationRegistry(source, operationId, { command: 'backup', source, archive: output });
    let previous = await exists(receiptPath) ? await readJson(receiptPath) : null;
    if (previous && (previous.command !== 'backup' || !same(previous.source, source) || !same(previous.archive, output))) throw new Error('Конфликт operation-id: изменён исходник или файл архива.');
    if (await exists(output)) {
      await unredirectedPath(output);
      if (!previous || !['prepared', 'completed'].includes(previous.status)) throw new Error('Файл архива уже существует без подходящего завершённого receipt; замена запрещена.');
      const verified = await validateArchive(output);
      if (verified.archiveSha256 !== previous.archiveSha256) throw new Error('Существующий архив изменён; повтор с прежним operation-id запрещён.');
      if (!['prepared', 'completed'].includes(registry.record.status) || registry.record.archiveSha256 !== verified.archiveSha256) throw new Error('Нет подтверждённого receipt оператора для существующего архива.');
      const noOp = previous.status === 'completed';
      previous = { ...previous, status: 'completed', completedAt: previous.completedAt || new Date().toISOString() };
      await atomicJson(receiptPath, previous, true);
      await atomicJson(registry.filename, { ...registry.record, status: 'completed', archiveSha256: verified.archiveSha256 }, true);
      return { status: 'PASS', command: 'backup', source, archive: output, operationId, receipt: receiptPath, archiveSha256: verified.archiveSha256, archiveBytes: verified.archiveBytes, noOp, recoveredPublication: !noOp };
    }
    if (previous) throw new Error('Попытка прервана до публикации. Сохранены incomplete и журнал; используйте новый operation-id и новый файл архива.');
    if (await exists(stage)) throw new Error('Незавершённый staging уже существует; его содержимое сохранено для разбора.');
    await fs.mkdir(stage);
    previous = { command: 'backup', operationId, archiveId: randomUUID(), source, archive: output, stage, status: 'incomplete', startedAt: new Date().toISOString() };
    await atomicJson(receiptPath, previous);
    const snapshot = await exportSnapshot({ sourceRoot: source, workDirectory: stage, archiveId: previous.archiveId });
    const bytes = await serializeArchive(snapshot), temporary = path.join(stage, 'archive.partial');
    await fs.writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
    const verified = await validateArchive(temporary);
    previous = { ...previous, status: 'prepared', archiveSha256: verified.archiveSha256, archiveBytes: verified.archiveBytes };
    await atomicJson(receiptPath, previous, true);
    await atomicJson(registry.filename, { ...registry.record, status: 'prepared', archiveSha256: verified.archiveSha256 }, true);
    await fs.link(temporary, output); // Exclusive publication: never replaces an existing file.
    await fs.unlink(temporary);
    previous = { ...previous, status: 'completed', completedAt: new Date().toISOString() }; await atomicJson(receiptPath, previous, true);
    await atomicJson(registry.filename, { ...registry.record, status: 'completed', archiveSha256: verified.archiveSha256 }, true);
    return { status: 'PASS', command: 'backup', source, archive: output, operationId, receipt: receiptPath, archiveSha256: verified.archiveSha256, archiveBytes: verified.archiveBytes, noOp: false, manifest: verified.manifest };
  } finally { lock.release(); }
}

async function validate(options) {
  const archivePath = absoluteLocalPath(options.archive, 'Файл архива'); await unredirectedPath(archivePath);
  if (options.target) { const target = absoluteLocalPath(options.target, 'Конечная папка'); await unredirectedPath(target, false); }
  const { validateArchive } = await import('./local-archive-format.mjs');
  const verified = options.verifiedArchive || await validateArchive(archivePath);
  console.error(`Проверка без применения. Архив: ${archivePath}`);
  return { status: 'PASS', command: 'validate', archive: archivePath, targetUnchanged: true, archiveSha256: verified.archiveSha256, archiveBytes: verified.archiveBytes, manifest: verified.manifest };
}

async function restore(options, event) {
  options['operation-id'] ||= randomUUID();
  const archivePath = absoluteLocalPath(options.archive, 'Файл архива'), { target, stage } = await restorePaths(options);
  await unredirectedPath(archivePath);
  const { validateArchive } = await import('./local-archive-format.mjs');
  const { restoreSnapshot, verifyRestored } = await import('./local-archive-runtime.mjs');
  const archive = options.verifiedArchive || await validateArchive(archivePath);
  assertArchiveRestoreSeparation(archivePath, target, stage, archive.manifest.sourceInstanceRoot);
  const operationId = options['operation-id'] || randomUUID();
  if (!/^[A-Za-z0-9_-]{1,64}$/u.test(operationId)) throw new Error('operation-id: допустимы 1–64 латинских букв, цифр, _ и -.');
  console.error(`Файл архива: ${archivePath}\nНовая конечная папка: ${target}\nОперация: ${operationId}`);
  const parent = path.dirname(target), stem = '.' + path.basename(target) + '.restore-' + operationId;
  const receiptPath = path.join(parent, stem + '.json');
  const localLock = createLocalOperationLock({ root, command: 'restore' }); localLock.acquire();
  const targetLock = createLocalOperationLock({ root, command: 'restore-target', lockDirectory: parent, lockName: '.' + path.basename(target) + '.restore.lock' });
  try {
    targetLock.acquire();
    console.error('Эксклюзивные блокировки локального инструмента и конечного пути удерживаются.');
    const registry = await operationRegistry(root, operationId, { command: 'restore', target, archiveSha256: archive.archiveSha256 });
    event({ archive: archivePath, target, operationId, stopped: true, lock: localLock.filename, stage });
    const previous = await exists(receiptPath) ? await readJson(receiptPath) : null;
    if (previous && (previous.command !== 'restore' || !same(previous.target, target) || previous.archiveSha256 !== archive.archiveSha256)) throw new Error('Конфликт operation-id: изменён архив или конечная папка.');
    if (await exists(target)) {
      await unredirectedPath(target);
      const insidePath = path.join(target, '.sites-runtime/local-restore-receipt.json');
      if (!await exists(insidePath)) throw new Error('Конечная папка уже существует; слияние и замена запрещены.');
      await unredirectedPath(insidePath);
      const completed = await readJson(insidePath);
      if (completed.status !== 'completed' || completed.operationId !== operationId || !same(completed.target, target) || completed.archiveSha256 !== archive.archiveSha256) throw new Error('Конечная папка не соответствует завершённому receipt этой операции.');
      if (!['verified', 'completed'].includes(registry.record.status) || registry.record.fingerprint?.sha256 !== completed.fingerprint?.sha256) throw new Error('Отсутствует подтверждённый receipt оператора для существующего результата.');
      const fingerprint = await fingerprintTree(target, { omitRestoreReceipt: true });
      if (fingerprint.sha256 !== completed.fingerprint.sha256 || fingerprint.files !== completed.fingerprint.files || fingerprint.bytes !== completed.fingerprint.bytes) throw new Error('Восстановленный результат уже изменён; повтор прежней операции запрещён.');
      await atomicJson(registry.filename, { ...registry.record, status: 'completed' }, true);
      return { status: 'PASS', command: 'restore', target, operationId, receipt: insidePath, archiveSha256: archive.archiveSha256, noOp: true, fingerprint };
    }
    if (previous || await exists(stage)) throw new Error('Сохранена незавершённая попытка. Не удаляйте её автоматически; выберите новый operation-id и новую конечную папку.');
    const attempt = { command: 'restore', status: 'incomplete', operationId, archive: archivePath, archiveSha256: archive.archiveSha256, target, stage, startedAt: new Date().toISOString() };
    await atomicJson(receiptPath, attempt); await fs.mkdir(stage);
    const source = await copyTrustedSource(stage);
    const restored = await restoreSnapshot({ archive, targetRoot: stage });
    const verified = await verifyRestored({ archive, targetRoot: stage });
    await fs.mkdir(path.join(stage, '.sites-runtime'), { recursive: true });
    const fingerprint = await fingerprintTree(stage, { omitRestoreReceipt: true });
    const completed = { command: 'restore', status: 'completed', operationId, archiveSha256: archive.archiveSha256, target, completedAt: new Date().toISOString(), fingerprint };
    await atomicJson(path.join(stage, '.sites-runtime/local-restore-receipt.json'), completed);
    await atomicJson(receiptPath, { ...attempt, status: 'verified', fingerprint }, true);
    await atomicJson(registry.filename, { ...registry.record, status: 'verified', fingerprint }, true);
    if (await exists(target)) throw new Error('Конечная папка появилась во время проверки; финализация отменена, staging сохранён.');
    await fs.rename(stage, target);
    await atomicJson(receiptPath, { ...attempt, ...completed, source, restored, verified }, true);
    await atomicJson(registry.filename, { ...registry.record, status: 'completed', fingerprint }, true);
    return { status: 'PASS', command: 'restore', target, operationId, receipt: receiptPath, archiveSha256: archive.archiveSha256, noOp: false, fingerprint, verified };
  } finally {
    targetLock.release();
    localLock.release();
  }
}

export async function main(argv = process.argv.slice(2)) {
  let journal, log;
  try {
    const { command, options } = parse([...argv]);
    if (command === 'help') { console.log('QALA Atlas · локальный архив\nbackup --source ABS_FOLDER --output ABS_NEW.zip [--operation-id ID]\nvalidate --archive ABS_FILE [--target ABS_FOLDER]\nrestore --archive ABS_FILE --target ABS_NEW_FOLDER [--operation-id ID]\nНеобязательный --log ABS_NEW.json. Архив содержит локальные данные; не публикуйте его.'); return 0; }
    await completeOptions(command, options);
    if (command !== 'validate') options['operation-id'] ||= randomUUID();
    if (options['operation-id'] && !/^[A-Za-z0-9_-]{1,64}$/u.test(options['operation-id'])) throw new Error('operation-id: допустимы 1–64 латинских букв, цифр, _ и -.');
    if (command === 'restore') await restorePaths(options);
    const anchor = absoluteLocalPath(options.output || options.target || options.archive, 'Путь журнала');
    log = absoluteLocalPath(options.log || path.join(path.dirname(anchor), '.qala-' + command + '-' + randomUUID() + '.json'), 'Журнал');
    if (command === 'restore' && contains(root, log)) throw new Error('Журнал восстановления должен находиться вне доверенного дерева приложения.');
    if (command === 'backup') {
      const source = absoluteLocalPath(options.source || root, 'Исходный экземпляр'), archive = absoluteLocalPath(options.output, 'Файл архива');
      if (contains(source, log) || same(archive, log) || same(archive + '.operation-' + options['operation-id'] + '.json', log)) throw new Error('Журнал должен находиться вне исходного экземпляра и не совпадать с архивом или receipt.');
      const stage = archiveStagePath('backup', archive, options['operation-id']);
      if (contains(stage, log)) throw new Error('Журнал не может находиться внутри staging архива.');
    } else {
      const archive = absoluteLocalPath(options.archive, 'Файл архива'); await unredirectedPath(archive);
      if (same(archive, log)) throw new Error('Журнал не может совпадать с архивом.');
      if (options.target && contains(absoluteLocalPath(options.target, 'Конечная папка'), log)) throw new Error('Журнал должен находиться вне конечной папки.');
      const { validateArchive } = await import('./local-archive-format.mjs'); options.verifiedArchive = await validateArchive(archive);
      const original = options.verifiedArchive.manifest.sourceInstanceRoot;
      if (command === 'restore') {
        const { target, stage } = await restorePaths(options);
        assertArchiveRestoreSeparation(archive, target, stage, original);
      }
      if (original && contains(absoluteLocalPath(original, 'Исходный путь в архиве'), log)) throw new Error('Журнал должен находиться вне исходного экземпляра, указанного в архиве.');
      if (command === 'restore') {
        const target = absoluteLocalPath(options.target, 'Конечная папка'), stem = '.' + path.basename(target) + '.restore-' + options['operation-id'];
        if (same(log, path.join(path.dirname(target), stem + '.json')) || contains(archiveStagePath('restore', target, options['operation-id']), log)) throw new Error('Журнал не может совпадать с receipt или находиться внутри staging восстановления.');
      }
    }
    await unredirectedPath(path.dirname(log));
    if (await exists(log)) throw new Error('Журнал уже существует; выберите новый --log.');
    journal = { format: 'qala-local-archive-command-v1', command, status: 'incomplete', startedAt: new Date().toISOString(), paths: { ...(command === 'backup' ? { source: absoluteLocalPath(options.source || root, 'Исходный экземпляр'), archive: absoluteLocalPath(options.output, 'Архив') } : { archive: absoluteLocalPath(options.archive, 'Архив') }), ...(options.target ? { target: absoluteLocalPath(options.target, 'Конечная папка') } : {}) }, events: [] };
    await fs.writeFile(log, jsonBytes(journal), { flag: 'wx', mode: 0o600 });
    console.error('Локальный архив QALA. Журнал: ' + log);
    const event = value => { journal.events.push({ at: new Date().toISOString(), ...value }); };
    const result = command === 'backup' ? await backup(options, event) : command === 'validate' ? await validate(options) : await restore(options, event);
    journal = { ...journal, status: 'PASS', finishedAt: new Date().toISOString(), result };
    await atomicJson(log, journal, true);
    console.error(command === 'backup' ? 'Архив создан и проверен.' : command === 'validate' ? 'Архив проверен без применения. Данные и конечная папка не изменены.' : 'Восстановление проверено. Приложение не запущено; следующий шаг — docs/LOCAL_ARCHIVE_AND_RESTORE.md.');
    console.log(JSON.stringify({ ...result, log })); return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Неизвестная ошибка локальной операции.';
    if (journal) { journal = { ...journal, status: 'FAIL', finishedAt: new Date().toISOString(), error: message }; await atomicJson(log, journal, true).catch(() => {}); }
    console.error('Отказ: ' + message + (journal ? '\nЖурнал: ' + log : ''));
    console.log(JSON.stringify({ status: 'FAIL', error: message, ...(journal ? { log } : {}) })); return 1;
  }
}
if (process.argv[1] && same(path.resolve(process.argv[1]), fileURLToPath(import.meta.url))) process.exitCode = await main();
