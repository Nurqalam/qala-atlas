// Pinned local persistence adapter. Raw runtime files only enter a private
// stopped-state copy, never the portable data archive. Source files are read only.
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Miniflare, Log, LogLevel } from 'miniflare';
import { ARCHIVE_FORMAT, ARCHIVE_LIMITS, FORMAT_VERSION, RUNTIME_PIN, TABLES, archiveError, assertMemoryBudget, jsonBytes, sha256, trustedSchema, validateSnapshot, validateTables } from './local-archive-format.mjs';
import { oneR2PutChecksum, validateObjectChecksums } from './local-archive-checksums.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const fail = archiveError;
const D1_ID = '00000000-0000-4000-8000-000000000000';
const R2_ID = 'site-creator-r2';
export const LOCAL_ARCHIVE_BINDINGS = Object.freeze({ databaseId: D1_ID, bucketName: R2_ID, statePath: '.wrangler/state', d1Path: 'v3/d1', r2Path: 'v3/r2' });
// Proven namespace IDs for the exact pinned runtime/bindings above. Refuse an
// additional local DB or bucket rather than silently archiving only the known one.
const D1_NAMESPACE = 'faaf2b0445ab934c3aac48ddf0cdfade8f9bac050be98993748742cdd2cb05fb';
const R2_NAMESPACE = '49e6826fd41b4990fd0dd7b3ba19a3021a358ffb618ea1ab8f4454a592996ae7';
const relative = value => value.split(path.sep).join('/');

export async function assertArchiveRuntime() {
  if (process.versions.node !== RUNTIME_PIN.node) fail(`Архив поддерживает проверенный Node.js ${RUNTIME_PIN.node}; текущий ${process.versions.node}.`);
  for (const name of ['wrangler', 'miniflare', 'workerd']) {
    const p = JSON.parse(await fs.readFile(path.join(root, 'node_modules', name, 'package.json'), 'utf8'));
    if (p.version !== RUNTIME_PIN[name]) fail(`Неизвестная совместимость ${name}; требуется ${RUNTIME_PIN[name]}.`);
  }
  if (process.execArgv.some(arg => arg.startsWith('--input-type'))) fail('Запустите штатный .mjs entrypoint из файла, без --input-type (ограничение proxy worker установленного runtime).');
}

