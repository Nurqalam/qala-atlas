import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {Worker} from 'node:worker_threads';
import {createNodeDatabase,createFileBucket,assertSafeDirectory,openNodeStorage} from '../scripts/standalone-storage.mjs';

const root=path.resolve(fileURLToPath(new URL('../',import.meta.url)));
fs.mkdirSync(path.join(root,'outputs'),{recursive:true});
const evidence=fs.mkdtempSync(path.join(root,'outputs/v027-storage-tests-'));
const sha=(bytes: string|Buffer)=>createHash('sha256').update(bytes).digest('hex');
const fresh=(name:string)=>{const p=path.join(evidence,name);fs.mkdirSync(p);return p;};
const objectKeys=(objects:unknown[])=>objects.map(object=>{assert.ok(object&&typeof object==='object'&&'key' in object);return String(object.key);});

test('Node SQL adapter binds values, returns columns and real affected-row metadata',async()=>{
 const db=createNodeDatabase(path.join(fresh('sql-contract'),'app.sqlite'));
 try {
  await db.exec('CREATE TABLE entries(id INTEGER PRIMARY KEY, label TEXT UNIQUE, payload BLOB, rev INTEGER NOT NULL DEFAULT 1)');
  const result=await db.prepare('INSERT INTO entries(label,payload) VALUES (?,?)').bind('Имя',new Uint8Array([0,1,255]).buffer).run();
  assert.equal(result.success,true);assert.equal(result.meta.changes,1);assert.equal(result.meta.rows_written,1);assert.equal(result.meta.changed_db,true);assert.equal(result.meta.last_row_id,1);
  assert.equal(await db.prepare('SELECT label FROM entries WHERE id=?').bind(1).first('label'),'Имя');
  assert.equal(await db.prepare('SELECT label FROM entries WHERE id=?').bind(99).first(),null);
  const all=await db.prepare('SELECT id,label FROM entries ORDER BY id').all();assert.deepEqual(all.results,[{id:1,label:'Имя'}]);assert.equal(all.meta.rows_read,1);
  assert.deepEqual(await db.prepare('SELECT id,label FROM entries').raw(),[[1,'Имя']]);
 } finally {db.close();}
});

test('Node D1 batch rolls back every preceding statement when a later statement fails',async()=>{
 const db=createNodeDatabase(path.join(fresh('rollback'),'app.sqlite'));
 try {
  await db.exec('CREATE TABLE entries(id TEXT PRIMARY KEY, value TEXT NOT NULL)');
  await assert.rejects(db.batch([db.prepare('INSERT INTO entries VALUES (?,?)').bind('a','first'),db.prepare('INSERT INTO entries VALUES (?,?)').bind('a','duplicate')]),/UNIQUE/);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM entries').first('n'),0);
  const results=await db.batch([db.prepare('INSERT INTO entries VALUES (?,?)').bind('b','saved'),db.prepare('SELECT value FROM entries WHERE id=?').bind('b')]);
  assert.equal(results[0].meta.changes,1);assert.deepEqual(results[1].results,[{value:'saved'}]);
 }finally{db.close();}
});

test('Node SQL affected rows describe the guarded statement separately from trigger writes',async()=>{
 const db=createNodeDatabase(path.join(fresh('trigger-changes'),'app.sqlite'));
 try {
  await db.exec('CREATE TABLE entries(id INTEGER PRIMARY KEY,rev INTEGER); CREATE TABLE audit(entry_id INTEGER); CREATE TRIGGER audit_insert AFTER INSERT ON entries BEGIN INSERT INTO audit VALUES (NEW.id); END;');
  const inserted=await db.prepare('INSERT INTO entries VALUES (1,1)').run();assert.equal(inserted.meta.changes,1);assert.equal(inserted.meta.rows_written,1);assert.equal(await db.prepare('SELECT COUNT(*) n FROM audit').first('n'),1);
  const noMatch=await db.prepare('UPDATE entries SET rev=2 WHERE id=1 AND rev=99').run();assert.equal(noMatch.meta.changes,0);assert.equal(noMatch.meta.rows_written,0);assert.equal(await db.prepare('SELECT rev FROM entries WHERE id=1').first('rev'),1);
 }finally{db.close();}
});

