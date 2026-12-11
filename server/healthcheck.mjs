#!/usr/bin/env node
// Docker probes internal loopback. Native HTTP preserves the exact trusted Host
// for future HTTPS config; Fetch implementations can replace a custom Host.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export function checkReadiness({baseUrl,port=3000,timeoutMs=4000}) {
  const trustedHost=new URL(baseUrl).host;
  return new Promise(resolve=>{
    let finished=false;
    const finish=value=>{if(finished)return;finished=true;resolve(value);};
    const request=http.request({hostname:'127.0.0.1',port,path:'/api/health/ready',method:'GET',headers:{Host:trustedHost},timeout:timeoutMs},response=>{
      if(response.statusCode!==200){response.resume();finish(false);return;}
      const chunks=[];let size=0;
      response.on('data',bytes=>{size+=bytes.length;if(size>65536){request.destroy();finish(false);}else chunks.push(bytes);});
      response.on('error',()=>finish(false));
      response.on('end',()=>{try{finish(JSON.parse(Buffer.concat(chunks).toString('utf8')).ready===true);}catch{finish(false);}});
    });
    request.on('error',()=>finish(false));request.on('timeout',()=>{request.destroy();finish(false);});request.end();
  });
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const config=process.env.QALA_CONFIG?JSON.parse(fs.readFileSync(process.env.QALA_CONFIG,'utf8')):{};
    if(!await checkReadiness({baseUrl:process.env.QALA_BASE_URL||config.baseUrl||'http://127.0.0.1:3000'}))process.exitCode=1;
  }catch{process.exitCode=1;}
}
