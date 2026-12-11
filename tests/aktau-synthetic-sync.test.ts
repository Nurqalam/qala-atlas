import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { approvedAktauFacilityFeature, resolveAktauEditor } from '../lib/aktau-synthetic-sync.ts';
import { projectSyntheticMap } from '../lib/caspian-map.ts';
import { createCaspianState } from '../lib/caspian-seed.ts';
import type { WorkspaceMeta } from '../lib/contracts.ts';
import { formatAktauRoute, parseAktauRoute } from '../lib/house-passport-route.ts';
import { syncSyntheticMap, type SyntheticMapSyncStatus } from '../lib/synthetic-map-sync.ts';
import { callback, elements, evaluate, expression, historyCallback, houseRender, pendingRecord, readSources, textOf } from './caspian-r1-navigation-harness.ts';

const target = 'synthetic:caspian-v028:CS28-H1';
const knownFeature = { id:target, entityId:'CS28-H1', name:'Т-1', center:[0,0], bounds:[0,0,1,1], links:[] };
const reply = (revision:number, features:unknown[] = [knownFeature]) => Response.json({schemaVersion:1, revision, features});
const tick = () => new Promise<void>(done => setImmediate(done));

test('only aligned city and workspace revisions publish geometry, and aligned empty is a valid result', async () => {
  const replies = [reply(40), reply(43), Response.json({state:{revision:43}}), reply(42,[])];
  const calls:string[] = [], statuses:SyntheticMapSyncStatus[] = [], delays:number[] = [];
  await syncSyntheticMap({revision:42, current:()=>true, signal:new AbortController().signal,
    transport:{fetch:async path=>{calls.push(path);return replies.shift()!;}}, onStatus:status=>statuses.push(status),
    beforeAttempt:async()=>{}, wait:async ms=>{delays.push(ms);},
    refreshWorkspace:async (revision,read)=>{
      assert.equal(revision,43);
      const response=await read('/api/workspace');
      assert.ok(response);
      const result=await response.json() as {state:{revision:number}};
      assert.equal(result.state.revision,43);
    }});
  assert.deepEqual(calls,['/api/city/synthetic','/api/city/synthetic','/api/workspace','/api/city/synthetic']);
  assert.deepEqual(delays,[300,800]);
  assert.deepEqual(statuses,[{phase:'syncing'},{phase:'syncing'},{phase:'ready',data:{schemaVersion:1,revision:42,features:[]}}]);
});

test('transient outages and stale or ahead layers have bounded automatic retries', async () => {
  const replies = [new Response('',{status:503}), new Response('',{status:409}), reply(43), reply(44)];
  const delays:number[] = [], statuses:SyntheticMapSyncStatus[] = [];
  let refreshes=0, mapReads=0;
  await syncSyntheticMap({revision:42,current:()=>true,signal:new AbortController().signal,
    transport:{fetch:async()=>{mapReads++;return replies.shift()!;}}, onStatus:status=>statuses.push(status),
    beforeAttempt:async()=>{}, wait:async ms=>{delays.push(ms);}, refreshWorkspace:async()=>{refreshes++;}});
  assert.equal(mapReads,4);
  assert.deepEqual(delays,[300,800,1600]);
  assert.equal(refreshes,1);
  assert.equal(statuses.at(-1)?.phase,'error');
  assert.ok(statuses.every(status=>status.phase!=='ready'));
  const recovery:SyntheticMapSyncStatus[] = [];
  await syncSyntheticMap({revision:42,current:()=>true,signal:new AbortController().signal,
    transport:{fetch:async()=>reply(42)},onStatus:status=>recovery.push(status),beforeAttempt:async()=>{}});
  assert.equal(recovery[0].phase,'ready');
});

test('a scope denial clears the read before the error body and ends all retries',async()=>{
  let release!: () => void;
  const bodyGate = new Promise<void>(resolve=>{release=resolve;});
  const statuses:SyntheticMapSyncStatus[] = [];
  let reads=0;
  const job=syncSyntheticMap({revision:42,current:()=>true,signal:new AbortController().signal,
    transport:{fetch:async (_path,_init,observer)=>{
      reads++;
      const response=new Response('',{status:403});
      observer.onHeaders(response);
      await bodyGate;
      return response;
    }},onStatus:status=>statuses.push(status),beforeAttempt:async()=>{},
    wait:async()=>assert.fail('denied scope is not retried')});
  await tick();
  assert.deepEqual(statuses,[{phase:'denied'}]);
  release(); await job;
  assert.equal(reads,1);
});

