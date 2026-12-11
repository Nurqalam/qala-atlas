import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSeedState } from '../lib/seed.ts';
import { applyIncidentCommand, applyIncidentRead, incidentFingerprint, incidentInbox, incidentPermissions } from '../lib/city-incidents.ts';
import { createWorkspaceTransport } from '../lib/workspace-context.ts';
import { currentParticipantId } from '../lib/work-participants.ts';
import { cityQuery, parseCityRoute, writeCityRoute, type CityRoute } from '../lib/city-route.ts';
import { personalInbox, personalUnreadCount } from '../lib/personal-inbox.ts';
import type { WorkspaceMeta, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceMembership, WorkspaceSession } from '../lib/membership-contracts.ts';
import type { IncidentCommand, IncidentInput } from '../lib/city-incident-contracts.ts';
import { ALL_SECTIONS } from '../lib/workspace-policy.ts';
import { elements, hookComponent, incidentFormHarness, incidentSource, textOf, actualCallback, declaration, valueOf } from './city-review1-component-harness.ts';

const NOW='2026-12-03T08:00:00.000Z',WS='ws_'+'e'.repeat(32);
const OWNER:WorkspaceSession={workspaceId:WS,principalId:'review1-owner',ownerId:'review1-owner',isOwner:true,membership:null,email:'review1-owner@test.invalid',actor:'Synthetic owner'};
const INPUT:IncidentInput={organizationId:'org-manager',entityId:'building-18',affectedEntityIds:['building-19'],category:'Synthetic queue',priority:'normal',title:'Synthetic queue incident',description:'Fresh local synthetic queue, no user or external data.',discoveredAt:NOW,dueDate:null,source:'Synthetic source for the component regression.',documentIds:[]};
const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
const noOp=()=>{};
function panelHarness(){
  const icons=Object.fromEntries(['AlertTriangle','Check','ChevronLeft','ChevronRight','ExternalLink','Download','History','Plus','RefreshCw'].map(name=>[name,()=>null]));
  return hookComponent('CityIncidentsPanel',incidentSource,'{reload,run,readNotice,query,inboxCursor,inboxPrevious,inboxRead,inboxNotice,setInboxCursor,setInboxPrevious,setEditor,snapshot,view,selected}',{
    cityQuery,URLSearchParams,AbortController,Set,window:{setTimeout:()=>0,clearTimeout:noOp},...icons,
    actionLabels:valueOf(declaration('actionLabels',incidentSource),{}),at:actualCallback('at',incidentSource,{Date,Intl}),workLabel:{},Modal:()=>null,IncidentForm:()=>null,
  },'div');
}
function findButton(tree:unknown,title:string){const button=elements(tree).find(element=>element.type==='button'&&textOf(element).includes(title));assert.ok(button,'Actual button present: '+title);return button;}
async function click(tree:unknown,title:string){const button=findButton(tree,title);assert.equal(!!button.props.disabled,false,'Actual button enabled: '+title);await(button.props.onClick as ()=>unknown)();}
async function queueFixture(count=205){
  let state=createSeedState();const command={action:'register' as const,key:crypto.randomUUID(),revision:state.revision,input:INPUT};state=applyIncidentCommand(state,OWNER,command,await incidentFingerprint(command),[],NOW).state;
  const record=state.cityIncidents![0],recipient=currentParticipantId(OWNER);
  state.cityIncidentEvents=Array.from({length:count},(_,i)=>({id:'review1-notice-'+String(i).padStart(5,'0'),entityId:record.entityId,incidentId:record.id,version:1,kind:'update',recipientIds:[recipient],at:new Date(Date.parse(NOW)-i*1000).toISOString()}));
  const sent:Array<{path:string;method:string;body:unknown}>=[];
  const response=(query:URLSearchParams)=>({revision:state.revision,date:'2026-12-03',generatedAt:NOW,scope:'Synthetic permitted scope',items:[],selected:null,page:{limit:25,total:0,nextCursor:null},permissions:{},options:{entityIds:[],organizationIds:[],participants:[],templates:[]},inbox:incidentInbox(state,OWNER,NOW,{cursor:query.get('inboxCursor')||undefined,limit:Number(query.get('inboxLimit')||50),read:(query.get('inboxRead')||'all') as 'all'|'read'|'unread'})});
  const transport=createWorkspaceTransport({workspaceId:WS},async(path,init)=>{
    const method=init?.method||'GET',query=new URL(String(path),'http://local.invalid').searchParams;sent.push({path:String(path),method,body:init?.body&&JSON.parse(String(init.body))});
    try{if(method==='POST'){state=applyIncidentRead(state,OWNER,JSON.parse(String(init?.body)),NOW);query.delete('inboxCursor');}return json(response(query));}catch(error){const known=error as {status:number;code:string;message:string};return json({error:known.message,code:known.code},known.status);}
  });
  let route:CityRoute={tab:'incidents',incidentInbox:true},changed=0,context=true;const panel=panelHarness();
  const props=()=>({workspace:state,meta:{isOwner:true,role:'owner'},route,onRouteChange:(next:CityRoute)=>{route=next;},client:{transport,current:()=>context,onScopeDenied:()=>assert.fail('No access error expected')},current:()=>context,onOpenRecord:noOp,onOpenWork:noOp,onOpenDocument:noOp,onChanged:()=>{changed++;}});
  function render(){return panel.render(props());}render();
  async function load(){render();await panel.call('reload');return render();}
  return{panel,render,load,sent,state:()=>state,setState:(next:WorkspaceState)=>{state=next;},route:()=>route,changed:()=>changed,context:(value:boolean)=>{context=value;}};
}

