import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {openNodeStorage} from '../scripts/standalone-storage.mjs';
import {standaloneWorkspaceChoices,standaloneDefaultWorkspace,existingStandaloneOwnerWorkspace} from '../lib/standalone-workspaces.ts';
import {workspaceIdForPrincipal} from '../lib/workspace-identity.ts';
import type {SqlDatabase} from '../lib/membership-store.ts';

const root=path.resolve(fileURLToPath(new URL('../',import.meta.url)));fs.mkdirSync(path.join(root,'outputs'),{recursive:true});
const now='2026-12-08T08:00:00.000Z';
async function fixture() {
 const directory=fs.mkdtempSync(path.join(root,'outputs/v027-workspaces-')),store=openNodeStorage(directory),db=store.db as unknown as SqlDatabase;
 const owners=['historical-owner-a','historical-owner-b','historical-owner-uninitialized'];
 const ids=await Promise.all(owners.map(workspaceIdForPrincipal));
 for(const [index,id]of ids.entries())store.db.raw.prepare('INSERT INTO workspaces(id,owner_id,name,mode,schema_version,revision,initialized,created_at) VALUES (?,?,?,\'operational\',1,1,?,?)').run(id,owners[index],'Historical '+index,index===2?0:1,now);
 function member({id,workspace=ids[0],principal='person',organization=null,validFrom='2020-01-01T00:00:00.000Z',validTo=null,revokedAt=null}:{id:string;workspace?:string;principal?:string;organization?:string|null;validFrom?:string;validTo?:string|null;revokedAt?:string|null}) {
  store.db.raw.prepare('INSERT INTO workspace_members VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,workspace,principal,'same-email@synthetic.invalid',organization,'manager','["own-root"]','["overview"]',validFrom,validTo,revokedAt,3,'historical-grant-author');
 }
 return {store,db,ids,owners,member};
}

test('standalone admin enumerates every preserved initialized workspace regardless of historical owner',async()=>{
 const h=await fixture();try{const choices=await standaloneWorkspaceChoices(h.db,{principalId:'new-admin',admin:true},now);assert.deepEqual(choices.map(c=>c.id),h.ids.slice(0,2).sort());assert.ok(choices.every(c=>c.role==='owner'&&c.contexts?.length===1&&c.contexts[0].membershipId===null));assert.equal(standaloneDefaultWorkspace(choices),null);}finally{h.store.close();}
});

test('ordinary imported owner gets no owner access or email-derived membership without an explicit grant',async()=>{
 const h=await fixture();try{
  h.member({id:'unrelated-same-email',principal:'different-person'});
  assert.deepEqual(await standaloneWorkspaceChoices(h.db,{principalId:h.owners[0],admin:false},now),[]);
  h.member({id:'explicit-old-owner',principal:h.owners[0],workspace:h.ids[0]});
  const choices=await standaloneWorkspaceChoices(h.db,{principalId:h.owners[0],admin:false},now);assert.equal(choices.length,1);assert.equal(choices[0].role,'member');assert.equal(choices[0].contexts?.[0].membershipId,'explicit-old-owner');assert.equal(standaloneDefaultWorkspace(choices),h.ids[0]);
 }finally{h.store.close();}
});

test('standalone ordinary choices exclude revoked, expired, future, foreign and uninitialized contexts',async()=>{
 const h=await fixture();try{
  h.member({id:'allowed',workspace:h.ids[1]});h.member({id:'revoked',organization:'revoked-org',revokedAt:now});h.member({id:'expired',organization:'expired-org',validTo:now});h.member({id:'future',organization:'future-org',validFrom:'2027-01-01T00:00:00.000Z'});h.member({id:'foreign',principal:'another-person',organization:'foreign-org'});h.member({id:'uninitialized',workspace:h.ids[2]});
  const choices=await standaloneWorkspaceChoices(h.db,{principalId:'person',admin:false},now);assert.deepEqual(choices.map(c=>c.id),[h.ids[1]]);assert.deepEqual(choices.flatMap(c=>c.contexts?.map(x=>x.membershipId)??[]),['allowed']);
 }finally{h.store.close();}
});

test('standalone choices group workspaces while retaining distinct membership selectors and exact organization joins',async()=>{
 const h=await fixture();try{
  for(const [index,workspace]of h.ids.slice(0,2).entries())h.store.db.raw.prepare('INSERT INTO entities VALUES (?,?,?,?,?,?,?,?,?)').run(workspace,'same-org','organization',null,'Organization '+index,'active','staff',1,'{}');
  h.member({id:'context-a',workspace:h.ids[0],organization:'same-org'});h.member({id:'context-a-other',workspace:h.ids[0],organization:'second-org'});h.member({id:'context-b',workspace:h.ids[1],organization:'same-org'});
  const choices=await standaloneWorkspaceChoices(h.db,{principalId:'person',admin:false},now);assert.equal(choices.length,2);assert.equal(standaloneDefaultWorkspace(choices),null);const a=choices.find(c=>c.id===h.ids[0]);assert.equal(a?.contexts?.length,2);assert.equal(a?.contexts?.find(c=>c.membershipId==='context-a')?.organizationName,'Organization 0');assert.equal(choices.find(c=>c.id===h.ids[1])?.contexts?.[0].organizationName,'Organization 1');assert.ok(choices.every(c=>c.role==='member'));
 }finally{h.store.close();}
});

test('Node existing-owner lookup preserves deterministic historical mappings and never creates or initializes workspaces',async()=>{
 const h=await fixture();try{
  const before=h.store.db.raw.prepare('SELECT * FROM workspaces ORDER BY id').all();assert.equal(await existingStandaloneOwnerWorkspace(h.db,h.owners[1]),h.ids[1]);
  await assert.rejects(existingStandaloneOwnerWorkspace(h.db,'newly-linked-person'),/нет подготовленного/);await assert.rejects(existingStandaloneOwnerWorkspace(h.db,h.owners[2]),/нет подготовленного/);assert.deepEqual(h.store.db.raw.prepare('SELECT * FROM workspaces ORDER BY id').all(),before);assert.equal(standaloneDefaultWorkspace([]),null);
 }finally{h.store.close();}
});
