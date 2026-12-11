import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCandidateArchive, decodeZip, encodeZip, exclusionReason, inspectCandidate, requiredSourcePaths, safeRelative, sha256, verifyPackage, verifyTarget } from '../scripts/package-local-project.mjs';

// Real ZIP bytes and real isolated source directories, with no Git commits,
// dependencies, product changes or writes to main/v0.20.
const base = 'e9c89288fa020070cd2dd3b3669ba2b7e310da94';
const worktree = fileURLToPath(new URL('../', import.meta.url));
const json = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + '\n');
function fixture() {
  const payload = new Map<string, { bytes: Buffer; origin: string }>(requiredSourcePaths.map((name: string) => [name, { bytes: Buffer.from('Synthetic source · ' + name + '\n'), origin: 'git-tracked' }]));
  payload.set('package.json', { bytes: json({ name: 'qala-atlas-city-core', version: '0.21.0' }), origin: 'git-tracked' });
  payload.set('package-lock.json', { bytes: json({ name: 'qala-atlas-city-core', version: '0.21.0', packages: { '': { version: '0.21.0' } } }), origin: 'git-tracked' });
  payload.set('lib/accepted-v020.ts', { bytes: Buffer.from('export const mandateVersion = "0.20";\n'), origin: 'explicit-untracked' });
  const old = new Map([...payload].map(([name, value]) => [name, value.bytes]));
  old.delete('drizzle/0002_multi_organization_memberships.sql'); old.delete('scripts/package-local-project.mjs'); old.delete('lib/accepted-v020.ts');
  old.set('package.json', json({ name: 'qala-atlas-city-core', version: '0.19.0' }));
  old.set('package-lock.json', json({ name: 'qala-atlas-city-core', version: '0.19.0', packages: { '': { version: '0.19.0' } } }));
  const source = { project: 'QALA Atlas', version: '0.21.0', headCommit: base, createdAt: '2026-12-02T00:00:00.000Z', trackedChangesIncluded: true, explicitUntrackedPaths: ['lib/accepted-v020.ts'], gitHistoryIncluded: false, runtimeDatabaseIncluded: false, uploadedFilesIncluded: false, dependenciesIncluded: false, preparedCandidate: true, installAllowed: false, baseFiles: [...old].map(([name, bytes]) => ({ path: name, bytes: bytes.length, sha256: sha256(bytes) })) };
  return { payload, source, old, ...buildCandidateArchive(payload, source) };
}
function rewrite(bytes: Buffer, change: (files: Map<string, Buffer>) => void): Buffer {
  const files = decodeZip(bytes); change(files); return encodeZip([...files].map(([name, content]) => ({ name, bytes: content })));
}
async function freshDirectory(label: string) {
  const prefix=process.env.QALA_TEST_OUTPUT_PREFIX||'prepare1-package-test';
  assert.match(prefix,/^(?:prepare1-package-test|v023-review1-[a-z0-9-]+|archive-[a-z0-9-]+)$/u);
  const directory = path.join(worktree, 'outputs', `${prefix}-${label}-${randomUUID()}`); await mkdir(directory, { recursive: true }); return directory;
}
async function writeTarget(directory: string, files: Map<string, Buffer>) {
  for (const [name, bytes] of files) { await mkdir(path.dirname(path.join(directory, name)), { recursive: true }); await writeFile(path.join(directory, name), bytes, { flag: 'wx' }); }
  await mkdir(path.join(directory, '.git/refs/heads'), { recursive: true }); await writeFile(path.join(directory, '.git/HEAD'), 'ref: refs/heads/main\n', { flag: 'wx' }); await writeFile(path.join(directory, '.git/refs/heads/main'), base + '\n', { flag: 'wx' });
}
async function allHashes(directory: string, prefix = ''): Promise<Array<[string, string]>> {
  const results: Array<[string, string]> = [];
  for (const entry of await readdir(path.join(directory, prefix), { withFileTypes: true })) { const name = path.join(prefix, entry.name); if (entry.isDirectory()) results.push(...await allHashes(directory, name)); else results.push([name, sha256(await readFile(path.join(directory, name)))]); }
  return results.sort(([a], [b]) => a.localeCompare(b));
}

