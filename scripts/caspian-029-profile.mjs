import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { assertSafeDirectory } from './standalone-storage.mjs';
import { backupNode, restoreNode, validateNodeArchive } from './standalone-archive.mjs';
import { createCaspianClient, root, sha } from './caspian-http-client.mjs';
import { installCaspian } from './caspian-profile.mjs';
import { createLocalOperationLock } from './local-operation-lock.mjs';
import { readCorrectionSnapshot } from './caspian-r1-patch.mjs';
import { upgradeCaspian029 } from './caspian-029-upgrade.mjs';

export const caspian029Version = '0.29.0';
export const caspian029DataRoot = path.resolve(root, '.selfhost-test-v029-caspian');
export const caspian029ResultRoot = path.resolve(root, '../handoff-v029/codex-result');
const privateRoot = path.join(caspian029ResultRoot, 'private');
const legacyRoot = path.resolve(root, '.selfhost-test-v028-caspian');
export const acceptedCaspianArchive = {
  file: path.resolve(root, '../handoff-v028/deployment-20261209/server-import/current-20261209-8f73d62a/private/current-caspian-r1-20261209.zip'),
  bytes: 16583101,
  sha256: 'af86f9de9208572e2f4f24537bf4e1661acb9cf676b880c55918110da953f464',
};
const read = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const json = value => JSON.stringify(value, null, 2) + '\n';
const relativeInside = (parent, child) => {
  const relative = path.relative(parent, path.resolve(child));
  return !!relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
};
const fileHash = async file => sha(await fs.readFile(file));
function assertPrivateProfile(directory) {
  assert.ok(relativeInside(privateRoot, directory) || path.resolve(directory) === caspian029DataRoot,
    'Only an isolated 0.29 profile may be inspected or upgraded');
  assertSafeDirectory(directory);
}
async function requireMissing(target) {
  try {
    await fs.lstat(target);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error('The target already exists and was preserved: ' + target);
}
export async function readCaspian029Build(receipt) {
  const filename = path.resolve(receipt ?? path.join(caspian029ResultRoot, 'node-build.json'));
  const value = await read(filename);
  assert.equal(value.version, caspian029Version);
  assert.equal(value.profile, 'node');
  assert.equal(value.exitCode, 0);
  assert.equal(value.sourceStable, true);
  assert.deepEqual(value.sourceBefore, value.sourceAfter);
  const artifact = value.artifact;
  assertSafeDirectory(artifact.root);
  const files = [];
  async function walk(folder, prefix = '') {
    for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
      const filename = path.join(folder, entry.name), name = prefix + entry.name;
      assert.ok(!entry.isSymbolicLink(), 'Redirected artifact entry');
      if (entry.isDirectory()) await walk(filename, name + '/');
      else {
        assert.ok(entry.isFile());
        const bytes = await fs.readFile(filename);
        files.push({ path: name, bytes: bytes.length, sha256: sha(bytes) });
      }
    }
  }
  await walk(artifact.root);
  files.sort((left, right) => left.path.localeCompare(right.path));
  assert.deepEqual(files, artifact.entries, 'Production artifact changed since build');
  assert.equal(sha(files.map(file => file.path + '\0' + file.sha256 + '\0' + file.bytes + '\n').join('')), artifact.treeSha256);
  assert.ok(files.some(file => file.path === 'server/standalone-entry.mjs'));
  return { receipt: filename, ...value };
}

export async function readCaspian029Marker(directory) {
  assertPrivateProfile(directory);
  const markerFile = path.join(directory, 'CASPIAN_PROFILE.json');
  const markerInfo = await fs.lstat(markerFile);
  assert.ok(markerInfo.isFile() && !markerInfo.isSymbolicLink());
  const marker = await read(markerFile);
  assert.ok(marker.ready === true && marker.productVersion === caspian029Version && marker.seedVersion === 'caspian-v029.1' && marker.schemaVersion === 1 &&
    /^ws_[a-f0-9]{32}$/u.test(marker.workspaceId), 'Нужен подготовленный учебный профиль 0.29.');
  return marker;
}

