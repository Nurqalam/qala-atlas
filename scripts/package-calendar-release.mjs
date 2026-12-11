#!/usr/bin/env node
// Full v0.22 source candidate, verified against accepted v0.21, with reproducible inventories.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPackage, decodeZip, inspectCandidate, sha256, verifyPackage } from './package-local-project.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const outputDirectory = process.argv[2];
const review1 = process.argv[3] === '--review1';
const review2 = process.argv[3] === '--review2';
assert.ok(outputDirectory && path.isAbsolute(outputDirectory), 'Use an explicit fresh output directory.');
const relative = path.relative(path.join(root, 'outputs'), outputDirectory);
assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'Stage the package inside this worktree outputs/.');
assert.equal(await realpath(path.dirname(outputDirectory)), path.resolve(path.dirname(outputDirectory)), 'Output parent must not be redirected.');
await mkdir(outputDirectory);
const baselineDirectory = path.resolve(root, '../handoff-v022');
const original = JSON.parse(await readFile(path.join(baselineDirectory, 'BASELINE-v021-manifest.json'), 'utf8'));
const originalZip = await readFile(path.join(baselineDirectory, 'BASELINE-v021-source.zip'));
assert.equal(sha256(originalZip), 'a40e2bab6d8d13c01da447a9845063e8356d618daf9ed0db4466f5d103e52d4c');
assert.equal(original.sourceTreeSha256, '9d946c419b5699b77e0c238df0195cf4fdb1816884b8dd5862975401486811e6');
const originalContents = decodeZip(originalZip);
for (const item of original.files) assert.equal(sha256(originalContents.get('QALA_Atlas/' + item.path) || originalContents.get(item.path)), item.sha256);
const created = await createPackage({ root, output: path.join(outputDirectory, 'QALA-Atlas-0.22.0-source.zip') });
const inspected = inspectCandidate(await readFile(created.output), created.sha256, created.baseCommit);
const verified = await verifyPackage({ archive: created.output, expectedSha256: created.sha256, expectedBase: created.baseCommit });
assert.equal(created.version, '0.22.0'); assert.equal(verified.fullSourceIncluded, true);
const files = inspected.manifest.files.filter(item => !['SOURCE_STATE.json', 'PROJECT_INVENTORY.md'].includes(item.path)).map(({ path: filename, bytes, sha256: digest }) => ({ path: filename, bytes, sha256: digest }));
const previous = new Map(original.files.map(item => [item.path, item]));
const current = new Map(files.map(item => [item.path, item]));
const missing = original.files.filter(item => !current.has(item.path)); assert.deepEqual(missing, [], 'Accepted sources must not disappear.');
const cumulativeChanged = files.filter(item => previous.get(item.path)?.sha256 !== item.sha256).map(item => ({ ...item, change: previous.has(item.path) ? 'modified' : 'added', previousSha256: previous.get(item.path)?.sha256 || null }));
let reviewManifest, reviewed;
const initialReviewZipSha256 = review2 ? 'fd7bd6c8aee3e7c70002b2fa0936d1fd983042450068de3368fbddaf6b9e02e4' : 'af6a39a6c7ee86537b1df845296f2d17254d8619f8084a60d3b91c40d9eac126';
if (review1 || review2) {
  const reviewedDirectory = review2 ? path.join(baselineDirectory, 'review1') : baselineDirectory;
  reviewManifest = JSON.parse(await readFile(path.join(reviewedDirectory, 'source-manifest.json'), 'utf8'));
  assert.equal(reviewManifest.sourceTreeSha256, review2 ? '5f129f3b106c2565f20524c5eb7a21e3431541309e97f2fa484de7b1dd979565' : '7c2540b3545fd65614ea675b5dc26f480a46895e6d6fd55ee28c0fc3d731e0d4');
  const reviewZip = await readFile(path.join(reviewedDirectory, 'QALA-Atlas-0.22.0-source.zip'));
  assert.equal(sha256(reviewZip), initialReviewZipSha256);
  const reviewedFiles = decodeZip(reviewZip);
  for (const entry of reviewManifest.files) { assert.equal(sha256(reviewedFiles.get('QALA_Atlas/' + entry.path)), entry.sha256); assert.ok(current.has(entry.path), 'Reviewed source disappeared: ' + entry.path); }
  assert.ok(current.has(review2 ? 'docs/REVIEW2-v0.22.md' : 'docs/REVIEW1-v0.22.md'));
  reviewed = new Map(reviewManifest.files.map(item => [item.path, item]));
}
const changed = reviewed ? files.filter(item => reviewed.get(item.path)?.sha256 !== item.sha256).map(item => ({ ...item, change: reviewed.has(item.path) ? 'modified' : 'added', previousSha256: reviewed.get(item.path)?.sha256 || null })) : cumulativeChanged;
const migrations = files.filter(item => /^drizzle\/\d+.*\.sql$/u.test(item.path));
for (const item of migrations) assert.equal(previous.get(item.path)?.sha256, item.sha256, 'Existing SQL migrations must stay unchanged.');
const treeHash = entries => {
  const digest = createHash('sha256');
  for (const entry of [...entries].sort((a, b) => a.path.localeCompare(b.path))) digest.update(entry.path + '\0').update(entry.sha256 + '\0').update(String(entry.bytes) + '\n');
  return digest.digest('hex');
};
const manifest = { format: 'qala-calendar-full-source-v1', version: '0.22.0', initialHead: 'e9c89288fa020070cd2dd3b3669ba2b7e310da94', candidateHead: created.baseCommit,
  acceptedInitialSourceTreeSha256: original.sourceTreeSha256, acceptedInitialZipSha256: sha256(originalZip),
  sourceTreeAlgorithm: 'SHA256 of localeCompare(path)-ordered UTF8 path + NUL + fileSHA256 + NUL + decimalBytes + LF, excluding generated inventories.',
  initialSourceTreeComparableSha256: treeHash(original.files), sourceTreeSha256: treeHash(files), sourceFiles: files.length,
  ...(review1 || review2 ? { review: review2 ? 'REVIEW2' : 'REVIEW1', initialReviewSourceTreeSha256: reviewManifest.sourceTreeSha256, initialReviewZipSha256, preservedReviewedPaths: reviewManifest.files.length, cumulativeChangedFromV021: cumulativeChanged.length } : {}),
  preservedAcceptedPaths: original.files.length, unchangedAcceptedPaths: original.files.filter(item => current.get(item.path)?.sha256 === item.sha256).length,
  changedFiles: changed.length, added: changed.filter(item => item.change === 'added').length, deleted: 0, migrationsUnchanged: migrations, files };
