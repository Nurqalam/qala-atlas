// Explicit, opt-in correction. Normal startup never imports this module.
// Mutations use the authenticated production API; SQLite access below is read-only.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { createCaspianClient, root, sha } from './caspian-http-client.mjs';
import { createLocalOperationLock } from './local-operation-lock.mjs';
import { assertSafeDirectory } from './standalone-storage.mjs';
import { backupNode, validateNodeArchive } from './standalone-archive.mjs';
import { inventory } from './operations-verify.mjs';
import { dataReviewFreshness } from '../lib/data-review-status.ts';
import { createCaspianState } from '../lib/caspian-seed.ts';

export const CASPIAN_R1_CORRECTION = 'caspian-v028-r1-data-1';
const targets = ['CS28-SHOP', 'FACILITY-SHOP', 'CS28-H4', 'ROOF-H4-01'];
const clone = value => structuredClone(value);
const equal = (left, right) => isDeepStrictEqual(left, right);
const within = (parent, value) => path.resolve(value).startsWith(path.resolve(parent) + path.sep);
const suffix = ' Все данные учебные; не использовать для реальных операций.';
const oldDescription = 'Самостоятельное нежилое строение 30 × 22 м, 1 этаж(а). Условная геометрия и назначение.' + suffix;
const newDescription = 'Самостоятельное двухэтажное нежилое строение 30 × 22 м, общая площадь 1320 м². Условная геометрия и назначение.' + suffix;
const fresh = createCaspianState('2026-12-08T10:00:00.000Z');
const sourceEntity = id => fresh.entities.find(entity => entity.id === id);
const newGeometry = sourceEntity('CS28-SHOP').data.geo_synthetic_geometry;
const oldGeometry = JSON.stringify({ ...JSON.parse(newGeometry), levels: 1 });
export const correctionFields = {
  'CS28-SHOP': { description: [oldDescription, newDescription], 'data.area': [660, 1320], 'data.geo_synthetic_geometry': [oldGeometry, newGeometry] },
  'FACILITY-SHOP': { 'data.area': [660, 1320], 'data.dimensions': ['30 × 22 м; 1 этажа', '30 × 22 м; 2 этажа'] },
  'CS28-H4': { 'data.roof': ['Плоская мембранная', 'Двускатная, зелёное покрытие'] },
  'ROOF-H4-01': {
    'data.location': ['Всё пятно здания; примыкание северной секции', 'Всё пятно здания; площадь дана в горизонтальной проекции'],
    'data.roofType': ['Плоская, мембранная', 'Двускатная'],
    'data.slope': [2, 40],
    'data.covering': ['Учебная полимерная мембрана', 'Учебное зелёное металлическое покрытие'],
    'data.drainage': ['Внутренние воронки', 'Наружные желоба и водосточные трубы'],
  },
};
const valueAt = (entity, key) => key.startsWith('data.') ? entity.data[key.slice(5)] : entity[key];
export function planEntityCorrection(entity) {
  assert.ok(correctionFields[entity.id], 'Not a correction target');
  const fields = Object.entries(correctionFields[entity.id]).map(([field, [expected, target]]) => {
    const actual = valueAt(entity, field);
    return { field, expected, actual, target, status: equal(actual, target) ? 'NO_OP' : equal(actual, expected) ? 'READY' : 'CONFLICT' };
  });
  const conflicts = fields.filter(field => field.status === 'CONFLICT');
  const patch = {};
  if (!conflicts.length) for (const field of fields.filter(field => field.status === 'READY')) {
    if (field.field.startsWith('data.')) (patch.data ??= {})[field.field.slice(5)] = field.target;
    else patch[field.field] = field.target;
  }
  return { id: entity.id, version: entity.version, status: conflicts.length ? 'CONFLICT' : Object.keys(patch).length ? 'READY' : 'NO_OP', fields, patch };
}

