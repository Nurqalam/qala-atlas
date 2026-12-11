import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import { applyMutation } from '../lib/domain.ts';
import { projectCityRelation, relationPeriodsOverlap } from '../lib/city-relations.ts';
import { getHouseNetworkValidity } from '../lib/house-network.ts';
const now='2026-12-03T10:00:00Z';
const input={fromId:'equipment-pump-18',toId:'building-18',type:'located' as const,label:'Размещение',source:'Учебный акт',validFrom:'2026-01-01',validTo:'2026-12-31'};
function fixture(){const s=createSeedState();input.fromId=s.entities.find(e=>e.typeId==='equipment')!.id;return s;}
test('versioned relation edit preserves old source/period and stale editor cannot overwrite it',()=>{
  const s=fixture(),created=applyMutation(s,{action:'relation.create',relation:input},'Owner',now),r=created.relations.at(-1)!;
  const changed=applyMutation(created,{action:'relation.update',id:r.id,version:1,relation:{...input,validTo:'2026-12-03'},reason:'Завершение обслуживания'},'Owner',now),current=changed.relations.at(-1)!;
  assert.equal(current.version,2);assert.equal(current.history![0].validTo,'2026-12-31');assert.equal(current.history![0].source,input.source);assert.equal(current.validTo,'2026-12-03');assert.equal(created.relations.at(-1)!.history,undefined);
  assert.throws(()=>applyMutation(changed,{action:'relation.update',id:r.id,version:1,relation:input,reason:'Old'},'Owner',now),{code:'CONFLICT'});
});
test('duplicate periods are rejected, non-overlapping historic replacements allowed and inclusive endpoints overlap',()=>{
  const s=fixture(),created=applyMutation(s,{action:'relation.create',relation:input},'Owner',now);
  assert.throws(()=>applyMutation(created,{action:'relation.create',relation:input},'Owner',now));
  assert.equal(relationPeriodsOverlap(input,{validFrom:'2026-12-31'}),true);
  const historical=applyMutation(created,{action:'relation.create',relation:{...input,validFrom:'2027-01-01',validTo:'2027-12-31'}},'Owner',now);assert.equal(historical.relations.length,created.relations.length+1);
});
test('location edges cannot create hierarchical cycles including entity containment; ordinary network cycles remain finite',()=>{
  const s=fixture();assert.throws(()=>applyMutation(s,{action:'relation.create',relation:{...input,fromId:'building-18',toId:input.fromId}},'Owner',now),{code:'RELATION_CYCLE'});
  const first=applyMutation(s,{action:'relation.create',relation:{...input,type:'supplies',fromId:'building-18',toId:'building-20'}},'Owner',now);
  const second=applyMutation(first,{action:'relation.create',relation:{...input,type:'supplies',fromId:'building-20',toId:'building-18'}},'Owner',now);assert.equal(second.relations.length,s.relations.length+2);
});
test('relations with archived endpoints or unbounded history are rejected before write',()=>{
  const s=fixture();s.entities.find(e=>e.id===input.fromId)!.status='archived';assert.throws(()=>applyMutation(s,{action:'relation.create',relation:input},'Owner',now),{code:'RELATION_OBJECT'});
  s.entities.find(e=>e.id===input.fromId)!.status='active';const created=applyMutation(s,{action:'relation.create',relation:input},'Owner',now),r=created.relations.at(-1)!;r.history=Array.from({length:100},()=>({version:1,at:now,actor:'Owner',...input,reason:'Old'}));assert.throws(()=>applyMutation(created,{action:'relation.update',id:r.id,version:1,relation:input,reason:'Overflow'},'Owner',now));
});
test('hidden former endpoint suppresses whole embedded history, hidden current endpoint suppresses edge',()=>{
  const r={id:'r',...input,history:[{version:1,at:now,actor:'private name',...input,toId:'hidden',reason:'private'}]};
  const visible=projectCityRelation(r,(id)=>id!=='hidden');assert.ok(visible);assert.equal(visible.history,undefined);
  assert.equal(projectCityRelation(r,(id)=>id!==r.fromId),null);
  assert.equal(projectCityRelation(r,()=>true)!.history![0].actor,'Участник рабочего пространства');
});
test('relationship validity is calendar date based and explicit current/future/history',()=>{
  assert.equal(getHouseNetworkValidity(input,'2026-12-03'),'current');assert.equal(getHouseNetworkValidity(input,'2027-01-01'),'ended');assert.equal(getHouseNetworkValidity(input,'2025-12-31'),'future');assert.equal(getHouseNetworkValidity({},'2026-12-03'),'undated');
});
test('a parent move cannot bypass an explicit placement cycle',()=>{
  const s=fixture(),a=s.entities.find(e=>e.typeId==='equipment')!,b=s.entities.find(e=>e.typeId==='network')!;a.parentId=null;b.parentId=null;
  const linked=applyMutation(s,{action:'relation.create',relation:{fromId:a.id,toId:b.id,type:'located',label:'Placement',source:'Synthetic'}},'Owner',now);
  assert.throws(()=>applyMutation(linked,{action:'entity.update',id:b.id,version:b.version,patch:{parentId:a.id}},'Owner',now),{code:'RELATION_CYCLE'});
});
test('deleting a versioned relation requires the reviewed version and preserves its history in audit',()=>{
  const s=fixture(),created=applyMutation(s,{action:'relation.create',relation:input},'Owner',now),r=created.relations.at(-1)!;
  for(const version of [undefined,0,2])assert.throws(()=>applyMutation(created,{action:'relation.delete',id:r.id,version},'Owner',now),{code:'CONFLICT'});
  const removed=applyMutation(created,{action:'relation.delete',id:r.id,version:1},'Owner',now);assert.equal(removed.relations.some(e=>e.id===r.id),false);assert.equal((removed.audit.at(-1)!.previous as {id:string}).id,r.id);
});