await writeFile(path.join(outputDirectory, 'source-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
await writeFile(path.join(outputDirectory, 'changed-files.json'), JSON.stringify(changed, null, 2) + '\n', { flag: 'wx' });
await writeFile(path.join(outputDirectory, 'CHANGED_FILES.txt'), changed.map(item => `${item.change}\t${item.path}`).join('\n') + '\n', { flag: 'wx' });
const result = { completed: true, created, verified, initialSourceTreeSha256: original.sourceTreeSha256, finalSourceTreeSha256: manifest.sourceTreeSha256, sourceFiles: files.length, changedFiles: changed.length, removedAcceptedPaths: 0, unchangedMigrations: migrations.length };
await writeFile(path.join(outputDirectory, 'package-verification.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
const checksumNames = [path.basename(created.output), path.basename(created.manifestPath), 'source-manifest.json', 'changed-files.json', 'CHANGED_FILES.txt', 'package-verification.json'];
const checksums = [];
for (const name of checksumNames) checksums.push(`${sha256(await readFile(path.join(outputDirectory, name)))}  ${name}`);
await writeFile(path.join(outputDirectory, 'SHA256SUMS'), checksums.join('\n') + '\n', { flag: 'wx' });
console.log(JSON.stringify({ ...result, outputDirectory }));
