// Package final authored source and an exact Node/Docker build context.
// Raw evidence and private runtime state are intentionally outside both ZIPs.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {inventory} from './operations-verify.mjs';
import {createPackage,decodeZip,inspectCandidate,encodeZip,sha256,safeRelative,checkSecrets,exclusionReason} from './package-local-project.mjs';
const root=path.resolve(fileURLToPath(new URL('../',import.meta.url)));
const handoff=path.resolve(root,'../handoff-v028'),delivery=path.join(handoff,'codex-result-r1');
const json=async p=>JSON.parse((await fs.readFile(p,'utf8')).replace(/^\uFEFF/u,''));
const save=async(p,v)=>fs.writeFile(p,JSON.stringify(v,null,2)+'\n',{flag:'wx'});
async function extractAndVerify(bytes,directory,expected) {
 const entries=decodeZip(bytes);await fs.mkdir(directory);
 for(const [name,b]of entries){assert.ok(name.startsWith('QALA_Atlas/'));const relative=safeRelative(name.slice(11));const target=path.join(directory,relative);await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,b,{flag:'wx'});}
 for(const f of expected){const b=await fs.readFile(path.join(directory,f.path));assert.equal(b.length,f.bytes,f.path);assert.equal(sha256(b),f.sha256,f.path);assert.ok(b.equals(await fs.readFile(path.join(root,f.path))),f.path);}
 return {entries:entries.size,crcEveryEntry:true,pathsSafe:true,allListedBytesExact:true,extraction:directory};
}
export async function packageDistrict({frozenSourceFile}) {
 assert.ok(path.isAbsolute(frozenSourceFile));const frozen=await json(frozenSourceFile),current=await inventory(root);assert.deepEqual(current,frozen,'Authored source changed since freeze');
 const baseline=await json(path.join(delivery,'BASELINE_SOURCE_MANIFEST.json'));assert.equal(baseline.files.length,1113);assert.equal(baseline.sourceTreeSha256,'d32fa680db3dd9f1e6689e9604631e82863b660820e0a3e139e1d499de54f856');assert.equal(sha256(await fs.readFile(path.join(delivery,'BASELINE_SOURCE_MANIFEST.json'))),'87119d2a8e9b31935ab34bb897b7519cb90f08ddf23d4c59ea50da86c981be8e');
 const now=new Map(current.files.map(f=>[f.path,f])),old=new Map(baseline.files.map(f=>[f.path,f]));for(const f of baseline.files)assert.ok(now.has(f.path),'Deleted accepted source: '+f.path);
 const changed=current.files.filter(f=>old.get(f.path)?.sha256!==f.sha256).map(f=>({...f,change:old.has(f.path)?'modified':'added',previousSha256:old.get(f.path)?.sha256??null}));
 const sourceManifest={format:'qala-full-source-v028-r1-v1',version:'0.28.0',sourceFiles:current.sourceFiles,sourceTreeSha256:current.sourceTreeSha256,sourceTreeAlgorithm:baseline.sourceTreeAlgorithm,baseHead:baseline.baseHead,baseline:{files:1113,treeSha256:baseline.sourceTreeSha256},deleted:[],files:current.files};
 const manifestBytes=Buffer.from(JSON.stringify(sourceManifest,null,2)+'\n');await fs.mkdir(delivery,{recursive:true});await fs.mkdir(path.join(delivery,'evidence'),{recursive:true});await fs.writeFile(path.join(delivery,'source-manifest.json'),manifestBytes,{flag:'wx'});await save(path.join(delivery,'changed-files.json'),changed);
 const source=await createPackage({root,output:path.join(delivery,'QALA-Atlas-0.28.0-r1-source.zip')}),sourceBytes=await fs.readFile(source.output),inspection=inspectCandidate(sourceBytes,source.sha256,baseline.baseHead);
 const inspectedFiles=inspection.manifest.files.filter(f=>!['SOURCE_STATE.json','PROJECT_INVENTORY.md'].includes(f.path)).map(({path,bytes,sha256})=>({path,bytes,sha256}));assert.deepEqual(inspectedFiles,current.files);
 const stamp=new Date().toISOString().replace(/[:.]/gu,'-'),extractRoot=path.join(root,'outputs','v028-r1-package-extract-'+stamp);await fs.mkdir(extractRoot);const sourceVerification=await extractAndVerify(sourceBytes,path.join(extractRoot,'source'),current.files);
 const release={format:'qala-node-release-v1',version:'0.28.0',profile:'standalone-node-v1',schemaVersion:1,sourceTreeSha256:current.sourceTreeSha256,sourceManifestSha256:sha256(manifestBytes),files:current.files};
 const releaseBytes=Buffer.from(JSON.stringify(release,null,2)+'\n');const serverEntries=[];
 for(const f of current.files){safeRelative(f.path);assert.equal(exclusionReason(f.path),null,f.path);const b=await fs.readFile(path.join(root,f.path));assert.equal(sha256(b),f.sha256);checkSecrets(f.path,b);serverEntries.push({name:'QALA_Atlas/'+f.path,bytes:b});}
 serverEntries.push({name:'QALA_Atlas/server/RELEASE.json',bytes:releaseBytes});serverEntries.push({name:'QALA_Atlas/SOURCE_MANIFEST.json',bytes:manifestBytes});
 const serverBytes=encodeZip(serverEntries),serverPath=path.join(delivery,'QALA-Atlas-0.28.0-r1-node-server.zip');await fs.writeFile(serverPath,serverBytes,{flag:'wx'});const serverVerification=await extractAndVerify(serverBytes,path.join(extractRoot,'server'),current.files);
 const decodedServer=decodeZip(serverBytes);assert.ok(decodedServer.get('QALA_Atlas/server/RELEASE.json').equals(releaseBytes));assert.ok(decodedServer.get('QALA_Atlas/SOURCE_MANIFEST.json').equals(manifestBytes));
 const result={status:'PASS',at:new Date().toISOString(),version:'0.28.0',profile:'standalone-node-v1',sourceIdentity:{files:current.sourceFiles,treeSha256:current.sourceTreeSha256,manifestSha256:sha256(manifestBytes)},source:{path:source.output,bytes:sourceBytes.length,sha256:sha256(sourceBytes),...sourceVerification},server:{path:serverPath,bytes:serverBytes.length,sha256:sha256(serverBytes),releaseManifestSha256:sha256(releaseBytes),...serverVerification},changed:{added:changed.filter(f=>f.change==='added').length,modified:changed.filter(f=>f.change==='modified').length,removed:0},privacy:{dependencyTrees:false,buildOutputs:false,runtimeState:false,credentials:false,rawLogs:false},machineSpecificNote:'Inherited documentation may describe prior Windows paths; no runtime machine data is packaged.'};
 await save(path.join(delivery,'server-manifest.json'),release);await save(path.join(delivery,'evidence/package-verification.json'),result);
 const members=bytes=>[...decodeZip(bytes)].map(([name,b])=>({path:name,bytes:b.length,sha256:sha256(b)})).sort((a,b)=>a.path.localeCompare(b.path));
 await save(path.join(delivery,'zip-members.json'),{format:'qala-v028-r1-zip-members-v1',source:{name:path.basename(source.output),bytes:sourceBytes.length,sha256:sha256(sourceBytes),members:members(sourceBytes)},server:{name:path.basename(serverPath),bytes:serverBytes.length,sha256:sha256(serverBytes),members:members(serverBytes)}});
 const checksumNames=['QALA-Atlas-0.28.0-r1-source.zip','QALA-Atlas-0.28.0-r1-source.zip.manifest.json','QALA-Atlas-0.28.0-r1-node-server.zip','source-manifest.json','server-manifest.json','changed-files.json','zip-members.json','evidence/package-verification.json'];
 const checksumLines=[];for(const name of checksumNames)checksumLines.push(sha256(await fs.readFile(path.join(delivery,name)))+'  '+name+'\n');
 await fs.writeFile(path.join(delivery,'SHA256SUMS.txt'),checksumLines.join(''),{flag:'wx'});
 assert.deepEqual(await inventory(root),frozen);return result;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))console.log(JSON.stringify(await packageDistrict({frozenSourceFile:path.resolve(process.argv[2])})));
