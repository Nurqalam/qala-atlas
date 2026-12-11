import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import { applyMediaMutation, publicationPermissions } from '../lib/publications.ts';
import { applyGovernanceMutation, governanceMeta } from '../lib/governance.ts';
import { filterWorkspace } from '../lib/workspace-policy.ts';
import { buildRecordExport, createExportRecordIndex, recordExportCsv } from '../lib/record-export.ts';
import { documentBacklinks, documentsForRecord } from '../lib/document-links.ts';
import { publicationDraft } from '../lib/publication-form.ts';
import type { DocumentRecord, SectionKey, ViewRole, WorkspaceState } from '../lib/contracts.ts';
import type { GovernanceInstructionInput, GovernanceMeetingInput, GovernanceMutation } from '../lib/governance-contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';
import type { PublicationInput } from '../lib/media-contracts.ts';

const NOW='2026-11-30T12:00:00.000Z',workspaceId='ws_'+'8'.repeat(32);
const OPTIONS={workspaceId,exportedAt:NOW};
const modules:SectionKey[]=['overview','technical','utilities','condition','facade','finance','works','documents','relations','history'];
const OWNER:WorkspaceSession={principalId:'principal-secret-owner',ownerId:'principal-secret-owner',email:'owner@example.test',actor:'Владелец',workspaceId,isOwner:true,membership:null};
function member(name:string,role:ViewRole='manager',organizationId='org-manager'):WorkspaceSession {
  const membership={id:'member-'+name,workspaceId,principalId:'principal-secret-'+name,email:name+'@example.test',organizationId,role,entityIds:['building-18'],modules:[...modules],validFrom:'2020-01-01T00:00:00Z',validTo:'2099-01-01T00:00:00Z',revokedAt:null,version:1,createdBy:OWNER.principalId};
  return {...OWNER,principalId:membership.principalId,email:membership.email,actor:name,isOwner:false,membership};
}
const MANAGER=member('manager'),WORKER=member('worker','lift'),RESIDENT=member('resident','resident'),PUBLIC=member('public','public'),OTHER=member('other','manager','org-lift');
const MEMBERS=[MANAGER,WORKER,OTHER].map(session=>session.membership!);
function document(id:string,visibility:DocumentRecord['visibility']='members',entityId='building-18',mime='application/pdf'):DocumentRecord {
  return {id,entityId,title:id,category:mime.startsWith('image/')?'Фотография':'Документ',filename:id+(mime==='image/png'?'.png':'.pdf'),uploadedAt:NOW,validUntil:null,visibility,source:'Исходный файл',fileKey:'bucket-private/'+id,mime,size:512,version:1};
}
function base():WorkspaceState {
  const state=createSeedState();state.entities.find(entity=>entity.id==='building-18')!.visibility='public';
  state.organizationAssignments=['org-manager','org-lift'].map(organizationId=>({id:'assignment-'+organizationId,organizationId,entityIds:['building-18'],modules:[...modules],validFrom:'2020-01-01T00:00:00Z',validTo:'2099-01-01T00:00:00Z',source:'Договор',revokedAt:null,version:1,updatedAt:NOW,createdBy:'Владелец',updatedBy:'Владелец'}));
  state.documents=[document('photo-common','members','building-18','image/png'),document('evidence-staff-only','staff'),document('protocol-common'),document('file-foreign-house','members','building-19','image/png')];
  return state;
}
function governance(state:WorkspaceState,mutation:GovernanceMutation,session=MANAGER):WorkspaceState {return applyGovernanceMutation(state,session,mutation,MEMBERS,NOW).state;}
const publicationInput:PublicationInput={entityId:'building-18',title:'Результаты осмотра двора',summary:'Выполненные работы и материалы',body:'Осмотр завершён. Материалы доступны в карточке.',coverDocumentId:'photo-common',documentIds:['photo-common','evidence-staff-only'],visibility:'members',source:'Акт осмотра'};
const meetingInput:GovernanceMeetingInput={entityId:'building-18',title:'Собрание по плану работ',initiator:'management',initiatorName:'Управляющая организация',basis:'Договор управления',format:'in_person',scheduledAt:'2026-11-29T18:00:00+05:00',votingEndsAt:null,location:'Двор дома',agenda:'План работ',noticeDate:'2026-11-23',noticeMethod:'Информационный стенд',noticeDocumentIds:['photo-common'],protocolDocumentId:'protocol-common',protocolNumber:'12',protocolDate:'2026-11-29',chair:'Председатель',secretary:'Секретарь',decisions:'Утвердить план работ',publicationNote:'Копия протокола в кабинете'};
const instructionInput:GovernanceInstructionInput={entityId:'building-18',title:'Подготовить результаты осмотра',kind:'internal',description:'Проверить двор',expectedResult:'Отчёт с фотографиями',assigneeId:WORKER.membership!.id,dueDate:'2026-11-30',reviewDueDate:'2026-12-02',remindDays:1,basis:'План работ',documentIds:['evidence-staff-only'],meetingId:null,workId:'work-roof-18',authorityName:'',authorityNumber:'',authorityDate:null,authorityDueDate:null};

