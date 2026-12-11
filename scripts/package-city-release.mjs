import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createPackage,decodeZip,inspectCandidate,sha256,verifyPackage,exclusionReason } from './package-local-project.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),handoff=path.resolve(root,'../handoff-v023');
const tree=files=>sha256(Buffer.from([...files].sort((a,b)=>a.path.localeCompare(b.path)).map(f=>f.path+'\0'+f.sha256+'\0'+f.bytes+'\n').join('')));
const baseline=JSON.parse(await fs.readFile(path.join(handoff,'BASELINE-v022-review2-manifest.json'),'utf8'));
const protectedState=JSON.parse(await fs.readFile(path.join(handoff,'PROTECTED_BASELINES.json'),'utf8')),checked=[];
for(const item of protectedState.roots){const files=[];for(const f of item.files){const b=await fs.readFile(path.join(item.path,f.path));assert.equal(b.length,f.bytes);assert.equal(sha256(b),f.sha256,item.label+'/'+f.path);files.push({...f});}
  const names=[...new Set(execFileSync('git',['-C',item.path,'ls-files','--cached','--others','--exclude-standard','-z'],{encoding:'utf8',windowsHide:true}).split('\0').filter(Boolean))];assert.equal(names.length,files.length);assert.equal(tree(files),item.sourceTreeSha256);checked.push({label:item.label,path:item.path,files:files.length,sourceTreeSha256:tree(files),passed:true});}
for(const f of protectedState.artifacts){const b=await fs.readFile(f.path);assert.equal(b.length,f.bytes);assert.equal(sha256(b),f.sha256);checked.push({path:f.path,bytes:f.bytes,sha256:f.sha256,passed:true});}
await fs.writeFile(path.join(handoff,'evidence/protected-final.json'),JSON.stringify({checkedAt:new Date().toISOString(),scope:'Every protected source file, complete source inventory and all named packages; no databases/sessions read',checked},null,2)+'\n');
const created=await createPackage({root,output:path.join(handoff,'QALA-Atlas-0.23.0-source.zip')}),bytes=await fs.readFile(created.output),inspection=inspectCandidate(bytes,created.sha256,created.baseCommit),verified=await verifyPackage({archive:created.output,expectedSha256:created.sha256,expectedBase:created.baseCommit});
const files=inspection.manifest.files.filter(f=>!['SOURCE_STATE.json','PROJECT_INVENTORY.md'].includes(f.path)).map(({path,bytes,sha256})=>({path,bytes,sha256})),current=new Map(files.map(f=>[f.path,f])),previous=new Map(baseline.files.map(f=>[f.path,f]));
for(const f of baseline.files)assert.ok(current.has(f.path),'Accepted source removed: '+f.path);
for(const f of files.filter(f=>/^drizzle\/.*\.sql$/.test(f.path)&&previous.has(f.path)))assert.equal(f.sha256,previous.get(f.path).sha256,'Old migration modified');
const changed=files.filter(f=>f.sha256!==previous.get(f.path)?.sha256).map(f=>({...f,change:previous.has(f.path)?'modified':'added',previousSha256:previous.get(f.path)?.sha256||null}));
const raw=decodeZip(bytes);assert.equal(raw.size,inspection.manifest.files.length+2);
for(const f of files){assert.equal(exclusionReason(f.path),null);const b=raw.get('QALA_Atlas/'+f.path);assert.equal(b.length,f.bytes);assert.equal(sha256(b),f.sha256);assert.equal(sha256(await fs.readFile(path.join(root,f.path))),f.sha256);}
const manifest={format:'qala-city-full-source-v1',version:'0.23.0',acceptedBaseline:'0.22.0 REVIEW2',acceptedSourceTreeSha256:baseline.sourceTreeSha256,sourceTreeAlgorithm:baseline.sourceTreeAlgorithm,sourceTreeSha256:tree(files),sourceFiles:files.length,baseHead:created.baseCommit,preservedAcceptedPaths:815,deleted:[],files};
await fs.writeFile(path.join(handoff,'source-manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
await fs.writeFile(path.join(handoff,'changed-files.json'),JSON.stringify(changed,null,2)+'\n',{flag:'wx'});
await fs.writeFile(path.join(handoff,'CHANGED_FILES.txt'),changed.map(f=>f.change+'\t'+f.path).join('\n')+'\n',{flag:'wx'});
const zipCheck={passed:true,created,verified,sourceFiles:files.length,sourceTreeSha256:manifest.sourceTreeSha256,zipSha256:sha256(bytes),zipBytes:bytes.length,pathsSafe:true,duplicates:false,byteComparison:'Every archive source file equals final worktree and external manifest',excluded:'node_modules, caches, runtime, state, credentials, logs and user original files',protectedUnchanged:true};
await fs.writeFile(path.join(handoff,'evidence/zip-verification.json'),JSON.stringify(zipCheck,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(zipCheck));
