export const PDF_PREVIEW_VERSION='6.5.438';
export const PDF_PREVIEW_ASSET_ROOT='/pdfjs/'+PDF_PREVIEW_VERSION+'/';
export const PDF_PREVIEW_WORKER_URL=PDF_PREVIEW_ASSET_ROOT+'pdf.worker.min.mjs';
export const PDF_MAX_CANVAS_PIXELS=6_000_000;
export const PDF_MAX_CANVAS_SIDE=4096;
export const PDF_MAX_DISPLAY_SIDE=8192;
export const PDF_MIN_ZOOM=.5;
export const PDF_MAX_ZOOM=2;

/** Bound both the visible page and its backing bitmap before allocating a canvas. */
export function pdfPreviewDimensions(pageWidth:number,pageHeight:number,containerWidth:number,zoom:number,devicePixelRatio=1) {
  if(!Number.isFinite(pageWidth)||!Number.isFinite(pageHeight)||pageWidth<=0||pageHeight<=0)throw new Error('Invalid PDF page dimensions');
  const available=Math.min(1600,Math.max(180,Number.isFinite(containerWidth)?containerWidth:640));
  const magnification=Math.min(PDF_MAX_ZOOM,Math.max(PDF_MIN_ZOOM,Number.isFinite(zoom)?zoom:1));
  const displayScale=Math.min(available/pageWidth*magnification,PDF_MAX_DISPLAY_SIDE/pageWidth,PDF_MAX_DISPLAY_SIDE/pageHeight);
  const displayWidth=pageWidth*displayScale,displayHeight=pageHeight*displayScale;
  if(!Number.isFinite(displayScale)||displayScale<=0||!Number.isFinite(displayWidth)||!Number.isFinite(displayHeight)||displayWidth<=0||displayHeight<=0)throw new Error('Invalid PDF page dimensions');
  const density=Math.min(2,Math.max(1,Number.isFinite(devicePixelRatio)?devicePixelRatio:1),PDF_MAX_CANVAS_SIDE/displayWidth,PDF_MAX_CANVAS_SIDE/displayHeight,Math.sqrt(PDF_MAX_CANVAS_PIXELS/(displayWidth*displayHeight)));
  const width=Math.max(1,Math.floor(displayWidth*density)),height=Math.max(1,Math.floor(displayHeight*density));
  return {displayWidth,displayHeight,width,height,renderScale:displayScale*density};
}

export function pdfPreviewError(error:unknown):string {
  const value=error&&typeof error==='object'?error as {name?:string;status?:number}:{};
  if(value.name==='PasswordException')return 'Документ защищён паролем. Скачайте файл и откройте его в приложении для PDF.';
  if(value.status===401||value.status===403||value.status===404||value.name==='MissingPDFException')return 'Файл недоступен. Обновите карточку и проверьте доступ к документу.';
  if(value.name==='InvalidPDFException')return 'Не удалось прочитать структуру PDF. Скачайте исходный файл для проверки.';
  return 'Не удалось показать PDF. Повторите попытку или скачайте исходный файл.';
}
