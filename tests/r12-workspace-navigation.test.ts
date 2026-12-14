import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import { formatAktauRoute, parseAktauRoute } from '../lib/house-passport-route.ts';
import { formatRecordRoute, parseRecordRoute } from '../lib/record-tree.ts';
import { formatWorkspaceRoute, parseWorkspaceRoute } from '../lib/workspace-route.ts';
import { canLeaveWorkspaceDraft, fallbackWorkspaceHash, passportParentRoute, WorkspaceNavigationTrail } from '../lib/workspace-navigation-trail.ts';
import { callback, elements, evaluate, expression, readSources } from './caspian-r1-navigation-harness.ts';

const workspaceId='ws_'+'a'.repeat(32), membershipId='member-A';
const scope='workspace-A / org-A / actor-A';
const workspace={workspaceId,membershipId};
const feature='synthetic:caspian-v028:CS28-H1';
const map=formatAktauRoute({view:'city',featureId:feature,location:{nodeId:'passport'},...workspace});
const period=formatAktauRoute({view:'house',featureId:feature,...workspace,location:{nodeId:'odn.electric',recordId:'ODN-001',recordTab:'allocation'}});
const work=formatRecordRoute('work-test',workspaceId,membershipId);
const documentHash=formatRecordRoute('document-test',workspaceId,membershipId);

function mockHistory(first: string,external?: string) {
  const entries:Array<{state:unknown;hash:string}>=external?[{state:null,hash:external},{state:null,hash:first}]:[{state:null,hash:first}];
  let index=entries.length-1;
  const traversals:number[]=[];
  const native={
    get state() {return entries[index].state},
    replaceState(state:unknown,_title:string,hash?:string) {entries[index]={state,hash:hash??entries[index].hash};},
    pushState(state:unknown,_title:string,hash:string) {entries.splice(++index,entries.length,{state,hash});},
    go(delta:number) {traversals.push(delta);index+=delta;},
  };
  return {history:native as unknown as History,get current(){return entries[index]},traversals,entries};
}

test('map, ODN period, work and attached original restore the precise source and Forward route',()=>{
  const browser=mockHistory(map);
  const trail=new WorkspaceNavigationTrail<{page:string;query:string;month?:string;open?:string}>();
  const originalMap={page:'map',query:'Т-1'};
  const originalPeriod={page:'passport',query:'электричество',month:'2026-11'};
  const workCard={page:'passport',query:'электричество',month:'2026-11',open:'work-test'};
  const documentCard={page:'passport',query:'электричество',month:'2026-11',open:'document-test'};
  const position={x:0,y:1280,mainScroll:72,focusKey:'f8'};
  trail.adopt(browser.history,map,scope,'Карта',originalMap);
  trail.push(browser.history,map,period,scope,'Карта');
  trail.adopt(browser.history,period,scope,'ОДН · ноябрь',originalPeriod);
  trail.push(browser.history,period,work,scope,'ОДН · ноябрь',position);
  trail.adopt(browser.history,work,scope,'Дело работы',workCard);
  trail.push(browser.history,work,documentHash,scope,'Дело работы');
  trail.adopt(browser.history,documentHash,scope,'Документ',documentCard);
  trail.push(browser.history,documentHash,documentHash,scope,'Документ');
  assert.equal(browser.entries.length,4);
  assert.deepEqual(trail.ancestors(browser.current.state,documentHash,scope),[
    {label:'Дело работы',offset:-1},{label:'ОДН · ноябрь',offset:-2},{label:'Карта',offset:-3},
  ]);
  browser.history.go(-2);
  assert.deepEqual(trail.restore(browser.current.state,browser.current.hash,scope),{screen:originalPeriod,position});
  browser.history.go(2);
  assert.deepEqual(trail.restore(browser.current.state,browser.current.hash,scope)?.screen,documentCard);
});

test('organization, membership and reload boundaries cannot regain another visit',()=>{
  const browser=mockHistory(map);
  const trail=new WorkspaceNavigationTrail();
  trail.adopt(browser.history,map,scope,'Карта',{secretPriorFilter:'prior organization'});
  trail.push(browser.history,map,documentHash,scope,'Карта');
  trail.adopt(browser.history,documentHash,scope,'Документ',{opened:'document-test'});
  const nextScope='workspace-A / org-B / actor-B';
  assert.equal(trail.restore(browser.current.state,documentHash,nextScope),null);
  assert.deepEqual(trail.ancestors(browser.current.state,documentHash,nextScope),[]);
  assert.equal(new WorkspaceNavigationTrail().restore(browser.current.state,documentHash,scope),null);
  trail.keepScope(nextScope);
  assert.equal(trail.restore(browser.current.state,documentHash,scope),null);
});