async function regularTree(directory, prefix = '') {
  const info = await fs.lstat(directory); if (!info.isDirectory() || info.isSymbolicLink()) fail('Состояние должно находиться в обычном каталоге без ссылок.');
  const files = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const name = path.join(prefix, entry.name), full = path.join(directory, entry.name), stat = await fs.lstat(full);
    if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) fail('Ссылка или специальный файл в состоянии: ' + relative(name));
    if (stat.isDirectory()) files.push(...await regularTree(full, name)); else files.push({ path: relative(name), bytes: stat.size });
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}
async function hashFile(filename) {
  const hash = createHash('sha256'); for await (const chunk of createReadStream(filename)) hash.update(chunk); return hash.digest('hex');
}
export async function fingerprintLocalState(sourceRoot) {
  const state = path.join(sourceRoot, '.wrangler/state');
  for (const name of ['.wrangler', '.wrangler/state']) { const full = path.join(sourceRoot, name); if (await fs.realpath(full) !== full) fail('Перенаправленный путь локального состояния не поддерживается.'); }
  const files = await regularTree(state);
  if (!files.length || files.length > ARCHIVE_LIMITS.sourceFiles || files.reduce((sum, f) => sum + f.bytes, 0) > ARCHIVE_LIMITS.sourceBytes) fail('Остановленное состояние отсутствует либо превышает 1 ГиБ / 20 000 файлов.');
  for (const file of files) {
    const knownDatabase = new RegExp(`^v3/d1/miniflare-D1DatabaseObject/(?:${D1_NAMESPACE}|metadata)\\.sqlite(?:-wal|-shm)?$`, 'u').test(file.path);
    const knownBucket = new RegExp(`^v3/r2/miniflare-R2BucketObject/(?:${R2_NAMESPACE}|metadata)\\.sqlite(?:-wal|-shm)?$`, 'u').test(file.path);
    const knownBlob = /^v3\/r2\/site-creator-r2\/blobs\/[a-f0-9]{64,128}$/u.test(file.path);
    if (!knownDatabase && !knownBucket && !knownBlob) fail('Неизвестная область/namespace runtime state: ' + file.path);
    file.sha256 = await hashFile(path.join(state, file.path));
  }
  return { files, sha256: sha256(jsonBytes(files)), bytes: files.reduce((sum, f) => sum + f.bytes, 0) };
}
function helperOptions(state) {
  return { name: 'qala-local-archive-helper', modules: true,
    script: 'export default { fetch() { return new Response("Local archive helper; no public operations.", { status: 404 }); } };',
    compatibilityDate: '2026-05-15', compatibilityFlags: ['nodejs_compat'], cf: false, host: '127.0.0.1', port: 0, log: new Log(LogLevel.ERROR),
    d1Databases: { DB: D1_ID }, d1Persist: path.join(state, 'v3/d1'), r2Buckets: { BUCKET: R2_ID }, r2Persist: path.join(state, 'v3/r2'),
    outboundService: async () => new Response('External network disabled.', { status: 502 }) };
}
async function withHelper(state, action) {
  await assertArchiveRuntime();
  if (process.platform === 'win32' && path.join(state, 'v3/d1/miniflare-D1DatabaseObject', D1_NAMESPACE + '.sqlite-wal').length > ARCHIVE_LIMITS.nativePathCharacters) fail('Путь staging слишком длинный для проверенного native SQLite runtime. Выберите более короткий каталог (полный путь файла базы до 250 символов).');
  const helper = new Miniflare(helperOptions(state));
  try { return await action(helper); } finally { await helper.dispose(); }
}
async function readTables(db) {
  const trusted = await trustedSchema(), names = (await db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all()).results.map(row => row.name);
  if (names.some(name => !TABLES.includes(name) && !['_cf_METADATA', 'sqlite_sequence'].includes(name)) || TABLES.some(name => !names.includes(name))) fail('Неизвестная или неполная схема D1: набор таблиц не поддерживается.');
  const schema = (await db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE sql IS NOT NULL AND tbl_name NOT IN ('d1_migrations','_cf_METADATA') AND name NOT LIKE 'sqlite_%' ORDER BY type,name").all()).results.map(row => ({ ...row, sql: row.sql.replace(/\s+/gu, ' ').trim() }));
  if (!isDeepStrictEqual(schema, trusted.schema)) fail('Неизвестные ограничения, индексы, триггеры или представления D1. В архив не включается исполняемый SQL; требуется известная схема.');
  const tables = {}, counts = {}; let total = 0, maximumJsonBytes = 0;
  for (const table of TABLES) {
    const columns = trusted.columns[table];
    const size = await db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(${columns.map(c => `COALESCE(length(CAST("${c.name}" AS BLOB)),0)`).join('+')}),0) AS bytes FROM "${table}"`).first();
    if ((total += size.count) > ARCHIVE_LIMITS.rows) fail('Превышен предел 200 000 записей.');
    // JSON escaping expands one SQL byte by at most six; include keys, separators
    // and per-row structure before materializing all rows in Node.
    maximumJsonBytes += size.bytes * 6 + size.count * columns.reduce((n, c) => n + c.name.length + 8, 2);
    counts[table] = size.count;
  }
  assertMemoryBudget({ tableBytes: maximumJsonBytes, rows: total, binaryBytes: 0 });
  for (const table of TABLES) {
    const columns = (await db.prepare(`PRAGMA table_info("${table}")`).all()).results.map(column => ({ name: column.name, type: column.type, notnull: column.notnull, pk: column.pk }));
    if (!isDeepStrictEqual(columns, trusted.columns[table])) fail(`Неизвестная схема столбцов ${table}.`);
    const count = { count: counts[table] };
    const rows = [];
    for (let offset = 0; offset < count.count; offset += 100) rows.push(...(await db.prepare(`SELECT * FROM "${table}" ORDER BY rowid LIMIT 100 OFFSET ?`).bind(offset).all()).results);
    if (rows.length !== count.count) fail(`${table}: набор изменился при чтении.`);
    if (jsonBytes(rows).length > ARCHIVE_LIMITS.memberBytes) fail(`${table}: таблица превышает 64 МиБ.`);
    tables[table] = rows;
  }
  return tables;
}
function objectMetadata(object) {
  const json = value => JSON.parse(JSON.stringify(value));
  return { httpMetadata: json(object.httpMetadata ?? {}), customMetadata: json(object.customMetadata ?? {}), uploaded: object.uploaded.toISOString(), etag: object.etag, httpEtag: object.httpEtag, version: object.version, storageClass: object.storageClass ?? '', checksums: json(object.checksums ?? {}) };
}
async function readObjects(bucket, originalReferences, tableBytes = 0, rows = ARCHIVE_LIMITS.rows) {
  const objects = [], entries = new Map(); let cursor, totalBytes = 0;
  do {
    const page = await bucket.list({ limit: 100, include: ['httpMetadata', 'customMetadata'], ...(cursor ? { cursor } : {}) });
    for (const listed of page.objects) {
      if (objects.length >= ARCHIVE_LIMITS.objects || listed.size > ARCHIVE_LIMITS.memberBytes || (totalBytes += listed.size) > ARCHIVE_LIMITS.totalBytes) fail('R2 превышает предел количества/размера.');
      assertMemoryBudget({ tableBytes, binaryBytes: totalBytes, rows });
      const stored = await bucket.get(listed.key); if (!stored || stored.size !== listed.size || stored.version !== listed.version) fail('R2 original отсутствует или изменился во время чтения.');
      const bytes = Buffer.from(await stored.arrayBuffer()); if (bytes.length !== listed.size) fail('R2 original прочитан не полностью.');
      const name = `objects/${sha256(Buffer.from(listed.key))}.bin`, references = originalReferences.get(listed.key) ?? [];
      if (entries.has(name)) fail('Повтор R2 key/path.'); entries.set(name, bytes);
      objects.push({ path: name, key: listed.key, bytes: bytes.length, sha256: sha256(bytes), metadata: objectMetadata(stored), referencedBy: references.map(({ workspaceId, documentId }) => ({ workspaceId, documentId })) });
    }
    if (page.truncated && (!page.cursor || page.cursor === cursor)) fail('R2 cursor не продвинулся.'); cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  objects.sort((a, b) => a.key.localeCompare(b.key)); return { objects, entries };
}

export async function exportSnapshot({ sourceRoot, workDirectory, archiveId = randomUUID() }) {
  await assertArchiveRuntime(); sourceRoot = await fs.realpath(sourceRoot);
  const version = JSON.parse(await fs.readFile(path.join(sourceRoot, 'package.json'), 'utf8')).version;
  if (!['0.24.0', '0.25.0', '0.26.0', '0.27.0', '0.28.0'].includes(version)) fail('Архивирование поддерживает только проверенные локальные версии 0.24.0, 0.25.0, 0.26.0, 0.27.0 и 0.28.0.');
  const trusted = await trustedSchema();
  for (const migration of trusted.migrations) if (sha256(await fs.readFile(path.join(sourceRoot, 'drizzle', migration.name))) !== migration.sha256) fail('Исходные миграции не совпадают с проверенным форматом.');
  const before = await fingerprintLocalState(sourceRoot), copiedState = path.join(workDirectory, 's');
  await fs.mkdir(copiedState, { recursive: false });
  for (const file of before.files) {
    const target = path.join(copiedState, file.path); await fs.mkdir(path.dirname(target), { recursive: true }); await fs.copyFile(path.join(sourceRoot, '.wrangler/state', file.path), target, fs.constants.COPYFILE_EXCL);
    if (await hashFile(target) !== file.sha256) fail('Источник изменился во время копирования: ' + file.path);
  }
  if (!isDeepStrictEqual(await fingerprintLocalState(sourceRoot), before)) fail('Исходное состояние изменилось; архив не публикуется.');
  const snapshot = await withHelper(copiedState, async helper => {
    const tables = await readTables(await helper.getD1Database('DB')), relationships = await validateTables(tables), payloads = [], entries = new Map(); let unpackedBytes = 0;
    for (const table of TABLES) { const name = `data/${table}.json`, bytes = jsonBytes(tables[table]); entries.set(name, bytes); unpackedBytes += bytes.length; payloads.push({ path: name, table, rows: tables[table].length, bytes: bytes.length, sha256: sha256(bytes) }); }
    const { objects, entries: binaries } = await readObjects(await helper.getR2Bucket('BUCKET'), relationships.originalReferences, unpackedBytes, relationships.totalRows);
    for (const [name, bytes] of binaries) { entries.set(name, bytes); unpackedBytes += bytes.length; }
    const manifest = { format: ARCHIVE_FORMAT, formatVersion: FORMAT_VERSION, archiveId, createdAt: new Date().toISOString(), sourceInstanceRoot: sourceRoot, application: { version, schemaVersion: 1 }, runtime: { ...RUNTIME_PIN }, migrations: trusted.migrations.map(({ name, sha256 }) => ({ name, sha256 })), scope: { kind: 'all-stopped-local-workspaces', workspaces: relationships.workspaces }, payloads, objects, counts: { tables: TABLES.length, rows: relationships.totalRows, objects: objects.length, orphanObjects: objects.filter(object => !object.referencedBy.length).length, documentOriginals: relationships.originalReferences.size, unpackedBytes } };
    await validateSnapshot({ manifest, entries }); return { manifest, entries };
  });
  const after = await fingerprintLocalState(sourceRoot); if (!isDeepStrictEqual(after, before)) fail('Исходное состояние изменилось при экспорте копии; архив не публикуется.');
  await fs.writeFile(path.join(workDirectory, 'source-stability.json'), JSON.stringify({ status: 'PASS', before, after, sourceReadOnly: true, helperOperatedOnCopy: copiedState }, null, 2) + '\n', { flag: 'wx' });
  return snapshot;
}

export async function restoreSnapshot({ archive, targetRoot }) {
  await assertArchiveRuntime(); const validated = await validateSnapshot(archive), state = path.join(targetRoot, '.wrangler/state');
  try { await fs.lstat(state); fail('В staging уже существует состояние; слияние запрещено.'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  await fs.mkdir(state, { recursive: true }); const trusted = await trustedSchema();
  await withHelper(state, async helper => {
    const db = await helper.getD1Database('DB');
    // Only trusted local schema statements run. Archived names/SQL never enter DDL.
    for (const migration of trusted.migrations) await db.batch(migration.sql.split('--> statement-breakpoint').map(sql => sql.trim()).filter(Boolean).map(sql => db.prepare(sql)));
    await db.prepare('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)').run();
    for (const table of TABLES) {
      const columns = trusted.columns[table], sql = `INSERT INTO "${table}" (${columns.map(c => `"${c.name}"`).join(',')}) VALUES (${columns.map(() => '?').join(',')})`, rows = validated.tables[table];
      for (let offset = 0; offset < rows.length; offset += 50) await db.batch(rows.slice(offset, offset + 50).map(row => db.prepare(sql).bind(...columns.map(c => row[c.name]))));
    }
    const bucket = await helper.getR2Bucket('BUCKET');
    for (const object of validated.objects) {
      const httpMetadata = { ...object.metadata.httpMetadata }; if (httpMetadata.cacheExpiry) httpMetadata.cacheExpiry = new Date(httpMetadata.cacheExpiry);
      const bytes = validated.entries.get(object.path), checksum = oneR2PutChecksum(object.metadata.checksums, bytes, object.path);
      await bucket.put(object.key, bytes, { httpMetadata, customMetadata: object.metadata.customMetadata, ...(object.metadata.storageClass ? { storageClass: object.metadata.storageClass } : {}), ...checksum });
    }
  });
  await fs.mkdir(path.join(targetRoot, '.sites-runtime'), { recursive: true });
  await fs.writeFile(path.join(targetRoot, '.sites-runtime/local-migrations.json'), JSON.stringify({ files: Object.fromEntries(trusted.migrations.map(m => [m.name, m.sha256])), checkedAt: new Date().toISOString(), archiveRestore: archive.manifest.archiveId }, null, 2) + '\n', { flag: 'wx' });
  // Original service-generated timestamps/version are retained as provenance,
  // separate from newly generated native R2 service metadata in the new instance.
  await fs.writeFile(path.join(targetRoot, '.sites-runtime/archive-r2-provenance.json'), JSON.stringify({ format: 'qala-r2-restore-provenance-v1', archiveId: archive.manifest.archiveId, originals: validated.objects.map(({ key, metadata, sha256 }) => ({ key, metadata, sha256 })), nativeMetadataRegenerated: ['uploaded', 'version', 'etag', 'httpEtag', 'checksums'] }, null, 2) + '\n', { flag: 'wx' });
  return { status: 'RESTORED_TO_STAGING', tables: TABLES.length, rows: validated.relationships.totalRows, objects: validated.objects.length, applicationNotStarted: true };
}

export async function verifyRestored({ archive, targetRoot }) {
  const validated = await validateSnapshot(archive), state = path.join(targetRoot, '.wrangler/state');
  const result = await withHelper(state, async helper => {
    const tables = await readTables(await helper.getD1Database('DB'));
    await validateTables(tables);
    if (!isDeepStrictEqual(tables, validated.tables)) fail('Read-back D1: таблицы/порядок/значения не совпадают с архивом.');
    const { objects, entries } = await readObjects(await helper.getR2Bucket('BUCKET'), validated.relationships.originalReferences, validated.manifest.payloads.reduce((n, p) => n + p.bytes, 0), validated.relationships.totalRows);
    if (objects.length !== validated.objects.length) fail('Read-back R2: количество объектов не совпадает.');
    for (const object of objects) {
      const original = validated.objects.find(entry => entry.key === object.key);
      if (!original || original.bytes !== object.bytes || original.sha256 !== object.sha256 || !isDeepStrictEqual(original.metadata.httpMetadata, object.metadata.httpMetadata) || !isDeepStrictEqual(original.metadata.customMetadata, object.metadata.customMetadata) || original.metadata.storageClass !== object.metadata.storageClass) fail('Read-back R2: байты или прикладные metadata не совпадают (key SHA-256 ' + sha256(Buffer.from(object.key)) + ').');
      validateObjectChecksums(original.metadata.checksums, entries.get(object.path), object.path);
    }
    return { status: 'PASS', tables: TABLES.length, rows: validated.relationships.totalRows, objects: objects.length, allBytesAndApplicationMetadataVerified: true, helperDestroyedBeforeReturn: true, externalTrafficDisabled: true };
  });
  return result;
}
