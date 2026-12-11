// Full 0.26 local-candidate handoff, from frozen source and real final receipts.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {inventory} from './operations-verify.mjs';
import {createPackage,decodeZip,inspectCandidate,sha256,safeRelative} from './package-local-project.mjs';
import {verifyDocumentsProtection} from './documents-protection.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),handoff=path.resolve(root,'../handoff-v026'),delivery=path.join(handoff,'codex-result');
const json=async p=>JSON.parse((await fs.readFile(p,'utf8')).replace(/^\uFEFF/u,''));
const plan=await json(process.argv[2]),frozen=await json(plan.frozenSource),current=await inventory(root);assert.deepEqual(current,frozen);
const baseline=await json(path.join(handoff,'inputs/BASELINE_SOURCE_MANIFEST.json')),decision=await json(path.join(handoff,'inputs/ACCEPTED_DECISION.json'));
assert.equal(baseline.sourceFiles,958);assert.equal(decision.status,'LOCAL_QA_ACCEPTED_WITH_NONBLOCKING_METADATA_NOTE');
const protection=await verifyDocumentsProtection(),commands={};
for(const label of ['build','types','tests','lint','request','mandate','chairman','multi','documents','archive']){
 const c=await json(plan.receipts[label]);assert.equal(c.label,label);assert.equal(c.completed,true,label);assert.equal(c.exitCode,0,label);assert.equal(c.sourceStable,true,label);assert.equal(c.sourceAfter.sourceTreeSha256,frozen.sourceTreeSha256,label);assert.equal(c.cleanup.count,0,label);
 for(const f of [c.stdout,c.stderr,c.raw]){const b=await fs.readFile(f.path);assert.equal(b.length,f.bytes);assert.equal(sha256(b),f.sha256);}
 for(const p of Object.values(c.proofPaths))assert.ok((await fs.stat(p)).isFile());
 commands[label]={...c,receipt:plan.receipts[label]};
}
const artifact=commands.build.artifactAfter;assert.notEqual(artifact.serverTreeSha256,'4f24e87c12d1a286784d77ce92d11fdf094f27c01b6f0c17bc80305b935eea47');
for(const c of Object.values(commands))assert.equal(c.artifactAfter.serverTreeSha256,artifact.serverTreeSha256);
for(const label of ['request','mandate','chairman','multi']){assert.equal(commands[label].restartVerified,true);assert.equal(commands[label].groups.failed,0);}
assert.equal(commands.request.groups.passed,24);assert.equal(commands.mandate.groups.passed,35);assert.equal(commands.chairman.groups.passed,17);assert.equal(commands.multi.groups.passed,24);
assert.ok(commands.documents.report.completed);assert.ok(commands.archive.report.completed);assert.ok(commands.documents.report.restart?.newRuntimeInstance);
assert.ok(commands.tests.tests.tests>=1437);assert.equal(commands.tests.tests.pass,commands.tests.tests.tests);for(const k of ['fail','cancelled','skipped','todo'])assert.equal(commands.tests.tests[k],0);
assert.equal(commands.lint.report.introduced.length,0);
const old=new Map(baseline.files.map(f=>[f.path,f])),changed=current.files.filter(f=>old.get(f.path)?.sha256!==f.sha256).map(f=>({...f,change:old.has(f.path)?'modified':'added',previousSha256:old.get(f.path)?.sha256??null}));
for(const f of baseline.files){assert.ok(current.files.some(n=>n.path===f.path));if(/\.test\.ts$/u.test(f.path))assert.equal(current.files.find(n=>n.path===f.path).sha256,f.sha256,'Changed old unit assertions: '+f.path);}
await fs.mkdir(delivery);await fs.mkdir(path.join(delivery,'evidence'));
const copied=[],seen=new Set();
async function copyFile(source,name){safeRelative(name);if(seen.has(name))return;seen.add(name);const b=await fs.readFile(source),target=path.join(delivery,'evidence',name);await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,b,{flag:'wx'});copied.push({path:name,bytes:b.length,sha256:sha256(b),source});}
const excluded=new Set(['node_modules','.git','.wrangler','.sites-runtime','state','temp','dist','baseline','t','s','o','r','r0','tool','source','target','restored']);
async function collect(directory,prefix=''){
 for(const e of await fs.readdir(directory,{withFileTypes:true})){
  if(e.isSymbolicLink())continue;
  const name=prefix?prefix+'/'+e.name:e.name;
  if(e.isDirectory()){
   if(!prefix&&!/^(?:v026-|documents-)/u.test(e.name)||excluded.has(e.name))continue;
   if(await fs.stat(path.join(directory,e.name,'package.json')).then(s=>s.isFile(),error=>{if(error.code==='ENOENT')return false;throw error;}))continue;
   await collect(path.join(directory,e.name),name);
  }else if(e.isFile()&&/\.(?:json|log|txt|md|diff)$/u.test(e.name)&&!['package.json','package-lock.json','tsconfig.json'].includes(e.name))await copyFile(path.join(directory,e.name),name);
 }
}
await collect(path.join(root,'outputs'));
for(const [label,c]of Object.entries(commands)){
 for(const [name,p]of Object.entries(c.proofPaths))await copyFile(p,'final-proofs/'+label+'/'+name+'.json');
 if(['documents','archive'].includes(label)){
  const directory=path.dirname(c.proofPaths.summary);
  for(const e of await fs.readdir(directory,{withFileTypes:true}))if(e.isFile()&&/\.(?:json|log|txt|md)$/u.test(e.name))await copyFile(path.join(directory,e.name),'final-proofs/'+label+'/'+e.name);
 }
}
const zip=await createPackage({root,output:path.join(delivery,'QALA-Atlas-0.26.0-source.zip')}),bytes=await fs.readFile(zip.output),inspected=inspectCandidate(bytes,zip.sha256,protection.head),entries=decodeZip(bytes);
const files=inspected.manifest.files.filter(f=>!['SOURCE_STATE.json','PROJECT_INVENTORY.md'].includes(f.path)).map(({path,bytes,sha256})=>({path,bytes,sha256}));assert.deepEqual(files,current.files);assert.equal(entries.size,files.length+4);
const extraction=path.join(root,'outputs','v026-extracted-'+Date.now());await fs.mkdir(extraction);
for(const [name,b]of entries){assert.ok(name.startsWith('QALA_Atlas/'));safeRelative(name.slice(11));const p=path.join(extraction,name.slice(11));await fs.mkdir(path.dirname(p),{recursive:true});await fs.writeFile(p,b,{flag:'wx'});}
for(const f of files){const b=await fs.readFile(path.join(extraction,f.path));assert.equal(b.length,f.bytes);assert.equal(sha256(b),f.sha256);assert.ok(b.equals(await fs.readFile(path.join(root,f.path))));}
const archive={completed:true,path:zip.output,bytes:bytes.length,sha256:sha256(bytes),entries:entries.size,pathsSafe:true,crcEveryEntry:true,allSourceBytesEqual:true,cleanExtraction:extraction};
const tests={previous:1437,new:commands.tests.tests.tests-1437,...commands.tests.tests};
const summary={format:'qala-documents-v026-local-candidate-v1',version:'0.26.0',status:'локальный кандидат QALA Atlas 0.26 — редакции документов; ожидает независимого ревью по команде пользователя',at:new Date().toISOString(),workspace:root,branch:protection.branch,head:protection.head,acceptedBaseline:{files:958,treeSha256:baseline.sourceTreeSha256,status:decision.status},source:{files:files.length,treeSha256:frozen.sourceTreeSha256,archive},artifact,newBuildPerformed:true,commands,tests,protection,migrationsUnchanged:true,dependencyVersionsUnchanged:true,browserAccepted:false,hostedAuthAccepted:false,productionAccepted:false,externalReviewPending:true,syntheticOnly:true,evidenceCopiedFiles:copied.length};
const manifest={format:'qala-full-source-v026-v1',version:'0.26.0',sourceFiles:files.length,sourceTreeSha256:frozen.sourceTreeSha256,sourceTreeAlgorithm:baseline.sourceTreeAlgorithm,baseHead:protection.head,baseline:{files:958,treeSha256:baseline.sourceTreeSha256},deleted:[],files};
for(const [name,value]of [['summary.json',summary],['source-manifest.json',manifest],['changed-files.json',changed],['evidence/index.json',{files:copied,finalReceipts:plan.receipts,proofFiles:Object.fromEntries(Object.entries(commands).map(([label,c])=>[label,c.proofPaths]))}],['evidence/zip-verification.json',archive]])await fs.writeFile(path.join(delivery,name),JSON.stringify(value,null,2)+'\n',{flag:'wx'});
await fs.copyFile(plan.resultReport,path.join(delivery,'CODEX_RESULT.md'),fs.constants.COPYFILE_EXCL);
const sums=[];async function all(directory,prefix=''){for(const e of await fs.readdir(path.join(directory,prefix),{withFileTypes:true})){assert.equal(e.isSymbolicLink(),false);const name=prefix?prefix+'/'+e.name:e.name;if(e.isDirectory())await all(directory,name);else if(e.isFile())sums.push(sha256(await fs.readFile(path.join(directory,name)))+'  '+name);}}
await all(delivery);await fs.writeFile(path.join(delivery,'SHA256SUMS.txt'),sums.sort().join('\n')+'\n',{flag:'wx'});
assert.deepEqual(await inventory(root),frozen);console.log(JSON.stringify({status:'PASS',delivery,source:summary.source,artifact,tests,evidenceFiles:copied.length}));
