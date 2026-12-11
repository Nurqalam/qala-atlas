#!/usr/bin/env node
// Preserve the complete REVIEW1 handoff and immutable independent REVIEW2 inputs.
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeZip, sha256 } from './package-local-project.mjs';

const root = fileURLToPath(new URL('../', import.meta.url)), handoff = path.resolve(root, '../handoff-v022');
const inputs = path.join(handoff, 'root-review/review2-input'), review1 = path.join(handoff, 'review1');
const files = [];
async function inspect(filename, relative, expected) {
  const bytes = await readFile(filename), hash = sha256(bytes); if (expected) assert.equal(hash, expected, relative);
  files.push({ path: relative.split(path.sep).join('/'), bytes: bytes.length, sha256: hash });
}
async function tree(directory, prefix) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    assert.equal(entry.isSymbolicLink(), false); const filename = path.join(directory, entry.name), relative = path.join(prefix, entry.name);
    if (entry.isDirectory()) await tree(filename, relative); else if (entry.isFile()) await inspect(filename, relative);
  }
}
await tree(review1, 'review1');
const input = JSON.parse(await readFile(path.join(inputs, 'MANIFEST.json'), 'utf8'));
assert.equal(input.sourceTreeSha256, '5f129f3b106c2565f20524c5eb7a21e3431541309e97f2fa484de7b1dd979565');
for (const entry of input.files) await inspect(path.join(inputs, entry.path), 'root-review/review2-input/' + entry.path, entry.sha256);
await inspect(path.join(inputs, 'MANIFEST.json'), 'root-review/review2-input/MANIFEST.json');
const manifest = JSON.parse(await readFile(path.join(review1, 'source-manifest.json'), 'utf8'));
assert.equal(manifest.files.length, 810); assert.equal(manifest.sourceTreeSha256, input.sourceTreeSha256);
const bytes = await readFile(path.join(review1, 'QALA-Atlas-0.22.0-source.zip'));
assert.equal(sha256(bytes), 'fd7bd6c8aee3e7c70002b2fa0936d1fd983042450068de3368fbddaf6b9e02e4');
const source = decodeZip(bytes);
for (const entry of manifest.files) assert.equal(sha256(source.get('QALA_Atlas/' + entry.path)), entry.sha256, entry.path);
const snapshot = files.sort((a, b) => a.path.localeCompare(b.path)), directory = path.join(root, 'outputs'); await mkdir(directory, { recursive: true });
const baseline = path.join(directory, 'review2-protection-before.json');
if (process.argv[2] === 'check') {
  assert.deepEqual(snapshot, JSON.parse(await readFile(baseline, 'utf8')).files);
  const report = { passed: true, checkedAt: new Date().toISOString(), files: snapshot.length, completeReview1Files: snapshot.filter(item => item.path.startsWith('review1/')).length, independentInputFiles: input.files.length, sourceFiles: 810, sourceTreeSha256: manifest.sourceTreeSha256, zipSha256: sha256(bytes), snapshotSha256: sha256(Buffer.from(JSON.stringify(snapshot))) };
  await writeFile(path.join(directory, `review2-protection-check-${Date.now()}.json`), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' }); console.log(JSON.stringify(report));
} else {
  await writeFile(baseline, JSON.stringify({ capturedAt: new Date().toISOString(), files: snapshot }, null, 2) + '\n', { flag: 'wx' }); console.log(JSON.stringify({ captured: true, files: snapshot.length, sourceFiles: 810, inputFiles: input.files.length }));
}