// Private rows are compared in memory and represented only by aggregate SHA receipts.
export function readCorrectionSnapshot(dataRoot) {
  const db = new DatabaseSync(path.join(dataRoot, 'application.sqlite'), { readOnly: true });
  try {
    db.exec('BEGIN');
    const rows = table => db.prepare('SELECT * FROM "' + table + '" ORDER BY rowid').all().map(row => ({ ...row }));
    const result = Object.fromEntries(['qala_installation', 'workspaces', 'object_types', 'entities', 'relations', 'module_records', 'workspace_members', 'auth_accounts', 'auth_sessions', 'auth_tokens', 'auth_audit'].map(table => [table, rows(table)]));
    db.exec('COMMIT');
    return result;
  } finally { db.close(); }
}
function stateOf(snapshot, workspaceId) {
  const header = snapshot.workspaces.find(row => row.id === workspaceId);
  assert.ok(header, 'Profile workspace is missing');
  const records = table => snapshot[table].filter(row => row.workspace_id === workspaceId).map(row => JSON.parse(row.payload));
  const state = { revision: header.revision, entities: records('entities'), types: records('object_types'), relations: records('relations'), audit: [] };
  for (const row of snapshot.module_records.filter(row => row.workspace_id === workspaceId)) (state[row.collection] ??= []).push(JSON.parse(row.payload));
  return state;
}
function privateSame(left, right, message) { assert.ok(equal(left, right), message + ' (private values withheld)'); }
function assertProfile(marker, snapshot) {
  assert.equal(marker.ready, true); assert.equal(marker.seedVersion, 'caspian-v028.1'); assert.equal(marker.schemaVersion, 1); assert.equal(marker.productVersion, '0.28.0');
  assert.deepEqual([...marker.accounts].sort(), ['admin', 'disabled', 'ksk', 'lift', 'office', 'osi', 'representative', 'resident', 'shop', 'unassigned'].sort());
  assert.equal(snapshot.qala_installation.length, 1); assert.equal(snapshot.qala_installation[0].mode, 'test'); assert.equal(snapshot.qala_installation[0].workspace_id, marker.workspaceId);
  assert.equal(snapshot.workspaces.find(row => row.id === marker.workspaceId)?.created_at, marker.createdAt);
  assert.equal(snapshot.auth_accounts.length, 10);
  assert.ok(snapshot.auth_accounts.some(row => row.login === 'admin@synthetic.invalid' && row.admin === 1 && row.status === 'active'));
  const state = stateOf(snapshot, marker.workspaceId);
  for (const id of targets) {
    const entity = state.entities.find(item => item.id === id), template = sourceEntity(id);
    assert.ok(entity, 'Missing correction target ' + id);
    for (const field of ['id', 'typeId', 'parentId']) assert.equal(entity[field], template[field], id + ' identity mismatch');
    assert.equal(entity.data.syntheticFixtureKey, id);
  }
  const shop = state.entities.find(entity => entity.id === 'CS28-SHOP');
  assert.equal(shop.data.geo_source_id, 'synthetic:caspian-v028:CS28-SHOP');
  // Footprint, coordinate provenance, height and plot are never inferred from the picture.
  privateSame(shop.position, sourceEntity('CS28-SHOP').position, 'Pinned shop geometry changed');
  const plot = state.entities.find(entity => entity.id === 'CS28-PLOT-SHOP');
  for (const field of ['landArea', 'geo_synthetic_geometry']) privateSame(plot.data[field], sourceEntity(plot.id).data[field], 'Pinned shop plot changed');
  const home = state.entities.find(entity => entity.id === 'CS28-H4');
  for (const field of ['floors', 'entrances', 'apartments', 'geo_synthetic_geometry', 'accessibility']) privateSame(home.data[field], sourceEntity(home.id).data[field], 'Pinned H4 identity/geometry changed');
  const roof = state.entities.find(entity => entity.id === 'ROOF-H4-01');
  assert.equal(roof.data.measuredArea, 1040, 'Pinned horizontal roof area changed');
  return state;
}
function domainFingerprint(snapshot) { return sha(JSON.stringify(Object.fromEntries(['qala_installation', 'workspaces', 'object_types', 'entities', 'relations', 'module_records', 'workspace_members', 'auth_accounts'].map(table => [table, snapshot[table]])))); }
function assertPreserved(before, after, changed, workspaceId) {
  for (const table of ['qala_installation', 'object_types', 'relations', 'workspace_members', 'auth_accounts', 'auth_tokens']) privateSame(after[table], before[table], table + ' changed');
  for (const row of before.auth_sessions) privateSame(after.auth_sessions.find(candidate => candidate.token_hash === row.token_hash), row, 'A previous session changed');
  for (const row of before.auth_audit) privateSame(after.auth_audit.find(candidate => candidate.id === row.id), row, 'A previous auth history row changed');
  assert.equal(after.entities.length, before.entities.length);
  for (const old of before.entities) {
    const current = after.entities.find(row => row.workspace_id === old.workspace_id && row.id === old.id); assert.ok(current);
    if (old.workspace_id !== workspaceId || !changed.includes(old.id)) privateSame(current, old, 'An unrelated entity changed');
    else {
      const left = JSON.parse(old.payload), right = JSON.parse(current.payload), expected = clone(left), planned = planEntityCorrection(left);
      Object.assign(expected, planned.patch); expected.data = { ...left.data, ...(planned.patch.data ?? {}) };
      for (const field of ['version', 'updatedAt', 'verified']) delete expected[field];
      for (const field of ['version', 'updatedAt', 'verified']) delete right[field];
      privateSame(right, expected, 'Correction changed unrelated entity fields');
      assert.equal(current.version, old.version + 1);
    }
  }
  const oldModules = before.module_records, newModules = after.module_records;
  for (const row of oldModules) privateSame(newModules.find(candidate => candidate.workspace_id === row.workspace_id && candidate.collection === row.collection && candidate.id === row.id), row, 'Historical/module record changed');
  const extra = newModules.filter(row => !oldModules.some(old => old.workspace_id === row.workspace_id && old.collection === row.collection && old.id === row.id));
  assert.equal(extra.length, changed.length); assert.ok(extra.every(row => row.collection === 'audit'));
  for (const old of before.workspaces) {
    const current = after.workspaces.find(row => row.id === old.id), writes = old.id === workspaceId ? changed.length : 0;
    privateSame({ ...current, revision: old.revision, write_token: old.write_token }, old, 'Workspace identity changed');
    assert.equal(current.revision, old.revision + writes);
    if (writes) assert.ok(typeof current.write_token === 'string' && /^[a-f0-9-]{36}$/u.test(current.write_token) && current.write_token !== old.write_token, 'Domain CAS rotation failed (values withheld)');
    else privateSame(current.write_token, old.write_token, 'Unchanged workspace CAS rotated');
  }
  return { unchangedAccountsAndPasswordHashes: true, unchangedMembershipsAndTokens: true, previousSessionsUnchanged: true, previousHistoryUnchanged: true, unchangedEntityIds: true, newDomainAuditRows: extra.length, unchangedModuleRecords: oldModules.length, workspaceCasRotatedByDomainCommands: changed.length > 0 };
}
const publicBackup = value => ({ status: value.status, bytes: value.archiveBytes, sha256: value.archiveSha256, objects: value.objects, exclusiveRuntimeLock: value.exclusiveRuntimeLock, privateArchiveExcludedFromDelivery: true });

