#!/usr/bin/env node
// Real compiled Worker/D1 proof that calendar presentation failures occur before any mutation.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Log, LogLevel, Miniflare } from 'miniflare';
import { HOUSE_OPERATIONS_CATALOG_VERSION } from '../lib/house-operations-catalog.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const [statePath, prefix] = process.argv.slice(2);
const startedAt = new Date().toISOString(), id = randomUUID(), base = 'https://calendar-boundaries.invalid';
const owner = 'boundary-owner-' + id, email = 'boundary-mail-' + id + '@qala.test';
const hash = value => createHash('sha256').update(typeof value === 'string' || value instanceof Uint8Array ? value : JSON.stringify(value)).digest('hex');
const checks = [], requests = [], snapshots = {};
let runtime, workspace, template, artifact, outcome;
const period = 'from=2026-12-01&to=2026-12-03';
async function below(directory, relative = '') {
  const result = [];
  for (const entry of await readdir(path.join(directory, relative), { withFileTypes: true })) {
    assert.equal(entry.isSymbolicLink(), false);
    const name = path.join(relative, entry.name);
    if (entry.isDirectory()) result.push(...await below(directory, name)); else if (entry.isFile()) result.push(name);
  }
  return result.sort();
}
async function fingerprint() {
  const server=path.join(root,'dist/server'),files=await below(server),digest=createHash('sha256');
  for(const name of files){digest.update(name.split(path.sep).join('/')+'\0');digest.update(await readFile(path.join(server,name)));digest.update('\0');}
  return {entrySha256:hash(await readFile(path.join(server,'index.js'))),serverTreeSha256:digest.digest('hex'),serverFiles:files.length};
}
async function safe(value) {
  assert.ok(value && path.isAbsolute(value));
  const allowed = path.join(root, 'outputs'), relative = path.relative(allowed, value);
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
  await mkdir(allowed, { recursive: true });
  assert.equal(await realpath(allowed), path.resolve(allowed));
  assert.equal(await realpath(path.dirname(value)), path.resolve(path.dirname(value)));
}
async function request(route, body) {
  const url = new URL(route, base); if (workspace) url.searchParams.set('workspaceId', workspace);
  const headers = { 'oai-authenticated-user-id': owner, 'oai-authenticated-user-email': email, ...(body ? { Origin: base, 'Content-Type': 'application/json' } : {}) };
  const response = await runtime.dispatchFetch(url.href, { method: body ? 'POST' : 'GET', headers, ...(body ? { body: JSON.stringify(body) } : {}) });
  const bytes = new Uint8Array(await response.arrayBuffer()), payload = JSON.parse(new TextDecoder().decode(bytes));
  requests.push({ method: body ? 'POST' : 'GET', route: url.pathname, query: url.search, status: response.status, code: payload.code || null, bytes: bytes.length });
  return { status: response.status, payload, bytes: bytes.length };
}
async function ok(route, body) { const result = await request(route, body); assert.equal(result.status, 200, JSON.stringify(result.payload).slice(0,1000)); return result.payload; }
async function snapshot() {
  const db = await runtime.getD1Database('DB'), result = {};
  for (const table of ['workspaces','object_types','entities','relations','module_records','access_grants','workspace_members','workspace_invitations']) result[table] = (await db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).results;
  return result;
}
function compareRows(before, after) {
  return Object.fromEntries(Object.keys(before).map(table => [table, { beforeRows: before[table].length, afterRows: after[table].length, beforeSha256: hash(before[table]), afterSha256: hash(after[table]), equal: JSON.stringify(before[table]) === JSON.stringify(after[table]) }]));
}
async function check(name, execute) {
  try { const detail = await execute(); checks.push({ name, result: 'PASS', ...detail }); console.log('PASS ' + name); }
  catch (error) { checks.push({ name, result: 'FAIL', error: error.message }); console.error('FAIL ' + name + ': ' + error.message); process.exitCode = 1; }
}
async function clearFixture() {
  const db = await runtime.getD1Database('DB');
  for (const collection of ['works','workEvents','inboxReceipts','recurringPlans','planOccurrences','workReports']) await db.prepare('DELETE FROM module_records WHERE workspace_id=? AND collection=?').bind(workspace, collection).run();
}
function work(index, dueDate, description = '') { return { id: 'boundary-work-' + index, entityId: 'building-18', title: 'Synthetic retained work ' + index, description, status: 'planned', priority: 'normal', contractorId: 'org-manager', dueDate, plannedAmount: null, actualAmount: 0, source: 'Synthetic REVIEW1 boundary proof.', version: 1, acceptedAt: null }; }
async function saveWorks(works) {
  const db = await runtime.getD1Database('DB');
  for (let offset=0;offset<works.length;offset+=100) await db.batch(works.slice(offset,offset+100).map(value => db.prepare("INSERT INTO module_records(workspace_id,collection,id,entity_id,payload) VALUES (?,'works',?,?,?) ON CONFLICT(workspace_id,collection,id) DO UPDATE SET payload=excluded.payload").bind(workspace,value.id,value.entityId,JSON.stringify(value))));
}
function input(description = 'x'.repeat(2000)) { return { organizationId:'org-manager',entityId:'building-18',templateId:template,title:'Actual HTTP boundary plan',description,frequency:'daily',interval:1,startDate:'2026-12-01',endDate:null,weekdays:[],monthDay:1,executorId:'owner',reviewerId:'owner',reviewerDeputyId:null }; }
async function createPlan(active = false) {
  const before = await ok('/api/workspace');
  let saved = await ok('/api/calendar?' + period, { action:'save',revision:before.state.revision,version:0,input:input('Small fixture plan') });
  let plan = saved.plans.find(value => value.id === saved.savedPlanId); assert.ok(plan);
  if (active) { saved = await ok('/api/calendar?' + period, { action:'status',revision:saved.workspace.state.revision,id:plan.id,version:plan.version,status:'active',reason:'Synthetic boundary proof.' }); plan = saved.plans.find(value => value.id === plan.id); }
  return plan;
}
try {
  await safe(statePath); await safe(prefix); await mkdir(statePath); await writeFile(prefix + '-reserved.json', JSON.stringify({startedAt,id}), {flag:'wx'});
  const server = path.join(root,'dist/server'), manifest = JSON.parse(await readFile(path.join(server,'wrangler.json'),'utf8')), names = (await below(server)).filter(name=>/\.(m?js)$/u.test(name));
  names.splice(names.indexOf('index.js'),1);names.unshift('index.js');
  artifact=await fingerprint();
  runtime = new Miniflare({rootPath:root,name:'qala-review1-boundaries',modulesRoot:server,modules:names.map(name=>({type:'ESModule',path:path.join(server,name)})),compatibilityDate:manifest.compatibility_date,compatibilityFlags:manifest.compatibility_flags,host:'127.0.0.1',port:0,cf:false,log:new Log(LogLevel.ERROR),d1Databases:{DB:'review1-boundary-db'},d1Persist:path.join(statePath,'d1'),r2Buckets:{BUCKET:'review1-boundary-files'},r2Persist:path.join(statePath,'r2'),assets:{directory:path.resolve(server,manifest.assets.directory),binding:manifest.assets.binding,routerConfig:{has_user_worker:true,invoke_user_worker_ahead_of_assets:true}},outboundService:async()=>new Response('External traffic disabled.',{status:502})});
  const db = await runtime.getD1Database('DB');
  for(const filename of (await readdir(path.join(root,'drizzle'))).filter(name=>/^\d+.*\.sql$/u.test(name)).sort()) {const sql=await readFile(path.join(root,'drizzle',filename),'utf8');await db.batch(sql.split('--> statement-breakpoint').map(value=>value.trim()).filter(Boolean).map(value=>db.prepare(value)));}
  const initial=await ok('/api/workspace');workspace=initial.meta.workspaceId;
  await ok('/api/house/schema',{catalogVersion:HOUSE_OPERATIONS_CATALOG_VERSION,expectedRevision:initial.state.revision});
  const created=await ok('/api/workspace',{action:'entity.create',entity:{typeId:'hop_service_plan',name:'Boundary synthetic service '+id,parentId:'building-18',description:'Synthetic existing template.',address:'',status:'active',visibility:'staff',data:{serviceName:'Synthetic inspection'},source:'REVIEW1 isolated HTTP fixture.'}});
  template=created.state.entities.find(value=>value.name==='Boundary synthetic service '+id).id;
  await check('9999 permitted calendar events: rejection and retry do not commit works, occurrences, events, receipts or revision', async()=>{
    await clearFixture();const p=await createPlan(true);await saveWorks(Array.from({length:9999},(_,i)=>work(i,'2026-12-02')));
    const read=await request('/api/calendar?'+period);assert.equal(read.status,200);assert.equal(read.payload.calendar.items.length,9999);
    const before=await snapshot(),command={action:'generate',id:p.id,version:p.version,from:'2026-12-01',to:'2026-12-03'};
    const first=await request('/api/calendar?'+period,command),afterFirst=await snapshot(),second=await request('/api/calendar?'+period,command),afterSecond=await snapshot();
    const detail={getBytes:read.bytes,beforeEvents:9999,firstStatus:first.status,firstCode:first.payload.code,secondStatus:second.status,secondCode:second.payload.code,firstDiff:compareRows(before,afterFirst),retryDiff:compareRows(before,afterSecond)};snapshots.eventLimit=detail;
    assert.equal(first.status,422);assert.equal(first.payload.code,'CALENDAR_LIMIT');assert.equal(second.status,422);assert.equal(second.payload.code,'CALENDAR_LIMIT');assert.deepEqual(afterFirst,before);assert.deepEqual(afterSecond,before);
    const narrowed=await request('/api/calendar?'+period+'&kind=request',command);assert.equal(narrowed.status,200);assert.equal(narrowed.payload.result.created.length,3);assert.equal(narrowed.payload.result.existing.length,0);
    const afterSuccess=await snapshot(),replay=await request('/api/calendar?'+period+'&kind=request',command);assert.equal(replay.status,200);assert.equal(replay.payload.result.created.length,0);assert.equal(replay.payload.result.existing.length,3);assert.deepEqual(await snapshot(),afterSuccess);
    detail.narrowedSuccess={status:narrowed.status,created:3,replayedCreated:0,replayedExisting:3};
    return detail;
  });
  await check('15996257-byte permitted GET: failed new draft and retry leave the complete D1 state unchanged',async()=>{
    await clearFixture();const works=Array.from({length:4000},(_,i)=>work(i,'2090-01-01'));await saveWorks(works);
    const small=await request('/api/calendar?'+period);assert.equal(small.status,200);
    const target=15_996_257;let needed=target-small.bytes;
    for(const value of works){const size=Math.min(5000,needed);value.description='x'.repeat(size);needed-=size;if(needed===0)break;}
    assert.equal(needed,0);await saveWorks(works);
    const read=await request('/api/calendar?'+period);assert.equal(read.status,200);assert.equal(read.bytes,target);assert.ok(works.every(value=>value.description.length<=5000));
    const before=await snapshot(),first=await request('/api/calendar?'+period,{action:'save',revision:read.payload.workspace.state.revision,version:0,input:input()}),afterFirst=await snapshot();
    const reload=await request('/api/calendar?'+period);assert.equal(reload.status,200);
    const second=await request('/api/calendar?'+period,{action:'save',revision:reload.payload.workspace.state.revision,version:0,input:input()}),afterSecond=await snapshot();
    const detail={initialBytes:read.bytes,firstStatus:first.status,firstCode:first.payload.code,reloadStatus:reload.status,secondStatus:second.status,secondCode:second.payload.code,firstDiff:compareRows(before,afterFirst),retryDiff:compareRows(before,afterSecond)};snapshots.responseLimit=detail;
    assert.equal(first.status,422);assert.equal(first.payload.code,'RESPONSE_LIMIT');assert.equal(second.status,422);assert.equal(second.payload.code,'RESPONSE_LIMIT');assert.deepEqual(afterFirst,before);assert.deepEqual(afterSecond,before);
    const adjusted=await request('/api/calendar?'+period,{action:'save',revision:read.payload.workspace.state.revision,version:0,input:input('Shortened after explicit rejection')});assert.equal(adjusted.status,200);assert.ok(adjusted.payload.savedPlanId);assert.equal(adjusted.payload.plans.filter(value=>value.id===adjusted.payload.savedPlanId).length,1);
    const rows=(await (await runtime.getD1Database('DB')).prepare("SELECT id FROM module_records WHERE workspace_id=? AND collection='recurringPlans'").bind(workspace).all()).results;assert.equal(rows.length,1);assert.equal(rows[0].id,adjusted.payload.savedPlanId);detail.adjustedSuccess={status:200,savedPlanId:adjusted.payload.savedPlanId,planCount:1};
    return detail;
  });
  await check('Invalid selected plan, state filter and page reject before generation/save; a valid filtered save returns its exact persisted ID',async()=>{
    await clearFixture();const p=await createPlan(true),cases=[{query:'planId=unavailable-plan',code:'PLAN_ACCESS',status:404,command:{action:'generate',id:p.id,version:p.version,from:'2026-12-01',to:'2026-12-01'}},{query:'planStatus=unknown',code:'PLAN_STATUS',status:422},{query:'plansOffset=-1',code:'PLAN_PAGE',status:422}];
    const details=[];
    for(const fixture of cases){const read=await ok('/api/workspace'),before=await snapshot(),command=fixture.command||{action:'save',revision:read.state.revision,version:0,input:input('Page/filter fixture')};
      const response=await request('/api/calendar?'+period+'&'+fixture.query,command),after=await snapshot();details.push({query:fixture.query,status:response.status,code:response.payload.code,diff:compareRows(before,after)});assert.equal(response.status,fixture.status);assert.equal(response.payload.code,fixture.code);assert.deepEqual(after,before);}
    const read=await ok('/api/workspace'),saved=await ok('/api/calendar?'+period+'&organizationId=org-lift&planStatus=archived&plansOffset=25',{action:'save',revision:read.state.revision,version:0,input:input('Scoped success acknowledgement')});
    assert.ok(saved.savedPlanId);assert.ok(saved.plans.some(value=>value.id===saved.savedPlanId&&value.history.length===1));
    const row=await db.prepare("SELECT payload FROM module_records WHERE workspace_id=? AND collection='recurringPlans' AND id=?").bind(workspace,saved.savedPlanId).first();assert.equal(JSON.parse(row.payload).id,saved.savedPlanId);assert.equal(saved.workspace.state.revision,read.state.revision+1);
    snapshots.filterPage={details,savedPlanId:saved.savedPlanId};return snapshots.filterPage;
  });
  assert.deepEqual(await fingerprint(),artifact,'Compiled Worker files changed during the boundary run.');
  outcome={completed:checks.every(value=>value.result==='PASS')};
}catch(error){console.error(error.stack||error.message);outcome={completed:false,error:error.stack||error.message};process.exitCode=1;}
finally{if(runtime)await runtime.dispose();if(prefix)await writeFile(prefix+'-summary.json',JSON.stringify({format:'qala-review1-real-worker-boundaries-v1',...outcome,startedAt,finishedAt:new Date().toISOString(),artifact,testSourceSha256:hash(await readFile(fileURLToPath(import.meta.url))),statePath,checks,snapshots,httpRequests:requests.length,requests,method:'Actual compiled production Worker dispatched through HTTP with real isolated workerd/D1/R2. Synthetic large fixtures inserted only in the fresh test D1; complete eight-table rows compared byte-for-byte on each rejection and retry.',browser:false},null,2)+'\n',{flag:'wx'});}
console.log(JSON.stringify({completed:outcome.completed,passed:checks.filter(value=>value.result==='PASS').length,failed:checks.filter(value=>value.result==='FAIL').length,httpRequests:requests.length,prefix}));
