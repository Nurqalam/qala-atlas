#!/usr/bin/env node
// Standalone local workflow. No remote Cloudflare commands or credentials.
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readExecutionProfile } from './execution-profile.mjs';
import { configureToolEnvironment } from './tool-environment.mjs';
import { createLocalOperationLock } from './local-operation-lock.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const runtime = path.join(root, '.sites-runtime');
const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const runtimePath = (name) => path.join(runtime, name);
function writeState(name, state) {
  const temporary = runtimePath(`${name}.${process.pid}.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    renameSync(temporary, runtimePath(name));
  } finally {
    try { unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
function readState(name) {
  try { return JSON.parse(readFileSync(runtimePath(name), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

const args = process.argv.slice(2);
const command = args.shift() || 'help';
let port = 5173, openBrowser = false, skipBuild = false;
function parseOptions() {
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--open' && command === 'start') openBrowser = true;
    else if (args[i] === '--skip-build' && command === 'check') skipBuild = true;
    else if (args[i] === '--port' && command === 'start') {
      const raw = args[++i];
      if (!/^\d+$/.test(raw || '') || Number(raw) < 1024 || Number(raw) > 65535) {
        throw new Error('--port требует целое число от 1024 до 65535.');
      }
      port = Number(raw);
    } else throw new Error(`Неизвестный параметр для ${command}: ${args[i]}`);
  }
}

function pinChildNodeRuntime() {
  // npm lifecycle commands use `node` from PATH, even when npm-cli.js itself
  // was launched with a different executable. Change this process only.
  const nodeDirectory = path.dirname(process.execPath);
  const pathKeys = Object.keys(process.env).filter((key) => key.toLowerCase() === 'path');
  const inherited = pathKeys.flatMap((key) => (process.env[key] || '').split(path.delimiter));
  const selected = [nodeDirectory, ...inherited.filter((entry) => entry !== nodeDirectory)].join(path.delimiter);
  // Windows environments may spell the variable Path or contain both forms.
  for (const key of pathKeys.length ? pathKeys : ['PATH']) process.env[key] = selected;
}

async function preflight() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 13)) throw new Error('Требуется Node.js 22.13 или новее.');
  if (readExecutionProfile() !== 'portable') {
    throw new Error('Этот запуск предназначен для переносимой копии. В управляемом checkout используйте штатный предпросмотр Sites.');
  }
  for (const filename of ['package-lock.json', '.openai/hosting.json', 'vite.config.ts', 'scripts/wrangler.local.jsonc']) {
    if (!existsSync(path.join(root, filename))) throw new Error(`Копия неполная: отсутствует ${filename}.`);
  }
  if (JSON.parse(readFileSync(path.join(root, '.openai/hosting.json'), 'utf8')).d1 !== 'DB') {
    throw new Error('Изменена привязка D1. Согласуйте scripts/wrangler.local.jsonc с vite.config.ts перед запуском.');
  }
  if (command === 'check') {
    const { DatabaseSync } = await import('node:sqlite');
    const probe = new DatabaseSync(':memory:');
    try {
      if (typeof probe.prepare('SELECT 1').columns !== 'function') {
        throw new Error('Для полной проверки нужен Node.js 22.16 или Node.js 24: в установленной версии отсутствует SQLite StatementSync.columns(). Можно разместить отдельный Node.js 24 в .sites-runtime/node, не меняя системный Node.js.');
      }
    } finally { probe.close(); }
  }
  process.chdir(root);
  pinChildNodeRuntime();
  configureToolEnvironment(root);
  mkdirSync(runtime, { recursive: true });
  console.log(`\nQALA Atlas ${manifest.version} · Node ${process.versions.node} · ${process.platform}`);
  console.log(`Папка: ${root}\n`);
}

const localLock = createLocalOperationLock({ root, command });
const { acquire: acquireLock, release: releaseLock, trackChild, untrackChild } = localLock;

function npmEntrypoint() {
  const executableDirectory = path.dirname(realpathSync(process.execPath));
  const candidates = [
    process.env.QALA_NPM_CLI,
    process.env.npm_execpath,
    path.join(executableDirectory, 'node_modules/npm/bin/npm-cli.js'),
    path.join(executableDirectory, '../lib/node_modules/npm/bin/npm-cli.js'),
    '/usr/share/nodejs/npm/bin/npm-cli.js',
  ];
  for (const directory of (process.env.PATH || '').split(path.delimiter)) {
    for (const name of ['npm', 'node_modules/npm/bin/npm-cli.js']) {
      const candidate = path.join(directory, name);
      try { candidates.push(realpathSync(candidate)); } catch { /* Try the next installed location. */ }
    }
  }
  const entrypoint = candidates.find((candidate) => candidate && candidate.endsWith('npm-cli.js') && existsSync(candidate));
  if (!entrypoint) throw new Error('Не найден npm-cli.js. Установите Node.js вместе с npm либо задайте полный путь QALA_NPM_CLI.');
  return entrypoint;
}

async function run(label, entrypoint, argv = [], extra = {}) {
  console.log(`\n--- ${label} ---`);
  const { env: extraEnv, ...extraOptions } = extra;
  const child = spawn(process.execPath, [entrypoint, ...argv], {
    cwd: root, stdio: 'inherit', shell: false,
    env: { ...process.env, CLOUDFLARE_CF_FETCH_ENABLED: 'false', WRANGLER_SEND_METRICS: 'false', ...extraEnv },
    ...extraOptions, // Call sites use fixed argument arrays, never a shell command string.
  });
  const completed = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  const stop = () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGINT'); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    trackChild(child);
    const result = await completed;
    if (result.code !== 0) throw new Error(`${label}: завершение с кодом ${result.code ?? result.signal ?? 'unknown'}.`);
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    if (child.exitCode !== null || child.signalCode !== null) untrackChild(child);
  }
}

async function ensureDependencies() {
  const lockSha256 = sha256(path.join(root, 'package-lock.json'));
  const marker = readState('local-install.json');
  const ready = ['vinext/dist/cli.js', 'vite/bin/vite.js', 'wrangler/bin/wrangler.js', 'typescript/bin/tsc']
    .every((file) => existsSync(path.join(root, 'node_modules', file)));
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  if (ready && marker?.lockSha256 === lockSha256 && marker?.platform === process.platform && marker?.arch === process.arch && marker?.nodeMajor === nodeMajor && marker?.childNodeRuntimePinned === true) return;
  await run('Установка зависимостей из package-lock.json', npmEntrypoint(), ['run', 'install:ci']);
  writeState('local-install.json', { lockSha256, platform: process.platform, arch: process.arch, nodeMajor, node: process.versions.node, childNodeRuntimePinned: true, installedAt: new Date().toISOString() });
}

async function prepareDatabase() {
  const migrations = readdirSync(path.join(root, 'drizzle')).filter((name) => /^\d+_[\w-]+\.sql$/.test(name)).sort();
  if (!migrations.length) throw new Error('Нет SQL-миграций в drizzle.');
  const current = Object.fromEntries(migrations.map((name) => [name, sha256(path.join(root, 'drizzle', name))]));
  const previous = readState('local-migrations.json');
  for (const [name, hash] of Object.entries(previous?.files || {})) {
    if (current[name] !== hash) throw new Error(`Изменена ранее применённая миграция ${name}. Сохраните прежний файл и добавьте новую миграцию.`);
  }
  await run('Подготовка локальной базы D1', path.join(root, 'node_modules/wrangler/bin/wrangler.js'), [
    'd1', 'migrations', 'apply', 'DB', '--local', '--config', path.join(root, 'scripts/wrangler.local.jsonc'),
    '--persist-to', path.join(root, '.wrangler/state'),
  ], { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, CI: 'true', CLOUDFLARE_CF_FETCH_ENABLED: 'false', WRANGLER_SEND_METRICS: 'false' } });
  writeState('local-migrations.json', { files: current, checkedAt: new Date().toISOString() });
}

async function openWhenReady(address, child) {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline && child.exitCode === null && child.signalCode === null) {
    try {
      const response = await fetch(address, { signal: AbortSignal.timeout(2500) });
      if (response.ok) {
        await response.body?.cancel();
        const browserCommand = process.platform === 'win32'
          ? ['rundll32.exe', ['url.dll,FileProtocolHandler', address]]
          : process.platform === 'darwin' ? ['open', [address]] : ['xdg-open', [address]];
        const opened = spawn(browserCommand[0], browserCommand[1], { detached: true, stdio: 'ignore', shell: false });
        opened.on('error', () => console.log(`Откройте браузер: ${address}`));
        opened.unref();
        return;
      }
      await response.body?.cancel();
    } catch { /* The first application compilation may still be running. */ }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

async function start() {
  await prepareDatabase();
  const address = `http://127.0.0.1:${port}`;
  console.log(`\nОткрыть: ${address}\nОстановка: Ctrl+C в этом окне.\n`);
  // Vite's strictPort prevents a second process silently moving to a new address.
  const child = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: root, stdio: 'inherit', shell: false, env: { ...process.env, NODE_ENV: 'development', QALA_LOCAL_PROJECT: '1' },
  });
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  const stop = () => { if (child.exitCode === null) child.kill('SIGINT'); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  trackChild(child);
  if (openBrowser) void openWhenReady(address, child);
  const result = await exited;
  process.removeListener('SIGINT', stop);
  process.removeListener('SIGTERM', stop);
  untrackChild(child);
  if (result.code && result.code !== 130) throw new Error(`Сервер завершился с кодом ${result.code}.`);
}

