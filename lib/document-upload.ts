import { assertExpectedWorkspaceRevision } from '@/lib/workspace-write-guard';
import { env } from 'cloudflare:workers';
import type { DocumentRecord, WorkspaceState, Visibility, DocumentCommandRecord } from './contracts';
import { applyMutation } from './domain';
import { getContext, checkOrigin, workspaceResponse, ApiError } from './server-context';
import { loadWorkspace, saveWorkspace, documentKey } from './repository';
import { authorizeUpload, authorizeDocumentRevision, canReadDocument } from './workspace-policy';
import { prepareDocumentRevision, buildDocumentRevision, buildFirstDocumentRevision } from './document-revisions';
import { validateWorkspaceStorage } from './workspace-storage-validation';
import { verifiedPreviewKind } from './document-preview';
import { validateDocumentDataClass } from './data-governance';
import { workspaceReplyJson, WORKSPACE_REPLY_LIMIT } from './workspace-view';

const MAX_BYTES=15*1024*1024;
const mimeByExtension:Record<string,string>={pdf:'application/pdf',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',txt:'text/plain',csv:'text/csv',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'};
const sha256=async(bytes:Uint8Array<ArrayBuffer>)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(v=>v.toString(16).padStart(2,'0')).join('');
type Context=Awaited<ReturnType<typeof getContext>>;
function responseJson(context:Context,state:WorkspaceState,documentId:string,replayed=false):string{
  const json=workspaceReplyJson({...workspaceResponse(context,state),documentId,replayed});
  if(new TextEncoder().encode(json).byteLength>WORKSPACE_REPLY_LIMIT)throw new ApiError(422,'RESPONSE_LIMIT','Ответ пространства превышает 16 МБ. Файл не сохранён; уточните область доступа.');
  return json;
}
const response=(json:string)=>new Response(json,{headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});
function replay(state:WorkspaceState,ctx:Context,id:string,payloadSha256:string,sourceId:string|null):string|null{
  const command=state.documentCommands?.find(item=>item.id===id);
  if(!command)return null;
  if(command.principalId!==ctx.principalId||command.membershipId!==(ctx.membership?.id??null))throw new ApiError(404,'NOT_FOUND','Документ недоступен.');
  const document=state.documents.find(item=>item.id===command.documentId);
  if(!document||!canReadDocument(state,ctx,document))throw new ApiError(404,'NOT_FOUND','Документ недоступен.');
  if(sourceId){const source=state.documents.find(item=>item.id===sourceId);if(!source)throw new ApiError(404,'NOT_FOUND','Документ недоступен.');authorizeDocumentRevision(state,ctx,source);}
  else authorizeUpload(state,ctx,document.entityId,document.visibility,document.workId);
  if(command.payloadSha256!==payloadSha256)throw new ApiError(409,'DOCUMENT_COMMAND_PAYLOAD','Эта операция уже использована с другим содержимым. Для нового файла начните новую операцию.');
  return responseJson(ctx,state,document.id,true);
}