test('C23-4 actual inbox navigates every authorized event beyond200, supports previous and read/unread fresh snapshots',async()=>{
  const h=await queueFixture();let tree=await h.load();const seen:string[]=[];
  for(let page=0;page<5;page++){
    const snapshot=h.panel.capture.snapshot as {inbox:{items:Array<{id:string}>;unreadCount:number;total:number;nextCursor:string|null}};
    seen.push(...snapshot.inbox.items.map(item=>item.id));assert.equal(snapshot.inbox.total,205);assert.equal(snapshot.inbox.unreadCount,205);assert.equal(snapshot.inbox.items.length,page===4?5:50);
    if(page<4){await click(tree,'Следующие уведомления');tree=await h.load();}
  }
  assert.equal(new Set(seen).size,205);assert.equal(seen.length,205);assert.equal(!!findButton(tree,'Следующие уведомления').props.disabled,true);
  await click(tree,'Предыдущие уведомления');tree=await h.load();assert.equal((h.panel.capture.inboxPrevious as string[]).length,3);
  await click(tree,'Следующие уведомления');tree=await h.load();const oldest=(h.panel.capture.snapshot as {inbox:{items:Array<{id:string}>}}).inbox.items.at(-1)!.id;
  await h.panel.call('readNotice',oldest,true);tree=await h.load();assert.equal(h.panel.capture.inboxCursor,'');assert.equal((h.panel.capture.inboxPrevious as string[]).length,0);assert.match(textOf(tree),/Отметка сохранена/);assert.equal((h.panel.capture.snapshot as {inbox:{unreadCount:number}}).inbox.unreadCount,204);
  const revision=h.state().revision;await h.panel.call('readNotice',oldest,true);await h.load();assert.equal(h.state().revision,revision,'Repeated addressable read does not write a second receipt');
  await h.panel.call('readNotice',oldest,false);tree=await h.load();assert.equal((h.panel.capture.snapshot as {inbox:{unreadCount:number}}).inbox.unreadCount,205);
  const select=elements(tree).find(element=>element.type==='select'&&element.props.value==='all')!;assert.ok(select);(select.props.onChange as (event:unknown)=>void)({target:{value:'read'}});tree=await h.load();assert.equal((h.panel.capture.snapshot as {inbox:{total:number}}).inbox.total,0);assert.match(textOf(tree),/по этому фильтру нет/);
  assert.ok(h.sent.filter(item=>item.method==='GET').every(item=>new URL(item.path,'http://local.invalid').searchParams.get('inboxLimit')==='50'));
});

test('C23-4 actual stale page409 resets navigation explicitly and never mixes revisions',async()=>{
  const h=await queueFixture();let tree=await h.load();await click(tree,'Следующие уведомления');tree=await h.load();assert.equal((h.panel.capture.inboxPrevious as string[]).length,1);
  h.setState({...h.state(),revision:h.state().revision+1});await h.load();assert.equal(h.panel.capture.snapshot,null);assert.equal(h.panel.capture.inboxCursor,'');assert.equal((h.panel.capture.inboxPrevious as string[]).length,0);
  tree=await h.load();assert.match(textOf(tree),/Очередь изменилась/);assert.match(textOf(tree),/прежние страницы не смешиваются/);assert.equal((h.panel.capture.snapshot as unknown as {inbox:{revision:number}}).inbox.revision,h.state().revision);
});

test('C23-4 full personal queue survives route roundtrip and exact incident navigation leaves inbox mode',async()=>{
  const h=await queueFixture(1);let tree=await h.load();await click(tree,'Открыть точный инцидент');assert.equal(h.route().incidentInbox,undefined);assert.equal(h.route().incidentId,h.state().cityIncidents![0].id);tree=h.render();await click(tree,'Личные уведомления');assert.equal(h.route().incidentInbox,true);
  const params=new URLSearchParams();writeCityRoute(params,{tab:'incidents',incidentInbox:true});assert.equal(params.get('cityInbox'),'1');assert.deepEqual(parseCityRoute(params),{tab:'incidents',incidentInbox:true});
  assert.equal(parseCityRoute(new URLSearchParams('cityTab=incidents&cityInbox=1&cityInbox=1'))?.incidentInbox,undefined);
});

