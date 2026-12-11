#!/usr/bin/env node
// HTTP duration includes body read; direct D1 setup is explicitly unmeasured.
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { CityRuntime, newOutput, day, hash, writeReport } from './operations-test-runtime.mjs';
const directory=await newOutput(process.argv[2]),startedAt=new Date().toISOString(),runs=[];
let h,failure;
function statistics(values){const s=[...values].sort((a,b)=>a-b),mid=Math.floor(s.length/2);return {minimum:s[0],median:s.length%2?s[mid]:(s[mid-1]+s[mid])/2,p95:s[Math.ceil(s.length*.95)-1],maximum:s.at(-1)};}
assert.equal(statistics([1,2,3,4]).median,2.5);
async function seed(count){
 const db=await h.runtime.getD1Database('DB'),createdAt=new Date().toISOString(),works=[];
 for(let i=0;i<count;i++)works.push({id:'ops-load-work-'+String(i).padStart(6,'0'),entityId:i%5?'building-19':'building-18',title:'SYNTHETIC operations '+String(i).padStart(6,'0'),description:'Generated load fixture; no real work.',status:i%7?'planned':'acceptance',priority:i%3?'normal':'high',contractorId:null,dueDate:i%4?day(2):day(-2),plannedAmount:null,actualAmount:0,acceptedAt:null,source:'SYNTHETIC v024 load.',version:1,createdAt});
 for(let n=0;n<works.length;n+=100)await db.batch(works.slice(n,n+100).map(w=>db.prepare("INSERT INTO module_records(workspace_id,collection,id,entity_id,payload) VALUES(?,'works',?,?,?)").bind(h.workspace,w.id,w.entityId,JSON.stringify(w))));
 await db.prepare('UPDATE workspaces SET revision=revision+1 WHERE id=?').bind(h.workspace).run();
 return {count,worksSha256:hash(works),actualWorks:(await db.prepare("SELECT COUNT(*) AS n FROM module_records WHERE workspace_id=? AND collection='works'").bind(h.workspace).first()).n,setup:'direct synthetic D1 batch, excluded from measured HTTP'};
}
async function scenario(name,route){
 const warmup=[],measurements=[];
 for(let i=0;i<3;i++)warmup.push((await h.request(route,{raw:true})).reading);
 for(let i=0;i<20;i++){const result=await h.request(route,{raw:true,measured:true});measurements.push({index:i,...result.reading});}
 return {name,route,warmup,measurements,latencyMs:statistics(measurements.map(x=>x.elapsedMs)),responseBytes:statistics(measurements.map(x=>x.bytes))};
}
async function exportBoundary(){
 // Added only after the measured profile. These are ordinary permitted source
 // rows; the stored snapshot fits its limit while repeated CSV scope metadata
 // makes the full file exceed the independent export response limit.
 const db=await h.runtime.getD1Database('DB'),createdAt=new Date().toISOString(),base=await db.prepare('SELECT payload FROM entities WHERE workspace_id=? AND id=?').bind(h.workspace,'building-18').first();
 assert.ok(base);const prototype=JSON.parse(base.payload),houses=[],works=[];
 for(let i=0;i<50;i++){
  const id='ops-export-synthetic-house-'+String(i).padStart(3,'0')+'-'+h.runId;
  houses.push({...prototype,id,name:'SYNTHETIC export house '+i,address:'Synthetic export boundary '+i,description:'Isolated export-size fixture.',source:'SYNTHETIC local export boundary.',data:{},updatedAt:createdAt,version:1});
 }
 for(let i=0;i<500;i++)works.push({id:'ops-export-work-'+String(i).padStart(3,'0'),entityId:houses[i%houses.length].id,title:'SYNTHETIC export '+String(i).padStart(3,'0')+' '+ 'x'.repeat(120),description:'Synthetic permitted export boundary source.',status:'planned',priority:'normal',contractorId:null,dueDate:day(2),plannedAmount:null,actualAmount:0,acceptedAt:null,source:'SYNTHETIC local export boundary.',version:1,createdAt});
 assert.ok(works.every(work=>work.title.length<=180),'Export source titles obey the existing work input limit.');
 const statements=[...houses.map(e=>db.prepare('INSERT INTO entities(workspace_id,id,type_id,parent_id,name,status,visibility,version,payload) VALUES(?,?,?,?,?,?,?,?,?)').bind(h.workspace,e.id,e.typeId,e.parentId,e.name,e.status,e.visibility,e.version,JSON.stringify(e))),...works.map(w=>db.prepare("INSERT INTO module_records(workspace_id,collection,id,entity_id,payload) VALUES(?,'works',?,?,?)").bind(h.workspace,w.id,w.entityId,JSON.stringify(w)))];
 for(let n=0;n<statements.length;n+=100)await db.batch(statements.slice(n,n+100));
 await db.prepare('UPDATE workspaces SET revision=revision+1 WHERE id=?').bind(h.workspace).run();
 const current=await h.request('/api/operations/briefs'),houseIds=houses.map(e=>e.id),saved=await h.request('/api/operations/briefs',{body:{action:'draft',commandId:'export-boundary-'+h.runId,expectedRevision:current.revision,title:'SYNTHETIC valid snapshot / oversized CSV',houseIds,from:day(-30),to:day(30)}});
 assert.equal(saved.item.rows.length,500);assert.equal(saved.item.houseIds.length,50);
 const stored=await db.prepare("SELECT length(CAST(payload AS BLOB)) bytes FROM module_records WHERE workspace_id=? AND collection='operationsBriefs' AND id=?").bind(h.workspace,saved.item.id).first();assert.ok(stored.bytes<600_000);
 const query='/api/operations/briefs?id='+encodeURIComponent(saved.item.id)+'&expectedRevision='+saved.revision;
 const json=await h.request(query+'&format=json',{raw:true});assert.equal(json.payload.item.id,saved.item.id);assert.equal(json.payload.item.rows.length,500);
 const scopeMetadataBytes=new TextEncoder().encode(houseIds.join('|')).byteLength,minimumCsvBytes=scopeMetadataBytes*saved.item.rows.length;
 assert.ok(minimumCsvBytes>1_000_000,'Repeated explicit scope alone exceeds the full CSV response limit.');
 const before=await h.snapshot(),csv=await h.request(query+'&format=csv',{raw:true,expected:422});assert.equal(csv.payload.code,'OPERATIONS_EXPORT_LIMIT');assert.deepEqual(await h.snapshot(),before);
 return {setup:'Unmeasured synthetic 50-house/500-work valid source fixture, added only after the 1000/10000 profile measurements.',houses:houses.length,works:works.length,fixtureSha256:hash({houses,works}),storedBriefBytes:stored.bytes,json:{status:json.status,responseBytes:json.reading.bytes,rows:json.payload.item.rows.length},csv:{status:csv.status,code:csv.payload.code,responseBytes:csv.reading.bytes,scopeMetadataBytes,minimumUntruncatedFileBytes:minimumCsvBytes,stateUnchanged:true}};
}
try{
 for(const count of [1000,10000]){
  const out=path.join(directory,String(count));await mkdir(out);h=new CityRuntime(out,'operations-load');await h.start();await h.migrate();await h.initialize();const fixture=await seed(count),first=await h.request('/api/operations/queue?limit=50'),p=await h.request('/api/operations/portfolio?limit=1');assert.ok(first.nextCursor);assert.ok(p.nextCursor);assert.ok(first.total>=count);
  const routes=[['queue-first','/api/operations/queue?limit=50'],['queue-next','/api/operations/queue?limit=50&cursor='+encodeURIComponent(first.nextCursor)],['queue-filter','/api/operations/queue?kind=work&houseId=building-19&attention=overdue&search=SYNTHETIC&limit=50'],['portfolio-summary','/api/operations/portfolio?limit=50'],['portfolio-first','/api/operations/portfolio?limit=1'],['portfolio-next','/api/operations/portfolio?limit=1&cursor='+encodeURIComponent(p.nextCursor)]];
  const scenarios=[];for(const [name,route]of routes)scenarios.push(await scenario(name,route));
  const concurrent=[];for(let wave=0;wave<5;wave++)concurrent.push(...await Promise.all(routes.slice(0,4).map(async([name,route])=>({wave,name,...(await h.request(route,{raw:true,measured:true})).reading}))));
  const before=await h.snapshot(),refusal=await h.request('/api/operations/briefs',{body:{action:'draft',commandId:'load-draft-'+h.runId,expectedRevision:first.revision,title:'SYNTHETIC oversized snapshot',houseIds:['building-18','building-19'],from:day(-30),to:day(30)},raw:true,expected:422});assert.deepEqual(await h.snapshot(),before);assert.ok(refusal.payload.code);
  const next=await h.request(routes[1][1]);assert.equal(new Set([...first.items,...next.items].map(x=>x.id)).size,first.items.length+next.items.length);
  const oversizedExport=await exportBoundary();
  runs.push({count,fixture,artifact:h.artifact,scenarios,concurrent:{concurrency:4,waves:5,measurements:concurrent,latencyMs:statistics(concurrent.map(x=>x.elapsedMs)),responseBytes:statistics(concurrent.map(x=>x.bytes))},oversizedSnapshot:{status:refusal.status,code:refusal.payload.code,responseBytes:refusal.reading.bytes,stateUnchanged:true},oversizedExport,httpRequests:h.requests.length,requests:h.requests});
  await writeReport(out,'raw-results.json',runs.at(-1));await h.stop();h=undefined;
 }
}catch(e){failure=e.stack||e.message;console.error(failure);process.exitCode=1;}finally{if(h)await h.stop();}
const report={completed:!failure,failure,startedAt,finishedAt:new Date().toISOString(),command:[process.execPath,...process.argv.slice(1)],environment:{node:process.version,platform:process.platform,arch:process.arch,osRelease:os.release(),cpuModel:os.cpus()[0]?.model,logicalCpus:os.cpus().length,totalSystemMemoryBytes:os.totalmem()},method:'Real compiled Worker dispatchFetch HTTP through full body read. Separate three warmups followed by twenty sequential measurements per scenario; five waves concurrency four. Median averages middle two; p95 nearest rank. Seed excluded. No native workerd memory measurement, browser or external requests. This computer does not establish a production SLA.',runs};await writeReport(directory,'summary.json',report);console.log(JSON.stringify({completed:report.completed,directory,counts:runs.map(r=>r.count)}));
