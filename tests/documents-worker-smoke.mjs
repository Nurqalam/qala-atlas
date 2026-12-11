#!/usr/bin/env node
// Actual compiled 0.26 Worker, fresh synthetic native D1/R2 and explicit memberships.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DocumentsRuntime, hash } from './documents-test-runtime.mjs';
import { root, allModules, today, day, item, hidden } from './operations-test-runtime.mjs';
import { inventory } from '../scripts/operations-verify.mjs';

const requested=process.argv[2];assert.ok(requested&&path.isAbsolute(requested));
const relative=path.relative(path.join(root,'outputs'),requested);assert.match(relative,/^v026-[^\\/]+$/u);
await mkdir(path.join(root,'outputs'),{recursive:true});assert.equal(await realpath(path.join(root,'outputs')),path.join(await realpath(root),'outputs'));
await mkdir(requested);const directory=path.resolve(requested),h=new DocumentsRuntime(directory),startedAt=new Date().toISOString();
const sourceBefore=await inventory(),checks=[],ids={},originals=[],key=()=>randomUUID();
let phase='run',failure,snapshotBeforeRestart,projectionsBeforeRestart;
const personal=()=>({person:h.people.multi,membership:ids.a}),alternate=()=>({person:h.people.multi,membership:ids.b});
const context=(person,membership)=>({person,membership});
const bytes=label=>new TextEncoder().encode(`QALA 0.26 isolated original\n${h.runId}\n${label}\nӨ Ә Қ Ң Ұ Ү І\n`);
function pixel(label){
 const crc=buffer=>{let value=0xffffffff;for(const byte of buffer){value^=byte;for(let i=0;i<8;i++)value=(value>>>1)^((value&1)?0xedb88320:0);}return(value^0xffffffff)>>>0;};
 const chunk=(name,data)=>{const kind=Buffer.from(name),size=Buffer.alloc(4),checksum=Buffer.alloc(4);size.writeUInt32BE(data.length);checksum.writeUInt32BE(crc(Buffer.concat([kind,data])));return Buffer.concat([size,kind,data,checksum]);};
 const header=Buffer.alloc(13);header.writeUInt32BE(1,0);header.writeUInt32BE(1,4);header[8]=8;header[9]=6;const color=Buffer.from(hash(label).slice(0,6),'hex');
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(Buffer.from([0,...color,255]))),chunk('IEND',Buffer.alloc(0))]);
}
const doc=(payload,id)=>item(payload,'documents',id);
const formFile=(content,filename)=>{const form=new FormData();form.set('file',new File([content],filename,{type:filename.endsWith('.png')?'image/png':'text/plain'}));return form;};
async function check(name,execute){try{await execute();checks.push({phase,name,result:'PASS'});console.log('PASS '+name);}catch(error){checks.push({phase,name,result:'FAIL',error:error.message});throw error;}}
async function storedDocument(id){const row=(await h.documentRows()).find(row=>row.id===id);assert.ok(row,id);return JSON.parse(row.payload);}
async function upload(entityId,label,options={}){
 const content=options.content||bytes(label),filename=label+'-'+h.runId+'.'+(options.extension||'txt'),form=formFile(content,filename);
 for(const [name,value]of Object.entries({entityId,title:'Синтетический оригинал '+label,category:'Проверка редакций',visibility:options.visibility||'staff',dataClass:'operational',source:'Изолированная проверка 0.26.',...(options.workId?{workId:options.workId}:{})}))form.set(name,value);
 for(const[name,value]of Object.entries(options.extra||{}))form.set(name,value);
 const payload=await h.request('/api/documents',{...options,form});
 const document=payload.state.documents.find(d=>d.filename===filename);assert.ok(document);
 const original={id:document.id,entityId,filename,content:[...content],size:content.length,sha256:hash(content)};originals.push(original);
 assert.equal(document.size,original.size);assert.equal(document.sha256,original.sha256);return {payload,document,original};
}
function appendCommand(source,head,label,patch={}){const image=head.mime==='image/png';return{revisionOf:source.id,expectedHeadId:head.id,expectedVersion:head.version,clientSubmissionId:key(),reason:'Новая редакция: '+label,filename:label+'-'+h.runId+(image?'.png':'.txt'),content:[...(image?pixel(label):bytes(label))],...patch};}
async function append(command,options={}){
 const form=formFile(new Uint8Array(command.content),command.filename);
 for(const name of ['revisionOf','expectedHeadId','expectedVersion','clientSubmissionId','reason'])form.set(name,String(command[name]));
 const result=await h.request('/api/documents',{...options,form,raw:true});
 if(result.status===200){assert.ok(result.payload.documentId);const document=doc(result.payload,result.payload.documentId);assert.equal(document.sha256,hash(new Uint8Array(command.content)));return{...result,document};}
 return result;
}
function rememberAppend(result,command){const original={id:result.document.id,entityId:result.document.entityId,filename:command.filename,content:command.content,size:command.content.length,sha256:hash(new Uint8Array(command.content))};originals.push(original);return original;}
async function download(original,options={}){
 const result=await h.request('/api/documents/'+original.id,{...options,binary:!options.expected||options.expected===200,raw:true});
 if(result.status===200){assert.equal(result.payload.length,original.size);assert.equal(hash(result.payload),original.sha256);assert.ok(result.payload.every((value,index)=>value===original.content[index]));if(result.headers['content-length']!==undefined)assert.equal(Number(result.headers['content-length']),original.size);assert.ok(result.headers['content-disposition'].includes(encodeURIComponent(original.filename)));}
 return result;
}
async function inlineOriginal(original,options={}){const result=await h.request('/api/documents/'+original.id+'?inline=1',{...options,binary:true,raw:true});assert.equal(hash(result.payload),original.sha256);assert.equal(result.payload.length,original.size);assert.equal(result.headers['content-type'],'image/png');assert.match(result.headers['content-disposition'],/^inline;/u);}
async function documentsUnchanged(execute){const before=await h.documentSnapshot(),objects=(await h.snapshot()).originals;await execute();assert.equal(await h.documentSnapshot(),before);assert.deepEqual((await h.snapshot()).originals,objects);}
async function projected(){
 const result={};for(const[name,options]of [['owner',{}],['a',personal()],['b',alternate()],['limited',context(h.people.viewer,ids.limited)],['resident',context(h.people.resident,ids.resident)]]){
  const payload=await h.request('/api/workspace',options),exported=await h.request('/api/export',options);assert.deepEqual(exported.state,payload.state);assert.equal(payload.state.documentCommands,undefined);assert.equal(exported.state.documentCommands,undefined);
  for(const document of payload.state.documents)if(document.revision){for(const field of ['createdByPrincipalId','createdByMembershipId','createdByOrganizationId','accessAnchors'])assert.equal(Object.hasOwn(document.revision,field),false);if(name!=='owner')assert.equal(document.revision.createdBy,'Участник рабочего пространства');}
  result[name]={workspace:hash(payload.state),export:hash(exported.state)};
 }return result;
}
async function member(id){return(await h.request('/api/access/members/'+id)).member;}
async function updateMember(id,patch){const old=await member(id);return h.request('/api/access',{body:{action:'member.update',id,expectedVersion:old.version,grant:{role:old.role,entityIds:old.entityIds,organizationId:old.organizationId,modules:old.modules,validTo:old.validTo,...patch}}});}
async function bankOriginal(){
 const content=Buffer.from('date;description;reference;amount;balance\r\n'+today+';Synthetic bank source;'+h.runId+';+10,00;10,00\r\n');
 const form=new FormData();form.set('file',new File([content],'documents-bank.csv',{type:'text/csv'}));form.set('input',JSON.stringify({entityId:'building-18',fund:'current',accountLabel:'Synthetic source',periodFrom:today,periodTo:today,openingBalanceMinor:0,closingBalanceMinor:1000,overlapReason:''}));form.set('mapping',JSON.stringify({date:0,description:1,reference:2,amount:3,balance:4}));form.set('delimiter',';');form.set('source','Isolated document revision fixture.');form.set('dataClass','operational');
 const p=await h.request('/api/bank-statements',{form}),statement=item(p,'bankStatements',p.importedStatementId),document=doc(p,statement.sourceDocumentId);
 const original={id:document.id,entityId:document.entityId,filename:document.filename,content:[...content],size:content.length,sha256:hash(content)};originals.push(original);ids.bank=original.id;ids.bankStatement=statement.id;return document;
}

