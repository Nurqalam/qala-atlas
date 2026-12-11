#!/usr/bin/env node
// Runs the production build unchanged in an isolated Miniflare/workerd test runtime.
// It never reaches the managed preview, a hosted Site, or the user's Windows data.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Log, LogLevel, Miniflare } from 'miniflare';
import { runMandateLifecycleSmoke } from './mandate-lifecycle-smoke.mjs';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const usage = 'node tests/mandate-worker-smoke.mjs --state ABSOLUTE_NEW_TEST_DIRECTORY --output-prefix ABSOLUTE_PREFIX_IN_OUTPUTS';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const outside = (root, candidate) => { const relative = path.relative(root, candidate); return relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative); };

async function externalPath(value) {
  const allowed = path.resolve(projectRoot, 'outputs');
  if (!value || !path.isAbsolute(value) || outside(allowed, path.resolve(value)) || path.resolve(value) === allowed) throw new Error('Test state and reports must be explicit absolute paths strictly inside this worktree outputs directory.');
  await mkdir(allowed, { recursive: true });
  const canonicalAllowed = await realpath(allowed);
  const canonicalProject = await realpath(projectRoot);
  if (canonicalAllowed !== path.resolve(canonicalProject, 'outputs')) throw new Error('The outputs directory may not redirect outside this worktree.');
  let ancestor = path.dirname(value);
  while (true) {
    try {
      const actual = await realpath(ancestor);
      const resolved = path.resolve(actual, path.relative(ancestor, value));
      if (outside(canonicalAllowed, resolved) || resolved === canonicalAllowed) throw new Error('Test path resolves outside this worktree outputs directory.');
      break;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = path.dirname(ancestor); if (parent === ancestor) throw error; ancestor = parent;
    }
  }
  await mkdir(path.dirname(value), { recursive: true });
  return path.join(await realpath(path.dirname(value)), path.basename(value));
}
async function filesBelow(root, prefix = '') {
  const files = [];
  for (const entry of await readdir(path.join(root, prefix), { withFileTypes: true })) {
    const relative = path.join(prefix, entry.name);
    if (entry.isSymbolicLink()) throw new Error('Compiled Worker tree may not contain symbolic links.');
    if (entry.isDirectory()) files.push(...await filesBelow(root, relative));
    else if (entry.isFile()) files.push(relative);
  }
  return files.sort();
}
async function fingerprint(serverRoot, migrations) {
  const files = await filesBelow(serverRoot), digest = createHash('sha256');
  for (const file of files) { digest.update(file.split(path.sep).join('/') + '\0'); digest.update(await readFile(path.join(serverRoot, file))); digest.update('\0'); }
  return { entrySha256: sha256(await readFile(path.join(serverRoot, 'index.js'))), serverTreeSha256: digest.digest('hex'), serverFiles: files.length, migrationsSha256: sha256(migrations.map(item => item.name + '\0' + item.sql).join('\0')) };
}