export async function applyCaspianR1Correction({ dataRoot = path.join(root, '.selfhost-test-v028-caspian'), directory, buildPointer = path.join(root, 'outputs/latest-build-node.json'), credentialsFile, stopAfterApplied } = {}) {
  dataRoot = path.resolve(dataRoot); directory = path.resolve(directory ?? path.join(root, 'outputs', 'r1-private-patch-' + randomUUID()));
  assert.ok(dataRoot === path.resolve(root, '.selfhost-test-v028-caspian') || within(path.join(root, 'outputs'), dataRoot), 'Correction accepts only retained Caspian or isolated district output profiles');
  assert.ok(within(path.join(root, 'outputs'), directory) && directory !== dataRoot && !within(dataRoot, directory) && !within(directory, dataRoot), 'Private patch outputs must be new and disjoint');
  assertSafeDirectory(dataRoot); assertSafeDirectory(path.dirname(directory), { create: true });
  await fs.mkdir(directory); assertSafeDirectory(directory);
  const operation = createLocalOperationLock({ root, command: CASPIAN_R1_CORRECTION, lockDirectory: path.join(root, 'outputs'), lockName: 'caspian-r1-correction.lock' });
  operation.acquire();
  const receipt = { format: 'qala-caspian-r1-correction-v1', correctionVersion: CASPIAN_R1_CORRECTION, status: 'RUNNING', startedAt: new Date().toISOString(), dataRoot, steps: [], commands: [], invariants: null, secretsIncluded: false, ordinaryStartupPatched: false };
  let client, baseline, beforeState, marker, failure, stoppedEarly = false;
  const save = async () => {
    const temporary = path.join(directory, 'receipt-' + randomUUID() + '.tmp');
    await fs.writeFile(temporary, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, path.join(directory, 'receipt.json'));
  };
  try {
    const source = await inventory(path.resolve(root)), build = JSON.parse(await fs.readFile(buildPointer, 'utf8'));
    assert.equal(build.exitCode, 0); assert.equal(build.profile, 'node'); assert.equal(source.sourceTreeSha256, build.source.treeSha256, 'Freeze source and rebuild before correction');
    assert.ok(within(path.join(root, 'work'), build.stage), 'Correction requires a manifest-bound staged production build');
    receipt.source = { files: source.sourceFiles, treeSha256: source.sourceTreeSha256 }; receipt.artifact = build.artifact; receipt.buildPointer = path.resolve(buildPointer);
    marker = JSON.parse(await fs.readFile(path.join(dataRoot, 'CASPIAN_PROFILE.json'), 'utf8'));
    baseline = readCorrectionSnapshot(dataRoot); beforeState = assertProfile(marker, baseline);
    receipt.profile = { workspaceId: marker.workspaceId, createdAt: marker.createdAt, seedVersion: marker.seedVersion, schemaVersion: marker.schemaVersion };
    receipt.baseline = { revision: beforeState.revision, entities: beforeState.entities.length, accounts: baseline.auth_accounts.length, documents: beforeState.documents.length, domainSha256: domainFingerprint(baseline), fields: targets.map(id => planEntityCorrection(beforeState.entities.find(entity => entity.id === id))) };
    const backup = await backupNode({ source: dataRoot, output: path.join(directory, 'before-private.zip') });
    const verified = await validateNodeArchive(path.join(directory, 'before-private.zip'));
    assert.equal(verified.archiveSha256, backup.archiveSha256); assert.equal(verified.domain.objects.length, 47, 'Expected all 47 original objects'); receipt.backup = publicBackup(backup);
    privateSame(readCorrectionSnapshot(dataRoot), baseline, 'Profile changed during backup');
    const credentialPath = path.resolve(credentialsFile ?? path.join(dataRoot, 'LOCAL_TEST_CREDENTIALS.json'));
    assert.ok(credentialPath === path.resolve(root, '.selfhost-test-v028-caspian/LOCAL_TEST_CREDENTIALS.json') || within(path.join(root, 'outputs'), credentialPath), 'Credentials must come from a private local Caspian profile');
    assertSafeDirectory(path.dirname(credentialPath)); const credentialInfo = await fs.lstat(credentialPath); assert.ok(credentialInfo.isFile() && !credentialInfo.isSymbolicLink());
    const privateCredentials = JSON.parse(await fs.readFile(credentialPath, 'utf8'));
    const admin = privateCredentials.accounts.find(account => account.email === 'admin@synthetic.invalid'); assert.ok(admin, 'Private admin credentials required');
    client = await createCaspianClient({ dataRoot, outDir: build.artifact.root, output: path.join(directory, 'http'), workspaceId: marker.workspaceId, accounts: { admin } });
    await client.start(); await client.login('admin');
    assert.equal(domainFingerprint(readCorrectionSnapshot(dataRoot)), domainFingerprint(baseline), 'Profile changed between backup and owned runtime');
    const current = await client.get();
    for (const id of targets) privateSame(current.state.entities.find(entity => entity.id === id), beforeState.entities.find(entity => entity.id === id), 'API baseline differs from backup');
    await save();
    for (const id of targets) {
      const state = (await client.get()).state, entity = state.entities.find(item => item.id === id), plan = planEntityCorrection(entity);
      const step = { ...plan, status: plan.status, attemptedAt: new Date().toISOString() }; delete step.patch;
      receipt.steps.push(step); await save();
      if (plan.status === 'READY') {
        const response = await client.mutate({ action: 'entity.update', id, version: entity.version, patch: plan.patch });
        const updated = response.state.entities.find(item => item.id === id); assert.equal(updated.version, entity.version + 1); assert.equal(planEntityCorrection(updated).status, 'NO_OP');
        step.status = 'APPLIED'; step.afterVersion = updated.version; step.auditIds = response.state.audit.filter(row => !state.audit.some(old => old.id === row.id)).map(row => row.id); step.appliedAt = new Date().toISOString();
        receipt.commands.push({ action: 'entity.update', id, expectedVersion: entity.version, actualVersion: updated.version, revision: response.state.revision, auditIds: step.auditIds }); receipt.status = 'PARTIAL'; await save();
        if (stopAfterApplied && receipt.commands.length === stopAfterApplied) { stoppedEarly = true; break; }
      }
    }
    const afterState = (await client.get()).state;
    for (const document of afterState.documents) {
      const original = verified.domain.objects.find(object => object.key === document.fileKey); assert.ok(original, 'Original missing from backup');
      const download = (await client.call('/api/documents/' + encodeURIComponent(document.id), { binary: true })).payload;
      assert.equal(sha(download), original.sha256); assert.equal(download.length, original.bytes);
    }
    receipt.originals = { count: afterState.documents.length, backupObjects: verified.domain.objects.length, allDownloadedHashesExact: true };
    const reviews = stateOf(readCorrectionSnapshot(dataRoot), marker.workspaceId).dataReviews.filter(review => review.entityId === 'CS28-H4');
    receipt.h4Review = { ids: reviews.map(review => review.id), snapshotUnchanged: equal(reviews, beforeState.dataReviews.filter(review => review.entityId === 'CS28-H4')), freshness: dataReviewFreshness(afterState, 'CS28-H4', 'technical').status };
    assert.equal(receipt.h4Review.snapshotUnchanged, true); assert.equal(receipt.h4Review.freshness, 'changed');
    await client.call('/api/auth/logout', { body: {}, selector: false });
    await client.stop(); await client.flush();
    const after = readCorrectionSnapshot(dataRoot); receipt.invariants = assertPreserved(baseline, after, receipt.commands.map(command => command.id), marker.workspaceId);
    const postBackup = await backupNode({ source: dataRoot, output: path.join(directory, 'after-private.zip') });
    const postVerified = await validateNodeArchive(path.join(directory, 'after-private.zip'));
    privateSame(postVerified.domain.objects.map(({ key, sha256, bytes, metadata }) => ({ key, sha256, bytes, metadata })), verified.domain.objects.map(({ key, sha256, bytes, metadata }) => ({ key, sha256, bytes, metadata })), 'Originals or storage metadata changed');
    receipt.afterBackup = publicBackup(postBackup);
    receipt.final = { revision: stateOf(after, marker.workspaceId).revision, domainSha256: domainFingerprint(after), fields: targets.map(id => planEntityCorrection(stateOf(after, marker.workspaceId).entities.find(entity => entity.id === id))) };
    receipt.status = stoppedEarly ? 'PARTIAL' : receipt.steps.some(step => step.status === 'CONFLICT') ? 'CONFLICT' : receipt.commands.length ? 'PASS' : 'NO_OP';
  } catch (error) { failure = error; receipt.status = receipt.commands.length ? 'PARTIAL' : 'FAIL'; receipt.error = error.message; }
  finally {
    if (client) { try { await client.stop(); } catch (error) { receipt.cleanupError = error.message; failure ??= error; } await client.flush(); receipt.processes = client.processes; receipt.applicationHttp = client.requests.length; receipt.ownedProcessesStopped = client.processes.every(process => process.stoppedAt); }
    receipt.finishedAt = new Date().toISOString(); try { await save(); } finally { operation.release(); }
  }
  if (failure) throw Object.assign(Error('R1 correction ' + receipt.status + ': ' + failure.message), { receiptPath: path.join(directory, 'receipt.json') });
  return { ...receipt, receiptPath: path.join(directory, 'receipt.json'), privateDirectory: directory };
}

async function main() {
  const args = process.argv.slice(2), options = {};
  const allowed = { '--data': 'dataRoot', '--directory': 'directory', '--build-pointer': 'buildPointer', '--credentials': 'credentialsFile' };
  for (let index = 0; index < args.length; index += 2) { assert.ok(allowed[args[index]] && args[index + 1] && !options[allowed[args[index]]], 'Use --data ABS_PROFILE --directory ABS_NEW_PRIVATE_OUTPUT --build-pointer ABS_BUILD [--credentials ABS_PRIVATE_FILE]'); options[allowed[args[index]]] = args[index + 1]; }
  const receipt = await applyCaspianR1Correction(options);
  console.log(JSON.stringify({ status: receipt.status, correctionVersion: receipt.correctionVersion, receipt: receipt.receiptPath, applied: receipt.commands.length, http: receipt.applicationHttp, ownedProcessesStopped: receipt.ownedProcessesStopped, secretsIncluded: false }));
  if (!['PASS', 'NO_OP'].includes(receipt.status)) process.exitCode = 1;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => { console.error(error.message); process.exitCode = 1; });