test('direct deep links climb from allocation to the period, registry node, passport and map',()=>{
  assert.equal(parseAktauRoute(period)?.location.recordTab,'allocation');
  let route=parseAktauRoute(period)!;
  const phases:string[]=[];
  for(let index=0;index<8;index++){
    const parent=passportParentRoute(route);
    if(!parent)break;
    const hash=formatAktauRoute(parent.route);
    assert.notEqual(hash,formatAktauRoute(route));
    assert.ok(!phases.includes(hash));
    phases.push(hash);
    route=parent.route;
  }
  assert.equal(parseAktauRoute(phases[0])?.location.recordId,'ODN-001');
  assert.equal(parseAktauRoute(phases[1])?.location.recordId,null);
  assert.equal(route.view,'city');assert.equal(route.workspaceId,workspaceId);assert.equal(route.membershipId,membershipId);
  const unlocated=formatWorkspaceRoute({...workspace,page:'house-operations',objectId:'building-one',passport:{nodeId:'odn.electric',recordId:'ODN-001',recordTab:'allocation'}});
  assert.equal(parseWorkspaceRoute(unlocated)?.passport?.recordTab,'allocation');
  assert.equal(parseWorkspaceRoute('#workspace/networks?report=engineering&report=other'),null);
});

test('actual close callback replaces an untracked direct document route without visiting an external origin',()=>{
  const {city}=readSources();
  const browser=mockHistory(documentHash,'https://example.invalid/');
  const navigation=new WorkspaceNavigationTrail();
  navigation.adopt(browser.history,documentHash,scope,'Документ',{page:'documents'});
  const fallback=fallbackWorkspaceHash({page:'documents',scope:workspace,aktau:parseAktauRoute(map)!,dialog:'document'});
  let synchronized=0,current=true;
  const goBack=callback('goBack',city,{isContextCurrent:()=>current,canNavigate:()=>true,busy:false,backTrail:[],fallback,
    writeInternalHash:(hash:string,replace:boolean)=>{assert.equal(replace,true);navigation.replace(browser.history,browser.current.hash,hash,scope);},
    routeSync:{current:()=>{synchronized++}},window:{history:browser.history}});
  const dialog=expression(city,node=>ts.isJsxOpeningElement(node)&&node.tagName.getText()==='Modal'&&node.getText().includes('Документ и связи'));
  assert.match(dialog,/onClose=\{\(\)=>goBack\(\)\}/u);
  goBack();
  assert.equal(synchronized,1);
  assert.equal(parseRecordRoute(browser.current.hash),null,'Refresh cannot reopen the document.');
  assert.deepEqual(parseWorkspaceRoute(browser.current.hash),{page:'documents',...workspace});
  assert.equal(browser.entries[0].hash,'https://example.invalid/');
  assert.deepEqual(browser.traversals,[]);
  current=false;goBack();assert.equal(synchronized,1);
});

test('draft rejection keeps markers and restores the old visit while accepting confirms only once',()=>{
  const marker={dataset:{workspaceDirty:'true'},closest:()=>null};
  const hidden={dataset:{workspaceDirty:'true'},closest:()=>({})};
  const fake={querySelectorAll:()=>[marker,hidden].filter(item=>item.dataset.workspaceDirty==='true')} as unknown as Document;
  let prompts=0;
  assert.equal(canLeaveWorkspaceDraft(fake,()=>{prompts++;return false}),false);
  assert.equal(marker.dataset.workspaceDirty,'true');
  assert.equal(canLeaveWorkspaceDraft(fake,()=>{prompts++;return true}),true);
  assert.equal(canLeaveWorkspaceDraft(fake,()=>{prompts++;return false}),true);
  assert.equal(hidden.dataset.workspaceDirty,'true');assert.equal(prompts,2);
  const browser=mockHistory(map),trail=new WorkspaceNavigationTrail();
  trail.adopt(browser.history,map,scope,'Карта',{});
  trail.push(browser.history,map,period,scope,'Карта');
  trail.adopt(browser.history,period,scope,'ОДН',{});
  const editing=browser.current;
  browser.history.go(-1);
  assert.equal(trail.travelOffset(browser.current,editing,scope),1);
  assert.equal(trail.travelOffset(browser.current,editing,scope+'-other'),null);
});

