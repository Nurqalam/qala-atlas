#!/usr/bin/env node
// Genuine accepted 0.26 portable archive -> production Node handlers -> a new
// process on the same physical data. No identity headers or business mocks.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { fork } from 'node:child_process';
import { randomBytes,randomUUID,createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { importCloudflare026 } from '../scripts/standalone-archive.mjs';
import { validateArchive,TABLES } from '../scripts/local-archive-format.mjs';
import { bootstrapInstallation } from '../scripts/standalone-bootstrap.mjs';
import { openNodeStorage } from '../scripts/standalone-storage.mjs';
import { createStandaloneAuth } from '../lib/standalone-auth.mjs';

const root=fileURLToPath(new URL('../',import.meta.url)),args=process.argv.slice(2),option=name=>{const index=args.indexOf(name);return index<0?null:args[index+1];};
const directory=path.resolve(option('--directory')??path.join(root,'../handoff-v028/private-node-import-http',randomUUID()));
await fs.mkdir(directory,{recursive:true,mode:0o700});
const archive=path.resolve(option('--legacy-archive')??path.join(root,'../documents-v026/outputs/v026-ad04/new26.zip'));
const build=JSON.parse(await fs.readFile(path.resolve(option('--build-pointer')??path.join(root,'outputs/latest-build-node.json')),'utf8'));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const startedAt=new Date().toISOString(),checks=[],requests=[],processes=[],stdout=[],stderr=[],cookies={};
let child,failure,phase='import',adminPassword=randomBytes(24).toString('base64url'),memberPassword=randomBytes(24).toString('base64url'),ownerUserPassword=randomBytes(24).toString('base64url'),unlinkedPassword=randomBytes(24).toString('base64url');
const data=path.join(directory,'data'),configFile=path.join(directory,'config.json'),databaseFile=path.join(data,'application.sqlite');
const port=await new Promise(resolve=>{const probe=net.createServer();probe.listen(0,'127.0.0.1',()=>{const value=probe.address().port;probe.close(()=>resolve(value));});});
const base=`http://127.0.0.1:${port}`;
const accounts={admin:{email:'migration-admin@synthetic.invalid',password:adminPassword},member:{email:'migration-linked-member@synthetic.invalid',password:memberPassword},ownerUser:{email:'migration-former-owner@synthetic.invalid',password:ownerUserPassword}};
const check=async(name,callback)=>{const begin=new Date().toISOString();try{await callback();checks.push({name,status:'PASS',startedAt:begin,finishedAt:new Date().toISOString()});console.log('PASS '+name);}catch(error){checks.push({name,status:'FAIL',startedAt:begin,error:error.message});throw error;}};
const nativeRows=()=>{const db=new DatabaseSync(databaseFile,{readOnly:true});try{return Object.fromEntries(TABLES.map(table=>[table,db.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all().map(row=>({...row}))]));}finally{db.close();}};
const accountRows=()=>{const db=new DatabaseSync(databaseFile,{readOnly:true});try{return db.prepare('SELECT * FROM auth_accounts ORDER BY principal_id').all().map(row=>({...row}));}finally{db.close();}};
const isLive=row=>row.revoked_at===null&&row.valid_from<=new Date().toISOString()&&(row.valid_to===null||row.valid_to>new Date().toISOString());
async function artifactIdentity() {
  const files=[];async function walk(relative=''){for(const entry of await fs.readdir(path.join(build.artifact.root,relative),{withFileTypes:true})){assert.equal(entry.isSymbolicLink(),false);const name=relative?relative+'/'+entry.name:entry.name;if(entry.isDirectory())await walk(name);else{const bytes=await fs.readFile(path.join(build.artifact.root,name));files.push({path:name,bytes:bytes.length,sha256:sha(bytes)});}}}
  await walk();files.sort((a,b)=>a.path.localeCompare(b.path));return {files:files.length,treeSha256:sha(files.map(file=>file.path+'\0'+file.sha256+'\0'+file.bytes+'\n').join(''))};
}
async function start() {
  const env={...process.env};for(const key of ['QALA_DATA_DIR','QALA_BASE_URL','QALA_TRANSPORT','QALA_LISTEN_HOST','QALA_PORT','QALA_DIST_DIR'])delete env[key];env.QALA_CONFIG=configFile;
  child=fork(path.join(root,'scripts/standalone-server.mjs'),[],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});
  const record={pid:child.pid,phase,startedAt:new Date().toISOString(),exited:false};processes.push(record);let pending='';
  child.stdout.on('data',bytes=>stdout.push(bytes));child.stderr.on('data',bytes=>stderr.push(bytes));child.once('exit',(exitCode,signal)=>{record.exited=true;record.exitCode=exitCode;record.signal=signal;record.finishedAt=new Date().toISOString();});
  await new Promise((resolve,reject)=>{
    const current=child,timer=setTimeout(()=>{cleanup();reject(new Error('Production Node startup timeout.'));},30000);
    const cleanup=()=>{clearTimeout(timer);current.stdout.off('data',ready);current.off('exit',earlyExit);};
    const earlyExit=()=>{cleanup();reject(new Error('Production Node exited before readiness.'));};
    const ready=bytes=>{pending+=bytes.toString('utf8');let line;while((line=pending.indexOf('\n'))>=0){const value=pending.slice(0,line);pending=pending.slice(line+1);try{if(JSON.parse(value).ready===true){cleanup();resolve();return;}}catch{ /* vinext startup text is retained in stdout */ }}};
    current.stdout.on('data',ready);current.once('exit',earlyExit);
  });
}
async function stop() {
  if(!child)return;const current=child;if(current.exitCode!==null){child=null;return;}
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Owned production Node shutdown timeout.')),30000);current.once('exit',code=>{clearTimeout(timer);if(code===0)resolve();else reject(new Error('Owned production Node shutdown failed.'));});current.send('shutdown');});child=null;
}
async function call(route,{person='admin',body,status=200,binary=false}={}) {
  const response=await fetch(new URL(route,base),{method:body===undefined?'GET':'POST',redirect:'manual',headers:{...(cookies[person]?{cookie:cookies[person]}:{}),...(body===undefined?{}:{Origin:base,'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(30000)});
  const bytes=Buffer.from(await response.arrayBuffer());requests.push({sequence:requests.length+1,phase,person,method:body===undefined?'GET':'POST',path:route,status:response.status,expected:status,responseBytes:bytes.length});
  assert.equal(response.status,status,`${person} ${route} expected ${status}, got ${response.status}`);
  if(response.headers.get('set-cookie'))cookies[person]=response.headers.get('set-cookie').split(';')[0];
  return {response,bytes,payload:binary?bytes:JSON.parse(bytes.toString('utf8'))};
}
async function login(person) {return call(person==='admin'?'/api/auth/admin-login':'/api/auth/login',{person,body:accounts[person]});}
let old,archiveHash,selected,ownerUser,adminId,artifactBefore,importResult,downloadChecks=0,ordinaryEntityIds=[];
try {
  await check('read-only-pinned-accepted026-archive-and-current-production-artifact',async()=>{
    archiveHash=sha(await fs.readFile(archive));old=await validateArchive(archive);assert.equal(old.manifest.application.version,'0.26.0');assert.ok(old.tables.workspaces.length>0);
    selected=old.tables.workspace_members.find(row=>isLive(row)&&JSON.parse(row.entity_ids).length>0&&JSON.parse(row.modules).includes('overview'));
    assert.ok(selected,'Accepted synthetic archive must contain a live ordinary membership.');
    ownerUser=old.tables.workspaces.find(row=>row.owner_id!==selected.principal_id&&!old.tables.workspace_members.some(member=>member.principal_id===row.owner_id&&member.workspace_id===row.id&&isLive(member)));
    assert.ok(ownerUser,'Accepted archive must contain a historical owner without a personal membership in that workspace.');
    artifactBefore=await artifactIdentity();assert.equal(artifactBefore.treeSha256,build.artifact.treeSha256);
  });
  await check('genuine026-import-explicit-credential-binding-preserves-legacy-nine-tables',async()=>{
    importResult=await importCloudflare026({archive,target:data,workspaceId:selected.workspace_id});assert.equal(importResult.status,'PASS');assert.deepEqual(nativeRows(),old.tables);
    const admin=await bootstrapInstallation({dataRoot:data,email:accounts.admin.email,password:adminPassword});adminId=admin.account.principalId;assert.equal(admin.installation.mode,'imported');
    const storage=openNodeStorage(data);try{
      const auth=createStandaloneAuth({db:storage.db,transport:'loopback',baseUrl:base});
      const bound=await auth.operatorBindAccount({principalId:selected.principal_id,email:accounts.member.email,password:memberPassword,displayName:'Synthetic imported member',admin:false});assert.equal(bound.principalId,selected.principal_id);
      await auth.operatorBindAccount({principalId:ownerUser.owner_id,email:accounts.ownerUser.email,password:ownerUserPassword,displayName:'Synthetic former owner as ordinary account',admin:false});
      for(const object of old.objects){const original=await storage.bucket.get(object.key);assert.equal(sha(Buffer.from(await original.arrayBuffer())),object.sha256);}
    }finally{storage.close();}
    assert.deepEqual(nativeRows(),old.tables);await fs.writeFile(configFile,JSON.stringify({dataRoot:data,baseUrl:base,transport:'loopback',host:'127.0.0.1',port,outDir:build.artifact.root}));
  });
  await check('production-admin-cookie-sees-every-imported-workspace-without-seed',async()=>{
    phase='first-process';await start();await call('/api/workspaces',{person:'anonymous',status:401});await login('admin');
    const choices=(await call('/api/workspaces')).payload;assert.deepEqual(choices.workspaces.map(row=>row.id).sort(),old.tables.workspaces.map(row=>row.id).sort());
    for(const workspace of old.tables.workspaces){const result=(await call('/api/workspace?workspaceId='+workspace.id)).payload;assert.equal(result.meta.isOwner,true);assert.equal(result.meta.workspaceId,workspace.id);assert.equal(result.state.revision,workspace.revision);assert.equal(result.state.name,workspace.name);}
    assert.deepEqual(nativeRows(),old.tables);
  });
  await check('real-document-download-and-inline-preserve-imported-original-sha',async()=>{
    for(const object of old.objects)for(const reference of object.referencedBy){
      const record=old.tables.module_records.find(row=>row.workspace_id===reference.workspaceId&&row.collection==='documents'&&row.id===reference.documentId),document=JSON.parse(record.payload),route='/api/documents/'+encodeURIComponent(reference.documentId)+'?workspaceId='+reference.workspaceId;
      const result=await call(route,{binary:true});assert.equal(sha(result.bytes),object.sha256);assert.equal(result.bytes.length,object.bytes);assert.equal(result.response.headers.get('content-type'),document.mime);downloadChecks++;
      if(['application/pdf','image/png','image/jpeg','image/webp'].includes(document.mime)){const inline=await call(route+'&inline=1',{binary:true});assert.equal(sha(inline.bytes),object.sha256);assert.match(inline.response.headers.get('content-disposition'),/^inline;/u);downloadChecks++;}
    }
    assert.ok(downloadChecks>0);assert.deepEqual(nativeRows(),old.tables);
  });
  await check('explicit-linked-ordinary-membership-gets-own-projection-and-no-owner-fallback',async()=>{
    await login('member');const choices=(await call('/api/workspaces',{person:'member'})).payload;
    assert.ok(choices.workspaces.length>0);assert.ok(choices.workspaces.every(row=>row.role==='member'&&row.contexts.every(context=>old.tables.workspace_members.some(member=>member.id===context.membershipId&&member.principal_id===selected.principal_id&&isLive(member)))));
    const route='/api/workspace?workspaceId='+selected.workspace_id+'&membershipId='+selected.id,result=(await call(route,{person:'member'})).payload;
    assert.equal(result.meta.isOwner,false);assert.equal(result.meta.membershipId,selected.id);ordinaryEntityIds=result.state.entities.map(entity=>entity.id);assert.ok(ordinaryEntityIds.length>0);
    const foreign=old.tables.workspaces.find(row=>!old.tables.workspace_members.some(member=>member.workspace_id===row.id&&member.principal_id===selected.principal_id&&isLive(member)));
    if(foreign)await call('/api/workspace?workspaceId='+foreign.id,{person:'member',status:403});
    await login('ownerUser');const ownerChoices=(await call('/api/workspaces',{person:'ownerUser'})).payload;assert.ok(!ownerChoices.workspaces.some(row=>row.id===ownerUser.id));await call('/api/workspace?workspaceId='+ownerUser.id,{person:'ownerUser',status:403});assert.deepEqual(nativeRows(),old.tables);
  });
  await check('matching-legacy-email-never-auto-claims-historical-principal-or-membership',async()=>{
    const email=selected.email.trim().toLowerCase();accounts.unlinked={email,password:unlinkedPassword};
    const created=(await call('/api/admin/accounts',{body:{email,displayName:'Synthetic matching historical email without binding',admin:false},status:201})).payload;
    assert.notEqual(created.account.principalId,selected.principal_id);
    await call('/api/auth/activate',{person:'anonymous',body:{token:created.activation.token,password:unlinkedPassword}});await login('unlinked');
    const choices=(await call('/api/workspaces',{person:'unlinked'})).payload;assert.equal(choices.workspaces.length,0);await call('/api/workspace?workspaceId='+selected.workspace_id,{person:'unlinked',status:403});assert.deepEqual(nativeRows(),old.tables);
  });
  await check('new-production-process-preserves-principals-permissions-history-and-originals',async()=>{
    const beforeAccounts=accountRows();await stop();phase='new-process';await start();await login('admin');await login('member');
    assert.deepEqual(accountRows(),beforeAccounts);assert.deepEqual(nativeRows(),old.tables);
    const result=(await call('/api/workspace?workspaceId='+selected.workspace_id+'&membershipId='+selected.id,{person:'member'})).payload;assert.equal(result.meta.membershipId,selected.id);assert.deepEqual(result.state.entities.map(entity=>entity.id),ordinaryEntityIds);
    for(const object of old.objects)for(const reference of object.referencedBy){const result=await call('/api/documents/'+encodeURIComponent(reference.documentId)+'?workspaceId='+reference.workspaceId,{binary:true});assert.equal(sha(result.bytes),object.sha256);}
    assert.deepEqual(nativeRows(),old.tables);assert.equal(sha(await fs.readFile(archive)),archiveHash);assert.deepEqual(await artifactIdentity(),artifactBefore);assert.notEqual(processes[0].pid,processes[1].pid);
  });
}catch(error){failure={message:error.message,stack:error.stack};console.error(error.message);}
finally {
  try{await stop();}catch(error){failure??={message:error.message};}
  await fs.writeFile(path.join(directory,'production.stdout.log'),Buffer.concat(stdout));await fs.writeFile(path.join(directory,'production.stderr.log'),Buffer.concat(stderr));
  const summary={format:'qala-v028-accepted026-production-import-http-v1',status:failure?'FAIL':'PASS',startedAt,finishedAt:new Date().toISOString(),sourceArchive:{path:archive,sha256:archiveHash,applicationVersion:old?.manifest.application.version},source:build.source,artifact:artifactBefore,import:importResult,checks,groups:{passed:checks.filter(row=>row.status==='PASS').length,failed:checks.filter(row=>row.status==='FAIL').length},applicationHttp:requests.length,requests,downloadChecks,legacyTables:old?Object.fromEntries(TABLES.map(table=>[table,{rows:old.tables[table].length,sha256:sha(JSON.stringify(old.tables[table]))}])):null,adminPrincipalId:adminId,linkedPrincipalId:selected?.principal_id,processes,failure,secretsLogged:false,cleanup:{ownedProcessesExited:processes.every(record=>record.exited),activeChild:!!child}};
  await fs.writeFile(path.join(directory,'summary.json'),JSON.stringify(summary,null,2)+'\n');console.log(JSON.stringify({status:summary.status,groups:summary.groups,applicationHttp:requests.length,downloadChecks,proof:path.join(directory,'summary.json')}));process.exitCode=failure?1:0;
  adminPassword=undefined;memberPassword=undefined;ownerUserPassword=undefined;unlinkedPassword=undefined;for(const key of Object.keys(cookies))delete cookies[key];
}