async function check() {
  const results = [];
  const startedAt = new Date().toISOString();
  const steps = [
    ...(!skipBuild ? [['Production-сборка', path.join(root, 'scripts/run-framework.mjs'), ['build']]] : []),
    ['TypeScript', path.join(root, 'node_modules/typescript/bin/tsc'), ['--noEmit']],
    ['Доменные тесты', '--experimental-strip-types', ['--test', ...readdirSync(path.join(root, 'tests')).filter((name) => name.endsWith('.test.ts')).sort().map((name) => path.join(root, 'tests', name))]],
  ];
  try {
    for (const [label, entrypoint, argv] of steps) {
      try { await run(label, entrypoint, argv); results.push({ step: label, status: 'passed' }); }
      catch (error) { results.push({ step: label, status: 'failed' }); throw error; }
    }
    console.log('\nПроверка завершена. Результат: .sites-runtime/local-check.json\n');
  } finally {
    writeState('local-check.json', { version: manifest.version, node: process.versions.node, platform: process.platform, startedAt, finishedAt: new Date().toISOString(), productionBuildIncluded: !skipBuild, results });
  }
}

async function holdUpdateLock() {
  console.log('Блокировка ручного обновления удерживается. Само обновление эта команда не выполняет.');
  console.log('Выполняйте документированные шаги в другом окне. Перед START/CHECK завершите это окно сочетанием Ctrl+C.');
  await new Promise((resolve) => {
    const timer = setInterval(() => {}, 60_000);
    const stop = () => { clearInterval(timer); process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); resolve(); };
    process.on('SIGINT', stop); process.on('SIGTERM', stop);
  });
}

try {
  if (['help', '--help', '-h'].includes(command)) {
    console.log('QALA Atlas · локальный запуск\n\n  node scripts/local-project.mjs start [--port 5173] [--open]\n  node scripts/local-project.mjs prepare\n  node scripts/local-project.mjs check [--skip-build]\n  node scripts/local-project.mjs update-lock\n\nprepare: зависимости и локальная D1. check: сборка, TypeScript и тесты. update-lock: только блокировка ручного обновления.');
  } else {
    if (!['start', 'prepare', 'check', 'update-lock'].includes(command)) throw new Error(`Неизвестная команда: ${command}.`);
    parseOptions();
    await preflight();
    acquireLock();
    if (command === 'update-lock') await holdUpdateLock();
    else {
      await ensureDependencies();
      if (command === 'start') await start();
      else if (command === 'prepare') await prepareDatabase();
      else await check();
    }
  }
} catch (error) {
  console.error(`\n${error.message}\nИнструкция: docs/LOCAL_SETUP_WINDOWS.md`);
  process.exitCode = 1;
} finally {
  releaseLock();
}
