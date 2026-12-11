#!/usr/bin/env node
// Standard Wrangler migration runner; all state is newly created under this checkout's outputs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const outputs=path.join(root,'outputs');
mkdirSync(outputs,{recursive:true});
assert.equal(realpathSync(outputs),path.join(realpathSync(root),'outputs'),'outputs must stay in this checkout');
const requested=process.argv[2];
if(requested&&(!path.isAbsolute(requested)||process.argv.length!==3)) throw new Error('Usage: node tests/multi-organization-migration-smoke.mjs [ABSOLUTE_NEW_DIRECTORY_IN_OUTPUTS]');
const directory=requested??path.join(outputs,'v021-migration-'+new Date().toISOString().replace(/[^0-9T]/g,'')+'-'+randomUUID().slice(0,8));
const relative=path.relative(outputs,path.resolve(directory));
assert.ok(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative),'isolated directory must be strictly under outputs');
assert.equal(existsSync(directory),false,'refusing to reuse migration evidence/state');
mkdirSync(directory,{recursive:true});
assert.ok(realpathSync(directory).startsWith(realpathSync(outputs)+path.sep),'no redirected output directory');
const migrations=path.join(directory,'migrations'),state=path.join(directory,'state'),config=path.join(directory,'wrangler.json');
mkdirSync(migrations);mkdirSync(path.join(directory,'tool-logs'));
const names=['0000_absurd_ted_forrester.sql','0001_oval_warhawk.sql','0002_multi_organization_memberships.sql'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const migrationHashes=Object.fromEntries(names.map(name=>[name,hash(readFileSync(path.join(root,'drizzle',name)))]));
writeFileSync(config,JSON.stringify({name:'qala-v021-isolated-migration-check',compatibility_date:'2026-05-15',d1_databases:[{binding:'DB',database_name:'qala-v021-synthetic-migration',database_id:randomUUID(),migrations_dir:'./migrations'}]},null,2)+'\n');
const calls=[];
function apply(label) {
  const args=[path.join(root,'node_modules/wrangler/bin/wrangler.js'),'d1','migrations','apply','DB','--local','--config',config,'--persist-to',state];
  const result=spawnSync(process.execPath,args,{cwd:root,encoding:'utf8',input:'',timeout:120000,maxBuffer:8*1024*1024,env:{...process.env,CI:'true',CLOUDFLARE_CF_FETCH_ENABLED:'false',WRANGLER_SEND_METRICS:'false',WRANGLER_WRITE_LOGS:'false',WRANGLER_LOG_PATH:path.join(directory,'tool-logs'),WRANGLER_REGISTRY_PATH:path.join(directory,'registry'),MINIFLARE_REGISTRY_PATH:path.join(directory,'registry')}});
  const log=String(result.stdout??'')+String(result.stderr??'');
  writeFileSync(path.join(directory,label+'.log'),log);
  calls.push({label,command:[process.execPath,...args],exitCode:result.status,log:label+'.log'});
  if(result.error) throw result.error;
  assert.equal(result.status,0,label+' must succeed; see '+path.join(directory,label+'.log'));
  return log;
}
function allFiles(folder) {
  return readdirSync(folder,{withFileTypes:true}).flatMap(entry=>entry.isDirectory()?allFiles(path.join(folder,entry.name)):[path.join(folder,entry.name)]);
}
const tables=['workspaces','object_types','entities','relations','module_records','access_grants','workspace_members','workspace_invitations'];
function snapshot(filename) {
  const db=new DatabaseSync(filename,{readOnly:true});
  try {return Object.fromEntries(tables.map(table=>[table,db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all()]));} finally {db.close();}
}
const checks=[];
let failure;
try {
  for(const name of names.slice(0,2)) copyFileSync(path.join(root,'drizzle',name),path.join(migrations,name));
  apply('01-v020-standard-apply');
  const databases=allFiles(state).filter(name=>name.endsWith('.sqlite')).filter(filename=>{
    const candidate=new DatabaseSync(filename,{readOnly:true});
    try{return !!candidate.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='workspaces'").get();} finally {candidate.close();}
  });
  assert.equal(databases.length,1,'unique newly created synthetic D1 database');
  const filename=databases[0],db=new DatabaseSync(filename);
  try {
    const workspace='ws_'+'a'.repeat(32),now='2026-12-02T08:00:00.000Z';
    db.prepare('INSERT INTO workspaces VALUES (?,?,?,?,?,?,?,?,?)').run(workspace,'synthetic-original-owner','Synthetic legacy workspace','demo',1,71,1,'legacy-write-token',now);
    db.prepare('INSERT INTO object_types VALUES (?,?,?)').run(workspace,'legacy-type','{ "id": "legacy-type", "fields": [] }');
    db.prepare('INSERT INTO entities VALUES (?,?,?,?,?,?,?,?,?)').run(workspace,'house','legacy-type',null,'Синтетический дом','active','staff',7,'{ "id":"house", "version":7 }');
    db.prepare('INSERT INTO relations VALUES (?,?,?,?,?,?)').run(workspace,'legacy-link','house','house','synthetic','{ "id":"legacy-link" }');
    db.prepare('INSERT INTO access_grants VALUES (?,?,?,?,?,?,?,?)').run(workspace,'legacy-grant','synthetic-principal','manager','house','[ "overview", "documents" ]',now,null);
    const member=db.prepare('INSERT INTO workspace_members VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
    member.run('legacy-representation-id',workspace,'synthetic-principal','LegacyEmail@example.test','legacy-organization','manager','[ "house" ]','[ "overview", "documents" ]','2021-02-03T04:05:06.789Z','2027-02-03T04:05:06.789Z',null,23,'synthetic-original-author');
    member.run('legacy-revoked-personal',workspace,'synthetic-resident','ResidentEmail@example.test',null,'resident','["house"]','["overview"]','2022-03-04T05:06:07.891Z',null,'2026-11-01T00:00:00.000Z',12,'synthetic-original-author');
    const invitation=db.prepare('INSERT INTO workspace_invitations VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    invitation.run('legacy-accepted-invitation',workspace,'LegacyEmail@example.test','legacy-organization','manager','[ "house" ]','[ "overview", "documents" ]',null,'synthetic-hash-only','2026-11-01T00:00:00.000Z','2026-10-01T00:00:00.000Z','synthetic-original-author','2026-10-02T00:00:00.000Z','synthetic-principal','synthetic-original-claim',null);
    invitation.run('legacy-pending-invitation',workspace,'PendingEmail@example.test',null,'resident','["house"]','["overview"]',null,'synthetic-other-hash-only','2027-01-01T00:00:00.000Z',now,'synthetic-original-author',null,null,null,null);
    const record=db.prepare('INSERT INTO module_records VALUES (?,?,?,?,?)');
    for(const collection of ['works','workReports','workEvents','requests','requestEvents','requestReceipts','mandates','mandateEvents','mandateReceipts','documents','inboxReceipts','organizationAssignments']) {
      record.run(workspace,collection,'legacy-'+collection,'house',JSON.stringify({id:'legacy-'+collection,participantId:'legacy-representation-id',principalId:'synthetic-principal',version:9,fileKey:'synthetic-original-r2-key',history:[{author:'legacy-representation-id',at:'2024-05-06T07:08:09.123Z'}],receipt:{participantId:'legacy-representation-id',readAt:now}}));
    }
  } finally {db.close();}
  const before=snapshot(filename),beforeHash=hash(JSON.stringify(before));
  writeFileSync(path.join(directory,'synthetic-v020-values.json'),JSON.stringify(before,null,2)+'\n');
  copyFileSync(path.join(root,'drizzle',names[2]),path.join(migrations,names[2]));
  apply('02-v021-standard-upgrade');
  assert.deepEqual(snapshot(filename),before,'every source value survives the real migration runner');
  checks.push('v0.20 synthetic database values preserved across standard Wrangler v0.21 upgrade');
  const upgraded=new DatabaseSync(filename);
  let ledger;
  try {
    ledger=upgraded.prepare('SELECT name FROM d1_migrations ORDER BY id').all().map(row=>row.name);
    assert.deepEqual(ledger,names);
    const indexes=upgraded.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='workspace_members'").all().map(row=>row.name);
    assert.equal(indexes.includes('member_workspace_principal_unique'),false);
    assert.equal(indexes.includes('member_workspace_principal_organization_unique'),true);
    assert.equal(indexes.includes('member_workspace_principal_individual_unique'),true);
  } finally {upgraded.close();}
  checks.push('standard d1_migrations ledger records three migrations and exact new unique indexes');
  const repeat=apply('03-v021-standard-repeat');
  assert.match(repeat,/No migrations to apply/i);
  assert.deepEqual(snapshot(filename),before,'normal repeat changes no source rows');
  checks.push('repeated standard Wrangler migration run reports no pending migrations and preserves all rows');
  const final=new DatabaseSync(filename);
  try {
    assert.deepEqual(final.prepare('SELECT name FROM d1_migrations ORDER BY id').all().map(row=>row.name),ledger);
    const copy=final.prepare('INSERT INTO workspace_members SELECT ?,workspace_id,principal_id,email,?,role,entity_ids,modules,valid_from,valid_to,revoked_at,version,created_by FROM workspace_members WHERE id=?');
    copy.run('new-organization-representation','second-organization','legacy-representation-id');
    copy.run('new-personal-representation',null,'legacy-representation-id');
    assert.throws(()=>copy.run('duplicate-organization','second-organization','legacy-representation-id'),/UNIQUE constraint/);
    assert.throws(()=>copy.run('duplicate-personal',null,'legacy-representation-id'),/UNIQUE constraint/);
    assert.deepEqual(final.prepare('SELECT * FROM workspace_members WHERE id=?').get('legacy-representation-id'),before.workspace_members[0]);
  } finally {final.close();}
  checks.push('upgraded database accepts separate organization/personal IDs, rejects duplicate keys, preserves legacy ID');
  writeFileSync(path.join(directory,'summary.json'),JSON.stringify({status:'passed',node:process.version,checks:checks.length,totalChecks:4,details:checks,syntheticOnly:true,databaseState:state,beforeRowsSha256:beforeHash,afterUpgradeRowsSha256:beforeHash,migrationHashes,calls,limitations:'This standard-runner smoke verifies D1 only. R2 bytes and HTTP/runtime restart are verified by multi-organization-worker-smoke.mjs.'},null,2)+'\n');
} catch(error) {
  failure=error;
  writeFileSync(path.join(directory,'summary.json'),JSON.stringify({status:'failed',checks:checks.length,totalChecks:4,details:checks,error:error.message,migrationHashes,calls},null,2)+'\n');
}
console.log(JSON.stringify({status:failure?'failed':'passed',checks:checks.length,totalChecks:4,summary:path.join(directory,'summary.json')}));
if(failure) throw failure;