export async function loadCaspianAccounts(credentialPath) {
  const filename = path.resolve(credentialPath);
  assertSafeDirectory(path.dirname(filename));
  const info = await fs.lstat(filename);
  assert.ok(info.isFile() && !info.isSymbolicLink());
  const { accounts } = await read(filename);
  assert.ok(Array.isArray(accounts) && accounts.length === 10, 'Expected ten private synthetic accounts');
  const keys = ['admin', 'ksk', 'osi', 'representative', 'shop', 'lift', 'resident', 'unassigned', 'disabled', 'office'];
  const selected = {};
  for (const key of keys) {
    const account = accounts.find(account => account.email === key + '@synthetic.invalid');
    assert.ok(typeof account?.password === 'string' && account.password.length > 0, 'Private synthetic account unavailable');
    selected[key] = { email: account.email, password: account.password };
  }
  return selected;
}

export function snapshotCaspian029(directory, workspaceId) {
  assertPrivateProfile(directory);
  const db = readCorrectionSnapshot(directory);
  const workspace = db.workspaces.find(row => row.id === workspaceId);
  assert.ok(workspace, 'Missing teaching workspace');
  const counts = {
    revision: workspace.revision,
    entities: db.entities.length,
    relations: db.relations.length,
    accounts: db.auth_accounts.length,
    memberships: db.workspace_members.length,
    documents: db.module_records.filter(row => row.collection === 'documents').length,
    cases: db.entities.filter(row => /^CS28-(H[1-4]|SHOP|OFFICE)-C0[12]$/u.test(row.id)).length,
    authAudit: db.auth_audit.length,
    authSessions: db.auth_sessions.length,
    authTokens: db.auth_tokens.length,
  };
  return { db, workspace, counts };
}

function compareExisting(before, after) {
  const privateEqual = (old, current, label) => assert.ok(isDeepStrictEqual(old, current), label);
  const { db: old } = before, { db: current } = after;
  privateEqual(old.qala_installation, current.qala_installation, 'Installation identity changed');
  privateEqual(old.auth_accounts, current.auth_accounts, 'Account IDs, hashes or status changed');
  privateEqual(old.workspace_members, current.workspace_members, 'Memberships or grants changed');
  privateEqual({ ...after.workspace, revision: before.workspace.revision, write_token: before.workspace.write_token },
    before.workspace, 'Workspace identity changed');
  const oldEntities = new Map(old.entities.map(row => [row.id, row]));
  const added = current.entities.filter(row => !oldEntities.has(row.id)).map(row => row.id).sort();
  const currentEntities = new Map(current.entities.map(row => [row.id, row]));
  const modified = [];
  for (const [id, row] of oldEntities) {
    const replacement = currentEntities.get(id);
    assert.ok(replacement, 'Deleted pre-existing entity: ' + id);
    for (const key of ['id', 'workspace_id', 'parent_id', 'type_id', 'visibility']) {
      assert.equal(replacement[key], row[key], 'Changed identity or access on ' + id);
    }
    if (isDeepStrictEqual(row, replacement)) continue;
    assert.ok(replacement.version > row.version, 'Entity edit omitted its version change');
    const a = JSON.parse(row.payload), b = JSON.parse(replacement.payload);
    assert.equal(a.createdAt, b.createdAt);
    modified.push({ id, before: row.version, after: replacement.version });
  }
  for (const table of ['module_records', 'auth_audit', 'relations']) {
    const key = row => [row.workspace_id, row.collection, row.id].join('/');
    const currentRows = new Map(current[table].map(row => [key(row), row]));
    for (const row of old[table]) privateEqual(row, currentRows.get(key(row)), 'Pre-existing ' + table + ' record changed');
  }
  return { accountsAndHashesPreserved: true, membershipsAndGrantsPreserved: true, previousHistoryPreserved: true, removedEntityIds: [], added, modified };
}

