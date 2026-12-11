#!/usr/bin/env node
// Assemble verified source-only release evidence; never installs, publishes or opens user state.
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from './package-local-project.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const [packageDirectory, httpPrefix, upgradeDirectory] = process.argv.slice(2);
for (const value of [packageDirectory, httpPrefix, upgradeDirectory]) {
  assert.ok(value && path.isAbsolute(value));
  const relative = path.relative(path.join(root, 'outputs'), value);
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
}
const json = async filename => JSON.parse(await readFile(filename, 'utf8'));
const manifest = await json(path.join(packageDirectory, 'source-manifest.json'));
const packaged = await json(path.join(packageDirectory, 'package-verification.json'));
const http = await json(httpPrefix + '-summary.json');
const httpAttempts = await json(path.join(root, 'outputs/calendar-http-attempt-index.json'));
const upgradePrepare = await json(path.join(upgradeDirectory, 'prepare-summary.json'));
const upgrade = await json(path.join(upgradeDirectory, 'run-summary.json'));
const directory = path.join(root, 'outputs/v022-verification');
const commands = [];
for (const name of (await readdir(directory)).filter(name => name.endsWith('.json')).sort()) {
  const item = await json(path.join(directory, name)); if (item.label && item.command) commands.push(item);
}
const finalHttpCommand = httpAttempts.attempts.find(item => item.label === 'final');
assert.ok(finalHttpCommand); assert.equal(finalHttpCommand.exitCode, 0);
commands.push({ ...finalHttpCommand, label: 'http-final', startedAt: http.startedAt, finishedAt: http.finishedAt, cwd: root, recording: 'Actual command and process exit captured by HTTP runner in calendar-http-attempt-index.json.' });
function last(label) { const result = commands.filter(item => item.label === label).at(-1); assert.ok(result, label); assert.equal(result.exitCode, 0, label); return result; }
const full = last('full-final'), typecheck = last('typecheck-final'), build = last('build-final'), lintCommand = last('lint-final');
const outputNames = await readdir(path.join(root, 'outputs'));
const lint = await json(path.join(root, 'outputs', outputNames.filter(name => /^calendar-lint-\d+\.json$/u.test(name)).sort().at(-1)));
const protection = await json(path.join(root, 'outputs', outputNames.filter(name => /^calendar-protection-check-\d+\.json$/u.test(name)).sort().at(-1)));
assert.equal(packaged.completed, true); assert.equal(http.completed, true); assert.equal(upgradePrepare.completed, true); assert.equal(upgrade.completed, true);
assert.equal(full.tests.fail, 0); assert.equal(full.tests.skipped, 0); assert.equal(lint.totals.introduced, 0); assert.equal(protection.passed, true);
const entrySha256 = sha256(await readFile(path.join(root, 'dist/server/index.js')));
assert.equal(http.artifact.entrySha256, entrySha256, 'HTTP evidence must be from this final Worker.');
assert.equal(upgrade.artifacts.filter(item => item.source === root).length, 2);
for (const artifact of upgrade.artifacts.filter(item => item.source === root)) assert.equal(artifact.entrySha256, entrySha256);
const evidenceDirectory = path.join(packageDirectory, 'evidence'); await mkdir(evidenceDirectory);
const evidence = [];
async function copyEvidence(filename, relative) {
  const bytes = await readFile(filename), destination = path.join(evidenceDirectory, relative);
  await mkdir(path.dirname(destination), { recursive: true }); await writeFile(destination, bytes, { flag: 'wx' });
  evidence.push({ path: 'evidence/' + relative.split(path.sep).join('/'), bytes: bytes.length, sha256: sha256(bytes) });
}
for (const name of await readdir(directory)) if (/\.(json|log)$/u.test(name)) await copyEvidence(path.join(directory, name), path.join('commands', name));
for (const name of outputNames) if (/^calendar.*\.(?:json|log)$/u.test(name) || name === 'git-author-check.log') await copyEvidence(path.join(root, 'outputs', name), name);
for (const name of ['prepare-summary.json', 'run-summary.json', 'baseline-v021-build.log']) await copyEvidence(path.join(upgradeDirectory, name), path.join('upgrade-final', name));
for (const name of ['CALENDAR_AND_RECURRING_WORK.md', 'HANDOFF-v0.22.md', 'CHANGELOG-v0.22.md']) await copyEvidence(path.join(root, 'docs', name), path.join('documentation', name));
const changed = await json(path.join(packageDirectory, 'changed-files.json'));
for (const file of manifest.files) assert.equal(sha256(await readFile(path.join(root, file.path))), file.sha256, 'Source changed after packaging: ' + file.path);
const summary = {
  format: 'qala-calendar-v022-handoff-v1', completed: true, finalizedAt: new Date().toISOString(), version: '0.22.0', branch: 'codex/calendar-v022',
  handoffDestination: path.resolve(root, '../handoff-v022'), packagePathsNote: 'package.created paths identify local staging; the same named files are delivered into handoffDestination and checked byte-for-byte.',
  source: { root, initialHead: manifest.initialHead, currentHead: manifest.candidateHead, baselineVersion: '0.21.0', baselineFiles: 781,
    initialSourceTreeSha256: manifest.acceptedInitialSourceTreeSha256, initialZipSha256: manifest.acceptedInitialZipSha256,
    finalSourceTreeSha256: manifest.sourceTreeSha256, comparableInitialSha256: manifest.initialSourceTreeComparableSha256, sourceTreeAlgorithm: manifest.sourceTreeAlgorithm,
    sourceFiles: manifest.sourceFiles, changedFiles: changed.length, addedFiles: manifest.added, removedAcceptedPaths: 0, unchangedAcceptedPaths: manifest.unchangedAcceptedPaths },
  package: packaged, verification: {
    fullSuite: full, domainTests: { count: 20, includedInFullSuite: true }, clientContinuationTests: { count: 81, includedInFullSuite: true, execution: 'Actual client helpers and TS-AST-extracted component callbacks; controlled promises, no browser/React renderer claim.' },
    inheritedC1C4CallbackTests: { count: 67, includedInFullSuite: true }, packageTests: { count: 13, includedInFullSuite: true }, typecheck, build, lintCommand,
    eslint: { filesChecked: lint.filesChecked, ...lint.totals, oldDebtReportedSeparately: true },
    http: { completed: http.completed, phases: http.phases, passed: http.checks.filter(item => item.result === 'PASS').length, failed: http.checks.filter(item => item.result === 'FAIL').length,
      httpRequests: http.httpRequestCount, concurrency: http.concurrency, paging: http.paging, statePath: http.statePath, artifact: http.artifact, checks: http.checks, command: last('http-final') },
    actualUpgrade: { preparePassed: upgradePrepare.passed, passed: upgrade.passed, failed: upgrade.failed, acceptedV021SourceFiles: 781, oldRows: upgrade.oldRows, oldRowsSha256: upgrade.oldRowsSha256,
      originalSha256: upgrade.originalSha256, newRuntimeSameSyntheticState: true, artifacts: upgrade.artifacts, checks: upgrade.checks, command: last('upgrade-final-http') },
    preservation: protection, oldSqlMigrationsUnchanged: manifest.migrationsUnchanged, browser: { status: 'BLOCKED_NOT_ATTEMPTED', previousRefusals: ['The browser access host is unavailable', 'Computer Use was not approved to use Google Chrome'], workaroundsAttempted: false },
    historicalEvidence: { v021Tests849: 'Historical accepted result; not a separate v022 run.', priorSqlPrivacyAndBrowser: 'Not reclassified as current verification.' },
  },
  commands, evidence, negativeResults: {
    preserved: true,
    initialLint: 'Partial implementation initially had 5 new diagnostics; final introduced diagnostics are zero.',
    initialClientProbe: 'One cross-VM prototype fixture comparison failed; serialization normalized without changing product expectations.',
    initialHttp: 'First three attempts stopped on fixture rights, overlapping synthetic email/principal strings and owner-selector helper respectively. Reports retained; permissions/visibility expectations preserved.',
    siblingGit: 'Read-only sibling Git ownership check rejected; used raw HEAD/ref and source/evidence hashes without changing trust.',
  },
  gitBundle: { created: false, reason: 'git var GIT_AUTHOR_IDENT exited 128: Author identity unknown; user.name and user.email are unset. No author identity was invented; no commit or candidate bundle was made.', proof: 'evidence/git-author-check.log' },
  operations: { installedIntoMain: false, mainVersion: '0.19.0', merged: false, pushed: false, published: false, realMessagesSent: false, userDataCopiedOrSeeded: false, authOrTrustSettingsChanged: false },
  limitations: ['Visual browser UI and real hosted multi-user sign-in unverified; prior access refusal honored.', 'Explicit server generation only; no autonomous scheduler, email, SMS or push.', 'No new legal attestation, E-signature or real-user pilot claim.', 'Complete authorized workspace projection has a 16 MB calendar response cap; a very large projection may require narrowing assigned access.', 'Local candidate commit/bundle unavailable because Git author identity is not configured.'],
  liveAcceptance: 'docs/HANDOFF-v0.22.md, eight-step live acceptance; all browser steps remain pending separate authorization.',
};
await writeFile(path.join(packageDirectory, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' });
await writeFile(path.join(packageDirectory, 'EVIDENCE_MANIFEST.json'), JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' });
const checksumNames = (await readdir(packageDirectory)).filter(name => name !== 'SHA256SUMS' && name !== 'evidence');
const sums = [];
for (const name of checksumNames.sort()) sums.push(`${sha256(await readFile(path.join(packageDirectory, name)))}  ${name}`);
for (const item of evidence.sort((a, b) => a.path.localeCompare(b.path))) sums.push(`${item.sha256}  ${item.path}`);
await writeFile(path.join(packageDirectory, 'SHA256SUMS'), sums.join('\n') + '\n');
console.log(JSON.stringify({ completed: true, packageDirectory, sourceFiles: manifest.sourceFiles, changedFiles: changed.length, fullTests: full.tests, httpPassed: summary.verification.http.passed, upgradePassed: upgrade.passed, evidenceFiles: evidence.length, summarySha256: sha256(await readFile(path.join(packageDirectory, 'summary.json'))) }));
