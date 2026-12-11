#!/usr/bin/env node
// Executes the unchanged compiled Worker in an isolated Miniflare test runtime.
// This does not replace or access the managed browser preview or hosted authentication.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Log, LogLevel, Miniflare } from 'miniflare';
import { runChairmanSmoke } from './chairman-http-smoke.mjs';

const usage = 'node --experimental-strip-types tests/chairman-worker-smoke.mjs --state ABSOLUTE_NEW_TEST_DIRECTORY --output-prefix ABSOLUTE_PREFIX_OUTSIDE_PROJECT';
const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const startedAt = new Date().toISOString(), options = {};
let runtime, summaryHandle, statePath, outputPrefix, artifact;
const phases = [];
const sha256 = value => createHash('sha256').update(value).digest('hex');

function outside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative);
}
async function externalPath(value) {
  if (!value || !path.isAbsolute(value) || !outside(projectRoot, value)) throw new Error('Test state and output prefix must be explicit absolute paths outside the source project.');
  const canonicalRoot = await realpath(projectRoot);
  let ancestor = path.dirname(value);
  while (true) {
    try {
      const actual = await realpath(ancestor);
      if (!outside(canonicalRoot, path.resolve(actual, path.relative(ancestor, value)))) throw new Error('Test output resolves inside the source project.');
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
  const result = [];
  for (const entry of await readdir(path.join(root, prefix), { withFileTypes: true })) {
    const relative = path.join(prefix, entry.name);
    if (entry.isSymbolicLink()) throw new Error('Compiled Worker tree may not contain symbolic links.');
    if (entry.isDirectory()) result.push(...await filesBelow(root, relative));
    else if (entry.isFile()) result.push(relative);
  }
  return result.sort();
}
async function workerFingerprint(serverRoot, migrations) {
  const files = await filesBelow(serverRoot), digest = createHash('sha256');
  for (const file of files) {
    digest.update(file.split(path.sep).join('/') + '\0'); digest.update(await readFile(path.join(serverRoot, file))); digest.update('\0');
  }
  return {
    entrySha256: sha256(await readFile(path.join(serverRoot, 'index.js'))),
    serverTreeSha256: digest.digest('hex'), serverFiles: files.length,
    migrationsSha256: sha256(migrations.map(item => item.name + '\0' + item.sql).join('\0')),
  };
}
async function writeSummary(value) { await summaryHandle.writeFile(JSON.stringify(value, null, 2) + '\n'); await summaryHandle.sync(); }

try {
  if (process.argv.length === 3 && ['--help', '-h'].includes(process.argv[2])) { console.log(usage); process.exit(0); }
  for (let index = 2; index < process.argv.length; index += 2) {
    const key = process.argv[index], value = process.argv[index + 1];
    if (!['--state', '--output-prefix'].includes(key) || !value || Object.hasOwn(options, key)) throw new Error(usage);
    options[key] = value;
  }
  statePath = await externalPath(options['--state']); outputPrefix = await externalPath(options['--output-prefix']);
  if (!outside(statePath, outputPrefix)) throw new Error('Proofs must be outside the disposable test-state directory.');
  const proofPaths = { checkpoint: outputPrefix + '-checkpoint.json', run: outputPrefix + '-run.json', restart: outputPrefix + '-verify-restart.json', summary: outputPrefix + '-summary.json' };
  for (const file of Object.values(proofPaths)) {
    try { await stat(file); throw new Error('Refusing to overwrite an existing test artifact: ' + path.basename(file)); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  summaryHandle = await open(proofPaths.summary, 'wx', 0o600);
  // mkdir without recursive deliberately refuses previously used state; no reset or cleanup of user data.
  await mkdir(statePath, { mode: 0o700 });
  const serverRoot = path.join(projectRoot, 'dist/server');
  const manifest = JSON.parse(await readFile(path.join(serverRoot, 'wrangler.json'), 'utf8'));
  assert.equal(manifest.main, 'index.js'); assert.ok(manifest.compatibility_date);
  assert.ok(manifest.d1_databases?.some(item => item.binding === 'DB'));
  assert.ok(manifest.r2_buckets?.some(item => item.binding === 'BUCKET'));
  const migrationDirectory = path.join(projectRoot, 'drizzle'), migrations = [];
  for (const name of (await readdir(migrationDirectory)).filter(name => /^\d+.*\.sql$/.test(name)).sort()) migrations.push({ name, sql: await readFile(path.join(migrationDirectory, name), 'utf8') });
  assert.ok(migrations.length > 0); artifact = await workerFingerprint(serverRoot, migrations);
  // Vinext emits dynamic import dispatchers; Miniflare requires an explicit module inventory.
  const compiledModules = (await filesBelow(serverRoot)).filter(file => /\.(?:m?js)$/.test(file));
  compiledModules.splice(compiledModules.indexOf('index.js'), 1); compiledModules.unshift('index.js');
  const runtimeOptions = {
    rootPath: projectRoot, name: 'qala-chairman-isolated-test', modulesRoot: serverRoot,
    modules: compiledModules.map(file => ({ type: 'ESModule', path: path.join(serverRoot, file) })),
    compatibilityDate: manifest.compatibility_date, compatibilityFlags: manifest.compatibility_flags,
    host: '127.0.0.1', port: 0, cf: false, log: new Log(LogLevel.ERROR),
    d1Databases: { DB: 'qala-chairman-isolated-db' }, d1Persist: path.join(statePath, 'd1'),
    r2Buckets: { BUCKET: 'qala-chairman-isolated-files' }, r2Persist: path.join(statePath, 'r2'),
    assets: { directory: path.resolve(serverRoot, manifest.assets.directory), binding: manifest.assets.binding, routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true } },
    outboundService: async () => new Response('External requests are disabled in the isolated integration test.', { status: 502 }),
  };
  runtime = new Miniflare(runtimeOptions);
  const db = await runtime.getD1Database('DB');
  assert.equal(await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='workspaces'").first(), null, 'Test database must start empty.');
  for (const migration of migrations) {
    const statements = migration.sql.split('--> statement-breakpoint').map(sql => sql.trim()).filter(Boolean);
    await db.batch(statements.map(sql => db.prepare(sql)));
  }
  const common = { base: 'https://qala-worker.invalid', checkpointPath: proofPaths.checkpoint, transportKind: 'compiled-worker', workerArtifact: artifact };
  const transport = async (url, init) => {
    // Node's native fetch normally serializes FormData. Normalize through Request so
    // Miniflare's separate fetch implementation receives the same multipart bytes/header.
    const request = new Request(url, init);
    return runtime.dispatchFetch(url, {
      method: request.method, headers: request.headers, redirect: 'error', signal: init.signal,
      ...(request.body ? { body: new Uint8Array(await request.arrayBuffer()) } : {}),
    });
  };
  const first = await runChairmanSmoke({ ...common, phase: 'run', outPath: proofPaths.run, transport });
  phases.push({ phase: 'run', completed: first.completed, passed: first.passed, failed: first.failed });
  if (!first.completed) throw new Error('Compiled Worker lifecycle failed; see the separate run proof.');
  await runtime.dispose(); runtime = undefined;
  const stoppedAt = new Date().toISOString();
  assert.deepEqual(await workerFingerprint(serverRoot, migrations), artifact, 'Compiled Worker must not change between run and restart verification.');
  runtime = new Miniflare(runtimeOptions);
  const restartedAt = new Date().toISOString();
  const second = await runChairmanSmoke({ ...common, phase: 'verify-restart', outPath: proofPaths.restart, transport });
  phases.push({ phase: 'verify-restart', completed: second.completed, passed: second.passed, failed: second.failed });
  if (!second.completed) throw new Error('Compiled Worker restart verification failed; see its separate proof.');
  const summary = {
    format: 'qala-chairman-worker-integration-v1', completed: true, startedAt, finishedAt: new Date().toISOString(),
    environment: 'Isolated Miniflare/workerd runtime executes the compiled application unchanged; persisted test D1 and R2 survive dispose and a new Miniflare instance. Synthetic request identities do not prove hosted sign-in. Managed preview was not accessed or replaced.',
    node: process.version, platform: process.platform, artifact, statePath, proofPaths,
    restart: { stoppedAt, restartedAt, newRuntimeInstance: true }, phases, workspaceId: first.workspaceId, snapshot: second.snapshot,
  };
  await writeSummary(summary); console.log(JSON.stringify({ completed: true, phases, workspaceId: first.workspaceId }));
} catch (error) {
  if (summaryHandle) await writeSummary({ format: 'qala-chairman-worker-integration-v1', completed: false, startedAt, finishedAt: new Date().toISOString(), statePath, artifact, phases, error: error instanceof Error ? error.message : String(error) });
  console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1;
} finally {
  if (runtime) {
    try { await runtime.dispose(); }
    catch (error) { console.error('Test runtime cleanup failed: ' + (error instanceof Error ? error.message : String(error))); process.exitCode = 1; }
  }
  if (summaryHandle) await summaryHandle.close();
}
