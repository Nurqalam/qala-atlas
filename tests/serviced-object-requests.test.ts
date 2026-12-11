import test from 'node:test';
import assert from 'node:assert/strict';
import { createCaspianState,accountDefinitions,CASPIAN_MODULES } from '../lib/caspian-seed.ts';
import { isServicedObject,getServicedObjectScopeId } from '../lib/serviced-object.ts';
import { applyRequestMutation,assertRequestsAppendOnly,canSubmitRequest,requestProjection,requestTeamResponse,validateStoredRequests } from '../lib/requests.ts';
import type { RequestKind,RequestMutation } from '../lib/request-contracts.ts';
import type { WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceMembership,WorkspaceSession } from '../lib/membership-contracts.ts';

const now='2026-12-08T10:00:00.000Z',workspaceId='ws_'+'c'.repeat(32);
const admin:WorkspaceSession={workspaceId,ownerId:'admin-principal',principalId:'admin-principal',email:'admin@synthetic.invalid',actor:'Учебный администратор',isOwner:true,membership:null};
function setup(){
  const state=createCaspianState(now);
  const sessions=Object.fromEntries(accountDefinitions.filter(definition=>!definition.admin).map(definition=>{
    const member:WorkspaceMembership={id:'member-'+definition.key,workspaceId,principalId:'principal-'+definition.key,email:definition.email,organizationId:definition.organizationId,role:definition.role,entityIds:[...definition.roots],modules:[...definition.modules],validFrom:'2026-01-01T00:00:00Z',validTo:null,revokedAt:null,version:1,createdBy:admin.principalId};
    return [definition.key,{...admin,isOwner:false,principalId:member.principalId,email:member.email,actor:definition.label,membership:member} satisfies WorkspaceSession];
  })) as Record<string,WorkspaceSession>;
  state.organizationAssignments=accountDefinitions.filter(definition=>definition.organizationId).map(definition=>({id:'assignment-'+definition.key,organizationId:definition.organizationId!,entityIds:[...definition.roots],modules:[...definition.modules],validFrom:'2026-01-01T00:00:00Z',validTo:null,revokedAt:null,version:1,source:'Явное учебное назначение',updatedAt:now,createdBy:admin.principalId,updatedBy:admin.principalId}));
  return {state,sessions,members:Object.values(sessions).map(session=>session.membership!)};
}
function submit(state:WorkspaceState,session:WorkspaceSession,entityId:string,kind:RequestKind='maintenance'){
  return applyRequestMutation(state,session,{action:'request.submit',version:0,input:{entityId,kind,title:'Учебное собственное обращение',text:'Проверить оборудование собственного отдельного здания.',applicantRelation:'representative',relationBasis:'Учебное представительство собственной организации'}},[],now).state;
}
test('C28 serviced-object classification includes four homes and two separate businesses, excludes technical node and parcels',()=>{
  const {state}=setup();
  for(const key of ['H1','H2','H3','H4','SHOP','OFFICE'])assert.equal(isServicedObject(state,'CS28-'+key),true,key);
  for(const id of ['CS28-UTILITY','CS28-DISTRICT','CS28-PLOT-OFFICE','HVAC-OFFICE-01','missing'])assert.equal(isServicedObject(state,id),false,id);
  assert.equal(getServicedObjectScopeId(state,'HVAC-OFFICE-01'),'CS28-OFFICE');assert.equal(getServicedObjectScopeId(state,'METER-SHOP-WATER'),'CS28-SHOP');assert.equal(getServicedObjectScopeId(state,'LIFT-H1-01'),'CS28-H1');assert.equal(getServicedObjectScopeId(state,'CS28-PLOT-OFFICE'),null);
});
test('C28 serviced-object ancestry rejects unknown IDs and terminates cycles without granting a scope',()=>{
  const {state}=setup(),base=state.entities.find(entity=>entity.id==='HVAC-OFFICE-01')!;
  state.entities.push({...base,id:'loop-A',parentId:'loop-B'},{...base,id:'loop-B',parentId:'loop-A'});
  assert.equal(getServicedObjectScopeId(state,'loop-A'),null);assert.equal(getServicedObjectScopeId(state,'missing'),null);
  state.entities.find(entity=>entity.id==='BUSINESS-OFFICE')!.parentId='CS28-SHOP';
  assert.equal(isServicedObject(state,'CS28-OFFICE'),false,'a profile of another object cannot classify this facility');
});
test('C28 standalone business classification never grants foreign or district request permission',()=>{
  const {state,sessions}=setup();
  assert.equal(canSubmitRequest(state,sessions.office,'CS28-OFFICE',now),true);assert.equal(canSubmitRequest(state,sessions.shop,'CS28-SHOP',now),true);
  for(const [actor,object] of [[sessions.office,'CS28-SHOP'],[sessions.shop,'CS28-OFFICE'],[sessions.ksk,'CS28-OFFICE'],[sessions.office,'CS28-DISTRICT'],[admin,'CS28-UTILITY']] as const){assert.equal(canSubmitRequest(state,actor,object,now),false);assert.throws(()=>submit(state,actor,object),{code:'REQUEST_ACCESS'});}
  const archived=structuredClone(state);archived.entities.find(entity=>entity.id==='CS28-OFFICE')!.status='archived';assert.equal(canSubmitRequest(archived,sessions.office,'CS28-OFFICE',now),false);
  const revoked={...sessions.office,membership:{...sessions.office.membership!,revokedAt:now}};assert.equal(canSubmitRequest(state,revoked,'CS28-OFFICE',now),false);
});
for(const kind of ['general','maintenance'] as const)test(`C28 own office ${kind} request uses normal identity, append-only history and no housing rule snapshot`,()=>{
  const {state,sessions}=setup(),before=structuredClone(state),next=submit(state,sessions.office,'CS28-OFFICE',kind),request=next.requests!.at(-1)!;
  assert.deepEqual(state,before);validateStoredRequests(next);assertRequestsAppendOnly(state,next);assert.equal(request.entityId,'CS28-OFFICE');assert.equal(request.applicantPrincipalId,sessions.office.principalId);assert.equal(request.applicantId,sessions.office.membership!.id);assert.equal(request.ruleSnapshot,null);assert.equal(request.status,'submitted');assert.equal(request.version,1);assert.equal(request.history[0].kind,'submitted');
  assert.equal(requestProjection(next,sessions.office,now).length,1);assert.equal(requestProjection(next,sessions.shop,now).length,0);assert.equal(requestProjection(next,sessions.ksk,now).length,0);assert.equal(requestProjection(next,admin,now).length,1);
});
for(const kind of ['protocol_copy','financial_documents'] as const)test(`C28 ${kind} housing workflow stays available for homes and is rejected for separate businesses`,()=>{
  const {state,sessions}=setup();
  for(const [session,id] of [[sessions.office,'CS28-OFFICE'],[sessions.shop,'CS28-SHOP']] as const)assert.throws(()=>submit(state,session,id,kind),{code:'REQUEST_VALIDATION'});
  const residential=submit(state,sessions.resident,'CS28-H2',kind).requests!.at(-1)!;assert.equal(residential.kind,kind);assert.ok(residential.ruleSnapshot);assert.equal(residential.ruleSnapshot!.calculation,'manual');
});
test('C28 office handler roster and real request transitions retain independent membership and organization guards',()=>{
  const fixture=setup(),{sessions}=fixture,tenantMember:WorkspaceMembership={...sessions.office.membership!,id:'member-office-tenant',principalId:'office-tenant',email:'office-tenant@synthetic.invalid',organizationId:null,role:'resident',modules:[...CASPIAN_MODULES]},tenant:WorkspaceSession={...admin,isOwner:false,principalId:tenantMember.principalId,email:tenantMember.email,actor:'Учебный арендатор офиса',membership:tenantMember},members=[...fixture.members,tenantMember];
  let state=submit(fixture.state,tenant,'CS28-OFFICE');const roster=requestTeamResponse(state,admin,'CS28-OFFICE',members,now).participants;
  assert.deepEqual(new Set(roster.map(member=>member.id)),new Set(['owner',sessions.office.membership!.id]));
  const apply=(mutation:RequestMutation,actor=admin)=>{const previous=state;state=applyRequestMutation(state,actor,mutation,members,now).state;validateStoredRequests(state);assertRequestsAppendOnly(previous,state);};
  let record=state.requests!.at(-1)!;
  assert.throws(()=>applyRequestMutation(state,admin,{action:'request.assign',id:record.id,version:record.version,assigneeId:sessions.shop.membership!.id,dueDate:'2026-12-15',deadlineBasis:'Учебный срок',reason:'Нельзя назначить соседнее юрлицо'},members,now),{code:'REQUEST_VALIDATION'});
  apply({action:'request.assign',id:record.id,version:record.version,assigneeId:sessions.office.membership!.id,dueDate:'2026-12-15',deadlineBasis:'Внутренний учебный срок собственной организации',reason:'Собственная техническая служба офиса'});
  record=state.requests!.at(-1)!;assert.equal(record.assigneeOrganizationId,'ORG-OFFICE');
  for(const [action,actor,text] of [['request.info',sessions.office,'Уточните помещение'],['request.supplement',tenant,'Собственная вентиляционная установка'],['request.respond',sessions.office,'Назначен осмотр и собственная работа'],['request.close',tenant,'Учебный ответ получен']] as const){record=state.requests!.at(-1)!;apply({action,id:record.id,version:record.version,text},actor);}
  record=state.requests!.at(-1)!;assert.equal(record.status,'closed');assert.deepEqual(record.history.map(entry=>entry.kind),['submitted','assigned','info_requested','supplemented','responded','closed']);assert.equal(requestProjection(state,sessions.shop,now).length,0);
});
