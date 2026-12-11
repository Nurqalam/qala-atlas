import { env } from 'cloudflare:workers';
import { getContext, apiFailure, ApiError } from '@/lib/server-context';
import { canReadDocument, filterWorkspace } from '@/lib/workspace-policy';
import { loadWorkspace } from '@/lib/repository';
import { documentPreviewKind, verifiedPreviewKind } from '@/lib/document-preview';
export const dynamic='force-dynamic';
export async function GET(_request:Request,{params}:{params:Promise<{id:string}>}) {
  try {
    const ctx=await getContext(_request);const {id}=await params;const state=await loadWorkspace(ctx.ownerId);
    const inline=new URL(_request.url).searchParams.get('inline')==='1';
    const doc=state.documents.find(d=>d.id===id);
    if(!doc||!canReadDocument(state,ctx,doc)) throw new ApiError(404,'NOT_FOUND','Документ не найден.');
    const entity=filterWorkspace(state,ctx).entities.find(e=>e.id===doc.entityId);
    if(inline&&!documentPreviewKind(doc)) throw new ApiError(415,'PREVIEW_UNSUPPORTED','Этот формат доступен для скачивания.');
    if(doc.demo) {
      const content=['QALA ATLAS · ДЕМОНСТРАЦИОННЫЙ ДОКУМЕНТ','',doc.title,`Объект: ${entity?.name||doc.entityId}`,`Категория: ${doc.category}`,`Источник: ${doc.source}`,`Дата учебной записи: ${doc.uploadedAt}`,'','Этот файл создан для проверки структуры паспорта и загрузки документов.','Все сведения относятся к вымышленному учебному кварталу.','Документ не подтверждает техническое состояние, права собственности, выполнение работ или финансовые операции.','','Характеристики учебного объекта:',...Object.entries(entity?.data||{}).map(([k,v])=>`${k}: ${v??'Нет данных'}`),'','В рабочем проекте здесь размещается подлинный документ с установленным доступом и источником.'].join('\n');
      return new Response(content,{headers:{'Content-Type':'text/plain; charset=utf-8','Content-Disposition':`attachment; filename="demo-${doc.id}.txt"`,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
    }
    if(!doc.fileKey||!env.BUCKET) throw new ApiError(404,'FILE_MISSING','Файл недоступен.');
    if(inline){
      const prefix=await env.BUCKET.get(doc.fileKey,{range:{offset:0,length:64}});
      if(!prefix) throw new ApiError(404,'FILE_MISSING','Файл не найден в хранилище.');
      if(!verifiedPreviewKind(new Uint8Array(await prefix.arrayBuffer()),doc.mime)) throw new ApiError(415,'PREVIEW_UNSUPPORTED','Содержимое файла не поддерживает безопасный просмотр.');
    }
    const file=await env.BUCKET.get(doc.fileKey);
    if(!file) throw new ApiError(404,'FILE_MISSING','Файл не найден в хранилище.');
    let body:BodyInit=file.body;
    if(doc.sha256){
      const bytes=await file.arrayBuffer();
      const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(value=>value.toString(16).padStart(2,'0')).join('');
      if(bytes.byteLength!==doc.size||digest!==doc.sha256)throw new ApiError(503,'DOCUMENT_INTEGRITY','Оригинал не совпадает с сохранённой контрольной суммой. Файл не выдан.');
      body=bytes;
    }
    return new Response(body,{headers:{'Content-Type':doc.mime,'Content-Length':String(file.size),'Content-Disposition':`${inline?'inline':'attachment'}; filename="document.${doc.filename.split('.').pop()||'bin'}"; filename*=UTF-8''${encodeURIComponent(doc.filename)}`,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'; frame-ancestors 'self'",'Cross-Origin-Resource-Policy':'same-origin'}});
  }catch(error){return apiFailure(error);}
}