test('full dirty source ZIP preserves baseline files, accepted v020 additions, inventory and arbitrary binary bytes', () => {
  const value = fixture(); value.payload.set('public/synthetic-original.bin', { bytes: Buffer.from([0, 255, 128, 1, 2]), origin: 'git-tracked' });
  const archive = buildCandidateArchive(value.payload, value.source), inspected = inspectCandidate(archive.bytes, sha256(archive.bytes), base);
  assert.equal(inspected.manifest.version, '0.21.0'); assert.equal(inspected.manifest.source.trackedChangesIncluded, true); assert.equal(inspected.manifest.source.installAllowed, false);
  assert.equal(inspected.sourceFiles, value.payload.size); assert.deepEqual(inspected.files.get('public/synthetic-original.bin'), Buffer.from([0, 255, 128, 1, 2]));
  assert.deepEqual(inspected.files.get('lib/accepted-v020.ts'), value.payload.get('lib/accepted-v020.ts')!.bytes);
  assert.ok(inspected.files.get('FILES_SHA256.txt')!.toString().includes(sha256(inspected.files.get('PROJECT_MANIFEST.json')!)));
});

test('v022 source ZIP keeps v020/v021 sources and requires the calendar release documentation', () => {
  const value = fixture();
  value.source.version = '0.22.0';
  value.payload.set('package.json', { bytes: json({ name: 'qala-atlas-city-core', version: '0.22.0' }), origin: 'git-tracked' });
  value.payload.set('package-lock.json', { bytes: json({ name: 'qala-atlas-city-core', version: '0.22.0', packages: { '': { version: '0.22.0' } } }), origin: 'git-tracked' });
  const documentation = ['docs/CHANGELOG-v0.22.md', 'docs/CALENDAR_AND_RECURRING_WORK.md', 'docs/HANDOFF-v0.22.md'];
  for (const name of documentation) value.payload.set(name, { bytes: Buffer.from('Calendar release documentation\n'), origin: 'git-tracked' });
  const archive = buildCandidateArchive(value.payload, value.source);
  const inspected = inspectCandidate(archive.bytes, sha256(archive.bytes), base);
  assert.equal(inspected.manifest.version, '0.22.0');
  assert.deepEqual(inspected.files.get('lib/accepted-v020.ts'), value.payload.get('lib/accepted-v020.ts')!.bytes);
  assert.ok(inspected.files.has('docs/MULTI_ORGANIZATION_ACCOUNTS.md'));
  value.payload.delete(documentation[0]);
  const incomplete = buildCandidateArchive(value.payload, value.source);
  assert.throws(() => inspectCandidate(incomplete.bytes, sha256(incomplete.bytes), base), /Required calendar source/u);
});

test('trusted external hash and expected base are required independently of the ZIP self-manifest', () => {
  const { bytes } = fixture();
  assert.throws(() => inspectCandidate(bytes, '', base), /trusted external/u);
  assert.throws(() => inspectCandidate(bytes, '0'.repeat(64), base), /SHA-256 mismatch/u);
  assert.throws(() => inspectCandidate(bytes, sha256(bytes), 'f'.repeat(40)), /incompatible source manifest/u);
});

test('modified, missing and additional members are rejected even when ZIP transport hash is updated', () => {
  const { bytes } = fixture();
  for (const mutation of [
    (files: Map<string, Buffer>) => files.set('QALA_Atlas/lib/accepted-v020.ts', Buffer.from('changed')),
    (files: Map<string, Buffer>) => files.delete('QALA_Atlas/lib/accepted-v020.ts'),
    (files: Map<string, Buffer>) => files.set('QALA_Atlas/extra-user-data.txt', Buffer.from('unlisted')),
  ]) { const invalid = rewrite(bytes, mutation); assert.throws(() => inspectCandidate(invalid, sha256(invalid), base), /missing or modified|members differ/u); }
});

