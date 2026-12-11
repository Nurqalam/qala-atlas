import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ARCHIVE_FORMAT, FORMAT_VERSION, RUNTIME_PIN, TABLES, assertMemoryBudget, jsonBytes, parseArchiveJson, serializeArchive, sha256, trustedSchema, validateArchive, validateObjectKey, validateSnapshot } from '../scripts/local-archive-format.mjs';

type SqlRow = Record<string, string | number | null>;
type Tables = Record<string, SqlRow[]>;
const WORKSPACE_ID = 'ws_' + sha256(Buffer.from('synthetic-person')).slice(0, 32);
async function minimal() {
  const trusted = await trustedSchema() as { migrations: Array<{ name: string; sha256: string }> };
  const tables: Tables = Object.fromEntries(TABLES.map(name => [name, []]));
  tables.workspaces.push({ id: WORKSPACE_ID, owner_id: 'synthetic-person', name: 'Synthetic workspace', mode: 'demo', schema_version: 1, revision: 1, initialized: 1, write_token: 'persisted-cas-reference', created_at: '2026-12-04T00:00:00.000Z' });
  tables.d1_migrations.push(...trusted.migrations.map((m, i) => ({ id: i + 1, name: m.name, applied_at: '2026-12-04 00:00:00' })));
  const entries = new Map(TABLES.map(name => [`data/${name}.json`, jsonBytes(tables[name])]));
  const payloads = TABLES.map(table => ({ path: `data/${table}.json`, table, rows: tables[table].length, bytes: entries.get(`data/${table}.json`)!.length, sha256: sha256(entries.get(`data/${table}.json`)) }));
  const manifest = { format: ARCHIVE_FORMAT, formatVersion: FORMAT_VERSION, archiveId: randomUUID(), createdAt: '2026-12-04T00:00:00.000Z', sourceInstanceRoot: 'C:\\synthetic-only\\QALA', application: { version: '0.24.0', schemaVersion: 1 }, runtime: { ...RUNTIME_PIN }, migrations: trusted.migrations.map(({ name, sha256 }) => ({ name, sha256 })), scope: { kind: 'all-stopped-local-workspaces', workspaces: [{ id: WORKSPACE_ID, revision: 1, schemaVersion: 1 }] }, payloads, objects: [], counts: { tables: TABLES.length, rows: 4, objects: 0, orphanObjects: 0, documentOriginals: 0, unpackedBytes: [...entries.values()].reduce((sum, bytes) => sum + bytes.length, 0) } };
  return { manifest, entries, tables };
}
function refresh(snapshot: Awaited<ReturnType<typeof minimal>>) {
  for (const p of snapshot.manifest.payloads) { const bytes = jsonBytes(snapshot.tables[p.table]); snapshot.entries.set(p.path, bytes); Object.assign(p, { bytes: bytes.length, sha256: sha256(bytes), rows: snapshot.tables[p.table].length }); }
  snapshot.manifest.counts.rows = snapshot.manifest.payloads.reduce((n, p) => n + p.rows, 0);
  snapshot.manifest.counts.unpackedBytes = [...snapshot.entries.values()].reduce((n, bytes) => n + bytes.length, 0);
}

