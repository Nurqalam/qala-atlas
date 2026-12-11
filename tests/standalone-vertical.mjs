// First production Node vertical before storage/auth integration.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { startProdServer } from 'vinext/server/prod-server';
const build = JSON.parse(await fs.readFile('outputs/latest-build-node.json','utf8'));
const { server, port } = await startProdServer({ outDir: build.artifact.root, host: '127.0.0.1', port: 0 });
const results=[];
try {
  const base = `http://127.0.0.1:${port}`;
  const response = await fetch(base+'/'); const html = await response.text();
  assert.equal(response.status,200); assert.match(html,/<html/u); results.push({path:'/',kind:'SSR',status:response.status,bytes:Buffer.byteLength(html)});
  const asset = html.match(/src="([^"]+\.js[^"]*)"/u)?.[1]; assert.ok(asset,'Real JS asset reference in SSR');
  const assetResponse=await fetch(new URL(asset,base));const bytes=await assetResponse.arrayBuffer();assert.equal(assetResponse.status,200);assert.ok(bytes.byteLength>0);results.push({path:asset,kind:'asset',status:assetResponse.status,bytes:bytes.byteLength});
  const rsc=await fetch(base+'/',{headers:{RSC:'1','Accept':'text/x-component'}});const payload=await rsc.text();assert.equal(rsc.status,200);assert.match(rsc.headers.get('content-type'),/text\/x-component/u);assert.ok(payload.length);results.push({path:'/',kind:'RSC',status:rsc.status,bytes:Buffer.byteLength(payload)});
  const api=await fetch(base+'/api/workspace');const failure=await api.json();assert.equal(api.status,401);assert.equal(failure.code,'AUTH_REQUIRED');results.push({path:'/api/workspace',kind:'API deny without identity',status:api.status,code:failure.code});
  const directory=path.dirname(build.receipt);await fs.writeFile(path.join(directory,'vertical.json'),JSON.stringify({completed:true,profile:'production-node',artifact:build.artifact.treeSha256,source:build.source,requests:results,limitations:['First vertical only; auth/storage integration follows'],disposed:true},null,2));
  console.log(JSON.stringify({completed:true,requests:results,proof:path.join(directory,'vertical.json')}));
} finally { await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve())); }