test('C23-4 personal unread count covers the authorized complete incident queue and never doubles the preview',async()=>{
  const h=await queueFixture();const inbox=incidentInbox(h.state(),OWNER,NOW,{limit:50}),meta={cityIncidents:{inbox},workInbox:{items:[],unreadCount:0,generatedAt:NOW}} as unknown as WorkspaceMeta;
  assert.equal(personalInbox(h.state(),meta).length,50);assert.equal(personalUnreadCount(h.state(),meta),205);
  const readPreview={...meta,cityIncidents:{...meta.cityIncidents!,inbox:{...inbox,items:inbox.items.map(item=>({...item,readAt:NOW})),unreadCount:155}}};assert.equal(personalUnreadCount(h.state(),readPreview),155);
  const myWork=readFileSync(new URL('../components/MyWorkPanel.tsx',import.meta.url),'utf8'),cityApp=readFileSync(new URL('../components/CityApp.tsx',import.meta.url),'utf8');assert.match(myWork,/onClick=\{onOpenIncidentInbox\}/);assert.match(myWork,/Все уведомления инцидентов/);assert.match(cityApp,/onOpenIncidentInbox=\{\(\)=>openCityOperations\(\{tab:'incidents',incidentInbox:true\}\)\}/);
});

test('C23-4 current-context guard stops late queue navigation and read callbacks',async()=>{
  const h=await queueFixture();const tree=await h.load(),before=h.panel.updates.length,sent=h.sent.length;h.context(false);await h.panel.call('readNotice','review1-notice-00204',true);await(findButton(tree,'Следующие уведомления').props.onClick as ()=>unknown)();assert.equal(h.panel.updates.length,before);assert.equal(h.sent.length,sent);assert.equal(h.changed(),0);
});

test('C23-2 review replacement is reachable from the actual panel and form preserves the review stage/history',async()=>{
  let state=createSeedState();const roster:WorkspaceMembership[]=['responsible','old-reviewer','new-reviewer'].map(id=>({id,workspaceId:WS,principalId:id,organizationId:'org-manager',email:id+'@test.invalid',role:'manager',entityIds:['building-18','building-19'],modules:[...ALL_SECTIONS],validFrom:'2020-01-01',validTo:null,revokedAt:null,version:1,createdBy:'Synthetic'}));
  async function send(command:Exclude<IncidentCommand,{action:'read'}>){state=applyIncidentCommand(state,OWNER,command,await incidentFingerprint(command),roster,NOW).state;}
  await send({action:'register',key:crypto.randomUUID(),revision:state.revision,input:INPUT});
  for(const action of['assign','start','review'] as const){const record=state.cityIncidents![0];await send({action,key:crypto.randomUUID(),revision:state.revision,id:record.id,version:record.version,reason:'Synthetic explicit transition reason.',...(action==='assign'?{responsibleId:'responsible',reviewerId:'old-reviewer'}:{})} as Exclude<IncidentCommand,{action:'read'}>);}
  roster[1]={...roster[1],revokedAt:NOW,version:2};const original=structuredClone(state.cityIncidents![0]),panel=panelHarness();
  const snapshot=()=>({revision:state.revision,date:'2026-12-03',scope:'Synthetic',items:[state.cityIncidents![0]],selected:state.cityIncidents![0],page:{limit:25,total:1,nextCursor:null},permissions:{[original.id]:incidentPermissions(state,OWNER,state.cityIncidents![0],NOW)},options:{entityIds:['building-18','building-19'],organizationIds:['org-manager'],participants:roster.filter(m=>!m.revokedAt).map(m=>({id:m.id,label:m.id,organizationName:'Synthetic',canExecute:true,canReview:true})),templates:[]},inbox:incidentInbox(state,OWNER,NOW)});
  const transport=createWorkspaceTransport({workspaceId:WS},async()=>json(snapshot())),props={workspace:state,meta:{isOwner:true,role:'owner'},route:{tab:'incidents',incidentId:original.id},onRouteChange:noOp,client:{transport,current:()=>true,onScopeDenied:noOp},current:()=>true,onOpenRecord:noOp,onOpenWork:noOp,onOpenDocument:noOp,onChanged:noOp};panel.render(props);await panel.call('reload');let tree=panel.render(props);await click(tree,'Заменить ответственного / проверяющего');tree=panel.render(props);assert.equal(panel.capture.view,'registry');assert.ok(elements(tree).some(e=>e.props.action==='assign'),'The actual modal receives an assign form');
  const form=incidentFormHarness(),formProps=()=>({action:'assign',record:original,snapshot:snapshot(),workspace:state,meta:{isOwner:true,role:'owner'},current:()=>true,onSaved:noOp,onClose:noOp,onReload:noOp,run:async(command:IncidentCommand)=>{await send(command as Exclude<IncidentCommand,{action:'read'}>);return snapshot();}});
  tree=form.render(formProps());assert.match(textOf(tree),/стадия проверки сохраняется/);form.call('setReviewer','new-reviewer');form.call('setReason','Replace revoked reviewer after current-scope verification.');form.render(formProps());await form.call('submit',{preventDefault(){}});assert.equal(state.cityIncidents![0].status,'review');assert.equal(state.cityIncidents![0].reviewerId,'new-reviewer');assert.deepEqual(state.cityIncidents![0].history.slice(0,-1),original.history);
});