export async function upgradePrivateCaspianProfile({ directory, receipt, output, credentials, origin, build }) {
  assert.ok(relativeInside(privateRoot, directory), 'Upgrade requires a private clone');
  assert.ok(relativeInside(privateRoot, output), 'Upgrade transport logs require private output');
  assertPrivateProfile(directory);
  build ??= await readCaspian029Build(receipt);
  const original = await read(path.join(directory, 'CASPIAN_PROFILE.json'));
  assert.equal(original.ready, true);
  assert.ok(['caspian-v028.1', 'caspian-v029.1'].includes(original.seedVersion));
  const before = snapshotCaspian029(directory, original.workspaceId);
  const client = await createCaspianClient({
    dataRoot: directory, outDir: build.artifact.root, output, workspaceId: original.workspaceId,
    accounts: { admin: credentials.admin }, trackProcessIdentity: true,
  });
  let applied, second;
  try {
    await client.start();
    await client.login('admin');
    applied = await upgradeCaspian029({ client, createdAt: original.createdAt, workspaceId: original.workspaceId });
    if (['PASS', 'NO_OP'].includes(applied.status)) {
      const revisionBeforeReplay = (await client.get()).state.revision;
      second = await upgradeCaspian029({ client, createdAt: original.createdAt, workspaceId: original.workspaceId });
      assert.equal(second.status, 'NO_OP');
      assert.equal((await client.get()).state.revision, revisionBeforeReplay, 'Replay changed workspace revision');
    }
  } finally {
    try {
      if (client.cookies.admin) await client.call('/api/auth/logout', { body: {}, selector: false });
    } finally {
      await client.stop();
      await client.flush();
    }
  }
  const after = snapshotCaspian029(directory, original.workspaceId);
  const delta = compareExisting(before, after);
  const successful = ['PASS', 'NO_OP'].includes(applied.status);
  if (successful && original.productVersion !== caspian029Version) {
    const previousCoverage = await read(path.join(directory, 'CASPIAN_COVERAGE.json'));
    const coverage = {
      ...previousCoverage,
      version: caspian029Version,
      atlas: {
        format: 'qala-caspian-atlas-v029',
        dataset: 'training',
        origin,
        baseRevision: before.counts.revision,
        completedRevision: after.counts.revision,
      },
      counts: { ...previousCoverage.counts, entities: after.counts.entities, relations: after.counts.relations },
      finishedAt: new Date().toISOString(),
    };
    const profile = { ...original, seedVersion: 'caspian-v029.1', productVersion: caspian029Version };
    for (const [name, value] of [['CASPIAN_COVERAGE.json', coverage], ['CASPIAN_PROFILE.json', profile]]) {
      const stageFile = path.join(output, name + '.next');
      await fs.writeFile(stageFile, json(value), { flag: 'wx', mode: 0o600 });
      await fs.rename(stageFile, path.join(directory, name));
    }
  }
  return { status: applied.status, workspaceId: original.workspaceId, before: before.counts, after: after.counts,
    delta, applied, second, http: client.requests.length, processes: client.processes };
}

export async function publishCaspian029Profile(directory) {
  assert.ok(relativeInside(privateRoot, directory), 'Publish requires the prepared private 0.29 clone');
  await readCaspian029Marker(directory);
  const lock = createLocalOperationLock({ root, command: 'caspian-029-publish', lockDirectory: privateRoot, lockName: 'prepare.lock', registerExit: false });
  lock.acquire();
  try {
    await requireMissing(caspian029DataRoot);
    assertSafeDirectory(path.dirname(caspian029DataRoot));
    await fs.rename(directory, caspian029DataRoot);
    return caspian029DataRoot;
  } finally {
    lock.release();
  }
}