test('a bodyless success cannot be reported as aligned empty coverage',async()=>{
  const statuses:SyntheticMapSyncStatus[]=[];
  let reads=0;
  await syncSyntheticMap({revision:42,current:()=>true,signal:new AbortController().signal,
    transport:{fetch:async()=>{reads++;return new Response(null,{status:204});}},onStatus:value=>statuses.push(value),
    beforeAttempt:async()=>{},wait:async()=>{}});
  assert.equal(reads,4);
  assert.deepEqual(statuses,[{phase:'error',message:'Не удалось загрузить учебный слой. Повторите загрузку.'}]);
});

test('a revoked scope ignores late successful bodies and cancels stale backoff',async()=>{
  let live=true, release!:()=>void;
  const bodyGate=new Promise<void>(resolve=>{release=resolve;});
  const statuses:SyntheticMapSyncStatus[]=[];
  const controller=new AbortController();
  const job=syncSyntheticMap({revision:42,current:()=>live,signal:controller.signal,
    transport:{fetch:async()=>{
      const response=reply(42);
      const read=response.json.bind(response);
      response.json=async()=>{await bodyGate;return await read();};
      return response;
    }},onStatus:status=>statuses.push(status),beforeAttempt:async()=>{}});
  await tick();
  live=false;
  controller.abort();
  release(); await job;
  assert.deepEqual(statuses,[]);
  const second=new AbortController();
  let reads=0;
  await syncSyntheticMap({revision:42,current:()=>true,signal:second.signal,
    transport:{fetch:async()=>{reads++;return reply(41);}},onStatus:()=>{},beforeAttempt:async()=>{},
    wait:async()=>{second.abort();}});
  assert.equal(reads,1);
});

/** A narrow hook harness with committed-dependency effects. Fetches remain fakes. */
function hookHarness() {
  type Slot = {value?:unknown;deps?:unknown[];cleanup?:()=>void};
  const slots:Slot[]=[];
  let cursor=0, effects:Array<()=>void>=[];
  const next=(value?:unknown) => slots[cursor] ?? (slots[cursor]={value});
  const changed=(slot:Slot,deps:unknown[])=>!slot.deps||slot.deps.length!==deps.length||deps.some((item,index)=>!Object.is(item,slot.deps![index]));
  const hook={
    useMemo:(make:()=>unknown,deps:unknown[])=>{const slot=next();cursor++;if(changed(slot,deps)){slot.value=make();slot.deps=deps;}return slot.value;},
    useRef:(value:unknown)=>{const slot=next({current:value});cursor++;return slot.value;},
    useState:(value:unknown)=>{const slot=next(value);cursor++;return [slot.value,(update:unknown)=>{slot.value=typeof update==='function'?update(slot.value):update;}];},
    useEffect:(apply:()=>void|(()=>void),deps:unknown[])=>{
      const slot=next();cursor++;
      if(changed(slot,deps))effects.push(()=>{slot.cleanup?.();slot.cleanup=apply()||undefined;slot.deps=deps;});
    },
  };
  const jobs:Array<Parameters<typeof syncSyntheticMap>[0]> = [];
  const react={...hook,useLayoutEffect:hook.useEffect};
  const mocks:{[key:string]:unknown}={react,'@/lib/synthetic-map-sync':{waitForSyntheticMap:async()=>{},
    syncSyntheticMap:async (options:Parameters<typeof syncSyntheticMap>[0])=>{jobs.push(options);}}};
  const source=fs.readFileSync(new URL('../components/useSyntheticMap.ts',import.meta.url),'utf8');
  const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const exports:{useSyntheticMap?:typeof import('../components/useSyntheticMap').useSyntheticMap}={};
  new Function('require','exports',js)((name:string)=>{assert.ok(name in mocks,name);return mocks[name];},exports);
  const render=(props:Parameters<NonNullable<typeof exports.useSyntheticMap>>[0])=>{
    cursor=0;
    const result=exports.useSyntheticMap!(props);
    for(const effect of effects) effect();
    effects=[];
    return result;
  };
  return {jobs,render,unmount:()=>slots.forEach(slot=>slot.cleanup?.())};
}