function scenario() {
  let state=base();
  state=applyMediaMutation(state,OWNER,{action:'publication.save',version:0,publication:{...publicationInput,title:'PRIVATE_DRAFT_TITLE',body:'PRIVATE_DRAFT_BODY'}},NOW);
  const privatePublication=state.publications!.at(-1)!.id;
  state=applyMediaMutation(state,MANAGER,{action:'publication.save',version:0,publication:publicationInput},NOW);
  const publication=state.publications!.at(-1)!.id;
  state=applyMediaMutation(state,MANAGER,{action:'publication.status',id:publication,version:1,status:'published',reason:'Материал проверен'},NOW);
  state=governance(state,{action:'governance.meeting.save',version:0,input:{...meetingInput,title:'PRIVATE_MEETING_TITLE',agenda:'PRIVATE_MEETING_AGENDA'}});
  const privateMeeting=state.governanceMeetings!.at(-1)!.id;
  state=governance(state,{action:'governance.meeting.save',version:0,input:meetingInput});
  const meeting=state.governanceMeetings!.at(-1)!.id;
  state=governance(state,{action:'governance.meeting.announce',id:meeting,version:1});
  state=governance(state,{action:'governance.meeting.record',id:meeting,version:2});
  state=governance(state,{action:'governance.instruction.save',version:0,input:{...instructionInput,title:'PRIVATE_INSTRUCTION_TITLE',description:'PRIVATE_INSTRUCTION_DESCRIPTION'}});
  const privateInstruction=state.governanceInstructions!.at(-1)!.id;
  state=governance(state,{action:'governance.instruction.save',version:0,input:{...instructionInput,meetingId:meeting}});
  const instruction=state.governanceInstructions!.at(-1)!.id;
  state=governance(state,{action:'governance.instruction.issue',id:instruction,version:1});
  state=governance(state,{action:'governance.instruction.respond',id:instruction,version:2,text:'Осмотр выполнен',documentIds:['photo-common','evidence-staff-only']},WORKER);
  const notice=governanceMeta(state,MANAGER,NOW).inbox.items.find(item=>item.instructionId===instruction)!;
  state=governance(state,{action:'governance.inbox.read',id:notice.id,read:true});
  state.workEvents=[{id:'private-work-event',workId:'work-roof-18',entityId:'building-18',kind:'assigned',recipientIds:['private-event-recipient'],at:NOW,workVersion:1}];
  state.inboxReceipts=[{id:'private-work-receipt',entityId:'building-18',participantId:'private-work-reader',notificationId:'private-event',readAt:NOW}];
  state=applyMediaMutation(state,OWNER,{action:'document.links',id:'photo-common',version:1,linkedRecordIds:[privatePublication,publication,privateMeeting,meeting,privateInstruction,instruction,'building-19'],reason:'Материалы процесса'},NOW);
  state.audit.push({id:'private-publication-audit',entityId:'building-18',action:'publication.save',description:'PRIVATE_AUDIT_DESCRIPTION',actor:'Владелец',at:NOW,current:{id:privatePublication,body:'PRIVATE_AUDIT_SNAPSHOT'}});
  return {state,publication,privatePublication,meeting,privateMeeting,instruction,privateInstruction};
}