try{
 assert.ok(['0.26.0','0.27.0', '0.28.0'].includes(JSON.parse(await readFile(path.join(root,'package.json'),'utf8')).version),'Final documents suite requires explicit compatible0.26/0.27/0.28 source.');
 await h.start();assert.notEqual(h.artifact.serverTreeSha256,'4f24e87c12d1a286784d77ce92d11fdf094f27c01b6f0c17bc80305b935eea47','Copied0.25 Worker is not0.26.');await h.migrate();await h.initialize();ids.workspace=h.workspace;
 await check('Fresh independent identities, exact A/B memberships and limited scopes use the existing invitation flow',async()=>{
  const workspaces=[];for(const person of Object.values(h.people))workspaces.push((await h.request('/api/workspace',{person,own:true})).meta.workspaceId);assert.equal(new Set(workspaces).size,Object.keys(h.people).length);
  await h.assign('org-manager',['building-18','building-19']);await h.assign('org-lift',['building-19','building-20']);
  ids.a=await h.invite('multi','org-manager',['building-18','building-19']);ids.b=await h.invite('multi','org-lift',['building-19','building-20']);
  ids.executor=await h.invite('executor','org-manager',['building-18','building-19']);ids.reviewer=await h.invite('reviewer','org-manager',['building-18','building-19']);
  ids.limited=await h.invite('viewer','org-manager',['building-18','building-19'],'manager',['overview','documents','history']);ids.resident=await h.invite('resident',null,['building-19'],'resident',['overview','works','documents']);
  assert.notEqual(ids.a,ids.b);assert.equal((await h.request('/api/workspace',{person:h.people.multi,expected:409})).code,'MEMBERSHIP_REQUIRED');
 });
 await check('Ordinary upload stores server SHA256; forged client identity/key/hash do not become trusted metadata',async()=>{
  const result=await upload('building-18','root',{...personal(),extension:'png',content:pixel('root'),extra:{sha256:'0'.repeat(64),fileKey:'forged/key',id:'forged-id',uploadedAt:'2000-01-01T00:00:00.000Z',revision:'{"familyId":"foreign"}'}});ids.root=result.document.id;
  const stored=await storedDocument(ids.root);assert.notEqual(stored.fileKey,'forged/key');assert.notEqual(stored.id,'forged-id');assert.notEqual(stored.uploadedAt,'2000-01-01T00:00:00.000Z');assert.equal(stored.revision.createdByPrincipalId,h.people.multi.id);assert.equal(stored.revision.createdByMembershipId,ids.a);await download(result.original,personal());
  await documentsUnchanged(async()=>{const denied=await h.mutate({action:'document.add',document:{...stored,id:'forged-public-document'}},undefined,undefined,403);assert.equal(denied.code,'UPLOAD_REQUIRED');});
 });
 await check('Three appended originals have independent IDs/keys/bytes while metadata versions and old original remain unchanged',async()=>{
  let current=doc(await h.get(),ids.root),old=await storedDocument(ids.root);ids.chain=[ids.root];
  for(const label of ['revision-two','revision-three','revision-four']){const command=appendCommand(current,current,label),result=await append(command,personal());rememberAppend(result,command);assert.notEqual(result.document.id,current.id);assert.equal(result.document.revision.parentId,current.id);assert.equal(result.document.revision.number,ids.chain.length+1);assert.equal(result.document.version,1);ids.chain.push(result.document.id);current=result.document;}
  ids.head=current.id;assert.deepEqual(await storedDocument(ids.root),old);const rows=await Promise.all(ids.chain.map(storedDocument));assert.equal(new Set(rows.map(d=>d.fileKey)).size,4);
  for(const original of originals.filter(o=>ids.chain.includes(o.id))){await download(original,personal());const inline=await h.request('/api/documents/'+original.id+'?inline=1',{...personal(),binary:true,raw:true});assert.equal(hash(inline.payload),original.sha256);assert.equal(inline.headers['content-type'],'image/png');assert.match(inline.headers['content-disposition'],/^inline;/u);}
 });
 await check('Successful command replay and a deliberately discarded real response never append twice; changed payload with same key conflicts',async()=>{
  const current=doc(await h.get(),ids.head),command=appendCommand(current,current,'lost-response');const accepted=await append(command,personal());rememberAppend(accepted,command);const before=await h.snapshot();
  // The first real HTTP response is intentionally not applied to any client state.
  const retry=await append(command,personal());assert.equal(retry.document.id,accepted.document.id);assert.deepEqual(await h.snapshot(),before);
  const changed={...command,reason:command.reason+' changed'};const denied=await append(changed,{...personal(),expected:409});assert.equal(denied.payload.code,'DOCUMENT_COMMAND_PAYLOAD');assert.deepEqual(await h.snapshot(),before);
  ids.replay={command,documentId:accepted.document.id};ids.head=accepted.document.id;ids.chain.push(ids.head);
 });
 await check('Concurrent commands from one expected head choose exactly one new ID; stale revision is a conflict without old-original damage',async()=>{
  const head=doc(await h.get(),ids.head),commands=[appendCommand(head,head,'concurrent-one'),appendCommand(head,head,'concurrent-two')],results=await Promise.all(commands.map(command=>append(command,{...personal(),expected:[200,409]})));
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);const index=results.findIndex(r=>r.status===200),winner=results[index];rememberAppend(winner,commands[index]);ids.head=winner.document.id;ids.chain.push(ids.head);
  await documentsUnchanged(async()=>{const denied=await append(appendCommand(head,head,'stale-head'),{...personal(),expected:409});assert.equal(denied.payload.code,'CONFLICT');});
  await download(originals.find(o=>o.id===winner.document.id),personal());
 });
 await check('Concurrent different payloads with one operation key return one winner and one precise payload conflict with no losing original',async()=>{
  const head=doc(await h.get(),ids.head),sharedKey=key(),commands=[appendCommand(head,head,'same-key-one',{clientSubmissionId:sharedKey}),appendCommand(head,head,'same-key-two',{clientSubmissionId:sharedKey})];
  const before=await h.snapshot(),beforeDocuments=(await h.documentRows()).length,beforeCommands=await moduleCount('documentCommands'),beforeAudit=await moduleCount('audit');
  const results=await Promise.all(commands.map(command=>append(command,{...personal(),expected:[200,409]})));assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const index=results.findIndex(r=>r.status===200),winner=results[index],loser=results[1-index];assert.equal(loser.payload.code,'DOCUMENT_COMMAND_PAYLOAD');
  const after=await h.snapshot();assert.equal(after.originals.length,before.originals.length+1);for(const original of before.originals)assert.deepEqual(after.originals.find(o=>o.key===original.key),original);
  assert.equal((await h.documentRows()).length,beforeDocuments+1);assert.equal(await moduleCount('documentCommands'),beforeCommands+1);assert.equal(await moduleCount('audit'),beforeAudit+1);
  rememberAppend(winner,commands[index]);ids.head=winner.document.id;ids.chain.push(ids.head);await download(originals.find(o=>o.id===ids.head),personal());
 });
 await check('Same bytes with a new explicit command create an independent revision rather than cross-workspace deduplication',async()=>{
  const head=doc(await h.get(),ids.head),previous=originals.find(o=>o.id===head.id),command=appendCommand(head,head,'intentional-same-bytes',{content:previous.content});const result=await append(command,personal());rememberAppend(result,command);assert.notEqual(result.document.id,head.id);assert.equal(result.document.sha256,head.sha256);assert.notEqual((await storedDocument(result.document.id)).fileKey,(await storedDocument(head.id)).fileKey);ids.head=result.document.id;ids.chain.push(ids.head);
 });
 await check('Image-to-text revision clears preview metadata and accepts a multiline explanation without changing the old image',async()=>{
  const head=doc(await h.get(),ids.head),command=appendCommand(head,head,'image-to-text',{filename:'image-to-text-'+h.runId+'.txt',content:[...bytes('text-edition')],reason:'Исправлена редакция изображения.\nДобавлено текстовое пояснение.'}),result=await append(command,personal());
  rememberAppend(result,command);assert.equal(result.document.mime,'text/plain');assert.equal(result.document.previewKind,undefined);assert.equal(result.document.revision.reason,command.reason.replace(/\r?\n/gu,"\r\n"));assert.equal(doc(await h.get(),head.id).previewKind,'image');ids.head=result.document.id;ids.chain.push(ids.head);
  const refused=await h.request('/api/documents/'+ids.head+'?inline=1',{...personal(),expected:415});assert.equal(refused.code,'PREVIEW_UNSUPPORTED');await download(originals.find(o=>o.id===ids.head),personal());
 });
 await check('Legacy original without SHA remains exact after ordinary reads and supports an explicit child without backfill',async()=>{
  const result=await upload('building-18','legacy-fixture');ids.legacy=result.document.id;const raw=await storedDocument(ids.legacy);delete raw.sha256;delete raw.revision;
  const db=await h.db(),legacyPayload=JSON.stringify(raw);await db.batch([db.prepare("UPDATE module_records SET payload=? WHERE workspace_id=? AND collection='documents' AND id=?").bind(legacyPayload,h.workspace,ids.legacy),db.prepare("DELETE FROM module_records WHERE workspace_id=? AND collection='documentCommands' AND json_extract(payload,'$.documentId')=?").bind(h.workspace,ids.legacy)]);
  const before=await h.documentRows();const view=doc(await h.get(),ids.legacy);assert.equal(view.sha256,undefined);await download(result.original);assert.deepEqual(await h.documentRows(),before);
  const command=appendCommand(view,view,'legacy-child'),child=await append(command);rememberAppend(child,command);ids.legacyChild=child.document.id;assert.equal(child.document.revision.parentId,ids.legacy);assert.deepEqual(await storedDocument(ids.legacy),raw);
 });
 await check('Legacy missing-class and personal-class originals stay readable but cannot create a revision or bypass current upload governance',async()=>{
  ids.legacyGovernance=[];
  for(const [label,dataClass,code]of [['legacy-missing-class',undefined,'DATA_CLASS_REQUIRED'],['legacy-personal-class','personal','PERSONAL_DATA_DISABLED']]){
   // These fresh, synthetic originals are explicitly shaped like historical
   // 0.25 records before the scenario: no server-hash/lineage/command fields.
   // Their harmless test bytes never contain personal information.
   const created=await upload('building-18',label),legacy=await storedDocument(created.document.id);delete legacy.sha256;delete legacy.revision;
   if(dataClass===undefined)delete legacy.dataClass;else legacy.dataClass=dataClass;
   const db=await h.db(),payload=JSON.stringify(legacy);
   await db.batch([db.prepare("UPDATE module_records SET payload=? WHERE workspace_id=? AND collection='documents' AND id=?").bind(payload,h.workspace,legacy.id),db.prepare("DELETE FROM module_records WHERE workspace_id=? AND collection='documentCommands' AND json_extract(payload,'$.documentId')=?").bind(h.workspace,legacy.id)]);
   const before=await h.snapshot(),visible=doc(await h.get(),legacy.id);assert.equal(visible.sha256,undefined);assert.equal(visible.dataClass,dataClass);await download(created.original);
   const response=await append(appendCommand(visible,visible,label+'-forbidden'),{expected:422});assert.equal(response.payload.code,code);assert.deepEqual(await h.snapshot(),before);assert.equal(await rawModule('documents',legacy.id),payload);
   ids.legacyGovernance.push({id:legacy.id,code});
  }
 });
 await check('Accepted report retains its old original and exact submitted snapshot after an explicit new revision',async()=>{
  let p=await h.get();await h.request('/api/house/schema',{body:{catalogVersion:'1.2.0',expectedRevision:p.state.revision}});
  const title='Documents accepted work '+h.runId;p=await h.mutate({action:'entity.create',entity:{typeId:'hop_service_plan',name:title,parentId:'building-19',description:'Synthetic independent work.',address:'',status:'active',visibility:'staff',data:{serviceName:'Synthetic revision history'},source:'Isolated0.26 fixture.'}});ids.service=p.state.entities.find(e=>e.name===title).id;
  p=await h.mutate({action:'work.create',work:{entityId:'building-19',serviceId:ids.service,title,description:'Preserved accepted evidence.',status:'planned',priority:'normal',contractorId:null,dueDate:today,plannedAmount:null,actualAmount:0,source:'Synthetic original preservation.'}});let work=p.state.works.find(w=>w.title===title);ids.work=work.id;
  p=await h.mutate({action:'work.assign',id:work.id,version:work.version,responsibility:{executorId:ids.executor,reviewerId:ids.reviewer,reviewerDeputyId:null,reviewDueDate:day(2)},reason:'Independent synthetic reviewer.'});work=item(p,'works',work.id);
  p=await h.mutate({action:'work.update',id:work.id,version:work.version,status:'in_progress'},h.people.executor,ids.executor);work=item(p,'works',work.id);
  const original=await upload('building-19','accepted-report-original',{workId:work.id,person:h.people.executor,membership:ids.executor});ids.reportOriginal=original.document.id;
  p=await h.mutate({action:'work-report.save',workId:work.id,workVersion:work.version,version:0,report:{periodFrom:today,periodTo:today,performedAt:today,summary:'Synthetic performed inspection.',result:'Synthetic completion evidence.',quantity:null,unit:'',documentIds:[ids.reportOriginal]}},h.people.executor,ids.executor);work=item(p,'works',work.id);let report=p.state.workReports.find(r=>r.workId===work.id);
  p=await h.mutate({action:'work-report.submit',id:report.id,version:report.version,workVersion:work.version},h.people.executor,ids.executor);work=item(p,'works',work.id);report=item(p,'workReports',report.id);
  p=await h.mutate({action:'work-report.review',id:report.id,version:report.version,workVersion:work.version,decision:'accept',comment:'Independent accepted original.'},h.people.reviewer,ids.reviewer);ids.report=report.id;ids.acceptedReport=await rawModule('workReports',ids.report);
  const selected=doc(await h.get(),ids.reportOriginal),command=appendCommand(selected,selected,'report-new-edition'),child=await append(command);rememberAppend(child,command);ids.reportChild=child.document.id;
  assert.equal(await rawModule('workReports',ids.report),ids.acceptedReport);assert.deepEqual(item(await h.get(),'workReports',ids.report).rounds.at(-1).snapshot.documentIds,[ids.reportOriginal]);await download(original.original,context(h.people.reviewer,ids.reviewer));
 });
 await check('Private request association is inherited by a new child without rewriting correspondence or exposing B/limited history',async()=>{
  let p=await h.mutate({action:'request.submit',version:0,clientSubmissionId:key(),input:{entityId:'building-19',kind:'general',title:'Private revision request '+h.runId,text:'Synthetic private correspondence.',applicantRelation:'other',relationBasis:'Synthetic applicant fixture.'}},h.people.resident,ids.resident);let request=p.state.requests.at(-1);ids.request=request.id;
  p=await h.mutate({action:'request.assign',id:request.id,version:request.version,assigneeId:ids.a,dueDate:day(2),deadlineBasis:'Synthetic explicit processing date.',reason:'Exact A handler.'});request=item(p,'requests',request.id);
  const original=await upload('building-19','request-private-original',{visibility:'members'});ids.requestOriginal=original.document.id;
  p=await h.mutate({action:'request.respond',id:request.id,version:request.version,text:'Private reply with exact original.',documentIds:[ids.requestOriginal]},h.people.multi,ids.a);ids.requestSnapshot=await rawModule('requests',request.id);
  const selected=doc(await h.get(),ids.requestOriginal),command=appendCommand(selected,selected,'request-private-child'),child=await append(command);rememberAppend(child,command);ids.requestChild=child.document.id;
  assert.equal(await rawModule('requests',request.id),ids.requestSnapshot);
  for(const options of [alternate(),context(h.people.viewer,ids.limited)]){
   const view=await h.request('/api/workspace',options),exported=await h.request('/api/export',options);hidden(view,[ids.requestChild,child.document.sha256,command.reason]);hidden(exported,[ids.requestChild,child.document.sha256,command.reason]);
   await h.request('/api/documents/'+ids.requestChild,{...options,expected:404});await append(appendCommand(selected,child.document,'forbidden-private-append'),{...options,expected:404});
   const records=await h.request('/api/records/building-19?scope=subtree',options);hidden(records,[ids.requestChild,command.reason]);
  }
  const reportB=await h.request('/api/workspace',alternate());hidden(reportB,[ids.reportChild]);await h.request('/api/documents/'+ids.reportChild,{...alternate(),expected:404});
 });
 await check('Other houses/workspaces, ambiguous and foreign selectors never expose or append known original IDs',async()=>{
  const head=doc(await h.get(),ids.head);
  await documentsUnchanged(async()=>{
   await append(appendCommand(head,head,'wrong-house'),{...alternate(),expected:404});
   await h.request('/api/documents/'+head.id,{...alternate(),expected:404});
   await append(appendCommand(head,head,'ambiguous'),{person:h.people.multi,expected:409});
   await h.request('/api/documents/'+head.id,{person:h.people.multi,membership:ids.executor,expected:403});
   await h.request('/api/documents/'+head.id,{person:h.people.other,own:true,expected:404});
  });
 });
 await check('R2 failure and real native D1 trigger rejection publish no document and preserve every previous original',async()=>{
  const head=doc(await h.get(),ids.head);
  await documentsUnchanged(async()=>{h.armFault('r2-before-put');await append(appendCommand(head,head,'r2-fail'),{...personal(),expected:500});assert.equal(h.fault,undefined);});
  const db=await h.db();await db.prepare("CREATE TRIGGER documents_synthetic_abort BEFORE UPDATE OF revision ON workspaces BEGIN SELECT RAISE(ABORT,'Synthetic0.26 D1 commit fault'); END").run();
  const rowsBefore=await h.documentSnapshot(),oldObjects=(await h.snapshot()).originals;
  try{
   const rejected=await append(appendCommand(head,head,'d1-fail'),{...personal(),expected:503});assert.equal(rejected.payload.code,'DOCUMENT_COMMIT_UNKNOWN');assert.equal(await h.documentSnapshot(),rowsBefore);
   const after=(await h.snapshot()).originals;for(const original of oldObjects)assert.deepEqual(after.find(row=>row.key===original.key),original);
   ids.uncertainOrphanKeys=after.filter(row=>!oldObjects.some(old=>old.key===row.key)).map(row=>row.key);assert.equal(ids.uncertainOrphanKeys.length,1,'Uncertain commit conservatively retains its own inaccessible object.');
  }finally{await db.prepare('DROP TRIGGER documents_synthetic_abort').run();}
 });
 await check('A missing source original is refused before put; the temporarily removed synthetic object is restored with exact bytes and metadata',async()=>{
  const head=doc(await h.get(),ids.head),stored=await storedDocument(head.id),bucket=await h.bucket(),object=await bucket.get(stored.fileKey),content=new Uint8Array(await object.arrayBuffer()),metadata={httpMetadata:object.httpMetadata,customMetadata:object.customMetadata,sha256:Buffer.from(stored.sha256,'hex')};
  const beforeRows=await h.documentSnapshot();await bucket.delete(stored.fileKey);
  try{const beforeObjects=(await h.snapshot()).originals,response=await append(appendCommand(head,head,'source-missing'),{...personal(),expected:404});assert.equal(response.payload.code,'FILE_MISSING');assert.equal(await h.documentSnapshot(),beforeRows);assert.deepEqual((await h.snapshot()).originals,beforeObjects);}finally{await bucket.put(stored.fileKey,content,metadata);}
  await download(originals.find(o=>o.id===head.id),personal());const restored=await bucket.get(stored.fileKey);assert.deepEqual(restored.httpMetadata,object.httpMetadata);assert.deepEqual(restored.customMetadata,object.customMetadata);
 });
 await check('Actual native D1 commit followed by a lost binding result resolves the durable command and preserves its successful original',async()=>{
  const before=await h.snapshot(),beforeDocuments=(await h.documentRows()).length,beforeCommands=await moduleCount('documentCommands'),beforeAudit=await moduleCount('audit');
  const stoppedAt=new Date().toISOString();await h.stop();h.proxyDatabase=true;await h.start();assert.deepEqual(await h.snapshot(),before);
  const head=doc(await h.get(),ids.head),command=appendCommand(head,head,'native-postcommit-result-loss');h.armFault('d1-after-commit');
  let accepted,committed;
  try{
   accepted=await append(command,personal());assert.equal(accepted.payload.replayed,true);assert.equal(h.fault,undefined);
   const fault=h.faultEvents.findLast(event=>event.kind==='d1-after-commit');assert.ok(fault);assert.equal(fault.nativeFirstStatementChanges,1);
   committed=await h.snapshot();assert.equal(committed.originals.length,before.originals.length+1);for(const original of before.originals)assert.deepEqual(committed.originals.find(row=>row.key===original.key),original);
   assert.equal((await h.documentRows()).length,beforeDocuments+1);assert.equal(await moduleCount('documentCommands'),beforeCommands+1);assert.equal(await moduleCount('audit'),beforeAudit+1);
   const repeated=await append(command,personal());assert.equal(repeated.document.id,accepted.document.id);assert.deepEqual(await h.snapshot(),committed);
   rememberAppend(accepted,command);ids.head=accepted.document.id;ids.chain.push(ids.head);ids.nativePostcommit={documentId:accepted.document.id,command,stoppedAt,replayed:true,nativeChanges:1};
  }finally{await h.stop();h.proxyDatabase=false;await h.start();}
  assert.deepEqual(await h.snapshot(),committed);await download(originals.find(original=>original.id===accepted.document.id),personal());
 });
 await check('Permission reduction after real R2 put blocks commit without borrowing B and cleans only its own uncommitted key',async()=>{
  const head=doc(await h.get(),ids.head),before=await h.documentSnapshot(),objects=(await h.snapshot()).originals;
  h.armFault('after-put',()=>updateMember(ids.a,{entityIds:['building-19']}));
  await append(appendCommand(head,head,'midflight-downscope'),{...personal(),expected:409});
  assert.equal(h.fault,undefined);assert.equal(await h.documentSnapshot(),before);assert.deepEqual((await h.snapshot()).originals,objects);
  await updateMember(ids.a,{entityIds:['building-18','building-19']});await download(originals.find(o=>o.id===ids.head),personal());
 });
 await check('Revoke between real put and CAS blocks commit; saved replay after revocation is reauthorized and cannot return its result',async()=>{
  const head=doc(await h.get(),ids.head),before=await h.documentSnapshot(),objects=(await h.snapshot()).originals;
  h.armFault('after-put',async()=>{const current=await member(ids.a);await h.request('/api/access',{body:{action:'member.revoke',id:ids.a,expectedVersion:current.version}});});
  await append(appendCommand(head,head,'midflight-revoke'),{...personal(),expected:403});assert.equal(await h.documentSnapshot(),before);assert.deepEqual((await h.snapshot()).originals,objects);
  await append(ids.replay.command,{...personal(),expected:403});
  const invitation=await h.request('/api/access',{body:{action:'invitation.create',invitation:{email:h.people.multi.email,organizationId:'org-manager',entityIds:['building-18','building-19'],modules:allModules,role:'manager',validTo:null}}});
  const accepted=await h.request('/api/invitations/accept',{person:h.people.multi,own:true,body:{token:invitation.token}});assert.equal(accepted.membershipId,ids.a);assert.equal((await append(ids.replay.command,personal())).document.id,ids.replay.documentId);
 });
 await check('Demo, external and bank source originals retain their explicit immutable refusal; unrelated bank bytes stay exact',async()=>{
  const p=await h.get(),demo=p.state.documents.find(d=>d.demo);assert.ok(demo);
  await append(appendCommand(demo,demo,'demo-forbidden'),{expected:422});
  const result=await upload('building-18','external-fixture'),external=await storedDocument(result.document.id);external.id='doc_external_'+key();external.fileKey=null;delete external.sha256;delete external.revision;
  const db=await h.db();await db.prepare("INSERT INTO module_records(workspace_id,collection,id,entity_id,payload) VALUES (?,'documents',?,?,?)").bind(h.workspace,external.id,external.entityId,JSON.stringify(external)).run();
  const denied=await append(appendCommand(external,external,'external-forbidden'),{expected:422});assert.equal(denied.payload.code,'FILE_MISSING');
  const bank=await bankOriginal(),before=await rawModule('bankStatements',ids.bankStatement);await append(appendCommand(bank,bank,'bank-forbidden'),{expected:422});assert.equal(await rawModule('bankStatements',ids.bankStatement),before);await download(originals.find(o=>o.id===bank.id));ids.bankStored=await rawModule('documents',bank.id);ids.bankStatementStored=before;
 });
 await check('A checksum mismatch in native R2 is rejected by real download and inline; the synthetic original is restored exactly',async()=>{
  const original=originals.find(o=>o.id===ids.root),stored=await storedDocument(ids.root),bucket=await h.bucket(),object=await bucket.get(stored.fileKey);
  const before=new Uint8Array(await object.arrayBuffer()),metadata={httpMetadata:object.httpMetadata,customMetadata:object.customMetadata};
  const corrupt=new Uint8Array(before);corrupt[corrupt.length-1]^=1;await bucket.put(stored.fileKey,corrupt,metadata);
  try{const response=await h.request('/api/documents/'+ids.root,{expected:503});assert.equal(response.code,'DOCUMENT_INTEGRITY');const inline=await h.request('/api/documents/'+ids.root+'?inline=1',{expected:503});assert.equal(inline.code,'DOCUMENT_INTEGRITY');}finally{await bucket.put(stored.fileKey,before,metadata);}
  await download(original);assert.equal(hash(new Uint8Array(await(await bucket.get(stored.fileKey)).arrayBuffer())),original.sha256);
 });
 await check('Malformed stored lineage is rejected by the actual ordinary Worker and never repaired by reading',async()=>{
  const target=ids.chain[1],db=await h.db(),original=await rawModule('documents',target),changed=JSON.parse(original);changed.revision.parentId=target;
  await db.prepare("UPDATE module_records SET payload=? WHERE workspace_id=? AND collection='documents' AND id=?").bind(JSON.stringify(changed),h.workspace,target).run();
  try{const failure=await h.request('/api/workspace',{expected:503});assert.equal(failure.code,'DOCUMENT_STORAGE');assert.equal(await rawModule('documents',target),JSON.stringify(changed));}finally{await db.prepare("UPDATE module_records SET payload=? WHERE workspace_id=? AND collection='documents' AND id=?").bind(original,h.workspace,target).run();}
 });
 await check('Before restart every old and new exact original and historical reference has a persistence checkpoint',async()=>{
  for(const original of originals){await download(original);if(original.filename.endsWith('.png'))await inlineOriginal(original);}
  assert.equal(await rawModule('workReports',ids.report),ids.acceptedReport);assert.equal(await rawModule('requests',ids.request),ids.requestSnapshot);assert.equal(await rawModule('documents',ids.bank),ids.bankStored);assert.equal(await rawModule('bankStatements',ids.bankStatement),ids.bankStatementStored);
  snapshotBeforeRestart=await h.snapshot();projectionsBeforeRestart=await projected();
 });
 const stoppedAt=new Date().toISOString();await h.stop();await h.start();const restartedAt=new Date().toISOString();phase='restart';
 ids.restart={stoppedAt,restartedAt,newRuntimeInstance:true};
 await check('New runtime reads exact D1/native R2 state and replays the same committed command without another append',async()=>{
  assert.equal(await h.migrate(),0);assert.deepEqual(await h.snapshot(),snapshotBeforeRestart);assert.deepEqual(await projected(),projectionsBeforeRestart);
  const replay=await append(ids.replay.command,personal());assert.equal(replay.document.id,ids.replay.documentId);assert.deepEqual(await h.snapshot(),snapshotBeforeRestart);
 });
 await check('All exact IDs/bytes/SHA and private lineage/history projections survive actual dispose and restart',async()=>{
  for(const original of originals){await download(original);if(original.filename.endsWith('.png'))await inlineOriginal(original);}assert.equal(await rawModule('workReports',ids.report),ids.acceptedReport);assert.equal(await rawModule('requests',ids.request),ids.requestSnapshot);
  hidden(await h.request('/api/export',alternate()),[ids.requestChild,ids.reportChild]);await h.request('/api/documents/'+ids.requestChild,{...alternate(),expected:404});
  for(const id of ids.chain)assert.ok(doc(await h.get(),id));assert.equal(await rawModule('documents',ids.bank),ids.bankStored);
 });
}catch(error){failure={message:error.message,stack:error.stack};}
finally{
 await h.stop();const sourceAfter=await inventory();
 const report={completed:!failure,failure,startedAt,finishedAt:new Date().toISOString(),command:[process.execPath,...process.argv.slice(1)],cwd:process.cwd(),directory,sourceBefore:{files:sourceBefore.sourceFiles,treeSha256:sourceBefore.sourceTreeSha256},sourceAfter:{files:sourceAfter.sourceFiles,treeSha256:sourceAfter.sourceTreeSha256},artifact:h.artifact,artifacts:h.artifacts,checks,passed:checks.filter(c=>c.result==='PASS').length,failed:checks.filter(c=>c.result==='FAIL').length,httpRequests:h.requests.length,requests:h.requests,ids,originals:originals.map(original=>({...original,content:undefined})),restart:ids.restart||null,faultEvents:h.faultEvents,nativeSqlCommitProofs:h.sqlCommits,browserAccepted:false,syntheticOnly:true,outboundDisabled:true,cleanup:{disposed:true},scope:'Real0.26 application HTTP; nativeD1/R2; test-onlyR2forwarding faultinstrumentation; no productionbypass.'};
 await writeFile(path.join(directory,'summary.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});await writeFile(path.join(directory,'raw-requests-responses.json'),JSON.stringify(h.raw,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({completed:report.completed,passed:report.passed,failed:report.failed,httpRequests:report.httpRequests,sourceBefore:report.sourceBefore,artifact:report.artifact,failure}));
 if(failure)process.exitCode=1;
}

async function rawModule(collection,id){const row=await(await h.db()).prepare('SELECT payload FROM module_records WHERE workspace_id=? AND collection=? AND id=?').bind(h.workspace,collection,id).first();assert.ok(row,collection+'/'+id);return row.payload;}
async function moduleCount(collection){return(await(await h.db()).prepare('SELECT COUNT(*) AS count FROM module_records WHERE workspace_id=? AND collection=?').bind(h.workspace,collection).first()).count;}
