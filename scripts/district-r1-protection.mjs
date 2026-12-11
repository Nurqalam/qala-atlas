// Read-only preservation of the original 0.28 delivery and independent review.
// Private files are hashed as bytes without decoding their values.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {verifyDistrictProtection} from './district-protection.mjs';
const root=path.resolve(fileURLToPath(new URL('../',import.meta.url)));
const handoff=path.resolve(root,'../handoff-v028'),delivery=path.join(handoff,'codex-result-r1');
const sha=b=>createHash('sha256').update(b).digest('hex');
const json=async p=>JSON.parse((await fs.readFile(p,'utf8')).replace(/^\uFEFF/u,''));
const cache=new Map();
async function hash(p){const key=path.resolve(p);if(!cache.has(key)){const b=await fs.readFile(key);cache.set(key,{bytes:b.length,sha256:sha(b)});}return cache.get(key);}
async function capture(base){
 const files=[],links=[],directories=[];
 async function walk(rel=''){
  for(const e of await fs.readdir(path.join(base,rel),{withFileTypes:true})){
   const name=rel?rel+'/'+e.name:e.name,p=path.join(base,name);
   if(e.isSymbolicLink()){
    let realpath=null;try{realpath=await fs.realpath(p);}catch(error){if(error.code!=='ENOENT')throw error;}
    links.push({path:name,target:await fs.readlink(p),realpath});
   }else if(e.isDirectory()){directories.push(name);await walk(name);}
   else{assert.ok(e.isFile());files.push({path:name,...await hash(p)});}
  }
 }
 await walk();files.sort((a,b)=>a.path.localeCompare(b.path));links.sort((a,b)=>a.path.localeCompare(b.path));directories.sort();
 return {root:base,files,links,directories,treeSha256:sha(files.map(f=>f.path+'\0'+f.sha256+'\0'+f.bytes+'\n').join('')),linkTreeSha256:sha(JSON.stringify(links))};
}
export async function verifyR1Protection(){
 const startedAt=new Date().toISOString();
 assert.equal(sha(await fs.readFile(path.join(handoff,'CORRECTIVE_TASK_R1.md'))),'6d02c2ec0bdc52082a14626fbe3878c7b1e237100ca10b5d80f61b0859081b16');
 const baselineFile=path.join(delivery,'evidence/protection/protected-r1-baseline.json'),baseline=await json(baselineFile),checks=[];
 assert.equal(baseline.format,'qala-v028-r1-physical-protection-v1');
 for(const expected of baseline.roots){
  const actual=await capture(expected.root);assert.deepEqual(actual,expected,expected.root);
  checks.push({root:expected.root,status:'PASS',files:expected.files.length,links:expected.links.length,treeSha256:expected.treeSha256,linkTreeSha256:expected.linkTreeSha256});
 }
 for(const f of baseline.authority)assert.deepEqual(await hash(f.path),{bytes:f.bytes,sha256:f.sha256},f.path);
 const legacy=await verifyDistrictProtection();
 const originalSource=path.join(delivery,'BASELINE_SOURCE_MANIFEST.json');assert.equal(sha(await fs.readFile(originalSource)),'87119d2a8e9b31935ab34bb897b7519cb90f08ddf23d4c59ea50da86c981be8e');
 return {format:'qala-v028-r1-protection-result-v1',status:'PASS',startedAt,finishedAt:new Date().toISOString(),baseline:{path:baselineFile,...await hash(baselineFile)},checks,legacy,privateValuesDecodedOrPrinted:false,dependencyTargetsTraversed:false,uniquePhysicalFilesHashed:cache.size};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const output=path.resolve(process.argv[2]||path.join(delivery,'evidence/protection/after-'+Date.now()+'.json'));
 assert.ok(output.startsWith(delivery+path.sep),'R1 evidence must stay inside codex-result-r1');
 const result=await verifyR1Protection();await fs.mkdir(path.dirname(output),{recursive:true});await fs.writeFile(output,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
 console.log(JSON.stringify({status:result.status,output,roots:result.checks.length,physicalFiles:result.checks.reduce((n,c)=>n+c.files,0),links:result.checks.reduce((n,c)=>n+c.links,0),legacyRoots:result.legacy.checks.length,legacyFiles:result.legacy.protectedSourceFiles,legacyArtifacts:result.legacy.protectedArtifacts}));
}
