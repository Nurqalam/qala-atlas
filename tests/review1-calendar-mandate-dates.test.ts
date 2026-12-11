import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import { ALL_SECTIONS, filterWorkspace } from '../lib/workspace-policy.ts';
import { applyMandateMutation, mandateTermState } from '../lib/mandates.ts';
import { buildWorkingCalendar, calendarCsv, calendarQuery } from '../lib/working-calendar.ts';
import type { MandateInput } from '../lib/mandate-contracts.ts';
import type { WorkspaceMembership, WorkspaceSession } from '../lib/membership-contracts.ts';
import type { CalendarQuery, CalendarStatus } from '../lib/calendar-contracts.ts';

const NOW='2026-12-02T10:00:00Z',WRITE_TIME='2026-12-04T10:00:00Z',WS='ws_'+'a'.repeat(32);
const owner:WorkspaceSession={principalId:'owner',ownerId:'owner',workspaceId:WS,email:'owner@test.invalid',actor:'Owner',isOwner:true,membership:null};
const member:WorkspaceMembership={id:'date-subject-membership',workspaceId:WS,principalId:'date-subject-person',email:'subject@test.invalid',organizationId:'org-manager',role:'manager',entityIds:['building-18','building-19'],modules:[...ALL_SECTIONS],validFrom:'2020-01-01T00:00:00Z',validTo:null,revokedAt:null,version:1,createdBy:'owner'};
const subject:WorkspaceSession={...owner,principalId:member.principalId,email:member.email,actor:'Subject',isOwner:false,membership:member};
const period={from:'2026-11-01',to:'2026-12-31'};
function checked(override:Partial<MandateInput>={},termination?:string){
  let state=createSeedState();state.works=[];
  state.organizationAssignments=[{id:'date-assignment',organizationId:'org-manager',entityIds:['building-18','building-19'],modules:[...ALL_SECTIONS],validFrom:'2020-01-01T00:00:00Z',validTo:null,revokedAt:null,version:1,updatedAt:WRITE_TIME,createdBy:'Owner',updatedBy:'Owner',source:'Synthetic'}];
  state.documents.push({id:'date-original',entityId:'building-18',title:'Evidence',category:'Доверенность',filename:'evidence.pdf',uploadedAt:WRITE_TIME,validUntil:null,visibility:'members',source:'Synthetic',fileKey:'isolated/date-original',mime:'application/pdf',size:42,version:1,demo:false});
  const input:MandateInput={subjectId:member.id,organizationId:member.organizationId!,houseIds:['building-18'],functionKind:'representative',basisKind:'power_of_attorney',basisDetails:'Synthetic power of attorney',basisDate:'2026-11-01',validFrom:'2026-12-01',validTo:'2026-12-20',scope:'Synthetic scope',restrictions:'Synthetic restrictions',documentIds:['date-original'],multiHouseBasis:'Synthetic multi-house basis',delegationBasis:'',actingReason:'',actingCouncilBasis:'',parentPowerEndsOn:'2026-12-25',...override};
  state=applyMandateMutation(state,subject,{action:'mandate.create',version:0,clientSubmissionId:crypto.randomUUID(),input},member,WRITE_TIME).state;
  const id=state.mandates![0].id;
  state=applyMandateMutation(state,subject,{action:'mandate.submit',id,version:state.mandates![0].version},member,WRITE_TIME).state;
  state=applyMandateMutation(state,owner,{action:'mandate.review',id,version:state.mandates![0].version,decision:'checked',reason:'Synthetic material check'},member,WRITE_TIME).state;
  if(termination)state=applyMandateMutation(state,owner,{action:'mandate.terminate',id,version:state.mandates![0].version,date:termination,reason:'Synthetic termination',documentIds:[]},member,WRITE_TIME).state;
  return {state,id};
}
const calendar=(value:ReturnType<typeof checked>,query:CalendarQuery=period,now=NOW)=>buildWorkingCalendar(filterWorkspace(value.state,owner),owner,query,now);
const statusAt=(result:ReturnType<typeof calendar>,suffix:string)=>result.items.find(item=>item.id.endsWith(suffix))!.status;

for(const [start,expected,term] of [['2026-12-01','historical','current'],['2026-12-02','historical','current'],['2026-12-03','soon','future']] as const){
  test('C22-4: recorded start '+start+' has '+expected+' without false overdue',()=>{
    const value=checked({validFrom:start}),before=JSON.stringify(value.state),result=calendar(value);
    assert.equal(mandateTermState(value.state.mandates![0],NOW),term);assert.equal(statusAt(result,'building-18:from'),expected);assert.equal(result.counts.overdue,0);assert.equal(JSON.stringify(value.state),before);
  });
}

