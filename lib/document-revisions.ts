import type { DocumentRecord, DocumentRevisionMetadata, DocumentAccessAnchor, StoredRecordVisitor, WorkspaceState } from './contracts.ts';
import type { WorkspaceSession } from './membership-contracts.ts';
import { ApiError } from './api-error.ts';

const DIGEST=/^[a-f0-9]{64}$/u;
const realString=(value:unknown,max=256):value is string=>typeof value==='string'&&!!value.trim()&&value.length<=max&&!/[\u0000-\u001f\u007f]/u.test(value);
// Existing document.add accepts bounded human text with line breaks/tabs and
// rejects NUL. Read validation must not turn that successful producer contract
// (or an inherited legacy source) into a subsequent storage failure.
const humanString=(value:unknown,max:number):value is string=>typeof value==='string'&&!!value.trim()&&value.length<=max&&!value.includes('\0');
const revisionReason=(value:unknown):value is string=>typeof value==='string'&&value.trim().length>=3&&value.length<=1000&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value);
function storage():never{throw new ApiError(503,'DOCUMENT_STORAGE','Нарушена структура сохранённых редакций документа.');}
function conflict():never{throw new ApiError(409,'CONFLICT','Состояние документа изменилось. Сверьте доступную карточку и повторите действие.');}
export const documentFamilyId=(document:DocumentRecord):string=>document.revision?.familyId??document.id;
export const documentRevisionNumber=(document:DocumentRecord):number=>document.revision?.number??1;