test('archive JSON accepts escaped strings and nested legitimate identical keys in different objects', () => {
  const value = { text: 'quotes " and slash \\ and ]{}', nested: [{ id: 1 }, { id: 2 }], 'проверка': true };
  assert.deepEqual(parseArchiveJson(jsonBytes(value), 'fixture'), value);
});
test('archive JSON rejects duplicate keys including Unicode escape equivalence', () => {
  for (const value of ['{"id":1,"id":2}', '{"a":{"x":1,"\\u0078":2}}']) assert.throws(() => parseArchiveJson(Buffer.from(value), 'fixture'), /повторный JSON key/);
});
test('archive JSON rejects invalid UTF8, grammar and excessive depth without printing payload', () => {
  assert.throws(() => parseArchiveJson(Buffer.from([0xff]), 'fixture'), /UTF-8/);
  assert.throws(() => parseArchiveJson(Buffer.from('{"secret":"PRIVATE",bad}'), 'fixture'), error => error instanceof Error && !error.message.includes('PRIVATE'));
  assert.throws(() => parseArchiveJson(Buffer.from('['.repeat(129) + '0' + ']'.repeat(129)), 'fixture'), /глубина/);
});
test('portable data snapshot validates trusted migrations and preserved technical concurrency reference', async () => {
  const snapshot = await minimal(), result = await validateSnapshot(snapshot);
  assert.equal((result.tables as Tables).workspaces[0].write_token, 'persisted-cas-reference'); assert.equal(result.relationships.totalRows, 4);
});
test('snapshot refuses unknown columns and schema version without evaluating archived SQL', async () => {
  const a = await minimal(); a.manifest.application.schemaVersion = 100; await assert.rejects(validateSnapshot(a), /схемы/);
  const b = await minimal(); b.tables.workspaces[0].extraSql = 'DROP TABLE workspaces'; const bytes = jsonBytes(b.tables.workspaces); b.entries.set('data/workspaces.json', bytes); Object.assign(b.manifest.payloads[0], { bytes: bytes.length, sha256: sha256(bytes) }); await assert.rejects(validateSnapshot(b), /неизвестные или отсутствующие поля/);
});
test('snapshot refuses duplicate IDs even after payload integrity is recomputed', async () => {
  const snapshot = await minimal(); snapshot.tables.workspaces.push({ ...snapshot.tables.workspaces[0] });
  const bytes = jsonBytes(snapshot.tables.workspaces); snapshot.entries.set('data/workspaces.json', bytes); Object.assign(snapshot.manifest.payloads[0], { bytes: bytes.length, sha256: sha256(bytes), rows: 2 });
  await assert.rejects(validateSnapshot(snapshot), /уникальность/);
});
test('invalid stable IDs are rejected before they can become multiline diagnostic labels', async () => {
  const snapshot = await minimal(); snapshot.tables.workspaces[0].id = 'invalid\nPRIVATE';
  const bytes = jsonBytes(snapshot.tables.workspaces); snapshot.entries.set('data/workspaces.json', bytes); Object.assign(snapshot.manifest.payloads[0], { bytes: bytes.length, sha256: sha256(bytes) });
  await assert.rejects(validateSnapshot(snapshot), error => error instanceof Error && /workspaces\[0\]\.id/u.test(error.message) && !error.message.includes('PRIVATE'));
});
test('memory admission rejects a large combination before bulk decoding without claiming native RSS', () => {
  assert.ok(assertMemoryBudget({ tableBytes: 1024 * 1024, binaryBytes: 10 * 1024 * 1024, rows: 1000, objects: 20 }) > 0);
  assert.throws(() => assertMemoryBudget({ tableBytes: 100 * 1024 * 1024, binaryBytes: 64 * 1024 * 1024 }), /рабочей памяти/);
});
test('known work report cannot retain a broken mandatory work reference in an otherwise valid payload', async () => {
  const snapshot = await minimal(); snapshot.tables.module_records.push({ workspace_id: WORKSPACE_ID, collection: 'workReports', id: 'report-synthetic', entity_id: null, payload: JSON.stringify({ id: 'report-synthetic', workId: 'work-missing' }) }); refresh(snapshot);
  await assert.rejects(validateSnapshot(snapshot), /workReports\/report-synthetic\.workId/u);
});
test('well-formed private scope hash must derive from an archived workspace principal and exact membership', async () => {
  const snapshot = await minimal(), wrong = 'a'.repeat(64);
  snapshot.tables.module_records.push({ workspace_id: WORKSPACE_ID, collection: 'operationsViews', id: 'view-synthetic', entity_id: wrong, payload: JSON.stringify({ id: 'view-synthetic', scopeKey: wrong }) }); refresh(snapshot);
  await assert.rejects(validateSnapshot(snapshot), /operationsViews\/view-synthetic\.scope/u);
});
test('revoked expired memberships retain the stable identity of their own historical personal records', async () => {
  const snapshot = await minimal(), ws = WORKSPACE_ID, principal = 'synthetic-member', member = 'membership-synthetic';
  snapshot.tables.workspace_members.push({ id: member, workspace_id: ws, principal_id: principal, email: 'synthetic@qala.test', organization_id: null, role: 'manager', entity_ids: '[]', modules: '[]', valid_from: '2020-01-01T00:00:00.000Z', valid_to: '2021-01-01T00:00:00.000Z', revoked_at: '2021-01-01T00:00:00.000Z', version: 3, created_by: 'synthetic-person' });
  const scope = sha256(Buffer.from(JSON.stringify([ws, principal, member])));
  snapshot.tables.module_records.push({ workspace_id: ws, collection: 'operationsBriefs', id: 'brief-synthetic', entity_id: scope, payload: JSON.stringify({ id: 'brief-synthetic', scopeKey: scope, houseIds: ['historical-house'], rows: [{ type: 'work', sourceId: 'historical-work', houseIds: ['historical-house'], references: [{ type: 'workReport', sourceId: 'historical-report' }] }] }) }); refresh(snapshot);
  const validated = await validateSnapshot(snapshot); assert.equal((validated.tables as Tables).module_records[0].entity_id, scope);
});
test('snapshot refuses unknown entries and mismatched totals instead of silently truncating', async () => {
  const a = await minimal(); a.entries.set('extra.bin', Buffer.from('x')); await assert.rejects(validateSnapshot(a), /неизвестные или недостающие payload/);
  const b = await minimal(); b.manifest.counts.rows++; await assert.rejects(validateSnapshot(b), /количества/);
});
test('R2 keys are bounded data, never archive paths; control character is rejected', () => {
  assert.equal(validateObjectKey('../C:/original.bin'), '../C:/original.bin');
  assert.throws(() => validateObjectKey('bad\nkey'), /недопустимая строка/);
});
test('actual ZIP roundtrip validates all bytes while leaving input archive unchanged', async () => {
  const snapshot = await minimal(); await mkdir(path.resolve('outputs'), { recursive: true });
  const directory = await mkdtemp(path.resolve('outputs/archive-format-test-')), filename = path.join(directory, 'synthetic.qala.zip');
  const bytes = serializeArchive(snapshot); await writeFile(filename, bytes, { flag: 'wx' }); const result = await validateArchive(filename);
  assert.equal(result.archiveSha256, sha256(bytes)); assert.equal((result.tables as Tables).workspaces[0].id, WORKSPACE_ID); assert.deepEqual(await readFile(filename), bytes);
});
