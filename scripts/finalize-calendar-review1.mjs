#!/usr/bin/env node
// Finalize the separate REVIEW1 source candidate and executable evidence. Never installs it.
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from './package-local-project.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const [packageDirectory, httpPrefix, upgradeDirectory, boundaryPrefix] = process.argv.slice(2);
for (const value of [packageDirectory, httpPrefix, upgradeDirectory, boundaryPrefix]) {
  assert.ok(value && path.isAbsolute(value)); const relative = path.relative(path.join(root, 'outputs'), value);
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
}
const json = async filename => JSON.parse((await readFile(filename, 'utf8')).replace(/^\uFEFF/u, ''));
const manifest = await json(path.join(packageDirectory, 'source-manifest.json'));
assert.equal(manifest.initialReviewSourceTreeSha256, '7c2540b3545fd65614ea675b5dc26f480a46895e6d6fd55ee28c0fc3d731e0d4');
const packaged = await json(path.join(packageDirectory, 'package-verification.json'));
const initialSummary = await json(path.resolve(root, '../handoff-v022/summary.json'));
const clientSummary = await json(path.join(root, 'outputs/review1-client-summary.json'));
assert.equal(clientSummary.completed, true); assert.equal(clientSummary.allOriginalAssertionCallsExactlyPreserved, true);
assert.equal(sha256(await readFile(path.join(root, clientSummary.adaptedProbe))), clientSummary.adaptedSha256);
const serverProbes = await json(path.join(root, 'outputs/review1-server-independent-final/adapter-summary.json'));
for (const item of serverProbes.hashes) assert.equal(sha256(await readFile(path.join(root, item.path))), item.sha256, 'Independent probe binding: ' + item.path);
const gitIdentity = await json(path.join(root, 'outputs/review1-git-identity.json'));
assert.equal(gitIdentity.exitCode, 128);
const http = await json(httpPrefix + '-summary.json'), boundaries = await json(boundaryPrefix + '-summary.json');
const upgradePrepare = await json(path.join(upgradeDirectory, 'prepare-summary.json')), upgrade = await json(path.join(upgradeDirectory, 'run-summary.json'));
const commandDirectory = path.join(root, 'outputs/review1-verification');
const commands = [];
for (const name of (await readdir(commandDirectory)).filter(name => name.endsWith('.json')).sort()) {
  const item = await json(path.join(commandDirectory, name)); if (item.label && item.command) commands.push(item);
}
commands.push(gitIdentity);
function last(label) { const command = commands.filter(item => item.label === label).at(-1); assert.ok(command, label); assert.equal(command.exitCode, 0, label); return command; }
const full = last('review1-full'), typecheck = last('review1-typecheck'), build = last('review1-build'), lintCommand = last('review1-lint');
const outputNames = await readdir(path.join(root, 'outputs'));
async function latest(pattern) { const name = outputNames.filter(name => pattern.test(name)).sort().at(-1); assert.ok(name, String(pattern)); return json(path.join(root, 'outputs', name)); }
const lint = await latest(/^review1-calendar-lint-\d+\.json$/u), firstPackage = await latest(/^review1-protection-check-\d+\.json$/u), protectedSources = await latest(/^calendar-protection-check-\d+\.json$/u);
assert.equal(full.tests.fail, 0); assert.equal(full.tests.skipped, 0); assert.equal(lint.totals.introduced, 0);
for (const result of [packaged, http, boundaries, upgradePrepare, upgrade]) assert.equal(result.completed, true);
assert.equal(firstPackage.passed, true); assert.equal(protectedSources.passed, true);
const artifactHash = sha256(await readFile(path.join(root, 'dist/server/index.js')));
assert.equal(http.artifact.entrySha256, artifactHash); assert.equal(boundaries.artifact.entrySha256, artifactHash);
for (const artifact of upgrade.artifacts.filter(item => item.source === root)) assert.equal(artifact.entrySha256, artifactHash);
const evidenceDirectory = path.join(packageDirectory, 'evidence'); await mkdir(evidenceDirectory);
const evidence = [], reports = [];
async function copyEvidence(filename, relative) {
  const bytes = await readFile(filename), destination = path.join(evidenceDirectory, relative);
  await mkdir(path.dirname(destination), { recursive: true }); await writeFile(destination, bytes, { flag: 'wx' });
  evidence.push({ path: 'evidence/' + relative.split(path.sep).join('/'), bytes: bytes.length, sha256: sha256(bytes) });
  if (relative.endsWith('.json')) { try { const value = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, '')); if (value.passed !== undefined || value.failed !== undefined || value.counts || value.reproduced !== undefined) reports.push({ path: 'evidence/' + relative.split(path.sep).join('/'), passed: value.passed, failed: value.failed, counts: value.counts, reproduced: value.reproduced, method: value.method || value.methodology }); } catch { /* Raw logs retain their original bytes. */ } }
}
async function copyTree(directory, prefix, extensions = /\.(?:json|log|md|mjs|ts)$/u) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    assert.equal(item.isSymbolicLink(), false);
    const filename = path.join(directory, item.name), relative = path.join(prefix, item.name);
    if (item.isDirectory()) await copyTree(filename, relative, extensions); else if (extensions.test(item.name)) await copyEvidence(filename, relative);
  }
}
await copyTree(commandDirectory, 'commands');
for (const name of outputNames) {
  if (/^review1-.*\.(?:json|log|mjs)$/u.test(name)) await copyEvidence(path.join(root, 'outputs', name), name);
  else if (/^review1-(?:client|server|probes)/u.test(name) && (await readdir(path.join(root, 'outputs'), { withFileTypes: true })).find(item => item.name === name)?.isDirectory()) await copyTree(path.join(root, 'outputs', name), name);
}
const inputs = path.resolve(root, '../handoff-v022/root-review/review1-input');
await copyTree(inputs, 'independent-original-input');
for (const name of ['prepare-summary.json', 'run-summary.json', 'baseline-v021-build.log']) await copyEvidence(path.join(upgradeDirectory, name), path.join('upgrade', name));
for (const name of ['REVIEW1-v0.22.md', 'CALENDAR_AND_RECURRING_WORK.md', 'HANDOFF-v0.22.md']) await copyEvidence(path.join(root, 'docs', name), path.join('documentation', name));
await copyEvidence(path.join(root, 'outputs', outputNames.filter(name => /^calendar-protection-check-\d+\.json$/u.test(name)).sort().at(-1)), 'protected-sources-final.json');
for (const item of manifest.files) assert.equal(sha256(await readFile(path.join(root, item.path))), item.sha256, 'Source changed after packaging: ' + item.path);
const summary = {
  format: 'qala-calendar-review1-handoff-v1', completed: true, version: '0.22.0', review: 'REVIEW1', finalizedAt: new Date().toISOString(), branch: 'codex/calendar-v022', root,
  destination: path.resolve(root, '../handoff-v022/review1'), stagingDirectory: packageDirectory,
  source: { initialReviewSourceTreeSha256: manifest.initialReviewSourceTreeSha256, initialReviewZipSha256: manifest.initialReviewZipSha256, finalSourceTreeSha256: manifest.sourceTreeSha256, algorithm: manifest.sourceTreeAlgorithm,
    sourceFiles: manifest.sourceFiles, changedFromInitialV022: manifest.changedFiles, addedFromInitialV022: manifest.added, preservedInitialV022Paths: manifest.preservedReviewedPaths, preservedAcceptedV021Paths: manifest.preservedAcceptedPaths, unchangedSqlMigrations: manifest.migrationsUnchanged },
  fixes: {
    'C22-1': 'One invalidatable captured calendar generation covers GET, POST, participant lookup, Blob export and internal callbacks. Scoped403/404 clears immediately; explicit retry starts a new generation.422 preserves input.',
    'C22-2': 'Separate window uses calendarTarget including empty target, retaining explicit workspace/membership and existing other-page routes.',
    'C22-3': 'Prospective complete response is authorized, constructed and serialized before existing CAS; expected presentation refusals write nothing. Prepared ACK returned only after real successful save.',
    'C22-4': 'historical period boundaries do not increase unfinished-task alerts; effective termination, period end and parent limit handled consistently; ordinary work overdue unchanged.',
  },
  package: packaged, verification: { fullSuite: full, typecheck, build, lintCommand, eslint: { filesChecked: lint.filesChecked, ...lint.totals, baselineDescription: 'Exact initial v022 ZIP bytes; debt is reported separately.' },
    testCountBoundaries: { initialSuiteHistorical: initialSummary.verification.fullSuite.tests.total, newFullSuite: full.tests.total, addedToFullSuite: full.tests.total - initialSummary.verification.fullSuite.tests.total,
      clientCalendar: clientSummary.clientSuite.passed, newlyAddedClientTests: clientSummary.clientSuite.passed - 81, inheritedCallbackTests: clientSummary.clientSuite.inheritedC1C4, routeAdapterTests: 7, mandateDateTests: 13, allTheseUnitSubsetsIncludedInFullSuite: true,
      standaloneIndependentClient: clientSummary.final, originalClientAssertionCallsPreserved: clientSummary.originalAssertionCalls, standaloneIndependentServer: { oracleGroups: 11, oracleCases: 1375, splitRangeCases: 1375, accessSqlGroups: 15, method: serverProbes.method, currentSourceBindingsVerified: true } },
    calendarHttp: { command: last('review1-http'), passed: http.checks.filter(item => item.result === 'PASS').length, failed: http.checks.filter(item => item.result === 'FAIL').length, phases: http.phases, httpRequestCount: http.httpRequestCount, artifact: http.artifact },
    actualWorkerBoundaryProof: { command: last('review1-boundaries-final'), passed: boundaries.checks.filter(item => item.result === 'PASS').length, failed: boundaries.checks.filter(item => item.result === 'FAIL').length, httpRequests: boundaries.httpRequestCount ?? boundaries.requests?.length, artifact: boundaries.artifact, checks: boundaries.checks, method: 'Real compiled Worker/workerd and isolated D1; complete eight-table row comparisons; separate from route adapters.' },
    upgradeFromAcceptedV021: { prepareCommand: last('review1-upgrade-prepare'), command: last('review1-upgrade-http'), preparePassed: upgradePrepare.passed, passed: upgrade.passed, oldRows: upgrade.oldRows, oldRowsSha256: upgrade.oldRowsSha256, originalSha256: upgrade.originalSha256, artifacts: upgrade.artifacts },
    firstPackageAndReviewInputsUnchanged: firstPackage, protectedSourcesUnchanged: protectedSources, additionalExecutableReports: reports,
    historicalEvidence: 'Original963/963,21HTTPgroups/208requests,upgrade2+5 and independent1375+1375/access15 checks are preserved and not added to the new full-suite count.',
  },
  commands, evidence,
  browser: { status: 'HOLD_NOT_ATTEMPTED', reasons: ['The browser access host is unavailable', 'Computer Use was not approved to use Google Chrome'], noBrowserOrHeadlessOrCDPWorkaround: true },
  gitBundle: { created: false, reason: 'git var GIT_AUTHOR_IDENT returned128, Author identity unknown; no foreign identity, trust/auth or global settings were changed.', identityCheck: gitIdentity, proof: 'evidence/review1-git-identity.log' },
  operations: { firstPackageOverwritten: false, installedIntoMain: false, merged: false, pushed: false, published: false, realMessagesSent: false, userD1R2OpenedOrCopied: false },
  limitations: ['Visual browser UI/real hosted sign-in remain unverified under HOLD.', 'No autonomous scheduler, email/SMS/push or legal attestation introduced.', 'Complete authorized workspace is still subject to16MB response cap; narrowing access may be needed for very large projections.', 'No candidate Git bundle without a legitimate configured author identity.'],
};
await writeFile(path.join(packageDirectory, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' });
await writeFile(path.join(packageDirectory, 'EVIDENCE_MANIFEST.json'), JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' });
const checksumNames = (await readdir(packageDirectory)).filter(name => !['SHA256SUMS', 'evidence'].includes(name));
const sums = [];
for (const name of checksumNames.sort()) sums.push(`${sha256(await readFile(path.join(packageDirectory, name)))}  ${name}`);
for (const item of evidence.sort((a, b) => a.path.localeCompare(b.path))) sums.push(`${item.sha256}  ${item.path}`);
await writeFile(path.join(packageDirectory, 'SHA256SUMS'), sums.join('\n') + '\n');
console.log(JSON.stringify({ completed: true, packageDirectory, sourceFiles: manifest.sourceFiles, fullTests: full.tests, httpPassed: summary.verification.calendarHttp.passed, boundaryPassed: summary.verification.actualWorkerBoundaryProof.passed, upgradePassed: upgrade.passed, evidenceFiles: evidence.length }));
