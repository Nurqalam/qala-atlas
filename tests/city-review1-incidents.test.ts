import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import { houseOperationTypes } from '../lib/house-operations-catalog.ts';
import { applyMutation } from '../lib/domain.ts';
import { ALL_SECTIONS, authorizeMutation } from '../lib/workspace-policy.ts';
import type { Mutation, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceMembership, WorkspaceSession } from '../lib/membership-contracts.ts';
import type { IncidentCommand, IncidentInput } from '../lib/city-incident-contracts.ts';
import { applyIncidentCommand, applyIncidentRead, assertIncidentsAppendOnly, incidentFingerprint, incidentInbox, incidentPermissions, projectIncident, validateIncidentCommand, validateStoredIncidents } from '../lib/city-incidents.ts';

// These are fresh product regressions for the confirmed independent INC-1..4
// inputs. The original reproductions and their expected-defect assertions stay
// read-only in handoff/root-review; a PASS here means the corrected behavior.
const NOW='2026-12-03T08:00:00.000Z',WS='ws_'+'e'.repeat(32);
const OWNER:WorkspaceSession={principalId:'review1-owner',ownerId:'review1-owner',workspaceId:WS,isOwner:true,membership:null,email:'review1-owner@test.invalid',actor:'OWNER_PRIVATE_LABEL'};
function person(id:string,role:WorkspaceMembership['role']='manager',entityIds=['building-18','building-19'],principalId=id):WorkspaceSession{
  const membership:WorkspaceMembership={id,principalId,workspaceId:WS,email:id+'@test.invalid',organizationId:'org-manager',entityIds,role,modules:[...ALL_SECTIONS],validFrom:'2020-01-01T00:00:00Z',validTo:'2099-01-01T00:00:00Z',revokedAt:null,version:1,createdBy:'Synthetic'};
  return{...OWNER,principalId,isOwner:false,membership,email:membership.email,actor:id.toUpperCase()+'_PRIVATE_LABEL'};
}
const M=person('manager'),E=person('executor'),R=person('reviewer'),E2=person('replacement-executor'),R2=person('replacement-reviewer'),RESIDENT=person('resident','resident'),PARTIAL=person('partial','manager',['building-18']),LIFT=person('lift','lift');
const MEMBERS=[M,E,R,E2,R2,RESIDENT,PARTIAL,LIFT].map(p=>p.membership!);
const INPUT:IncidentInput={organizationId:'org-manager',entityId:'building-18',affectedEntityIds:['building-19'],category:'Synthetic regression',priority:'normal',title:'Explicit synthetic incident',description:'Only synthetic records are used for this review regression.',discoveredAt:NOW,dueDate:'2026-12-04',source:'Synthetic independent-review regression input.',documentIds:[]};
function fixture():WorkspaceState{
  const s=createSeedState();s.types.push(...structuredClone(houseOperationTypes));
  s.entities.push({id:'review1-service',typeId:'hop_service_plan',parentId:'building-18',name:'Synthetic service template',description:'',address:'',status:'active',visibility:'staff',data:{},source:'Synthetic',verified:false,updatedAt:NOW,version:1,createdByOrganizationId:'org-manager'});
  s.organizationAssignments=[{id:'review1-assignment',organizationId:'org-manager',entityIds:['building-18','building-19'],modules:[...ALL_SECTIONS],validFrom:'2020-01-01T00:00:00Z',validTo:null,revokedAt:null,version:1,updatedAt:NOW,createdBy:'Synthetic',updatedBy:'Synthetic',source:'Synthetic current access assignment'}];return s;
}
const incident=(s:WorkspaceState)=>s.cityIncidents!.at(-1)!;
function existing(s:WorkspaceState,action:string,fields:Record<string,unknown>={}){
  return{action,key:crypto.randomUUID(),revision:s.revision,id:incident(s).id,version:incident(s).version,...fields} as Exclude<IncidentCommand,{action:'read'}>;
}
async function send(s:WorkspaceState,c:Exclude<IncidentCommand,{action:'read'}>,actor=M,roster=MEMBERS){
  const applied=applyIncidentCommand(s,actor,c,await incidentFingerprint(c),roster,NOW);validateStoredIncidents(applied.state);assertIncidentsAppendOnly(s,applied.state);return applied;
}
async function registered(actor=M){return(await send(fixture(),{action:'register',key:crypto.randomUUID(),revision:1,input:INPUT},actor)).state;}
async function assigned(){const s=await registered();return(await send(s,existing(s,'assign',{responsibleId:E.membership!.id,reviewerId:R.membership!.id,reason:'Assign independent synthetic current participants.'}))).state;}
async function running(){const s=await assigned();return(await send(s,existing(s,'start',{reason:'Start the synthetic internal process.'}),E)).state;}
async function reviewed(){const s=await running();return(await send(s,existing(s,'review',{reason:'Submit the recorded result for separate review.'}),E)).state;}
const closure={reason:'The independently checked result needs no repair work.',confirmation:'The documented synthetic result is confirmed separately.',documentIds:[]};
async function closed(){const s=await reviewed();return(await send(s,existing(s,'close',closure),R)).state;}