export async function prepareCaspian029({ mode, receipt, run, publish = false }) {
  assert.ok(['archive-upgrade', 'fresh-install'].includes(mode));
  run = path.resolve(run);
  assert.ok(relativeInside(privateRoot, run), 'Use a new run inside handoff-v029/codex-result/private');
  assertSafeDirectory(path.dirname(run), { create: true });
  const lock = createLocalOperationLock({ root, command: 'caspian-029-prepare', lockDirectory: privateRoot, lockName: 'prepare.lock', registerExit: false });
  lock.acquire();
  try {
    if (publish) await requireMissing(caspian029DataRoot);
    await fs.mkdir(run);
    const directory = path.join(run, 'profile');
    const build = await readCaspian029Build(receipt);
    let restored, fresh, credentials;
    if (mode === 'archive-upgrade') {
      const archive = await validateNodeArchive(acceptedCaspianArchive.file);
      assert.equal(archive.archiveBytes, acceptedCaspianArchive.bytes);
      assert.equal(archive.archiveSha256, acceptedCaspianArchive.sha256);
      assert.equal(archive.domain.objects.length, 47);
      restored = await restoreNode({ archive: acceptedCaspianArchive.file, target: directory });
      const before = snapshotCaspian029(directory, 'ws_acc53cd25d231c295cbdcd7cf4c6a940');
      assert.deepEqual(before.counts, { revision: 224, entities: 285, relations: 38, accounts: 10,
        memberships: 7, documents: 47, cases: 12, authAudit: 57, authSessions: 0, authTokens: 0 });
      credentials = await loadCaspianAccounts(path.join(legacyRoot, 'LOCAL_TEST_CREDENTIALS.json'));
    } else {
      fresh = await installCaspian({ dataRoot: directory, outDir: build.artifact.root, evidenceRoot: path.join(run, 'initial-seed'), atlasStage: true });
      assert.equal(fresh.created, true);
      credentials = await loadCaspianAccounts(path.join(directory, 'LOCAL_TEST_CREDENTIALS.json'));
    }
    const upgraded = await upgradePrivateCaspianProfile({ directory, output: path.join(run, 'upgrade'), credentials, origin: mode, build });
    const proof = { format: 'qala-caspian-029-preparation-v1', mode, source: build.source, artifact: build.artifact.treeSha256,
      archive: restored ? { bytes: acceptedCaspianArchive.bytes, sha256: restored.archiveSha256 } : null, fresh, restored, ...upgraded, finishedAt: new Date().toISOString() };
    if (!['PASS', 'NO_OP'].includes(upgraded.status)) return proof;
    assert.ok(['PASS', 'NO_OP'].includes(upgraded.status));
    const archiveFile = path.join(run, 'private-caspian-029.zip');
    const backup = await backupNode({ source: directory, output: archiveFile });
    const validated = await validateNodeArchive(archiveFile);
    assert.equal(validated.manifest.applicationVersion, caspian029Version);
    assert.equal(validated.archiveSha256, backup.archiveSha256);
    if (restored) {
      const input = await validateNodeArchive(acceptedCaspianArchive.file);
      // Restore writes a new filesystem object version and upload timestamp.
      // Its original service metadata remains bound to the exact input archive.
      const stableOriginals = archive => archive.domain.objects.map(({ key, sha256, bytes, metadata }) => {
        const properties = { ...metadata };
        delete properties.uploaded;
        delete properties.version;
        return { key, sha256, bytes, properties };
      });
      assert.ok(isDeepStrictEqual(stableOriginals(input), stableOriginals(validated)), 'Original bytes or document metadata changed');
      assert.equal(validated.sourceProvenance.archiveSha256, input.archiveSha256);
      const originalServiceMetadata = input.domain.objects.map(({ key, sha256, metadata }) => ({ key, sha256, metadata }));
      assert.ok(isDeepStrictEqual(validated.sourceProvenance.originalServiceMetadata, originalServiceMetadata), 'Original service metadata was not preserved in provenance');
    }
    proof.privateBackup = { bytes: backup.archiveBytes, sha256: backup.archiveSha256, objects: validated.domain.objects.length, provenanceDepthIncreased: !!restored };
    proof.profile = directory;
    if (publish) {
      await requireMissing(caspian029DataRoot);
      assertSafeDirectory(path.dirname(caspian029DataRoot));
      await fs.rename(directory, caspian029DataRoot);
      proof.profile = caspian029DataRoot;
    }
    proof.receiptSha256 = await fileHash(build.receipt);
    return proof;
  } finally {
    lock.release();
  }
}