export async function runMandateWorkerSmoke({ statePath: mandateedState, outputPrefix: mandateedPrefix }) {
  const startedAt = new Date().toISOString(), phases = [];
  let runtime, summaryHandle, statePath, outputPrefix, artifact, proofPaths, outcome;
  async function writeSummary(value) { await summaryHandle.truncate(0); await summaryHandle.write(JSON.stringify(value, null, 2) + '\n', 0, 'utf8'); await summaryHandle.sync(); }
  try {
    statePath = await externalPath(mandateedState); outputPrefix = await externalPath(mandateedPrefix);
    if (!outside(statePath, outputPrefix)) throw new Error('Proofs must be outside the isolated test-state directory.');
    proofPaths = { checkpoint: outputPrefix + '-checkpoint.json', run: outputPrefix + '-run.json', restart: outputPrefix + '-verify-restart.json', summary: outputPrefix + '-summary.json' };
    for (const filename of Object.values(proofPaths)) {
      try { await stat(filename); throw new Error('Refusing to overwrite existing proof: ' + path.basename(filename)); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    summaryHandle = await open(proofPaths.summary, 'wx', 0o600);
    await mkdir(statePath, { mode: 0o700 }); // Intentionally refuses existing state. No resets or cleanup.
    const serverRoot = path.join(projectRoot, 'dist/server');
    const manifest = JSON.parse(await readFile(path.join(serverRoot, 'wrangler.json'), 'utf8'));
    assert.equal(manifest.main, 'index.js'); assert.ok(manifest.compatibility_date);
    assert.ok(manifest.d1_databases?.some(item => item.binding === 'DB')); assert.ok(manifest.r2_buckets?.some(item => item.binding === 'BUCKET'));
    const migrationDirectory = path.join(projectRoot, 'drizzle'), migrations = [];
    for (const name of (await readdir(migrationDirectory)).filter(name => /^\d+.*\.sql$/.test(name)).sort()) migrations.push({ name, sql: await readFile(path.join(migrationDirectory, name), 'utf8') });
    assert.ok(migrations.length); artifact = await fingerprint(serverRoot, migrations);
    const compiledModules = (await filesBelow(serverRoot)).filter(file => /\.(?:m?js)$/.test(file));
    compiledModules.splice(compiledModules.indexOf('index.js'), 1); compiledModules.unshift('index.js');
    const runtimeOptions = {
      rootPath: projectRoot, name: 'qala-mandate-isolated-test', modulesRoot: serverRoot,
      modules: compiledModules.map(file => ({ type: 'ESModule', path: path.join(serverRoot, file) })),
      compatibilityDate: manifest.compatibility_date, compatibilityFlags: manifest.compatibility_flags,
      host: '127.0.0.1', port: 0, cf: false, log: new Log(LogLevel.ERROR),
      d1Databases: { DB: 'qala-mandate-isolated-db' }, d1Persist: path.join(statePath, 'd1'),
      r2Buckets: { BUCKET: 'qala-mandate-isolated-files' }, r2Persist: path.join(statePath, 'r2'),
      assets: { directory: path.resolve(serverRoot, manifest.assets.directory), binding: manifest.assets.binding, routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true } },
      outboundService: async () => new Response('External requests are disabled in this isolated integration test.', { status: 502 }),
    };
    runtime = new Miniflare(runtimeOptions);
    const db = await runtime.getD1Database('DB');
    assert.equal(await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='workspaces'").first(), null, 'Test database must be empty.');
    for (const migration of migrations) await db.batch(migration.sql.split('--> statement-breakpoint').map(sql => sql.trim()).filter(Boolean).map(sql => db.prepare(sql)));
    const transport = async (url, init) => {
      if (new URL(url).origin !== 'https://qala-mandate-worker.invalid') throw new Error('Only the synthetic isolated origin is allowed.');
      const request = new Request(url, init);
      return runtime.dispatchFetch(url, { method: request.method, headers: request.headers, redirect: 'error', signal: init.signal, ...(request.body ? { body: new Uint8Array(await request.arrayBuffer()) } : {}) });
    };
    const readStorageSnapshot = async workspaceId => {
      assert.match(workspaceId, /^ws_[a-f0-9]{32}$/);
      const liveDb = await runtime.getD1Database('DB'), collections = {};
      const result = await liveDb.prepare("SELECT collection,id,entity_id,payload FROM module_records WHERE workspace_id=? AND collection IN ('mandates','mandateEvents','mandateReceipts') ORDER BY collection,id").bind(workspaceId).all();
      for (const name of ['mandates', 'mandateEvents', 'mandateReceipts']) {
        const rows = result.results.filter(row => row.collection === name), bytes = Buffer.from(JSON.stringify(rows), 'utf8');
        collections[name] = { rows: rows.length, bytes: bytes.length, sha256: sha256(bytes) };
      }
      return { encoding: 'UTF-8 JSON of ordered D1 rows preserving exact payload strings', collections, allRowsSha256: sha256(JSON.stringify(result.results)) };
    };
    // This fault injection is scoped to this new test DB and one synthetic original, restored in finally.
    const withMissingOriginal = async (workspaceId, documentId, execute) => {
      assert.match(workspaceId, /^ws_[a-f0-9]{32}$/); assert.equal(typeof execute, 'function');
      const liveDb = await runtime.getD1Database('DB');
      const ownerId = await liveDb.prepare('SELECT owner_id FROM workspaces WHERE id=?').bind(workspaceId).first('owner_id');
      assert.match(ownerId || '', /^mandate-qa-owner-[a-f0-9-]{36}$/);
      const raw = await liveDb.prepare("SELECT payload FROM module_records WHERE workspace_id=? AND collection='documents' AND id=?").bind(workspaceId, documentId).first('payload');
      const document = JSON.parse(raw || 'null'); assert.ok(document?.fileKey); assert.match(document.filename, /^mandate-house18-[a-f0-9-]{36}\.txt$/);
      const bucket = await runtime.getR2Bucket('BUCKET'), original = await bucket.get(document.fileKey); assert.ok(original);
      const bytes = new Uint8Array(await original.arrayBuffer()); await bucket.delete(document.fileKey);
      try { assert.equal(await bucket.head(document.fileKey), null); return await execute(); }
      finally { await bucket.put(document.fileKey, bytes, { httpMetadata: original.httpMetadata, customMetadata: original.customMetadata }); }
    };
    const common = { checkpointPath: proofPaths.checkpoint, transport, readStorageSnapshot, withMissingOriginal, workerArtifact: artifact };
    const first = await runMandateLifecycleSmoke({ ...common, phase: 'run', outPath: proofPaths.run });
    phases.push({ phase: 'run', completed: first.completed, passed: first.passed, failed: first.failed });
    if (!first.completed) throw new Error('Mandate lifecycle failed; see the separate run proof.');
    await runtime.dispose(); runtime = undefined;
    const stoppedAt = new Date().toISOString();
    assert.deepEqual(await fingerprint(serverRoot, migrations), artifact, 'Compiled Worker must not change before restart verification.');
    runtime = new Miniflare(runtimeOptions);
    const restartedAt = new Date().toISOString();
    const second = await runMandateLifecycleSmoke({ ...common, phase: 'verify-restart', outPath: proofPaths.restart });
    phases.push({ phase: 'verify-restart', completed: second.completed, passed: second.passed, failed: second.failed });
    if (!second.completed) throw new Error('Mandate restart verification failed; see its separate proof.');
    outcome = {
      format: 'qala-mandate-worker-integration-v1', completed: true, startedAt, finishedAt: new Date().toISOString(),
      environment: 'Unchanged compiled application Worker in isolated Miniflare/workerd, persistent test D1 and R2, five synthetic identities and three original test files. Outbound network disabled. No managed preview, production data or real hosted sign-in used. Attachment downloads are checked by byte length and SHA-256 before and after a new runtime instance.',
      node: process.version, platform: process.platform, artifact, statePath, proofPaths, phases,
      restart: { stoppedAt, restartedAt, newRuntimeInstance: true }, workspaceId: first.workspaceId, snapshot: second.snapshot,
    };
    await writeSummary(outcome); console.log(JSON.stringify({ completed: true, phases, workspaceId: first.workspaceId }));
  } catch (error) {
    outcome = { format: 'qala-mandate-worker-integration-v1', completed: false, startedAt, finishedAt: new Date().toISOString(), statePath, artifact, proofPaths, phases, error: error instanceof Error ? error.message : String(error) };
    if (summaryHandle) await writeSummary(outcome);
    console.error(outcome.error);
  } finally {
    if (runtime) {
      try { await runtime.dispose(); }
      catch (error) {
        const cleanupError = error instanceof Error ? error.message : String(error);
        console.error('Isolated runtime cleanup failed: ' + cleanupError);
        outcome = { ...outcome, completed: false, cleanupError };
        if (summaryHandle) await writeSummary(outcome);
      }
    }
    if (summaryHandle) await summaryHandle.close();
  }
  return outcome;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  try {
    if (process.argv.length === 3 && ['--help', '-h'].includes(process.argv[2])) console.log(usage);
    else {
      const options = {};
      for (let index = 2; index < process.argv.length; index += 2) {
        const key = process.argv[index], value = process.argv[index + 1];
        if (!['--state', '--output-prefix'].includes(key) || !value || Object.hasOwn(options, key)) throw new Error(usage);
        options[key] = value;
      }
      const result = await runMandateWorkerSmoke({ statePath: options['--state'], outputPrefix: options['--output-prefix'] });
      if (!result?.completed) process.exitCode = 1;
    }
  } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
}