for(const actor of [OWNER,M])for(const lost of [E,R])for(const loss of ['revoked','expired','narrowed'] as const)test(`C23-2 ${actor.isOwner?'owner':'manager'} recovers review after ${lost.membership!.id} ${loss}`,async()=>{
  const s=await reviewed(),before=structuredClone(s),roster=MEMBERS.map(m=>m.id!==lost.membership!.id?m:{...m,version:m.version+1,...(loss==='revoked'?{revokedAt:NOW}:loss==='expired'?{validTo:NOW}:{entityIds:['building-18']})});
  const reason=`Replace ${loss} participant after explicit current-scope review.`;
  assert.equal(incidentPermissions(s,actor,incident(s),NOW).assign,true);
  const command=existing(s,'assign',{responsibleId:lost===E?E2.membership!.id:E.membership!.id,reviewerId:lost===R?R2.membership!.id:R.membership!.id,reason});
  const applied=await send(s,command,actor,roster),record=incident(applied.state);
  assert.deepEqual(s,before);assert.equal(record.status,'review');assert.equal(record.history.at(-1)!.action,'assign');assert.equal(record.history.at(-1)!.reason,reason);
  assert.equal(record.history.at(-2)!.responsibleId,E.membership!.id);assert.equal(record.history.at(-2)!.reviewerId,R.membership!.id);
  assert.equal(record.responsibleId,lost===E?E2.membership!.id:E.membership!.id);assert.equal(record.reviewerId,lost===R?R2.membership!.id:R.membership!.id);
  assert.deepEqual(applied.state.works,s.works);assert.deepEqual(applied.state.workReports,s.workReports);assert.deepEqual(record.closures,incident(s).closures);
  assert.ok(applied.targets.every(m=>m.id!==lost.membership!.id));
});

test('C23-2 recovery validates new identities and full scope and does not grant a limited role administrative authority',async()=>{
  const s=await reviewed(),before=JSON.stringify(s),revoked=MEMBERS.map(m=>m.id===R.membership!.id?{...m,revokedAt:NOW,version:2}:m);
  for(const actor of [PARTIAL,LIFT,RESIDENT])await assert.rejects(send(s,existing(s,'assign',{responsibleId:E.membership!.id,reviewerId:R2.membership!.id,reason:'Attempt a replacement without managerial full scope.'}),actor,revoked));
  for(const reviewerId of [R.membership!.id,PARTIAL.membership!.id,RESIDENT.membership!.id,'missing-member'])await assert.rejects(send(s,existing(s,'assign',{responsibleId:E.membership!.id,reviewerId,reason:'Replacement must hold all current review rights.'}),OWNER,revoked),{code:'INCIDENT_PARTICIPANT'});
  const samePerson=revoked.map(m=>m.id===R2.membership!.id?{...m,principalId:E.principalId}:m);
  await assert.rejects(send(s,existing(s,'assign',{responsibleId:E.membership!.id,reviewerId:R2.membership!.id,reason:'A second membership cannot provide independent review.'}),OWNER,samePerson),{code:'SELF_REVIEW'});
  const bothLost=revoked.map(m=>m.id===E.membership!.id?{...m,entityIds:['building-18'],version:2}:m);
  const recovered=await send(s,existing(s,'assign',{responsibleId:E2.membership!.id,reviewerId:R2.membership!.id,reason:'Both current roles are explicitly replaced.'}),M,bothLost);
  assert.equal(incident(recovered.state).status,'review');assert.equal(JSON.stringify(s),before);
});