for(const [termination,effective] of [['2026-12-01',true],['2026-12-02',true],['2026-12-03',false]] as const){
  test('C22-4: termination '+termination+' is '+(effective?'effective':'future')+' for all original boundaries',()=>{
    const value=checked({},termination),before=JSON.stringify(value.state),result=calendar(value);
    assert.equal(mandateTermState(value.state.mandates![0],NOW),effective?'terminated':'current');
    assert.equal(statusAt(result,'building-18:from'),'historical');
    assert.equal(statusAt(result,'building-18:to'),effective?'historical':'upcoming');
    assert.equal(statusAt(result,'building-18:parent'),effective?'historical':'upcoming');
    assert.equal(statusAt(result,'building-18:termination'),effective?'historical':'soon');
    if(effective)for(const key of ['today','soon','upcoming','overdue'])assert.equal(result.counts[key],0);
    assert.equal(result.items.length,4);assert.equal(JSON.stringify(value.state),before);
  });
}

for(const [end,parent,expectedEnd,expectedParent] of [
  ['2026-12-01','2026-12-25','historical','historical'],
  ['2026-12-02','2026-12-25','today','upcoming'],
  ['2026-12-02','2026-12-02','today','today'],
  ['2026-12-20','2026-12-25','upcoming','upcoming'],
] as const){
  test(`C22-4: inclusive end ${end} / parent ${parent} stay consistent`,()=>{
    const result=calendar(checked({validFrom:'2026-11-20',validTo:end,parentPowerEndsOn:parent}));
    assert.equal(statusAt(result,'building-18:to'),expectedEnd);assert.equal(statusAt(result,'building-18:parent'),expectedParent);assert.equal(result.counts.overdue,0);
  });
}

test('C22-4: future termination remains future even for an already expired recorded period',()=>{
  const result=calendar(checked({validFrom:'2026-11-20',validTo:'2026-12-01',parentPowerEndsOn:'2026-12-25'},'2026-12-03'));
  assert.equal(statusAt(result,'building-18:to'),'historical');assert.equal(statusAt(result,'building-18:parent'),'historical');assert.equal(statusAt(result,'building-18:termination'),'soon');
});

test('C22-4: multiple houses, historical filter/counts and JSON/CSV preserve exact recorded dates/origins/links',()=>{
  const value=checked({houseIds:['building-18','building-19']},'2026-12-02'),result=calendar(value),before=JSON.stringify(value.state);
  assert.equal(result.items.length,8);assert.equal(result.counts.historical,8);assert.equal(result.counts.total,8);
  for(const house of ['building-18','building-19']){
    const scoped=calendar(value,{...period,entityId:house,status:'historical'});assert.equal(scoped.items.length,4);assert.ok(scoped.items.every(item=>item.entityId===house&&item.houseId===house));
    assert.ok(scoped.items.every(item=>item.dateKind==='documented-period'&&item.origin&&item.url.includes(value.id)&&item.url.includes('workspace='+WS)));
  }
  for(const status of ['today','soon','upcoming','overdue'] as CalendarStatus[])assert.equal(calendar(value,{...period,status}).counts.total,0);
  const query=calendarQuery(new URLSearchParams({...period,status:'historical'}),NOW);assert.equal(query.status,'historical');
  const csv=calendarCsv(result,WS,null,NOW),serialized=JSON.stringify(result);assert.match(csv,/historical/);assert.match(csv,/2026-12-20/);assert.match(csv,/2026-12-25/);assert.match(csv,/documented-period/);assert.match(serialized,/"historical":8/);
  assert.equal(JSON.stringify(value.state),before);
});

test('C22-4: expired work and acceptance are still overdue and completed work remains completed',()=>{
  const value=checked({},'2026-12-02');
  const responsibility={executorId:null,reviewerId:null,reviewerDeputyId:null,reviewDueDate:'2026-12-01',executorLabel:null,reviewerLabel:null,reviewerDeputyLabel:null,updatedAt:NOW,updatedBy:'Owner',reason:'Synthetic'};
  const work={id:'ordinary-overdue-work',entityId:'building-18',title:'Ordinary overdue work',description:'',status:'planned' as const,priority:'normal' as const,contractorId:null,dueDate:'2026-12-01',plannedAmount:null,actualAmount:0,source:'Synthetic',version:1,acceptedAt:null,responsibility};
  value.state.works.push(work,{...work,id:'completed-work',status:'completed',acceptedAt:NOW});
  const result=calendar(value);assert.equal(result.counts.overdue,2);assert.equal(result.counts.completed,2);assert.equal(result.counts.historical,4);
  assert.ok(result.items.filter(item=>item.sourceId==='ordinary-overdue-work').every(item=>item.status==='overdue'));
});