test('Node SQLite rejects a dangling database link before opening its target',()=>{
 const directory=fresh('dangling-db'),filename=path.join(directory,'application.sqlite'),target=path.join(directory,'nonexistent-target');
 fs.symlinkSync(target,filename,process.platform==='win32'?'junction':'file');assert.equal(fs.existsSync(filename),false);assert.equal(fs.lstatSync(filename).isSymbolicLink(),true);
 assert.throws(()=>createNodeDatabase(filename),/Redirected storage file/);assert.equal(fs.existsSync(target),false);
});

test('Node D1 rejects SQL errors and foreign statements without treating them as success',async()=>{
 const a=createNodeDatabase(path.join(fresh('foreign-a'),'app.sqlite')),b=createNodeDatabase(path.join(fresh('foreign-b'),'app.sqlite'));
 try {await assert.rejects(a.prepare('SELECT * FROM nonexistent').all(),/no such table/);await assert.rejects(a.batch([b.prepare('SELECT 1')]),/Foreign/);}
 finally{a.close();b.close();}
});

test('Node SQL checks authorization again before commit and rolls back its writes',async()=>{
 const db=createNodeDatabase(path.join(fresh('guard-before-commit'),'app.sqlite'));
 try {
  await db.exec('CREATE TABLE entries(id INTEGER PRIMARY KEY, value TEXT)');let checks=0;
  db.setGuard(()=>{checks++;if(checks===2)throw Error('authorization revoked');});
  await assert.rejects(db.batch([db.prepare('INSERT INTO entries VALUES (1,?)').bind('must rollback')]),/authorization revoked/);
  assert.equal(checks,2);assert.equal(await db.prepare('SELECT COUNT(*) n FROM entries').first('n'),0);
  db.setGuard(()=>{});await db.prepare('INSERT INTO entries VALUES (2,?)').bind('next valid write').run();
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM entries').first('n'),1);
 }finally{db.close();}
});

test('Node SQL mutating all/RETURNING honors the same guard as run and batch',async()=>{
 const db=createNodeDatabase(path.join(fresh('guard-returning'),'app.sqlite'));
 try {
  await db.exec('CREATE TABLE entries(id INTEGER PRIMARY KEY, value TEXT)');db.setGuard(()=>{throw Error('revoked session');});
  for(const method of ['all','first','raw'] as const)await assert.rejects(db.prepare('INSERT INTO entries VALUES (1,?) RETURNING id').bind('forbidden')[method](),/revoked session/);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM entries').first('n'),0);
 }finally{db.close();}
});

function concurrentWriter(filename:string,value:string) {
 const source=`const {parentPort,workerData}=require('node:worker_threads');(async()=>{const {createNodeDatabase}=await import(workerData.module);const db=createNodeDatabase(workerData.filename);parentPort.once('message',async()=>{try{const r=await db.prepare('UPDATE entries SET value=?,rev=rev+1 WHERE id=1 AND rev=1').bind(workerData.value).run();parentPort.postMessage({kind:'done',changes:r.meta.changes});}catch(error){parentPort.postMessage({kind:'error',message:error.message});}finally{db.close();parentPort.close();}});parentPort.postMessage({kind:'ready'});})().catch(e=>{throw e});`;
 const worker=new Worker(source,{eval:true,workerData:{module:new URL('../scripts/standalone-storage.mjs',import.meta.url).href,filename,value}});
 let readyResolve!:()=>void;let doneResolve!:(result:number)=>void;let doneReject!:(reason:Error)=>void;
 const ready=new Promise<void>(resolve=>{readyResolve=resolve;}),done=new Promise<number>((resolve,reject)=>{doneResolve=resolve;doneReject=reject;});
 worker.on('message',(message:{kind:string;changes:number;message:string})=>{if(message.kind==='ready')readyResolve();else if(message.kind==='done')doneResolve(message.changes);else doneReject(Error(message.message));});worker.on('error',error=>{readyResolve();doneReject(error);});
 return {ready,done,go:()=>worker.postMessage('go')};
}
test('two actual SQLite connections racing the same CAS yield exactly one writer',async()=>{
 const filename=path.join(fresh('concurrent-cas'),'app.sqlite'),db=createNodeDatabase(filename);
 try {
  await db.exec("CREATE TABLE entries(id INTEGER PRIMARY KEY, value TEXT, rev INTEGER); INSERT INTO entries VALUES (1,'initial',1)");
  const a=concurrentWriter(filename,'A'),b=concurrentWriter(filename,'B');await Promise.all([a.ready,b.ready]);a.go();b.go();
  assert.deepEqual((await Promise.all([a.done,b.done])).sort(),[0,1]);const row=await db.prepare('SELECT value,rev FROM entries WHERE id=1').first();assert.equal(row?.rev,2);assert.ok(['A','B'].includes(String(row?.value)));
 }finally{db.close();}
});

