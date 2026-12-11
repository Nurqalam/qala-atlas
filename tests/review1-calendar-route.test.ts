import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { createSeedState } from '../lib/seed.ts';
import { houseOperationTypes } from '../lib/house-operations-catalog.ts';
import * as recurrence from '../lib/recurring-plans.ts';
import * as calendar from '../lib/working-calendar.ts';
import * as policy from '../lib/workspace-policy.ts';
import * as responsibility from '../lib/work-responsibility.ts';
import * as workflow from '../lib/service-workflow.ts';
import { ApiError } from '../lib/api-error.ts';
import * as writeGuard from '../lib/workspace-write-guard.ts';
import type { CalendarCommand, CalendarQuery, CalendarResponse, RecurringPlanInput } from '../lib/calendar-contracts.ts';
import type { WorkOrder, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceMembership, WorkspaceSession } from '../lib/membership-contracts.ts';

// Actual route and response code; adapters replace only auth, membership I/O and
// persistence. These prove ordering/full-state refusal, not HTTP or D1 behavior.
const NOW='2026-12-02T08:00:00Z',WS='ws_'+'c'.repeat(32);
const owner:WorkspaceSession={principalId:'route-owner',email:'owner@test.invalid',actor:'Owner',workspaceId:WS,ownerId:'route-owner',isOwner:true,membership:null};
const member=(id:string,organizationId:string):WorkspaceMembership=>({id,organizationId,principalId:'person-'+id,email:id+'@test.invalid',workspaceId:WS,role:'manager',entityIds:['building-18'],modules:[...policy.ALL_SECTIONS],validFrom:'1900-01-01T00:00:00Z',validTo:'2199-01-01T00:00:00Z',revokedAt:null,version:1,createdBy:'owner'});
const members=[member('ex','org-manager'),member('rv','org-lift')];
const input:RecurringPlanInput={organizationId:'org-manager',entityId:'building-18',templateId:'route-review-service',title:'Review exact acknowledgement',description:'x'.repeat(2000),frequency:'daily',interval:1,startDate:'2026-12-01',endDate:null,weekdays:[],monthDay:1,executorId:'ex',reviewerId:'rv',reviewerDeputyId:null};
function fixture():WorkspaceState {
  const state=createSeedState();state.works=[];state.types.push(...structuredClone(houseOperationTypes));
  state.entities.push({id:input.templateId,typeId:'hop_service_plan',name:'Review service',parentId:'building-18',description:'',address:'',status:'active',visibility:'staff',data:{},source:'Review',verified:false,updatedAt:NOW,version:1,createdByOrganizationId:'org-manager'});
  state.organizationAssignments=['org-manager','org-lift'].map(organizationId=>({id:'assignment-'+organizationId,organizationId,entityIds:['building-18'],modules:[...policy.ALL_SECTIONS],validFrom:'1900-01-01T00:00:00Z',validTo:null,revokedAt:null,version:1,updatedAt:NOW,createdBy:'owner',updatedBy:'owner',source:'Review'}));
  return state;
}
const work=(id:string,dueDate:string):WorkOrder=>({id,entityId:'building-18',title:'Synthetic retained work '+id,description:'',status:'planned',priority:'normal',contractorId:'org-manager',dueDate,plannedAmount:null,actualAmount:0,source:'Review',version:1,acceptedAt:null});
function compile(relative:string,mocks:Record<string,unknown>):Record<string,unknown> {
  const code=ts.transpileModule(readFileSync(new URL('../'+relative,import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const compiledModule={exports:{}};
  new Function('require','module','exports',code)((name:string)=>{assert.ok(name in mocks,'Missing dependency '+name);return mocks[name];},compiledModule,compiledModule.exports);
  return compiledModule.exports;
}
type ResponseBuilder=(state:WorkspaceState,context:WorkspaceSession,query:CalendarQuery,params:URLSearchParams,now:string)=>Promise<CalendarResponse>;
const server=compile('lib/calendar-server.ts',{
  './server-context':{ApiError,workspaceResponse:(context:WorkspaceSession,state:WorkspaceState)=>({state:policy.filterWorkspace(state,context),meta:{workspaceId:WS,canWrite:true,permissions:Object.fromEntries(state.entities.map(entity=>[entity.id,{read:[...policy.ALL_SECTIONS],edit:[...policy.ALL_SECTIONS]}]))}})},
  './repository':{database:()=>({})},'./work-team-store':{loadWorkTeamMemberships:async()=>members},'./work-responsibility':responsibility,'./mandate-server':{loadMandateProjectionMemberships:async()=>[]},'./recurring-plans':recurrence,'./workspace-policy':policy,'./service-workflow':workflow,'./working-calendar':calendar,
});
const calendarResponse=server.calendarResponse as ResponseBuilder;
const params=new URLSearchParams({from:'2026-12-01',to:'2026-12-03',plansOffset:'0'});
function harness(initial=fixture(),conflict=false) {
  let state=initial,commits=0;const stages:string[]=[];
  const route=compile('app/api/calendar/route.ts',{
    '@/lib/workspace-write-guard':writeGuard,
    '@/lib/server-context':{ApiError,getContext:async()=>owner,checkOrigin:()=>{},readJson:(request:Request)=>request.json(),apiFailure:(error:ApiError)=>Response.json({error:error.message,code:error.code},{status:error.status||500})},
    '@/lib/repository':{database:()=>({}),loadWorkspace:async()=>state,saveWorkspace:async(_id:string,previous:WorkspaceState,next:WorkspaceState)=>{stages.push('cas');assert.equal(previous,state);if(conflict)throw new ApiError(409,'CONFLICT','Synthetic simultaneous save.');recurrence.validateStoredPlans(next);recurrence.assertPlansAppendOnly(previous,next);assert.equal(next.revision,state.revision+1);state=next;commits++;}},
    '@/lib/working-calendar':calendar,'@/lib/calendar-server':{...server,calendarResponse:async(...args:Parameters<ResponseBuilder>)=>{stages.push('response');return calendarResponse(...args);}},'@/lib/recurring-plans':recurrence,'@/lib/membership-store':{findMembershipById:async()=>null},
  }) as {GET:(request:Request)=>Promise<Response>;POST:(request:Request)=>Promise<Response>};
  return {route,stages,state:()=>state,commits:()=>commits,request:(command?:CalendarCommand,query=params)=>new Request('https://review.test/api/calendar?'+query,command?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(command)}:undefined)};
}
function active(state=fixture()) {
  state=recurrence.savePlan(state,owner,{action:'save',revision:state.revision,version:0,input},members,NOW).state;
  const plan=state.recurringPlans![0];
  return recurrence.savePlan(state,owner,{action:'status',id:plan.id,revision:state.revision,version:plan.version,status:'active',reason:'Review'},members,NOW).state;
}

test('C22-3: 9999 events + three generated dates rejects before CAS, including retry and full state',async()=>{
  const initial=fixture();initial.works=Array.from({length:9999},(_,index)=>work('w'+index,'2026-12-02'));
  const h=harness(active(initial)),plan=h.state().recurringPlans![0],before=JSON.stringify(h.state());
  assert.equal((await h.route.GET(h.request())).status,200);
  for(let attempt=0;attempt<2;attempt++){
    const response=await h.route.POST(h.request({action:'generate',id:plan.id,version:plan.version,from:'2026-12-01',to:'2026-12-03'}));
    assert.equal(response.status,422);assert.equal((await response.json() as {code:string}).code,'CALENDAR_LIMIT');
    assert.equal(JSON.stringify(h.state()),before);assert.equal(h.commits(),0);
  }
  assert.equal(h.stages.includes('cas'),false);
});

test('C22-3: exact 15996257-byte GET then oversized draft rejects without row/state change or retry duplicates',async()=>{
  const initial=fixture();initial.works=Array.from({length:4000},(_,index)=>work('outside'+index,'2090-01-01'));
  const size=async(state:WorkspaceState)=>Buffer.byteLength(JSON.stringify(await calendarResponse(state,owner,calendar.calendarQuery(params,NOW),params,NOW)));
  let padding=15_996_257-await size(initial);
  assert.ok(padding>0);
  for(const item of initial.works){const length=Math.min(5000,padding);item.description='x'.repeat(length);padding-=length;if(!padding)break;}
  assert.equal(padding,0);assert.equal(await size(initial),15_996_257);
  const h=harness(initial),before=JSON.stringify(h.state());assert.equal((await h.route.GET(h.request())).status,200);
  for(let attempt=0;attempt<2;attempt++){
    const response=await h.route.POST(h.request({action:'save',revision:h.state().revision,version:0,input}));
    assert.equal(response.status,422);assert.equal((await response.json() as {code:string}).code,'RESPONSE_LIMIT');assert.equal(h.commits(),0);assert.equal(JSON.stringify(h.state()),before);
    const reload=await h.route.GET(h.request());assert.equal(reload.status,200);assert.equal((await reload.json() as CalendarResponse).workspace.state.revision,initial.revision);
  }
  assert.equal(h.stages.includes('cas'),false);
});

for(const [key,value,code,status] of [['planId','unavailable-plan','PLAN_ACCESS',404],['plansOffset','-1','PLAN_PAGE',422],['planStatus','unavailable-status','PLAN_STATUS',422]] as const) {
  test('C22-3: presentation '+key+' refusal precedes generation CAS and preserves the whole state',async()=>{
    const h=harness(active()),plan=h.state().recurringPlans![0],query=new URLSearchParams(params),before=JSON.stringify(h.state());query.set(key,value);
    const response=await h.route.POST(h.request({action:'generate',id:plan.id,version:plan.version,from:'2026-12-01',to:'2026-12-01'},query));
    assert.equal(response.status,status);assert.equal((await response.json() as {code:string}).code,code);assert.equal(h.commits(),0);assert.equal(JSON.stringify(h.state()),before);
  });
}

test('C22-3: successful save acknowledges the persisted exact ID/revision even outside selected filter/page',async()=>{
  const h=harness(),query=new URLSearchParams(params);query.set('entityId','building-19');query.set('organizationId','org-lift');query.set('planStatus','archived');query.set('plansOffset','500');query.set('planId','stale-selection');
  const response=await h.route.POST(h.request({action:'save',revision:h.state().revision,version:0,input},query));assert.equal(response.status,200);
  const body=await response.json() as CalendarResponse;assert.equal(h.commits(),1);assert.deepEqual(h.stages,['response','cas']);assert.equal(body.savedPlanId,h.state().recurringPlans![0].id);assert.equal(body.workspace.state.revision,h.state().revision);assert.equal(body.plans[0].id,body.savedPlanId);assert.equal(body.plans[0].history.length,1);
});

test('C22-3: prepared response never becomes a success when the actual save CAS conflicts',async()=>{
  const h=harness(fixture(),true),before=JSON.stringify(h.state());
  const response=await h.route.POST(h.request({action:'save',revision:h.state().revision,version:0,input}));
  assert.equal(response.status,409);assert.equal((await response.json() as {code:string}).code,'CONFLICT');assert.equal(h.commits(),0);assert.equal(JSON.stringify(h.state()),before);assert.deepEqual(h.stages,['response','cas']);
});
