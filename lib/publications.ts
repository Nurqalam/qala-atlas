import type { DocumentRecord, WorkspaceState } from './contracts.ts';
import type { WorkspaceSession } from './membership-contracts.ts';
import type { MediaMutation, Publication, PublicationInput, PublicationPermissions, MediaRecordReference } from './media-contracts.ts';
import { ApiError } from './api-error.ts';
import { permitted, canReadDocument, authorizeUpload, filterWorkspace } from './workspace-policy.ts';
import { documentPreviewKind } from './document-preview.ts';
import { mediaRecordReferences } from './document-links.ts';

const inputKeys = ['entityId','title','summary','body','coverDocumentId','documentIds','visibility','source'];
const ids = (value: unknown, max: number): string[] => {
  if (!Array.isArray(value) || value.length > max || value.some(id => typeof id !== 'string' || !id || id.length > 256) || new Set(value).size !== value.length) throw new ApiError(422,'MEDIA_REFERENCES',`Укажите до ${max} разных связей.`);
  return value;
};
function string(value: unknown, label: string, max: number, required = true): string {
  if (typeof value !== 'string' || value.length > max || required && !value.trim() || /\u0000/.test(value)) throw new ApiError(422,'MEDIA_INPUT',`${label}: укажите текст до ${max} символов.`);
  return value.trim();
}
function editableOrganization(state: WorkspaceState, session: WorkspaceSession): boolean {
  if (session.isOwner) return true;
  const member=session.membership;
  return !!member && ['operator','manager'].includes(member.role) && !!member.organizationId && state.entities.some(entity=>entity.id===member.organizationId&&entity.typeId==='organization'&&entity.status!=='archived');
}
export function canCreatePublication(state: WorkspaceState, session: WorkspaceSession, entityId: string): boolean {
  return editableOrganization(state,session) && state.entities.some(entity=>entity.id===entityId&&entity.status!=='archived') && permitted(state,session,entityId,'overview','edit');
}
export function canManagePublication(state: WorkspaceState, session: WorkspaceSession, publication: Publication): boolean {
  return canCreatePublication(state,session,publication.entityId) && (session.isOwner || publication.visibility!=='public' && !!publication.createdByOrganizationId && publication.createdByOrganizationId===session.membership?.organizationId);
}
export function canReadPublication(state: WorkspaceState, session: WorkspaceSession, publication: Publication): boolean {
  if (!permitted(state,session,publication.entityId,'overview')) return false;
  if (session.isOwner || canManagePublication(state,session,publication)) return true;
  if (publication.status!=='published') return false;
  return session.membership?.role==='public' ? publication.visibility==='public' : session.membership?.role==='resident' ? publication.visibility!=='staff' : true;
}
export function publicationCreateEntityIds(state: WorkspaceState, session: WorkspaceSession): string[] {return state.entities.filter(entity=>canCreatePublication(state,session,entity.id)).map(entity=>entity.id);}
export function publicationPermissions(state: WorkspaceState, session: WorkspaceSession): Record<string,PublicationPermissions> {
  return Object.fromEntries((state.publications||[]).filter(publication=>canReadPublication(state,session,publication)).map(publication=>{
    const manage=canManagePublication(state,session,publication);
    const materials=[...publication.documentIds,...(publication.coverDocumentId?[publication.coverDocumentId]:[])].every(id=>state.documents.some(document=>document.id===id&&canReadDocument(state,session,document)));
    return [publication.id,{edit:manage&&materials&&publication.status==='draft',publish:manage&&materials&&publication.status==='draft',archive:manage&&publication.status!=='archived',restore:manage&&publication.status!=='draft'}];
  }));
}
function validateInput(state: WorkspaceState, session: WorkspaceSession, value: PublicationInput): PublicationInput {
  if (!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).some(key=>!inputKeys.includes(key))) throw new ApiError(422,'MEDIA_INPUT','Некорректные поля публикации.');
  if (!canCreatePublication(state,session,value.entityId)) throw new ApiError(403,'PUBLICATION_SCOPE','Нет полномочий на публикации этого объекта.');
  if (!['public','members','staff'].includes(value.visibility)) throw new ApiError(422,'MEDIA_VISIBILITY','Укажите аудиторию публикации.');
  if (!session.isOwner && value.visibility==='public') throw new ApiError(403,'PUBLICATION_PUBLIC','Общедоступную публикацию размещает владелец пространства.');
  const documentIds=ids(value.documentIds,50);
  if (value.coverDocumentId!==null && (typeof value.coverDocumentId!=='string'||!value.coverDocumentId||value.coverDocumentId.length>256)) throw new ApiError(422,'MEDIA_COVER','Выберите изображение обложки.');
  const needed=new Set([...documentIds,...(value.coverDocumentId?[value.coverDocumentId]:[])]);
  for (const id of needed) {
    const document=state.documents.find(item=>item.id===id);
    if (!document || !canReadDocument(state,session,document)) throw new ApiError(403,'PUBLICATION_DOCUMENT','Связанный документ недоступен.');
    if (id===value.coverDocumentId && documentPreviewKind(document)!=='image') throw new ApiError(422,'MEDIA_COVER','Для обложки выберите загруженное изображение PNG, JPEG или WEBP.');
  }
  return {entityId:value.entityId,title:string(value.title,'Заголовок',180),summary:string(value.summary,'Краткое описание',900,false),body:string(value.body,'Текст публикации',30000),coverDocumentId:value.coverDocumentId,documentIds,visibility:value.visibility,source:string(value.source,'Источник и основание',1000)};
}
function changed(state: WorkspaceState, publication: Publication, previous: Publication|undefined, session: WorkspaceSession, now: string, action: string, description: string): WorkspaceState {
  return {...state,revision:state.revision+1,publications:previous?(state.publications||[]).map(item=>item.id===publication.id?publication:item):[...(state.publications||[]),publication],audit:[...state.audit,{id:'audit-'+crypto.randomUUID(),entityId:publication.entityId,action,description,actor:session.actor,at:now,previous:previous?{id:previous.id,status:previous.status,version:previous.version}:undefined,current:{id:publication.id,status:publication.status,version:publication.version}}]};
}
function currentPublication(state:WorkspaceState,session:WorkspaceSession,id:string,version:number):Publication {
  const publication=state.publications?.find(item=>item.id===id);
  if(!publication||!canManagePublication(state,session,publication))throw new ApiError(403,'PUBLICATION_ACCESS','Публикация недоступна для изменения.');
  if(publication.version!==version)throw new ApiError(409,'CONFLICT','Публикация изменилась. Сверьте текущую версию.');
  return publication;
}
/** Every media mutation authorizes itself; call before the ordinary domain dispatcher. */
export function applyMediaMutation(state:WorkspaceState,session:WorkspaceSession,mutation:MediaMutation,now=new Date().toISOString(),extraReadableRecords:MediaRecordReference[]=[]):WorkspaceState {
  if(mutation.action==='publication.save') {
    const previous=mutation.id?currentPublication(state,session,mutation.id,mutation.version):undefined;
    if(previous&&[...previous.documentIds,...(previous.coverDocumentId?[previous.coverDocumentId]:[])].some(id=>!state.documents.some(document=>document.id===id&&canReadDocument(state,session,document))))throw new ApiError(403,'PUBLICATION_DOCUMENT','Для изменения публикации нужен доступ ко всем её прикреплённым материалам.');
    if(previous&&previous.status!=='draft')throw new ApiError(409,'PUBLICATION_LOCKED','Верните публикацию в черновик перед редактированием.');
    if(!previous&&mutation.version!==0)throw new ApiError(409,'CONFLICT','Для новой публикации ожидается версия 0.');
    const input=validateInput(state,session,mutation.publication);
    if(previous&&input.entityId!==previous.entityId)throw new ApiError(422,'PUBLICATION_ENTITY','Привязку публикации к объекту нельзя менять.');
    const next:Publication={...input,id:previous?.id||'publication-'+crypto.randomUUID(),status:'draft',version:(previous?.version||0)+1,createdAt:previous?.createdAt||now,updatedAt:now,publishedAt:previous?.publishedAt||null,createdBy:previous?.createdBy||session.actor,updatedBy:session.actor,createdByOrganizationId:previous?.createdByOrganizationId??(session.isOwner?null:session.membership?.organizationId||null)};
    return changed(state,next,previous,session,now,mutation.action,previous?'Обновлён черновик публикации.':'Создан черновик публикации.');
  }
  if(mutation.action==='publication.status') {
    const previous=currentPublication(state,session,mutation.id,mutation.version);
    const reason=string(mutation.reason,'Основание изменения',1000);
    if(!['published','archived','draft'].includes(mutation.status)||mutation.status===previous.status)throw new ApiError(422,'PUBLICATION_STATUS','Выберите новое состояние публикации.');
    if(mutation.status==='published') {
      if(previous.status!=='draft')throw new ApiError(409,'PUBLICATION_STATUS','Публиковать можно подготовленный черновик.');
      validateInput(state,session,Object.fromEntries(inputKeys.map(key=>[key,previous[key as keyof PublicationInput]])) as unknown as PublicationInput);
    }
    const next={...previous,status:mutation.status,version:previous.version+1,updatedAt:now,updatedBy:session.actor,publishedAt:mutation.status==='published'?now:previous.publishedAt};
    return changed(state,next,previous,session,now,mutation.action,`${mutation.status==='published'?'Размещена публикация':mutation.status==='archived'?'Публикация перенесена в архив':'Публикация возвращена в черновик'}. Основание: ${reason}`);
  }
  if(mutation.action==='document.links') {
    const document=state.documents.find(item=>item.id===mutation.id);
    if(!document||!canReadDocument(state,session,document))throw new ApiError(404,'DOCUMENT_ACCESS','Документ недоступен.');
    if(document.bankStatementId)throw new ApiError(422,'BANK_SOURCE_IMMUTABLE','Оригинал выписки связан со сверкой. Его источник и связи сохраняются неизменными.');
    authorizeUpload(state,session,document.entityId,document.visibility,document.workId);
    if(document.version!==mutation.version)throw new ApiError(409,'CONFLICT','Связи документа изменились. Сверьте текущую версию.');
    const linkedRecordIds=ids(mutation.linkedRecordIds,50),reason=string(mutation.reason,'Основание связи',1000);
    const readable=new Set(readableMediaRecordReferences(state,session,extraReadableRecords).map(item=>item.id));
    if(linkedRecordIds.some(id=>!readable.has(id)))throw new ApiError(403,'DOCUMENT_LINK_ACCESS','Выберите доступные объекты, работы или публикации.');
    const retainedHidden=session.isOwner?[]:(document.linkedRecordIds||[]).filter(id=>!readable.has(id));
    const combined=ids([...retainedHidden,...linkedRecordIds],50);
    const next:DocumentRecord={...document,linkedRecordIds:combined,version:document.version+1};
    return {...state,revision:state.revision+1,documents:state.documents.map(item=>item.id===document.id?next:item),audit:[...state.audit,{id:'audit-'+crypto.randomUUID(),entityId:document.entityId,action:mutation.action,description:`Обновлены связи документа. Основание: ${reason}`,actor:session.actor,at:now,previous:{id:document.id,linkedRecordIds:document.linkedRecordIds||[]},current:{id:document.id,linkedRecordIds:combined}}]};
  }
  throw new ApiError(422,'MEDIA_ACTION','Неизвестное действие с публикацией или документом.');
}
export function readableMediaRecordReferences(state:WorkspaceState,session:WorkspaceSession,extras:MediaRecordReference[]=[]):MediaRecordReference[] {
  return mediaRecordReferences(filterWorkspace(state,session),extras);
}
/** Call on every workspace projection; references never widen canonical document authorization. */
export function projectMediaWorkspace(raw:WorkspaceState,session:WorkspaceSession,projected:WorkspaceState,extraVisibleRecords:MediaRecordReference[]=[]):WorkspaceState {
  const visibleDocuments=new Set(projected.documents.map(document=>document.id));
  const publications=(raw.publications||[]).filter(publication=>canReadPublication(raw,session,publication)).map(publication=>({...publication,
    documentIds:publication.documentIds.filter(id=>visibleDocuments.has(id)),coverDocumentId:publication.coverDocumentId&&visibleDocuments.has(publication.coverDocumentId)?publication.coverDocumentId:null,
    ...(!session.isOwner?{createdBy:'Сотрудник организации',updatedBy:'Сотрудник организации',createdByOrganizationId:publication.createdByOrganizationId===session.membership?.organizationId||projected.entities.some(entity=>entity.id===publication.createdByOrganizationId)?publication.createdByOrganizationId:null}:{}),
  }));
  const visible=new Set(mediaRecordReferences({...projected,publications},extraVisibleRecords).map(item=>item.id));
  const documents=projected.documents.map(document=>({...document,...(document.linkedRecordIds?{linkedRecordIds:document.linkedRecordIds.filter(id=>visible.has(id))}:{})}));
  return {...projected,publications,documents};
}