test('C23-2 assignment recovery preserves an existing work and a returned report byte for byte',async()=>{
  let s=await assigned();s=(await send(s,existing(s,'create-work',{templateId:'review1-service',title:'Synthetic existing work',description:'Existing report must remain unchanged during administrative case recovery.',dueDate:'2026-12-04',executorId:E.membership!.id,reviewerId:R.membership!.id,required:true,reason:'Explicitly form the existing work.'}))).state;
  const id=incident(s).works[0].workId;const apply=(m:Mutation,actor:WorkspaceSession)=>{authorizeMutation(s,actor,m);s=applyMutation(s,m,actor.actor,NOW,{principalId:actor.principalId,organizationId:actor.membership!.organizationId,isOwner:false});};
  apply({action:'work.update',id,version:s.works.find(w=>w.id===id)!.version,status:'in_progress'},E);
  apply({action:'work-report.save',workId:id,workVersion:s.works.find(w=>w.id===id)!.version,version:0,report:{periodFrom:'2026-12-03',periodTo:'2026-12-03',performedAt:'2026-12-03',summary:'Synthetic performed work.',result:'A synthetic result awaiting correction.',quantity:null,unit:'',documentIds:[]}},E);
  let report=s.workReports!.find(r=>r.workId===id)!;
  apply({action:'work-report.submit',id:report.id,version:report.version,workVersion:s.works.find(w=>w.id===id)!.version},E);report=s.workReports!.find(r=>r.workId===id)!;
  apply({action:'work-report.review',id:report.id,version:report.version,workVersion:s.works.find(w=>w.id===id)!.version,decision:'return',comment:'Keep this previous report return.'},R);
  s=(await send(s,existing(s,'start',{reason:'Begin the case execution phase.'}),E)).state;s=(await send(s,existing(s,'review',{reason:'Administrative review must preserve existing work facts.'}),E)).state;
  const works=structuredClone(s.works),reports=structuredClone(s.workReports),links=structuredClone(incident(s).works),history=structuredClone(incident(s).history);
  const roster=MEMBERS.map(m=>m.id===R.membership!.id?{...m,revokedAt:NOW,version:2}:m);
  const after=(await send(s,existing(s,'assign',{responsibleId:E.membership!.id,reviewerId:R2.membership!.id,reason:'Reviewer lost access; appoint an independent replacement.'}),OWNER,roster)).state;
  assert.deepEqual(after.works,works);assert.deepEqual(after.workReports,reports);assert.deepEqual(incident(after).works,links);assert.deepEqual(incident(after).history.slice(0,history.length),history);assert.equal(incident(after).status,'review');
});

test('C23-3 every closure level applies the same author policy without modifying the stored original',async()=>{
  const s=await closed(),record=incident(s),before=JSON.stringify(s),resident={...RESIDENT,membership:{...RESIDENT.membership!,modules:['overview','works'] as WorkspaceMembership['modules']}};
  const safe=projectIncident(s,resident,record,NOW),serialized=JSON.stringify(safe);
  for(const person of [OWNER,M,E,R])assert.equal(serialized.includes(person.actor),false);
  for(const person of [E,R])assert.equal(serialized.includes(person.email),false);
  assert.equal(safe.closures[0].actorLabel,'Участник рабочего пространства');assert.equal(safe.history.at(-1)!.closure!.actorLabel,'Участник рабочего пространства');assert.equal(safe.history.at(-1)!.actorLabel,'Участник рабочего пространства');
  for(const actor of [OWNER,M,R]){const authorized=projectIncident(s,actor,record,NOW);assert.equal(authorized.closures[0].actorLabel,R.actor);assert.equal(authorized.history.at(-1)!.closure!.actorLabel,R.actor);}
  assert.equal(JSON.stringify(s),before);
});

