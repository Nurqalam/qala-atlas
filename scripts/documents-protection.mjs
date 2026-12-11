// Read-only preservation of accepted releases and task inputs.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {sha256} from './package-local-project.mjs';
import {inventory} from './operations-verify.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),handoff=path.resolve(root,'../handoff-v026');
const json=async p=>JSON.parse((await fs.readFile(p,'utf8')).replace(/^\uFEFF/u,''));
async function names(directory,prefix=''){const result=[];for(const e of await fs.readdir(path.join(directory,prefix),{withFileTypes:true})){assert.equal(e.isSymbolicLink(),false);const name=prefix?prefix+'/'+e.name:e.name;if(e.isDirectory())result.push(...await names(directory,name));else{assert.ok(e.isFile());result.push(name);}}return result.sort();}
async function verify(directory,files,exact=false){for(const f of files){const b=await fs.readFile(path.join(directory,f.path));assert.equal(b.length,f.bytes,f.path);assert.equal(sha256(b),f.sha256,f.path);}if(exact)assert.deepEqual(await names(directory),files.map(f=>f.path).sort());}
export async function verifyDocumentsProtection(){
 const initial=await json(path.join(root,'outputs/documents-initial-01/baseline-and-preservation.json'));await verify(handoff,initial.pins);
 const inputs=await json(path.join(handoff,'preparation/INPUTS_MANIFEST.json'));await verify(inputs.root,inputs.files,true);
 const prior=await json(path.join(handoff,'inputs/PRIOR_HANDOFF_V025_MANIFEST.json'));await verify(prior.root,prior.files,true);
 const baseline=await json(path.join(handoff,'inputs/BASELINE_SOURCE_MANIFEST.json')),current=await inventory(root),now=new Map(current.files.map(f=>[f.path,f]));
 for(const f of baseline.files){assert.ok(now.has(f.path),'Deleted baseline source: '+f.path);if(/^drizzle\/.*\.sql$/u.test(f.path))assert.deepEqual(now.get(f.path),f,'Changed applied migration');}
 for(const name of ['package.json','package-lock.json']){
  const before=await json(path.resolve(root,'../qa-v025-review2',name)),after=await json(path.join(root,name));assert.equal(after.version,'0.26.0');after.version=before.version;
  if(name==='package-lock.json'){assert.equal(after.packages[''].version,'0.26.0');after.packages[''].version=before.packages[''].version;}assert.deepEqual(after,before,'Dependencies changed: '+name);
 }
 const protectedState=await json(path.join(handoff,'inputs/PROTECTED_BASELINES_V026.json')),checks=[];
 for(const r of protectedState.roots){await verify(r.path,r.files);assert.deepEqual((await inventory(r.path)).files,r.files);const head=execFileSync('git',['-C',r.path,'rev-parse','HEAD'],{encoding:'utf8',windowsHide:true,env:{...process.env,GIT_OPTIONAL_LOCKS:'0'}}).trim();assert.equal(head,r.head);checks.push({label:r.label,files:r.files.length,head,status:'PASS'});}
 for(const f of protectedState.artifacts){const b=await fs.readFile(f.path);assert.equal(b.length,f.bytes);assert.equal(sha256(b),f.sha256,f.path);}
 const dist=await json(path.join(handoff,'inputs/ACCEPTED_DIST_MANIFEST.json'));await verify(dist.root,dist.files,true);
 const overlay=await json(path.join(handoff,'preparation/DEPENDENCY_OVERLAY.json'));for(const link of overlay.packageLinks)assert.equal(await fs.realpath(path.join(overlay.target,link.path)),await fs.realpath(link.target));
 const main=protectedState.roots.find(r=>r.label==='main-v019');assert.equal((await json(path.join(main.path,'package.json'))).version,'0.19.0');assert.equal(execFileSync('git',['-C',main.path,'status','--porcelain=v1','--untracked-files=all'],{encoding:'utf8',windowsHide:true,env:{...process.env,GIT_OPTIONAL_LOCKS:'0'}}),'');
 const branch=execFileSync('git',['branch','--show-current'],{cwd:root,encoding:'utf8',windowsHide:true}).trim(),head=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',windowsHide:true}).trim();assert.equal(branch,'codex/documents-v026');assert.equal(head,initial.head);
 return {status:'PASS',at:new Date().toISOString(),workspace:root,branch,head,source:{files:current.sourceFiles,treeSha256:current.sourceTreeSha256},inputs:inputs.files.length,taskPreparationUnchanged:true,checks,protectedSourceFiles:checks.reduce((n,c)=>n+c.files,0),protectedArtifacts:protectedState.artifacts.length,priorHandoffFiles:prior.files.length,priorHandoffTreeSha256:prior.treeSha256,acceptedDistFiles:dist.files.length,dependenciesUnchanged:true,dependencyLinksVerified:overlay.packageLinks.length,appliedMigrationsUnchanged:true,mainClean:true,mainVersion:'0.19.0'};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const output=path.resolve(process.argv[2]||'');assert.ok(output.startsWith(path.join(root,'outputs')+path.sep)&&output.endsWith('.json'));const result=await verifyDocumentsProtection();await fs.mkdir(path.dirname(output),{recursive:true});await fs.writeFile(output,JSON.stringify(result,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(result));
}
