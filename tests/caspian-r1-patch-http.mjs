// Actual authenticated production correction and restart/archive probes.
// All destructive/conflict probes use newly restored disposable profiles.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createCaspianClient, root, sha } from '../scripts/caspian-http-client.mjs';
import { applyCaspianR1Correction, readCorrectionSnapshot, planEntityCorrection } from '../scripts/caspian-r1-patch.mjs';
import { inventory } from '../scripts/operations-verify.mjs';

const args = process.argv.slice(2), option = name => { const index = args.indexOf(name); return index < 0 ? null : args[index + 1]; };
const directory = path.resolve(option('--directory') ?? path.join(root, 'outputs', 'r1-patch-http-' + Date.now().toString(36)));
assert.ok(directory.startsWith(path.resolve(root, 'outputs') + path.sep)); assert.ok(!directory.includes('.selfhost-test-'));
await fs.mkdir(directory);
const privateRoot = path.join(directory, 'private'), proof = path.join(directory, 'proof'); await fs.mkdir(privateRoot); await fs.mkdir(proof);
const buildPointer = path.resolve(option('--build-pointer') ?? path.join(root, 'outputs/latest-build-node.json'));
const build = JSON.parse(await fs.readFile(buildPointer, 'utf8')), source = await inventory(path.resolve(root));
assert.equal(build.exitCode, 0); assert.equal(build.profile, 'node'); assert.equal(build.source.treeSha256, source.sourceTreeSha256);
assert.ok(path.resolve(build.stage).startsWith(path.resolve(root, 'work') + path.sep));
const { backupNode, restoreNode, validateNodeArchive } = await import(pathToFileURL(path.join(build.stage, 'scripts/standalone-archive.mjs')).href);
const retained = path.join(root, '.selfhost-test-v028-caspian'), credentialsFile = path.join(retained, 'LOCAL_TEST_CREDENTIALS.json');
const secret = JSON.parse(await fs.readFile(credentialsFile, 'utf8'));
const accounts = Object.fromEntries(secret.accounts.map(account => [account.email.split('@')[0], account]));
const marker = JSON.parse(await fs.readFile(path.join(retained, 'CASPIAN_PROFILE.json'), 'utf8'));
const checks = [], clients = [], patches = [], startedAt = new Date().toISOString();
let failure, baseArchive, full, partial, conflict, restored;
const privateEqual = (left, right, message) => assert.equal(sha(JSON.stringify(left)), sha(JSON.stringify(right)), message + '; private values withheld');
const entity = (state, id) => { const row = state.entities.find(item => item.id === id); assert.ok(row); return row; };
async function check(name, action) { const start = new Date().toISOString(); try { await action(); checks.push({ name, status: 'PASS', startedAt: start, finishedAt: new Date().toISOString() }); console.log('PASS ' + name); } catch (error) { checks.push({ name, status: 'FAIL', startedAt: start, finishedAt: new Date().toISOString(), error: error.message }); throw error; } }
async function cloneTarget(name) { const target = path.join(privateRoot, name); await restoreNode({ archive: baseArchive, target }); return target; }
async function clientAt(dataRoot, name) { const client = await createCaspianClient({ dataRoot, outDir: build.artifact.root, output: path.join(proof, name), workspaceId: marker.workspaceId, accounts }); clients.push(client); await client.start(); return client; }
async function patch(dataRoot, name, extra = {}) {
  const receipt = await applyCaspianR1Correction({ dataRoot, directory: path.join(privateRoot, name), buildPointer, credentialsFile, ...extra });
  patches.push(receipt);
  await fs.writeFile(path.join(proof, name + '.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
  return receipt;
}
const preservedRetained = readCorrectionSnapshot(retained);
try {
  await check('Read-only retained native backup restores an exact old-values clone with all47 originals', async () => {
    baseArchive = path.join(privateRoot, 'old-private.zip'); await backupNode({ source: retained, output: baseArchive });
    const archive = await validateNodeArchive(baseArchive); assert.equal(archive.domain.objects.length, 47);
    full = await cloneTarget('full');
    const client = await clientAt(full, 'before'); await client.login('admin'); const state = (await client.get()).state;
    assert.equal(entity(state, 'CS28-SHOP').data.area, 660); assert.equal(entity(state, 'FACILITY-SHOP').data.area, 660); assert.equal(entity(state, 'CS28-H4').data.roof, 'Плоская мембранная');
    for (const id of ['CS28-SHOP', 'FACILITY-SHOP', 'CS28-H4', 'ROOF-H4-01']) assert.equal(planEntityCorrection(entity(state, id)).status, 'READY');
    await client.login('office'); await client.stop();
  });
  await check('Old values become four versioned authenticated commands with history and byte preservation', async () => {
    const result = await patch(full, 'apply'); assert.equal(result.status, 'PASS'); assert.equal(result.commands.length, 4);
    assert.deepEqual(result.commands.map(command => command.id), ['CS28-SHOP', 'FACILITY-SHOP', 'CS28-H4', 'ROOF-H4-01']);
    assert.ok(result.commands.every(command => command.actualVersion === command.expectedVersion + 1 && command.auditIds.length === 1));
    assert.equal(result.invariants.newDomainAuditRows, 4); assert.equal(result.originals.count, 47); assert.equal(result.h4Review.snapshotUnchanged, true); assert.equal(result.h4Review.freshness, 'changed');
  });
  await check('Repeat explicit correction is NO_OP with no duplicate domain history or data loss', async () => {
    const first = readCorrectionSnapshot(full), result = await patch(full, 'repeat'), after = readCorrectionSnapshot(full);
    assert.equal(result.status, 'NO_OP'); assert.equal(result.commands.length, 0);
    for (const table of ['entities', 'relations', 'module_records', 'workspaces', 'auth_accounts', 'workspace_members']) privateEqual(after[table], first[table], 'NO_OP changed ' + table);
  });
  await check('Production restart keeps the correction, passwords and shop/representative scopes', async () => {
    const client = await clientAt(full, 'restart'); await client.login('shop'); await client.login('representative'); await client.login('office');
    const shop = (await client.get('shop')).state, home = (await client.get('representative')).state;
    assert.equal(entity(shop, 'CS28-SHOP').data.area, 1320); assert.equal(entity(shop, 'FACILITY-SHOP').data.area, 1320);
    assert.equal(entity(home, 'CS28-H4').data.roof, 'Двускатная, зелёное покрытие');
    const roof = entity(home, 'ROOF-H4-01'); assert.equal(roof.data.roofType, 'Двускатная'); assert.equal(roof.data.slope, 40); assert.equal(roof.data.measuredArea, 1040); assert.equal(roof.data.covering, 'Учебное зелёное металлическое покрытие'); assert.equal(roof.data.drainage, 'Наружные желоба и водосточные трубы');
    assert.equal(shop.entities.some(row => row.id === 'CS28-H4'), false); assert.equal(home.entities.some(row => row.id === 'CS28-SHOP'), false);
    const map = (await client.call('/api/city/synthetic', { person: 'shop' })).payload.features.find(row => row.entityId === 'CS28-SHOP');
    assert.equal(map.levels, 2); assert.equal(map.height, 7); assert.equal(map.area, 660); assert.equal(map.bounds[2] - map.bounds[0], 30); assert.equal(map.bounds[3] - map.bounds[1], 22);
    await client.call('/api/records/CS28-H4', { person: 'shop', status: 404 });
    await client.mutate({ action: 'entity.update', id: 'CS28-H4', version: entity(home, 'CS28-H4').version, patch: { data: { roof: 'Запрещённая правка' } } }, 'shop', 403);
    await client.stop();
  });
  await check('Interrupted correction records PARTIAL and resumes each remaining entity exactly once', async () => {
    partial = await cloneTarget('partial'); const old = readCorrectionSnapshot(partial);
    const first = await patch(partial, 'partial-first', { stopAfterApplied: 1 }); assert.equal(first.status, 'PARTIAL'); assert.equal(first.commands.length, 1);
    const resumed = await patch(partial, 'partial-resume'); assert.equal(resumed.status, 'PASS'); assert.deepEqual(resumed.commands.map(command => command.id), ['FACILITY-SHOP', 'CS28-H4', 'ROOF-H4-01']);
    assert.equal(resumed.steps[0].status, 'NO_OP');
    const repeated = await patch(partial, 'partial-repeat'); assert.equal(repeated.status, 'NO_OP'); assert.equal(repeated.commands.length, 0);
    const after = readCorrectionSnapshot(partial); assert.equal(after.module_records.length - old.module_records.length, 4);
  });
  await check('Unknown user target value is preserved as CONFLICT while unrelated safe entities correct', async () => {
    conflict = await cloneTarget('conflict'); const client = await clientAt(conflict, 'conflict-user'); await client.login('shop');
    const current = entity((await client.get('shop')).state, 'CS28-SHOP');
    await client.mutate({ action: 'entity.update', id: current.id, version: current.version, patch: { data: { area: 1400 }, description: 'Уточнённое пользователем описание магазина' } }, 'shop'); await client.stop();
    const result = await patch(conflict, 'conflict-patch'); assert.equal(result.status, 'CONFLICT'); assert.equal(result.commands.length, 3);
    assert.equal(result.steps.find(step => step.id === 'CS28-SHOP').status, 'CONFLICT');
    const verify = await clientAt(conflict, 'conflict-read'); await verify.login('shop'); const shop = entity((await verify.get('shop')).state, 'CS28-SHOP');
    assert.equal(shop.data.area, 1400); assert.equal(shop.description, 'Уточнённое пользователем описание магазина'); assert.equal(JSON.parse(shop.data.geo_synthetic_geometry).levels, 1); await verify.stop();
    const repeat = await patch(conflict, 'conflict-repeat'); assert.equal(repeat.status, 'CONFLICT'); assert.equal(repeat.commands.length, 0);
  });
  await check('Live runtime lock refuses the patch without stopping or changing the existing runtime', async () => {
    const target = await cloneTarget('locked'), client = await clientAt(target, 'locked'); await client.login('office');
    const before = readCorrectionSnapshot(target); let refused = false;
    try { await applyCaspianR1Correction({ dataRoot: target, directory: path.join(privateRoot, 'locked-patch'), buildPointer, credentialsFile }); } catch { refused = true; }
    assert.equal(refused, true); await client.get('office');
    const after = readCorrectionSnapshot(target); privateEqual(after.entities, before.entities, 'Locked patch changed entities'); privateEqual(after.module_records, before.module_records, 'Locked patch changed history'); await client.stop();
    const receipt = JSON.parse(await fs.readFile(path.join(privateRoot, 'locked-patch/receipt.json'), 'utf8')); assert.equal(receipt.status, 'FAIL'); assert.equal(receipt.commands.length, 0);
    await fs.writeFile(path.join(proof, 'locked-patch.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
  });
  await check('Corrected native archive restores metadata/passwords/originals and invalidates old sessions', async () => {
    const sourceClient = await clientAt(full, 'archive-source'); await sourceClient.login('office'); const oldCookie = sourceClient.cookies.office; await sourceClient.stop();
    const archive = path.join(privateRoot, 'corrected-private.zip'); await backupNode({ source: full, output: archive });
    const validated = await validateNodeArchive(archive); assert.equal(validated.syntheticProfileFiles.size, 2); assert.equal(validated.domain.objects.length, 47);
    restored = path.join(privateRoot, 'restored'); await restoreNode({ archive, target: restored });
    const before = readCorrectionSnapshot(full), after = readCorrectionSnapshot(restored);
    privateEqual(after.auth_accounts, before.auth_accounts, 'Restored passwords/accounts changed'); privateEqual(after.entities, before.entities, 'Restored entity/history changed'); assert.equal(after.auth_sessions.length, 0); assert.equal(after.auth_tokens.length, 0);
    await assert.rejects(fs.lstat(path.join(restored, 'LOCAL_TEST_CREDENTIALS.json')), { code: 'ENOENT' });
    const client = await clientAt(restored, 'restored'); client.cookies.office = oldCookie; await client.call('/api/workspace', { person: 'office', status: 401 });
    await client.login('admin'); const state = (await client.get()).state;
    for (const id of ['CS28-SHOP', 'FACILITY-SHOP', 'CS28-H4', 'ROOF-H4-01']) assert.equal(planEntityCorrection(entity(state, id)).status, 'NO_OP');
    for (const document of state.documents) { const original = validated.domain.objects.find(row => row.key === document.fileKey); assert.ok(original); const bytes = (await client.call('/api/documents/' + encodeURIComponent(document.id), { binary: true })).payload; assert.equal(bytes.length, original.bytes); assert.equal(sha(bytes), original.sha256); }
    await client.stop();
  });
  await check('Original retained remains read-only and every owned process is stopped', async () => {
    privateEqual(readCorrectionSnapshot(retained), preservedRetained, 'Original retained changed during clone tests'); assert.ok(clients.every(client => client.processes.every(process => process.stoppedAt)));
    assert.ok(patches.every(receipt => receipt.ownedProcessesStopped)); assert.equal((await inventory(path.resolve(root))).sourceTreeSha256, source.sourceTreeSha256);
  });
} catch (error) { failure = error; }
finally {
  for (const client of clients) { try { await client.stop(); } catch (error) { failure ??= error; } await client.flush(); }
  const requests = clients.reduce((sum, client) => sum + client.requests.length, 0) + patches.reduce((sum, receipt) => sum + receipt.applicationHttp, 0);
  const summary = { format: 'qala-caspian-r1-patch-http-v1', status: failure ? 'FAIL' : 'PASS', source: { files: source.sourceFiles, treeSha256: source.sourceTreeSha256 }, artifact: build.artifact, startedAt, finishedAt: new Date().toISOString(), checks, groups: { passed: checks.filter(check => check.status === 'PASS').length, failed: checks.filter(check => check.status === 'FAIL').length }, httpRequests: requests, initializerHttp: 0, patchRuns: patches.map(({ status, commands, applicationHttp, processes, correctionVersion, profile, originals, invariants }) => ({ status, commands, applicationHttp, processes, correctionVersion, profile, originals, invariants })), processes: clients.flatMap(client => client.processes), ownedProcessesStopped: clients.every(client => client.processes.every(process => process.stoppedAt)) && patches.every(receipt => receipt.ownedProcessesStopped), privateArchivesExcludedFromDelivery: true, secretsIncluded: false, ...(failure ? { error: failure.message } : {}) };
  await fs.writeFile(path.join(proof, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ status: summary.status, groups: summary.groups, httpRequests: requests, proof: path.join(proof, 'summary.json'), ownedProcessesStopped: summary.ownedProcessesStopped }));
}
if (failure) process.exitCode = 1;
