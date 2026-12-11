import assert from 'node:assert/strict';
import test from 'node:test';
import { workspaceIdForPrincipal } from '../lib/workspace-identity.ts';
import { createHash } from 'node:crypto';
import { createSeedState } from '../lib/seed.ts';
import { houseOperationTypes } from '../lib/house-operations-catalog.ts';
import type { WorkspaceState } from '../lib/contracts.ts';
import type { RecurringPlanInput } from '../lib/calendar-contracts.ts';
import { validateStoredIncidents } from '../lib/city-incidents.ts';
import { validateStoredPlans } from '../lib/recurring-plans.ts';
import { validateStoredMandates } from '../lib/mandates.ts';
import { validateStoredRequests } from '../lib/requests.ts';
import { validateStoredDataReviews } from '../lib/data-review-validation.ts';
import { validateStoredBankReconciliation } from '../lib/bank-reconciliation-validation.ts';
import { WORKSPACE_COLLECTIONS, validateWorkspaceStorage } from '../lib/workspace-storage-validation.ts';
import { validateTables, trustedSchema } from '../scripts/local-archive-format.mjs';
import { archivedWorkspaceStates } from '../scripts/local-archive-domain.mjs';

type Row = Record<string, string | number | null>;
const NOW = '2026-12-04T00:00:00.000Z', WS = await workspaceIdForPrincipal('synthetic-owner');
const input: RecurringPlanInput = { organizationId:'org-manager',entityId:'building-18',templateId:'archive-review1-template',title:'Synthetic inspection',description:'Synthetic storage validation',frequency:'daily',interval:1,startDate:'2026-12-01',endDate:null,weekdays:[],monthDay:1,executorId:null,reviewerId:null,reviewerDeputyId:null };
function fixture(): WorkspaceState {
  const state=createSeedState();
  state.types.push(...structuredClone(houseOperationTypes).filter(t=>!state.types.some(old=>old.id===t.id)));
  state.entities.push({id:input.templateId,typeId:'hop_service_plan',name:'Synthetic template',parentId:input.entityId,description:'',address:'',status:'active',visibility:'staff',data:{},source:'Synthetic',verified:false,version:1,updatedAt:NOW});
  state.recurringPlans=[{...input,id:'plan-review1',status:'draft',version:1,createdAt:NOW,updatedAt:NOW,history:[{id:'plan-history-review1',at:NOW,actorLabel:'Synthetic',action:'created',version:1,status:'draft',reason:'',input:structuredClone(input)}]}];
  return state;
}
async function tableFixture(state=fixture()) {
  const trusted=await trustedSchema();
  const tables:Record<string,Row[]>={workspaces:[{id:WS,owner_id:'synthetic-owner',name:state.name,mode:state.mode,schema_version:state.schemaVersion,revision:state.revision,initialized:1,write_token:null,created_at:NOW}],object_types:[],entities:[],relations:[],module_records:[],access_grants:[],workspace_members:[],workspace_invitations:[],d1_migrations:[]};
  for(const item of state.types)tables.object_types.push({workspace_id:WS,id:item.id,payload:JSON.stringify(item)});
  for(const item of state.entities)tables.entities.push({workspace_id:WS,id:item.id,type_id:item.typeId,parent_id:item.parentId,name:item.name,status:item.status,visibility:item.visibility,version:item.version,payload:JSON.stringify(item)});
  for(const item of state.relations)tables.relations.push({workspace_id:WS,id:item.id,from_id:item.fromId,to_id:item.toId,type:item.type,payload:JSON.stringify(item)});
  for(const collection of WORKSPACE_COLLECTIONS)for(const item of state[collection]??[])tables.module_records.push({workspace_id:WS,collection,id:item.id,entity_id:'organizationId' in item?item.organizationId:('entityId' in item?item.entityId:null),payload:JSON.stringify(item)});
  tables.d1_migrations=trusted.migrations.map((m:{name:string},i:number)=>({id:i+1,name:m.name,applied_at:'2026-12-04 00:00:00'}));
  tables.access_grants.push({workspace_id:WS,id:'grant-review1',principal_id:'synthetic-owner',role:'operator',entity_id:'city-1',modules:'["overview"]',valid_from:'2020-01-01T00:00:00.000Z',valid_to:'2021-01-01T00:00:00.000Z'});
  return tables;
}
function errorShape(call:()=>void) {try{call();return null;}catch(error){const e=error as Error&{code?:string};return{name:e.name,code:e.code,message:e.message};}}

test('shared read validation accepts a valid stored plan without altering any state field',()=>{const state=fixture(),before=structuredClone(state);validateWorkspaceStorage(state);assert.deepEqual(state,before);});

