// Read-only checks for the narrowly scoped REVIEW2 QA revision.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { inventory } from './operations-verify.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const review=path.resolve(root,'../handoff-v025/review2');
const json=async p=>JSON.parse((await fs.readFile(p,'utf8')).replace(/^\uFEFF/u,''));
const sha=b=>createHash('sha256').update(b).digest('hex');
const mutable=new Set(['tests/request-lifecycle-smoke.mjs','tests/mandate-lifecycle-smoke.mjs','tests/chairman-http-smoke.mjs','README.md','docs/PROJECT_PROGRESS.md','docs/HANDOFF-v0.25.md']);
async function names(directory,prefix='',excluded=null){
  const all=[];
  for(const e of await fs.readdir(path.join(directory,prefix),{withFileTypes:true})){
    if(!prefix&&e.name===excluded)continue;
    assert.equal(e.isSymbolicLink(),false);
    const name=prefix?prefix+'/'+e.name:e.name;
    if(e.isDirectory())all.push(...await names(directory,name));
    else{assert.ok(e.isFile());all.push(name);}
  }
  return all.sort();
}
async function verify(directory,files,exact=false,excluded=null){
  for(const f of files){const b=await fs.readFile(path.join(directory,f.path));assert.equal(b.length,f.bytes,f.path);assert.equal(sha(b),f.sha256,f.path);}
  if(exact)assert.deepEqual(await names(directory,'',excluded),files.map(f=>f.path).sort());
}
export async function verifyReview2Protection(){
  const initial=await json(path.join(root,'outputs/qa-r2-initial/baseline-and-preservation.json'));
  await verify(review,initial.pins);
  const inputs=await json(path.join(review,'preparation/INPUTS_MANIFEST.json'));
  await verify(inputs.root,inputs.files,true);
  const baseline=await json(path.join(review,'inputs/BASELINE_REVIEW1_SOURCE_MANIFEST.json'));
  const current=await inventory(root),now=new Map(current.files.map(f=>[f.path,f])),prior=new Set(baseline.files.map(f=>f.path));
  const immutable=baseline.files.filter(f=>!mutable.has(f.path));
  for(const f of baseline.files){assert.ok(now.has(f.path),'Deleted baseline file: '+f.path);if(!mutable.has(f.path))assert.deepEqual(now.get(f.path),f,'Frozen source: '+f.path);}
  for(const f of current.files)if(!prior.has(f.path))assert.ok(/^scripts\/review2-qa-[a-z-]+\.mjs$/u.test(f.path)||/^docs\/REVIEW2[_A-Z0-9.-]*\.md$/u.test(f.path),'Unexpected added source: '+f.path);
  const changed=current.files.filter(f=>!prior.has(f.path)||baseline.files.find(b=>b.path===f.path).sha256!==f.sha256).map(f=>f.path);
  const dist=await json(path.join(review,'inputs/ACCEPTED_DIST_MANIFEST.json'));
  await verify(path.join(root,'dist'),dist.files,true);await verify(dist.root,dist.files,true);
  const handoff=await json(path.join(review,'inputs/PRIOR_HANDOFF_MANIFEST.json'));
  await verify(handoff.root,handoff.files,true,'review2');
  const protectedState=await json(path.join(review,'inputs/PROTECTED_BASELINES_REVIEW2.json')),checks=[];
  for(const r of protectedState.roots){
    await verify(r.path,r.files);assert.deepEqual((await inventory(r.path)).files,r.files);
    const head=execFileSync('git',['-C',r.path,'rev-parse','HEAD'],{encoding:'utf8',windowsHide:true,env:{...process.env,GIT_OPTIONAL_LOCKS:'0'}}).trim();
    assert.equal(head,r.head);checks.push({label:r.label,files:r.files.length,head,status:'PASS'});
  }
  for(const a of protectedState.artifacts){const b=await fs.readFile(a.path);assert.equal(b.length,a.bytes);assert.equal(sha(b),a.sha256,a.path);}
  const main=protectedState.roots.find(r=>r.label==='main-v019');
  assert.equal(JSON.parse(await fs.readFile(path.join(main.path,'package.json'),'utf8')).version,'0.19.0');
  assert.equal(execFileSync('git',['-C',main.path,'status','--porcelain=v1','--untracked-files=all'],{encoding:'utf8',windowsHide:true,env:{...process.env,GIT_OPTIONAL_LOCKS:'0'}}),'');
  const branch=execFileSync('git',['branch','--show-current'],{cwd:root,encoding:'utf8',windowsHide:true}).trim();
  const head=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',windowsHide:true}).trim();
  assert.equal(branch,'codex/qa-v025-review2');assert.equal(head,initial.head);
  const dependency=await fs.realpath(path.join(root,'node_modules'));
  assert.equal(dependency,await fs.realpath(path.resolve(root,'../archive-v025/node_modules')));
  return {status:'PASS',at:new Date().toISOString(),cwd:root,branch,head,source:{files:current.sourceFiles,treeSha256:current.sourceTreeSha256},productAndRuntimeUnchanged:true,frozenBaselineFilesVerified:immutable.length,changedFiles:changed,distFiles:dist.files.length,acceptedDistUnchanged:true,newBuildPerformed:false,inputs:inputs.files.length,taskPreparationUnchanged:true,priorHandoffFiles:handoff.files.length,priorHandoffTreeSha256:handoff.treeSha256,checks,protectedSourceFiles:checks.reduce((n,r)=>n+r.files,0),protectedArtifacts:protectedState.artifacts.length,mainClean:true,mainVersion:'0.19.0',dependencyTarget:dependency,dependenciesReadOnlyByTask:true};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const output=path.resolve(process.argv[2]||'');
  assert.ok(output.startsWith(path.join(root,'outputs')+path.sep)&&output.endsWith('.json'));
  const result=await verifyReview2Protection();
  await fs.mkdir(path.dirname(output),{recursive:true});
  await fs.writeFile(output,JSON.stringify(result,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(result));
}