test('authorized projection and addressed exports preserve the publication → documents → meeting → instruction graph',()=>{
  const {state,publication,meeting,instruction}=scenario(),before=structuredClone(state),projected=filterWorkspace(state,MANAGER);
  const index=createExportRecordIndex(projected,OPTIONS),article=buildRecordExport(projected,publication,{...OPTIONS,scope:'subtree'}),order=buildRecordExport(projected,instruction,{...OPTIONS,scope:'subtree'}),assembly=buildRecordExport(projected,meeting,{...OPTIONS,scope:'subtree'});
  assert.equal(article.root.kind,'publication');assert.equal(article.root.version,2);assert.equal(order.root.kind,'governanceInstruction');assert.equal(order.root.version,3);assert.equal(assembly.root.kind,'governanceMeeting');assert.equal(assembly.root.version,3);
  assert.ok(article.root.links.some(link=>link.id==='photo-common'));assert.ok(index.get('photo-common')!.links.some(link=>link.id===publication));
  assert.ok(order.root.links.some(link=>link.id===meeting));assert.ok(index.get(meeting)!.links.some(link=>link.id===instruction));
  assert.ok(order.root.links.some(link=>link.id==='work-roof-18'));assert.ok(index.get('work-roof-18')!.links.some(link=>link.id===instruction));
  assert.ok(assembly.root.links.some(link=>link.id==='protocol-common'));assert.ok(index.get('protocol-common')!.links.some(link=>link.id===meeting));
  for(const payload of [article,order,assembly]) {assert.equal(payload.workspaceRevision,state.revision);assert.equal(payload.binaryFilesIncluded,false);assert.ok(payload.records.every(record=>record.id===payload.rootId||record.kind==='document'));}
  assert.ok(documentBacklinks(projected,'photo-common').some(link=>link.id===publication));assert.ok(documentBacklinks(projected,'photo-common').some(link=>link.id===instruction));assert.ok(documentBacklinks(projected,'protocol-common').some(link=>link.id===meeting));
  assert.ok(documentsForRecord(projected,instruction).some(document=>document.id==='photo-common'));
  assert.deepEqual(state,before);
});

test('resident addressed exports and backlinks omit private drafts, staff evidence and their audit events',()=>{
  const {state,publication,privatePublication,meeting,privateMeeting,instruction,privateInstruction}=scenario(),projected=filterWorkspace(state,RESIDENT);
  const payload=buildRecordExport(projected,'building-18',{...OPTIONS,scope:'subtree'}),serialized=JSON.stringify(payload),csv=recordExportCsv(payload);
  assert.equal(projected.publications!.length,1);assert.equal(projected.publications![0].id,publication);assert.deepEqual(projected.publications![0].documentIds,['photo-common']);
  assert.deepEqual(projected.governanceMeetings!.map(item=>item.id),[meeting]);assert.deepEqual(projected.governanceInstructions,[]);
  for(const hidden of [privatePublication,privateMeeting,instruction,privateInstruction,'evidence-staff-only','file-foreign-house','private-publication-audit','not-existing-record']) assert.throws(()=>buildRecordExport(projected,hidden,OPTIONS),{code:'NOT_FOUND',message:'Запись не найдена.'});
  for(const marker of ['PRIVATE_DRAFT','PRIVATE_MEETING','PRIVATE_INSTRUCTION','PRIVATE_AUDIT',privatePublication,privateMeeting,instruction,privateInstruction,'evidence-staff-only','file-foreign-house']) {assert.ok(!serialized.includes(marker),marker);assert.ok(!csv.includes(marker),marker);}
  assert.deepEqual(new Set(projected.documents.find(document=>document.id==='photo-common')!.linkedRecordIds),new Set([publication,meeting]));
  assert.ok(documentBacklinks(projected,'photo-common').every(link=>![privatePublication,privateMeeting,instruction,privateInstruction].includes(link.id)));
  const publicProjection=filterWorkspace(state,PUBLIC);assert.deepEqual(publicProjection.publications,[]);assert.deepEqual(publicProjection.governanceMeetings,[]);assert.deepEqual(publicProjection.governanceInstructions,[]);
});

test('owner and staff projections strip private receipt/event collections and governance principal identifiers',()=>{
  const {state,publication,meeting,instruction}=scenario();
  assert.ok(state.governanceReceipts!.length);assert.ok(state.governanceInstructions!.some(item=>item.createdByPrincipalId));assert.ok(state.governanceInstructions!.some(item=>item.responses.some(response=>response.submittedByPrincipalId)));
  for(const session of [OWNER,MANAGER,WORKER,RESIDENT]) {
    const projected=filterWorkspace(state,session);
    for(const key of ['governanceReceipts','workEvents','inboxReceipts']) assert.equal(Object.hasOwn(projected,key),false,key);
    const governanceText=JSON.stringify({instructions:projected.governanceInstructions,meetings:projected.governanceMeetings});
    assert.ok(!governanceText.includes('principal-secret-'));assert.ok(!governanceText.includes('createdByPrincipalId'));assert.ok(!governanceText.includes('submittedByPrincipalId'));
    const payload=buildRecordExport(projected,'building-18',{...OPTIONS,scope:'subtree'}),serialized=JSON.stringify(payload);
    for(const marker of ['principal-secret-','bucket-private/','private-work-event','private-work-receipt','private-event-recipient','governanceReceipts','fileKey']) assert.ok(!serialized.includes(marker),marker);
    if(session.isOwner||session===MANAGER)for(const id of [publication,meeting,instruction]) assert.ok(payload.records.some(record=>record.id===id));
  }
});

