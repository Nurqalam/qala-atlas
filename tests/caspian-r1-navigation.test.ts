import test from 'node:test';
import assert from 'node:assert/strict';
import { createCaspianState, accountDefinitions } from '../lib/caspian-seed.ts';
import { projectSyntheticMap, syntheticBuildings } from '../lib/caspian-map.ts';
import { formatAktauRoute, parseAktauRoute } from '../lib/house-passport-route.ts';
import { filterWorkspace } from '../lib/workspace-policy.ts';
import type { WorkOrder } from '../lib/contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';
import type { CityIncident } from '../lib/city-incident-contracts.ts';
import type { RecurringPlan } from '../lib/calendar-contracts.ts';
import { callback, componentTypes, elements, formatRecordRoute, historyCallback, houseRender, panel, parseRecordRoute, pendingRecord, readSources, textOf } from './caspian-r1-navigation-harness.ts';

const NOW='2026-12-08T10:00:00Z',WS='ws_'+'a'.repeat(32),source=readSources(),Panel=panel(source.panel);
const session=(key:string):WorkspaceSession=>{
  const d=accountDefinitions.find(value=>value.key===key)!;
  return {principalId:'principal-'+key,email:d.email,actor:d.label,workspaceId:WS,ownerId:'admin',isOwner:key==='admin',membership:key==='admin'?null:{id:'member-'+key,workspaceId:WS,principalId:'principal-'+key,email:d.email,organizationId:d.organizationId,role:d.role,entityIds:d.roots,modules:d.modules,validFrom:'2026-12-01T00:00:00Z',validTo:null,revokedAt:null,version:1,createdBy:'admin'}};
};
const expected:Record<string,{house:string;nodeId:string;recordId?:string}>={
  'CS28-H1':{house:'CS28-H1',nodeId:'passport'},'CS28-H2':{house:'CS28-H2',nodeId:'passport'},'CS28-H3':{house:'CS28-H3',nodeId:'passport'},'CS28-H4':{house:'CS28-H4',nodeId:'passport'},
  'CS28-H1-C01':{house:'CS28-H1',nodeId:'records.groups',recordId:'CS28-H1-C01'},'DEF-H1-LIFT':{house:'CS28-H1',nodeId:'works.defects',recordId:'DEF-H1-LIFT'},'EST-H1-LIFT':{house:'CS28-H1',nodeId:'estimates.register',recordId:'EST-H1-LIFT'},'CS28-H3-C02':{house:'CS28-H3',nodeId:'records.groups',recordId:'CS28-H3-C02'},
};
for(const [id,target]of Object.entries(expected))test('R1 exact callback and JSX reach full navigator: '+id,()=>{
  const state=createCaspianState(NOW),resolved=pendingRecord(source.city,state,id),feature=projectSyntheticMap(state,()=>true).features.find(value=>value.entityId===target.house)!;
  assert.equal(resolved.page,'house-operations');assert.equal(resolved.selectedId,target.house);
  assert.deepEqual(JSON.parse(JSON.stringify(resolved.houseLocation)),{nodeId:target.nodeId,...(target.recordId?{recordId:target.recordId,recordTab:'properties'}:{})});
  const rendered=houseRender(source.city,source.explorer,state,resolved,feature);
  assert.ok(rendered.navigator,'Actual JSX must produce the existing navigator; the old synthetic summary fails here');
  assert.equal(rendered.navigator.props.houseId,target.house);assert.equal(rendered.navigator.props.workspace,state);assert.equal(rendered.navigator.props.location,resolved.houseLocation);assert.equal(typeof rendered.navigator.props.onEditRecord,'function');
  assert.equal(parseRecordRoute(formatRecordRoute(id,WS))?.id,id);
});
test('R1 actual map button and reverse map callback preserve selected synthetic house and history location',()=>{
  const state=createCaspianState(NOW),feature=projectSyntheticMap(state,()=>true).features.find(value=>value.entityId==='CS28-H1')!,opened:string[]=[],selected:string[]=[],views:string[]=[],focus:{current:unknown}={current:null};
  const open=callback('openHouse',source.explorer,{byId:new Map(syntheticBuildings([feature]).map(building=>[building.id,building])),syntheticById:new Map([[feature.id,feature]]),onSelect:(id:string)=>selected.push(id),onOpenPassport:(id:string)=>opened.push(id)});
  open(feature.id);assert.deepEqual(opened,['CS28-H1']);assert.deepEqual(selected,[feature.id]);
  const map=callback('showHouseOnMap',source.explorer,{isContextCurrent:()=>true,onMapFocus:undefined,syntheticById:new Map([[feature.id,feature]]),applySyntheticReveal:()=>{},byId:new Map(syntheticBuildings([feature]).map(building=>[building.id,building])),selected:null,FEATURED_HOUSE_ID:'real',onSelect:(id:string)=>selected.push(id),setSelectedPlaceId:()=>{},view:'house',pendingFocus:focus,onViewChange:(view:string)=>views.push(view),focus:()=>{}});
  map(feature.id);assert.deepEqual(views,['city']);assert.equal(selected.at(-1),feature.id);assert.ok(Array.isArray(focus.current));
  const location={nodeId:'works.defects',recordId:'DEF-H1-LIFT',recordTab:'properties' as const},hash=formatAktauRoute({view:'house',featureId:feature.id,workspaceId:WS,location}),refresh=parseAktauRoute(hash)!;
  assert.deepEqual(refresh.location,location);assert.equal(refresh.featureId,feature.id);
  const calls=historyCallback(source.city,hash),route=calls.find(value=>value.setter==='setAktauRoute')?.args[0];assert.deepEqual(JSON.parse(JSON.stringify(route)),refresh);assert.equal(calls.find(value=>value.setter==='setPage')?.args[0],'aktau');
});
test('R1 actual renderer retains real-city dossier and non-residential routes',()=>{
  const state=createCaspianState(NOW),resolved=pendingRecord(source.city,state,'CS28-H1');
  const real=houseRender(source.city,source.explorer,state,resolved,null);assert.ok(elements(real.content).some(value=>value.type===componentTypes.HouseDossier));assert.equal(real.navigator,undefined);
  for(const id of ['CS28-SHOP','CS28-OFFICE','CS28-PLOT-SHOP','CS28-UTILITY'])assert.equal(pendingRecord(source.city,state,id).page,'overview',id);
});
test('R1 standalone meter parent route opens actual utilities journal context',()=>{
  const state=createCaspianState(NOW);
  for(const id of ['METER-SHOP-WATER','METER-OFFICE-ELECTRIC']){const result=pendingRecord(source.city,state,id);assert.equal(result.page,'overview');assert.equal(result.selectedId,id);assert.equal(result.section,'utilities');}
});

