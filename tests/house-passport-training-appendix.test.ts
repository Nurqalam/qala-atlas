import assert from 'node:assert/strict';
import test from 'node:test';
import type { Entity, LedgerEntry, WorkspaceMeta, WorkspaceState } from '../lib/contracts.ts';
import { HOUSE_PASSPORT_TRAINING_CONTENT } from '../lib/house-passport-training-content.ts';
import { getHousePassportTrainingAppendix, isApprovedTrainingPassportRoot, renderHousePassportTrainingAppendixHtml } from '../lib/house-passport-training-appendix.ts';

const workspaceId = 'ws_acc53cd25d231c295cbdcd7cf4c6a940';
const owner: WorkspaceMeta = {workspaceId,isOwner:true,role:'owner',signedIn:true,canWrite:true,demonstration:true,storage:'standalone',userLabel:'Fixture'};

function entity(id: string, typeId: string, parentId: string | null, data: Entity['data'] = {}): Entity {
  return {id,typeId,parentId,name:id,status:'active',visibility:'members',version:1,verified:false,address:'',description:'',
    updatedAt:'2026-12-10T00:00:00Z',source:'Учебный набор QALA Atlas 0.28. Fixture',data:{geo_dataset_kind:'training',
      syntheticFixtureKey:id,syntheticCreatedAt:'2026-12-08',geo_source_id:'synthetic:caspian-v028:'+id,...data}};
}

function fixture() {
  const house = entity('CS28-H1','building','CS28-DISTRICT');
  const backup = HOUSE_PASSPORT_TRAINING_CONTENT.find(entry=>entry.rootId===house.id&&entry.nodeId==='networks.electric.backup')!;
  const shield = entity(backup.sourceIds![0], 'hop_network_asset',house.id,{resource:'Электроснабжение',assetKind:'Распределительный щит или шкаф'});
  const account = entity('TEST-H1-SAVINGS','hop_house_account',house.id,{fundKind:'Сберегательный'});
  const state: WorkspaceState = {schemaVersion:1,revision:2116,name:'Fixture',mode:'demo',types:[],
    entities:[entity('CS28-DISTRICT','district',null),house,shield,account],relations:[],works:[],documents:[],tariffs:[],ledger:[],readings:[],audit:[]};
  return {state,house,shield};
}

test('the appendix and facility passport use only the signed training workspace with its exact fixture markers',()=>{
  const {state,house}=fixture();
  assert.ok(isApprovedTrainingPassportRoot(house,state,owner));
  assert.ok(getHousePassportTrainingAppendix(house,state,owner));
  assert.equal(getHousePassportTrainingAppendix(house,state,{...owner,signedIn:false}),null);
  assert.equal(getHousePassportTrainingAppendix(house,state,{...owner,workspaceId:'ws_other'}),null);
  assert.equal(getHousePassportTrainingAppendix(house,{...state,mode:'operational'},owner),null);
  assert.equal(getHousePassportTrainingAppendix({...house,version:0},state,owner),null);
  const copied={...house,data:{...house.data,syntheticCreatedAt:'2026-12-09'}};
  assert.equal(getHousePassportTrainingAppendix(copied,{...state,entities:state.entities.map(row=>row.id===house.id?copied:row)},owner),null);
  for(const id of ['CS28-SHOP','CS28-OFFICE','CS28-UTILITY']) {
    const place=entity(id,'facility','CS28-DISTRICT');
    assert.ok(isApprovedTrainingPassportRoot(place,{...state,entities:[...state.entities,place]},owner));
    assert.equal(place.typeId,'facility');
  }
});

test('an authorized utility reader only exports eligible source scopes and cannot export financing or hidden equipment',()=>{
  const {state,house,shield}=fixture();
  const member:WorkspaceMeta={...owner,role:'member',isOwner:false,permissions:{
    [house.id]:{read:['overview','utilities'],edit:[],accept:false},
    [shield.id]:{read:['utilities'],edit:[],accept:false},
  }};
  const accepted=getHousePassportTrainingAppendix(house,state,member);
  assert.ok(accepted);
  assert.ok(accepted.entries.some(entry=>entry.nodeId==='networks.electric.backup'));
  assert.ok(accepted.entries.every(entry=>entry.section!=='finance'));
  assert.doesNotMatch(renderHousePassportTrainingAppendixHtml(accepted),/Обязательства · Накопительный фонд/u);
  const withoutEquipment=getHousePassportTrainingAppendix(house,state,{...member,permissions:{[house.id]:member.permissions![house.id]}});
  assert.ok(!withoutEquipment?.entries.some(entry=>entry.nodeId==='networks.electric.backup'));
});

test('registered assets and actual obligations take priority over exercise assumptions',()=>{
  const {state,house}=fixture();
  const before=getHousePassportTrainingAppendix(house,state,owner);
  assert.ok(before);
  assert.ok(before.entries.some(entry=>entry.nodeId==='networks.electric.backup'));
  assert.ok(before.entries.some(entry=>entry.nodeId==='savings-account.commitments'&&entry.liveNote?.includes('реестре')));
  const commitment:LedgerEntry={id:'fixture-commitment',entityId:house.id,kind:'commitment',fund:'savings',amount:800,
    date:'2026-12-10',title:'Подтверждённое обязательство',source:'Fixture',workId:null};
  const records={...state,ledger:[commitment],entities:[...state.entities,
    entity('R11-FIXTURE-RESERVE','hop_network_asset',house.id,{resource:'Электроснабжение',assetKind:'Резервный источник питания'})]};
  const after=getHousePassportTrainingAppendix(house,records,owner);
  assert.ok(!after?.entries.some(entry=>entry.nodeId==='networks.electric.backup'||entry.nodeId==='savings-account.commitments'));
  assert.equal(commitment.amount,800);
});

test('the standalone appendix escapes projection labels, exposes no external resources, and preserves a safe route',()=>{
  const {state,house}=fixture();
  const appendix=getHousePassportTrainingAppendix(house,state,owner)!;
  const html=renderHousePassportTrainingAppendixHtml({...appendix,objectName:'<img src=x onerror=alert(1)>'},'https://local.example');
  assert.match(html,/Учебное приложение к паспорту/u);
  assert.match(html,/&lt;img src=x onerror=alert\(1\)&gt;/u);
  assert.doesNotMatch(html,/<img\b|<script\b/u);
  assert.match(html,/href="https:\/\/local\.example\/#aktau\/house\?/u);
  assert.match(html,/10\.12\.2026/u);
  assert.doesNotMatch(renderHousePassportTrainingAppendixHtml(appendix,'javascript:alert(1)'),/href="javascript/u);
});