test('foreign project, package-lock mismatch and falsified source declaration do not pass candidate preflight', () => {
  const value = fixture();
  for (const mutation of [
    () => value.payload.set('package.json', { bytes: json({ name: 'other-project', version: '0.21.0' }), origin: 'git-tracked' }),
    () => value.payload.set('package-lock.json', { bytes: json({ version: '0.19.0', packages: { '': { version: '0.19.0' } } }), origin: 'git-tracked' }),
  ]) { const fresh = fixture(); value.payload = fresh.payload; mutation(); const invalid = buildCandidateArchive(value.payload, fresh.source).bytes; assert.throws(() => inspectCandidate(invalid, sha256(invalid), base), /identity\/version/u); }
  const invalid = buildCandidateArchive(fixture().payload, { ...fixture().source, dependenciesIncluded: true }).bytes; assert.throws(() => inspectCandidate(invalid, sha256(invalid), base), /unexpected data/u);
});

test('private paths, traversal, Windows aliases and fake credential values fail before packaging', () => {
  for (const name of ['.wrangler/state/v3/d1/data.sqlite', '.sites-runtime/node/node.exe', 'node_modules/pkg/index.js', '.env.production', '.aws/credentials', 'uploads/original.pdf', 'outputs/qa.log']) assert.ok(exclusionReason(name));
  for (const name of ['../outside', 'C:/escape', 'folder\\escape', 'folder/CON.txt', 'folder/end.', 'folder/end ', '/absolute', 'a//b']) assert.throws(() => safeRelative(name), /Unsafe/u);
  const value = fixture(); value.payload.set('lib/credential.txt', { bytes: Buffer.from('key=' + 'sk-proj-' + 'A'.repeat(40)), origin: 'git-tracked' });
  assert.throws(() => buildCandidateArchive(value.payload, value.source), error => error instanceof Error && /Potential credential/u.test(error.message) && !error.message.includes('A'.repeat(40)));
});

test('ZIP reader rejects case collisions, foreign roots, traversal names, broken CRC and hidden bytes', () => {
  const value = fixture();
  const caseCollision = rewrite(value.bytes, files => files.set('QALA_Atlas/PACKAGE.json', Buffer.from('{}'))); assert.throws(() => inspectCandidate(caseCollision, sha256(caseCollision), base), /case-colliding/u);
  const foreign = encodeZip([{ name: 'OTHER/package.json', bytes: Buffer.from('{}') }]); assert.throws(() => inspectCandidate(foreign, sha256(foreign), base), /Foreign archive root/u);
  const traversal = encodeZip([{ name: 'QALA_Atlas/xx/evil.ts', bytes: Buffer.from('bad') }]); for (let offset = traversal.indexOf(Buffer.from('/xx/')); offset >= 0; offset = traversal.indexOf(Buffer.from('/xx/'), offset + 4)) Buffer.from('/../').copy(traversal, offset); assert.throws(() => decodeZip(traversal), /Unsafe/u);
  const badCrc = Buffer.from(value.bytes); badCrc.writeUInt32LE((badCrc.readUInt32LE(14) ^ 1) >>> 0, 14); assert.throws(() => decodeZip(badCrc), /local name or payload/u);
  assert.throws(() => decodeZip(Buffer.concat([value.bytes, Buffer.from('hidden')])), /end directory/u);
});

test('candidate verifier refuses a missing mandatory source even with internally consistent inventory', () => {
  const value = fixture(); value.payload.delete('docs/HANDOFF-v0.21.md'); const invalid = buildCandidateArchive(value.payload, value.source).bytes;
  assert.throws(() => inspectCandidate(invalid, sha256(invalid), base), /Required source/u);
});

test('readonly0.19 compatibility checks real source bytes, raw HEAD and applied migrations without Git trust changes', async () => {
  const value = fixture(), directory = await freshDirectory('target'); await writeTarget(directory, value.old);
  await mkdir(path.join(directory, '.sites-runtime'), { recursive: true }); await writeFile(path.join(directory, '.sites-runtime/local-migrations.json'), json({ files: Object.fromEntries([...value.old].filter(([name]) => name.endsWith('.sql')).map(([name, bytes]) => [path.basename(name), sha256(bytes)])) }), { flag: 'wx' });
  await mkdir(path.join(directory, '.wrangler/state/v3/r2'), { recursive: true }); await writeFile(path.join(directory, '.wrangler/state/v3/r2/synthetic-untouched.bin'), Buffer.from([0, 1, 255]), { flag: 'wx' });
  const before = await allHashes(directory), result = await verifyTarget(inspectCandidate(value.bytes, sha256(value.bytes), base), directory);
  assert.equal(result.compatible, true); assert.equal(result.fromVersion, '0.19.0'); assert.equal(result.toVersion, '0.21.0'); assert.equal(result.gitTrustChanged, false); assert.equal(result.targetDataOpened, false); assert.equal(result.filesChanged, false); assert.equal(result.installAllowed, false); assert.equal(result.migrationMarkerChecked, true); assert.deepEqual(await allHashes(directory), before);
});

