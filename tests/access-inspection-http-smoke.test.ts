import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./access-inspection-http-smoke.mjs', import.meta.url));
const project = fileURLToPath(new URL('../', import.meta.url));
async function files(context: TestContext) {
  const directory = await mkdtemp(path.join(tmpdir(), 'qala-inspection-smoke-guard-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  return { checkpoint: path.join(directory, 'checkpoint.json'), out: path.join(directory, 'proof.json') };
}
function invoke(checkpoint: string, out: string, base = 'http://127.0.0.1:1', phase = 'run') {
  return spawnSync(process.execPath, [script, '--phase', phase, '--base', base, '--checkpoint', checkpoint, '--out', out], { encoding: 'utf8', timeout: 5000 });
}

test('HTTP inspection harness rejects hosted URLs and ambiguous or project-owned output paths before any request', async context => {
  const { checkpoint, out } = await files(context);
  const invalidUrl = invoke(checkpoint, out, 'https://example.test');
  assert.equal(invalidUrl.status, 1); assert.match(invalidUrl.stderr, /Only an explicit http:\/\/127\.0\.0\.1:PORT/);
  const sameFile = invoke(checkpoint, checkpoint);
  assert.equal(sameFile.status, 1); assert.match(sameFile.stderr, /different files/);
  const inside = invoke(path.join(project, 'outputs', 'must-not-write-access-checkpoint.json'), out);
  assert.equal(inside.status, 1); assert.match(inside.stderr, /outside the source project/);
  await assert.rejects(readFile(checkpoint), { code: 'ENOENT' });
  await assert.rejects(readFile(out), { code: 'ENOENT' });
});

test('HTTP inspection harness never overwrites a pre-existing proof or creates its checkpoint on that failure', async context => {
  const { checkpoint, out } = await files(context);
  const sentinel = 'existing proof must survive'; await writeFile(out, sentinel);
  const result = invoke(checkpoint, out);
  assert.equal(result.status, 1); assert.match(result.stderr, /EEXIST/);
  assert.equal(await readFile(out, 'utf8'), sentinel);
  await assert.rejects(readFile(checkpoint), { code: 'ENOENT' });
});

test('HTTP inspection harness refuses an existing run checkpoint and records only a new failure proof', async context => {
  const { checkpoint, out } = await files(context);
  const sentinel = 'existing checkpoint must survive'; await writeFile(checkpoint, sentinel);
  const result = invoke(checkpoint, out);
  assert.equal(result.status, 1); assert.match(result.stderr, /EEXIST/);
  assert.equal(await readFile(checkpoint, 'utf8'), sentinel);
  const proof = JSON.parse(await readFile(out, 'utf8'));
  assert.equal(proof.result, 'FAIL'); assert.equal(proof.passed, 0); assert.deepEqual(proof.checks, []);
});