const groups=[
  ['cityIncidents',validateStoredIncidents],['recurringPlans',validateStoredPlans],['mandates',validateStoredMandates],['requests',validateStoredRequests],['dataReviews',validateStoredDataReviews],['bankStatements',validateStoredBankReconciliation],
] as const;
for(const [collection,validate] of groups)test('shared repository path keeps existing '+collection+' failure semantics',()=>{
  const state=fixture();Object.assign(state,{[collection]:[{id:'invalid-record'}]});
  const existing=errorShape(()=>validate(state));assert.ok(existing);
  assert.deepEqual(errorShape(()=>validateWorkspaceStorage(state)),existing);
});

for(const [field,value] of [['status','INVALID_ARCHIVED_PLAN_STATUS'],['version','wrong-type']] as const)test('archive uses ordinary plan validator for invalid '+field,async()=>{
  const state=fixture();Object.assign(state.recurringPlans![0],{[field]:value});
  assert.equal((errorShape(()=>validateStoredPlans(state)))?.code,'PLAN_STORAGE');
  await assert.rejects(validateTables(await tableFixture(state)),/module_records\/recurringPlans\/plan-review1: PLAN_STORAGE/u);
});

test('archive rejects a changed current plan that contradicts its preserved history',async()=>{const state=fixture();state.recurringPlans![0].title='Unrecorded edit';await assert.rejects(validateTables(await tableFixture(state)),/recurringPlans\/plan-review1: PLAN_STORAGE/u);});

test('diagnostic visitor identifies the actual later invalid record without exposing its private title',async()=>{
  const state=fixture(),bad=structuredClone(state.recurringPlans![0]);bad.id='plan-later';bad.title='PRIVATE_CONTENT_MUST_NOT_APPEAR';bad.status='invalid' as never;state.recurringPlans!.push(bad);
  await assert.rejects(validateTables(await tableFixture(state)),error=>error instanceof Error&&/recurringPlans\/plan-later/u.test(error.message)&&!error.message.includes('PRIVATE_CONTENT'));
});

test('archive access grant must refer to an existing object even after valid SQL and JSON',async()=>{const t=await tableFixture();t.access_grants[0].entity_id='absent-object';await assert.rejects(validateTables(t),/access_grants\/grant-review1\.entity_id/u);});
test('archive access grant rejects malformed JSON modules',async()=>{const t=await tableFixture();t.access_grants[0].modules='not JSON';await assert.rejects(validateTables(t),/access_grants\/grant-review1\.modules/u);});
test('archive access grant rejects unknown roles or sections without changing history',async()=>{for(const [field,value]of [['role','unknown'],['modules','["unknown-section"]']] as const){const t=await tableFixture();t.access_grants[0][field]=value;await assert.rejects(validateTables(t),/access_grants\/grant-review1/u);}});
test('valid expired access grants remain historical data and are not reactivated or rewritten',async()=>{const t=await tableFixture(),before=structuredClone(t);await validateTables(t);assert.deepEqual(t,before);});

test('unknown future generic collections remain preserved data without claiming a new domain schema',async()=>{const t=await tableFixture();t.module_records.push({workspace_id:WS,collection:'futureSynthetic',id:'future-1',entity_id:null,payload:JSON.stringify({id:'future-1',futureStatus:'not-a-current-business-enum',version:'opaque-future-field'})});await validateTables(t);assert.equal(t.module_records.at(-1)!.collection,'futureSynthetic');});

test('archive state reconstruction retains all ordinary repository collections and raw payload values',async()=>{const t=await tableFixture(),payloads=new Map();for(const name of ['object_types','entities','relations','module_records'])for(const row of t[name])payloads.set(JSON.stringify([row.workspace_id,name,row.collection??'',row.id]),JSON.parse(String(row.payload)));const states=archivedWorkspaceStates(t,payloads);const expected=fixture();for(const collection of WORKSPACE_COLLECTIONS)if(expected[collection]===undefined)Object.assign(expected,{[collection]:[]});assert.deepEqual(states.get(WS),expected);});

test('shared workspace identity retains the existing SHA256 UTF8 owner contract',async()=>{for(const principal of ['synthetic-owner','синтетический-владелец'])assert.equal(await workspaceIdForPrincipal(principal),'ws_'+createHash('sha256').update(principal).digest('hex').slice(0,32));});
test('archive rejects an owner/workspace mismatch before any different seeded identity could be created',async()=>{const tables=await tableFixture();tables.workspaces[0].owner_id='different-synthetic-owner';await assert.rejects(validateTables(tables),/workspaces\/ws_[a-f0-9]{32}\.owner_id/u);});
