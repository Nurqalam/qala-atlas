#!/usr/bin/env node
// Assemble a new REVIEW2 handoff; earlier release packages remain immutable.
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from './package-local-project.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const [packageDirectory, httpPrefix, upgradeDirectory, boundaryPrefix] = process.argv.slice(2);
const outputRoot = path.join(root, 'outputs');
for (const value of [packageDirectory, httpPrefix, upgradeDirectory, boundaryPrefix]) {
  assert.ok(value && path.isAbsolute(value)); const relative = path.relative(outputRoot, value);
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
}
const json = async filename => JSON.parse((await readFile(filename, 'utf8')).replace(/^\uFEFF/u, ''));
const manifest = await json(path.join(packageDirectory, 'source-manifest.json'));
assert.equal(manifest.initialReviewSourceTreeSha256, '5f129f3b106c2565f20524c5eb7a21e3431541309e97f2fa484de7b1dd979565');
const packaged = await json(path.join(packageDirectory, 'package-verification.json'));
const initial = await json(path.resolve(root, '../handoff-v022/review1/summary.json'));
const initialManifest = await json(path.resolve(root, '../handoff-v022/review1/source-manifest.json'));
const unchangedClosedDefectFiles = [];
for (const filename of ['components/CityApp.tsx', 'app/api/calendar/route.ts', 'lib/calendar-server.ts', 'lib/working-calendar.ts', 'lib/calendar-contracts.ts', 'lib/recurring-plans.ts']) {
  const expected = initialManifest.files.find(item => item.path === filename); assert.ok(expected);
  assert.equal(sha256(await readFile(path.join(root, filename))), expected.sha256, 'Closed defect source changed: ' + filename);
  unchangedClosedDefectFiles.push(expected);
}
const client = await json(path.join(outputRoot, 'review2-client-summary.json'));
const transport = await json(path.join(outputRoot, 'review2-transport-summary.json'));
assert.equal(client.completed, true); assert.equal(transport.completed, true); assert.equal(client.allOriginalAssertionCallsExactlyPreserved, true);
assert.equal(sha256(await readFile(path.join(root, client.adaptedProbe))), client.adaptedSha256);
for (const item of [...client.sourceFiles, ...transport.sourceFiles, transport.testSource]) assert.equal(sha256(await readFile(path.join(root, item.path))), item.sha256, 'Current regression source binding: ' + item.path);
const gitIdentity = await json(path.join(outputRoot, 'review2-git-identity.json')); assert.equal(gitIdentity.exitCode, 128);
const http = await json(httpPrefix + '-summary.json'), boundaries = await json(boundaryPrefix + '-summary.json');
const upgradePrepare = await json(path.join(upgradeDirectory, 'prepare-summary.json')), upgrade = await json(path.join(upgradeDirectory, 'run-summary.json'));
const commandDirectory = path.join(outputRoot, 'review2-verification');
const commands = [];
for (const directory of [commandDirectory, path.join(outputRoot, 'v022-verification')]) {
  for (const name of (await readdir(directory)).filter(name => name.endsWith('.json') && name.includes('review2-')).sort()) {
    const command = await json(path.join(directory, name)); if (command.label?.startsWith('review2-')) commands.push(command);
  }
}
commands.sort((a, b) => a.startedAt.localeCompare(b.startedAt)); commands.push(gitIdentity);
function last(label) { const command = commands.filter(item => item.label === label).at(-1); assert.ok(command, label); assert.equal(command.exitCode, 0, label); return command; }
const full = last('review2-full'), typecheck = last('review2-typecheck'), build = last('review2-build'), lintCommand = last('review2-lint');
const entries = await readdir(outputRoot, { withFileTypes: true }), outputNames = entries.map(item => item.name);
async function latest(pattern) { const name = outputNames.filter(name => pattern.test(name)).sort().at(-1); assert.ok(name, String(pattern)); return json(path.join(outputRoot, name)); }
const lint = await latest(/^review2-calendar-lint-\d+\.json$/u), review1Protection = await latest(/^review2-protection-check-\d+\.json$/u), firstProtection = await latest(/^review1-protection-check-\d+\.json$/u), protectedSources = await latest(/^calendar-protection-check-\d+\.json$/u);
assert.equal(full.tests.fail, 0); assert.equal(full.tests.skipped, 0); assert.equal(lint.totals.introduced, 0);
for (const result of [packaged, http, boundaries, upgradePrepare, upgrade]) assert.equal(result.completed, true);
for (const result of [review1Protection, firstProtection, protectedSources]) assert.equal(result.passed, true);
const entryHash = sha256(await readFile(path.join(root, 'dist/server/index.js')));
assert.equal(http.artifact.entrySha256, entryHash); assert.equal(boundaries.artifact.entrySha256, entryHash);
for (const artifact of upgrade.artifacts.filter(item => item.source === root)) assert.equal(artifact.entrySha256, entryHash);
const evidenceDirectory = path.join(packageDirectory, 'evidence'); await mkdir(evidenceDirectory);
const evidence = [];
async function copyEvidence(filename, relative) {
  const bytes = await readFile(filename), destination = path.join(evidenceDirectory, relative);
  await mkdir(path.dirname(destination), { recursive: true }); await writeFile(destination, bytes, { flag: 'wx' });
  evidence.push({ path: 'evidence/' + relative.split(path.sep).join('/'), bytes: bytes.length, sha256: sha256(bytes) });
}
async function copyTree(directory, prefix) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    assert.equal(item.isSymbolicLink(), false); const filename = path.join(directory, item.name), relative = path.join(prefix, item.name);
    if (item.isDirectory()) await copyTree(filename, relative); else if (/\.(?:json|log|md|mjs|ts)$/u.test(item.name)) await copyEvidence(filename, relative);
  }
}
await copyTree(commandDirectory, 'commands');
for (const name of (await readdir(path.join(outputRoot, 'v022-verification'))).filter(name => name.includes('review2-') && /\.(?:json|log)$/u.test(name))) await copyEvidence(path.join(outputRoot, 'v022-verification', name), path.join('commands-before-routing', name));
for (const item of entries) {
  if (item.isFile() && /^review2-.*\.(?:json|log|mjs)$/u.test(item.name)) await copyEvidence(path.join(outputRoot, item.name), item.name);
  else if (item.isDirectory() && /^review2-(?:client|transport|probe)/u.test(item.name)) await copyTree(path.join(outputRoot, item.name), item.name);
}
await copyTree(path.resolve(root, '../handoff-v022/root-review/review2-input'), 'independent-original-input');
for (const name of ['prepare-summary.json', 'run-summary.json', 'baseline-v021-build.log']) await copyEvidence(path.join(upgradeDirectory, name), path.join('upgrade', name));
for (const name of ['REVIEW2-v0.22.md', 'CALENDAR_AND_RECURRING_WORK.md', 'HANDOFF-v0.22.md']) await copyEvidence(path.join(root, 'docs', name), path.join('documentation', name));
for (const [label, pattern] of [['first-package-protection.json', /^review1-protection-check-\d+\.json$/u], ['protected-sources.json', /^calendar-protection-check-\d+\.json$/u]]) await copyEvidence(path.join(outputRoot, outputNames.filter(name => pattern.test(name)).sort().at(-1)), label);
for (const item of manifest.files) assert.equal(sha256(await readFile(path.join(root, item.path))), item.sha256, 'Source changed after packaging: ' + item.path);
const summary = {
  format: 'qala-calendar-review2-handoff-v1', completed: true, review: 'REVIEW2', version: '0.22.0', finalizedAt: new Date().toISOString(), branch: 'codex/calendar-v022', root,
  destination: path.resolve(root, '../handoff-v022/review2'), stagingDirectory: packageDirectory,
  source: { initialReview1SourceTreeSha256: manifest.initialReviewSourceTreeSha256, initialReview1ZipSha256: manifest.initialReviewZipSha256, finalSourceTreeSha256: manifest.sourceTreeSha256, algorithm: manifest.sourceTreeAlgorithm, sourceFiles: manifest.sourceFiles,
    changedFromReview1: manifest.changedFiles, addedFromReview1: manifest.added, preservedReview1Paths: manifest.preservedReviewedPaths, preservedAcceptedV021Paths: manifest.preservedAcceptedPaths, unchangedSqlMigrations: manifest.migrationsUnchanged, unchangedClosedDefectFiles },
  fix: 'Calendar observer receives403/404 synchronously in the REAL workspace transport before any error-body wait. Denial invalidates the captured calendar generation; bounded abort-safe body handling still recognizes complete global membership/workspace denial and cannot affect a newer retry/ABA context.',
  package: packaged, verification: { fullSuite: full, typecheck, build, lintCommand, eslint: { filesChecked: lint.filesChecked, ...lint.totals, baselineDescription: 'Exact REVIEW1 ZIP bytes; pre-existing debt reported separately.' },
    suiteCounts: { previousReview1Historical: initial.verification.fullSuite.tests.total, currentFull: full.tests.total, addedTests: full.tests.total - initial.verification.fullSuite.tests.total, independentClient: client, realChainRegressions: transport, subsetsAreNotAddedToFullSuite: true },
    currentArtifactHttp: { command: last('review2-http'), phases: http.phases, passed: http.checks.filter(item => item.result === 'PASS').length, failed: http.checks.filter(item => item.result === 'FAIL').length, httpRequestCount: http.httpRequestCount, artifact: http.artifact },
    currentArtifactBoundaries: { command: last('review2-boundaries'), passed: boundaries.checks.filter(item => item.result === 'PASS').length, failed: boundaries.checks.filter(item => item.result === 'FAIL').length, httpRequests: boundaries.httpRequests, artifact: boundaries.artifact },
    currentArtifactUpgrade: { prepareCommand: last('review2-upgrade-prepare'), command: last('review2-upgrade-http'), preparePassed: upgradePrepare.passed, passed: upgrade.passed, oldRows: upgrade.oldRows, oldRowsSha256: upgrade.oldRowsSha256, originalSha256: upgrade.originalSha256, artifacts: upgrade.artifacts },
    completeReview1AndNewInputsUnchanged: review1Protection, firstPackageUnchanged: firstProtection, protectedSourcesUnchanged: protectedSources,
    historicalEvidence: 'REVIEW1 root1018/1018 and independent closed C22-2/3/4 proofs are historical. Only commands marked REVIEW2 are reported as new executions. AST/actual callbacks and HTTP are not browser UI.',
  }, commands, evidence,
  browser: { status: 'HOLD_NOT_ATTEMPTED', previousRefusals: ['The browser access host is unavailable', 'Computer Use was not approved to use Google Chrome'], workaroundsAttempted: false },
  gitBundle: { created: false, reason: 'git var GIT_AUTHOR_IDENT exited128: Author identity unknown; no invented author or trust/auth changes.', identityCheck: gitIdentity, proof: 'evidence/review2-git-identity.log' },
  operations: { earlierPackagesOverwritten: false, installedIntoMain: false, merged: false, pushed: false, published: false, realMessagesSent: false, userD1R2OpenedOrCopied: false },
  limitations: ['Browser UI/real hosted sign-in remain unverified under HOLD.', 'An incomplete, invalid, oversized or timed-out denial body leaves calendar data redacted; unknown global codes are not inferred.', 'No external delivery, autonomous scheduler or legal attestation introduced.', 'A legitimate configured Git author is required for a candidate bundle.'],
};
await writeFile(path.join(packageDirectory, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' });
await writeFile(path.join(packageDirectory, 'EVIDENCE_MANIFEST.json'), JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' });
const sums = [];
for (const name of (await readdir(packageDirectory)).filter(name => !['SHA256SUMS', 'evidence'].includes(name)).sort()) sums.push(`${sha256(await readFile(path.join(packageDirectory, name)))}  ${name}`);
for (const item of evidence.sort((a, b) => a.path.localeCompare(b.path))) sums.push(`${item.sha256}  ${item.path}`);
await writeFile(path.join(packageDirectory, 'SHA256SUMS'), sums.join('\n') + '\n');
console.log(JSON.stringify({ completed: true, packageDirectory, sourceFiles: manifest.sourceFiles, fullTests: full.tests, independentProbe: client.final, httpGroups: summary.verification.currentArtifactHttp.passed, boundaryGroups: summary.verification.currentArtifactBoundaries.passed, evidenceFiles: evidence.length }));
