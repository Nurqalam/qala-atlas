import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { fork } from 'node:child_process';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { setupSyntheticAccounts } from '../scripts/standalone-bootstrap.mjs';
import { HOUSE_OPERATIONS_CATALOG_VERSION } from '../lib/house-operations-catalog.ts';
import { backupNode, restoreNode, validateNodeArchive } from '../scripts/standalone-archive.mjs';
import { runDomainCases } from './standalone-domain-http.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const args=process.argv.slice(2),option=name=>{const i=args.indexOf(name);return i<0?null:args[i+1];};
const directory=path.resolve(option('--state')??path.join(root,'outputs','v028-http-'+Date.now().toString(36)));
const output=path.resolve(option('--output')??path.join(directory,'proof'));
await fs.mkdir(directory);await fs.mkdir(output,{recursive:true});
const data=path.join(directory,'data');
const build=process.env.QALA_DIST_DIR?{artifact:{root:process.env.QALA_DIST_DIR,treeSha256:'Linux exact image; RELEASE pins'},source:{profile:'image'}}:JSON.parse(await fs.readFile(path.join(root,'outputs/latest-build-node.json'),'utf8'));
const email='admin@synthetic.invalid',password=randomBytes(24).toString('base64url');
const seeded=await setupSyntheticAccounts({dataRoot:data,email,password});
const saved=JSON.parse(await fs.readFile(path.join(data,'LOCAL_TEST_CREDENTIALS.json'),'utf8'));
const accounts=Object.fromEntries(saved.accounts.map(account=>[account.email.split('@')[0],account]));
accounts.admin={email,password};
const port=await new Promise(resolve=>{const probe=net.createServer();probe.listen(0,'127.0.0.1',()=>{const value=probe.address().port;probe.close(()=>resolve(value));});});
const base=`http://127.0.0.1:${port}`,workspace=seeded.installation.workspaceId;
const config=path.join(directory,'config.json');
await fs.writeFile(config,JSON.stringify({dataRoot:data,baseUrl:base,transport:'loopback',host:'127.0.0.1',port,outDir:build.artifact.root}));
const checks=[],requests=[],cookies={},originals=[];let child,phase='initial',stdout=[],stderr=[],failure;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const db=()=>new DatabaseSync(path.join(data,'application.sqlite'));
const readRows=table=>{const database=db();try{return database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map(row=>({...row}));}finally{database.close();}};
function waitEvent(event) {return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{cleanup();reject(new Error('Host event timeout: '+event));},30000);const message=m=>{if(m.event===event){cleanup();resolve(m);}};const exit=()=>{cleanup();reject(new Error('Host exited before '+event));};const cleanup=()=>{clearTimeout(timer);child.off('message',message);child.off('exit',exit);};child.on('message',message);child.once('exit',exit);});}
async function start(){child=fork(path.join(root,'tests/standalone-http-host.mjs'),[config],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});child.stdout.on('data',b=>stdout.push(b));child.stderr.on('data',b=>stderr.push(b));await waitEvent('ready');}
async function stop(){if(!child||child.exitCode!==null)return;const stopped=waitEvent('closed');child.send({action:'shutdown'});await stopped;await new Promise(resolve=>child.once('exit',resolve));child=null;}
async function arm(fault){const ready=waitEvent('armed');child.send({action:'fault',...fault});await ready;}
async function call(route,{person='admin',body,form,status=200,binary=false,headers={},selector=true}={}) {
  const url=new URL(route,base);if(selector&&route.startsWith('/api/')&&!route.startsWith('/api/auth')&&!route.startsWith('/api/admin')&&!route.startsWith('/api/health')) url.searchParams.set('workspaceId',workspace);
  const posting=body!==undefined||form!==undefined;
  const response=await fetch(url,{method:posting?'POST':'GET',redirect:'manual',headers:{...(cookies[person]?{cookie:cookies[person]}:{}),...(posting?{Origin:base,...(!form?{'content-type':'application/json'}:{})}:{}),...headers},...(posting?{body:form??JSON.stringify(body)}:{}),signal:AbortSignal.timeout(30000)});
  const type=response.headers.get('content-type')??'';
  const bytes=new Uint8Array(await response.arrayBuffer());let payload;
  if(!binary&&type.includes('json'))payload=JSON.parse(new TextDecoder().decode(bytes));else payload=binary?bytes:new TextDecoder().decode(bytes);
  requests.push({phase,path:url.pathname+url.search,method:posting?'POST':'GET',person,status:response.status,expected:status,bytes:bytes.byteLength,...(payload?.code?{code:payload.code}:{})});
  assert.ok((Array.isArray(status)?status:[status]).includes(response.status),`${route}: ${response.status} ${payload?.code??''} expected ${status}`);
  return {response,payload};
}
async function login(person){const result=await call('/api/auth/'+(person==='admin'?'admin-login':'login'),{person:'anonymous',body:accounts[person],selector:false});cookies[person]=result.response.headers.get('set-cookie').split(';')[0];return result.payload.account;}
async function get(person='admin'){return(await call('/api/workspace',{person})).payload;}
async function mutate(body,person='admin',status=200){return(await call('/api/workspace',{person,body,status})).payload;}
async function check(name,fn){try{await fn();checks.push({phase,name,result:'PASS'});console.log('PASS '+name);}catch(error){checks.push({phase,name,result:'FAIL',error:error.message});throw error;}}
function uploadForm(entity,label,extra={}){const bytes=new TextEncoder().encode('Synthetic QALA 0.27 original '+label+' '+randomUUID()),form=new FormData();form.set('file',new File([bytes],label+'.txt',{type:'text/plain'}));for(const[name,value]of Object.entries({entityId:entity,title:label,category:'Проверка',visibility:'staff',dataClass:'operational',source:'Синтетическая проверка 0.27',...extra}))form.set(name,String(value));return{form,bytes};}
async function upload(entity,label,person='a',extra={}){const input=uploadForm(entity,label,extra),result=await call('/api/documents',{person,form:input.form});const document=result.payload.state.documents.find(d=>d.filename===label+'.txt');assert.ok(document);originals.push({id:document.id,bytes:input.bytes,sha256:sha(input.bytes)});return document;}
async function revision(head,label,person='a',status=200,key=randomUUID()){const input=uploadForm('',label,{revisionOf:head.id,expectedHeadId:head.id,expectedVersion:head.version,clientSubmissionId:key,reason:'Синтетическое исправление '+label});for(const name of ['entityId','title','category','visibility','dataClass','source'])input.form.delete(name);const result=await call('/api/documents',{person,form:input.form,status});if(result.response.status===200){const document=result.payload.state.documents.find(d=>d.id===result.payload.documentId);originals.push({id:document.id,bytes:input.bytes,sha256:sha(input.bytes)});return{document,input,key,payload:result.payload};}return result;}
let admin,a,b,object,memberA,memberB,head,reportId,reportBytes,stableAccounts;
try {
 await start();
 await check('Production auth entrypoints, admin/A/B/object/unassigned/disabled matrix',async()=>{
  await call('/',{person:'anonymous',status:303,selector:false});await call('/login',{person:'anonymous',selector:false});await call('/admin/login',{person:'anonymous',selector:false});
  admin=await login('admin');a=await login('a');b=await login('b');object=await login('object');assert.notEqual(object.principalId,a.principalId);await login('unassigned');await call('/api/auth/login',{person:'anonymous',body:accounts.disabled,status:401});
  const registry=readRows('workspace_members');memberA=registry.find(row=>row.principal_id===a.principalId);memberB=registry.find(row=>row.principal_id===b.principalId);
  const A=await get('a'),B=await get('b'),O=await get('object');assert.ok(A.state.entities.some(e=>e.id==='building-18'));assert.ok(A.state.entities.some(e=>e.id==='building-19'));assert.ok(!A.state.entities.some(e=>e.id==='building-20'));assert.ok(!B.state.entities.some(e=>e.id==='building-18'));assert.ok(B.state.entities.some(e=>e.id==='building-20'));assert.ok(O.state.entities.some(e=>e.id==='business-cafe'));assert.ok(!O.state.entities.some(e=>e.id==='building-18'));
  const unassigned=await call('/api/workspaces',{person:'unassigned'});assert.deepEqual(unassigned.payload.workspaces,[]);await call('/api/workspace',{person:'unassigned',status:403});assert.equal(readRows('workspaces').length,1);
  await call('/api/admin/accounts',{person:'a',status:403});await call('/admin/accounts',{person:'a',status:403,selector:false});
 });
 await check('Forged identity/provider/admin headers and cookie do not grant access',async()=>{
  await call('/api/workspace',{person:'anonymous',status:401,headers:{'oai-authenticated-user-id':admin.principalId,'oai-authenticated-user-email':email,'x-user':admin.principalId,'x-admin':'true',cookie:'qala_session='+randomBytes(32).toString('hex')}});
  await call('/api/workspace?membershipId='+memberB.id,{person:'a',status:403});await call('/api/workspace?workspaceId=ws_'+'a'.repeat(32),{person:'a',selector:false,status:404});
  await call('/api/admin/accounts',{person:'a',body:{email:'evil@synthetic.invalid',displayName:'Forged',admin:true},status:403});
 });
 await check('Server-scoped HTML/bootstrap, search/map/counters/export/history/personal projections',async()=>{
  const html=(await call('/',{person:'a',selector:false})).payload;assert.ok(!html.includes('Дом 20 · квартал Самал'));assert.ok(!html.includes(b.principalId));
  const payload=await get('a');assert.ok(!JSON.stringify(payload).includes('password_hash'));assert.ok(!JSON.stringify(payload).includes('sessionHash'));assert.ok(!payload.state.works.some(work=>work.entityId==='building-20'));
  const exported=(await call('/api/export?entityId=building-20',{person:'a'})).payload;assert.ok(!exported.state.entities.some(entity=>entity.id==='building-20'));assert.ok(!JSON.stringify(exported).includes('password_hash'));
  for(const route of ['/api/records/building-20','/api/house-financial-report?houseId=building-20&period='+new Date().toISOString().slice(0,7)])await call(route,{person:'a',status:[403,404]});
  const search=await call('/api/city?q=Дом%2020',{person:'a'});assert.ok(!JSON.stringify(search.payload).includes('Дом 20 · квартал Самал'));
  assert.ok(!payload.state.audit.some(item=>item.entityId==='building-20'));
 });
 await check('Allowed business edit, foreign house/parent refusal, two concurrent CAS writes',async()=>{
  let p=await get('a'),house=p.state.entities.find(e=>e.id==='building-18');
  await mutate({action:'entity.update',id:house.id,version:house.version,patch:{description:'Синтетическая запись A'}},'a');
  await mutate({action:'entity.update',id:'building-20',version:1,patch:{description:'forbidden'}},'a',403);
  p=await get('a');house=p.state.entities.find(e=>e.id==='building-18');const results=await Promise.all(['one','two'].map(text=>mutate({action:'entity.update',id:house.id,version:house.version,patch:{description:'CAS '+text}},'a',[200,409])));assert.equal(results.filter(result=>result.state).length,1);
  await mutate({action:'entity.update',id:house.id,version:(await get('a')).state.entities.find(e=>e.id===house.id).version,patch:{parentId:'building-20'}},'a',[403,422]);
 });
 await check('Real filesystem originals and at least three immutable document revisions',async()=>{
  head=await upload('building-18','initial');for(const label of ['second','third','fourth'])head=(await revision(head,label)).document;
  for(const original of originals){const result=await call('/api/documents/'+original.id,{person:'a',binary:true});assert.equal(sha(result.payload),original.sha256);await call('/api/documents/'+original.id,{person:'b',status:404});}
  const originalB=await upload('building-20','b-only','b');await call('/api/documents/'+originalB.id,{person:'a',status:404});await call('/api/documents/'+originalB.id+'?inline=1',{person:'a',status:404});
 });
 await check('Durable replay after discarded response and native commit result loss; concurrent head conflict',async()=>{
  const saved=await revision(head,'replay');head=saved.document;const repeated=await call('/api/documents',{person:'a',form:saved.input.form});assert.equal(repeated.payload.documentId,head.id);
  await arm({batch:'lost'});head=(await revision(head,'lost-native-commit')).document;
  const old=head;const result=await Promise.all([revision(old,'race-one','a',[200,409]),revision(old,'race-two','a',[200,409])]);assert.equal(result.filter(r=>r.document).length,1);head=result.find(r=>r.document).document;
 });
 await check('Filesystem publication failure returns failure without damaging prior originals',async()=>{
  const before=readRows('module_records').filter(row=>row.collection==='documents');await arm({put:'fail'});await revision(head,'file-failure','a',500);assert.deepEqual(readRows('module_records').filter(row=>row.collection==='documents'),before);
  for(const original of originals)assert.equal(sha((await call('/api/documents/'+original.id,{person:'admin',binary:true})).payload),original.sha256);
 });
 await check('Accepted operation pins submitted original when later document revisions are added',async()=>{
  await call('/api/house/schema',{body:{catalogVersion:HOUSE_OPERATIONS_CATALOG_VERSION,expectedRevision:(await get()).state.revision}});
  const day=new Date().toISOString().slice(0,10),title='Synthetic accepted Node work';
  let p=await mutate({action:'entity.create',entity:{typeId:'hop_service_plan',name:title,parentId:'building-19',description:'Synthetic inspection',address:'',status:'active',visibility:'staff',data:{serviceName:'Synthetic'},source:'Synthetic0.27'}});const service=p.state.entities.find(e=>e.name===title).id;
  p=await mutate({action:'work.create',work:{entityId:'building-19',serviceId:service,title,description:'Synthetic acceptance',status:'planned',priority:'normal',contractorId:null,dueDate:day,plannedAmount:null,actualAmount:0,source:'Synthetic0.27'}});let work=p.state.works.find(w=>w.title===title);
  p=await mutate({action:'work.assign',id:work.id,version:work.version,responsibility:{executorId:memberA.id,reviewerId:'owner',reviewerDeputyId:null,reviewDueDate:null},reason:'Independent admin review'});work=p.state.works.find(w=>w.id===work.id);
  p=await mutate({action:'work.update',id:work.id,version:work.version,status:'in_progress'},'a');work=p.state.works.find(w=>w.id===work.id);
  const original=await upload('building-19','accepted-original','a',{workId:work.id});
  p=await mutate({action:'work-report.save',workId:work.id,workVersion:work.version,version:0,report:{periodFrom:day,periodTo:day,performedAt:day,summary:'Synthetic work performed',result:'Synthetic result',quantity:null,unit:'',documentIds:[original.id]}},'a');work=p.state.works.find(w=>w.id===work.id);let report=p.state.workReports.find(r=>r.workId===work.id);
  p=await mutate({action:'work-report.submit',id:report.id,version:report.version,workVersion:work.version},'a');report=p.state.workReports.find(r=>r.id===report.id);work=p.state.works.find(w=>w.id===work.id);
  p=await mutate({action:'work-report.review',id:report.id,version:report.version,workVersion:work.version,decision:'accept',comment:'Synthetic independently accepted'});reportId=report.id;reportBytes=readRows('module_records').find(row=>row.id===reportId).payload;
  await revision(original,'accepted-later');assert.equal(readRows('module_records').find(row=>row.id===reportId).payload,reportBytes);assert.deepEqual(p.state.workReports.find(r=>r.id===reportId).rounds.at(-1).snapshot.documentIds,[original.id]);
 });
 await runDomainCases({check,call,get,mutate,upload,revision,readRows,memberA,sha,originals});
 await check('Membership revoke and organization assignment revoke reject pending writes and preserve stable membership ID on reactivation',async()=>{
  const documents=()=>readRows('module_records').filter(row=>row.collection==='documents');const before=documents();
  await arm({put:'pause'});const paused=waitEvent('paused'),pending=revision(head,'membership-revoked','a',[403,409]);await paused;
  await call('/api/access',{body:{action:'member.revoke',id:memberA.id,expectedVersion:memberA.version}});child.send({action:'resume'});await pending;await call('/api/workspace',{person:'a',status:403});assert.deepEqual(documents(),before);
  const reactivated=await call('/api/admin/accounts/'+a.principalId+'/grants',{body:{action:'create',grant:{organizationId:memberA.organization_id,role:'manager',entityIds:['building-18','building-19'],modules:JSON.parse(memberA.modules),validTo:null}}});assert.equal(reactivated.payload.member.id,memberA.id);memberA=readRows('workspace_members').find(row=>row.id===memberA.id);
  const assignment=(await get()).state.organizationAssignments.find(item=>item.organizationId===memberA.organization_id);
  await arm({put:'pause'});const paused2=waitEvent('paused'),pending2=revision(head,'assignment-revoked','a',[403,409]);await paused2;
  await mutate({action:'organization.revoke',id:assignment.id,version:assignment.version,reason:'Synthetic revoke before commit'});child.send({action:'resume'});await pending2;assert.deepEqual(documents(),before);await call('/api/documents/'+head.id,{person:'a',status:404});
  await mutate({action:'organization.assign',version:assignment.version+1,assignment:{organizationId:assignment.organizationId,entityIds:assignment.entityIds,modules:assignment.modules,validFrom:assignment.validFrom,validTo:null,source:'Synthetic explicit restoration'}});
 });
 await check('House removal before real commit rejects pending ordinary writes',async()=>{
  const before=readRows('module_records').filter(row=>row.collection==='documents');await arm({put:'pause'});const paused=waitEvent('paused'),pending=revision(head,'revoked-before-commit','a',[401,403,409]);await paused;
  await call('/api/access',{body:{action:'member.update',id:memberA.id,expectedVersion:memberA.version,grant:{organizationId:memberA.organization_id,role:'manager',entityIds:['building-19'],modules:JSON.parse(memberA.modules),validTo:null}}});child.send({action:'resume'});await pending;
  assert.deepEqual(readRows('module_records').filter(row=>row.collection==='documents'),before);await call('/api/documents/'+head.id,{person:'a',status:404});
  memberA=readRows('workspace_members').find(row=>row.id===memberA.id);await call('/api/access',{body:{action:'member.update',id:memberA.id,expectedVersion:memberA.version,grant:{organizationId:memberA.organization_id,role:'manager',entityIds:['building-18','building-19'],modules:JSON.parse(memberA.modules),validTo:null}}});
  memberA=readRows('workspace_members').find(row=>row.id===memberA.id);
 });
 await check('Session logout and secondary admin disable before commit also reject owner writes',async()=>{
  const created=(await call('/api/admin/accounts',{body:{email:'second-admin@synthetic.invalid',displayName:'Synthetic second admin',admin:true},status:201})).payload;const secondPassword=randomBytes(24).toString('base64url');await call('/api/auth/activate',{person:'anonymous',body:{token:created.activation.token,password:secondPassword}});accounts.second={email:created.account.email,password:secondPassword};await login('second');
  const before=readRows('module_records').filter(row=>row.collection==='documents');await arm({put:'pause'});const paused=waitEvent('paused'),pending=revision(head,'admin-disabled-before-commit','second',[401,403]);await paused;
  const current=readRows('auth_accounts').find(row=>row.principal_id===created.account.principalId);await call('/api/admin/accounts/'+current.principal_id,{body:{action:'disable',expectedVersion:current.version}});child.send({action:'resume'});await pending;assert.deepEqual(readRows('module_records').filter(row=>row.collection==='documents'),before);
  await arm({put:'pause'});const pause2=waitEvent('paused'),pending2=revision(head,'logout-before-commit','a',[401,403]);await pause2;await call('/api/auth/logout',{person:'a',body:{}});child.send({action:'resume'});await pending2;await call('/api/workspace',{person:'a',status:401});await login('a');
 });
 await check('Real process stop and new runtime preserve IDs, credentials, history and exact originals',async()=>{
  stableAccounts=readRows('auth_accounts');const before=readRows('module_records');await stop();phase='restart';await start();await login('admin');await login('a');assert.deepEqual(readRows('auth_accounts'),stableAccounts);assert.deepEqual(readRows('module_records'),before);assert.equal(readRows('module_records').find(row=>row.id===reportId).payload,reportBytes);
  for(const original of originals)assert.equal(sha((await call('/api/documents/'+original.id,{person:'admin',binary:true})).payload),original.sha256);
 });
 await check('Offline backup validate restore starts a new production runtime with invalid old cookies and exact originals',async()=>{
  await stop();
  const outside=directory.startsWith(root)?path.resolve(root,'../handoff-v028/private-http-restore-'+randomUUID()):path.join(path.dirname(directory),'qala-restore-'+randomUUID());await fs.mkdir(outside);
  const archive=path.join(outside,'data.zip'),restored=path.join(outside,'restored');await backupNode({source:data,output:archive});await validateNodeArchive(archive);await restoreNode({archive,target:restored});
  await fs.writeFile(config,JSON.stringify({dataRoot:restored,baseUrl:base,transport:'loopback',host:'127.0.0.1',port,outDir:build.artifact.root}));phase='restore';await start();await call('/api/workspace',{person:'a',status:401});await login('admin');await login('a');const view=await get('a');assert.equal(view.meta.workspaceId,workspace);
  for(const original of originals)assert.equal(sha((await call('/api/documents/'+original.id,{person:'admin',binary:true})).payload),original.sha256);
 });
} catch(error) {failure={message:error.message,stack:error.stack};console.error(error.message);}
finally {
 try{await stop();}catch(error){failure??={message:error.message};}
 await fs.writeFile(path.join(output,'stdout.log'),Buffer.concat(stdout));await fs.writeFile(path.join(output,'stderr.log'),Buffer.concat(stderr));
 const summary={format:'qala-v028-production-node-http-v1',completed:!failure,source:build.source,artifact:build.artifact.treeSha256,checks,groups:{passed:checks.filter(c=>c.result==='PASS').length,failed:checks.filter(c=>c.result==='FAIL').length},applicationHttp:requests.length,requests,phase,failure,cleanup:{childStopped:!child},secretsLogged:false};
 await fs.writeFile(path.join(output,'summary.json'),JSON.stringify(summary,null,2));console.log(JSON.stringify({completed:summary.completed,groups:summary.groups,http:requests.length,proof:path.join(output,'summary.json')}));process.exitCode=failure?1:0;
}
