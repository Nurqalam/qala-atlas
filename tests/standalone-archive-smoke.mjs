#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { backupNode, restoreNode, validateNodeArchive, importCloudflare026 } from '../scripts/standalone-archive.mjs';
import { validateArchive, sha256 } from '../scripts/local-archive-format.mjs';
import { openNodeStorage } from '../scripts/standalone-storage.mjs';
import { bootstrapInstallation } from '../scripts/standalone-bootstrap.mjs';
import { createStandaloneAuth } from '../lib/standalone-auth.mjs';
import { createLocalOperationLock } from '../scripts/local-operation-lock.mjs';
import { encodeZip, decodeZip } from '../scripts/package-local-project.mjs';

const root=fileURLToPath(new URL('../',import.meta.url)),handoff=path.resolve(root,'../handoff-v028');
const args=process.argv.slice(2),option=name=>{const index=args.indexOf(name);return index<0?null:args[index+1];},portable=args.includes('--portable');
const id=randomUUID(),directory=option('--directory')?path.resolve(option('--directory')):path.join(handoff,'private-node-archive-tests',id);
await fs.mkdir(directory,{recursive:true,mode:0o700});
const oldArchive=option('--legacy-archive')??path.resolve(root,'../documents-v026/outputs/v026-ad04/new26.zip');
const startedAt=new Date().toISOString(),groups=[],events=[];
const group=async(name,callback)=>{const start=new Date().toISOString();try {await callback();groups.push({name,status:'PASS',startedAt:start,finishedAt:new Date().toISOString()});console.log('PASS '+name);}catch(error){groups.push({name,status:'FAIL',startedAt:start,error:error.message});throw error;}};
const authRequest=(route,body,cookie)=>new Request('http://127.0.0.1:3000'+route,{method:'POST',headers:{host:'127.0.0.1:3000',origin:'http://127.0.0.1:3000','content-type':'application/json',...(cookie?{cookie}:{})},body:JSON.stringify(body)});
const source=path.join(directory,'source'),restored=path.join(directory,'restored'),archive=path.join(directory,'node.zip');
let sourceId,workspaceId,password=randomBytes(24).toString('base64url'),cookie;
try {
  await group('operational-bootstrap-empty-and-idempotent',async()=>{
    const first=await bootstrapInstallation({dataRoot:source,email:'archive-admin@synthetic.invalid',password});sourceId=first.account.principalId;workspaceId=first.installation.workspaceId;
    const second=await bootstrapInstallation({dataRoot:source,email:'another-admin@synthetic.invalid',password:randomBytes(24).toString('base64url')});assert.equal(second.created,false);assert.equal(second.account.principalId,sourceId);
    const storage=openNodeStorage(source);try {assert.equal(storage.db.raw.prepare('SELECT COUNT(*) n FROM entities').get().n,0);assert.equal(storage.db.raw.prepare('SELECT COUNT(*) n FROM module_records').get().n,0);assert.equal(storage.db.raw.prepare('SELECT mode FROM workspaces').get().mode,'operational');assert.equal(storage.db.raw.prepare('SELECT COUNT(*) n FROM auth_accounts').get().n,1);}finally {storage.close();}
  });
  await group('offline-lock-refuses-live-instance',async()=>{
    const lock=createLocalOperationLock({root:source,command:'synthetic-live-process',lockDirectory:source,lockName:'runtime.lock'});lock.acquire();try {await assert.rejects(backupNode({source,output:path.join(directory,'locked.zip')}),/QALA/);}finally {lock.release();}
    await assert.rejects(fs.lstat(path.join(directory,'locked.zip')),error=>error.code==='ENOENT');
  });
  await group('real-account-session-and-orphan-original-backup',async()=>{
    const storage=openNodeStorage(source);try {
      const auth=createStandaloneAuth({db:storage.db,baseUrl:'http://127.0.0.1:3000',transport:'loopback'}),response=await auth.handle(authRequest('/api/auth/login',{email:'archive-admin@synthetic.invalid',password}));assert.equal(response.status,200);cookie=response.headers.get('set-cookie').split(';')[0];assert.equal(auth.identity(new Headers({cookie})).principalId,sourceId);
      const bytes=Buffer.from([0,255,128,4,5]);await storage.bucket.put('archive/synthetic-orphan.bin',bytes,{httpMetadata:{contentType:'application/octet-stream'},customMetadata:{synthetic:'true'}});
      await storage.bucket.put('archive/empty-orphan.bin',Buffer.alloc(0));
    }finally {storage.close();}
    const result=await backupNode({source,output:archive});assert.equal(result.status,'PASS');assert.equal(result.objects,2);events.push(result);
    const verified=await validateNodeArchive(archive);assert.equal(verified.extra.auth_accounts[0].principal_id,sourceId);assert.equal(verified.manifest.excludedTransientTables.includes('auth_sessions'),true);
    assert.equal([...decodeZip(await fs.readFile(archive)).keys()].some(name=>name.includes('auth_sessions')),false);
  });
  await group('restore-new-directory-readback-and-session-invalidation',async()=>{
    const result=await restoreNode({archive,target:restored});assert.equal(result.status,'PASS');events.push(result);
    const storage=openNodeStorage(restored);try {
      const auth=createStandaloneAuth({db:storage.db,baseUrl:'http://127.0.0.1:3000',transport:'loopback'});assert.equal(auth.identity(new Headers({cookie})),null);assert.equal(storage.db.raw.prepare('SELECT COUNT(*) n FROM auth_sessions').get().n,0);
      const response=await auth.handle(authRequest('/api/auth/login',{email:'archive-admin@synthetic.invalid',password}));assert.equal(response.status,200);assert.equal(auth.identity(new Headers({cookie:response.headers.get('set-cookie').split(';')[0]})).principalId,sourceId);
      const original=await storage.bucket.get('archive/synthetic-orphan.bin');assert.deepEqual(Buffer.from(await original.arrayBuffer()),Buffer.from([0,255,128,4,5]));assert.equal(original.customMetadata.synthetic,'true');assert.equal((await storage.bucket.get('archive/empty-orphan.bin')).size,0);assert.equal(storage.db.raw.prepare('SELECT id FROM workspaces').get().id,workspaceId);
    }finally {storage.close();}
  });
  await group('existing-target-and-nested-trusted-source-refused',async()=>{
    const existing=path.join(directory,'existing');await fs.mkdir(existing);await fs.writeFile(path.join(existing,'sentinel'),'unchanged');await assert.rejects(restoreNode({archive,target:existing}),/existing target/);assert.equal(await fs.readFile(path.join(existing,'sentinel'),'utf8'),'unchanged');
    await assert.rejects(restoreNode({archive,target:path.join(root,'outputs','forbidden-'+id)}),/доверенного дерева/);
  });
  await group('restored-provenance-survives-next-backup-and-restore',async()=>{
    const next=path.join(directory,'node-next.zip'),nextTarget=path.join(directory,'restored-next');
    const previous=JSON.parse(await fs.readFile(path.join(restored,'archive-provenance.json'),'utf8'));
    await backupNode({source:restored,output:next});const validated=await validateNodeArchive(next);assert.deepEqual(validated.sourceProvenance,previous);
    await restoreNode({archive:next,target:nextTarget});const provenance=JSON.parse(await fs.readFile(path.join(nextTarget,'archive-provenance.json'),'utf8'));assert.deepEqual(provenance.previous,previous);
  });
  await group('corrupt-crc-unknown-version-and-table-refused-before-target',async()=>{
    const original=await fs.readFile(archive),corrupt=Buffer.from(original);corrupt[40]^=1;const bad=path.join(directory,'corrupt.zip');await fs.writeFile(bad,corrupt);await assert.rejects(validateNodeArchive(bad));
    for(const [label,edit]of [['future',manifest=>manifest.formatVersion=2],['bad-source-path',manifest=>manifest.sourceDataRoot='../trusted/source'],['source-lineage',manifest=>manifest.sourceDataRoot=path.join(directory,'another-source')],['unknown-table',manifest=>manifest.privateTables.push({table:'future_required_table',path:'private/future_required_table.json',rows:0,bytes:3,sha256:'0'.repeat(64)})]]) {
      const entries=decodeZip(original),manifest=JSON.parse(entries.get('manifest.json'));edit(manifest);entries.set('manifest.json',Buffer.from(JSON.stringify(manifest)));const filename=path.join(directory,label+'.zip');await fs.writeFile(filename,encodeZip([...entries].map(([name,bytes])=>({name,bytes}))));await assert.rejects(restoreNode({archive:filename,target:path.join(directory,label+'-target')}));await assert.rejects(fs.lstat(path.join(directory,label+'-target')),error=>error.code==='ENOENT');
    }
  });
  await group('unknown-database-table-refused-without-publication',async()=>{
    const storage=openNodeStorage(source);try {storage.db.raw.exec('CREATE TABLE future_required_table(id TEXT)');}finally {storage.close();}
    const output=path.join(directory,'unknown-schema.zip');await assert.rejects(backupNode({source,output}),/Unknown Node tables/);await assert.rejects(fs.lstat(output),error=>error.code==='ENOENT');
  });
  if(!portable) await group('genuine-accepted-026-portable-import-preserves-all-rows-and-originals',async()=>{
    const before=sha256(await fs.readFile(oldArchive)),old=await validateArchive(oldArchive);assert.equal(old.manifest.application.version,'0.26.0');const ws=old.tables.workspaces[0].id,target=path.join(directory,'imported026');
    const result=await importCloudflare026({archive:oldArchive,target,workspaceId:ws});events.push({...result,sourceArchive:oldArchive,sourceArchiveSha256:before});
    const storage=openNodeStorage(target);try {
      for(const [table,rows]of Object.entries(old.tables)) assert.deepEqual(storage.db.raw.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all().map(row=>({...row})),rows);
      for(const object of old.objects) {const read=await storage.bucket.get(object.key);assert.equal(sha256(Buffer.from(await read.arrayBuffer())),object.sha256);assert.deepEqual(read.httpMetadata,object.metadata.httpMetadata);assert.deepEqual(read.customMetadata,object.metadata.customMetadata);}
      assert.equal(storage.db.raw.prepare('SELECT mode FROM qala_installation').get().mode,'imported');assert.equal(storage.db.raw.prepare('SELECT COUNT(*) n FROM auth_accounts').get().n,0);
    }finally {storage.close();}
    assert.equal(sha256(await fs.readFile(oldArchive)),before);
  });
  const report={status:'PASS',profile:'standalone-node-v1',suite:portable?'portable-node-backup-roundtrip':'node-backup-and-accepted026-import',startedAt,finishedAt:new Date().toISOString(),groups,groupCount:groups.length,accountIdentityPreserved:true,sessionsRestored:false,directory,events,limitations:['Account round trip uses real auth core and physical SQLite; production HTTP/restart proof is a separate suite.',portable?'Portable image suite covers Node backup/restore; genuine accepted 0.26 import is checked separately with the read-only pinned local archive.':'Source archive read only; no old native D1/R2 state opened.']};await fs.writeFile(path.join(directory,'summary.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
}catch(error) {await fs.writeFile(path.join(directory,'summary.json'),JSON.stringify({status:'FAIL',startedAt,finishedAt:new Date().toISOString(),groups,error:error.message,directory},null,2)+'\n');throw error;}finally {password=undefined;cookie=undefined;}
