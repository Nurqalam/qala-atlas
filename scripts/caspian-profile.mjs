// Explicit synthetic installer. Operational bootstrap remains empty and unchanged.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openNodeStorage, assertSafeDirectory } from './standalone-storage.mjs';
import { createStandaloneAuth } from '../lib/standalone-auth.mjs';
import { createLocalOperationLock } from './local-operation-lock.mjs';
import { workspaceIdForPrincipal } from '../lib/workspace-identity.ts';
import { WORKSPACE_COLLECTIONS, validateWorkspaceStorage } from '../lib/workspace-storage-validation.ts';
import { createCaspianState, accountDefinitions, CASPIAN_SEED_VERSION } from '../lib/caspian-seed.ts';
import { createCaspianClient, root, sha } from './caspian-http-client.mjs';
import { populateCaspianScenarios } from './caspian-scenarios.mjs';

/** Explicit fixture destinations never traverse source or shared dependencies. */
export function validateCaspianLocations({dataRoot,evidenceRoot,atlasStage=false}) {
  const workRoot=path.resolve(root),outputs=path.join(workRoot,'outputs');
  dataRoot=path.resolve(dataRoot);evidenceRoot=path.resolve(evidenceRoot);
  const retained=path.join(workRoot,'.selfhost-test-v028-caspian');
  assert.ok([false, true, 'r1'].includes(atlasStage), 'Unknown synthetic preparation mode');
  const freshAtlasResult=atlasStage==='r1'?'codex-result-r1':'codex-result';
  const freshAtlasRoot=path.resolve(workRoot,'../handoff-v029',freshAtlasResult,'private');
  if(atlasStage){
    assert.ok(dataRoot.startsWith(freshAtlasRoot+path.sep),'Fresh 0.29 base requires an isolated atlas profile target');
    assert.ok(evidenceRoot.startsWith(freshAtlasRoot+path.sep),'Fresh 0.29 base proof requires an isolated atlas output');
  }else{
    assert.ok(dataRoot===retained||dataRoot.startsWith(outputs+path.sep),'Synthetic profile requires the retained root or an isolated outputs target');
    assert.ok(evidenceRoot.startsWith(outputs+path.sep),'Synthetic evidence must stay under district outputs');
  }
  assert.ok(dataRoot!==evidenceRoot&&!dataRoot.startsWith(evidenceRoot+path.sep)&&!evidenceRoot.startsWith(dataRoot+path.sep),'Profile and evidence targets must be disjoint');
  assertSafeDirectory(path.dirname(dataRoot),{create:true});
  assertSafeDirectory(evidenceRoot,{create:true});
  return {dataRoot,evidenceRoot};
}