test('C23-4 a stable authorized queue pages past 200 without duplicates and old notices remain individually addressable',async()=>{
  let s=fixture();for(let n=0;n<207;n++)s=(await send(s,{action:'register',key:crypto.randomUUID(),revision:s.revision,input:{...INPUT,title:'Synthetic notice '+n}},OWNER)).state;
  const initial=incidentInbox(s,OWNER,NOW),page2=incidentInbox(s,OWNER,NOW,{cursor:initial.nextCursor!});assert.equal(initial.total,207);assert.equal(initial.items.length,200);assert.equal(page2.items.length,7);assert.equal(page2.nextCursor,null);
  const ids=[...initial.items,...page2.items].map(n=>n.id);assert.equal(new Set(ids).size,207);assert.deepEqual(incidentInbox(s,OWNER,NOW,{cursor:initial.nextCursor!}).items,page2.items);
  const oldest=page2.items.at(-1)!.id,before=structuredClone(s),read=applyIncidentRead(s,OWNER,{action:'read',id:oldest,read:true},NOW);assert.equal(incidentInbox(read,OWNER,NOW).unreadCount,206);assert.deepEqual(s,before);
  assert.equal(applyIncidentRead(read,OWNER,{action:'read',id:oldest,read:true},NOW),read);
  assert.throws(()=>incidentInbox(read,OWNER,NOW,{cursor:initial.nextCursor!}),{code:'INCIDENT_INBOX_CURSOR'});
  const unread=applyIncidentRead(read,OWNER,{action:'read',id:oldest,read:false},NOW);assert.equal(incidentInbox(unread,OWNER,NOW).unreadCount,207);
  for(const id of ids)s=applyIncidentRead(s,OWNER,{action:'read',id,read:true},NOW);
  assert.equal(incidentInbox(s,OWNER,NOW).unreadCount,0);assert.equal(incidentInbox(s,OWNER,NOW,{read:'unread'}).items.length,0);assert.equal(incidentInbox(s,OWNER,NOW,{read:'read'}).total,207);assert.equal(incidentInbox(s,OWNER,NOW,{read:'unread'}).totalAll,207);
  const allRead=incidentInbox(s,OWNER,NOW);assert.ok(allRead.items.every(n=>n.readAt));assert.ok(incidentInbox(s,OWNER,NOW,{cursor:allRead.nextCursor!}).items.every(n=>n.readAt));
});

test('C23-4 cursors bind member, version, scope, filters, page size and revision; recipient or scope loss cannot read an event',async()=>{
  let s=fixture();for(let n=0;n<5;n++)s=(await send(s,{action:'register',key:crypto.randomUUID(),revision:s.revision,input:{...INPUT,title:'Scoped queue '+n}},OWNER)).state;
  const first=incidentInbox(s,OWNER,NOW,{limit:2}),token=first.nextCursor!,event=first.items[0];
  for(const query of [{limit:3,cursor:token},{limit:2,read:'unread' as const,cursor:token},{limit:2,cursor:'invalid'}])assert.throws(()=>incidentInbox(s,OWNER,NOW,query),{code:'INCIDENT_INBOX_CURSOR'});
  assert.throws(()=>incidentInbox(s,M,NOW,{limit:2,cursor:token}),{code:'INCIDENT_INBOX_CURSOR'});
  assert.throws(()=>applyIncidentRead(s,M,{action:'read',id:event.id,read:true},NOW),{code:'INCIDENT_NOTICE'});
  assert.throws(()=>applyIncidentRead(s,OWNER,{action:'read',id:'foreign-event',read:true},NOW),{code:'INCIDENT_NOTICE'});
  const newer=(await send(s,{action:'register',key:crypto.randomUUID(),revision:s.revision,input:INPUT},OWNER)).state;assert.throws(()=>incidentInbox(newer,OWNER,NOW,{limit:2,cursor:token}),{code:'INCIDENT_INBOX_CURSOR'});
  const assignedState=await reviewed(),own=incidentInbox(assignedState,E,NOW,{limit:1});assert.ok(own.items.length);assert.ok(own.nextCursor);
  const versionChanged={...E,membership:{...E.membership!,version:2}};
  assert.throws(()=>incidentInbox(assignedState,versionChanged,NOW,{limit:1,cursor:own.nextCursor!}),{code:'INCIDENT_INBOX_CURSOR'});
  for(const patch of [{revokedAt:NOW,version:2},{validTo:NOW,version:2},{entityIds:['building-18'],version:2}]){
    const lost={...E,membership:{...E.membership!,...patch}},before=JSON.stringify(assignedState);assert.equal(incidentInbox(assignedState,lost,NOW).items.length,0);assert.throws(()=>applyIncidentRead(assignedState,lost,{action:'read',id:own.items[0].id,read:true},NOW),{code:'INCIDENT_NOTICE'});assert.equal(JSON.stringify(assignedState),before);
  }
  for(const limit of [0,201,1.5,NaN])assert.throws(()=>incidentInbox(s,OWNER,NOW,{limit}),{code:'INCIDENT_INBOX_QUERY'});
});