/** Only this binary upload path supplies trusted hashes, lineage, author and time. */
export async function uploadDocument(request:Request):Promise<Response>{
  const ctx=await getContext(request);checkOrigin(request);
  if(!env.BUCKET)throw new ApiError(503,'STORAGE_UNAVAILABLE','Хранилище файлов временно недоступно.');
  if(Number(request.headers.get('content-length')||'0')>MAX_BYTES+100_000)throw new ApiError(413,'TOO_LARGE','Максимальный размер файла — 15 МБ.');
  const form=await request.formData(),file=form.get('file');
  if(!(file instanceof File)||!file.size)throw new ApiError(422,'FILE_REQUIRED','Выберите непустой файл.');
  if(file.size>MAX_BYTES)throw new ApiError(413,'TOO_LARGE','Максимальный размер файла — 15 МБ.');
  const filename=file.name.split(/[\\/]/u).pop()!.replace(/[\x00-\x1f\x7f]/gu,'').slice(0,180);
  const mime=mimeByExtension[filename.toLowerCase().split('.').pop()||''];
  if(!mime)throw new ApiError(422,'FILE_TYPE','Поддерживаются PDF, PNG, JPG, WEBP, TXT, CSV, DOCX и XLSX.');
  const bytes=new Uint8Array(await file.arrayBuffer()),previewKind=verifiedPreviewKind(bytes.subarray(0,64),mime);
  if((mime.startsWith('image/')||mime==='application/pdf')&&!previewKind)throw new ApiError(422,'FILE_SIGNATURE','Содержимое файла не соответствует выбранному формату изображения или PDF.');
  const digest=await sha256(bytes),sourceId=String(form.get('revisionOf')||'')||null,keyValue=form.get('clientSubmissionId');
  if(sourceId&&(typeof keyValue!=='string'||!/^[a-zA-Z0-9_-]{8,128}$/u.test(keyValue)))throw new ApiError(422,'DOCUMENT_COMMAND','Для редакции нужен ключ операции.');
  if(keyValue!==null&&(typeof keyValue!=='string'||!/^[a-zA-Z0-9_-]{8,128}$/u.test(keyValue)))throw new ApiError(422,'DOCUMENT_COMMAND','Некорректный ключ операции.');
  const clientSubmissionId=typeof keyValue==='string'?keyValue:crypto.randomUUID();
  const commandId='doccmd_'+await sha256(new TextEncoder().encode(JSON.stringify([ctx.workspaceId,ctx.principalId,ctx.membership?.id??null,sourceId,clientSubmissionId])));
  const previous=await loadWorkspace(ctx.ownerId),now=new Date().toISOString();
    assertExpectedWorkspaceRevision(request,previous.revision);
  let expectedHeadId:string|null=null,expectedVersion=0,reason='',entityId:string,visibility:Visibility,workId:string|null,dataClass:DocumentRecord['dataClass'];
  let attributes:Record<string,unknown>;
  if(sourceId){
    const source=previous.documents.find(item=>item.id===sourceId);
    if(!source||!canReadDocument(previous,ctx,source))throw new ApiError(404,'NOT_FOUND','Документ недоступен.');
    authorizeDocumentRevision(previous,ctx,source);
    expectedHeadId=String(form.get('expectedHeadId')||'');expectedVersion=Number(form.get('expectedVersion'));
    if(!expectedHeadId||!Number.isSafeInteger(expectedVersion)||expectedVersion<1)throw new ApiError(422,'DOCUMENT_EXPECTED','Укажите актуальную версию выбранного документа.');
    reason=String(form.get('reason')||'').trim();
    if(reason.length<3||reason.length>1000||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(reason))throw new ApiError(422,'DOCUMENT_REASON','Укажите понятное основание изменения: от 3 до 1000 символов.');
    entityId=source.entityId;visibility=source.visibility;workId=source.workId??null;dataClass=source.dataClass;
    for(const [name,value]of [['entityId',entityId],['visibility',visibility],['workId',workId??''],['dataClass',dataClass??'']]as const)if(form.has(name)&&String(form.get(name)||'')!==value)throw new ApiError(422,'DOCUMENT_SCOPE','Редакция сохраняет объект и ограничения исходного файла.');
    attributes={sourceId,expectedHeadId,expectedVersion,reason};
  }else{
    entityId=String(form.get('entityId')||'');visibility=String(form.get('visibility')||'staff')as Visibility;workId=form.get('workId')?String(form.get('workId')):null;
    if(!previous.entities.some(e=>e.id===entityId))throw new ApiError(404,'NOT_FOUND','Объект не найден.');
    if(!['public','members','staff'].includes(visibility))throw new ApiError(422,'VISIBILITY','Неизвестный уровень доступа.');
    authorizeUpload(previous,ctx,entityId,visibility,workId);
    const providedSource=form.get('source');dataClass=validateDocumentDataClass({dataClass:form.get('dataClass'),source:providedSource},visibility);
    attributes={entityId,visibility,workId,dataClass,title:String(form.get('title')||filename),category:String(form.get('category')||'Документ'),validUntil:form.get('validUntil')?String(form.get('validUntil')):null,source:typeof providedSource==='string'&&providedSource.trim()?providedSource:'Файл предоставлен участником пространства'};
  }
  const payloadSha256=await sha256(new TextEncoder().encode(JSON.stringify([attributes,filename,mime,bytes.byteLength,digest])));
  const repeated=replay(previous,ctx,commandId,payloadSha256,sourceId);if(repeated)return response(repeated);
  const key=await documentKey(ctx.ownerId,filename);
  let next:WorkspaceState,document:DocumentRecord;
  if(sourceId){
    const prepared=prepareDocumentRevision(previous,sourceId,expectedHeadId!,expectedVersion);
    authorizeDocumentRevision(previous,ctx,prepared.head);
    for(const original of new Map([prepared.source,prepared.head].map(item=>[item.id,item])).values()){
      const stored=original.fileKey?await env.BUCKET.head(original.fileKey):null;
      if(!stored)throw new ApiError(404,'FILE_MISSING','Локальный оригинал исходного документа недоступен.');
      if(stored.size!==original.size)throw new ApiError(503,'DOCUMENT_INTEGRITY','Размер исходного оригинала не совпадает с сохранёнными сведениями.');
    }
    document=buildDocumentRevision(previous,prepared.head,{id:'doc_'+crypto.randomUUID(),fileKey:key,filename,mime,size:bytes.byteLength,sha256:digest,...(previewKind?{previewKind}:{})},ctx,reason,now);
    next={...previous,revision:previous.revision+1,documents:[...previous.documents,document],audit:[...previous.audit,{id:'audit_'+crypto.randomUUID(),entityId,action:'document.revision',description:'Добавлена редакция документа.',actor:ctx.actor,at:now,current:{documentId:document.id}}]};
  }else{
    next=applyMutation(previous,{action:'document.add',document:{entityId,visibility,...(workId?{workId}:{}),title:attributes.title as string,category:attributes.category as string,filename,validUntil:attributes.validUntil as string|null,source:attributes.source as string,fileKey:key,mime,size:bytes.byteLength,demo:false,dataClass,...(previewKind?{previewKind}:{})}},ctx.actor,now);
    const added=next.documents.find(item=>item.fileKey===key)!;
    document=buildFirstDocumentRevision(next,{...added,sha256:digest},ctx);
    next={...next,documents:next.documents.map(item=>item.id===document.id?document:item)};
  }
  const command:DocumentCommandRecord={id:commandId,entityId,documentId:document.id,sourceDocumentId:sourceId,principalId:ctx.principalId,membershipId:ctx.membership?.id??null,payloadSha256,expectedHeadId,expectedVersion,at:now};
  next={...next,documentCommands:[...(previous.documentCommands??[]),command]};
  validateWorkspaceStorage(next);
  const json=responseJson(ctx,next,document.id);
  let commitStarted=false;
  try{
    await env.BUCKET.put(key,bytes,{sha256:digest,httpMetadata:{contentType:mime},customMetadata:{entityId}});
    const current=await getContext(request);
    if(current.workspaceId!==ctx.workspaceId||current.membership?.id!==ctx.membership?.id||current.membership?.version!==ctx.membership?.version)throw new ApiError(409,'CONFLICT','Доступ изменился. Обновите карточку и проверьте результат.');
    commitStarted=true;
    await saveWorkspace(ctx.ownerId,previous,next,ctx);
    return response(json);
  }catch(error){
    if(commitStarted){
      // A lost D1 reply is not proof of rollback. Resolve a durable command with
      // fresh authorization; never delete a potentially committed original.
      try{
        const current=await getContext(request),stored=await loadWorkspace(ctx.ownerId);
        const accepted=stored.documentCommands?.find(item=>item.id===commandId);
        if(accepted){
          const value=replay(stored,current,commandId,payloadSha256,sourceId);
          const winner=stored.documents.find(item=>item.id===accepted.documentId);
          if(winner?.fileKey!==key)try{await env.BUCKET.delete(key);}catch{console.error('Uncommitted document upload cleanup failed');}
          if(value)return response(value);
        }
      }catch(resolveError){
        const rejected=error instanceof ApiError&&error.status===409;
        if(rejected)try{await env.BUCKET.delete(key);}catch{console.error('Uncommitted document upload cleanup failed');}
        if(resolveError instanceof ApiError&&(resolveError.status===403||resolveError.status===404||rejected&&resolveError.code==='DOCUMENT_COMMAND_PAYLOAD'))throw resolveError;
        throw new ApiError(503,'DOCUMENT_COMMIT_UNKNOWN','Результат сохранения пока не подтверждён. Повторите ту же операцию с прежним файлом и основанием.');
      }
      if(!(error instanceof ApiError&&error.status===409))throw new ApiError(503,'DOCUMENT_COMMIT_UNKNOWN','Результат сохранения пока не подтверждён. Повторите ту же операцию с прежним файлом и основанием.');
    }
    // Only our random key before commit or after a proven CAS rejection is removed.
    try{await env.BUCKET.delete(key);}catch{console.error('Uncommitted document upload cleanup failed');}
    throw error;
  }
}
