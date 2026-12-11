import test from 'node:test';
import assert from 'node:assert/strict';
import { consistentIncidentRead,incidentReadStamp } from '../lib/city-read-snapshot.ts';
import { ApiError } from '../lib/api-error.ts';
import { SqliteD1 } from './sqlite-d1.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';

const ws='ws_'+'f'.repeat(32),now='2026-12-03T10:00:00Z';
const owner:WorkspaceSession={workspaceId:ws,ownerId:'synthetic-owner',principalId:'synthetic-owner',email:'owner@synthetic.invalid',actor:'Owner',isOwner:true,membership:null};
function setup(){
  const db=new SqliteD1();
  db.sqlite.prepare('INSERT INTO workspaces(id,owner_id,name,initialized,revision,created_at) VALUES(?,?,?,1,1,?)').run(ws,owner.ownerId,'Own synthetic workspace',now);
  db.sqlite.prepare('INSERT INTO module_records(workspace_id,collection,id,entity_id,payload) VALUES(?,?,?,?,?)').run(ws,'cityIncidents','own-case','own-object',JSON.stringify({version:1,history:[{version:1}],title:'first'}));
  const header=()=>db.prepare('SELECT revision FROM workspaces WHERE id=?').bind(ws).first<{revision:number}>();
  const selected=async()=>JSON.parse((await db.prepare("SELECT payload FROM module_records WHERE workspace_id=? AND collection='cityIncidents' AND id='own-case'").bind(ws).first<{payload:string}>())!.payload) as {version:number;history:Array<{version:number}>;title:string};
  const update=()=>{const current=JSON.parse(String(db.sqlite.prepare("SELECT payload FROM module_records WHERE workspace_id=? AND collection='cityIncidents' AND id='own-case'").get(ws)!.payload));current.version++;current.history.push({version:current.version});current.title='version-'+current.version;db.sqlite.exec('BEGIN IMMEDIATE');try{db.sqlite.prepare("UPDATE module_records SET payload=? WHERE workspace_id=? AND collection='cityIncidents' AND id='own-case'").run(JSON.stringify(current),ws);db.sqlite.prepare('UPDATE workspaces SET revision=revision+1 WHERE id=?').run(ws);db.sqlite.exec('COMMIT');}catch(e){db.sqlite.exec('ROLLBACK');throw e;}};
  return{db,header,selected,update};
}
test('C23-S1 an ordinary own-case write between graph and selected reads discards the whole attempt',async t=>{
  const f=setup();t.after(()=>f.db.close());let reads=0,responses=0;
  const result=await consistentIncidentRead({context:async()=>owner,stamp:context=>incidentReadStamp(f.db,context,now),read:async()=>{reads++;const graph=await f.header();if(reads===1)f.update();return{revision:graph!.revision,selected:await f.selected()};},response:async state=>{responses++;return state;}});
  assert.equal(reads,2);assert.equal(responses,2);assert.equal(result.revision,2);assert.equal(result.selected.version,2);assert.equal(result.selected.history.at(-1)!.version,2);
});
test('C23-S1 a dependency update during response construction is retried before serialized bytes are returned',async t=>{
  const f=setup();t.after(()=>f.db.close());let attempts=0;
  const body=await consistentIncidentRead({context:async()=>owner,stamp:context=>incidentReadStamp(f.db,context,now),read:async()=>({revision:(await f.header())!.revision,selected:await f.selected()}),response:async state=>{if(++attempts===1)f.update();return JSON.stringify({...state,dependencyVersion:(await f.selected()).version});}});
  const value=JSON.parse(body);assert.equal(attempts,2);assert.equal(value.revision,2);assert.equal(value.selected.version,value.dependencyVersion);
});
test('C23-S1 continuing ordinary writes return an explicit bounded conflict instead of a mixed projection',async t=>{
  const f=setup();t.after(()=>f.db.close());let attempts=0;
  await assert.rejects(consistentIncidentRead({context:async()=>owner,stamp:context=>incidentReadStamp(f.db,context,now),read:async()=>{attempts++;const revision=(await f.header())!.revision;f.update();return{revision};},response:async state=>JSON.stringify(state)}),{code:'INCIDENT_SNAPSHOT'});assert.equal(attempts,3);
});
test('C23-S1 a stable missing own record keeps the original failure with no artificial retry',async t=>{
  const f=setup();t.after(()=>f.db.close());let attempts=0;
  await assert.rejects(consistentIncidentRead({context:async()=>owner,stamp:context=>incidentReadStamp(f.db,context,now),read:async()=>{attempts++;throw new ApiError(404,'INCIDENT_ACCESS','Случай недоступен.');},response:async()=>''}),{code:'INCIDENT_ACCESS'});assert.equal(attempts,1);
});
test('C23-S1 selected-context version changes without a workspace revision require fresh context',async t=>{
  const f=setup();t.after(()=>f.db.close());
  f.db.sqlite.prepare('INSERT INTO workspace_members(id,workspace_id,principal_id,email,organization_id,role,entity_ids,modules,valid_from,valid_to,revoked_at,version,created_by) VALUES(?,?,?,?,?,?,?,?,?,NULL,NULL,1,?)').run('own-membership',ws,'synthetic-reader','reader@synthetic.invalid',null,'manager','["own-object"]','["overview","works"]','2020-01-01',owner.ownerId);
  const {membership}=await import('../lib/membership-store.ts');let attempts=0;
  const result=await consistentIncidentRead({context:async()=>({...owner,isOwner:false,principalId:'synthetic-reader',membership:membership((await f.db.prepare('SELECT * FROM workspace_members WHERE id=?').bind('own-membership').first())!)}),stamp:context=>incidentReadStamp(f.db,context,now),read:async context=>{if(++attempts===1)f.db.sqlite.prepare('UPDATE workspace_members SET version=version+1 WHERE id=?').run('own-membership');return{revision:(await f.header())!.revision,observedMembership:context.membership.version};},response:async state=>state});
  assert.equal(attempts,2);assert.equal(result.revision,1);assert.equal(result.observedMembership,2);
});