test('C23-4 equivalent repository ordering preserves a cursor while changed access assignments reject it',async()=>{
  const s=await reviewed(),assignment=s.organizationAssignments![0];
  s.organizationAssignments!.push({...structuredClone(assignment),id:'another-current-assignment'});
  const first=incidentInbox(s,E,NOW,{limit:1});assert.ok(first.nextCursor);
  const reordered={...s,organizationAssignments:[...s.organizationAssignments!].reverse()};
  assert.deepEqual(incidentInbox(reordered,E,NOW,{limit:1,cursor:first.nextCursor!}).items,incidentInbox(s,E,NOW,{limit:1,cursor:first.nextCursor!}).items);
  const changed={...reordered,organizationAssignments:reordered.organizationAssignments!.map(a=>({...a,version:a.version+1}))};
  assert.throws(()=>incidentInbox(changed,E,NOW,{limit:1,cursor:first.nextCursor!}),{code:'INCIDENT_INBOX_CURSOR'});
});

test('C23-4 pagination tokens contain no principal, email, scope roots, source or event IDs',async()=>{
  let s=fixture();for(let n=0;n<3;n++)s=(await send(s,{action:'register',key:crypto.randomUUID(),revision:s.revision,input:INPUT},OWNER)).state;
  const first=incidentInbox(s,OWNER,NOW,{limit:1}),decoded=atob(first.nextCursor!.replace(/-/g,'+').replace(/_/g,'/'));
  for(const forbidden of [OWNER.principalId,OWNER.email,'building-18',INPUT.source,...first.items.map(i=>i.id)])assert.equal(decoded.includes(forbidden),false);
  assert.match(JSON.parse(decoded).key,/^[a-f0-9]{32}$/);
});

for(const action of ['assign','start','review','return','close','reopen','cancel','create-work'] as const)test(`C23-5 ${action} requires an explicit valid reason before changing anything`,async()=>{
  const s=action==='start'||action==='create-work'?await assigned():action==='review'?await running():action==='return'||action==='close'?await reviewed():action==='reopen'?await closed():await registered();
  const fields=action==='assign'?{responsibleId:E.membership!.id,reviewerId:R.membership!.id}:action==='close'?{...closure}:action==='create-work'?{templateId:'review1-service',title:'Synthetic work',description:'Safe reason regression work.',dueDate:'2026-12-04',executorId:E.membership!.id,reviewerId:R.membership!.id,required:true}:{};
  const actor=action==='start'||action==='review'?E:action==='return'||action==='close'?R:M;
  const good=existing(s,action,{...fields,reason:'A separate explicit meaningful human decision.'}),before=JSON.stringify(s);
  for(const reason of [undefined,null,'',' \t\r\n ',42,false,{text:'not a string'}]){
    const command={...good,reason};if(reason===undefined)delete (command as {reason?:unknown}).reason;
    assert.throws(()=>validateIncidentCommand(command),{code:'INCIDENT_VALIDATION'});
    await assert.rejects(send(s,command as Exclude<IncidentCommand,{action:'read'}>,actor),{code:'INCIDENT_VALIDATION'});assert.equal(JSON.stringify(s),before);
  }
  const applied=await send(s,good,actor);assert.equal(applied.state.revision,s.revision+1);assert.equal(incident(applied.state).history.at(-1)!.reason,'A separate explicit meaningful human decision.');
});
