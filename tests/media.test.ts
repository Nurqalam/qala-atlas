import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import { applyMediaMutation, projectMediaWorkspace, publicationPermissions, publicationCreateEntityIds } from '../lib/publications.ts';
import { filterWorkspace } from '../lib/workspace-policy.ts';
import { documentBacklinks, documentsForRecord } from '../lib/document-links.ts';
import { documentPreviewKind, verifiedPreviewKind, mediaDocumentUrl } from '../lib/document-preview.ts';
import { publicationDraft, reconcilePublicationDraft } from '../lib/publication-form.ts';
import { applyGovernanceMutation } from '../lib/governance.ts';
import type { PublicationInput } from '../lib/media-contracts.ts';
import type { DocumentRecord, ViewRole, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';

const now='2026-11-30T11:00:00.000Z',workspace='ws_'+'c'.repeat(32);
const owner:WorkspaceSession={principalId:'owner',email:'owner@example.test',actor:'Владелец',workspaceId:workspace,ownerId:'owner',isOwner:true,membership:null};
function member(role:ViewRole='manager',organizationId='org-manager',roots=['building-18']):WorkspaceSession {return {...owner,principalId:role+'-'+organizationId,isOwner:false,actor:'Сотрудник',membership:{id:'membership-'+role+'-'+organizationId,workspaceId:workspace,principalId:role+'-'+organizationId,email:role+'@example.test',organizationId,role,entityIds:roots,modules:['overview','documents','works','utilities','history'],validFrom:'2020-01-01T00:00:00.000Z',validTo:null,revokedAt:null,version:1,createdBy:'owner'}};}
function doc(id:string,entityId='building-18',visibility:DocumentRecord['visibility']='staff'):DocumentRecord {return {id,entityId,title:id,category:'Фотография',filename:id+'.png',uploadedAt:now,validUntil:null,visibility,source:'Загруженный снимок',fileKey:'test/'+id,mime:'image/png',size:512,version:1,previewKind:'image'};}
function fixture():WorkspaceState {const state=createSeedState();state.entities.find(entity=>entity.id==='building-18')!.visibility='public';state.documents=[doc('image'),doc('members-image','building-18','members'),doc('secret-image','building-19')];state.publications=[];return state;}
const input:PublicationInput={entityId:'building-18',title:'Осмотр кровли',summary:'Что проверили',body:'Осмотр примыканий и водостоков.\n\nРезультаты обследования.',coverDocumentId:'members-image',documentIds:['image','members-image'],visibility:'members',source:'Акт осмотра'};
const created=(context=owner)=>applyMediaMutation(fixture(),context,{action:'publication.save',version:0,publication:input},now);
function published(context=owner){const state=created(context),publication=state.publications![0];return applyMediaMutation(state,context,{action:'publication.status',id:publication.id,version:publication.version,status:'published',reason:'Материал подготовлен'},now);}

test('publication lifecycle is versioned, retains ID, requires draft editing, and never mutates prior state',()=>{
  const before=fixture(),snapshot=structuredClone(before),state=applyMediaMutation(before,owner,{action:'publication.save',version:0,publication:input},now),publication=state.publications![0];
  assert.deepEqual(before,snapshot);assert.equal(state.revision,before.revision+1);assert.equal(publication.status,'draft');assert.match(publication.id,/^publication-/);assert.equal(publication.version,1);
  const online=applyMediaMutation(state,owner,{action:'publication.status',id:publication.id,version:1,status:'published',reason:'Проверено'},now);
  assert.equal(online.publications![0].status,'published');assert.equal(online.publications![0].version,2);assert.equal(online.publications![0].publishedAt,now);
  assert.throws(()=>applyMediaMutation(online,owner,{action:'publication.save',id:publication.id,version:2,publication:{...input,body:'Новый текст'}},now),{code:'PUBLICATION_LOCKED'});
  assert.throws(()=>applyMediaMutation(online,owner,{action:'publication.status',id:publication.id,version:1,status:'archived',reason:'Закрыто'},now),{code:'CONFLICT'});
  const archived=applyMediaMutation(online,owner,{action:'publication.status',id:publication.id,version:2,status:'archived',reason:'Завершено'},now);
  assert.equal(archived.publications![0].id,publication.id);assert.equal(publicationPermissions(archived,owner)[publication.id].restore,true);
});

test('publication authoring respects organizational ownership, object scope and public publishing authority',()=>{
  const leader=member(),other=member('manager','org-lift'),state=created(leader),publication=state.publications![0];
  assert.ok(publicationCreateEntityIds(state,leader).includes('building-18'));assert.equal(publication.createdByOrganizationId,'org-manager');
  assert.throws(()=>applyMediaMutation(state,other,{action:'publication.save',id:publication.id,version:1,publication:input},now),{code:'PUBLICATION_ACCESS'});
  assert.throws(()=>applyMediaMutation(state,leader,{action:'publication.save',version:0,publication:{...input,entityId:'building-19'}},now),{code:'PUBLICATION_SCOPE'});
  assert.throws(()=>applyMediaMutation(state,leader,{action:'publication.save',version:0,publication:{...input,visibility:'public'}},now),{code:'PUBLICATION_PUBLIC'});
  assert.throws(()=>applyMediaMutation(state,member('resident'),{action:'publication.save',version:0,publication:input},now),{code:'PUBLICATION_SCOPE'});
  assert.throws(()=>applyMediaMutation(state,member('lift'),{action:'publication.save',version:0,publication:input},now),{code:'PUBLICATION_SCOPE'});
});

test('drafts, archived material and private image references do not leak into reader state or document backlinks',()=>{
  const resident=member('resident'),draft=created();assert.equal(filterWorkspace(draft,resident).publications?.length,0);
  const online=published(),id=online.publications![0].id;
  online.documents.find(document=>document.id==='members-image')!.linkedRecordIds=[id,'secret-image'];
  const visible=filterWorkspace(online,resident),publication=visible.publications![0];
  assert.deepEqual(publication.documentIds,['members-image']);assert.equal(publication.coverDocumentId,'members-image');
  assert.ok(!JSON.stringify(publication).includes('"image"'));assert.ok(documentBacklinks(visible,'members-image').some(link=>link.id===id));
  const archived=applyMediaMutation(online,owner,{action:'publication.status',id,version:2,status:'archived',reason:'Закрыто'},now);
  const hidden=filterWorkspace(archived,resident);assert.equal(hidden.publications?.length,0);assert.deepEqual(hidden.documents.find(document=>document.id==='members-image')!.linkedRecordIds,[]);assert.ok(!JSON.stringify(documentBacklinks(hidden,'members-image')).includes(id));
});

test('cover and attachment validation rejects spoofed formats, inaccessible references and metadata injection',()=>{
  const state=fixture();state.documents[0].mime='text/html';
  assert.throws(()=>applyMediaMutation(state,owner,{action:'publication.save',version:0,publication:{...input,coverDocumentId:'image'}},now),{code:'MEDIA_COVER'});
  assert.throws(()=>applyMediaMutation(state,member(),{action:'publication.save',version:0,publication:{...input,documentIds:['secret-image']}},now),{code:'PUBLICATION_DOCUMENT'});
  assert.throws(()=>applyMediaMutation(state,owner,{action:'publication.save',version:0,publication:{...input,status:'published'} as PublicationInput},now),{code:'MEDIA_INPUT'});
  assert.throws(()=>applyMediaMutation(state,owner,{action:'publication.save',version:0,publication:{...input,documentIds:['image','image']}},now),{code:'MEDIA_REFERENCES'});
});

test('document links are bidirectional and never grant access to the canonical file',()=>{
  const state=fixture(),linked=applyMediaMutation(state,owner,{action:'document.links',id:'secret-image',version:1,linkedRecordIds:['building-18','work-roof-18'],reason:'Общий материал'},now);
  assert.ok(documentsForRecord(linked,'building-18').some(document=>document.id==='secret-image'));
  assert.ok(documentsForRecord(linked,'work-roof-18').some(document=>document.id==='secret-image'));
  assert.ok(documentBacklinks(linked,'secret-image').some(reference=>reference.id==='building-18'));
  const restricted=filterWorkspace(linked,member());assert.ok(!restricted.documents.some(document=>document.id==='secret-image'));assert.ok(!documentsForRecord(restricted,'building-18').some(document=>document.id==='secret-image'));
  assert.throws(()=>applyMediaMutation(linked,member(),{action:'document.links',id:'image',version:1,linkedRecordIds:['building-19'],reason:'Связь'},now),{code:'DOCUMENT_LINK_ACCESS'});
});

test('updating visible document links preserves hidden associations and checks record versions',()=>{
  const state=fixture();state.documents[0].linkedRecordIds=['building-19'];
  const next=applyMediaMutation(state,member(),{action:'document.links',id:'image',version:1,linkedRecordIds:['work-roof-18'],reason:'Материал ремонта'},now);
  assert.deepEqual(next.documents[0].linkedRecordIds,['building-19','work-roof-18']);assert.equal(next.documents[0].version,2);
  const visible=filterWorkspace(next,member());assert.deepEqual(visible.documents[0].linkedRecordIds,['work-roof-18']);
  assert.throws(()=>applyMediaMutation(next,member(),{action:'document.links',id:'image',version:1,linkedRecordIds:[],reason:'Уточнение'},now),{code:'CONFLICT'});
});

test('file byte signatures distinguish safe preview candidates from extension and MIME spoofing',()=>{
  const encoder=new TextEncoder(),png=new Uint8Array(24);png.set([137,80,78,71,13,10,26,10]);png.set(encoder.encode('IHDR'),12);
  assert.equal(verifiedPreviewKind(png,'image/png'),'image');assert.equal(verifiedPreviewKind(new Uint8Array([255,216,255,224]),'image/jpeg'),'image');
  assert.equal(verifiedPreviewKind(encoder.encode('RIFF0000WEBPVP8X'),'image/webp'),'image');assert.equal(verifiedPreviewKind(encoder.encode('%PDF-1.7'),'application/pdf'),'pdf');
  for(const payload of ['<svg onload="alert(1)">','<html><script>','%PDF-1.7'])assert.equal(verifiedPreviewKind(encoder.encode(payload),'image/png'),null);
  assert.equal(verifiedPreviewKind(encoder.encode('<html>'),'application/pdf'),null);
  const projectedImage={...doc('image'),fileKey:null};assert.equal(documentPreviewKind(projectedImage),'image');assert.equal(documentPreviewKind({...doc('image'),demo:true}),null);
  assert.match(mediaDocumentUrl('a/b',workspace,true),/^\/api\/documents\/a%2Fb\?workspaceId=ws_/);
});

test('publication form merges untouched server changes and requires choice for overlapping edits',()=>{
  const base=publicationDraft(undefined,'building-18'),local={...base,title:'Мой заголовок',body:'Мой текст'},current={...base,title:'Другой заголовок',summary:'Уточнение на сервере'};
  const merged=reconcilePublicationDraft(base,local,current);assert.deepEqual(merged.conflicts,['title']);assert.equal(merged.draft.title,'Мой заголовок');assert.equal(merged.draft.body,'Мой текст');assert.equal(merged.draft.summary,'Уточнение на сервере');
  assert.deepEqual(reconcilePublicationDraft({...base,documentIds:['a','b']},{...base,documentIds:['b','a']},{...base,documentIds:['c']}).conflicts,[]);
});

test('a filtered publication editor cannot silently remove attachments that have become inaccessible',()=>{
  const session=member(),state=created(session),publication=state.publications![0];
  state.documents.find(document=>document.id==='image')!.entityId='building-19';
  const projected=filterWorkspace(state,session),visible=projected.publications![0];
  assert.deepEqual(visible.documentIds,['members-image']);assert.equal(publicationPermissions(state,session)[publication.id].edit,false);
  assert.throws(()=>applyMediaMutation(state,session,{action:'publication.save',id:publication.id,version:publication.version,publication:publicationDraft(visible)},now),{code:'PUBLICATION_DOCUMENT'});
  assert.deepEqual(state.publications![0].documentIds,['image','members-image']);
});

test('governance evidence links back to the permitted instruction and meeting only',()=>{
  let state=fixture();
  state=applyGovernanceMutation(state,owner,{action:'governance.instruction.save',version:0,input:{entityId:'building-18',title:'Проверить двор',kind:'internal',description:'Проверка состояния',expectedResult:'Акт осмотра',assigneeId:null,dueDate:'2026-12-15',reviewDueDate:null,remindDays:3,basis:'План работ',documentIds:['members-image'],meetingId:null,workId:null,authorityName:'',authorityNumber:'',authorityDate:null,authorityDueDate:null}},[],now).state;
  state=applyGovernanceMutation(state,owner,{action:'governance.meeting.save',version:0,input:{entityId:'building-18',title:'План благоустройства',initiator:'management',initiatorName:'Управляющая организация',basis:'План управления',format:'in_person',scheduledAt:'2026-12-15T18:00:00+05:00',votingEndsAt:null,location:'Двор дома',agenda:'Благоустройство',noticeDate:'2026-11-30',noticeMethod:'Информационный стенд',noticeDocumentIds:['members-image'],protocolDocumentId:'members-image',protocolNumber:'1',protocolDate:'2026-11-30',chair:'Председатель',secretary:'Секретарь',decisions:'Рассмотреть план',publicationNote:'Кабинет дома'}},[],now).state;
  const instruction=state.governanceInstructions![0],meeting=state.governanceMeetings![0];
  const links=documentBacklinks(projectMediaWorkspace(state,owner,state),'members-image');
  assert.ok(links.some(link=>link.id===instruction.id&&link.relationship==='Основание поручения'));
  assert.ok(links.some(link=>link.id===meeting.id&&link.relationship==='Материал собрания'));
  assert.ok(links.some(link=>link.id===meeting.id&&link.relationship==='Протокол собрания'));
  assert.ok(documentsForRecord(state,instruction.id).some(document=>document.id==='members-image'));
  const residentLinks=documentBacklinks(filterWorkspace(state,member('resident')),'members-image');
  assert.ok(!residentLinks.some(link=>link.id===instruction.id||link.id===meeting.id));
});
