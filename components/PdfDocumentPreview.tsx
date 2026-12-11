'use client';
import { useWorkspaceTransport } from './WorkspaceContext';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ChevronLeft, ChevronRight, Download, LoaderCircle, Minus, Plus, RotateCw, X } from 'lucide-react';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { mediaDocumentUrl } from '@/lib/document-preview';
import { PDF_MAX_CANVAS_PIXELS, PDF_MAX_ZOOM, PDF_MIN_ZOOM, PDF_PREVIEW_ASSET_ROOT, PDF_PREVIEW_VERSION, PDF_PREVIEW_WORKER_URL, pdfPreviewDimensions, pdfPreviewError } from '@/lib/pdf-preview';

export default function PdfDocumentPreview({documentId,workspaceId,title,onClose}:{documentId:string;workspaceId:string;title:string;onClose?:()=>void}) {
  const transport=useWorkspaceTransport();
  const [pdf,setPdf]=useState<PDFDocumentProxy|null>(null),[pageNumber,setPageNumber]=useState(1),[pageInput,setPageInput]=useState('1'),[zoom,setZoom]=useState(1),[width,setWidth]=useState(640);
  const [loading,setLoading]=useState(true),[rendering,setRendering]=useState(false),[progress,setProgress]=useState<number|null>(null),[loadError,setLoadError]=useState(''),[renderError,setRenderError]=useState(''),[attempt,setAttempt]=useState(0);
  const canvasRef=useRef<HTMLCanvasElement>(null),containerRef=useRef<HTMLDivElement>(null),renderTaskRef=useRef<RenderTask|null>(null);

  useEffect(()=>{
    let cancelled=false,task:PDFDocumentLoadingTask|null=null;
    setPdf(null);setLoading(true);setLoadError('');setRenderError('');setProgress(null);setPageNumber(1);setPageInput('1');
    void(async()=>{
      try {
        const library=await import('pdfjs-dist');if(cancelled)return;
        if(library.version!==PDF_PREVIEW_VERSION)throw new Error('PDF preview assets version mismatch');
        const url=new URL(transport.url(mediaDocumentUrl(documentId,workspaceId,true)),window.location.href),workerUrl=new URL(PDF_PREVIEW_WORKER_URL,window.location.href);
        if(url.origin!==window.location.origin||workerUrl.origin!==window.location.origin)throw new Error('PDF preview requires same-origin resources');
        // Public asset bytes bypass Vite/Vinext's browser development transforms.
        library.GlobalWorkerOptions.workerSrc=workerUrl.href;
        const options={url:url.href,withCredentials:true,disableRange:true,enableXfa:false,isEvalSupported:false,disableWorkerRendering:true,
          cMapUrl:PDF_PREVIEW_ASSET_ROOT+'cmaps/',cMapPacked:true,standardFontDataUrl:PDF_PREVIEW_ASSET_ROOT+'standard_fonts/',
          wasmUrl:PDF_PREVIEW_ASSET_ROOT+'wasm/',iccUrl:PDF_PREVIEW_ASSET_ROOT+'iccs/',useWorkerFetch:true,
          canvasMaxAreaInBytes:PDF_MAX_CANVAS_PIXELS*4,maxImageSize:32_000_000,stopAtErrors:true};
        task=library.getDocument(options);
        task.onProgress=({loaded,total}:{loaded:number;total:number})=>{if(!cancelled)setProgress(total>0?Math.min(99,Math.round(loaded/total*100)):null)};
        task.onPassword=()=>{if(!cancelled){setLoadError(pdfPreviewError({name:'PasswordException'}));setLoading(false);}void task?.destroy().catch(()=>{});};
        const loaded=await task.promise;if(cancelled)return;
        setPdf(loaded);setLoading(false);setProgress(null);
      }catch(error){if(!cancelled){setLoadError(previous=>previous||pdfPreviewError(error));setLoading(false);}}
    })();
    return()=>{cancelled=true;renderTaskRef.current?.cancel();void task?.destroy().catch(()=>{});};
  },[documentId,workspaceId,attempt,transport]);

  useEffect(()=>{
    const container=containerRef.current;if(!container)return;
    const update=()=>setWidth(Math.max(180,container.clientWidth-32));update();
    const observer=new ResizeObserver(update);observer.observe(container);return()=>observer.disconnect();
  },[]);

  useEffect(()=>{
    if(!pdf)return;
    let cancelled=false,task:RenderTask|null=null;
    setRendering(true);setRenderError('');
    void(async()=>{
      try {
        const previous=renderTaskRef.current;previous?.cancel();await previous?.promise.catch(()=>{});if(cancelled)return;
        const page=await pdf.getPage(pageNumber);if(cancelled)return;
        const canvas=canvasRef.current;if(!canvas)return;
        const original=page.getViewport({scale:1}),dimensions=pdfPreviewDimensions(original.width,original.height,width,zoom,window.devicePixelRatio);
        const viewport=page.getViewport({scale:dimensions.renderScale});
        canvas.width=dimensions.width;canvas.height=dimensions.height;canvas.style.width=dimensions.displayWidth+'px';canvas.style.height=dimensions.displayHeight+'px';
        task=page.render({canvas,viewport,background:'#ffffff'});renderTaskRef.current=task;
        await task.promise;if(!cancelled)setRendering(false);
      }catch(error){if(!cancelled){setRenderError(pdfPreviewError(error));setRendering(false);}}
    })();
    return()=>{cancelled=true;task?.cancel();};
  },[pdf,pageNumber,width,zoom]);

  const totalPages=pdf?.numPages||0,error=loadError||renderError;
  const selectPage=(page:number)=>{const next=Math.min(totalPages,Math.max(1,page));if(!Number.isInteger(next)||!totalPages)return;setPageNumber(next);setPageInput(String(next));};
  function goToPage(event?:FormEvent){event?.preventDefault();const next=Number(pageInput);if(Number.isInteger(next)&&next>=1&&next<=totalPages)selectPage(next);else setPageInput(String(pageNumber));}
  return <section className="pdf-preview" aria-label={'Просмотр PDF: '+title}>
    <div className="pdf-preview-toolbar">
      <div className="pdf-page-controls"><button type="button" className="pdf-tool" title="Предыдущая страница" aria-label="Предыдущая страница" disabled={!pdf||pageNumber<=1||loading} onClick={()=>selectPage(pageNumber-1)}><ChevronLeft size={19}/></button><form onSubmit={goToPage}><label>Страница <input aria-label="Номер страницы PDF" inputMode="numeric" pattern="[0-9]*" value={pageInput} disabled={!pdf||loading} onChange={event=>setPageInput(event.target.value)} onBlur={()=>goToPage()}/></label><span>из {totalPages||'—'}</span></form><button type="button" className="pdf-tool" title="Следующая страница" aria-label="Следующая страница" disabled={!pdf||pageNumber>=totalPages||loading} onClick={()=>selectPage(pageNumber+1)}><ChevronRight size={19}/></button></div>
      <div className="pdf-zoom-controls"><button type="button" className="pdf-tool" aria-label="Уменьшить PDF" disabled={!pdf||zoom<=PDF_MIN_ZOOM} onClick={()=>setZoom(value=>Math.max(PDF_MIN_ZOOM,value-.25))}><Minus size={17}/></button><output aria-label="Масштаб PDF">{Math.round(zoom*100)}%</output><button type="button" className="pdf-tool" aria-label="Увеличить PDF" disabled={!pdf||zoom>=PDF_MAX_ZOOM} onClick={()=>setZoom(value=>Math.min(PDF_MAX_ZOOM,value+.25))}><Plus size={17}/></button><button type="button" className="pdf-tool pdf-fit" disabled={!pdf} onClick={()=>setZoom(1)}>По ширине</button></div>
      {onClose&&<button type="button" className="pdf-tool" aria-label="Закрыть просмотр PDF" title="Закрыть просмотр" onClick={onClose}><X size={18}/></button>}
    </div>
    <div className={'pdf-canvas-container'+(rendering?' is-rendering':'')} ref={containerRef} aria-busy={loading||rendering}>
      {(loading||rendering)&&<div className="pdf-loading" role="status"><LoaderCircle size={24}/><span>{loading?'Загрузка PDF'+(progress!==null?' · '+progress+'%':''):'Подготовка страницы '+pageNumber}</span></div>}
      {error&&<div className="pdf-preview-error" role="alert"><p>{error}</p><div className="media-actions"><button type="button" className="button secondary" onClick={()=>setAttempt(value=>value+1)}><RotateCw size={16}/>Повторить</button><a className="button primary" href={transport.url(mediaDocumentUrl(documentId,workspaceId))} download><Download size={16}/>Скачать файл</a></div></div>}
      <canvas ref={canvasRef} hidden={!pdf||!!error} aria-label={'Страница '+pageNumber+' из '+totalPages+' · '+title} role="img"/>
    </div>
    <p className="pdf-preview-caption" aria-live="polite">{pdf&&!error&&!rendering?'Страница '+pageNumber+' из '+totalPages:'PDF · '+title}</p>
  </section>;
}
