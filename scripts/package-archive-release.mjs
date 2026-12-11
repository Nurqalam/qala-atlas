// Full 0.25 source handoff, independent of the private operator data archives.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { inventory } from './operations-verify.mjs';
import { createPackage, decodeZip, inspectCandidate, exclusionReason, sha256 } from './package-local-project.mjs';
import { fingerprint } from '../tests/operations-test-runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const handoff = path.resolve(root, '../handoff-v025');
const json = async p => JSON.parse((await fs.readFile(p, 'utf8')).replace(/^\uFEFF/u, ''));
const plan = await json(process.argv[2]);
const frozen = await json(plan.frozenSource);
const current = await inventory();
assert.deepEqual(current, frozen);
const baseline = await json(path.join(handoff, 'BASELINE-v024-review1-manifest.json'));
const accepted = await json(path.join(handoff, 'BASELINE-v024-review1-acceptance.json'));
assert.equal(accepted.decision, 'ACCEPTED_LOCAL_SOURCE');
assert.equal(baseline.sourceFiles, 908);
const checks = {};
for (const [label, filename] of Object.entries(plan.receipts)) {
  const r = await json(filename);
  assert.equal(r.exitCode, 0, label);
  assert.equal(r.sourceStable, true, label);
  assert.equal(r.sourceAfter.sourceTreeSha256, frozen.sourceTreeSha256, label);
  checks[label] = { ...r, receipt: filename };
}
for (const label of ['tests', 'types', 'build', 'lint', 'http', 'operations', 'review1']) assert.ok(checks[label], label);
const artifact = await fingerprint(root);
const reports = {};
for (const [label, filename] of Object.entries(plan.reports)) {
  const value = await json(filename);
  assert.ok(value.status === 'PASS' || value.completed === true, label);
  reports[label] = { path: filename, value };
}
for (const label of ['operations', 'review1']) {
  const value = reports[label]?.value;
  assert.equal((value?.artifact || value?.artifacts?.artifact)?.serverTreeSha256, artifact.serverTreeSha256, label + ' artifact');
}
for (const label of ['http', 'load']) {
  const value = reports[label]?.value;
  const finalArtifact = Array.isArray(value?.artifacts) ? value.artifacts.at(-1) : value?.artifact;
  assert.equal(finalArtifact?.serverTreeSha256, artifact.serverTreeSha256, label + ' artifact');
}
const testLog = await fs.readFile(checks.tests.log, 'utf8');
const count = name => Number(new RegExp('(?:ℹ|#)\\s*' + name + '\\s+(\\d+)').exec(testLog)?.[1] ?? NaN);
const tests = { accepted: 1371, total: count('tests'), pass: count('pass'), fail: count('fail'), skipped: count('skipped'), cancelled: count('cancelled') };
tests.added = tests.total - tests.accepted;
assert.equal(tests.pass, tests.total); assert.ok(tests.added > 0);
for (const k of ['fail', 'skipped', 'cancelled']) assert.equal(tests[k], 0);
const old = new Map(baseline.files.map(f => [f.path, f]));
const now = new Map(current.files.map(f => [f.path, f]));
for (const f of baseline.files) {
  assert.ok(now.has(f.path), 'Lost accepted source: ' + f.path);
  if (/^drizzle\/.*\.sql$/u.test(f.path)) assert.equal(now.get(f.path).sha256, f.sha256, 'Changed applied migration');
  if (/^tests\/.*\.test\.ts$/u.test(f.path) && f.path !== 'tests/package-local-project.test.ts') assert.equal(now.get(f.path).sha256, f.sha256, 'Changed accepted assertion file');
}
// The only old test edit permits this stage's isolated output prefix; no product assertion changes.
const baseZip = decodeZip(await fs.readFile(path.join(handoff, 'BASELINE-v024-review1-source.zip')));
const prefixBefore = baseZip.get('QALA_Atlas/tests/package-local-project.test.ts').toString('utf8');
assert.equal(await fs.readFile(path.join(root, 'tests/package-local-project.test.ts'), 'utf8'), prefixBefore.replace('prepare1-package-test|v023-review1-[a-z0-9-]+', 'prepare1-package-test|v023-review1-[a-z0-9-]+|archive-[a-z0-9-]+'));
const changed = current.files.filter(f => old.get(f.path)?.sha256 !== f.sha256).map(f => ({ ...f, change: old.has(f.path) ? 'modified' : 'added', previousSha256: old.get(f.path)?.sha256 ?? null }));
const branch = execFileSync('git', ['branch', '--show-current'], { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
assert.equal(branch, 'codex/archive-v025'); assert.equal(head, accepted.source.head);
const evidence = path.join(handoff, 'evidence');
await fs.mkdir(evidence); // Never overwrite a prior delivery.
const copied = [];
const denied = new Set(['state', 'd1', 'r2', 'node_modules', '.sites-runtime', '.wrangler', 'dist', '.git', 'baseline', 'source', 'target', 'restored', 'instance', 'accepted-v024', 'restored-v025', 'source-state', 'copied-state', 's']);
async function copy(directory, prefix = '') {
  for (const e of await fs.readdir(directory, { withFileTypes: true })) {
    if (e.isSymbolicLink()) continue;
    const name = prefix ? prefix + '/' + e.name : e.name;
    if (e.isDirectory()) {
      if ((!prefix && !e.name.startsWith('archive-')) || denied.has(e.name) || /(?:extracted|test-source|temp-|attempts|staging|\.incomplete$)/u.test(e.name)) continue;
      // Restored/fixture instances are private test state, not evidence logs.
      if (prefix && await fs.stat(path.join(directory, e.name, 'package.json')).then(s => s.isFile(), error => { if (error.code === 'ENOENT') return false; throw error; })) continue;
      await copy(path.join(directory, e.name), name);
    } else if (e.isFile() && /\.(?:log|json|md|txt|csv)$/u.test(e.name) && !/^(?:package(?:-lock)?|tsconfig)\.json$/u.test(e.name)) {
      const b = await fs.readFile(path.join(directory, e.name));
      await fs.mkdir(path.dirname(path.join(evidence, name)), { recursive: true });
      await fs.writeFile(path.join(evidence, name), b, { flag: 'wx' });
      copied.push({ path: name, bytes: b.length, sha256: sha256(b) });
    }
  }
}
await copy(path.join(root, 'outputs'));
const created = await createPackage({ root, output: path.join(handoff, 'QALA-Atlas-0.25.0-source.zip') });
const bytes = await fs.readFile(created.output);
const inspected = inspectCandidate(bytes, created.sha256, head);
const entries = decodeZip(bytes);
const files = inspected.manifest.files.filter(f => !['SOURCE_STATE.json', 'PROJECT_INVENTORY.md'].includes(f.path)).map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 }));
assert.deepEqual(files, frozen.files); assert.equal(entries.size, files.length + 4);
const extraction = path.join(root, 'outputs/archive-source-extracted-' + Date.now());
await fs.mkdir(extraction);
for (const [name, b] of entries) {
  assert.ok(name.startsWith('QALA_Atlas/'));
  const target = path.resolve(extraction, name.slice(11)); assert.ok(target.startsWith(extraction + path.sep));
  await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, b, { flag: 'wx' });
}
for (const f of files) {
  assert.equal(exclusionReason(f.path), null);
  const b = await fs.readFile(path.join(extraction, f.path));
  assert.equal(b.length, f.bytes); assert.equal(sha256(b), f.sha256);
  assert.ok(b.equals(await fs.readFile(path.join(root, f.path))));
}
const archive = { completed: true, path: created.output, bytes: bytes.length, sha256: sha256(bytes), entries: entries.size, pathsSafe: true, crcEveryEntry: true, allSourceBytesEqual: true, cleanExtraction: extraction };
const manifest = { format: 'qala-archive-full-source-v1', version: '0.25.0', sourceFiles: files.length, sourceTreeSha256: frozen.sourceTreeSha256, sourceTreeAlgorithm: baseline.sourceTreeAlgorithm, baseHead: head, acceptedBaseline: { files: 908, treeSha256: baseline.sourceTreeSha256 }, deleted: [], files };
const attempts = [];
for (const name of await fs.readdir(path.join(root, 'outputs/archive-verification'))) if (name.endsWith('.json')) { const r = await json(path.join(root, 'outputs/archive-verification', name)); if (r.label) attempts.push(r); }
const summary = { format: 'qala-archive-local-candidate-v1', version: '0.25.0', status: 'локальный кандидат 0.25, ожидает независимого ревью по команде пользователя', at: new Date().toISOString(), workspace: root, branch, head, baseline: accepted, source: { files: files.length, treeSha256: frozen.sourceTreeSha256, archive }, artifact, tests, commands: checks, attempts, reports, syntheticOnly: true, productionModified: false, browserAccepted: false, externalReviewPending: true, evidenceCopiedFiles: copied.length };
for (const [name, value] of [['source-manifest.json', manifest], ['changed-files.json', changed], ['summary.json', summary], ['evidence/evidence-manifest.json', { copiedFiles: copied.length, files: copied }], ['evidence/zip-verification.json', archive]]) await fs.writeFile(path.join(handoff, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
// A concrete human report is prepared from the actual receipts, without inventing PASS counts.
await fs.copyFile(plan.resultReport, path.join(handoff, 'CODEX_RESULT.md'), fs.constants.COPYFILE_EXCL);
const sums = [];
for (const name of ['QALA-Atlas-0.25.0-source.zip', 'QALA-Atlas-0.25.0-source.zip.manifest.json', 'source-manifest.json', 'changed-files.json', 'summary.json', 'CODEX_RESULT.md', 'evidence/evidence-manifest.json', 'evidence/zip-verification.json']) sums.push(sha256(await fs.readFile(path.join(handoff, name))) + '  ' + name);
await fs.writeFile(path.join(handoff, 'SHA256SUMS'), sums.join('\n') + '\n', { flag: 'wx' });
console.log(JSON.stringify({ status: 'PASS', tests, archive, sourceTreeSha256: frozen.sourceTreeSha256, artifact }));
