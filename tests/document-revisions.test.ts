import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import type { DocumentRecord, SectionKey, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';
import { applyMandateMutation } from '../lib/mandates.ts';
import { applyMutation } from '../lib/domain.ts';
import { assertDocumentsAppendOnly, buildDocumentRevision, buildFirstDocumentRevision, documentAncestors, prepareDocumentRevision, validateStoredDocuments } from '../lib/document-revisions.ts';
import { authorizeDocumentRevision, canReadDocument, documentRevisionPermissions, filterWorkspace } from '../lib/workspace-policy.ts';
import { buildRecordExport } from '../lib/record-export.ts';

const NOW='2026-12-04T10:00:00.000Z',SPACE='ws_'+'a'.repeat(32);
const OWNER:WorkspaceSession={principalId:'owner-principal',ownerId:'owner-principal',actor:'Владелец',email:'owner@example.test',workspaceId:SPACE,isOwner:true,membership:null};
const modules:SectionKey[]=['overview','documents','works','history','utilities'];
function member(id='member-a',organizationId='org-manager'):WorkspaceSession{
  return {...OWNER,principalId:'same-human',email:'same@example.test',actor:'same@example.test',isOwner:false,membership:{id,workspaceId:SPACE,principalId:'same-human',email:'same@example.test',organizationId,role:'manager',entityIds:['building-18'],modules:[...modules],validFrom:'2020-01-01T00:00:00.000Z',validTo:null,revokedAt:null,version:1,createdBy:OWNER.principalId}};
}
const A=member(),B=member('member-b','org-lift');
function fixture():WorkspaceState{
  const state=createSeedState();
  state.organizationAssignments=['org-manager','org-lift'].map(organizationId=>({id:'assignment-'+organizationId,organizationId,entityIds:['building-18','building-19'],modules:[...modules],validFrom:'2020-01-01T00:00:00.000Z',validTo:null,source:'Синтетическое назначение',revokedAt:null,version:1,updatedAt:NOW,createdBy:OWNER.principalId,updatedBy:OWNER.principalId}));
  state.documents.push({id:'original-18',entityId:'building-18',title:'Original',category:'Материал',filename:'old.txt',uploadedAt:'2025-01-01',validUntil:null,visibility:'staff',dataClass:'operational',source:'Синтетический original',fileKey:'isolated/old-original',mime:'text/plain',size:12,version:3,demo:false});
  return state;
}
const doc=(state:WorkspaceState,id='original-18')=>state.documents.find(item=>item.id===id)!;
function append(state:WorkspaceState,parent=doc(state),id='revision-2'):DocumentRecord{
  const next=buildDocumentRevision(state,parent,{id,fileKey:'isolated/'+id,filename:id+'.txt',mime:'text/plain',size:20,sha256:'a'.repeat(64)},A,'Уточнены исходные сведения',NOW);state.documents.push(next);return next;
}
function privateFixture():WorkspaceState{
  const state=fixture();
  return applyMandateMutation(state,A,{action:'mandate.create',version:0,clientSubmissionId:crypto.randomUUID(),input:{subjectId:A.membership!.id,organizationId:'org-manager',houseIds:['building-18'],functionKind:'representative',basisKind:'power_of_attorney',basisDetails:'Личное основание представителя А',basisDate:'2026-12-04',validFrom:'2026-12-04',validTo:'2027-01-04',scope:'Сведения указанного дома',restrictions:'Без расширения технических прав',documentIds:['original-18'],multiHouseBasis:'',delegationBasis:'',actingReason:'',actingCouncilBasis:'',parentPowerEndsOn:null}},A.membership,NOW).state;
}

test('legacy original without SHA or revision is accepted without backfill or mutation',()=>{
  const state=fixture(),before=structuredClone(state);validateStoredDocuments(state);assert.deepEqual(state,before);assert.equal(doc(state).sha256,undefined);assert.equal(doc(state).revision,undefined);
});
test('separate revision IDs and keys form a chain while metadata version stays independent',()=>{
  const state=fixture(),old=structuredClone(doc(state)),second=append(state),third=append(state,second,'revision-3');
  validateStoredDocuments(state);assert.deepEqual(doc(state),old);assert.equal(second.version,1);assert.equal(second.revision!.number,2);assert.equal(third.revision!.number,3);assert.equal(third.revision!.parentId,second.id);assert.notEqual(third.fileKey,second.fileKey);
  assert.deepEqual(documentAncestors(state,third).map(item=>item.id),['revision-3','revision-2','original-18']);
});
test('expected current head and its metadata version both participate in append conflicts',()=>{
  const state=fixture(),second=append(state);second.version=4;
  assert.throws(()=>prepareDocumentRevision(state,'original-18','original-18',3),{status:409,code:'CONFLICT'});
  assert.throws(()=>prepareDocumentRevision(state,'original-18',second.id,1),{status:409,code:'CONFLICT'});
  const prepared=prepareDocumentRevision(state,'original-18',second.id,4);assert.equal(prepared.head,second);assert.equal(prepared.number,3);
});
test('first uploaded original receives trusted revision actor and preserves server SHA',()=>{
  const state=fixture(),raw={...doc(state),id:'new-root',version:1,sha256:'b'.repeat(64),fileKey:'isolated/new-root',uploadedAt:NOW};
  const root=buildFirstDocumentRevision(state,raw,A);state.documents.push(root);validateStoredDocuments(state);
  assert.equal(root.revision!.number,1);assert.equal(root.revision!.familyId,root.id);assert.equal(root.revision!.parentId,null);assert.equal(root.revision!.createdByMembershipId,A.membership!.id);assert.equal(root.sha256,raw.sha256);assert.equal(raw.revision,undefined);
});
test('stored validation rejects missing parent, fork, wrong number and conflicting family context',()=>{
  for(const change of [(s:WorkspaceState)=>{doc(s,'revision-2').revision!.parentId='absent';},(s:WorkspaceState)=>{append(s,doc(s),'fork');},(s:WorkspaceState)=>{doc(s,'revision-2').revision!.number=9;},(s:WorkspaceState)=>{doc(s,'revision-2').entityId='building-19';},(s:WorkspaceState)=>{doc(s,'revision-2').visibility='public';},(s:WorkspaceState)=>{doc(s,'revision-2').revision!.familyId='other-root';}]){
    const state=fixture();append(state);change(state);assert.throws(()=>validateStoredDocuments(state),{status:503,code:'DOCUMENT_STORAGE'});
  }
});
test('cycle traversal terminates and malformed hash or reused original key is rejected',()=>{
  const state=fixture(),second=append(state);second.revision!.parentId=second.id;assert.throws(()=>documentAncestors(state,second),{code:'DOCUMENT_STORAGE'});
  second.revision!.parentId='original-18';second.sha256='md5-is-not-sha256';assert.throws(()=>validateStoredDocuments(state),{code:'DOCUMENT_STORAGE'});
  second.sha256='a'.repeat(64);second.fileKey=doc(state).fileKey;assert.throws(()=>validateStoredDocuments(state),{code:'DOCUMENT_STORAGE'});
});
test('original identity, bytes metadata and lineage are immutable while explicit links can change',()=>{
  const before=fixture(),linked=structuredClone(before);doc(linked).linkedRecordIds=['building-18'];doc(linked).version++;assert.doesNotThrow(()=>assertDocumentsAppendOnly(before,linked));
  for(const patch of [{fileKey:'replacement-key'},{filename:'replacement.txt'},{size:99},{uploadedAt:NOW},{sha256:'a'.repeat(64)},{visibility:'public' as const}]){const next=structuredClone(before);Object.assign(doc(next),patch);assert.throws(()=>assertDocumentsAppendOnly(before,next),{code:'DOCUMENT_IMMUTABLE'});}
  const next=structuredClone(before);next.documents=next.documents.filter(item=>item.id!=='original-18');assert.throws(()=>assertDocumentsAppendOnly(before,next),{code:'DOCUMENT_IMMUTABLE'});
});
test('revision can keep identical bytes deliberately without aliasing IDs or keys',()=>{
  const state=fixture(),second=append(state),third=append(state,second,'revision-3');assert.equal(second.sha256,third.sha256);assert.notEqual(second.id,third.id);assert.notEqual(second.fileKey,third.fileKey);validateStoredDocuments(state);
});
test('private mandate anchors prevent A/B creation and reading bypass without changing old original access',()=>{
  const state=privateFixture(),original=doc(state);assert.equal(canReadDocument(state,B,original,NOW),true);assert.doesNotThrow(()=>authorizeDocumentRevision(state,A,original,NOW));assert.throws(()=>authorizeDocumentRevision(state,B,original,NOW),{status:404});
  const child=append(state);assert.equal(canReadDocument(state,A,child,NOW),true);assert.equal(canReadDocument(state,B,child,NOW),false);assert.equal(canReadDocument(state,OWNER,child,NOW),true);validateStoredDocuments(state);
});
test('saved private anchors remain effective if current ancestor backlinks are later removed',()=>{
  const state=privateFixture(),child=append(state);state.mandates![0].documentIds=[];for(const entry of state.mandates![0].history)if(entry.snapshot)entry.snapshot.documentIds=[];
  assert.equal(canReadDocument(state,B,child,NOW),false);assert.ok(child.revision!.accessAnchors!.some(anchor=>anchor.kind==='mandate'));
  state.mandates=[];assert.equal(canReadDocument(state,A,child,NOW),false);assert.throws(()=>validateStoredDocuments(state),{code:'DOCUMENT_STORAGE'});
});
test('current scope and membership revocation still deny every descendant',()=>{
  const state=fixture(),child=append(state),narrowed=structuredClone(A),revoked=structuredClone(A);narrowed.membership!.entityIds=['building-19'];revoked.membership!.revokedAt=NOW;
  assert.equal(canReadDocument(state,narrowed,child,NOW),false);assert.equal(canReadDocument(state,revoked,child,NOW),false);assert.throws(()=>authorizeDocumentRevision(state,revoked,child,NOW),{status:404});
});
test('workspace projection hides command receipts, storage actor IDs, anchors and hidden revision audit',()=>{
  const state=privateFixture(),child=append(state);state.documentCommands=[{id:'operation-1',entityId:child.entityId,documentId:child.id,sourceDocumentId:'original-18',principalId:A.principalId,membershipId:A.membership!.id,payloadSha256:'c'.repeat(64),expectedHeadId:'original-18',expectedVersion:3,at:NOW}];
  state.audit.push({id:'revision-audit',entityId:child.entityId,action:'document.revision',description:'Добавлена редакция документа.',actor:A.actor,at:NOW,current:{documentId:child.id}});
  const visible=filterWorkspace(state,A),hidden=filterWorkspace(state,B);assert.equal(visible.documentCommands,undefined);assert.equal(filterWorkspace(state,OWNER).documentCommands,undefined);
  const projected=doc(visible,child.id);assert.equal(projected.fileKey,null);assert.equal(projected.revision!.createdByPrincipalId,undefined);assert.equal(projected.revision!.createdByMembershipId,undefined);assert.equal(projected.revision!.accessAnchors,undefined);assert.equal(projected.revision!.createdBy,'Участник рабочего пространства');assert.equal(projected.sha256,child.sha256);
  assert.equal(hidden.documents.some(item=>item.id===child.id),false);assert.equal(hidden.audit.some(item=>item.id==='revision-audit'),false);assert.equal(JSON.stringify(hidden).includes(child.sha256!),false);
});
test('durable command receipts must point at one accepted result and remain append-only',()=>{
  const state=fixture(),child=append(state);state.documentCommands=[{id:'command-1',entityId:child.entityId,documentId:child.id,sourceDocumentId:'original-18',principalId:A.principalId,membershipId:A.membership!.id,payloadSha256:'c'.repeat(64),expectedHeadId:'original-18',expectedVersion:3,at:NOW}];validateStoredDocuments(state);
  const before=structuredClone(state);state.documentCommands[0].payloadSha256='d'.repeat(64);assert.throws(()=>assertDocumentsAppendOnly(before,state),{code:'DOCUMENT_COMMAND_IMMUTABLE'});
  state.documentCommands=[{...before.documentCommands![0],documentId:'missing'}];assert.throws(()=>validateStoredDocuments(state),{code:'DOCUMENT_STORAGE'});
});
test('append permissions explain unsupported originals without returning head IDs or hidden counts',()=>{
  const state=fixture();state.documents.push({...doc(state),id:'external',fileKey:null},{...doc(state),id:'demo',demo:true},{...doc(state),id:'bank',bankStatementId:'bank-1',visibility:'staff'});
  const permissions=documentRevisionPermissions(state,OWNER,NOW);assert.equal(permissions['original-18'].append,true);assert.equal(permissions.external.append,false);assert.match(permissions.external.reason!,/нет локального оригинала/);assert.equal(permissions.demo.append,false);
  append(state);const stale=documentRevisionPermissions(state,OWNER,NOW)['original-18'];assert.equal(stale.append,false);assert.deepEqual(Object.keys(stale).sort(),['append','reason']);
});
test('client domain commands cannot inject SHA or revision lineage into document.add',()=>{
  const state=fixture(),{id:_id,version:_version,uploadedAt:_uploadedAt,...input}=doc(state);void _id;void _version;void _uploadedAt;
  for(const injected of [{...input,sha256:'a'.repeat(64)},{...input,revision:{number:1,familyId:'forged'}}])assert.throws(()=>applyMutation(state,{action:'document.add',document:injected},OWNER.actor),{code:'VALIDATION'});
});
test('revision reason is mandatory and bounded rather than inferred from the new filename',()=>{
  const state=fixture();for(const reason of ['','  ','ab','x'.repeat(1001)])assert.throws(()=>buildDocumentRevision(state,doc(state),{id:'new',fileKey:'new/key',filename:'new.txt',mime:'text/plain',size:2,sha256:'a'.repeat(64)},A,reason,NOW),{code:'DOCUMENT_REASON'});
});
test('PDF or image preview metadata never carries into a plain-text child revision',()=>{
  const state=fixture(),original=doc(state);original.mime='application/pdf';original.previewKind='pdf';const child=append(state);
  assert.equal(child.mime,'text/plain');assert.equal(child.previewKind,undefined);assert.equal(original.previewKind,'pdf');validateStoredDocuments(state);
  child.previewKind='pdf';assert.throws(()=>validateStoredDocuments(state),{code:'DOCUMENT_STORAGE'});
});
test('bounded multiline reasons survive unchanged but forged organization and malformed dates do not',()=>{
  const state=fixture(),reason='Уточнён состав\nДобавлена строка\r\n\tПроверено по исходному файлу';
  const child=buildDocumentRevision(state,doc(state),{id:'multiline',fileKey:'isolated/multiline',filename:'multiline.txt',mime:'text/plain',size:3,sha256:'a'.repeat(64)},A,reason,NOW);state.documents.push(child);validateStoredDocuments(state);assert.equal(child.revision!.reason,reason);
  child.revision!.createdByOrganizationId='building-18';assert.throws(()=>validateStoredDocuments(state),{code:'DOCUMENT_STORAGE'});child.revision!.createdByOrganizationId='org-manager';child.uploadedAt='2026-99-99';assert.throws(()=>validateStoredDocuments(state),{code:'DOCUMENT_STORAGE'});
});
test('addressable document export includes only permitted own revision metadata and SHA',()=>{
  const state=privateFixture(),child=append(state),projected=filterWorkspace(state,A),exported=buildRecordExport(projected,child.id,{workspaceId:SPACE,membershipId:A.membership!.id});
  assert.equal(exported.root.data.sha256,child.sha256);assert.deepEqual(exported.root.data.revision,{familyId:'original-18',parentId:'original-18',number:2,reason:'Уточнены исходные сведения',createdBy:'Участник рабочего пространства'});
  for(const field of ['fileKey','createdByPrincipalId','createdByMembershipId','accessAnchors','documentCommands'])assert.equal(JSON.stringify(exported).includes('"'+field+'"'),false);
  const hidden=filterWorkspace(state,B);assert.throws(()=>buildRecordExport(hidden,child.id,{workspaceId:SPACE,membershipId:B.membership!.id}),{code:'NOT_FOUND'});
});
test('a durable 0.26 receipt prevents a new original being disguised as legacy by stripping lineage',()=>{
  const state=fixture(),child=append(state);state.documentCommands=[{id:'command-1',entityId:child.entityId,documentId:child.id,sourceDocumentId:'original-18',principalId:A.principalId,membershipId:A.membership!.id,payloadSha256:'c'.repeat(64),expectedHeadId:'original-18',expectedVersion:3,at:NOW}];
  validateStoredDocuments(state);delete child.sha256;delete child.revision;assert.throws(()=>validateStoredDocuments(state),{code:'DOCUMENT_STORAGE'});
});
test('a new revision cannot bypass personal-upload policy or silently classify a legacy original',()=>{
  const state=fixture(),original=doc(state);original.dataClass='personal';assert.throws(()=>authorizeDocumentRevision(state,OWNER,original,NOW),{code:'PERSONAL_DATA_DISABLED'});assert.equal(documentRevisionPermissions(state,OWNER,NOW)[original.id].append,false);
  delete original.dataClass;const before=structuredClone(original);assert.throws(()=>authorizeDocumentRevision(state,OWNER,original,NOW),{code:'DATA_CLASS_REQUIRED'});assert.deepEqual(original,before);assert.match(documentRevisionPermissions(state,OWNER,NOW)[original.id].reason!,/отдельный документ/);
});
test('multiline legacy provenance and new human text remain readable through a separate revision',()=>{
  const state=fixture(),legacy=doc(state);legacy.source='Источник по договору\nВторая строка\r\n\tПриложение';legacy.title='Название\nдокумента';legacy.category='Категория\tматериала';
  const actor={...A,actor:'Доверенное\nимя участника'};
  const child=buildDocumentRevision(state,legacy,{id:'multiline-fields',fileKey:'isolated/multiline-fields',filename:'multiline-fields.txt',mime:'text/plain',size:3,sha256:'a'.repeat(64)},actor,'Проверено по источнику',NOW);state.documents.push(child);
  validateStoredDocuments(state);assert.equal(child.source,legacy.source);assert.equal(child.title,legacy.title);assert.equal(child.category,legacy.category);assert.equal(child.revision!.createdBy,actor.actor);
  const first=buildFirstDocumentRevision(state,{...legacy,id:'new-multiline-root',fileKey:'isolated/new-multiline-root',sha256:'b'.repeat(64),uploadedAt:NOW},actor);state.documents.push(first);validateStoredDocuments(state);
});
test('NUL and excessive human text are rejected without relaxing identifiers, MIME or filenames',()=>{
  for(const field of ['title','category','source'] as const){const state=fixture(),child=append(state);child[field]+='\0';assert.throws(()=>validateStoredDocuments(state),{code:'DOCUMENT_STORAGE'});}
  const state=fixture(),child=append(state);child.revision!.createdBy+='\0';assert.throws(()=>validateStoredDocuments(state),{code:'DOCUMENT_STORAGE'});child.revision!.createdBy=A.actor;
  child.source='x'.repeat(1001);assert.throws(()=>validateStoredDocuments(state),{code:'DOCUMENT_STORAGE'});child.source='Источник';child.filename='unsafe\nname.txt';assert.throws(()=>validateStoredDocuments(state),{code:'DOCUMENT_STORAGE'});child.filename='safe.txt';child.mime='text/\nplain';assert.throws(()=>validateStoredDocuments(state),{code:'DOCUMENT_STORAGE'});
});