test('production hook keeps stable selection cheap, hides old revisions, preserves denial and offers a manual retry',()=>{
  const harness=hookHarness();
  const base={scope:'user-one/workspace-one/role-one',workspaceId:'workspace-one',membershipId:'role-one',revision:5,
    transport:{fetch:async()=>reply(5)},isContextCurrent:()=>true,onWorkspaceSync:()=>true};
  try {
    assert.equal(harness.render(base).status.phase,'loading');
    assert.equal(harness.jobs.length,1);
    harness.jobs[0].onStatus({phase:'ready',data:{schemaVersion:1,revision:5,features:[]}});
    // The Explorer regenerates this callback on each render, including record navigation.
    assert.equal(harness.render({...base,onWorkspaceSync:()=>true}).status.phase,'ready');
    assert.equal(harness.jobs.length,1);
    const advanced={...base,revision:6};
    assert.equal(harness.render(advanced).status.phase,'loading');
    assert.ok(harness.jobs[0].signal.aborted);
    harness.jobs[0].onStatus({phase:'ready',data:{schemaVersion:1,revision:5,features:[]}});
    assert.equal(harness.render(advanced).status.phase,'loading');
    harness.jobs[1].onStatus({phase:'error',message:'Потеря связи'});
    const retry=harness.render(advanced);
    assert.equal(retry.status.phase,'error');
    retry.retry();
    assert.equal(harness.render(advanced).status.phase,'loading');
    assert.equal(harness.jobs.length,3);
    harness.jobs[2].onStatus({phase:'denied'});
    assert.equal(harness.render({...advanced,revision:7}).status.phase,'denied');
    assert.equal(harness.jobs.length,3);
    const another={...advanced,scope:'user-two/workspace-one/role-one'};
    assert.equal(harness.render(another).status.phase,'loading');
    assert.ok(harness.jobs[2].signal.aborted);
    assert.equal(harness.jobs.length,4);
    assert.equal(harness.render(advanced).status.phase,'loading','re-entering an old scope must retrieve a new snapshot');
  } finally { harness.unmount(); }
});

test('an ahead-map workspace refresh is same-context, bounded, and unable to commit a late grant',async()=>{
  const harness=hookHarness();
  const synchronized:number[]=[];
  const base={scope:'user-one/workspace-one/role-one',workspaceId:'workspace-one',membershipId:'role-one',revision:5,
    transport:{fetch:async()=>reply(5)},isContextCurrent:()=>true,onWorkspaceSync:(response:{state:{revision:number}})=>{synchronized.push(response.state.revision);}};
  let resolve!: (response:Response) => void;
  try {
    harness.render(base);
    const pending=new Promise<Response>(done=>{resolve=done;});
    let calls=0;
    const read=async(path:string)=>{assert.equal(path,'/api/workspace');calls++;return await pending;};
    const job=harness.jobs[0].refreshWorkspace!(6,read);
    await harness.jobs[0].refreshWorkspace!(6,read);
    assert.equal(calls,1,'large workspace reads must be rate limited');
    harness.render({...base,scope:'user-two/workspace-one/role-one'});
    resolve(Response.json({meta:{workspaceId:base.workspaceId,membershipId:base.membershipId},state:{revision:6}}));
    await job;
    assert.deepEqual(synchronized,[]);
    await harness.jobs[1].refreshWorkspace!(6,async()=>Response.json({meta:{workspaceId:base.workspaceId,membershipId:'different-grant'},state:{revision:6}}));
    assert.deepEqual(synchronized,[]);
  } finally { harness.unmount(); }
});

test('actual passport gate preserves a training address while waiting and declares missing only after alignment',()=>{
  const {explorer}=readSources();
  const temporary=expression(explorer,node=>ts.isIfStatement(node)&&node.expression.getText().includes("syntheticStatus.phase !== 'ready' && trainingSelectionMissing"));
  const missing=expression(explorer,node=>ts.isIfStatement(node)&&node.getText().includes('Здание не найдено'));
  let retries=0, navigation=0;
  for(const status of [{phase:'loading'},{phase:'syncing'},{phase:'error',message:'Потеря связи'},{phase:'denied'},{phase:'ready',data:{}}]) {
    const retrySynthetic=()=>{retries++;};
    const notice=callback('SyntheticMapNotice',explorer,{});
    const tree=evaluate(`(()=>{${temporary} ${missing} return null;})()`,{
      syntheticStatus:status,trainingSelectionMissing:true,view:'house',selectedId:target,selected:null,selectedSynthetic:null,
      Building2:()=>null,SyntheticMapNotice:notice,retrySynthetic,editor:null,onSelect:()=>{navigation++;},onViewChange:()=>{navigation++;},
    });
    assert.equal(navigation,0);
    if(status.phase==='ready') assert.match(textOf(tree),/Здание не найдено/u);
    else {
      assert.match(textOf(tree),/Учебный паспорт/u);
      assert.doesNotMatch(textOf(tree),/Здание не найдено/u);
      const component=elements(tree).find(item=>item.type===notice)!;
      const noticeTree=notice(component.props);
      const buttons=elements(noticeTree).filter(item=>item.type==='button');
      if(status.phase==='error') {
        assert.equal(buttons.length,1);
        (buttons[0].props.onClick as ()=>void)();
      } else assert.equal(buttons.length,0);
    }
  }
  assert.equal(retries,1);
});

