#!/usr/bin/env node
// Verify immutable review inputs and preserve the complete first release package.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeZip, sha256 } from './package-local-project.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const handoff = path.resolve(root, '../handoff-v022');
const inputs = path.join(handoff, 'root-review/review1-input');
const inputManifest = JSON.parse(await readFile(path.join(inputs, 'MANIFEST.json'), 'utf8'));
assert.equal(inputManifest.sourceTreeSha256, '7c2540b3545fd65614ea675b5dc26f480a46895e6d6fd55ee28c0fc3d731e0d4');
const files = [];
async function inspect(filename, relative, expected) {
  const bytes = await readFile(filename), hash = sha256(bytes);
  if (expected) assert.equal(hash, expected, relative);
  files.push({ path: relative, bytes: bytes.length, sha256: hash });
}
for (const item of inputManifest.files) await inspect(path.join(inputs, item.path), 'root-review/review1-input/' + item.path, item.sha256);
await inspect(path.join(inputs, 'MANIFEST.json'), 'root-review/review1-input/MANIFEST.json');
for (const line of (await readFile(path.join(handoff, 'SHA256SUMS'), 'utf8')).trim().split('\n')) {
  const match = /^([a-f0-9]{64})  (.+)$/u.exec(line.trim()); assert.ok(match);
  const filename = path.resolve(handoff, match[2]); assert.ok(filename.startsWith(handoff + path.sep));
  await inspect(filename, match[2], match[1]);
}
await inspect(path.join(handoff, 'SHA256SUMS'), 'SHA256SUMS');
await inspect(path.join(handoff, 'BASELINE-v021-source.zip'), 'BASELINE-v021-source.zip', 'a40e2bab6d8d13c01da447a9845063e8356d618daf9ed0db4466f5d103e52d4c');
await inspect(path.join(handoff, 'BASELINE-v021-manifest.json'), 'BASELINE-v021-manifest.json');
const originalZip = await readFile(path.join(handoff, 'QALA-Atlas-0.22.0-source.zip'));
assert.equal(sha256(originalZip), 'af6a39a6c7ee86537b1df845296f2d17254d8619f8084a60d3b91c40d9eac126');
const sourceManifest = JSON.parse(await readFile(path.join(handoff, 'source-manifest.json'), 'utf8'));
assert.equal(sourceManifest.sourceTreeSha256, inputManifest.sourceTreeSha256); assert.equal(sourceManifest.files.length, 802);
const source = decodeZip(originalZip);
for (const entry of sourceManifest.files) assert.equal(sha256(source.get('QALA_Atlas/' + entry.path)), entry.sha256, entry.path);
const snapshot = files.sort((a, b) => a.path.localeCompare(b.path));
const directory = path.join(root, 'outputs'); await mkdir(directory, { recursive: true });
const baseline = path.join(directory, 'review1-protection-before.json');
if (process.argv[2] === 'check') {
  assert.deepEqual(snapshot, JSON.parse(await readFile(baseline, 'utf8')).files);
  const report = { passed: true, checkedAt: new Date().toISOString(), firstPackageAndInputFiles: files.length, firstZipSha256: sha256(originalZip), firstSourceFiles: 802, firstSourceTreeSha256: sourceManifest.sourceTreeSha256, independentInputFiles: inputManifest.files.length, snapshotSha256: sha256(Buffer.from(JSON.stringify(snapshot))) };
  await writeFile(path.join(directory, `review1-protection-check-${Date.now()}.json`), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' }); console.log(JSON.stringify(report));
} else {
  await writeFile(baseline, JSON.stringify({ capturedAt: new Date().toISOString(), files: snapshot }, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ captured: true, files: snapshot.length, sourceFiles: sourceManifest.files.length, inputFiles: inputManifest.files.length }));
}