function processState(){
  const state=createCaspianState(NOW),planId='plan-r1-office',workId='work-r1-office',date='2026-12-22';
  const plan={id:planId,organizationId:'ORG-OFFICE',entityId:'CS28-OFFICE',templateId:'SVC-OFFICE-HVAC',title:'Офисный план',history:[]} as unknown as RecurringPlan;
  const work:WorkOrder={id:workId,entityId:'CS28-OFFICE',title:'Офисная работа',description:'',status:'in_progress',priority:'normal',contractorId:'ORG-OFFICE',dueDate:date,plannedAmount:0,actualAmount:0,acceptedAt:null,source:'Учебная проверка',version:1,serviceId:plan.templateId,recurrence:{planId,date,planVersion:1}};
  state.recurringPlans=[plan];state.planOccurrences=[];state.works=[work];
  state.readings=[{id:'reading-r1-office',meterId:'METER-OFFICE-ELECTRIC',entityId:'CS28-OFFICE',date,value:123,source:'Учебная проверка',createdAt:NOW,version:1,voidedAt:null,voidReason:null}];
  const incident={id:'incident-r1-office',entityId:'CS28-OFFICE',organizationId:'ORG-OFFICE',affectedEntityIds:[],title:'Офисный случай',sourceRequestId:'PRIVATE_SOURCE',history:[{input:'PRIVATE_HISTORY'}]} as unknown as CityIncident;
  state.cityIncidents=[incident];const item=state.entities.find(value=>value.id==='CS28-OFFICE-C02')!;item.data.caseRecordIds=JSON.stringify([workId,'occ:'+planId+':'+date,'reading-r1-office',incident.id]);
  return {state,work,plan,incident,caseId:item.id};
}
test('R1 current projection shows reading/occurrence parents and only minimal permitted incident navigation',()=>{
  const {state,work,incident,caseId}=processState(),before=structuredClone(state),projected=filterWorkspace(state,session('office'));
  assert.equal(projected.cityIncidents,undefined);assert.equal(projected.recurringPlans,undefined);assert.equal(projected.planOccurrences,undefined);
  assert.deepEqual(projected.caseNavigationReferences,[{id:incident.id,title:incident.title,kind:'city-incident'}]);assert.doesNotMatch(JSON.stringify(projected),/PRIVATE_SOURCE|PRIVATE_HISTORY/);
  const references=Panel.caspianCaseReferences(projected),occ=references.find(value=>value.id.startsWith('occ:'))!,reading=references.find(value=>value.id==='reading-r1-office')!;
  assert.equal(occ.targetId,work.id);assert.match(occ.title,/22.12.2026.*выполняется/);assert.equal(reading.targetId,'METER-OFFICE-ELECTRIC');assert.match(reading.context!,/журнал/);
  for(const reference of [occ,reading,references.find(value=>value.id===incident.id)!])assert.ok(!pendingRecord(source.city,projected,reference.targetId).error);
  const opened:string[]=[],tree=Panel.default({state:projected,recordId:caseId,onOpenRecord:id=>opened.push(id)});
  for(const reference of [occ,reading]){const button=elements(tree).find(value=>value.type==='button'&&textOf(value.props.children).startsWith(reference.title))!;assert.ok(button);(button.props.onClick as ()=>void)();}
  assert.deepEqual(opened,[work.id,'METER-OFFICE-ELECTRIC']);assert.deepEqual(state,before);
});
test('R1 occurrence and incident references fail closed for missing plans, foreign affected objects, revokes and case removal',()=>{
  const {state,incident,caseId}=processState();
  for(const change of ['missing-plan','foreign-affected','foreign-organization','case-removed','revoked'] as const){
    const current=structuredClone(state),who=session('office');
    if(change==='missing-plan')current.recurringPlans=[];
    if(change==='foreign-affected')current.cityIncidents![0].affectedEntityIds=['CS28-SHOP'];
    if(change==='foreign-organization')current.cityIncidents![0].organizationId='ORG-SHOP';
    if(change==='case-removed')current.entities=current.entities.filter(value=>value.id!==caseId);
    if(change==='revoked')who.membership!.revokedAt=NOW;
    const p=filterWorkspace(current,who),ids=JSON.parse(String(p.entities.find(value=>value.id===caseId)?.data.caseRecordIds||'[]')) as string[];
    if(change==='missing-plan')assert.ok(!ids.some(id=>id.startsWith('occ:')));else assert.ok(!p.caseNavigationReferences?.some(value=>value.id===incident.id),change);
    assert.equal(p.cityIncidents,undefined);
  }
  const forged=structuredClone(state);forged.caseNavigationReferences=[{id:'FOREIGN',title:'SECRET',kind:'city-incident'}];assert.doesNotMatch(JSON.stringify(filterWorkspace(forged,session('office'))),/FOREIGN|SECRET/);
});
test('R1 account switch replaces case labels, IDs and parent contexts from the accepted projection',()=>{
  const {state}=processState(),office=filterWorkspace(state,session('office')),shop=filterWorkspace(state,session('shop'));
  const first=textOf(Panel.default({state:office,recordId:'CS28-OFFICE',onOpenRecord:()=>{}})),next=textOf(Panel.default({state:shop,recordId:'CS28-OFFICE',onOpenRecord:()=>{}}));
  assert.match(first,/Офисный случай/);assert.equal(next,'');assert.equal(pendingRecord(source.city,shop,'CS28-OFFICE').page,'registry');assert.match(String(pendingRecord(source.city,shop,'CS28-OFFICE').error),/недоступна/);
  assert.equal(Panel.default({state:{...office,entities:[]},recordId:'CS28-OFFICE',onOpenRecord:()=>{}}),null);
});
