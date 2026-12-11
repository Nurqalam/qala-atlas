#!/usr/bin/env node
// Malformed synthetic data archives exercise the real CLI, not a mocked importer.
import assert from 'node:assert/strict';
import { createReviewTool } from './archive-review1-tool.mjs';
import { spawn } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { cp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Miniflare, Log, LogLevel } from 'miniflare';
import { decodeZip, encodeZip, sha256 } from '../scripts/package-local-project.mjs';
import { ARCHIVE_LIMITS } from '../scripts/local-archive-format.mjs';
import { filesBelow } from './operations-test-runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const [originalArchive, requested, source] = process.argv.slice(2);
for (const p of [originalArchive, requested, source]) assert.ok(p && path.isAbsolute(p), 'Use ABS_SYNTHETIC_ARCHIVE ABS_NEW_OUTPUT ABS_SYNTHETIC_SOURCE');
for (const p of [originalArchive, requested, source]) assert.match(path.relative(path.join(root, 'outputs'), p), /^archive-[^\\/]+(?:[\\/].*)?$/u);
const directory = path.resolve(requested), checks = [], commands = [], startedAt = new Date().toISOString();
await mkdir(directory); const tool = path.join(directory, 't'); await createReviewTool(tool);
const bytes = await readFile(originalArchive), original = decodeZip(bytes), manifest = JSON.parse(original.get('manifest.json').toString('utf8'));
const originalModules = JSON.parse(original.get('data/module_records.json').toString('utf8')), originalMembers = JSON.parse(original.get('data/workspace_members.json').toString('utf8')), originalWorkspaces = JSON.parse(original.get('data/workspaces.json').toString('utf8'));
const personalRecord = originalModules.find(row => row.collection === 'operationsViews'); assert.ok(personalRecord);
const scopeHash = values => sha256(Buffer.from(JSON.stringify(values))), personalScope = JSON.parse(personalRecord.payload).scopeKey;
const scopedMember = originalMembers.find(row => scopeHash([personalRecord.workspace_id, row.principal_id, row.id]) === personalScope); assert.ok(scopedMember);
const unrelatedMember = originalMembers.find(row => row.principal_id !== scopedMember.principal_id); assert.ok(unrelatedMember);
const unrelatedWorkspace = originalWorkspaces.find(row => row.id !== personalRecord.workspace_id); assert.ok(unrelatedWorkspace);
const target = path.join(directory, 'existing-target'); await mkdir(target); await writeFile(path.join(target, 'user-file.txt'), 'Synthetic existing target must remain byte-for-byte unchanged.\n', { flag: 'wx' });
let failure;
async function tree(folder) { const files = []; for (const name of await filesBelow(folder)) { const b = await readFile(path.join(folder, name)); files.push({ path: name, bytes: b.length, sha256: sha256(b) }); } return files; }
const beforeSource = await tree(path.join(source, '.wrangler/state')), beforeTarget = await tree(target);
async function exists(p) { try { await stat(p); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } }
async function run(label, args, expected) {
  const at = new Date().toISOString(), started = performance.now(), command = ['scripts/local-archive.mjs', ...args, '--log', path.join(directory, label + '-receipt.json')];
  const child = spawn(process.execPath, command, { cwd: tool, windowsHide: true, env: { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_CF_FETCH_ENABLED: 'false' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const chunks = []; for (const stream of [child.stdout, child.stderr]) stream.on('data', value => chunks.push(value));
  const exitCode = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  const output = Buffer.concat(chunks), log = path.join(directory, label + '.log'); await writeFile(log, output, { flag: 'wx' });
  commands.push({ label, command: [process.execPath, ...command], cwd: tool, startedAt: at, finishedAt: new Date().toISOString(), elapsedMs: performance.now() - started, exitCode, log, sha256: sha256(output), bytes: output.length });
  assert.equal(exitCode, expected, output.toString('utf8').slice(-2000));
  const receipt = path.join(directory, label + '-receipt.json');
  if (await exists(receipt)) return JSON.parse(await readFile(receipt, 'utf8'));
  // Malformed archives are rejected before any journal location is trusted.
  // The real CLI still returns its structured JSON on stdout; raw bytes above
  // preserve that refusal without inventing a successful receipt.
  const last = output.toString('utf8').split(/\r?\n/u).reverse().find(line => line.startsWith('{') && line.endsWith('}'));
  assert.ok(last, 'CLI must provide a structured refusal'); const result = JSON.parse(last); assert.equal(result.status, 'FAIL'); return result;
}
async function check(name, execute) { try { await execute(); checks.push({ name, result: 'PASS' }); console.log('PASS ' + name); } catch (error) { checks.push({ name, result: 'FAIL', error: error.message }); throw error; } }
function rewrite(change) {
  const entries = new Map(original), m = structuredClone(manifest); change(m, entries);
  entries.set('manifest.json', Buffer.from(JSON.stringify(m) + '\n'));
  return encodeZip([...entries].map(([name, content]) => ({ name, bytes: content })));
}
function replaceTable(m, entries, table, mutate) {
  const p = m.payloads.find(row => row.table === table), previous = entries.get(p.path), rows = JSON.parse(previous.toString('utf8')), beforeRows = rows.length;
  mutate(rows); const content = Buffer.from(JSON.stringify(rows) + '\n'); entries.set(p.path, content); p.rows = rows.length; p.bytes = content.length; p.sha256 = sha256(content); m.counts.rows += rows.length - beforeRows; m.counts.unpackedBytes += content.length - previous.length;
}
function directoryEntries(buffer) {
  const end = buffer.length - 22, count = buffer.readUInt16LE(end + 10), result = []; let offset = buffer.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) { assert.equal(buffer.readUInt32LE(offset), 0x02014b50); result.push(offset); offset += 46 + buffer.readUInt16LE(offset + 28) + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32); }
  return result;
}
function replaceManifestPath(unsafe) {
  const needle = Buffer.from('manifest.json'), name = Buffer.from(unsafe); assert.equal(name.length, needle.length);
  const copy = Buffer.from(bytes); let offset = 0, found = 0;
  while ((offset = copy.indexOf(needle, offset)) !== -1) { name.copy(copy, offset); offset += name.length; found++; }
  assert.equal(found, 2); return copy;
}
const variants = [
  ['unsupported-format', rewrite(m => { m.formatVersion = 999; })],
  ['unsupported-schema', rewrite(m => { m.application.schemaVersion = 999; })],
  ['unsupported-runtime', rewrite(m => { m.runtime.node = '999.0.0'; })],
  ['tampered-table-bytes', rewrite((m, e) => { const p = m.payloads[0]; e.set(p.path, Buffer.concat([e.get(p.path), Buffer.from(' ')])); })],
  ['missing-table', rewrite((m, e) => { e.delete(m.payloads[0].path); })],
  ['missing-r2-member', rewrite((m, e) => { assert.ok(m.objects.length); e.delete(m.objects[0].path); })],
  ['tampered-r2-bytes', rewrite((m, e) => { const o = m.objects.find(item => item.bytes > 0); assert.ok(o); const b = Buffer.from(e.get(o.path)); b[0] ^= 1; e.set(o.path, b); })],
  ['bank-original-provenance-mismatch', rewrite((m, e) => { const records = JSON.parse(e.get('data/module_records.json').toString('utf8')), statement = JSON.parse(records.find(row => row.collection === 'bankStatements').payload), object = m.objects.find(o => o.referencedBy.some(ref => ref.documentId === statement.sourceDocumentId)); assert.ok(object); const b = Buffer.from(e.get(object.path)); assert.ok(b.length); b[0] ^= 1; e.set(object.path, b); object.sha256 = sha256(b); for (const algorithm of Object.keys(object.metadata.checksums)) object.metadata.checksums[algorithm] = createHash(algorithm).update(b).digest('hex'); })],
  ['duplicate-table', rewrite(m => { m.payloads[1] = structuredClone(m.payloads[0]); })],
  ['duplicate-record-id', rewrite((m, e) => replaceTable(m, e, 'entities', rows => rows.push(structuredClone(rows[0]))))],
  ['invalid-column-type', rewrite((m, e) => replaceTable(m, e, 'entities', rows => { rows[0].version = '1'; }))],
  ['missing-workspace-relation', rewrite((m, e) => replaceTable(m, e, 'entities', rows => { rows[0].workspace_id = 'ws_00000000000000000000000000000000'; }))],
  ['missing-object-relation', rewrite((m, e) => replaceTable(m, e, 'relations', rows => { const r = rows[0], p = JSON.parse(r.payload); r.from_id = 'missing-entity'; p.fromId = r.from_id; r.payload = JSON.stringify(p); }))],
  ['missing-work-report-work', rewrite((m, e) => replaceTable(m, e, 'module_records', rows => { const r = rows.find(row => row.collection === 'workReports'); assert.ok(r); const p = JSON.parse(r.payload); p.workId = 'missing-archive-work'; r.payload = JSON.stringify(p); }))],
  ['missing-required-original', rewrite((m, e) => { const i = m.objects.findIndex(o => o.referencedBy.length); assert.ok(i >= 0); const [object] = m.objects.splice(i, 1); e.delete(object.path); m.counts.objects--; m.counts.unpackedBytes -= object.bytes; })],
  ['unsafe-r2-control-key', rewrite(m => { m.objects[0].key = 'unsafe\u0000key'; })],
  ['duplicate-r2-key', rewrite(m => { assert.ok(m.objects.length >= 2); m.objects[1].key = m.objects[0].key; m.objects[1].path = m.objects[0].path; })],
  ['injected-untrusted-sql', rewrite((m, e) => { e.set('restore.sql', Buffer.from('DROP TABLE workspaces;\n')); })],
  ['zip-traversal-path', replaceManifestPath('../escape.txt')],
  ['zip-windows-drive-path', replaceManifestPath('C:/escape.txt')],
  ['zip-unc-path', replaceManifestPath('//escapee.txt')],
  ['zip-ads-path', replaceManifestPath('manifest:json')],
  ['zip-case-collision', encodeZip([...original].map(([name, content]) => ({ name, bytes: content })).concat({ name: 'MANIFEST.JSON', bytes: original.get('manifest.json') }))],
  ['zip-normalization-path', encodeZip([...original].map(([name, content]) => ({ name, bytes: content })).concat({ name: 'objects/cafe\u0301.bin', bytes: Buffer.from('x') }))],
];
for (const [name, scope] of [
  ['personal-scope-foreign-principal', scopeHash([personalRecord.workspace_id, unrelatedMember.principal_id, scopedMember.id])],
  ['personal-scope-foreign-workspace', scopeHash([unrelatedWorkspace.id, scopedMember.principal_id, scopedMember.id])],
  ['personal-scope-foreign-membership', scopeHash([personalRecord.workspace_id, scopedMember.principal_id, unrelatedMember.id])],
]) variants.push([name, rewrite((m, e) => replaceTable(m, e, 'module_records', rows => { const r = rows.find(row => row.id === personalRecord.id && row.workspace_id === personalRecord.workspace_id), p = JSON.parse(r.payload); r.entity_id = scope; p.scopeKey = scope; r.payload = JSON.stringify(p); }))]);
{ const entries = new Map(original); entries.set('manifest.json', Buffer.from(original.get('manifest.json').toString('utf8').replace('"format":', '"format":"qala-local-data","format":'))); variants.push(['duplicate-json-key', encodeZip([...entries].map(([name, content]) => ({ name, bytes: content })))]); }
for (const [name, mode] of [['zip-symlink-member', 0xa1ff0000], ['zip-special-member', 0x11a40000]]) { const copy = Buffer.from(bytes); copy.writeUInt32LE(mode >>> 0, directoryEntries(copy)[0] + 38); variants.push([name, copy]); }
{ const copy = Buffer.from(bytes); copy.writeUInt32LE(ARCHIVE_LIMITS.memberBytes + 1, directoryEntries(copy)[0] + 24); variants.push(['zip-member-limit-before-inflate', copy]); }
{ const copy = Buffer.from(bytes); copy.writeUInt16LE(ARCHIVE_LIMITS.members + 1, copy.length - 12); variants.push(['zip-member-count-limit', copy]); }
{ const copy = Buffer.from(bytes); for (const offset of directoryEntries(copy).slice(0, 7)) copy.writeUInt32LE(ARCHIVE_LIMITS.memberBytes, offset + 24); variants.push(['zip-unpacked-total-limit-before-inflate', copy]); }
{ const copy = rewrite(m => { const p = m.payloads[0]; p.rows = ARCHIVE_LIMITS.rows + 1; }); variants.push(['row-count-limit', copy]); }

try {
  await check('A valid dry-run with an existing proposed target leaves source and target completely unchanged', async () => {
    await run('valid-dry-run', ['validate', '--archive', originalArchive, '--target', target], 0);
    assert.deepEqual(await tree(target), beforeTarget); assert.deepEqual(await tree(path.join(source, '.wrangler/state')), beforeSource);
  });
  for (const [name, variant] of variants) await check(name + ' is refused by the real validate command without applying data', async () => {
    const specimen = path.join(directory, name + '.zip'); await writeFile(specimen, variant, { flag: 'wx' });
    const result = await run(name, ['validate', '--archive', specimen, '--target', target], 1);
    if (name === 'missing-work-report-work') assert.match(result.error, /workReports|workId|отч[её]т/iu);
    if (name.startsWith('personal-scope-')) assert.match(result.error, /scope|област|личн/iu);
    assert.deepEqual(await tree(target), beforeTarget); assert.deepEqual(await tree(path.join(source, '.wrangler/state')), beforeSource);
  });
  await check('Restore prevalidation refuses a corrupt archive before creating a new working target', async () => {
    const absent = path.join(directory, 'invalid-restore-target'); assert.equal(await exists(absent), false);
    await run('invalid-restore', ['restore', '--archive', path.join(directory, 'missing-required-original.zip'), '--target', absent, '--operation-id', randomUUID()], 1);
    assert.equal(await exists(absent), false); assert.deepEqual(await tree(target), beforeTarget); assert.deepEqual(await tree(path.join(source, '.wrangler/state')), beforeSource);
  });
  await check('An existing nonempty target is refused by actual restore without changing its bytes', async () => {
    const result = await run('existing-target', ['restore', '--archive', originalArchive, '--target', target, '--operation-id', randomUUID()], 1); assert.match(result.error, /папка уже существует/iu);
    assert.deepEqual(await tree(target), beforeTarget); assert.deepEqual(await tree(path.join(source, '.wrangler/state')), beforeSource);
  });
  for (const kind of ['unknown-d1', 'unknown-r2', 'missing-original']) await check(kind + ' in stopped source refuses backup publication and leaves every remaining source byte unchanged', async () => {
    const copy = path.join(directory, kind), output = path.join(directory, kind + '-refused.zip'); await mkdir(copy);
    await cp(path.join(source, 'package.json'), path.join(copy, 'package.json'), { errorOnExist: true, force: false });
    await cp(path.join(source, 'drizzle'), path.join(copy, 'drizzle'), { recursive: true, errorOnExist: true, force: false });
    await cp(path.join(source, '.wrangler/state'), path.join(copy, '.wrangler/state'), { recursive: true, errorOnExist: true, force: false });
    if (kind === 'unknown-d1') { const folder = path.join(copy, '.wrangler/state/v3/d1/miniflare-D1DatabaseObject'); await mkdir(folder, { recursive: true }); await writeFile(path.join(folder, 'unarchived-unknown-database.sqlite'), 'Synthetic unknown database.\n', { flag: 'wx' }); }
    if (kind === 'unknown-r2') { const folder = path.join(copy, '.wrangler/state/v3/r2/miniflare-R2BucketObject'); await mkdir(folder, { recursive: true }); await writeFile(path.join(folder, 'unarchived-unknown-bucket.sqlite'), 'Synthetic unknown bucket.\n', { flag: 'wx' }); }
    if (kind === 'missing-original') {
      const helper = new Miniflare({ name: 'archive-negative-source', modules: true, script: 'export default {fetch(){return new Response("Synthetic test helper",{status:404});}}', compatibilityDate: '2026-05-15', cf: false, log: new Log(LogLevel.ERROR), host: '127.0.0.1', port: 0, d1Databases: { DB: '00000000-0000-4000-8000-000000000000' }, d1Persist: path.join(copy, '.wrangler/state/v3/d1'), r2Buckets: { BUCKET: 'site-creator-r2' }, r2Persist: path.join(copy, '.wrangler/state/v3/r2'), outboundService: async () => new Response('External network disabled.', { status: 502 }) });
      try { const bucket = await helper.getR2Bucket('BUCKET'); await bucket.delete(manifest.objects.find(object => object.referencedBy.length).key); } finally { await helper.dispose(); }
    }
    const before = await tree(path.join(copy, '.wrangler/state'));
    const result = await run(kind + '-backup', ['backup', '--source', copy, '--output', output, '--operation-id', randomUUID()], 1);
    assert.match(result.error, kind === 'missing-original' ? /оригинал.*отсутствует/iu : /неизвестная область.*namespace/iu);
    assert.equal(await exists(output), false); assert.deepEqual(await tree(path.join(copy, '.wrangler/state')), before); assert.deepEqual(await tree(target), beforeTarget); assert.deepEqual(await tree(path.join(source, '.wrangler/state')), beforeSource);
  });
} catch (error) { failure = error.stack || error.message; console.error(failure); process.exitCode = 1; }
finally {
  const report = { completed: !failure, failure, startedAt, finishedAt: new Date().toISOString(), command: [process.execPath, ...process.argv.slice(1)], archive: { path: originalArchive, bytes: bytes.length, sha256: sha256(bytes) }, directory, source, sourceStateFiles: beforeSource.length, sourceStateUnchanged: JSON.stringify(await tree(path.join(source, '.wrangler/state'))) === JSON.stringify(beforeSource), existingTargetUnchanged: JSON.stringify(await tree(target)) === JSON.stringify(beforeTarget), passed: checks.filter(c => c.result === 'PASS').length, failed: checks.filter(c => c.result === 'FAIL').length, checks, commands, limits: ARCHIVE_LIMITS, browser: false, syntheticOnly: true };
  await writeFile(path.join(directory, 'summary.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' }); console.log(JSON.stringify({ completed: report.completed, passed: report.passed, failed: report.failed, directory }));
}
