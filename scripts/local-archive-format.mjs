import { validateArchivedAccessRows, validateArchivedWorkspaceDomain } from './local-archive-domain.mjs';
import { validateObjectChecksums } from './local-archive-checksums.mjs';
// Data-only archive. No SQL or executable member from an archive is evaluated.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { decodeZip, encodeZip } from './package-local-project.mjs';
import { validateModuleLinks } from './local-archive-links.mjs';

export const ARCHIVE_FORMAT = 'qala-local-data';
export const FORMAT_VERSION = 1;
export const RUNTIME_PIN = Object.freeze({ node: '24.22.3', wrangler: '4.92.0', miniflare: '4.20260515.0', workerd: '1.20260515.1' });
export const ARCHIVE_LIMITS = Object.freeze({ archiveBytes: 256 * 1024 * 1024, totalBytes: 384 * 1024 * 1024, memberBytes: 64 * 1024 * 1024, manifestBytes: 8 * 1024 * 1024, rows: 200_000, objects: 5_000, members: 5_010, rowBytes: 2 * 1024 * 1024, sourceBytes: 1024 * 1024 * 1024, sourceFiles: 20_000, estimatedWorkingBytes: 1536 * 1024 * 1024, nativePathCharacters: 250 });
export const TABLES = Object.freeze(['workspaces', 'object_types', 'entities', 'relations', 'module_records', 'access_grants', 'workspace_members', 'workspace_invitations', 'd1_migrations']);
const root = fileURLToPath(new URL('../', import.meta.url));
const migrationNames = ['0000_absurd_ted_forrester.sql', '0001_oval_warhawk.sql', '0002_multi_organization_memberships.sql'];
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const jsonBytes = value => Buffer.from(JSON.stringify(value) + '\n');
export function archiveError(message) { throw new Error(message); }
const fail = archiveError;
const record = (value, label) => { if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label}: требуется объект.`); return value; };
const exactKeys = (value, keys, label) => { record(value, label); if (Object.keys(value).sort().join('\0') !== [...keys].sort().join('\0')) fail(`${label}: неизвестные или отсутствующие поля.`); };
const integer = (value, min, max, label) => { if (!Number.isSafeInteger(value) || value < min || value > max) fail(`${label}: недопустимое целое число.`); };
const text = (value, max, label) => { if (typeof value !== 'string' || !value || Buffer.byteLength(value) > max || /[\u0000-\u001f\u007f]/u.test(value)) fail(`${label}: недопустимая строка.`); };
const date = (value, label) => { if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value) || new Date(value).toISOString() !== value) fail(`${label}: недопустимая дата.`); };
const hash = (value, label) => { if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) fail(`${label}: недопустимая SHA-256.`); };
export function assertMemoryBudget({ tableBytes = 0, binaryBytes = 0, rows = Number(ARCHIVE_LIMITS.rows), objects = Number(ARCHIVE_LIMITS.objects), manifestBytes = Number(ARCHIVE_LIMITS.manifestBytes) }) {
  // Admission estimate, not a claim about native workerd RSS: account for JSON
  // byte buffers, UTF-16 strings/objects, validation SQLite, ZIP copies and fixed
  // overhead before bulk allocation. Actual process/native allocation can vary.
  const estimate = 128 * 1024 * 1024 + tableBytes * 16 + binaryBytes * 5 + rows * 1024 + objects * 4096 + manifestBytes * 8;
  if (!Number.isSafeInteger(estimate) || estimate > ARCHIVE_LIMITS.estimatedWorkingBytes) fail('Оценка рабочей памяти архива превышает 1,5 ГиБ; операция отказывается до крупных выделений, частичный архив не создаётся.');
  return estimate;
}
export function parseArchiveJson(bytes, label) {
  let input;
  try { input = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return fail(`${label}: повреждённый UTF-8.`); }
  // JSON.parse accepts duplicate object keys. Reject that ambiguity before its
  // ordinary strict grammar parser runs, including escaped equivalent keys.
  const stack = [];
  for (let index = 0; index < input.length; index++) {
    const char = input[index];
    if (char === '"') {
      const start = index++;
      for (; index < input.length && input[index] !== '"'; index++) if (input[index] === '\\') index++;
      if (index >= input.length) fail(`${label}: незавершённая JSON строка.`);
      const current = stack.at(-1);
      if (current?.keys && current.expectKey) {
        let key; try { key = JSON.parse(input.slice(start, index + 1)); } catch { return fail(`${label}: повреждённый JSON key.`); }
        if (current.keys.has(key)) fail(`${label}: повторный JSON key (значение не выводится).`);
        current.keys.add(key);
      }
    } else if (char === '{' || char === '[') {
      if (stack.length >= 128) fail(`${label}: превышена глубина JSON 128.`);
      stack.push(char === '{' ? { keys: new Set(), expectKey: true } : {});
    } else if (char === '}' || char === ']') stack.pop();
    else if (char === ',') { const current = stack.at(-1); if (current?.keys) current.expectKey = true; }
    else if (char === ':') { const current = stack.at(-1); if (current?.keys) current.expectKey = false; }
  }
  try { return JSON.parse(input); } catch { return fail(`${label}: повреждённый JSON.`); }
}
export function validateObjectKey(key) {
  // Keys remain data; they never become filesystem paths. Control characters
  // are refused to keep diagnostics and cross-platform handling unambiguous.
  text(key, 1024, 'R2 key');
  return key;
}

let trustedPromise;
export function trustedSchema() {
  trustedPromise ??= (async () => {
    const migrations = [];
    for (const name of migrationNames) { const bytes = await fs.readFile(path.join(root, 'drizzle', name)); migrations.push({ name, sha256: sha256(bytes), sql: bytes.toString('utf8') }); }
    const db = new DatabaseSync(':memory:');
    try {
      for (const migration of migrations) db.exec(migration.sql);
      db.exec('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)');
      const columns = Object.fromEntries(TABLES.map(table => [table, db.prepare(`PRAGMA table_info("${table}")`).all().map(column => ({ name: column.name, type: column.type, notnull: column.notnull, pk: column.pk }))]));
      const schema = db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE sql IS NOT NULL AND tbl_name != 'd1_migrations' AND name NOT LIKE 'sqlite_%' ORDER BY type,name").all().map(row => ({ ...row, sql: row.sql.replace(/\s+/gu, ' ').trim() }));
      return { migrations, columns, schema };
    } finally { db.close(); }
  })();
  return trustedPromise;
}

function knownColumns(row, columns, label) {
  exactKeys(row, columns.map(c => c.name), label);
  for (const column of columns) {
    const value = row[column.name];
    if (value === null) { if (column.notnull) fail(`${label}.${column.name}: обязательное значение отсутствует.`); continue; }
    if (/INT/u.test(column.type)) { if (!Number.isSafeInteger(value)) fail(`${label}.${column.name}: требуется безопасное целое.`); }
    else if (typeof value !== 'string') fail(`${label}.${column.name}: требуется строка или null.`);
    if (typeof value === 'string' && ['id', 'workspace_id', 'type_id', 'parent_id', 'from_id', 'to_id', 'entity_id', 'organization_id'].includes(column.name)) text(value, 256, `${label}.${column.name}`);
    if (typeof value === 'string' && ['owner_id', 'principal_id', 'created_by', 'accepted_by'].includes(column.name)) text(value, 512, `${label}.${column.name}`);
    if (column.name === 'collection') text(value, 100, `${label}.collection`);
  }
  if (jsonBytes(row).length > ARCHIVE_LIMITS.rowBytes) fail(`${label}: запись превышает предел размера.`);
}

/** All constraints execute in a private in-memory DB built only from this code's migrations. */
export async function validateTables(tables) {
  exactKeys(tables, TABLES, 'Набор таблиц');
  const trusted = await trustedSchema();
  let totalRows = 0;
  const payloads = new Map(), entities = new Map(), types = new Map(), workspaces = new Map();
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    for (const m of trusted.migrations) db.exec(m.sql);
    db.exec('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)');
    db.exec('BEGIN');
    for (const table of TABLES) {
      const rows = tables[table]; if (!Array.isArray(rows) || (totalRows += rows.length) > ARCHIVE_LIMITS.rows) fail(`${table}: превышен предел записей.`);
      const columns = trusted.columns[table], statement = db.prepare(`INSERT INTO "${table}" (${columns.map(c => `"${c.name}"`).join(',')}) VALUES (${columns.map(() => '?').join(',')})`);
      for (let index = 0; index < rows.length; index++) {
        const row = rows[index], label = `${table}[${index}]`; knownColumns(row, columns, label);
        try { statement.run(...columns.map(c => row[c.name])); } catch { fail(`${label}: нарушена уникальность или обязательная связь.`); }
        if (row.workspace_id && !workspaces.has(row.workspace_id)) fail(`${label}: пространство отсутствует.`);
        if (table === 'workspaces') {
          text(row.id, 256, label + '.id'); text(row.owner_id, 512, label + '.owner_id'); integer(row.revision, 1, Number.MAX_SAFE_INTEGER, label + '.revision');
          if (row.schema_version !== 1 || row.initialized !== 1) fail(`${label}: пространство не завершило инициализацию или схема неизвестна.`);
          workspaces.set(row.id, row);
        }
        if ('payload' in row) {
          const payload = record(parseArchiveJson(Buffer.from(row.payload), label + '.payload'), label + '.payload');
          if (payload.id !== row.id) fail(`${label}: ID содержимого не совпадает с ключом.`);
          payloads.set(JSON.stringify([row.workspace_id, table, row.collection ?? '', row.id]), payload);
          if (table === 'entities') entities.set(JSON.stringify([row.workspace_id, row.id]), payload);
          if (table === 'object_types') types.set(JSON.stringify([row.workspace_id, row.id]), payload);
        }
      }
    }
    db.exec('COMMIT');
    if (db.prepare('PRAGMA foreign_key_check').all().length) fail('Нарушены внешние ключи.');
  } finally { db.close(); }
  const entityExists = (ws, id) => entities.has(JSON.stringify([ws, id]));
  const entityRef = (ws, id, label) => { if (id !== null && id !== undefined && !entityExists(ws, id)) fail(`${label}: исходный объект отсутствует.`); };
  for (const row of tables.entities) {
    const label = 'entities/' + row.id, p = entities.get(JSON.stringify([row.workspace_id, row.id]));
    if (!types.has(JSON.stringify([row.workspace_id, row.type_id])) || p.typeId !== row.type_id || p.parentId !== row.parent_id || p.version !== row.version || p.name !== row.name || p.status !== row.status || p.visibility !== row.visibility) fail(`${label}: определения/индексированные поля не согласованы.`);
    entityRef(row.workspace_id, row.parent_id, label + '.parent_id');
  }
  for (const row of tables.relations) {
    entityRef(row.workspace_id, row.from_id, 'relations/' + row.id); entityRef(row.workspace_id, row.to_id, 'relations/' + row.id);
    const p = payloads.get(JSON.stringify([row.workspace_id, 'relations', '', row.id]));
    if (p.fromId !== row.from_id || p.toId !== row.to_id || p.type !== row.type) fail(`relations/${row.id}: поля не согласованы.`);
  }
  const originalReferences = new Map(), documentById = new Map();
  for (const row of tables.module_records) {
    const p = payloads.get(JSON.stringify([row.workspace_id, 'module_records', row.collection, row.id])), label = `module_records/${row.collection}/${row.id}`;
    text(row.collection, 100, label + '.collection');
    if (['operationsViews', 'operationsBriefs', 'operationsCommands'].includes(row.collection)) {
      hash(row.entity_id, label + '.scope');
      if (row.collection !== 'operationsCommands' && p.scopeKey !== row.entity_id) fail(`${label}: область личной записи не согласована.`);
    } else entityRef(row.workspace_id, row.entity_id, label + '.entity_id');
    for (const field of ['entityId', 'organizationId']) if (p[field]) entityRef(row.workspace_id, p[field], label + '.' + field);
    if (row.collection === 'documents') {
      documentById.set(JSON.stringify([row.workspace_id, row.id]), p);
      if (p.fileKey !== null) {
        validateObjectKey(p.fileKey); integer(p.size, 1, ARCHIVE_LIMITS.memberBytes, label + '.size');
        if (p.demo) fail(`${label}: учебный документ ошибочно ссылается на оригинал.`);
        const previous = originalReferences.get(p.fileKey) ?? []; previous.push({ workspaceId: row.workspace_id, documentId: row.id, bytes: p.size, ...(p.sha256===undefined?{}:{sha256:p.sha256}) }); originalReferences.set(p.fileKey, previous);
      } else if (!p.demo && p.size > 0) fail(`${label}: отсутствует ключ обязательного оригинала.`);
    }
  }
  const bankOriginalHashes = new Map(), bankById = new Map();
  for (const row of tables.module_records.filter(row => row.collection === 'bankStatements')) {
    const p = payloads.get(JSON.stringify([row.workspace_id, 'module_records', row.collection, row.id]));
    const document = documentById.get(JSON.stringify([row.workspace_id, p.sourceDocumentId]));
    if (!document || document.bankStatementId !== row.id || !document.fileKey || document.version !== p.sourceDocumentVersion || document.filename !== p.sourceFileName || document.size !== p.sourceSize || !/^[a-f0-9]{64}$/u.test(p.sourceSha256 ?? '')) fail(`bankStatements/${row.id}: банковский оригинал отсутствует или не связан.`);
    bankOriginalHashes.set(document.fileKey, p.sourceSha256); bankById.set(JSON.stringify([row.workspace_id, row.id]), p);
  }
  for (const [id, document] of documentById) if (document.bankStatementId !== undefined) { const [workspaceId] = JSON.parse(id); if (!bankById.has(JSON.stringify([workspaceId, document.bankStatementId]))) fail('Банковский документ ссылается на отсутствующую выписку.'); }
  for (const row of [...tables.workspace_members, ...tables.workspace_invitations]) {
    const label = 'membership/invitation/' + row.id;
    entityRef(row.workspace_id, row.organization_id, label + '.organization_id');
    const scope = parseArchiveJson(Buffer.from(row.entity_ids), label + '.entity_ids'); if (!Array.isArray(scope)) fail(`${label}: область не является массивом.`);
    for (const id of scope) entityRef(row.workspace_id, id, label + '.entity_ids');
    const modules = parseArchiveJson(Buffer.from(row.modules), label + '.modules'); if (!Array.isArray(modules) || modules.some(m => typeof m !== 'string')) fail(`${label}: разделы не являются массивом строк.`);
  }
  const applied = tables.d1_migrations.map(row => row.name);
  if (applied.length !== trusted.migrations.length || trusted.migrations.some(m => !applied.includes(m.name))) fail('Набор применённых миграций неизвестен или неполон.');
  validateArchivedAccessRows(tables, parseArchiveJson, entityExists);
  await validateArchivedWorkspaceDomain(tables, payloads);
  validateModuleLinks({ tables, payloads, entities });
  return { totalRows, originalReferences, bankOriginalHashes, workspaces: [...workspaces.values()].map(row => ({ id: row.id, revision: row.revision, schemaVersion: row.schema_version })) };
}

function validateMetadata(metadata, label) {
  exactKeys(metadata, ['httpMetadata', 'customMetadata', 'uploaded', 'etag', 'httpEtag', 'version', 'storageClass', 'checksums'], label);
  const http = record(metadata.httpMetadata, label + '.httpMetadata');
  for (const [key, value] of Object.entries(http)) {
    if (!['contentType', 'contentLanguage', 'contentDisposition', 'contentEncoding', 'cacheControl', 'cacheExpiry'].includes(key)) fail(`${label}: неизвестная HTTP metadata.`);
    if (key === 'cacheExpiry') date(value, label + '.cacheExpiry'); else if (typeof value !== 'string' || Buffer.byteLength(value) > 8192 || /[\r\n\0]/u.test(value)) fail(`${label}: недопустимая HTTP metadata.`);
  }
  const custom = record(metadata.customMetadata, label + '.customMetadata');
  if (jsonBytes(custom).length > 64 * 1024) fail(`${label}: превышен размер custom metadata.`);
  for (const [key, value] of Object.entries(custom)) { text(key, 1024, label + '.custom key'); if (typeof value !== 'string' || /\0/u.test(value)) fail(`${label}: custom metadata должна быть строкой.`); }
  date(metadata.uploaded, label + '.uploaded'); text(metadata.etag, 256, label + '.etag'); text(metadata.httpEtag, 258, label + '.httpEtag'); text(metadata.version, 256, label + '.version');
  if (!['', 'STANDARD', 'INFREQUENT_ACCESS'].includes(metadata.storageClass)) fail(`${label}: storage class неизвестен.`);
  if (metadata.httpEtag !== `"${metadata.etag}"`) fail(`${label}: HTTP ETag не согласован.`);
  record(metadata.checksums, label + '.checksums');
  for (const [key, value] of Object.entries(metadata.checksums)) if (!Object.hasOwn({ md5: 32, sha1: 40, sha256: 64, sha384: 96, sha512: 128 }, key) || typeof value !== 'string' || value.length !== { md5: 32, sha1: 40, sha256: 64, sha384: 96, sha512: 128 }[key] || !/^[a-f0-9]+$/u.test(value)) fail(`${label}: недопустимая checksum metadata.`);
}

export async function validateSnapshot({ manifest, entries }) {
  exactKeys(manifest, ['format', 'formatVersion', 'archiveId', 'createdAt', 'sourceInstanceRoot', 'application', 'runtime', 'migrations', 'scope', 'payloads', 'objects', 'counts'], 'Manifest');
  if (manifest.format !== ARCHIVE_FORMAT || manifest.formatVersion !== FORMAT_VERSION) fail('Неподдерживаемая версия формата архива.');
  if (!/^[a-f0-9-]{36}$/u.test(manifest.archiveId)) fail('Недопустимый ID архива.'); date(manifest.createdAt, 'createdAt'); text(manifest.sourceInstanceRoot, 4096, 'sourceInstanceRoot');
  exactKeys(manifest.application, ['version', 'schemaVersion'], 'application');
  if (!['0.24.0', '0.25.0', '0.26.0', '0.27.0', '0.28.0', '0.29.0'].includes(manifest.application.version) || manifest.application.schemaVersion !== 1) fail('Версия приложения/схемы не поддерживается.');
  if (JSON.stringify(manifest.runtime) !== JSON.stringify(RUNTIME_PIN)) fail('Неизвестная совместимость runtime архива.');
  const trusted = await trustedSchema();
  if (JSON.stringify(manifest.migrations) !== JSON.stringify(trusted.migrations.map(({ name, sha256 }) => ({ name, sha256 })))) fail('Миграции архива не совпадают с доверенной схемой.');
  if (!Array.isArray(manifest.payloads) || manifest.payloads.length !== TABLES.length || !Array.isArray(manifest.objects) || manifest.objects.length > ARCHIVE_LIMITS.objects) fail('Неполный набор payload или превышен предел объектов.');
  assertMemoryBudget({ tableBytes: manifest.payloads.reduce((n, p) => n + (Number.isSafeInteger(p?.bytes) && p.bytes >= 0 ? p.bytes : ARCHIVE_LIMITS.totalBytes), 0), binaryBytes: manifest.objects.reduce((n, p) => n + (Number.isSafeInteger(p?.bytes) && p.bytes >= 0 ? p.bytes : ARCHIVE_LIMITS.totalBytes), 0), rows: manifest.payloads.reduce((n, p) => n + (Number.isSafeInteger(p?.rows) && p.rows >= 0 ? p.rows : ARCHIVE_LIMITS.rows), 0), objects: manifest.objects.length, manifestBytes: jsonBytes(manifest).length });
  const seen = new Set(), tables = {}; let totalBytes = 0;
  const checkPayload = p => { text(p.path, 256, 'payload.path'); if (seen.has(p.path)) fail('Повтор payload: ' + p.path); seen.add(p.path); integer(p.bytes, 0, ARCHIVE_LIMITS.memberBytes, p.path + '.bytes'); hash(p.sha256, p.path + '.sha256'); const bytes = entries.get(p.path); if (!bytes || bytes.length !== p.bytes || sha256(bytes) !== p.sha256) fail(p.path + ': отсутствует payload или не совпадает размер/SHA-256.'); totalBytes += p.bytes; return bytes; };
  for (const p of manifest.payloads) { exactKeys(p, ['path', 'table', 'rows', 'bytes', 'sha256'], 'payload'); if (!TABLES.includes(p.table) || p.path !== `data/${p.table}.json` || tables[p.table]) fail('Неизвестная или повторная таблица.'); integer(p.rows, 0, ARCHIVE_LIMITS.rows, p.path + '.rows'); const rows = parseArchiveJson(checkPayload(p), p.path); if (!Array.isArray(rows) || rows.length !== p.rows) fail(p.path + ': число записей не совпадает.'); tables[p.table] = rows; }
  const relationships = await validateTables(tables), keys = new Set(); let orphanObjects = 0;
  for (const object of manifest.objects) {
    exactKeys(object, ['path', 'key', 'bytes', 'sha256', 'metadata', 'referencedBy'], 'object'); validateObjectKey(object.key);
    if (keys.has(object.key) || object.path !== `objects/${sha256(Buffer.from(object.key))}.bin`) fail('Дубликат R2 key или неканонический путь объекта.'); keys.add(object.key);
    const objectBytes = checkPayload(object); validateMetadata(object.metadata, object.path + '.metadata');
    validateObjectChecksums(object.metadata.checksums, objectBytes, object.path + '.checksums');
    const references = relationships.originalReferences.get(object.key) ?? [];
    if (JSON.stringify(object.referencedBy) !== JSON.stringify(references.map(({ workspaceId, documentId }) => ({ workspaceId, documentId })))) fail(object.path + ': ссылки документа не согласованы.');
    if (references.some(reference => reference.bytes !== object.bytes)) fail(object.path + ': размер оригинала не совпадает с документом.');
    if (references.some(reference => reference.sha256 !== undefined && reference.sha256 !== object.sha256)) fail(object.path + ': SHA-256 оригинала не совпадает с документом.');
    if (relationships.bankOriginalHashes.has(object.key) && relationships.bankOriginalHashes.get(object.key) !== object.sha256) fail(object.path + ': SHA-256 банковского оригинала не совпадает с выпиской.');
    if (!references.length) orphanObjects++;
  }
  for (const key of relationships.originalReferences.keys()) if (!keys.has(key)) fail('Обязательный оригинал документа отсутствует (key SHA-256 ' + sha256(Buffer.from(key)) + ').');
  if (entries.size !== seen.size || [...entries.keys()].some(name => !seen.has(name))) fail('Архив содержит неизвестные или недостающие payload.');
  if (totalBytes > ARCHIVE_LIMITS.totalBytes) fail('Превышен общий размер распакованного архива.');
  if (JSON.stringify(manifest.scope) !== JSON.stringify({ kind: 'all-stopped-local-workspaces', workspaces: relationships.workspaces })) fail('Охват пространств/ревизий не согласован.');
  if (JSON.stringify(manifest.counts) !== JSON.stringify({ tables: TABLES.length, rows: relationships.totalRows, objects: keys.size, orphanObjects, documentOriginals: relationships.originalReferences.size, unpackedBytes: totalBytes })) fail('Итоговые количества/размеры не согласованы.');
  return { manifest, entries, tables, objects: manifest.objects, relationships };
}

export function serializeArchive(snapshot) {
  const manifest = jsonBytes(snapshot.manifest); if (manifest.length > ARCHIVE_LIMITS.manifestBytes) fail('Manifest превышает предел размера.');
  const entries = [{ name: 'manifest.json', bytes: manifest }, ...[...snapshot.entries].map(([name, bytes]) => ({ name, bytes }))];
  const bytes = encodeZip(entries); if (bytes.length > ARCHIVE_LIMITS.archiveBytes) fail('Архив превышает 256 МиБ. Сократите размер локального экземпляра отдельной процедурой; частичный архив не публикуется.'); return bytes;
}

// Bound allocation before decodeZip inflates any member. Its own strict decoder
// then verifies CRC, exact offsets, special members, duplicate/case paths, etc.
function boundZip(bytes) {
  if (bytes.length < 22 || bytes.length > ARCHIVE_LIMITS.archiveBytes) fail('Размер архива не поддерживается.');
  let end = bytes.length - 22; while (end >= Math.max(0, bytes.length - 65557) && (bytes.readUInt32LE(end) !== 0x06054b50 || end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length)) end--;
  if (end < Math.max(0, bytes.length - 65557)) fail('Не найдена ZIP directory.');
  const count = bytes.readUInt16LE(end + 10); if (count > ARCHIVE_LIMITS.members) fail('Превышен предел ZIP members.'); let cursor = bytes.readUInt32LE(end + 16), total = 0, tableBytes = 0, binaryBytes = 0;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > end || bytes.readUInt32LE(cursor) !== 0x02014b50) fail('Повреждена ZIP directory.');
    const size = bytes.readUInt32LE(cursor + 24); if (size > ARCHIVE_LIMITS.memberBytes || (total += size) > ARCHIVE_LIMITS.totalBytes + ARCHIVE_LIMITS.manifestBytes) fail('Превышен предел распакованного ZIP.');
    const name = bytes.subarray(cursor + 46, cursor + 46 + bytes.readUInt16LE(cursor + 28)).toString('utf8');
    if (name.startsWith('objects/')) binaryBytes += size; else tableBytes += size;
    cursor += 46 + bytes.readUInt16LE(cursor + 28) + bytes.readUInt16LE(cursor + 30) + bytes.readUInt16LE(cursor + 32);
  }
  assertMemoryBudget({ tableBytes, binaryBytes });
}
export async function validateArchive(archivePath) {
  const info = await fs.lstat(archivePath); if (!info.isFile() || info.isSymbolicLink() || info.size > ARCHIVE_LIMITS.archiveBytes) fail('Архив должен быть обычным файлом до 256 МиБ.');
  const bytes = await fs.readFile(archivePath); boundZip(bytes); const entries = decodeZip(bytes), normalized = new Set();
  for (const name of entries.keys()) { const folded = name.normalize('NFC').toLowerCase(); if (name.normalize('NFC') !== name || normalized.has(folded)) fail('Коллизия нормализации ZIP path.'); normalized.add(folded); }
  const manifestBytes = entries.get('manifest.json'); if (!manifestBytes || manifestBytes.length > ARCHIVE_LIMITS.manifestBytes) fail('Manifest отсутствует или превышает предел.');
  const manifest = parseArchiveJson(manifestBytes, 'manifest.json'); entries.delete('manifest.json'); const result = await validateSnapshot({ manifest, entries }); return { ...result, archiveSha256: sha256(bytes), archiveBytes: bytes.length };
}