const trainingSpace = 'ws_acc53cd25d231c295cbdcd7cf4c6a940';
const owner: WorkspaceMeta = { workspaceId:trainingSpace, canWrite:true, storage:'standalone', signedIn:true, userLabel:'Учебная роль', role:'owner', isOwner:true, demonstration:false };

test('the same form slot retains its key through map syncing and receives the fresh authorized record',()=>{
  const {explorer}=readSources();
  const state=createCaspianState('2026-12-08T10:00:00.000Z');
  const record=state.entities.find(entity=>entity.id==='DEF-H1-LIFT')!;
  const context={participant:'synthetic-member',featureId:target,houseId:'CS28-H1',location:{nodeId:'works.defects',recordId:record.id}};
  const request={typeId:record.typeId,recordId:record.id};
  const access=resolveAktauEditor(state,owner,context,context,request)!;
  assert.equal(access.record,record);
  const recordNext={...record,version:record.version+1};
  const fresh={...state,revision:state.revision+1,entities:state.entities.map(item=>item.id===record.id?recordNext:item)};
  const modal=expression(explorer,(node,file)=>ts.isVariableDeclaration(node)&&node.name.getText(file)==='editor');
  const pendingBranch=expression(explorer,node=>ts.isIfStatement(node)&&node.expression.getText().includes("syntheticStatus.phase !== 'ready' && trainingSelectionMissing"));
  const settled=expression(explorer,node=>ts.isReturnStatement(node)&&!!node.expression&&ts.isJsxFragment(node.expression)&&node.getText().includes('aktau-explorer aktau-v4'));
  assert.match(settled,/<\/div>\{editor\}<\/>/u);
  assert.match(pendingBranch,/<\/section>\{editor\}<\/>/u);
  const HouseRecordEditor=()=>null, close=()=>{}, commit=()=>{};
  const render=(working:typeof state)=>{
    const activeEditor=resolveAktauEditor(working,owner,context,context,request);
    return evaluate(`(()=>{const ${modal};return editor;})()`,{editorDraft:{context,request,access:access.access},activeEditor,retainEditor:activeEditor?.access===access.access,
      HouseRecordEditor,workspace:working,meta:owner,workspaceId:trainingSpace,trainingSelectionRequested:true,editorContext:context,onCommitted:commit,closeRecordEditor:close}) as {type:unknown;key:string;props:{record:typeof record;state:typeof state;meta:WorkspaceMeta;building?:unknown}};
  };
  const before=render(state), updated=render(fresh);
  assert.equal(updated.key,before.key);
  assert.equal(updated.type,before.type);
  assert.equal(updated.props.state,fresh);
  assert.equal(updated.props.record,recordNext);
  assert.equal(updated.props.meta,owner);
  assert.equal(updated.props.building,undefined,'the retained form cannot carry stale synthetic geometry');
  const actor={...owner,role:'member',isOwner:false,permissions:{[record.id]:{read:['condition'],edit:['condition'],accept:false}}} satisfies WorkspaceMeta;
  assert.ok(resolveAktauEditor(fresh,actor,context,context,request));
  assert.equal(resolveAktauEditor(fresh,{...actor,permissions:{}},context,context,request),null);
  assert.equal(resolveAktauEditor(fresh,owner,context,{...context,participant:'other-member'},request),null);
  assert.equal(resolveAktauEditor(fresh,owner,context,{...context,location:{...context.location,recordId:'another-record'}},request),null);
  assert.equal(resolveAktauEditor({...fresh,entities:fresh.entities.filter(item=>item.id!==record.id)},owner,context,context,request),null);
});

