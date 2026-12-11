#!/usr/bin/env node
// Finite synthetic archive/restore measurement. Bulk seeding is excluded from timings.
import assert from 'node:assert/strict';
import { createReviewTool } from './archive-review1-tool.mjs';
import { spawn } from 'node:child_process';
import { randomFillSync, randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Miniflare, Log, LogLevel } from 'miniflare';
import { decodeZip, sha256 } from '../scripts/package-local-project.mjs';
import { filesBelow, fingerprint, today } from './operations-test-runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const [source, requested] = process.argv.slice(2);
for (const p of [source, requested]) { assert.ok(p && path.isAbsolute(p)); assert.match(path.relative(path.join(root, 'outputs'), p), /^archive-[^\\/]+(?:[\\/].*)?$/u); }
const directory = path.resolve(requested), instance = path.join(directory, 's'), archive = path.join(directory, 'data.zip'), target = path.join(directory, 'r');
const checks = [], measurements = [], commands = [], startedAt = new Date().toISOString();
let runtime, failure, seeded, artifact;
await mkdir(directory); const tool = path.join(directory, 't'); await createReviewTool(tool);
async function command(label, args) {
  const started = performance.now(), commandAt = new Date().toISOString(), child = spawn(process.execPath, ['scripts/local-archive.mjs', ...args, '--log', path.join(directory, label + '.json')], { cwd: tool, windowsHide: true, env: { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_CF_FETCH_ENABLED: 'false' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const chunks = []; for (const stream of [child.stdout, child.stderr]) stream.on('data', value => chunks.push(value));
  const exitCode = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  const output = Buffer.concat(chunks), log = path.join(directory, label + '.log'), durationMs = performance.now() - started; await writeFile(log, output, { flag: 'wx' });
  const result = { label, cwd: tool, command: [process.execPath, 'scripts/local-archive.mjs', ...args], startedAt: commandAt, finishedAt: new Date().toISOString(), durationMs, exitCode, log, bytes: output.length, sha256: sha256(output) }; commands.push(result); measurements.push({ label, durationMs, exitCode });
  assert.equal(exitCode, 0, output.toString('utf8').slice(-2000)); return JSON.parse(await readFile(path.join(directory, label + '.json'), 'utf8'));
}
async function check(name, action) { try { await action(); checks.push({ name, result: 'PASS' }); console.log('PASS ' + name); } catch (error) { checks.push({ name, result: 'FAIL', error: error.message }); throw error; } }
async function start(instanceRoot, application) {
  assert.equal(runtime, undefined);
  const server = path.join(root, 'dist/server'), config = JSON.parse(await readFile(path.join(server, 'wrangler.json'), 'utf8')), names = (await filesBelow(server)).filter(name => /\.(?:m?js)$/u.test(name)); names.splice(names.indexOf('index.js'), 1); names.unshift('index.js');
  runtime = new Miniflare({ ...(application ? { rootPath: root, modulesRoot: server, modules: names.map(name => ({ type: 'ESModule', path: path.join(server, name) })), assets: { directory: path.resolve(server, config.assets.directory), binding: config.assets.binding, routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true } } } : { modules: true, script: 'export default {fetch(){return new Response("Synthetic measurement helper",{status:404});}}' }),
    name: 'qala-archive-load', compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags, cf: false, host: '127.0.0.1', port: 0, log: new Log(LogLevel.ERROR),
    d1Databases: { DB: '00000000-0000-4000-8000-000000000000' }, d1Persist: path.join(instanceRoot, '.wrangler/state/v3/d1'), r2Buckets: { BUCKET: 'site-creator-r2' }, r2Persist: path.join(instanceRoot, '.wrangler/state/v3/r2'), outboundService: async () => new Response('External network disabled.', { status: 502 }) });
}
async function stop() { if (runtime) { await runtime.dispose(); runtime = undefined; } }
async function snapshot() {
  const db = await runtime.getD1Database('DB'), rows = {};
  for (const table of ['workspaces', 'object_types', 'entities', 'relations', 'module_records', 'access_grants', 'workspace_members', 'workspace_invitations', 'd1_migrations']) { const list = (await db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).results; rows[table] = { count: list.length, sha256: sha256(JSON.stringify(list)) }; }
  const bucket = await runtime.getR2Bucket('BUCKET'), objects = []; let cursor;
  do { const page = await bucket.list({ limit: 1000, ...(cursor ? { cursor } : {}) }); for (const listed of page.objects) { const object = await bucket.get(listed.key), bytes = new Uint8Array(await object.arrayBuffer()); objects.push({ key: object.key, bytes: bytes.length, sha256: sha256(bytes), httpMetadata: object.httpMetadata, customMetadata: object.customMetadata }); } cursor = page.truncated ? page.cursor : undefined; } while (cursor);
  return { rows, objects: objects.sort((a, b) => a.key.localeCompare(b.key)) };
}
try {
  await check('A fresh synthetic copy receives 1000 additional work records and ten incompressible 1 MiB R2 objects', async () => {
    const baseline = JSON.parse(await readFile(path.resolve(root, '../handoff-v025/BASELINE-v024-review1-manifest.json'), 'utf8')), entries = decodeZip(await readFile(path.resolve(root, '../handoff-v025/BASELINE-v024-review1-source.zip')));
    for (const file of baseline.files) { const bytes = entries.get('QALA_Atlas/' + file.path); assert.equal(sha256(bytes), file.sha256); const targetFile = path.join(instance, file.path); await mkdir(path.dirname(targetFile), { recursive: true }); await writeFile(targetFile, bytes, { flag: 'wx' }); }
    await cp(path.join(source, '.wrangler/state'), path.join(instance, '.wrangler/state'), { recursive: true, errorOnExist: true, force: false });
    await start(instance, true); artifact = await fingerprint(root);
    const db = await runtime.getD1Database('DB'), workspace = await db.prepare('SELECT id,owner_id FROM workspaces ORDER BY rowid LIMIT 1').first(), base = 'https://archive-load.invalid';
    const response = await runtime.dispatchFetch(base + '/api/workspace?workspaceId=' + workspace.id, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json', 'oai-authenticated-user-id': workspace.owner_id, 'oai-authenticated-user-email': 'archive-load@qala.test' }, body: JSON.stringify({ action: 'work.create', work: { entityId: 'building-18', title: 'Synthetic load template', description: 'Valid ordinary work before controlled bulk test seed.', status: 'planned', priority: 'normal', contractorId: null, dueDate: today, plannedAmount: null, actualAmount: 0, source: 'Synthetic bounded archive measurement.' } }) });
    assert.equal(response.status, 200, await response.clone().text()); const payload = await response.json(), work = payload.state.works.find(row => row.title === 'Synthetic load template'); assert.ok(work);
    for (let offset = 0; offset < 1000; offset += 50) await db.batch(Array.from({ length: 50 }, (_, n) => { const record = { ...work, id: 'archive-load-work-' + (offset + n), title: 'Synthetic archive work ' + (offset + n) }; return db.prepare('INSERT INTO module_records (workspace_id,collection,id,entity_id,payload) VALUES (?,?,?,?,?)').bind(workspace.id, 'works', record.id, record.entityId, JSON.stringify(record)); }));
    await db.prepare('UPDATE workspaces SET revision=revision+1 WHERE id=?').bind(workspace.id).run();
    const bucket = await runtime.getR2Bucket('BUCKET'); for (let n = 0; n < 10; n++) await bucket.put('archive-load/incompressible-' + n, randomFillSync(Buffer.alloc(1024 * 1024)), { httpMetadata: { contentType: 'application/octet-stream' }, customMetadata: { purpose: 'Synthetic archive measurement', ordinal: String(n) } });
    seeded = await snapshot(); assert.ok(seeded.rows.module_records.count > 1000); assert.ok(seeded.objects.reduce((sum, object) => sum + object.bytes, 0) >= 10 * 1024 * 1024); await stop();
  });
  await check('Actual stopped backup, read-only validate and new-target restore have separately measured CLI wall time', async () => {
    await command('backup', ['backup', '--source', instance, '--output', archive, '--operation-id', randomUUID()]);
    await command('validate', ['validate', '--archive', archive, '--target', target]);
    await command('restore', ['restore', '--archive', archive, '--target', target, '--operation-id', randomUUID()]);
  });
  await check('A new verification runtime reads the complete measured restored tables and every original byte', async () => {
    await start(target, false); assert.deepEqual(await snapshot(), seeded); await stop(); await start(target, false); assert.deepEqual(await snapshot(), seeded); await stop();
  });
} catch (error) { failure = error.stack || error.message; console.error(failure); process.exitCode = 1; }
finally {
  await stop(); let archiveInfo = null; try { archiveInfo = { bytes: (await stat(archive)).size, sha256: sha256(await readFile(archive)) }; } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const result = { completed: !failure, failure, startedAt, finishedAt: new Date().toISOString(), directory, command: [process.execPath, ...process.argv.slice(1)], hardware: { platform: process.platform, arch: process.arch, release: os.release(), cpuModel: os.cpus()[0]?.model, logicalCpuCount: os.cpus().length, totalMemoryBytes: os.totalmem(), node: process.versions.node }, methodology: 'One finite end-to-end cycle; sequential CLI subprocess wall durations include startup, schema/hash validation, publication and restore read-back. Synthetic bulk seeding and verification runtime reads are excluded. No warm statistical benchmark, SLA or native workerd memory claim.', profile: { additionalWorkRecords: 1000, additionalOriginalObjects: 10, additionalOriginalBytes: 10 * 1024 * 1024, allWorkspaces: true, bulkSeedUsedOnlySyntheticFixture: true }, artifact, seeded, archive: archiveInfo, measurements, commands, passed: checks.filter(c => c.result === 'PASS').length, failed: checks.filter(c => c.result === 'FAIL').length, checks, browser: false, syntheticOnly: true };
  await writeFile(path.join(directory, 'summary.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' }); console.log(JSON.stringify({ completed: result.completed, passed: result.passed, failed: result.failed, directory, measurements, archive: archiveInfo }));
}
