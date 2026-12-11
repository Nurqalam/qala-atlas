#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { randomUUID,createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import { verifyRelease } from '../server/verify-release.mjs';
import { checkReadiness } from '../server/healthcheck.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),directory=path.join(root,'outputs/v028-kit-tests',randomUUID()),sha=bytes=>createHash('sha256').update(bytes).digest('hex');
await fs.mkdir(path.join(directory,'server'),{recursive:true});
const files=[];
for(const name of ['package.json','package-lock.json','Dockerfile','scripts/standalone-server.mjs','scripts/standalone-storage.mjs','server/qala-server.sh']) {
  const bytes=await fs.readFile(path.join(root,name));await fs.mkdir(path.dirname(path.join(directory,name)),{recursive:true});await fs.writeFile(path.join(directory,name),bytes);files.push({path:name,bytes:bytes.length,sha256:sha(bytes)});
}
files.sort((a,b)=>a.path.localeCompare(b.path));const sourceManifest=Buffer.from(JSON.stringify({files}));await fs.writeFile(path.join(directory,'SOURCE_MANIFEST.json'),sourceManifest);
const version=JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8')).version;
const release={format:'qala-node-release-v1',version,profile:'standalone-node-v1',schemaVersion:1,sourceTreeSha256:sha(files.map(file=>file.path+'\0'+file.sha256+'\0'+file.bytes+'\n').join('')),sourceManifestSha256:sha(sourceManifest),files};
const releaseFile=path.join(directory,'server/RELEASE.json');await fs.writeFile(releaseFile,JSON.stringify(release));
const groups=[];
assert.equal((await verifyRelease(directory)).status,'PASS');groups.push('exact-source-and-lock-identity');
await fs.writeFile(path.join(directory,'foreign.txt'),'extra');await assert.rejects(verifyRelease(directory),/Unknown release bundle file/);await fs.unlink(path.join(directory,'foreign.txt'));groups.push('unknown-file-refused');
await fs.appendFile(path.join(directory,'Dockerfile'),'\n# tampered');await assert.rejects(verifyRelease(directory),/bytes\/hash mismatch/);await fs.writeFile(path.join(directory,'Dockerfile'),await fs.readFile(path.join(root,'Dockerfile')));groups.push('tampered-source-refused');
await fs.writeFile(path.join(directory,'SOURCE_MANIFEST.json'),'tampered');await assert.rejects(verifyRelease(directory),/manifest checksum mismatch/);await fs.writeFile(path.join(directory,'SOURCE_MANIFEST.json'),sourceManifest);groups.push('tampered-manifest-refused');
await fs.writeFile(releaseFile,JSON.stringify({...release,profile:'future-node-v2'}));await assert.rejects(verifyRelease(directory),/Unsupported/);await fs.writeFile(releaseFile,JSON.stringify(release));groups.push('unknown-profile-refused');
const bash=spawnSync('bash',['-n','server/qala-server.sh'],{cwd:root,encoding:'utf8',windowsHide:true});if(bash.error) throw bash.error;assert.equal(bash.status,0,bash.stderr);groups.push('bash-syntax');
// A transport-only HTTP fixture proves Host/body/timeout behavior. It does not
// substitute for the real application's readiness/auth/database HTTP suite.
let healthMode='ready',receivedHost;
const healthServer=http.createServer((request,response)=>{
  receivedHost=request.headers.host;assert.equal(request.url,'/api/health/ready');
  response.setHeader('content-type','application/json');
  if(healthMode==='timeout'){setTimeout(()=>response.end('{"ready":true}'),100);return;}
  response.end(healthMode==='ready'?'{"ready":true}':healthMode==='unready'?'{"ready":false}':' '.repeat(65537));
});
await new Promise(resolve=>healthServer.listen(0,'127.0.0.1',resolve));
try {
  const options={baseUrl:'https://future-tls.synthetic.invalid',port:healthServer.address().port,timeoutMs:1000};
  assert.equal(await checkReadiness(options),true);assert.equal(receivedHost,'future-tls.synthetic.invalid');
  healthMode='unready';assert.equal(await checkReadiness(options),false);
  healthMode='oversize';assert.equal(await checkReadiness(options),false);
  healthMode='timeout';assert.equal(await checkReadiness({...options,timeoutMs:10}),false);
}finally{await new Promise(resolve=>healthServer.close(resolve));}
groups.push('native-health-trusted-host-and-failclosed-body-timeout');
const docker=spawnSync('docker',['--version'],{encoding:'utf8',windowsHide:true});
const report={status:'PASS',groups,groupCount:groups.length,bash:{exitCode:bash.status,stdout:bash.stdout,stderr:bash.stderr},linuxDocker:{status:docker.error?'NOT_RUN':'AVAILABLE_NOT_RUN',reason:docker.error?.code??'This check does not build or run a Docker image.',stdout:docker.stdout??'',stderr:docker.stderr??''},limits:['Release fixture verifies real source files and tampering protections; Linux image/auth/storage functionality requires server/qala-server.sh stage/check on Linux.']};
await fs.writeFile(path.join(directory,'result.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