test('the mounted editor blocks submission when the current record advances past the draft baseline',()=>{
  const source=fs.readFileSync(new URL('../components/HouseRecordEditor.tsx',import.meta.url),'utf8');
  const comparison=expression(source,node=>ts.isVariableDeclaration(node)&&node.name.getText()==='versionChanged');
  const disable=expression(source,node=>ts.isJsxAttribute(node)&&node.name.getText()==='disabled'&&node.getText().includes('refreshRequired'));
  const submitGuard=expression(source,node=>ts.isIfStatement(node)&&node.expression.getText().includes('busyRef.current || unconfirmedSave || refreshRequired'));
  const baseline={id:'test-record',version:4};
  for(const version of [4,5]) {
    const working={state:{entities:[{id:baseline.id,version}]}};
    const variables={working,baseline,busy:false,busyRef:{current:false},unconfirmedSave:false,refreshRequired:false,
      writable:true,definition:{},record:{},requiresEstimate:false,parents:[]};
    const button=evaluate(`(()=>{const ${comparison};return (${disable.slice('disabled={'.length,-1)});})()`,variables);
    const canSubmit=evaluate(`(()=>{const ${comparison};${submitGuard} return true;})()`,variables);
    assert.equal(button,version>baseline.version);
    assert.equal(canSubmit,version>baseline.version?undefined:true);
  }
});

test('native facility passport links and map action keep the authorized facility and requested service leaf',()=>{
  const {city,explorer}=readSources();
  const state=createCaspianState('2026-12-08T10:00:00.000Z');
  const features=projectSyntheticMap(state,()=>true).features;
  const facilityIds=['CS28-SHOP','CS28-OFFICE','CS28-UTILITY'];
  // H records carry the completed district's dataset and source markers.
  for(const entity of state.entities.filter(item=>facilityIds.includes(item.id)||item.id==='CS28-DISTRICT')) {
    entity.data.geo_dataset_kind='training';
    entity.data.geo_source_id='synthetic:caspian-v028:'+entity.id;
  }
  for(const id of facilityIds) {
    const facility=state.entities.find(entity=>entity.id===id)!;
    const feature=features.find(item=>item.entityId===id)!;
    assert.equal(facility.typeId,'facility');
    assert.equal(approvedAktauFacilityFeature(facility,state,owner),feature.id);
    assert.equal(approvedAktauFacilityFeature(facility,state,{...owner,workspaceId:'another-space'}),undefined);
    assert.equal(approvedAktauFacilityFeature(facility,state,{...owner,role:'member',isOwner:false,permissions:{}}),undefined);
    const hash=formatAktauRoute({view:'house',featureId:feature.id,workspaceId:trainingSpace,location:{nodeId:'services.reports'}});
    const route=parseAktauRoute(hash)!;
    assert.equal(route.featureId,feature.id);
    assert.equal(route.location.nodeId,'services.reports');
    const history=historyCallback(city,hash);
    assert.equal(history.find(item=>item.setter==='setPage')?.args[0],'aktau');

    const resolved={...pendingRecord(city,state,'CS28-H1'),selectedId:id,houseLocation:route.location};
    const rendered=houseRender(city,explorer,state,resolved,feature,{meta:owner,approvedAktauFacilityFeature});
    assert.equal(rendered.navigator?.props.houseId,id);
    assert.equal(rendered.navigator?.props.location,route.location);

    const write:unknown[]=[], pages:unknown[]=[];
    const open=callback('openWorkspaceRecord',city,{isContextCurrent:()=>true,canNavigate:()=>true,state,projection:{current:null},meta:owner,approvedAktauFacilityFeature,
      writeAktauRoute:(route:unknown)=>write.push(route),setPage:(page:unknown)=>pages.push(page),
      ...Object.fromEntries(['DocumentId','WorkCaseId','PublicationId','GovernanceId','RequestId','MandateId','RegulatoryId','DataReviewId','BankStatementId','Editor','HouseEditor','HouseOperation','EngineeringReport','Error','PendingRecordId','SelectedId','AktauMapRequest','MobileNav'].map(name=>['set'+name,()=>{}]))});
    open(id);
    assert.deepEqual(JSON.parse(JSON.stringify(write)),[{view:'house',featureId:feature.id,location:{nodeId:'passport'}}]);
    assert.deepEqual(pages,['aktau']);
  }
});
