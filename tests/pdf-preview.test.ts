import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PDF_MAX_CANVAS_PIXELS, PDF_MAX_CANVAS_SIDE, PDF_MAX_DISPLAY_SIDE, PDF_PREVIEW_VERSION, PDF_PREVIEW_WORKER_URL, pdfPreviewDimensions, pdfPreviewError } from '../lib/pdf-preview.ts';

test('PDF bitmap allocation stays bounded for large pages, high-density screens and extreme aspect ratios',()=>{
  for(const [width,height,container,zoom,density] of [[595,842,800,1,1],[595,842,1200,2,4],[100_000,1_000_000,900,2,8],[1,1_000_000,800,1,2],[1_000_000,1,800,1,2],[10,10,Infinity,Infinity,Infinity]]) {
    const result=pdfPreviewDimensions(width,height,container,zoom,density);
    assert.ok(result.width>0&&result.height>0);assert.ok(result.width<=PDF_MAX_CANVAS_SIDE);assert.ok(result.height<=PDF_MAX_CANVAS_SIDE);assert.ok(result.width*result.height<=PDF_MAX_CANVAS_PIXELS);
    assert.ok(result.displayWidth<=PDF_MAX_DISPLAY_SIDE);assert.ok(result.displayHeight<=PDF_MAX_DISPLAY_SIDE);assert.ok(Number.isFinite(result.renderScale));
  }
  assert.throws(()=>pdfPreviewDimensions(0,842,800,1));assert.throws(()=>pdfPreviewDimensions(Infinity,842,800,1));assert.throws(()=>pdfPreviewDimensions(595,NaN,800,1));
  assert.throws(()=>pdfPreviewDimensions(1e-320,1e-320,800,1));
  assert.deepEqual(pdfPreviewDimensions(595,842,800,10,2),pdfPreviewDimensions(595,842,800,2,2));assert.deepEqual(pdfPreviewDimensions(595,842,800,-5,2),pdfPreviewDimensions(595,842,800,.5,2));
});

test('PDF reader errors give a usable download fallback without exposing internal server messages',()=>{
  assert.match(pdfPreviewError({name:'PasswordException'}),/паролем/);assert.match(pdfPreviewError({status:404,message:'bucket-private/key'}),/недоступен/);assert.match(pdfPreviewError({name:'InvalidPDFException'}),/структуру PDF/);
  assert.ok(!pdfPreviewError(new Error('bucket-private/key')).includes('bucket-private'));
});

test('local PDF preview resources match the pinned parser version and omit scripting engines',async()=>{
  const source=new URL('../node_modules/pdfjs-dist/',import.meta.url),local=new URL('../public/pdfjs/'+PDF_PREVIEW_VERSION+'/',import.meta.url);
  const installed=JSON.parse(await readFile(new URL('package.json',source),'utf8')) as {version:string};assert.equal(installed.version,PDF_PREVIEW_VERSION);
  const wasmFiles=await readdir(new URL('wasm/',local));assert.ok(!wasmFiles.some(filename=>/quickjs|sandbox/i.test(filename)));
  for(const filename of ['cmaps/Adobe-Korea1-UCS2.bcmap','standard_fonts/LiberationSans-Regular.ttf','wasm/openjpeg.wasm','wasm/jbig2.wasm','wasm/qcms_bg.wasm','iccs/CGATS001Compat-v2-micro.icc','LICENSE']) {
    const [expected,actual]=await Promise.all([readFile(new URL(filename,source)),readFile(new URL(filename,local))]);assert.deepEqual(actual,expected,filename);
  }
  assert.equal(PDF_PREVIEW_WORKER_URL,'/pdfjs/'+installed.version+'/pdf.worker.min.mjs');
  const [packageWorker,staticWorker]=await Promise.all([readFile(new URL('build/pdf.worker.min.mjs',source)),readFile(new URL('pdf.worker.min.mjs',local))]);
  assert.deepEqual(staticWorker,packageWorker,'The public worker must be original package bytes, without development transforms.');
  assert.ok(!staticWorker.includes(Buffer.from('@vite/client')));assert.ok(!staticWorker.includes(Buffer.from('vinext/dev-error-overlay')));
});
