import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./chairman-http-smoke.mjs', import.meta.url));
const workerScript = fileURLToPath(new URL('./chairman-worker-smoke.mjs', import.meta.url));
const project = fileURLToPath(new URL('../', import.meta.url));
async function files(context: TestContext) {
  const directory = await mkdtemp(path.join(tmpdir(), 'qala-chairman-smoke-guard-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  return { checkpoint: path.join(directory, 'checkpoint.json'), out: path.join(directory, 'proof.json') };
}
async function invoke(checkpoint: string, out: string, base = 'http://127.0.0.1:1', phase = 'run') {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ['--experimental-strip-types', script, '--phase', phase, '--checkpoint', checkpoint, '--out', out], {
      env: { ...process.env, QALA_TEST_BASE: base }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000,
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', reject); child.once('close', status => resolve({ status, stdout, stderr }));
  });
}
async function server(context: TestContext, handle: (request: IncomingMessage, response: ServerResponse) => void) {
  const instance = createServer(handle);
  await new Promise<void>(resolve => instance.listen(0, '127.0.0.1', resolve));
  context.after(() => new Promise<void>((resolve, reject) => instance.close(error => error ? reject(error) : resolve())));
  const address = instance.address(); assert.ok(address && typeof address === 'object');
  return `http://127.0.0.1:${address.port}`;
}

test('chairman harness rejects hosted or ambiguous origins and project-owned output paths before a request', async context => {
  const { checkpoint, out } = await files(context);
  for (const base of ['https://example.test', 'http://127.0.0.1:1@elsewhere.test', 'http://127.0.0.1:4173/path', 'http://127.0.0.1:65536']) {
    const result = await invoke(checkpoint, out, base); assert.equal(result.status, 1); assert.match(result.stderr, /Only an explicit QALA_TEST_BASE/);
  }
  const same = await invoke(checkpoint, checkpoint); assert.equal(same.status, 1); assert.match(same.stderr, /different files/);
  const inside = await invoke(path.join(project, 'outputs', 'must-not-write-chairman-checkpoint.json'), out);
  assert.equal(inside.status, 1); assert.match(inside.stderr, /outside the source project/);
  await assert.rejects(readFile(checkpoint), { code: 'ENOENT' }); await assert.rejects(readFile(out), { code: 'ENOENT' });
});

test('chairman harness preserves existing proof and checkpoint files instead of rerunning fixtures', async context => {
  const { checkpoint, out } = await files(context);
  await writeFile(out, 'Existing proof\n');
  const proof = await invoke(checkpoint, out); assert.equal(proof.status, 1); assert.match(proof.stderr, /EEXIST/);
  assert.equal(await readFile(out, 'utf8'), 'Existing proof\n'); await assert.rejects(readFile(checkpoint), { code: 'ENOENT' });
  await rm(out); await writeFile(checkpoint, 'Existing checkpoint\n');
  const result = await invoke(checkpoint, out); assert.equal(result.status, 1); assert.match(result.stderr, /EEXIST/);
  assert.equal(await readFile(checkpoint, 'utf8'), 'Existing checkpoint\n');
  const failure = JSON.parse(await readFile(out, 'utf8')); assert.equal(failure.identitiesVerified, false); assert.equal(failure.completed, false);
});

test('chairman harness refuses collapsed identities without making any POST or keeping a misleading checkpoint', async context => {
  const { checkpoint, out } = await files(context), requests: string[] = [];
  let fixedWorkspace: string | undefined;
  const base = await server(context, (request, response) => {
    requests.push(request.method + ' ' + request.url);
    fixedWorkspace ??= 'ws_' + createHash('sha256').update(String(request.headers['oai-authenticated-user-id'])).digest('hex').slice(0, 32);
    response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify({ meta: { workspaceId: fixedWorkspace, isOwner: true, role: 'owner', signedIn: true, storage: 'cloud' }, state: { revision: 1, entities: [] } }));
  });
  const result = await invoke(checkpoint, out, base); assert.equal(result.status, 1); assert.match(result.stderr, /independent synthetic identity/);
  assert.deepEqual(requests, ['GET /api/workspace', 'GET /api/workspace']);
  await assert.rejects(readFile(checkpoint), { code: 'ENOENT' });
  const failure = JSON.parse(await readFile(out, 'utf8'));
  assert.equal(failure.completed, false); assert.equal(failure.identitiesVerified, false); assert.equal(failure.failed, 1);
});

test('chairman harness never follows redirects carrying synthetic identity headers', async context => {
  const { checkpoint, out } = await files(context), requests: string[] = [];
  const base = await server(context, (request, response) => {
    requests.push(request.method + ' ' + request.url);
    response.writeHead(302, { Location: '/should-not-be-followed' }); response.end();
  });
  const result = await invoke(checkpoint, out, base); assert.equal(result.status, 1);
  assert.deepEqual(requests, ['GET /api/workspace']); await assert.rejects(readFile(checkpoint), { code: 'ENOENT' });
  const failure = JSON.parse(await readFile(out, 'utf8')); assert.equal(failure.identitiesVerified, false);
});

test('chairman restart verification rejects an incomplete checkpoint before contacting the server', async context => {
  const { checkpoint, out } = await files(context), requests: string[] = [];
  const base = await server(context, (request, response) => { requests.push(request.method + ' ' + request.url); response.writeHead(500); response.end(); });
  const original = JSON.stringify({ format: 'qala-chairman-http-smoke-v1', completed: false, base });
  await writeFile(checkpoint, original);
  const result = await invoke(checkpoint, out, base, 'verify-restart'); assert.equal(result.status, 1); assert.deepEqual(requests, []);
  assert.equal(await readFile(checkpoint, 'utf8'), original);
});

test('compiled-worker adapter refuses source-owned or existing test state without modifying it', async context => {
  const { checkpoint, out } = await files(context), directory = path.dirname(checkpoint);
  const invokeWorker = (state: string, prefix: string) => new Promise<{ status: number | null; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ['--experimental-strip-types', workerScript, '--state', state, '--output-prefix', prefix], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000 });
    let stderr = ''; child.stdout.resume(); child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', reject); child.once('close', status => resolve({ status, stderr }));
  });
  const inside = await invokeWorker(path.join(project, 'outputs', 'must-not-create-worker-state'), out);
  assert.equal(inside.status, 1); assert.match(inside.stderr, /outside the source project/);
  await assert.rejects(readFile(out + '-summary.json'), { code: 'ENOENT' });
  const stateFile = path.join(directory, 'existing-state'); await writeFile(stateFile, 'Preserve existing bytes\n');
  const existing = await invokeWorker(stateFile, out); assert.equal(existing.status, 1); assert.match(existing.stderr, /EEXIST/);
  assert.equal(await readFile(stateFile, 'utf8'), 'Preserve existing bytes\n');
  const summary = JSON.parse(await readFile(out + '-summary.json', 'utf8'));
  assert.equal(summary.completed, false); assert.deepEqual(summary.phases, []);
});
