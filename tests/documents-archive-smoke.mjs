// Bounded real 0.25 -> 0.26 upgrade and stopped archive round trips. Synthetic data only.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { DocumentsRuntime, hash } from './documents-test-runtime.mjs';
import { today, day, item, hidden, fingerprint } from './operations-test-runtime.mjs';
import { inventory } from '../scripts/operations-verify.mjs';
import { decodeZip, encodeZip, sha256 } from '../scripts/package-local-project.mjs';

const root=fileURLToPath(new URL('../',import.meta.url)),[mode,requested]=process.argv.slice(2);
assert.ok(['prepare','run'].includes(mode));assert.ok(requested&&path.isAbsolute(requested));
const directory=path.resolve(requested),relative=path.relative(path.join(root,'outputs'),directory);
assert.match(relative,/^v026-[a-z0-9-]+$/u);
const temporary=path.join(directory,'tmp');
for(const name of ['TEMP','TMP','TMPDIR'])process.env[name]=temporary;
const inputs=path.resolve(process.env.QALA_V026_REGRESSION_INPUTS||path.resolve(root,'../handoff-v026/inputs')),oldSource=path.join(directory,'o'),source=path.join(directory,'s'),tool=path.join(directory,'t');
const oldArchive=path.join(directory,'old25.zip'),archive=path.join(directory,'new26.zip'),restored=path.join(directory,'r'),restoredOld=path.join(directory,'r0');
const checks=[],commands=[],startedAt=new Date().toISOString(),ids={},originals=[];
let phase=mode,activeCheck='setup',failure,sourcePin;
const h=new DocumentsRuntime(directory,'archive26',oldSource);
const json=async filename=>JSON.parse((await fs.readFile(filename,'utf8')).replace(/^\uFEFF/u,''));
const originalMetadata=({id,entityId,filename,size,sha256})=>({id,entityId,filename,size,sha256});
const write=async(name,value)=>fs.writeFile(path.join(directory,name),JSON.stringify(value,null,2)+'\n',{flag:'wx'});
async function exists(filename){try{await fs.stat(filename);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}}
async function check(name,execute){activeCheck=name;try{await execute();checks.push({phase,name,result:'PASS'});console.log('PASS '+name);}catch(error){checks.push({phase,name,result:'FAIL',error:error.message});throw error;}}
async function command(label,args,expected=0){
 const began=new Date().toISOString(),stdout=[],stderr=[],combined=[];
 const child=spawn(process.execPath,args,{cwd:root,windowsHide:true,env:{...process.env,PATH:path.dirname(process.execPath)+path.delimiter+process.env.PATH,CI:'true',WRANGLER_SEND_METRICS:'false',CLOUDFLARE_CF_FETCH_ENABLED:'false'},stdio:['ignore','pipe','pipe']});
 child.stdout.on('data',bytes=>{stdout.push(bytes);combined.push(bytes);});child.stderr.on('data',bytes=>{stderr.push(bytes);combined.push(bytes);});
 const exitCode=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
 const out=Buffer.concat(stdout),err=Buffer.concat(stderr),raw=Buffer.concat(combined);
 for(const[name,bytes]of[['stdout',out],['stderr',err],['raw',raw]])await fs.writeFile(path.join(directory,label+'-'+name+'.log'),bytes,{flag:'wx'});
 const result={label,command:[process.execPath,...args],cwd:root,startedAt:began,finishedAt:new Date().toISOString(),exitCode,expectedExitCode:expected,stdoutSha256:sha256(out),stderrSha256:sha256(err),rawSha256:sha256(raw),rawBytes:raw.length};commands.push(result);await write(label+'-command.json',result);
 assert.equal(exitCode,expected,label+': '+err.toString().slice(-2000));
 const last=out.toString().trim().split(/\r?\n/u).at(-1);return last?JSON.parse(last):null;
}
async function cli(label,operation,options,expected=0,operator=tool){
 return command(label,[path.join(operator,'scripts/local-archive.mjs'),operation,...Object.entries({...options,log:path.join(directory,label+'-journal.json')}).flatMap(([key,value])=>['--'+key,String(value)])],expected);
}
async function sourceCopy(target,files,buffers){
 await fs.mkdir(target);for(const f of files){const bytes=buffers.get(f.path);assert.equal(bytes.length,f.bytes);assert.equal(sha256(bytes),f.sha256);const filename=path.join(target,f.path);await fs.mkdir(path.dirname(filename),{recursive:true});await fs.writeFile(filename,bytes,{flag:'wx'});}
 await fs.symlink(path.join(root,'node_modules'),path.join(target,'node_modules'),'junction');
}
async function copyDist(target){
 const files=await allFiles(path.join(root,'dist'));for(const name of files){const filename=path.join(target,'dist',name);await fs.mkdir(path.dirname(filename),{recursive:true});await fs.writeFile(filename,await fs.readFile(path.join(root,'dist',name)),{flag:'wx'});}
}
async function allFiles(directory,prefix=''){
 const result=[];for(const e of await fs.readdir(path.join(directory,prefix),{withFileTypes:true})){assert.equal(e.isSymbolicLink(),false);const name=prefix?prefix+'/'+e.name:e.name;if(e.isDirectory())result.push(...await allFiles(directory,name));else{assert.ok(e.isFile());result.push(name);}}return result.sort();
}
async function treeFiles(directory){return Promise.all((await allFiles(directory)).map(async name=>{const bytes=await fs.readFile(path.join(directory,name));return{path:name,bytes:bytes.length,sha256:sha256(bytes)};}));}
async function toolInventory(directory,prefix=''){
 const result=[];for(const entry of(await fs.readdir(path.join(directory,prefix),{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){const name=prefix?prefix+'/'+entry.name:entry.name,filename=path.join(directory,name);if(entry.isSymbolicLink()){result.push({path:name,kind:'link',target:await fs.readlink(filename)});}else if(entry.isDirectory()){result.push({path:name,kind:'directory'});result.push(...await toolInventory(directory,name));}else{assert.ok(entry.isFile());const bytes=await fs.readFile(filename);result.push({path:name,kind:'file',bytes:bytes.length,sha256:sha256(bytes)});}}return result;
}
async function rawRows(collection){return(await(await h.db()).prepare('SELECT id,payload FROM module_records WHERE workspace_id=? AND collection=? ORDER BY id').bind(h.workspace,collection).all()).results;}
async function rawRecord(collection,id){return(await rawRows(collection)).find(row=>row.id===id).payload;}
function options(person=h.people.multi,membership=ids.a){return{person,membership};}
function formFile(content,filename){const form=new FormData();form.set('file',new File([content],filename,{type:'text/plain'}));return form;}
async function upload(label,entityId='building-19',workId=null){
 const content=Buffer.from('QALA isolated upgrade original\n'+h.runId+'\n'+label+'\n'),filename=label+'.txt',form=formFile(content,filename);
 for(const[k,v]of Object.entries({entityId,title:'Original '+label,category:'Синтетический материал',visibility:'staff',dataClass:'operational',source:'Isolated 0.25 upgrade fixture.'}))form.set(k,v);
 if(workId)form.set('workId',workId);
 const result=await h.request('/api/documents',{form}),document=result.state.documents.find(d=>d.filename===filename);assert.ok(document);
 const original={id:document.id,entityId,filename,size:content.length,content:[...content],sha256:sha256(content)};originals.push(original);return document;
}
function appendCommand(head,label){return{revisionOf:head.id,expectedHeadId:head.id,expectedVersion:head.version,clientSubmissionId:randomUUID(),reason:'Новая самостоятельная редакция: '+label,filename:label+'.txt',content:[...Buffer.from('QALA revision '+label+'\n'+h.runId+'\n')]};}
async function append(command,context=options()){
 const form=formFile(new Uint8Array(command.content),command.filename);for(const field of ['revisionOf','expectedHeadId','expectedVersion','clientSubmissionId','reason'])form.set(field,String(command[field]));
 const result=await h.request('/api/documents',{...context,form});const document=item(result,'documents',result.documentId);assert.equal(document.sha256,hash(new Uint8Array(command.content)));return{result,document};
}
function remember(document,command){originals.push({id:document.id,entityId:document.entityId,filename:command.filename,size:command.content.length,content:command.content,sha256:hash(new Uint8Array(command.content))});}
async function downloadAll(){for(const original of originals){const value=await h.request('/api/documents/'+original.id,{binary:true});assert.equal(value.length,original.size);assert.equal(hash(value),original.sha256);assert.deepEqual([...value],original.content);}}
async function projections(){
 const result={};for(const[name,context]of[['owner',{}],['a',options()],['b',options(h.people.multi,ids.b)],['limited',options(h.people.viewer,ids.limited)]]){const p=await h.request('/api/workspace',context),exported=await h.request('/api/export',context);assert.deepEqual(exported.state,p.state);result[name]=hash(p.state);if(name==='b'||name==='limited')hidden(p,ids.chain.slice(1));}
 return result;
}
async function prepare(){
 await fs.mkdir(directory);
 await fs.mkdir(temporary);
 await check('Exact accepted 958-file 0.25 REVIEW2 source and 411-file compiled artifact are copied read-only',async()=>{
  const baseline=await json(path.join(inputs,'BASELINE_SOURCE_MANIFEST.json')),zip=await fs.readFile(path.join(inputs,'BASELINE_SOURCE.zip')),entries=decodeZip(zip);
  assert.equal(sha256(zip),'b8c1e68c299f377d2f2ed1f8dde889078b072e61b4ffcb2e6b02c477500f46a4');assert.equal(baseline.files.length,958);
  await fs.mkdir(oldSource);for(const f of baseline.files){const bytes=entries.get('QALA_Atlas/'+f.path);assert.equal(bytes.length,f.bytes);assert.equal(sha256(bytes),f.sha256);const filename=path.join(oldSource,f.path);await fs.mkdir(path.dirname(filename),{recursive:true});await fs.writeFile(filename,bytes,{flag:'wx'});}
  await fs.symlink(path.join(root,'node_modules'),path.join(oldSource,'node_modules'),'junction');
  const accepted=await json(path.join(inputs,'ACCEPTED_DIST_MANIFEST.json'));for(const f of accepted.files){const bytes=await fs.readFile(path.join(accepted.root,f.path));assert.equal(bytes.length,f.bytes);assert.equal(sha256(bytes),f.sha256);const filename=path.join(oldSource,'dist',f.path);await fs.mkdir(path.dirname(filename),{recursive:true});await fs.writeFile(filename,bytes,{flag:'wx'});}
  const artifact=await fingerprint(oldSource);assert.equal(artifact.serverTreeSha256,'4f24e87c12d1a286784d77ce92d11fdf094f27c01b6f0c17bc80305b935eea47');await write('preparation.json',{status:'PASS',sourceFiles:958,sourceTreeSha256:baseline.sourceTreeSha256,artifact,distFiles:accepted.files.length});
 });
}
async function mutateArchive(label,mutate){
 const entries=decodeZip(await fs.readFile(archive)),manifest=JSON.parse(entries.get('manifest.json').toString()),rows=JSON.parse(entries.get('data/module_records.json').toString());
 mutate({manifest,rows,entries});const data=Buffer.from(JSON.stringify(rows)+'\n');entries.set('data/module_records.json',data);const payload=manifest.payloads.find(p=>p.table==='module_records');payload.bytes=data.length;payload.sha256=sha256(data);payload.rows=rows.length;
 manifest.counts.unpackedBytes=manifest.payloads.reduce((n,p)=>n+p.bytes,0)+manifest.objects.reduce((n,o)=>n+o.bytes,0);entries.set('manifest.json',Buffer.from(JSON.stringify(manifest)+'\n'));
 const target=path.join(directory,label+'.zip');await fs.writeFile(target,encodeZip([...entries].map(([name,bytes])=>({name,bytes}))),{flag:'wx'});return target;
}
try{
 if(mode==='prepare'){await prepare();}
 else{
  if(!await exists(directory))await prepare();else assert.equal((await json(path.join(directory,'preparation.json'))).status,'PASS');
  await fs.mkdir(temporary,{recursive:true});
  await write('run-reserved.json',{startedAt,runId:h.runId});
  const applicationVersion=JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8')).version;assert.ok(['0.26.0','0.27.0', '0.28.0'].includes(applicationVersion));
  sourcePin=await inventory(root);const buffers=new Map();for(const f of sourcePin.files){const bytes=await fs.readFile(path.join(root,f.path));assert.equal(bytes.length,f.bytes);assert.equal(sha256(bytes),f.sha256);buffers.set(f.path,bytes);}
  // Both copies use the same fully verified byte snapshot. Later unrelated QA
  // edits still set sourceStable=false; they cannot mix bytes into either tool.
  await sourceCopy(tool,sourcePin.files,buffers);await sourceCopy(source,sourcePin.files,buffers);await write('tool-source-manifest.json',sourcePin);
  await check('Old Worker creates real separate A/B memberships, legacy originals and private mandate history',async()=>{
   phase='old25';await h.start(oldSource);await h.migrate(oldSource);await h.initialize();
   await h.assign('org-manager',['building-18','building-19']);await h.assign('org-lift',['building-19']);
   ids.a=await h.invite('multi','org-manager',['building-19']);ids.b=await h.invite('multi','org-lift',['building-19']);ids.limited=await h.invite('viewer','org-manager',['building-19']);
   ids.executor=await h.invite('executor','org-manager',['building-19']);ids.reviewer=await h.invite('reviewer','org-manager',['building-19']);
   const original=await upload('legacy-private');ids.original=original.id;ids.chain=[original.id];assert.equal(original.sha256,undefined);assert.equal(original.revision,undefined);
   const input={subjectId:ids.a,organizationId:'org-manager',houseIds:['building-19'],functionKind:'representative',basisKind:'power_of_attorney',basisDetails:'PRIVATE-UPGRADE-A-'+h.runId,basisDate:today,validFrom:today,validTo:day(60),scope:'Сведения одного дома.',restrictions:'Без расширения технического доступа.',documentIds:[original.id],multiHouseBasis:'',delegationBasis:'',actingReason:'',actingCouncilBasis:'',parentPowerEndsOn:null};
   let p=await h.mutate({action:'mandate.create',version:0,clientSubmissionId:randomUUID(),input},h.people.multi,ids.a);ids.mandate=p.state.mandates.find(r=>r.basisDetails===input.basisDetails).id;let mandate=item(p,'mandates',ids.mandate);
   await h.mutate({action:'mandate.submit',id:mandate.id,version:mandate.version},h.people.multi,ids.a);ids.mandatePayload=await rawRecord('mandates',ids.mandate);
  });
  await check('Accepted report and financial CSV keep exact old document IDs and historical bytes',async()=>{
   let p=await h.get();await h.request('/api/house/schema',{body:{catalogVersion:'1.2.0',expectedRevision:p.state.revision}});
   const name='Upgrade report service '+h.runId;p=await h.mutate({action:'entity.create',entity:{typeId:'hop_service_plan',name,parentId:'building-19',description:'Synthetic accepted report.',address:'',status:'active',visibility:'staff',data:{serviceName:'Synthetic inspection'},source:'Isolated upgrade.'}});const service=p.state.entities.find(e=>e.name===name).id;
   p=await h.mutate({action:'work.create',work:{entityId:'building-19',serviceId:service,title:'Upgrade old accepted work',description:'Synthetic original preservation.',status:'planned',priority:'normal',contractorId:null,dueDate:today,plannedAmount:null,actualAmount:0,source:'Isolated old API.'}});let work=p.state.works.at(-1);ids.work=work.id;
   await h.mutate({action:'work.assign',id:work.id,version:work.version,responsibility:{executorId:ids.executor,reviewerId:ids.reviewer,reviewerDeputyId:null,reviewDueDate:day(2)},reason:'Independent synthetic review.'});work=item(await h.get(h.people.executor,ids.executor),'works',work.id);
   ids.reportOriginal=(await upload('legacy-report','building-19',work.id)).id;
   p=await h.mutate({action:'work.update',id:work.id,version:work.version,status:'in_progress'},h.people.executor,ids.executor);work=item(p,'works',work.id);
   p=await h.mutate({action:'work-report.save',workId:work.id,workVersion:work.version,version:0,report:{periodFrom:today,periodTo:today,performedAt:today,summary:'Old performed work.',result:'Verified old original.',quantity:null,unit:'',documentIds:[ids.reportOriginal]}},h.people.executor,ids.executor);work=item(p,'works',work.id);let report=p.state.workReports.find(r=>r.workId===work.id);
   p=await h.mutate({action:'work-report.submit',id:report.id,version:report.version,workVersion:work.version},h.people.executor,ids.executor);work=item(p,'works',work.id);report=item(p,'workReports',report.id);
   p=await h.mutate({action:'work-report.review',id:report.id,version:report.version,workVersion:work.version,decision:'accept',comment:'Old independent accepted original.'},h.people.reviewer,ids.reviewer);ids.report=report.id;ids.reportPayload=await rawRecord('workReports',report.id);
   const bytes=Buffer.from('date;description;reference;amount;balance\r\n'+today+';Synthetic bank;'+h.runId+';+10,00;10,00\r\n'),form=new FormData();form.set('file',new File([bytes],'old-bank.csv',{type:'text/csv'}));form.set('input',JSON.stringify({entityId:'building-18',fund:'current',accountLabel:'Synthetic old account',periodFrom:today,periodTo:today,openingBalanceMinor:0,closingBalanceMinor:1000,overlapReason:''}));form.set('mapping',JSON.stringify({date:0,description:1,reference:2,amount:3,balance:4}));form.set('delimiter',';');form.set('source','Synthetic legacy bank source.');form.set('dataClass','operational');
   p=await h.request('/api/bank-statements',{form});const statement=item(p,'bankStatements',p.importedStatementId),document=item(p,'documents',statement.sourceDocumentId);ids.bank=statement.id;ids.bankPayload=await rawRecord('bankStatements',statement.id);originals.push({id:document.id,entityId:document.entityId,filename:document.filename,size:bytes.length,content:[...bytes],sha256:sha256(bytes)});
   ids.legacyRows=await rawRows('documents');ids.legacySnapshot=await h.snapshot();
  });
  await check('A genuine accepted 0.25 CLI backup is made from stopped synthetic D1/R2',async()=>{
   await h.stop();const result=await cli('old-backup','backup',{source:oldSource,output:oldArchive,'operation-id':'old25-backup'},0,oldSource);assert.equal(result.status,'PASS');assert.equal(result.manifest.application.version,'0.25.0');
  });
  await check('First 0.26 read after copied stopped-state upgrade preserves every old document payload without hash backfill',async()=>{
   const before=await treeFiles(path.join(oldSource,'.wrangler/state'));await fs.cp(path.join(oldSource,'.wrangler'),path.join(source,'.wrangler'),{recursive:true,errorOnExist:true,force:false});assert.deepEqual(await treeFiles(path.join(source,'.wrangler/state')),before);
   phase='new26';h.instance=source;await h.start(root);assert.notEqual(h.artifact.serverTreeSha256,'4f24e87c12d1a286784d77ce92d11fdf094f27c01b6f0c17bc80305b935eea47');assert.equal(await h.migrate(),0);
   await h.get();assert.deepEqual(await rawRows('documents'),ids.legacyRows);assert.deepEqual(await h.snapshot(),ids.legacySnapshot);assert.equal(item(await h.get(),'documents',ids.original).sha256,undefined);assert.equal(await rawRecord('workReports',ids.report),ids.reportPayload);assert.equal(await rawRecord('mandates',ids.mandate),ids.mandatePayload);assert.equal(await rawRecord('bankStatements',ids.bank),ids.bankPayload);
   await downloadAll();
  });
  await check('New separate revisions preserve accepted report and submitted mandate references and private A scope',async()=>{
   let head=item(await h.get(),'documents',ids.original);for(const label of ['new-two','new-three','new-four']){const command=appendCommand(head,label),added=await append(command);remember(added.document,command);ids.chain.push(added.document.id);head=added.document;ids.replay={command,documentId:head.id};}
   const original=item(await h.get(),'documents',ids.reportOriginal),command=appendCommand(original,'new-report-original'),added=await append(command,{});remember(added.document,command);ids.reportChild=added.document.id;
   assert.equal(await rawRecord('workReports',ids.report),ids.reportPayload);assert.equal(await rawRecord('mandates',ids.mandate),ids.mandatePayload);assert.equal(await rawRecord('bankStatements',ids.bank),ids.bankPayload);
   const p=await h.get(h.people.multi,ids.b);hidden(p,ids.chain.slice(1));await h.request('/api/documents/'+ids.chain.at(-1),{...options(h.people.multi,ids.b),expected:404});
   const object=await(await h.bucket()).get(JSON.parse(await rawRecord('documents',ids.chain.at(-1))).fileKey),bytes=new Uint8Array(await object.arrayBuffer());
   // Native put with explicit SHA256 produces the accepted multi-checksum pair.
   await(await h.bucket()).put('orphan/checksums-empty',new Uint8Array(),{sha256:new Uint8Array(Buffer.from(sha256(Buffer.alloc(0)),'hex')),customMetadata:{purpose:'Synthetic zero original'}});
   await(await h.bucket()).put('orphan/checksums-content',bytes,{sha256:new Uint8Array(Buffer.from(sha256(bytes),'hex')),httpMetadata:{contentType:'text/plain'},customMetadata:{purpose:'Synthetic multiple checksum original'}});
   // First context reads may initialize that synthetic account's own workspace.
   // Complete those ordinary reads before taking the authoritative all-table checkpoint.
   ids.projections=await projections();ids.snapshot=await h.snapshot();await downloadAll();
  });
  await check('Real new runtime preserves IDs, exact data and all originals; replay creates no second original',async()=>{
   const stoppedAt=new Date().toISOString();await h.stop();await h.start(root);const restartedAt=new Date().toISOString();assert.deepEqual(await h.snapshot(),ids.snapshot);assert.deepEqual(await projections(),ids.projections);await downloadAll();const replay=await append(ids.replay.command);assert.equal(replay.document.id,ids.replay.documentId);assert.deepEqual(await h.snapshot(),ids.snapshot);await write('upgrade-restart.json',{stoppedAt,restartedAt,newRuntimeInstance:true,snapshot:ids.snapshot,projections:ids.projections,legacyRows:ids.legacyRows,chain:ids.chain,originals:originals.map(originalMetadata)});await h.stop();
  });
  await check('0.26 CLI backup and validate retain every original, chain and native MD5+SHA256 metadata',async()=>{
   const backup=await cli('new-backup','backup',{source,output:archive,'operation-id':'new26-backup'});assert.equal(backup.manifest.application.version,applicationVersion);assert.ok(backup.manifest.objects.filter(o=>o.metadata.checksums.md5&&o.metadata.checksums.sha256).length>=2);ids.archiveManifest=backup.manifest;await cli('new-validate','validate',{archive});
  });
  await check('New 0.26 archive restores to a fresh sibling; replay restore is a no-op before runtime launch',async()=>{
   await cli('new-restore','restore',{archive,target:restored,'operation-id':'new26-restore'});const replay=await cli('new-restore-replay','restore',{archive,target:restored,'operation-id':'new26-restore'});assert.equal(replay.noOp,true);
   const provenance=await json(path.join(restored,'.sites-runtime/archive-r2-provenance.json'));assert.deepEqual(provenance.originals,ids.archiveManifest.objects.map(({key,metadata,sha256})=>({key,metadata,sha256})));
   await copyDist(restored);await fs.symlink(path.join(root,'node_modules'),path.join(restored,'node_modules'),'junction');phase='restored26';h.instance=restored;await h.start(restored);assert.deepEqual(await h.snapshot(),ids.snapshot);assert.deepEqual(await projections(),ids.projections);await downloadAll();
   for(const original of ids.archiveManifest.objects){const stored=await(await h.bucket()).get(original.key);assert.deepEqual(JSON.parse(JSON.stringify(stored.httpMetadata??{})),original.metadata.httpMetadata);assert.deepEqual(stored.customMetadata??{},original.metadata.customMetadata);assert.equal(stored.storageClass??'',original.metadata.storageClass);assert.equal(hash(new Uint8Array(await stored.arrayBuffer())),original.sha256);}
   assert.equal((await append(ids.replay.command)).document.id,ids.replay.documentId);assert.deepEqual(await h.snapshot(),ids.snapshot);await h.stop();
  });
  await check('Previous valid 0.25 archive restores under 0.26 with legacy payloads and old references intact',async()=>{
   await cli('old-validate-new','validate',{archive:oldArchive});await cli('old-restore-new','restore',{archive:oldArchive,target:restoredOld,'operation-id':'old25-to26'});await copyDist(restoredOld);await fs.symlink(path.join(root,'node_modules'),path.join(restoredOld,'node_modules'),'junction');phase='restored25';h.instance=restoredOld;await h.start(restoredOld);await h.get();assert.deepEqual(await rawRows('documents'),ids.legacyRows);assert.equal(await rawRecord('workReports',ids.report),ids.reportPayload);assert.equal(await rawRecord('mandates',ids.mandate),ids.mandatePayload);assert.equal(await rawRecord('bankStatements',ids.bank),ids.bankPayload);for(const original of originals.filter(o=>ids.legacyRows.some(row=>row.id===o.id)))await h.download({id:original.id,bytes:original.size,sha256:original.sha256});await h.stop();
  });
  await check('Malformed chain, wrong record SHA and false native SHA fail genuine validate/restore before target publication',async()=>{
   const variants=[['bad-chain',({rows})=>{const row=rows.find(r=>r.collection==='documents'&&r.id===ids.chain.at(-1)),d=JSON.parse(row.payload);d.revision.parentId='missing-parent';row.payload=JSON.stringify(d);}],['bad-record-sha',({rows})=>{const row=rows.find(r=>r.collection==='documents'&&r.id===ids.chain.at(-1)),d=JSON.parse(row.payload);d.sha256='0'.repeat(64);row.payload=JSON.stringify(d);}],['bad-native-sha',({manifest})=>{manifest.objects.find(o=>o.key==='orphan/checksums-content').metadata.checksums.sha256='0'.repeat(64);}]];
   for(const[label,mutate]of variants){const broken=await mutateArchive(label,mutate),target=path.join(directory,label+'-target');await cli(label+'-validate','validate',{archive:broken},1);await cli(label+'-restore','restore',{archive:broken,target,'operation-id':label},1);assert.equal(await exists(target),false);}
  });
  await check('Nested trusted-source restore and occupied target refuse without changing any protected source byte',async()=>{
   const before=await toolInventory(tool);
   const nested=path.join(tool,'app','recovered');await cli('nested-restore','restore',{archive,target:nested,'operation-id':'nested'},1);assert.equal(await exists(nested),false);
   assert.deepEqual(await toolInventory(tool),before);
   const occupied=path.join(directory,'occupied');await fs.mkdir(occupied);await fs.writeFile(path.join(occupied,'sentinel.txt'),'preserve existing synthetic target',{flag:'wx'});await cli('occupied-restore','restore',{archive,target:occupied,'operation-id':'occupied'},1);assert.deepEqual(await allFiles(occupied),['sentinel.txt']);assert.equal(await fs.readFile(path.join(occupied,'sentinel.txt'),'utf8'),'preserve existing synthetic target');
  });
 }
}catch(error){failure={message:error.message,stack:error.stack,check:activeCheck};console.error(error.stack||error.message);}
finally{
 await h.stop();const sourceAfter=await inventory(root);const report={format:'qala-documents-upgrade-archive-v1',status:failure?'FAIL':'PASS',completed:!failure,mode,startedAt,finishedAt:new Date().toISOString(),source:sourcePin?{files:sourcePin.sourceFiles,treeSha256:sourcePin.sourceTreeSha256}:null,sourceAfter:{files:sourceAfter.sourceFiles,treeSha256:sourceAfter.sourceTreeSha256},sourceStable:!sourcePin||sourcePin.sourceTreeSha256===sourceAfter.sourceTreeSha256,artifact:mode==='run'?await fingerprint(root):null,artifacts:h.artifacts,checks,passed:checks.filter(c=>c.result==='PASS').length,failed:checks.filter(c=>c.result==='FAIL').length,httpRequests:h.requests.length,commands,legacy:{documentIds:ids.legacyRows?.map(row=>row.id),originals:originals.filter(o=>ids.legacyRows?.some(row=>row.id===o.id)).map(originalMetadata)},chain:ids.chain,restartVerified:checks.some(c=>c.name.startsWith('Real new runtime')&&c.result==='PASS'),cleanup:{runtimeDisposed:h.runtime===undefined,foreignProcessesUntouched:true},browserAccepted:false,syntheticOnly:true,...(failure?{failure}:{})};
 await write(mode==='prepare'?'prepare-summary.json':'summary.json',report);await write(mode==='prepare'?'prepare-http.json':'raw-http.json',h.raw);console.log(JSON.stringify({status:report.status,passed:report.passed,failed:report.failed,httpRequests:report.httpRequests,commands:commands.length,sourceStable:report.sourceStable,restartVerified:report.restartVerified}));if(failure)process.exitCode=1;
}