test('Node storage reopens the same physical database and preserves migration identity',async()=>{
 const directory=fresh('restart');let store=openNodeStorage(directory);
 const migrationRows=store.db.raw.prepare('SELECT name,sha256 FROM qala_migration_hashes ORDER BY name').all();
 await store.db.exec("CREATE TABLE restart_probe(id TEXT PRIMARY KEY,value TEXT); INSERT INTO restart_probe VALUES ('stable-principal','retained')");store.close();
 store=openNodeStorage(directory);try{assert.equal(await store.db.prepare('SELECT value FROM restart_probe WHERE id=?').bind('stable-principal').first('value'),'retained');assert.deepEqual(store.db.raw.prepare('SELECT name,sha256 FROM qala_migration_hashes ORDER BY name').all(),migrationRows);}finally{store.close();}
});

test('filesystem bucket preserves exact key, bytes, MIME, custom metadata, checksum and ranges',async()=>{
 const bucket=createFileBucket(fresh('file-contract')),key='workspace/документы/original.pdf',bytes=Buffer.from('%PDF-1.7\nsynthetic\n');
 const put=await bucket.put(key,bytes,{httpMetadata:{contentType:'application/pdf',contentDisposition:'inline; filename="synthetic.pdf"'},customMetadata:{workspaceId:'synthetic'},sha256:sha(bytes)});
 assert.ok(put&&'key' in put);
 assert.equal(put.key,key);assert.equal(put.size,bytes.length);assert.equal(Buffer.from(put.checksums.sha256).toString('hex'),sha(bytes));
 const object=await bucket.get(key);assert.ok(object);assert.ok(Buffer.from(await object.arrayBuffer()).equals(bytes));assert.equal(object.httpMetadata.contentType,'application/pdf');assert.equal(object.customMetadata.workspaceId,'synthetic');
 const headers=new Headers();object.writeHttpMetadata(headers);assert.equal(headers.get('content-type'),'application/pdf');
 const range=await bucket.get(key,{range:{offset:5,length:4}});assert.ok(range);assert.equal(await range.text(),bytes.subarray(5,9).toString());assert.deepEqual(range.range,{offset:5,length:4});
 const suffix=await bucket.get(key,{range:{suffix:4}});assert.equal(await suffix?.text(),bytes.subarray(-4).toString());assert.equal(await bucket.head('missing'),null);
});

test('filesystem originals are immutable and byte-identical content gets independent keys',async()=>{
 const bucket=createFileBucket(fresh('immutable'));const first=await bucket.put('workspace/one','same bytes');assert.ok(first&&'version' in first);await bucket.put('workspace/two','same bytes');
 await assert.rejects(bucket.put('workspace/one','replacement'),/already exists/);assert.equal(await (await bucket.get('workspace/one'))?.text(),'same bytes');const saved=await bucket.head('workspace/one');assert.ok(saved&&'version' in saved);assert.equal(saved.version,first.version);assert.equal((await bucket.list()).objects.length,2);
});