/** Iterative and bounded even for an untrusted malformed stored chain. */
export function documentAncestors(state:Pick<WorkspaceState,'documents'>,document:DocumentRecord):DocumentRecord[]{
  const map=new Map(state.documents.map(item=>[item.id,item])),seen=new Set<string>(),result:DocumentRecord[]=[];
  let current:DocumentRecord|undefined=document;
  while(current){
    if(seen.has(current.id)||result.length>state.documents.length)storage();
    seen.add(current.id);result.push(current);
    if(!current.revision?.parentId)break;
    current=map.get(current.revision.parentId);if(!current)storage();
  }
  return result;
}
const anchorKey=(anchor:DocumentAccessAnchor)=>anchor.kind+'\0'+anchor.id;
export function documentAccessAnchors(state:WorkspaceState,documents:DocumentRecord[]):DocumentAccessAnchor[]{
  const ids=new Set(documents.map(item=>item.id)),anchors=new Map<string,DocumentAccessAnchor>();
  const add=(kind:DocumentAccessAnchor['kind'],id:string)=>anchors.set(anchorKey({kind,id}),{kind,id});
  for(const document of documents){
    for(const anchor of document.revision?.accessAnchors??[])add(anchor.kind,anchor.id);
    if(document.workId)add('work',document.workId);
    for(const id of document.linkedRecordIds??[]){
      if(state.works.some(item=>item.id===id))add('work',id);
      if(state.workReports?.some(item=>item.id===id))add('workReport',id);
      if(state.requests?.some(item=>item.id===id))add('request',id);
      if(state.mandates?.some(item=>item.id===id))add('mandate',id);
    }
  }
  for(const work of state.works)if(work.acceptanceDocumentId&&ids.has(work.acceptanceDocumentId))add('work',work.id);
  for(const report of state.workReports??[])if(report.documentIds.some(id=>ids.has(id))||report.rounds.some(round=>round.snapshot.documentIds.some(id=>ids.has(id))||!!round.acceptanceDocumentId&&ids.has(round.acceptanceDocumentId)))add('workReport',report.id);
  for(const request of state.requests??[])if(request.history.some(entry=>entry.documentIds?.some(id=>ids.has(id))))add('request',request.id);
  for(const mandate of state.mandates??[])if(mandate.documentIds.some(id=>ids.has(id))||mandate.termination?.documentIds.some(id=>ids.has(id))||mandate.history.some(entry=>[...entry.documentIds??[],...entry.snapshot?.documentIds??[]].some(id=>ids.has(id))))add('mandate',mandate.id);
  return [...anchors.values()].sort((a,b)=>anchorKey(a).localeCompare(anchorKey(b)));
}
function metadata(document:DocumentRecord,session:WorkspaceSession,parent:DocumentRecord|null,reason:string,anchors:DocumentAccessAnchor[]):DocumentRevisionMetadata{
  return {familyId:parent?documentFamilyId(parent):document.id,parentId:parent?.id??null,number:parent?documentRevisionNumber(parent)+1:1,reason,createdBy:session.actor,createdByPrincipalId:session.principalId,createdByMembershipId:session.membership?.id??null,createdByOrganizationId:session.membership?.organizationId??null,accessAnchors:anchors};
}
export function buildFirstDocumentRevision(_state:WorkspaceState,document:DocumentRecord,session:WorkspaceSession):DocumentRecord{
  return {...document,revision:metadata(document,session,null,'Первичная загрузка',document.workId?[{kind:'work',id:document.workId}]:[])};
}
export function prepareDocumentRevision(state:WorkspaceState,sourceId:string,expectedHeadId:string,expectedVersion:number):{source:DocumentRecord;head:DocumentRecord;familyId:string;number:number}{
  const source=state.documents.find(item=>item.id===sourceId);
  if(!source)throw new ApiError(404,'NOT_FOUND','Документ не найден.');
  const familyId=documentFamilyId(source),family=state.documents.filter(item=>item.id===familyId||item.revision?.familyId===familyId);
  const parents=new Set(family.map(item=>item.revision?.parentId).filter(Boolean)),heads=family.filter(item=>!parents.has(item.id));
  if(heads.length!==1)storage();
  const head=heads[0];if(head.id!==expectedHeadId||head.version!==expectedVersion)conflict();
  return {source,head,familyId,number:documentRevisionNumber(head)+1};
}
export function buildDocumentRevision(state:WorkspaceState,head:DocumentRecord,uploaded:Pick<DocumentRecord,'id'|'fileKey'|'filename'|'mime'|'size'|'sha256'|'previewKind'>,session:WorkspaceSession,reason:string,now:string):DocumentRecord{
  const value=reason.trim();if(!revisionReason(value))throw new ApiError(422,'DOCUMENT_REASON','Укажите понятное основание редакции от 3 до 1000 символов.');
  const document:DocumentRecord={...head,...uploaded,version:1,uploadedAt:now,demo:false};
  if(uploaded.previewKind===undefined)delete document.previewKind;
  delete document.linkedRecordIds;
  document.revision=metadata(document,session,head,value,documentAccessAnchors(state,documentAncestors(state,head)));
  return document;
}
function anchorExists(state:WorkspaceState,anchor:DocumentAccessAnchor):boolean{
  return anchor.kind==='work'?state.works.some(item=>item.id===anchor.id):anchor.kind==='workReport'?!!state.workReports?.some(item=>item.id===anchor.id):anchor.kind==='request'?!!state.requests?.some(item=>item.id===anchor.id):anchor.kind==='mandate'?!!state.mandates?.some(item=>item.id===anchor.id):false;
}
export function validateStoredDocuments(state:WorkspaceState,visit?:StoredRecordVisitor):void{
  if(!Array.isArray(state.documents)||state.documentCommands!==undefined&&!Array.isArray(state.documentCommands))storage();
  const byId=new Map<string,DocumentRecord>(),childOf=new Set<string>(),newKeys=new Set<string>();
  const keyCounts=new Map<string,number>();for(const document of state.documents)if(document?.fileKey)keyCounts.set(document.fileKey,(keyCounts.get(document.fileKey)??0)+1);
  for(const document of state.documents){
    visit?.('documents',document?.id);
    if(!document||!realString(document.id)||byId.has(document.id))storage();byId.set(document.id,document);
    if(document.sha256!==undefined&&(typeof document.sha256!=='string'||!DIGEST.test(document.sha256)||!document.fileKey||document.demo||!Number.isSafeInteger(document.size)||document.size<1||document.size>15*1024*1024))storage();
    if(document.sha256!==undefined&&(!state.entities.some(item=>item.id===document.entityId)||!realString(document.filename,250)||!realString(document.mime,100)||!humanString(document.title,200)||!humanString(document.category,80)||!humanString(document.source,1000)||!['public','members','staff'].includes(document.visibility)||!Number.isSafeInteger(document.version)||document.version<1||typeof document.uploadedAt!=='string'||!Number.isFinite(Date.parse(document.uploadedAt))))storage();
    if(document.sha256!==undefined&&document.previewKind!==undefined&&((document.previewKind!=='pdf'&&document.previewKind!=='image')||(document.previewKind==='pdf'?document.mime!=='application/pdf':!['image/png','image/jpeg','image/webp'].includes(document.mime))))storage();
    if(document.sha256!==undefined){
      if(document.demo!==undefined&&typeof document.demo!=='boolean'||document.dataClass!==undefined&&!['public_source','operational','personal'].includes(document.dataClass))storage();
      if(document.validUntil!==null&&(typeof document.validUntil!=='string'||!/^\d{4}-\d{2}-\d{2}$/u.test(document.validUntil)||!Number.isFinite(Date.parse(document.validUntil+'T00:00:00.000Z'))||new Date(document.validUntil+'T00:00:00.000Z').toISOString().slice(0,10)!==document.validUntil))storage();
      if(document.workId!==undefined&&document.workId!==null&&!state.works.some(work=>work.id===document.workId&&work.entityId===document.entityId))storage();
      if(document.linkedRecordIds!==undefined&&(!Array.isArray(document.linkedRecordIds)||document.linkedRecordIds.length>50||new Set(document.linkedRecordIds).size!==document.linkedRecordIds.length||document.linkedRecordIds.some(id=>!realString(id))))storage();
    }
    const revision=document.revision;if(revision===undefined)continue;
    if(!document.sha256||!realString(document.fileKey,512)||!realString(document.entityId)||!Number.isSafeInteger(document.version)||document.version<1||!Number.isFinite(Date.parse(document.uploadedAt))||new Date(document.uploadedAt).toISOString()!==document.uploadedAt)storage();
    if(!revision||typeof revision!=='object'||!realString(revision.familyId)||revision.parentId!==null&&!realString(revision.parentId)||!Number.isSafeInteger(revision.number)||revision.number<1||!revisionReason(revision.reason)||!humanString(revision.createdBy,320)||!realString(revision.createdByPrincipalId)||revision.createdByMembershipId!==null&&!realString(revision.createdByMembershipId)||revision.createdByOrganizationId!==null&&(!realString(revision.createdByOrganizationId)||!state.entities.some(item=>item.id===revision.createdByOrganizationId&&item.typeId==='organization'))||!Array.isArray(revision.accessAnchors)||revision.accessAnchors.length>500)storage();
    const anchorKeys=new Set<string>();
    for(const anchor of revision.accessAnchors){if(!anchor||!realString(anchor.id)||!['work','workReport','request','mandate'].includes(anchor.kind)||anchorKeys.has(anchorKey(anchor))||!anchorExists(state,anchor))storage();anchorKeys.add(anchorKey(anchor));}
    if(newKeys.has(document.fileKey!)||keyCounts.get(document.fileKey!)!==1)storage();newKeys.add(document.fileKey!);
  }
  for(const document of state.documents){
    const revision=document.revision;if(!revision)continue;visit?.('documents',document.id);
    if(revision.parentId===null){if(revision.familyId!==document.id||revision.number!==1)storage();continue;}
    const parent=byId.get(revision.parentId),root=byId.get(revision.familyId);
    if(!parent||!root||parent.id===document.id||childOf.has(parent.id)||documentFamilyId(parent)!==revision.familyId||documentFamilyId(root)!==root.id||documentRevisionNumber(root)!==1||parent.demo||!parent.fileKey||parent.bankStatementId||document.bankStatementId||parent.fileKey===document.fileKey||revision.number!==documentRevisionNumber(parent)+1||document.entityId!==parent.entityId||document.visibility!==parent.visibility||(document.dataClass??null)!==(parent.dataClass??null)||(document.workId??null)!==(parent.workId??null))storage();
    // A positive integral number decreasing by exactly one at each parent,
    // together with one unique child and the known number-one root, precludes
    // cycles without repeatedly walking the entire stored collection.
    childOf.add(parent.id);
    const anchors=new Set(revision.accessAnchors!.map(anchorKey));
    if(parent.revision?.accessAnchors?.some(anchor=>!anchors.has(anchorKey(anchor))))storage();
  }
  const commandIds=new Set<string>(),commandDocuments=new Set<string>();
  for(const command of state.documentCommands??[]){
    visit?.('documentCommands',command?.id);
    if(!command||!realString(command.id)||commandIds.has(command.id)||!realString(command.documentId)||commandDocuments.has(command.documentId)||!realString(command.principalId)||command.membershipId!==null&&!realString(command.membershipId)||typeof command.payloadSha256!=='string'||!DIGEST.test(command.payloadSha256)||!Number.isSafeInteger(command.expectedVersion)||typeof command.at!=='string'||!Number.isFinite(Date.parse(command.at)))storage();
    commandIds.add(command.id);commandDocuments.add(command.documentId);
    const document=byId.get(command.documentId);if(!document||document.entityId!==command.entityId||!document.sha256||!document.revision||document.revision.createdByPrincipalId!==command.principalId||document.revision.createdByMembershipId!==command.membershipId||document.uploadedAt!==command.at)storage();
    if(command.sourceDocumentId===null){if(command.expectedHeadId!==null||command.expectedVersion!==0||document.revision?.parentId)storage();}
    else{const source=byId.get(command.sourceDocumentId),head=command.expectedHeadId?byId.get(command.expectedHeadId):null;if(!source||!head||documentFamilyId(source)!==documentFamilyId(document)||document.revision?.parentId!==command.expectedHeadId||command.expectedVersion<1||command.expectedVersion>head.version)storage();}
  }
}
export function assertDocumentsAppendOnly(previous:WorkspaceState,next:WorkspaceState):void{
  const stable=(value:unknown):unknown=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,entry])=>[key,stable(entry)])):value;
  const same=(a:unknown,b:unknown)=>JSON.stringify(stable(a))===JSON.stringify(stable(b));
  const after=new Map(next.documents.map(document=>[document.id,document]));
  for(const document of previous.documents){
    const current=after.get(document.id);if(!current)throw new ApiError(422,'DOCUMENT_IMMUTABLE','Прежний оригинал документа должен сохраняться.');
    const immutable=(value:DocumentRecord)=>Object.fromEntries(Object.entries(value).filter(([key])=>!['version','linkedRecordIds'].includes(key)));
    if(!same(immutable(current),immutable(document)))throw new ApiError(422,'DOCUMENT_IMMUTABLE','Оригинал и история редакции не изменяются. Добавьте новую редакцию.');
  }
  const commands=new Map((next.documentCommands??[]).map(command=>[command.id,command]));
  for(const command of previous.documentCommands??[])if(!same(commands.get(command.id),command))throw new ApiError(422,'DOCUMENT_COMMAND_IMMUTABLE','Подтверждённая операция загрузки не изменяется.');
}