test('modified0.19 source, wrong HEAD, another version and changed old SQL fail target compatibility', async () => {
  const value = fixture(), inspection = inspectCandidate(value.bytes, sha256(value.bytes), base);
  for (const [label, name, bytes] of [
    ['source', 'START_QALA.cmd', Buffer.from('modified')], ['head', '.git/refs/heads/main', Buffer.from('f'.repeat(40) + '\n')], ['version', 'package.json', json({ name: 'qala-atlas-city-core', version: '0.20.0' })],
  ] as const) { const directory = await freshDirectory(label); await writeTarget(directory, value.old); await writeFile(path.join(directory, name), bytes); await assert.rejects(() => verifyTarget(inspection, directory), /base source differs|HEAD differs|expected QALA Atlas/u); }
  const directory = await freshDirectory('migration'); await writeTarget(directory, value.old);
  const changed = fixture(); changed.payload.set('drizzle/0001_oval_warhawk.sql', { bytes: Buffer.from('ALTER TABLE changed;'), origin: 'git-tracked' }); const bad = buildCandidateArchive(changed.payload, changed.source).bytes;
  await assert.rejects(() => verifyTarget(inspectCandidate(bad, sha256(bad), base), directory), /migration changed/u);
});

test('a marker referencing a missing migration fails even when its hash is the digest of an empty file', async () => {
  const value = fixture(), directory = await freshDirectory('missing-marker-file'); await writeTarget(directory, value.old);
  await mkdir(path.join(directory, '.sites-runtime'), { recursive: true }); await writeFile(path.join(directory, '.sites-runtime/local-migrations.json'), json({ files: { '0003_missing.sql': sha256(Buffer.alloc(0)) } }), { flag: 'wx' });
  await assert.rejects(() => verifyTarget(inspectCandidate(value.bytes, sha256(value.bytes), base), directory), /Applied migration marker differs/u);
});

test('standalone CLI verifies an actual ZIP without npm dependencies and cannot install or overwrite a package', async () => {
  const value = fixture(), directory = await freshDirectory('cli'), archive = path.join(directory, 'candidate.zip'), script = path.join(directory, 'preflight.mjs');
  await writeFile(archive, value.bytes, { flag: 'wx' }); await writeFile(script, await readFile(path.join(worktree, 'scripts/package-local-project.mjs')), { flag: 'wx' });
  const direct = await verifyPackage({ archive, expectedSha256: sha256(value.bytes), expectedBase: base }); assert.equal(direct.sourceArchiveSha256, sha256(value.bytes));
  const before = await allHashes(directory), checked = spawnSync(process.execPath, [script, 'verify-candidate', '--archive', archive, '--sha256', sha256(value.bytes), '--expected-base', base], { encoding: 'utf8', cwd: directory });
  assert.equal(checked.status, 0, checked.stderr); const result = JSON.parse(checked.stdout); assert.equal(result.verified, true); assert.equal(result.cleanCommittedRelease, false); assert.equal(result.filesChanged, false); assert.deepEqual(await allHashes(directory), before);
  const install = spawnSync(process.execPath, [script, 'install', '--archive', archive], { encoding: 'utf8', cwd: directory }); assert.equal(install.status, 1); assert.deepEqual(await allHashes(directory), before);
});

test('the existing strict clean-release exporter is preserved byte-for-byte', () => {
  // Its bytes remain the existing strict gate; this task introduces a clearly named separate preflight.
  // Pinned by SHA-256 of the file at `base`: that commit is not in every clone (the GitHub import
  // starts from a single squashed commit), so `git show base:...` cannot be the reference.
  const pinned = '97278fde7d54f3cb5b2118482d3c7294177df35100d1e7cbce151773adaa40ff';
  return readFile(path.join(worktree, 'scripts/export-local-project.py')).then(current => assert.equal(sha256(current), pinned));
});