test('filesystem rejects traversal and ambiguous keys before any read or write',async()=>{
 const directory=fresh('keys'),bucket=createFileBucket(directory);
 for(const key of ['../outside','a/../../outside','/absolute','C:/absolute','a\\b','a//b','a/./b','a/../b','a/','', 'a\0b']) {
  await assert.rejects(bucket.put(key,'forbidden'),/Unsafe object key/);await assert.rejects(bucket.get(key),/Unsafe object key/);await assert.rejects(bucket.head(key),/Unsafe object key/);await assert.rejects(bucket.delete(key),/Unsafe object key/);
 }
 assert.deepEqual(fs.readdirSync(directory),[]);
});

test('filesystem checksum rejection and failed atomic publish leave earlier originals intact',async()=>{
 const directory=fresh('failed-publish'),bucket=createFileBucket(directory);await bucket.put('saved','retained');
 await assert.rejects(bucket.put('bad-checksum','bad',{sha256:'0'.repeat(64)}),/checksum mismatch/);
 const rename=fs.renameSync;fs.renameSync=()=>{throw Error('injected disk publish failure');};
 try{await assert.rejects(bucket.put('failed','unpublished'),/injected disk publish failure/);}finally{fs.renameSync=rename;}
 assert.equal(await bucket.head('failed'),null);assert.equal(await (await bucket.get('saved'))?.text(),'retained');assert.deepEqual(objectKeys((await bucket.list()).objects),['saved']);
 assert.ok(fs.readdirSync(directory).some(n=>n.startsWith('.pending-')));
});

test('filesystem list paginates real keys and includes only the requested prefix',async()=>{
 const bucket=createFileBucket(fresh('listing'));for(const key of ['a/1','a/2','b/1'])await bucket.put(key,key);
 const first=await bucket.list({prefix:'a/',limit:1});assert.equal(first.truncated,true);assert.deepEqual(objectKeys(first.objects),['a/1']);
 const second=await bucket.list({prefix:'a/',limit:1,cursor:first.cursor});assert.equal(second.truncated,false);assert.deepEqual(objectKeys(second.objects),['a/2']);
});

test('filesystem detects modified original bytes on get, head and list',async()=>{
 const directory=fresh('corrupt-bytes'),bucket=createFileBucket(directory);await bucket.put('saved','original');fs.writeFileSync(path.join(directory,sha('saved'),'bytes'),'tampered');
 await assert.rejects(bucket.get('saved'),/checksum mismatch/);await assert.rejects(bucket.head('saved'),/checksum mismatch/);await assert.rejects(bucket.list(),/checksum mismatch/);
});

test('filesystem rejects modified metadata identity rather than serving another key',async()=>{
 const directory=fresh('corrupt-meta'),bucket=createFileBucket(directory);await bucket.put('saved','original');const filename=path.join(directory,sha('saved'),'metadata.json');const metadata=JSON.parse(fs.readFileSync(filename,'utf8'));metadata.key='other';fs.writeFileSync(filename,JSON.stringify(metadata));
 await assert.rejects(bucket.get('saved'),/metadata corrupted/);await assert.rejects(bucket.list(),/key mapping mismatch/);
});

test('filesystem rejects redirected storage directories and object junctions',async()=>{
 const directory=fresh('symlink-boundary'),outside=fresh('symlink-outside'),alias=path.join(directory,'redirect');fs.symlinkSync(outside,alias,process.platform==='win32'?'junction':'dir');
 assert.throws(()=>assertSafeDirectory(alias),/Redirected/);assert.throws(()=>createFileBucket(alias),/Redirected/);
 const bucket=createFileBucket(path.join(directory,'objects'));await bucket.put('saved','retained');const digest=sha('saved');fs.renameSync(path.join(directory,'objects',digest),path.join(outside,'original'));fs.symlinkSync(path.join(outside,'original'),path.join(directory,'objects',digest),process.platform==='win32'?'junction':'dir');
 await assert.rejects(bucket.get('saved'),/Redirected/);await assert.rejects(bucket.list(),/Redirected/);assert.equal(fs.readFileSync(path.join(outside,'original/bytes'),'utf8'),'retained');
});
