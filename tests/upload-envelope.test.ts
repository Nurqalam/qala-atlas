import test from 'node:test';
import assert from 'node:assert/strict';
import nextConfig from '../next.config.ts';
import { parseBodySizeLimit } from '../node_modules/vinext/dist/config/next-config.js';
import { handleProgressiveServerActionRequest, readActionFormDataWithLimit } from '../node_modules/vinext/dist/server/app-server-action-execution.js';

// Exercise the installed framework path that inspects multipart requests before
// dispatching /api/documents. The application still checks each file separately.
const configuredLimit=parseBodySizeLimit(nextConfig.experimental?.serverActions?.bodySizeLimit);
function uploadRequest(fileBytes:number,origin='https://qala.example') {
  const form=new FormData();
  form.set('file',new Blob([new Uint8Array(fileBytes)],{type:'application/pdf'}),'document.pdf');
  form.set('entityId','building-18');form.set('title','Материал обследования');form.set('visibility','staff');
  return new Request('https://qala.example/api/documents',{method:'POST',headers:{host:'qala.example',origin},body:form});
}
async function beforeRoute(request:Request,maxActionBodySize:number) {
  return handleProgressiveServerActionRequest({
    actionId:null,allowedOrigins:[],cleanPathname:'/api/documents',clearRequestContext(){},
    contentType:request.headers.get('content-type')!,decodeAction:async()=>null,decodeFormState:async()=>undefined,
    getAndClearPendingCookies:()=>[],getDraftModeCookieHeader:()=>null,hasPageRoute:false,
    maxActionBodySize,middlewareHeaders:null,readFormDataWithLimit:readActionFormDataWithLimit,
    reportRequestError(error){throw error},request,setHeadersAccessPhase:phase=>phase,
  });
}

test('multipart upload above 1 MB reaches its API route under the configured framework envelope',async()=>{
  const oldRequest=uploadRequest(1_100_000),oldResult=await beforeRoute(oldRequest,parseBodySizeLimit(undefined));
  assert.ok(oldResult instanceof Response);assert.equal(oldResult.status,413);assert.equal(await oldResult.text(),'Payload Too Large');
  void oldRequest.body?.cancel();
  const request=uploadRequest(1_100_000),result=await beforeRoute(request,configuredLimit);
  assert.equal(result,null);
  const remaining=await request.formData();assert.equal((remaining.get('file') as File).size,1_100_000);
});

test('a full 15 MB file plus multipart fields survives framework parsing without consuming the route body',async()=>{
  const fileBytes=15*1024*1024,request=uploadRequest(fileBytes),result=await beforeRoute(request,configuredLimit);
  assert.equal(result,null);
  const form=await request.formData();assert.equal((form.get('file') as File).size,fileBytes);assert.equal(form.get('entityId'),'building-18');assert.equal(form.get('title'),'Материал обследования');
});

test('the multipart envelope remains bounded and retains framework origin checks',async()=>{
  const oversized=uploadRequest(16*1024*1024),limitResult=await beforeRoute(oversized,configuredLimit);
  assert.ok(limitResult instanceof Response);assert.equal(limitResult.status,413);void oversized.body?.cancel();
  const foreignOrigin=uploadRequest(1024,'https://foreign.example'),originResult=await beforeRoute(foreignOrigin,configuredLimit);
  assert.ok(originResult instanceof Response);assert.equal(originResult.status,403);void foreignOrigin.body?.cancel();
});
