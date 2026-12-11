// Read-only verification of the exact accepted 0.26 inputs and protected history.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {inventory} from './operations-verify.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const handoff=path.resolve(root,'../handoff-v027');
const sha=b=>createHash('sha256').update(b).digest('hex');
const json=async p=>JSON.parse((await fs.readFile(p,'utf8')).replace(/^\uFEFF/u,''));
async function walk(directory,prefix='') {
 const result=[];
 for(const e of await fs.readdir(path.join(directory,prefix),{withFileTypes:true})) {
  assert.equal(e.isSymbolicLink(),false,'Unexpected link: '+path.join(directory,prefix,e.name));
  const name=prefix?prefix+'/'+e.name:e.name;
  if(e.isDirectory())result.push(...await walk(directory,name));
  else {assert.ok(e.isFile());result.push(name);}
 }
 return result.sort();
}
async function verify(directory,files,exact=false) {
 for(const f of files) {const b=await fs.readFile(path.join(directory,f.path));assert.equal(b.length,f.bytes,f.path);assert.equal(sha(b),f.sha256,f.path);}
 if(exact)assert.deepEqual(await walk(directory),files.map(f=>f.path).sort(),directory);
}
async function pins() {
 const names=['TASK.md',...(await walk(path.join(handoff,'preparation'))).map(n=>'preparation/'+n)];
 return Promise.all(names.map(async name=>{const b=await fs.readFile(path.join(handoff,name));return {path:name,bytes:b.length,sha256:sha(b)};}));
}
export async function verifyAccountsProtection({initial=false,initialFile=path.join(handoff,'codex-result/evidence/protection-before.json')}={}) {
 const startedAt=new Date().toISOString();
 const fixedPins=(await fs.readFile(path.join(handoff,'preparation/TASK_SHA256SUMS.txt'),'utf8')).trim().split(/\r?\n/u).map(line=>{const m=/^([a-f0-9]{64})  (.+)$/u.exec(line);assert.ok(m,'Malformed preparation pin');return {sha256:m[1],path:m[2]};});
 for(const f of fixedPins)assert.equal(sha(await fs.readFile(path.join(handoff,f.path))),f.sha256,f.path);
 const input=await json(path.join(handoff,'preparation/INPUTS_MANIFEST.json'));
 assert.equal(input.files.length,18);assert.equal(input.treeSha256,'579c84436703833502c2e8f7c217b9f87ea765669ee20f7a8660ccc1a6cb3617');
 await verify(input.root,input.files,true);
 const digest=createHash('sha256');for(const f of [...input.files].sort((a,b)=>a.path.localeCompare(b.path)))digest.update(f.path+'\0'+f.sha256+'\0'+f.bytes+'\n');assert.equal(digest.digest('hex'),input.treeSha256);
 const base=await json(path.join(input.root,'BASELINE_SOURCE_MANIFEST.json'));
 assert.equal(base.files.length,974);assert.equal(base.sourceTreeSha256,'8a897f218cc34bc78c41748984f6e16c4cabeb738c2d58308ee972178c4ed63f');
 const changed=[];for(const f of base.files){const b=await fs.readFile(path.join(root,f.path));if(sha(b)!==f.sha256||b.length!==f.bytes)changed.push(f.path);if(/^drizzle\/.*\.sql$/u.test(f.path))assert.equal(sha(b),f.sha256,'Changed applied migration');}
 if(initial)assert.deepEqual(changed,[],'Baseline already edited before initial verification');
 const protectedState=await json(path.join(input.root,'PROTECTED_BASELINES_V027.json')),checks=[];
 for(const r of protectedState.roots) {
  await verify(r.path,r.files);const actual=await inventory(r.path);assert.deepEqual(actual.files,r.files,r.label);assert.equal(actual.sourceTreeSha256,r.sourceTreeSha256,r.label);
  const head=execFileSync('git',['-C',r.path,'rev-parse','HEAD'],{encoding:'utf8',windowsHide:true,env:{...process.env,GIT_OPTIONAL_LOCKS:'0'}}).trim();assert.equal(head,r.head,r.label);
  checks.push({label:r.label,files:r.files.length,treeSha256:actual.sourceTreeSha256,head,status:'PASS'});
 }
 for(const f of protectedState.artifacts){const b=await fs.readFile(f.path);assert.equal(b.length,f.bytes,f.path);assert.equal(sha(b),f.sha256,f.path);}
 const priorHandoffs=[];for(const spec of protectedState.priorHandoffs) {const m=await json(path.join(input.root,spec.manifest));await verify(m.root,m.files,true);priorHandoffs.push({manifest:spec.manifest,root:m.root,files:m.files.length,treeSha256:m.treeSha256,status:'PASS'});}
 const distChecks=[];for(const spec of [protectedState.acceptedDist,protectedState.previousDist]) {const m=await json(path.join(input.root,spec.manifest));await verify(m.root,m.files,true);distChecks.push({manifest:spec.manifest,files:m.files.length,treeSha256:m.treeSha256,status:'PASS'});}
 const evidence=await json(path.join(input.root,'ACCEPTED_EVIDENCE_MANIFEST.json'));await verify(evidence.root,evidence.files,true);
 const overlay=await json(path.join(handoff,'preparation/DEPENDENCY_OVERLAY.json'));assert.equal(overlay.packageLinks.length,617);
 for(const link of overlay.packageLinks){const item=path.join(overlay.target,link.path);assert.ok((await fs.lstat(item)).isSymbolicLink(),item);assert.equal(await fs.realpath(item),await fs.realpath(link.target));}
 await verify(overlay.target,overlay.copiedDependencyFiles);
 for(const cache of overlay.localWritableCaches)assert.equal((await fs.lstat(path.join(overlay.target,cache))).isSymbolicLink(),false,cache);
 const preparationPins=await pins();if(!initial){const before=await json(initialFile);assert.deepEqual(preparationPins,before.preparationPins);}
 const branch=execFileSync('git',['branch','--show-current'],{cwd:root,encoding:'utf8',windowsHide:true}).trim();assert.equal(branch,'codex/accounts-v027');
 const accepted=protectedState.roots.find(r=>r.label==='documents-v026-accepted');
 const oldPackage=await json(path.join(accepted.path,'package.json')),newPackage=await json(path.join(root,'package.json'));assert.deepEqual(newPackage.dependencies,oldPackage.dependencies);assert.deepEqual(newPackage.devDependencies,oldPackage.devDependencies);assert.deepEqual(newPackage.overrides,oldPackage.overrides);
 const oldLock=await json(path.join(accepted.path,'package-lock.json')),newLock=await json(path.join(root,'package-lock.json'));assert.ok([oldLock.version,'0.27.0'].includes(newLock.version));newLock.version=oldLock.version;newLock.packages[''].version=oldLock.packages[''].version;assert.deepEqual(newLock,oldLock,'Dependency lock changed beyond root version');
 const main=protectedState.roots.find(r=>r.label==='main-v019');assert.equal(execFileSync('git',['-C',main.path,'status','--porcelain=v1','--untracked-files=all'],{encoding:'utf8',windowsHide:true,env:{...process.env,GIT_OPTIONAL_LOCKS:'0'}}),'');
 return {status:'PASS',mode:initial?'before':'after',startedAt,finishedAt:new Date().toISOString(),cwd:root,branch,acceptedBaseline:{files:base.files.length,treeSha256:base.sourceTreeSha256,allRowsExact:changed.length===0},changedBaselinePaths:changed,checks,protectedSourceFiles:checks.reduce((n,c)=>n+c.files,0),protectedArtifacts:protectedState.artifacts.length,priorHandoffs,distChecks,inputs:{files:input.files.length,treeSha256:input.treeSha256},acceptedEvidenceFiles:evidence.files.length,dependencyLinks:overlay.packageLinks.length,appliedMigrationsUnchanged:true,mainClean:true,preparationPins};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
 const output=path.resolve(process.argv[3]||path.join(handoff,'codex-result/evidence/protection-'+(process.argv[2]==='before'?'before':'after')+'.json'));
 assert.ok(output.startsWith(path.join(handoff,'codex-result')+path.sep)||output.startsWith(path.join(root,'outputs')+path.sep));
 const result=await verifyAccountsProtection({initial:process.argv[2]==='before'});await fs.mkdir(path.dirname(output),{recursive:true});await fs.writeFile(output,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
 console.log(JSON.stringify({status:result.status,mode:result.mode,output,baseline:result.acceptedBaseline,protectedSourceFiles:result.protectedSourceFiles,protectedArtifacts:result.protectedArtifacts,priorHandoffs:result.priorHandoffs.map(x=>({files:x.files,status:x.status})),inputs:result.inputs,dependencyLinks:result.dependencyLinks}));
}