test('crosscanonical document links cannot expand reader scope through a publication, meeting or instruction',()=>{
  const current=scenario();const state=applyMediaMutation(current.state,OWNER,{action:'document.links',id:'file-foreign-house',version:1,linkedRecordIds:['building-18',current.publication,current.meeting,current.instruction],reason:'Общий материал'},NOW);
  assert.ok(documentsForRecord(filterWorkspace(state,OWNER),current.publication).some(document=>document.id==='file-foreign-house'));
  for(const session of [MANAGER,RESIDENT]) {
    const projected=filterWorkspace(state,session),index=createExportRecordIndex(projected,OPTIONS);
    assert.equal(index.has('file-foreign-house'),false);assert.ok(!documentsForRecord(projected,current.publication).some(document=>document.id==='file-foreign-house'));
    assert.throws(()=>buildRecordExport(projected,'file-foreign-house',OPTIONS),{code:'NOT_FOUND'});
    const payload=buildRecordExport(projected,current.publication,{...OPTIONS,scope:'subtree'});assert.ok(!JSON.stringify(payload).includes('file-foreign-house'));
    assert.ok(index.get(current.publication)!.links.every(link=>link.id!=='file-foreign-house'));
  }
  assert.throws(()=>applyMediaMutation(state,MANAGER,{action:'document.links',id:'evidence-staff-only',version:1,linkedRecordIds:['building-19'],reason:'Перенос'},NOW),{code:'DOCUMENT_LINK_ACCESS'});
});

test('explicit permitted evidence joins work export without importing the canonical other house or its sibling records',()=>{
  const {state,instruction}=scenario();
  const linked=applyMediaMutation(state,OWNER,{action:'document.links',id:'file-foreign-house',version:1,linkedRecordIds:['work-roof-18'],reason:'Общий материал работы'},NOW);
  const ownerExport=buildRecordExport(filterWorkspace(linked,OWNER),'work-roof-18',{...OPTIONS,scope:'subtree'}),ownerIds=new Set(ownerExport.records.map(record=>record.id));
  assert.ok(ownerIds.has('file-foreign-house'));assert.ok(ownerIds.has(instruction));assert.ok(ownerIds.has('evidence-staff-only'));
  assert.ok(!ownerIds.has('building-19'));assert.ok(!ownerExport.records.some(record=>record.entityId==='building-19'&&record.id!=='file-foreign-house'));
  const managerExport=buildRecordExport(filterWorkspace(linked,MANAGER),'work-roof-18',{...OPTIONS,scope:'subtree'});
  assert.ok(!managerExport.records.some(record=>record.id==='file-foreign-house'));assert.ok(!JSON.stringify(managerExport).includes('file-foreign-house'));
});

test('losing document access redacts attachment IDs in exports and prevents destructive filtered publication edits',()=>{
  const {state,publication,meeting,instruction}=scenario(),narrowed={...MANAGER,membership:{...MANAGER.membership!,modules:modules.filter(section=>section!=='documents')}};
  const projected=filterWorkspace(state,narrowed),article=buildRecordExport(projected,publication,OPTIONS).root,order=buildRecordExport(projected,instruction,OPTIONS).root,assembly=buildRecordExport(projected,meeting,OPTIONS).root;
  assert.equal(article.data.coverDocumentId,null);assert.deepEqual(article.data.documentIds,[]);assert.deepEqual(order.data.documentIds,[]);assert.deepEqual(assembly.data.noticeDocumentIds,[]);assert.equal(assembly.data.protocolDocumentId,null);
  assert.ok((order.data.responses as Array<{documentIds:string[]}>).every(response=>response.documentIds.length===0));
  for(const exported of [article,order,assembly])assert.ok(exported.links.every(link=>link.kind!=='document'));
  const restored=applyMediaMutation(state,MANAGER,{action:'publication.status',id:publication,version:2,status:'draft',reason:'Уточнение материала'},NOW),filteredDraft=filterWorkspace(restored,narrowed).publications!.find(item=>item.id===publication)!;
  assert.equal(publicationPermissions(restored,narrowed)[publication].edit,false);
  assert.throws(()=>applyMediaMutation(restored,narrowed,{action:'publication.save',id:publication,version:3,publication:publicationDraft(filteredDraft)},NOW),{code:'PUBLICATION_DOCUMENT'});
  assert.deepEqual(restored.publications!.find(item=>item.id===publication)!.documentIds,['photo-common','evidence-staff-only']);
});