test('actual history listener rejects Back without closing the draft on the compensating Forward',()=>{
  const {city}=readSources();
  const browser=mockHistory(map),navigation=new WorkspaceNavigationTrail();
  navigation.adopt(browser.history,map,scope,'Карта',{page:'city'});
  navigation.push(browser.history,map,period,scope,'Карта');
  navigation.adopt(browser.history,period,scope,'ОДН',{page:'house'});
  const active=browser.current;
  let restoreCount=0,prompts=0,syncCount=0;
  const currentVisit={current:{...active,scope,label:'ОДН'}};
  const synchronizedVisit={current:null};
  const text=expression(city,node=>ts.isVariableDeclaration(node)&&node.name.getText()==='syncHistory');
  const syncHistory=evaluate(`(()=>{let rejectedReturn=null;const ${text};return syncHistory;})()`,{
    window:{history:browser.history,location:{get hash(){return browser.current.hash}}},navigation,currentVisit,synchronizedVisit,
    restoredVisit:{current:null},liveNavigation:{current:{routeScope:scope,canNavigate:()=>{prompts++;return false},restoreScreen:()=>{restoreCount++}}},
    sync:()=>{syncCount++},
  }) as ()=>void;
  browser.history.go(-1);
  syncHistory();
  assert.equal(browser.current.hash,period);
  syncHistory(); // compensating Forward event
  syncHistory(); // possible hashchange for the same movement
  assert.equal(restoreCount,0);assert.equal(syncCount,0);assert.equal(prompts,1);
  assert.deepEqual(browser.traversals,[-1,1]);
});

test('the city sidebar has no permanent house entry and marks a city item only on the city pages',()=>{
  const {city}=readSources();
  const publicNav=expression(city,node=>ts.isCallExpression(node)&&node.expression.getText()==='publicNav.map');
  const nav=[{id:'city',title:'Карта всего города',icon:()=>null},{id:'summary',title:'Сводка по городу',icon:()=>null},{id:'sources',title:'Городские документы',icon:()=>null}];
  for(const [page,view,tab,active] of [['aktau','house',undefined,-1],['aktau','district',undefined,-1],['aktau','city',undefined,0],['aktau','city','objects',0],['aktau','city','summary',1],['aktau','sources',undefined,2],['works','city','summary',-1],['finance','sources',undefined,-1]] as const){
    const items=elements(evaluate(publicNav,{publicNav:nav,page,aktauView:view,aktauRoute:{view,city:tab?{tab}:undefined},aktauFeatureId:feature,openCityOverview:()=>{},openCitySummary:()=>{},navigateAktau:()=>{}}));
    const buttons=items.filter(item=>item.type==='button');
    assert.equal(buttons.length,3);
    assert.deepEqual(buttons.map(item=>item.props['aria-current']),nav.map((_,i)=>i===active?'page':undefined));
  }
});

test('menu sections start a fresh path: no «Назад» until the user goes deeper',()=>{
  const {city}=readSources();
  const browser=mockHistory(map);
  const trail=new WorkspaceNavigationTrail<{page:string}>();
  const works=formatWorkspaceRoute({page:'works',...workspace});
  const summary=formatAktauRoute({view:'city',featureId:null,city:{tab:'summary'},location:{nodeId:'passport'},...workspace});
  trail.adopt(browser.history,map,scope,'Карта',{page:'map'});
  trail.push(browser.history,map,works,scope,'Карта',undefined,true);
  trail.adopt(browser.history,works,scope,'Работы и ремонты',{page:'works'});
  assert.equal(trail.isRoot(browser.current.state,works,scope),true);
  assert.deepEqual(trail.ancestors(browser.current.state,works,scope),[]);
  trail.push(browser.history,works,work,scope,'Работы и ремонты');
  trail.adopt(browser.history,work,scope,'Дело работы',{page:'work'});
  assert.equal(trail.isRoot(browser.current.state,work,scope),false);
  assert.deepEqual(trail.ancestors(browser.current.state,work,scope),[{label:'Работы и ремонты',offset:-1}]);
  assert.equal(trail.travelOffset({state:browser.current.state,hash:work},{state:browser.entries[1].state,hash:works},scope),-1,'Browser Back still returns to the section.');
  assert.equal(fallbackWorkspaceHash({page:'works',scope:workspace,aktau:parseAktauRoute(map)!}),null,'No invented «Реестр объектов».');
  assert.equal(fallbackWorkspaceHash({page:'aktau',scope:workspace,aktau:parseAktauRoute(summary)!}),null);
  assert.equal(fallbackWorkspaceHash({page:'works',scope:workspace,aktau:parseAktauRoute(map)!,dialog:'work'})?.label,'Работы');
  assert.match(city,/fromMenu\(\(\) => navigatePage\(next\)\)/u);
  assert.match(expression(city,node=>ts.isCallExpression(node)&&node.expression.getText()==='publicNav.map'),/onClick=\{\(\) => fromMenu\(/u);
  assert.match(city,/className="brand" onClick=\{\(\) => fromMenu\(openCityOverview\)\}/u,'The QALA Atlas logo starts a new path, like the menu: no «Назад» on the city map.');
});
