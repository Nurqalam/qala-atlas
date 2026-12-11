// Read-only preservation audit for the exact accepted 0.27 source and 0.28 pins.
// Retained credentials/session bytes are hashed without decoding or printing.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {inventory} from './operations-verify.mjs';
const root=path.resolve(fileURLToPath(new URL('../',import.meta.url)));
const handoff=path.resolve(root,'../handoff-v028');
const inputs=path.join(handoff,'inputs');
const sha=b=>createHash('sha256').update(b).digest('hex');
const json=async p=>JSON.parse((await fs.readFile(p,'utf8')).replace(/^\uFEFF/u,''));
const tree=files=>sha([...files].sort((a,b)=>a.path.localeCompare(b.path)).map(f=>f.path+'\0'+f.sha256+'\0'+f.bytes+'\n').join(''));
const git=(cwd,args)=>execFileSync('git',['-C',cwd,...args],{encoding:'utf8',windowsHide:true,env:{...process.env,GIT_OPTIONAL_LOCKS:'0'}}).trim();
async function walk(directory,prefix='') {
 const files=[];
 for(const e of await fs.readdir(path.join(directory,prefix),{withFileTypes:true})) {
  assert.equal(e.isSymbolicLink(),false,'Unexpected protected link');
  const name=prefix?prefix+'/'+e.name:e.name;
  if(e.isDirectory())files.push(...await walk(directory,name));
  else {assert.ok(e.isFile());files.push(name);}
 }
 return files.sort();
}
async function verify(directory,files,exact=false) {
 for(const f of files) {
  assert.ok(!path.isAbsolute(f.path)&&!f.path.includes('\\')&&!f.path.split('/').includes('..'));
  const b=await fs.readFile(path.join(directory,f.path));
  assert.equal(b.length,f.bytes,f.path);assert.equal(sha(b),f.sha256,f.path);
 }
 if(exact)assert.deepEqual(await walk(directory),files.map(f=>f.path).sort(),directory);
}
async function preparationPins() {
 const names=['TASK.md',...(await walk(path.join(handoff,'preparation'))).map(n=>'preparation/'+n),
  'addenda/20261208-v1/ADDENDUM.md','addenda/20261208-v1/CASE_MAP.md','addenda/20261208-v1/OFFICE_LOCATION_PROOF.json'];
 return Promise.all(names.map(async name=>{const b=await fs.readFile(path.join(handoff,name));return {path:name,bytes:b.length,sha256:sha(b)};}));
}
export async function verifyDistrictProtection({initial=false,initialFile=path.join(handoff,'codex-result/evidence/protection-before.json')}={}) {
 const startedAt=new Date().toISOString();
 assert.equal(git(root,['branch','--show-current']),'codex/district-v028');
 assert.equal(sha(await fs.readFile(path.join(handoff,'TASK.md'))),'0cbb2cb37be10930c3451cd29abb14698fe81d01f08c3d6a1e7d5a3d92b702b9');
 assert.equal(sha(await fs.readFile(path.join(handoff,'addenda/20261208-v1/ADDENDUM.md'))),'329617cad37c0a147b5f8f70c9749581271ad6cc1b702c5f9fff29390d7c70bd');
 const fixed=(await fs.readFile(path.join(handoff,'preparation/TASK_SHA256SUMS.txt'),'utf8')).trim().split(/\r?\n/u);
 for(const line of fixed){const m=/^([a-f0-9]{64})  (.+)$/u.exec(line);assert.ok(m);assert.equal(sha(await fs.readFile(path.isAbsolute(m[2])?m[2]:path.join(handoff,m[2]))),m[1]);}
 const input=await json(path.join(handoff,'preparation/INPUTS_MANIFEST.json'));
 assert.equal(input.files.length,29);assert.equal(input.treeSha256,'349ffc630219b528dc34f63a607b59b3c7dfd5cdb724540b8248b53325c3dc50');
 await verify(input.root,input.files,true);assert.equal(tree(input.files),input.treeSha256);
 const base=await json(path.join(inputs,'BASELINE_SOURCE_MANIFEST.json'));
 assert.equal(base.files.length,1028);assert.equal(base.sourceTreeSha256,'d208fcc82948f0000eed46e7b1f7a9f27e65c52b54e2f79661e200d49f9f3001');
 const current=await inventory(root),now=new Map(current.files.map(f=>[f.path,f])),changed=[];
 for(const f of base.files){assert.ok(now.has(f.path),'Deleted accepted source: '+f.path);if(now.get(f.path).sha256!==f.sha256)changed.push(f.path);if(/^drizzle\/.*\.sql$/u.test(f.path))assert.equal(now.get(f.path).sha256,f.sha256,'Changed applied migration');}
 if(initial){assert.equal(current.sourceFiles,1028);assert.equal(current.sourceTreeSha256,base.sourceTreeSha256);}
 const protectedState=await json(path.join(inputs,'PROTECTED_BASELINES_V028.json')),checks=[];
 assert.equal(protectedState.roots.length,10);assert.equal(protectedState.artifacts.length,44);
 for(const r of protectedState.roots){await verify(r.path,r.files);const s=await inventory(r.path);assert.deepEqual(s.files,r.files);assert.equal(s.sourceTreeSha256,r.sourceTreeSha256);assert.equal(git(r.path,['rev-parse','HEAD']),r.head);checks.push({label:r.label,files:r.files.length,treeSha256:s.sourceTreeSha256,status:'PASS'});}
 for(const f of protectedState.artifacts){const b=await fs.readFile(f.path);assert.equal(b.length,f.bytes);assert.equal(sha(b),f.sha256);}
 const manifestChecks=[];
 for(const spec of [...protectedState.acceptedDist,...protectedState.previousDist,...protectedState.priorHandoffs,protectedState.retainedState]) {
  const m=await json(path.join(inputs,spec.manifest));await verify(m.root,m.files,true);assert.equal(tree(m.files),m.treeSha256);manifestChecks.push({manifest:spec.manifest,files:m.files.length,treeSha256:m.treeSha256,status:'PASS'});
 }
 const evidence=await json(path.join(inputs,'ACCEPTED_EVIDENCE_MANIFEST.json'));await verify(evidence.root,evidence.entries);
 const overlay=await json(path.join(handoff,'preparation/DEPENDENCY_OVERLAY.json'));assert.equal(overlay.packageLinks.length,617);
 for(const link of overlay.packageLinks){const item=path.join(overlay.target,link.path);assert.equal((await fs.lstat(item)).isSymbolicLink(),true);assert.equal(await fs.realpath(item),await fs.realpath(link.target));}
 await verify(overlay.target,overlay.copiedDependencyFiles);
 for(const cache of overlay.localWritableCaches){const item=await fs.lstat(path.join(overlay.target,cache));assert.equal(item.isSymbolicLink(),false);assert.equal(item.isDirectory(),true);}
 const pins=await preparationPins();if(!initial){const before=await json(initialFile);assert.deepEqual(pins,before.preparationPins);}
 const accepted=protectedState.roots.find(r=>r.label==='accounts-v027-accepted');
 const oldPackage=await json(path.join(accepted.path,'package.json')),newPackage=await json(path.join(root,'package.json'));
 for(const field of ['dependencies','devDependencies','overrides'])assert.deepEqual(newPackage[field],oldPackage[field]);
 const oldLock=await json(path.join(accepted.path,'package-lock.json')),newLock=await json(path.join(root,'package-lock.json'));
 assert.ok(['0.27.0','0.28.0'].includes(newLock.version));newLock.version=oldLock.version;newLock.packages[''].version=oldLock.packages[''].version;assert.deepEqual(newLock,oldLock,'Dependency lock changed beyond root version');
 const main=protectedState.roots.find(r=>r.label==='main-v019');assert.equal(git(main.path,['status','--porcelain=v1','--untracked-files=all']),'');
 return {status:'PASS',mode:initial?'before':'after',startedAt,finishedAt:new Date().toISOString(),cwd:root,branch:'codex/district-v028',acceptedBaseline:{files:1028,treeSha256:base.sourceTreeSha256,allRowsExact:changed.length===0},currentSource:{files:current.sourceFiles,treeSha256:current.sourceTreeSha256},changedBaselinePaths:changed,checks,protectedSourceFiles:checks.reduce((n,c)=>n+c.files,0),protectedArtifacts:44,manifestChecks,inputs:{files:29,treeSha256:input.treeSha256},acceptedEvidenceFiles:evidence.entries.length,dependencyLinks:617,retainedSecretValuesDecodedOrPrinted:false,appliedMigrationsUnchanged:true,mainClean:true,preparationPins:pins};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
 const initial=process.argv[2]==='before',output=path.resolve(process.argv[3]||path.join(handoff,'codex-result/evidence/protection-'+(initial?'before':'after')+'.json'));
 assert.ok(output.startsWith(path.join(handoff,'codex-result')+path.sep)||output.startsWith(path.join(root,'outputs')+path.sep));
 const result=await verifyDistrictProtection({initial});await fs.mkdir(path.dirname(output),{recursive:true});await fs.writeFile(output,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
 console.log(JSON.stringify({status:result.status,mode:result.mode,output,currentSource:result.currentSource,protectedSourceFiles:result.protectedSourceFiles,protectedArtifacts:44,manifestChecks:result.manifestChecks,inputs:result.inputs,dependencyLinks:617}));
}
