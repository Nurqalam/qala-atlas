// Real native R2 checksum sets through the public archive CLI. Synthetic only.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Miniflare, Log, LogLevel } from 'miniflare';
import { inventory } from '../scripts/operations-verify.mjs';
import { decodeZip, encodeZip, sha256 } from '../scripts/package-local-project.mjs';
import { trustedSchema } from '../scripts/local-archive-format.mjs';
import { fingerprintLocalState } from '../scripts/local-archive-runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url)), requested = process.argv[2];
assert.ok(requested && path.isAbsolute(requested));
assert.match(path.relative(path.join(root, 'outputs'), requested), /^archive-review1-[^\\/]+$/u);
const directory = path.resolve(requested), source = path.join(directory, 's'), tool = path.join(directory, 't'), target = path.join(directory, 'r'), archive = path.join(directory, 'd.zip');
await fs.mkdir(directory);
const algorithms = ['md5', 'sha1', 'sha256', 'sha384', 'sha512'], originals = [], commands = [], checks = [], began = new Date().toISOString();
const digest = (algorithm, bytes) => createHash(algorithm).update(bytes).digest('hex');
let runtime, failure;
function helper(instance) {
  return new Miniflare({ modules: true, script: 'export default {fetch(){return new Response("Synthetic checksum helper",{status:404});}}', name: 'qala-review1-r2', compatibilityDate: '2026-05-15', compatibilityFlags: ['nodejs_compat'], cf: false, host: '127.0.0.1', port: 0, log: new Log(LogLevel.ERROR), d1Databases: { DB: '00000000-0000-4000-8000-000000000000' }, d1Persist: path.join(instance, '.wrangler/state/v3/d1'), r2Buckets: { BUCKET: 'site-creator-r2' }, r2Persist: path.join(instance, '.wrangler/state/v3/r2'), outboundService: async () => new Response('External network disabled', { status: 502 }) });
}
async function stop() { if (runtime) { await runtime.dispose(); runtime = undefined; } }
async function check(name, execute) { try { await execute(); checks.push({ name, status: 'PASS' }); console.log('PASS ' + name); } catch (error) { checks.push({ name, status: 'FAIL', error: error.message }); throw error; } }
async function cli(label, args, expected = 0) {
  const argv = [path.join(tool, 'scripts/local-archive.mjs'), ...args, '--log', path.join(directory, label + '.json')], startedAt = new Date().toISOString();
  const child = spawn(process.execPath, argv, { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_CF_FETCH_ENABLED: 'false' } });
  const chunks = []; for (const stream of [child.stdout, child.stderr]) stream.on('data', b => chunks.push(b));
  const exitCode = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  const bytes = Buffer.concat(chunks); await fs.writeFile(path.join(directory, label + '.log'), bytes, { flag: 'wx' });
  commands.push({ label, command: [process.execPath, ...argv], cwd: root, startedAt, finishedAt: new Date().toISOString(), exitCode, log: path.join(directory, label + '.log'), bytes: bytes.length, sha256: sha256(bytes) });
  assert.equal(exitCode, expected, bytes.toString('utf8').slice(-2000));
  return bytes.toString('utf8');
}
const sourceInventory = await inventory();
try {
  await check('A fresh exact trusted source-copy isolates CLI metadata from sibling source/archive/target', async () => {
    await fs.mkdir(tool); await fs.mkdir(source);
    for (const f of sourceInventory.files) { const b = await fs.readFile(path.join(root, f.path)); assert.equal(sha256(b), f.sha256); const filename = path.join(tool, f.path); await fs.mkdir(path.dirname(filename), { recursive: true }); await fs.writeFile(filename, b, { flag: 'wx' }); }
    await fs.symlink(path.join(root, 'node_modules'), path.join(tool, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    await fs.copyFile(path.join(root, 'package.json'), path.join(source, 'package.json')); await fs.cp(path.join(root, 'drizzle'), path.join(source, 'drizzle'), { recursive: true, errorOnExist: true });
  });
  await check('Pinned native put accepts each explicit algorithm for empty and binary objects and exposes its real digest set', async () => {
    runtime = helper(source); const db = await runtime.getD1Database('DB'), schema = await trustedSchema();
    for (const migration of schema.migrations) await db.batch(migration.sql.split('--> statement-breakpoint').map(s => s.trim()).filter(Boolean).map(s => db.prepare(s)));
    await db.prepare('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)').run();
    for (const [i, migration] of schema.migrations.entries()) await db.prepare('INSERT INTO d1_migrations(id,name) VALUES (?,?)').bind(i + 1, migration.name).run();
    await db.prepare('INSERT INTO workspaces(id,owner_id,name,mode,schema_version,revision,initialized,write_token,created_at) VALUES (?,?,?,?,?,?,?,?,?)').bind('ws_'+sha256(Buffer.from('checksum-synthetic-owner')).slice(0,32), 'checksum-synthetic-owner', 'Synthetic checksum storage', 'demo', 1, 1, 1, null, '2026-12-04T00:00:00.000Z').run();
    const bucket = await runtime.getR2Bucket('BUCKET');
    for (const algorithm of algorithms) for (const bytes of [Buffer.alloc(0), Buffer.from([0, 255, 1, 128, 2, 10, 34])]) {
      const key = `checksums/Ә Ө:${algorithm}/${bytes.length ? 'binary' : 'empty'}`;
      await bucket.put(key, bytes, { [algorithm]: Buffer.from(digest(algorithm, bytes), 'hex'), httpMetadata: { contentType: 'application/octet-stream', contentLanguage: 'ru', cacheControl: 'private, max-age=0', cacheExpiry: new Date('2030-01-02T03:04:05.000Z') }, customMetadata: { purpose: 'Synthetic retained original', algorithm } });
      const object = await bucket.get(key); assert.ok(object); assert.deepEqual(Buffer.from(await object.arrayBuffer()), bytes);
      const checksums = JSON.parse(JSON.stringify(object.checksums)); assert.equal(checksums.md5, digest('md5', bytes)); assert.equal(checksums[algorithm], digest(algorithm, bytes));
      for (const [name, checksum] of Object.entries(checksums)) assert.equal(checksum, digest(name, bytes));
      originals.push({ key, bytes: [...bytes], algorithm, checksums, httpMetadata: JSON.parse(JSON.stringify(object.httpMetadata)), customMetadata: object.customMetadata, storageClass: object.storageClass });
    }
    await assert.rejects(bucket.put('multiple-options-refused', Buffer.alloc(0), { md5: Buffer.from(digest('md5', Buffer.alloc(0)), 'hex'), sha256: Buffer.from(digest('sha256', Buffer.alloc(0)), 'hex') }), /multiple hashing algorithms/u);
    await stop();
  });
  const beforeSource = await fingerprintLocalState(source);
  await check('Actual backup/validate/restore accept native MD5 plus SHA digest sets and exact retry is a no-op', async () => {
    await cli('backup', ['backup', '--source', source, '--output', archive, '--operation-id', 'checksum-backup']);
    await cli('validate', ['validate', '--archive', archive]);
    await cli('restore', ['restore', '--archive', archive, '--target', target, '--operation-id', 'checksum-restore']);
    const replay = await cli('restore-repeat', ['restore', '--archive', archive, '--target', target, '--operation-id', 'checksum-restore']); assert.match(replay, /"noOp":true/u);
    assert.deepEqual(await fingerprintLocalState(source), beforeSource);
  });
  await check('A destroyed/new runtime twice reads every exact original and provenance retains all source digests', async () => {
    const provenance = JSON.parse(await fs.readFile(path.join(target, '.sites-runtime/archive-r2-provenance.json'), 'utf8'));
    for (let restart = 0; restart < 2; restart++) {
      runtime = helper(target); const bucket = await runtime.getR2Bucket('BUCKET');
      for (const original of originals) {
        const object = await bucket.get(original.key); assert.ok(object); const bytes = Buffer.from(await object.arrayBuffer()); assert.deepEqual([...bytes], original.bytes);
        for (const [algorithm, expected] of Object.entries(original.checksums)) assert.equal(digest(algorithm, bytes), expected);
        assert.deepEqual(JSON.parse(JSON.stringify(object.httpMetadata)), original.httpMetadata); assert.deepEqual(object.customMetadata, original.customMetadata); assert.equal(object.storageClass, original.storageClass);
        assert.deepEqual(provenance.originals.find(row => row.key === original.key).metadata.checksums, original.checksums);
      }
      await stop();
    }
  });
  await check('Every false declared native digest is refused by real validate and restore before publishing any target', async () => {
    const sourceBytes = await fs.readFile(archive), entries = decodeZip(sourceBytes), baseManifest = JSON.parse(entries.get('manifest.json').toString('utf8'));
    for (const original of originals) {
      const copy = new Map(entries), manifest = structuredClone(baseManifest), object = manifest.objects.find(o => o.key === original.key), algorithm = original.algorithm;
      object.metadata.checksums[algorithm] = '0'.repeat(original.checksums[algorithm].length);
      copy.set('manifest.json', Buffer.from(JSON.stringify(manifest) + '\n'));
      const label = algorithm + '-' + (original.bytes.length ? 'binary' : 'empty'), badArchive = path.join(directory, 'bad-' + label + '.zip'), absent = path.join(directory, 'bad-' + label);
      await fs.writeFile(badArchive, encodeZip([...copy].map(([name, bytes]) => ({ name, bytes }))), { flag: 'wx' });
      const validation = await cli('bad-validate-' + label, ['validate', '--archive', badArchive], 1); assert.ok(validation.includes('.checksums.' + algorithm));
      const restoration = await cli('bad-restore-' + label, ['restore', '--archive', badArchive, '--target', absent, '--operation-id', 'bad-' + label], 1); assert.ok(restoration.includes('.checksums.' + algorithm));
      await assert.rejects(fs.stat(absent), { code: 'ENOENT' });
      assert.deepEqual(await fingerprintLocalState(source), beforeSource);
    }
  });
} catch (error) { failure = error.stack || error.message; process.exitCode = 1; }
finally { await stop(); }
const sourceAfter = await inventory();
const report = { completed: !failure, failure, startedAt: began, finishedAt: new Date().toISOString(), command: [process.execPath, ...process.argv.slice(1)], sourceTreeSha256: sourceInventory.sourceTreeSha256, sourceAfterTreeSha256: sourceAfter.sourceTreeSha256, sourceStable: sourceAfter.sourceTreeSha256 === sourceInventory.sourceTreeSha256, directory, checks, passed: checks.filter(c => c.status === 'PASS').length, failed: checks.filter(c => c.status === 'FAIL').length, commands, nativeOriginals: originals, supportedExplicitAlgorithms: algorithms, syntheticOnly: true, outboundDisabled: true, runtimeDestroyed: true };
await fs.writeFile(path.join(directory, 'summary.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ completed: report.completed, passed: report.passed, failed: report.failed, commands: commands.length, directory, failure }));