export async function installCaspian({ dataRoot = path.join(root, '.selfhost-test-v028-caspian'), outDir, evidenceRoot = path.join(root, 'outputs/caspian-install'), atlasStage=false } = {}) {
  ({dataRoot,evidenceRoot}=validateCaspianLocations({dataRoot,evidenceRoot,atlasStage}));
  const lock = createLocalOperationLock({ root, command: 'caspian-v028-install', lockDirectory: evidenceRoot, lockName: 'install.lock' }); lock.acquire();
  let client;
  try {
    try {
      const info = await fs.lstat(dataRoot); assert.ok(info.isDirectory() && !info.isSymbolicLink());
      assertSafeDirectory(dataRoot);
      const marker = JSON.parse(await fs.readFile(path.join(dataRoot, 'CASPIAN_PROFILE.json'), 'utf8'));
      assert.equal(marker.seedVersion, CASPIAN_SEED_VERSION); assert.equal(marker.ready, true);
      let credentialsAvailable=true;
      try {const credentials=await fs.lstat(path.join(dataRoot,'LOCAL_TEST_CREDENTIALS.json'));assert.ok(credentials.isFile()&&!credentials.isSymbolicLink(),'Credentials must be a regular private file');}
      catch(error){if(error.code!=='ENOENT')throw error;credentialsAvailable=false;}
      // Archives intentionally exclude plaintext local credentials. A restored
      // ready profile keeps its actual accounts/passwords and must never reseed.
      return { created: false, dataRoot, ...marker, credentialsAvailable };
    } catch (error) { if (error.code !== 'ENOENT') throw error; try { await fs.lstat(dataRoot); throw Error('Existing incomplete profile preserved; select a fresh separate test target'); } catch (inner) { if (inner.code !== 'ENOENT') throw inner; } }
    if (atlasStage) assert.ok(outDir, 'Fresh 0.29 base requires its own explicit production artifact');
    if (!outDir) outDir = JSON.parse(await fs.readFile(path.join(root, 'outputs/latest-build-node.json'), 'utf8')).artifact.root;
    const stagingParent = atlasStage ? path.dirname(dataRoot) : path.join(root,'outputs');
    const stage = path.join(stagingParent, 'caspian-install-' + randomUUID()), createdAt = new Date().toISOString();
    assertSafeDirectory(stage, { create: true });
    const dbLock = createLocalOperationLock({ root: stage, command: 'caspian-bootstrap', lockDirectory: stage, lockName: 'runtime.lock' }); dbLock.acquire();
    const accounts = {}, members = {}, principals = {};
    let workspaceId;
    const storage = openNodeStorage(stage);
    try {
      const { db } = storage, auth = createStandaloneAuth({ db, baseUrl: 'http://127.0.0.1:3028', transport: 'loopback' });
      const adminPassword = randomBytes(27).toString('base64url');
      const admin = await auth.bootstrapAdmin({ email: 'admin@synthetic.invalid', password: adminPassword, displayName: 'Учебный администратор района' });
      accounts.admin = { email: 'admin@synthetic.invalid', password: adminPassword };
      principals.admin = admin.account.principalId;
      workspaceId = await workspaceIdForPrincipal(admin.account.principalId);
      const state = createCaspianState({ createdAt, principalId: admin.account.principalId }); validateWorkspaceStorage(state);
      db.raw.exec('BEGIN IMMEDIATE');
      try {
        db.raw.prepare('INSERT INTO workspaces(id,owner_id,name,mode,schema_version,revision,initialized,created_at) VALUES (?,?,?,?,?,?,1,?)').run(workspaceId, admin.account.principalId, state.name, state.mode, 1, state.revision, createdAt);
        for (const item of state.types) db.raw.prepare('INSERT INTO object_types VALUES (?,?,?)').run(workspaceId, item.id, JSON.stringify(item));
        for (const item of state.entities) db.raw.prepare('INSERT INTO entities VALUES (?,?,?,?,?,?,?,?,?)').run(workspaceId, item.id, item.typeId, item.parentId, item.name, item.status, item.visibility, item.version, JSON.stringify(item));
        for (const item of state.relations) db.raw.prepare('INSERT INTO relations VALUES (?,?,?,?,?,?)').run(workspaceId, item.id, item.fromId, item.toId, item.type, JSON.stringify(item));
        for (const collection of WORKSPACE_COLLECTIONS) for (const item of state[collection] ?? []) db.raw.prepare('INSERT INTO module_records VALUES (?,?,?,?,?)').run(workspaceId, collection, item.id, item.organizationId ?? item.entityId ?? null, JSON.stringify(item));
        db.raw.prepare("INSERT INTO qala_installation VALUES (1,?,?,?,'standalone-node',1)").run(workspaceId, admin.account.principalId, 'test'); db.raw.exec('COMMIT');
      } catch (error) { db.raw.exec('ROLLBACK'); throw error; }
      const headers = { host: '127.0.0.1:3028', origin: 'http://127.0.0.1:3028', 'content-type': 'application/json' };
      const response = await auth.handle(new Request('http://127.0.0.1:3028/api/auth/admin-login', { method: 'POST', headers, body: JSON.stringify(accounts.admin) })); assert.equal(response.status, 200);
      const cookie = response.headers.get('set-cookie').split(';')[0], actor = auth.identity(new Headers({ cookie }));
      for (const definition of accountDefinitions) {
        if (definition.key === 'admin') continue;
        const email = definition.email, password = randomBytes(27).toString('base64url');
        const created = auth.createAccount(actor, { email, displayName: definition.label, admin: false });
        const activated = await auth.handle(new Request('http://127.0.0.1:3028/api/auth/activate', { method: 'POST', headers, body: JSON.stringify({ token: created.activation.token, password }) })); assert.equal(activated.status, 200);
        accounts[definition.key] = { email, password }; principals[definition.key] = created.account.principalId;
        if (definition.roots.length) {
          const id = 'member-' + randomUUID(); members[definition.key] = id;
          db.raw.prepare('INSERT INTO workspace_members VALUES (?,?,?,?,?,?,?,?,?,?,NULL,1,?)').run(id, workspaceId, created.account.principalId, email, definition.organizationId ?? null, definition.role, JSON.stringify(definition.roots), JSON.stringify(definition.modules), createdAt, null, actor.principalId);
        }
        if (definition.key === 'disabled') {
          const account = auth.account(created.account.principalId);
          const disabled = await auth.handle(new Request('http://127.0.0.1:3028/api/admin/accounts/' + account.principalId, { method: 'POST', headers: { ...headers, cookie }, body: JSON.stringify({ action: 'disable', expectedVersion: account.version }) })); assert.equal(disabled.status, 200);
        }
      }
      // Secret values are persisted once, privately, and never included in receipts.
      await fs.writeFile(path.join(stage, 'LOCAL_TEST_CREDENTIALS.json'), JSON.stringify({ note: 'Приватные синтетические аккаунты 0.28. Не публиковать.', accounts: Object.values(accounts) }, null, 2), { flag: 'wx', mode: 0o600 });
      auth.revokeAllSessions();
    } finally { storage.close(); dbLock.release(); }
    const runRoot = path.join(evidenceRoot, Date.now().toString(36));
    client = await createCaspianClient({ dataRoot: stage, outDir, output: runRoot, workspaceId, accounts, trackProcessIdentity:atlasStage });
    await client.start();
    const coverage = await populateCaspianScenarios({ client, members, principals, createdAt });
    await client.stop(); await client.flush();
    const verifiedStorage=openNodeStorage(stage);
    try {const stored=verifiedStorage.db.raw.prepare("SELECT payload FROM module_records WHERE workspace_id=? AND collection='documents'").all(workspaceId).map(row=>JSON.parse(row.payload));for(const original of coverage.originals){const document=stored.find(item=>item.id===original.id);assert.ok(document?.fileKey);assert.ok(document.size>0);original.fileKey=document.fileKey;}}
    finally{verifiedStorage.close();}
    const marker = { ready: true, seedVersion: CASPIAN_SEED_VERSION, schemaVersion: 1, productVersion: '0.28.0', createdAt, workspaceId, accounts: Object.keys(accounts), coverageFile: 'CASPIAN_COVERAGE.json' };
    await fs.writeFile(path.join(stage, 'CASPIAN_COVERAGE.json'), JSON.stringify(coverage, null, 2));
    await fs.writeFile(path.join(stage, 'CASPIAN_PROFILE.json'), JSON.stringify(marker, null, 2));
    assertSafeDirectory(path.dirname(dataRoot)); await fs.rename(stage, dataRoot);
    return { created: true, dataRoot, ...marker, credentialsAvailable:true, evidence: runRoot, coverageSha256: sha(Buffer.from(JSON.stringify(coverage))), ...(atlasStage?{processes:client.processes}: {}) };
  } finally { if (client) { await client.stop(); await client.flush(); } lock.release(); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2); assert.ok(args.length === 0 || args.length === 2 && args[0] === '--data');
  console.log(JSON.stringify(await installCaspian({ ...(args.length ? { dataRoot: path.resolve(args[1]) } : {}) })));
}
