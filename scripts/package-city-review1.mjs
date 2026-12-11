// A separate REVIEW1 delivery: never overwrite the original candidate/evidence.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPackage,decodeZip,inspectCandidate,verifyPackage,sha256,exclusionReason } from './package-local-project.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),parent=path.resolve(root,'../handoff-v023'),handoff=path.join(parent,'review1'),evidence=path.join(handoff,'evidence');
const json=async p=>JSON.parse(await fs.readFile(p,'utf8'));
const tree=files=>sha256(Buffer.from([...files].sort((a,b)=>a.path.localeCompare(b.path)).map(f=>f.path+'\0'+f.sha256+'\0'+f.bytes+'\n').join('')));
const inputs=await json(path.join(parent,'REVIEW1_INPUTS.json')),baseline=await json(path.join(parent,'source-manifest.json')),protectedState=await json(path.join(parent,'PROTECTED_BASELINES.json'));
assert.equal(sha256(await fs.readFile(path.join(parent,'REVIEW1_INPUTS.json'))),'3891be4aca88d2546c2e10ab8dee269331399d70529f67c05bfa023ac5849614');
const checks=[];
for(const f of inputs.files){const b=await fs.readFile(path.join(parent,f.path));assert.equal(b.length,f.bytes,f.path);assert.equal(sha256(b),f.sha256,f.path);checks.push(f);}
await fs.writeFile(path.join(evidence,'review1-inputs-final.json'),JSON.stringify({passed:true,checkedAt:new Date().toISOString(),files:checks.length,inputManifestSha256:sha256(await fs.readFile(path.join(parent,'REVIEW1_INPUTS.json'))),scope:'Every input file listed by REVIEW1_INPUTS.json; originals read only',checked:checks},null,2)+'\n');
async function sourceNames(directory,prefix=''){
  const names=[];
  for(const entry of await fs.readdir(path.join(directory,prefix),{withFileTypes:true})){
    const relative=(prefix?prefix+'/':'')+entry.name;
    if(exclusionReason(relative))continue;
    assert.equal(entry.isSymbolicLink(),false,'Unexpected protected source reparse point: '+relative);
    if(entry.isDirectory())names.push(...await sourceNames(directory,relative));else if(entry.isFile())names.push(relative);
  }
  return names.sort((a,b)=>a.localeCompare(b));
}
const protectedChecks=[];
for(const item of protectedState.roots){
  const files=[];
  for(const f of item.files){const b=await fs.readFile(path.join(item.path,f.path));assert.equal(b.length,f.bytes);assert.equal(sha256(b),f.sha256,item.label+'/'+f.path);files.push({...f});}
  assert.deepEqual(await sourceNames(item.path),files.map(f=>f.path).sort((a,b)=>a.localeCompare(b)),'Complete protected eligible source inventory');
  assert.equal(tree(files),item.sourceTreeSha256);protectedChecks.push({label:item.label,path:item.path,files:files.length,sourceTreeSha256:tree(files),passed:true});
}
for(const f of protectedState.artifacts){const b=await fs.readFile(f.path);assert.equal(b.length,f.bytes);assert.equal(sha256(b),f.sha256);protectedChecks.push({...f,passed:true});}
await fs.writeFile(path.join(evidence,'protected-final.json'),JSON.stringify({passed:true,checkedAt:new Date().toISOString(),scope:'Every protected source byte and complete eligible filesystem source inventory, all named packages. No Git trust changes; excluded private/generated directories not opened.',checked:protectedChecks},null,2)+'\n');
const created=await createPackage({root,output:path.join(handoff,'QALA-Atlas-0.23.0-source.zip')}),bytes=await fs.readFile(created.output),inspection=inspectCandidate(bytes,created.sha256,created.baseCommit),verified=await verifyPackage({archive:created.output,expectedSha256:created.sha256,expectedBase:created.baseCommit});
const files=inspection.manifest.files.filter(f=>!['SOURCE_STATE.json','PROJECT_INVENTORY.md'].includes(f.path)).map(({path,bytes,sha256})=>({path,bytes,sha256}));
const frozen=await json(path.join(root,'outputs/v023-review1-verification/frozen-source.json'));assert.deepEqual(files,frozen.files);assert.equal(tree(files),frozen.sourceTreeSha256);
const previous=new Map(baseline.files.map(f=>[f.path,f])),current=new Map(files.map(f=>[f.path,f]));
for(const f of baseline.files)assert.ok(current.has(f.path),'Initial accepted source removed: '+f.path);
for(const f of files.filter(f=>/^drizzle\/.*\.sql$/.test(f.path)&&previous.has(f.path)))assert.equal(f.sha256,previous.get(f.path).sha256,'Old SQL modified');
const changed=files.filter(f=>f.sha256!==previous.get(f.path)?.sha256).map(f=>({...f,change:previous.has(f.path)?'modified':'added',previousSha256:previous.get(f.path)?.sha256||null}));
const raw=decodeZip(bytes); // Checks every local/central path, duplicate, CRC and payload.
assert.equal(raw.size,files.length+4);
for(const f of files){assert.equal(exclusionReason(f.path),null);const b=raw.get('QALA_Atlas/'+f.path);assert.equal(b.length,f.bytes);assert.equal(sha256(b),f.sha256);assert.ok(b.equals(await fs.readFile(path.join(root,f.path))));}
const manifest={format:'qala-city-review1-full-source-v1',version:'0.23.0',iteration:'REVIEW1',previousSourceFiles:848,previousSourceTreeSha256:inputs.sourceTreeSha256,sourceTreeAlgorithm:baseline.sourceTreeAlgorithm,sourceTreeSha256:tree(files),sourceFiles:files.length,baseHead:created.baseCommit,preservedInitialPaths:848,deleted:[],files};
for(const [name,value] of [['source-manifest.json',manifest],['changed-files.json',changed]])await fs.writeFile(path.join(handoff,name),JSON.stringify(value,null,2)+'\n',{flag:'wx'});
await fs.writeFile(path.join(handoff,'CHANGED_FILES.txt'),changed.map(f=>f.change+'\t'+f.path).join('\n')+'\n',{flag:'wx'});
const zipCheck={passed:true,created,verified,sourceFiles:files.length,sourceTreeSha256:manifest.sourceTreeSha256,zipSha256:sha256(bytes),zipBytes:bytes.length,entries:raw.size,pathsSafe:true,duplicates:false,crcEveryEntry:true,byteComparison:'Every ZIP source file equals frozen manifest and current source byte for byte',excluded:'dependencies, runtime, D1/R2 state, sessions, credentials, caches and logs',protectedUnchanged:true,reviewInputsUnchanged:true};
await fs.writeFile(path.join(evidence,'zip-verification.json'),JSON.stringify(zipCheck,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(zipCheck));
