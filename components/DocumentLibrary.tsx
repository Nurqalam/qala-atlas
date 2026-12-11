'use client';
import { useWorkspaceTransport } from './WorkspaceContext';
import { useMemo, useState, type FormEvent } from 'react';
import { DOCUMENT_DATA_CLASSES } from '@/lib/data-governance';
import { Download, FileText, Image as ImageIcon, Link2, Search, Upload, CircleAlert, CalendarClock, ExternalLink } from 'lucide-react';
import type { DocumentRecord, Mutation, WorkspaceMeta, WorkspaceResponse, WorkspaceState } from '@/lib/contracts';
import { documentPreviewKind, mediaDocumentUrl } from '@/lib/document-preview';
import { createDocumentAssociationIndex, type DocumentAssociationIndex } from '@/lib/document-links';
import { canEditModule } from './OperationsPanel';
import RecordIdentity from './RecordIdentity';
import { closeDetailsOnEscape } from '@/lib/disclosure-keyboard';
import PdfDocumentPreview from './PdfDocumentPreview';
import DocumentRevisionForm from './DocumentRevisionForm';
import { date, Field, Modal } from './ui-helpers';
import './media-library.css';

function today(){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Oral',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());}
function fileSize(size:number){return size>=1024*1024?(size/1024/1024).toLocaleString('ru-RU',{maximumFractionDigits:1})+' МБ':Math.max(1,Math.ceil(size/1024))+' КБ';}
const kindLabels={ledger:'Финансовая запись',entity:'Объект',work:'Работа',report:'Отчёт',publication:'Публикация',directive:'Поручение',meeting:'Собрание',regulatory:'Обязательство',dataReview:'Проверка сведений',bankStatement:'Банковская сверка',request:'Обращение',mandate:'Основание полномочий'};

export function DocumentImage({document,workspaceId,alt,className=''}:{document:DocumentRecord;workspaceId:string;alt?:string;className?:string}){
  const transport=useWorkspaceTransport();
  const src = transport.url(mediaDocumentUrl(document.id, workspaceId, true));
  return <DocumentImageView key={JSON.stringify([src, document.version])} src={src} alt={alt || document.title} className={className} />;
}

function DocumentImageView({ src, alt, className }: { src: string; alt: string; className: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <div className={'media-image-fallback ' + className}><ImageIcon size={28} /><span>Изображение недоступно</span></div>;
  // Authenticated media uses its original dimensions and the browser's same-origin request.
  // eslint-disable-next-line @next/next/no-img-element
  return <img className={className} src={src} alt={alt} loading="lazy" onError={() => setFailed(true)} />;
}
export function ObjectMediaGallery({state,workspaceId,recordId,onOpenDocument,max=6,associationIndex}:{state:WorkspaceState;workspaceId:string;recordId:string;onOpenDocument:(id:string)=>void;max?:number;associationIndex?:DocumentAssociationIndex}){
  const index=useMemo(()=>associationIndex||createDocumentAssociationIndex(state),[state,associationIndex]);
  const documents=useMemo(()=>index.documents(recordId,true).filter(document=>documentPreviewKind(document)==='image').slice(0,max),[index,recordId,max]);
  if(!documents.length)return null;
  return <section className="object-media-gallery" aria-label="Изображения объекта">{documents.map(document=><button key={document.id} type="button" onClick={()=>onOpenDocument(document.id)}><DocumentImage document={document} workspaceId={workspaceId}/><span>{document.title}</span></button>)}</section>;
}
function DocumentLinkForm({associationIndex,document,onSubmit,busy,onClose}:{associationIndex:DocumentAssociationIndex;document:DocumentRecord;onSubmit:(mutation:Mutation)=>Promise<boolean>;busy:boolean;onClose:()=>void}){
  const [baseline,setBaseline]=useState(document.version),[selected,setSelected]=useState(document.linkedRecordIds||[]),[reason,setReason]=useState(''),[query,setQuery]=useState(''),[error,setError]=useState('');
  const references=associationIndex.references.filter(reference=>reference.id!==document.entityId&&reference.id!==document.workId);
  const visible=references.filter(reference=>(reference.title+' '+reference.id+' '+kindLabels[reference.kind]).toLocaleLowerCase('ru').includes(query.toLocaleLowerCase('ru')));
  const stale=baseline!==document.version;
  const dirty=selected.length!==(document.linkedRecordIds||[]).length||selected.some(id=>!document.linkedRecordIds?.includes(id));
  async function submit(event:FormEvent){event.preventDefault();if(stale)return;setError('');if(await onSubmit({action:'document.links',id:document.id,version:baseline,linkedRecordIds:selected,reason:reason.trim()}))onClose();else setError('Связи не сохранены. Проверьте права и текущую версию.');}
  return <form className="media-link-form" onSubmit={event=>void submit(event)}>
    <h3>Связать с записями</h3><p>Документ будет виден в выбранных записях тем, у кого уже есть доступ к его объекту.</p>
    {stale&&<div role="status" className="media-warning"><p>Связи изменились. Выбранные вами записи сохранены в форме. Текущие связи: {(document.linkedRecordIds||[]).map(id=>references.find(reference=>reference.id===id)?.title||'Недоступная запись').join(', ')||'Нет дополнительных связей'}.</p><div className="media-actions"><button type="button" className="button secondary" disabled={busy} onClick={()=>{setSelected(document.linkedRecordIds||[]);setBaseline(document.version);}}>Взять текущие связи</button><button type="button" className="button secondary" disabled={busy} onClick={()=>setBaseline(document.version)}>Сохранить мой выбор</button></div></div>}
    <label className="media-search"><Search size={17}/><input aria-label="Найти запись для связи" placeholder="Название, тип или ID записи" value={query} onChange={event=>setQuery(event.target.value)}/></label>
    <div className="media-link-choices">{visible.slice(0,100).map(reference=><label key={reference.id}><input type="checkbox" checked={selected.includes(reference.id)} disabled={busy} onChange={event=>setSelected(previous=>event.target.checked?[...previous,reference.id]:previous.filter(id=>id!==reference.id))}/><span><b>{reference.title}</b><small>{kindLabels[reference.kind]} · {reference.id}</small></span></label>)}{visible.length>100&&<p>Уточните поиск: показаны первые 100 записей.</p>}{!visible.length&&<p>Записи не найдены.</p>}</div>
    <Field label="Основание связи *"><input required maxLength={1000} value={reason} onChange={event=>setReason(event.target.value)} placeholder="Материал обследования, приложение к отчёту или основание решения"/></Field>
    {error&&<p className="media-error" role="alert">{error}</p>}<div className="media-actions"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>Отмена</button><button className="button primary" disabled={busy||stale||!reason.trim()||!dirty}>Сохранить связи</button></div>
  </form>;
}
export function DocumentDetails({state,meta,documentId,onSubmit,onOpenRecord,onOpenDocument,onCommitted,onRefresh,isContextCurrent=()=>true,busy=false,error=''}:{state:WorkspaceState;meta:WorkspaceMeta;documentId:string;onSubmit:(mutation:Mutation)=>Promise<boolean>;onOpenRecord:(id:string)=>void;onOpenDocument?:(id:string)=>void;onCommitted?:(response:WorkspaceResponse)=>boolean;onRefresh?:()=>Promise<unknown>|void;isContextCurrent?:()=>boolean;busy?:boolean;error?:string}){
  const transport=useWorkspaceTransport();
  const [linking,setLinking]=useState(false),[showPdf,setShowPdf]=useState(false),[revising,setRevising]=useState(false);
  const associationIndex=useMemo(()=>createDocumentAssociationIndex(state),[state]);
  const document=state.documents.find(item=>item.id===documentId);
  if(!document)return <p className="media-empty">Документ недоступен в этом пространстве.</p>;
  const workspaceId=meta.workspaceId||'',preview=documentPreviewKind(document),links=associationIndex.backlinks(document.id);
  const familyId=document.revision?.familyId||document.id;
  const revisions=document.revisionRestricted?[document]:state.documents.filter(item=>!item.revisionRestricted&&(item.revision?.familyId||item.id)===familyId).sort((a,b)=>(a.revision?.number||1)-(b.revision?.number||1));
  const head=revisions.at(-1)||document;
  const revisionPermission=meta.documentRevisionPermissions?.[document.id];
  const blockedReason=document.bankStatementId?'Оригинал банковской выписки неизменяем.':document.demo?'Для учебного файла редакции не добавляются.':revisionPermission?.append?'':revisionPermission?.reason||'Добавление редакции недоступно в текущем представительстве.';
  const mayLink=!document.bankStatementId&&canEditModule(meta,document.entityId,'documents')&&(!document.workId||meta.workPermissions?.[document.workId]?.documentUpload===true||meta.isOwner===true)&& (meta.isOwner===true||meta.role==='owner'||document.visibility==='staff');
  return <article className="document-details">
    <header>
      <span className="media-category">{document.category}</span><h3>{document.title}</h3>
      <p>{document.filename} · {fileSize(document.size)} · {date(document.uploadedAt)}</p>
      <details className="document-origin-details" onKeyDown={closeDetailsOnEscape}>
        <summary>Реквизиты и контрольная сумма</summary>
        <RecordIdentity id={document.id} workspaceId={workspaceId} link />
        <p>Версия метаданных: {document.version}{document.revisionRestricted ? ' · Связь редакций недоступна' : document.revision ? ' · Редакция ' + document.revision.number : ' · Ранее загруженный оригинал'}</p>
        <section className="document-integrity" aria-label="Контрольная сумма оригинала">
          <b>SHA-256 оригинала</b>{document.sha256 ? <code>{document.sha256}</code> : <p>Для этого файла контрольная сумма не сохранена.</p>}
          <small>Контрольная сумма позволяет сравнить байты файла.</small>
        </section>
      </details>
    </header>
    {preview==='image'&&<DocumentImage document={document} workspaceId={workspaceId} className="document-full-image"/>}
    {preview==='pdf'&&(showPdf?<PdfDocumentPreview key={document.id} documentId={document.id} workspaceId={workspaceId} title={document.title} onClose={()=>setShowPdf(false)}/>:<button className="document-pdf-launch" type="button" onClick={()=>setShowPdf(true)}><FileText size={44}/><b>Открыть PDF в карточке</b><span>{fileSize(document.size)}</span></button>)}
    {!preview&&<div className="media-file-placeholder"><FileText size={40}/><p>{document.demo?'Файл учебной записи':'Файл доступен для скачивания'}</p></div>}
    <div className="media-actions"><a className="button primary" href={transport.url(mediaDocumentUrl(document.id,workspaceId))} download><Download size={17}/>Скачать файл</a>{preview==='image'&&<a className="button secondary" href={transport.url(mediaDocumentUrl(document.id,workspaceId,true))} target="_blank" rel="noreferrer"><ExternalLink size={17}/>Открыть отдельно</a>}{mayLink&&<button className="button secondary" disabled={busy} onClick={()=>setLinking(!linking)}><Link2 size={17}/>{linking?'Закрыть связи':'Связать с записями'}</button>}</div>
    <section className="document-revisions"><h4>Редакции и оригиналы</h4><p>Открыт конкретный файл. Переход к другой редакции не меняет документы в поданных и принятых делах.</p>{revisions.map(item=><article key={item.id} className={item.id===document.id?'is-current':''}><div><b>{item.revisionRestricted?'Конкретный оригинал':item.revision?'Редакция '+item.revision.number:'Ранее загруженный оригинал'}{item.id===document.id?' · открыт':''}</b><p>{item.filename} · {fileSize(item.size)} · {date(item.uploadedAt)}</p>{!item.revisionRestricted&&item.revision?.createdBy?<small>Добавил: {item.revision.createdBy}</small>:<small>Автор загрузки не сохранён в прежней записи.</small>}{!item.revisionRestricted&&item.revision?.reason&&<p>{item.revision.reason}</p>}</div><div className="media-actions">{item.id!==document.id&&<button className="button secondary" type="button" onClick={()=>(onOpenDocument||onOpenRecord)(item.id)}>Открыть файл</button>}<a className="button secondary" href={transport.url(mediaDocumentUrl(item.id,workspaceId))} download>Скачать</a></div></article>)}{blockedReason&&<p className="media-validity">{blockedReason}</p>}{!blockedReason&&onCommitted&&onRefresh&&<button type="button" className="button secondary" disabled={busy} onClick={()=>setRevising(!revising)}><Upload size={17}/>{revising?'Закрыть новую редакцию':'Добавить редакцию'}</button>}</section>
    {revising&&onCommitted&&onRefresh&&<DocumentRevisionForm key={JSON.stringify([meta.workspaceId,meta.membershipId,meta.membershipVersion,document.id])} document={document} head={head} meta={meta} canAppend={revisionPermission?.append===true} permissionReason={blockedReason} entityName={state.entities.find(item=>item.id===document.entityId)?.name||'Объект документа'} isContextCurrent={isContextCurrent} onCommitted={onCommitted} onOpenDocument={onOpenDocument||onOpenRecord} onRefresh={onRefresh} onClose={()=>setRevising(false)}/>}
    {document.validUntil&&<p className={document.validUntil<today()?'media-warning':'media-validity'}><CalendarClock size={18}/>Срок действия: {date(document.validUntil)}{document.validUntil<today()?' · срок прошёл':''}</p>}
    <section className="document-backlinks"><h4>Где используется</h4>{links.map(link=><button key={link.id+link.relationship} type="button" onClick={()=>onOpenRecord(link.id)}><Link2 size={17}/><span><b>{link.title}</b><small>{link.relationship} · {kindLabels[link.kind]}</small></span></button>)}{!links.length&&<p>Связанные записи недоступны.</p>}</section>
    {linking&&mayLink&&<DocumentLinkForm associationIndex={associationIndex} document={document} onSubmit={onSubmit} busy={busy} onClose={()=>setLinking(false)}/>}
    <section className="media-source"><b>Источник</b><p>{document.source}</p><span>Доступ: {document.visibility==='staff'?'сотрудники':document.visibility==='members'?'участники пространства':'общедоступные сведения'}</span><p>Состав данных: {DOCUMENT_DATA_CLASSES.find(item=>item.value===document.dataClass)?.label || 'Не указан для ранее загруженного документа'}</p></section>
    {error&&<p className="media-error" role="alert">{error}</p>}
  </article>;
}
export default function DocumentLibrary({state,meta,recordId,descendants=false,compact=false,onSubmit,onOpenRecord,onOpenDocument,onUpload,busy=false,error=''}:{state:WorkspaceState;meta:WorkspaceMeta;recordId?:string;descendants?:boolean;compact?:boolean;onSubmit:(mutation:Mutation)=>Promise<boolean>;onOpenRecord:(id:string)=>void;onOpenDocument?:(id:string)=>void;onUpload?:()=>void;busy?:boolean;error?:string}){
  const [query,setQuery]=useState(''),[filter,setFilter]=useState<'all'|'images'|'documents'|'expired'>('all'),[opened,setOpened]=useState<string|null>(null);
  const associationIndex=useMemo(()=>createDocumentAssociationIndex(state),[state]);
  const candidates=useMemo(()=>recordId?associationIndex.documents(recordId,descendants):state.documents,[state.documents,recordId,descendants,associationIndex]);
  const documents=useMemo(()=>candidates.filter(document=>(filter==='all'||filter==='images'&&documentPreviewKind(document)==='image'||filter==='documents'&&documentPreviewKind(document)!=='image'||filter==='expired'&&!!document.validUntil&&document.validUntil<today())&&(document.title+' '+document.filename+' '+document.category+' '+document.id).toLocaleLowerCase('ru').includes(query.toLocaleLowerCase('ru'))),[candidates,query,filter]);
  const open=(id:string)=>onOpenDocument?onOpenDocument(id):setOpened(id);
  return <section className={'document-library'+(compact?' compact':'')}>
    <header className="media-section-heading"><div><h2>Документы и изображения</h2><p>Файлы, связанные записи и сроки действия.</p></div>{onUpload&&<button className="button primary" disabled={busy} onClick={onUpload}><Upload size={17}/>Добавить файл</button>}</header>
    {!compact&&<><div className="media-filters" aria-label="Виды файлов">{([['all','Все файлы'],['images','Изображения'],['documents','Документы'],['expired','Срок прошёл']] as const).map(([id,label])=><button key={id} className={filter===id?'active':''} type="button" aria-pressed={filter===id} onClick={()=>setFilter(id)}>{label}</button>)}</div><label className="media-search"><Search size={17}/><input aria-label="Поиск документов и изображений" value={query} onChange={event=>setQuery(event.target.value)} placeholder="Название, категория или ID файла"/></label></>}
    <div className="media-document-grid">{documents.map(document=><article className="media-document-card" key={document.id}><button className="media-document-preview" onClick={()=>open(document.id)} aria-label={'Просмотреть '+document.title}>{documentPreviewKind(document)==='image'?<DocumentImage document={document} workspaceId={meta.workspaceId||''}/>:<><FileText size={38}/><span>{document.mime==='application/pdf'?'PDF':document.filename.split('.').pop()?.toUpperCase()||'ФАЙЛ'}</span></>}</button><div className="media-document-body"><span className="media-category">{document.category}</span><button className="media-title" type="button" onClick={()=>open(document.id)}>{document.title}</button><p>{document.filename}</p><p>{document.revisionRestricted?'Конкретный оригинал':document.revision?'Редакция '+document.revision.number:'Ранее загруженный оригинал'} · {date(document.uploadedAt)} · {fileSize(document.size)}</p>{document.validUntil&&document.validUntil<today()&&<span className="media-expired"><CircleAlert size={15}/>Срок действия прошёл</span>}<span className="media-link-count"><Link2 size={14}/>{associationIndex.backlinks(document.id).length} связей</span></div></article>)}</div>
    {!documents.length&&<div className="media-empty"><FileText size={28}/><h3>{query||filter!=='all'?'Файлы не найдены':'Файлы ещё не добавлены'}</h3><p>{query||filter!=='all'?'Измените поиск или фильтр.':'Добавьте фотографию объекта, акт, схему или другой документ.'}</p></div>}
    {opened&&<Modal title="Документ и связи" onClose={()=>setOpened(null)} wide><DocumentDetails state={state} meta={meta} documentId={opened} onSubmit={onSubmit} onOpenRecord={id=>{setOpened(null);onOpenRecord(id)}} busy={busy} error={error}/></Modal>}
  </section>;
}
