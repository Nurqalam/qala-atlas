#!/usr/bin/env node
// Real compiled Worker HTTP acceptance. All identities, storage and originals are synthetic.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { CityRuntime, newOutput, today, day, writeReport, item, hidden, allModules } from './archive-legacy-operations-runtime.mjs';
const directory=await newOutput(process.argv[2]),startedAt=new Date().toISOString(),checks=[],artifacts={},h=new CityRuntime(directory,'operations');
let failure,phase='run',serial=0;
const a=()=>artifacts.a,b=()=>artifacts.b,multi=()=>h.people.multi;
async function check(name,fn){try{await fn();checks.push({phase,name,result:'PASS'});console.log('PASS '+name);}catch(e){checks.push({phase,name,result:'FAIL',error:e.message});throw e;}}
const get=(path,person=multi(),membership=a(),expected=200,extra={})=>h.request(path,{person,membership,expected,...extra});
const queue=(query='',person=multi(),membership=a(),expected=200)=>get('/api/operations/queue'+(query?'?'+query:''),person,membership,expected);
const portfolio=(query='',person=multi(),membership=a(),expected=200)=>get('/api/operations/portfolio'+(query?'?'+query:''),person,membership,expected);
const views=(person=multi(),membership=a())=>get('/api/operations/views',person,membership);
const briefs=(query='',person=multi(),membership=a(),expected=200,extra={})=>get('/api/operations/briefs'+(query?'?'+query:''),person,membership,expected,extra);
async function command(path,body,person=multi(),membership=a(),expected=200){return h.request('/api/operations/'+path,{body,person,membership,expected});}
const key=()=> 'ops-'+h.runId+'-'+(++serial);
async function viewCommand(patch,expected=200){const current=await views();return command('views',{commandId:key(),expectedRevision:current.revision,...patch},multi(),a(),expected);}
async function briefCommand(patch,expected=200){const current=await briefs();return command('briefs',{commandId:key(),expectedRevision:current.revision,...patch},multi(),a(),expected);}
async function updateMember(id,patch){const members=await h.request('/api/access?kind=members&limit=100'),member=members.items.find(m=>m.id===id);assert.ok(member);const grant=Object.fromEntries(['organizationId','role','entityIds','modules','validTo'].map(k=>[k,member[k]]));return h.request('/api/access',{body:{action:'member.update',id,expectedVersion:member.version,grant:{...grant,...patch}}});}
try{
 await h.start();await h.migrate();await h.initialize();artifacts.artifact=h.artifact;
 for(const p of Object.values(h.people))await h.request('/api/workspace',{person:p,own:true});
 await check('Invitation acceptance and exact independent A/B, executor/reviewer and resident memberships',async()=>{
  await h.assign('org-manager',['building-18','building-19']);await h.assign('org-lift',['building-19','building-20']);
  artifacts.a=await h.invite('multi','org-manager',['building-18','building-19'],'manager',allModules,new Date(day(14)+'T23:59:00+05:00').toISOString());
  artifacts.b=await h.invite('multi','org-lift',['building-19','building-20'],'manager',['overview','technical']);
  artifacts.executor=await h.invite('executor','org-manager',['building-18','building-19']);artifacts.reviewer=await h.invite('reviewer','org-manager',['building-18','building-19']);artifacts.executorB=await h.invite('executor','org-lift',['building-19']);
  artifacts.resident=await h.invite('resident',null,['building-18'],'resident',['overview','works','documents']);artifacts.viewer=await h.invite('viewer',null,['building-18'],'public',['overview']);
  assert.notEqual(a(),b());const pa=await portfolio(),pb=await portfolio('',multi(),b()),po=await portfolio('',h.people.owner,null);
  assert.deepEqual(pa.items.map(x=>x.id).sort(),['building-18','building-19']);assert.deepEqual(pb.items.map(x=>x.id).sort(),['building-19','building-20']);assert.equal(po.administrative,true);assert.equal(pa.administrative,false);
  await queue('',h.people.other,a(),[403,404]);await queue('',multi(),artifacts.executor,[403,404]);
 });
 await check('Real source records: correspondence, work, incident, recurring calendar and mandate/access',async()=>{
  let p=await h.get();await h.request('/api/house/schema',{body:{catalogVersion:'1.2.0',expectedRevision:p.state.revision}});
  p=await h.mutate({action:'entity.create',entity:{typeId:'hop_service_plan',name:'SYNTHETIC operation template '+h.runId,parentId:'building-19',description:'Synthetic existing recurring template.',address:'',status:'active',visibility:'staff',data:{serviceName:'Synthetic inspection'},source:'Isolated acceptance.'}});artifacts.template=p.state.entities.find(e=>e.name==='SYNTHETIC operation template '+h.runId).id;
  p=await h.mutate({action:'request.submit',version:0,clientSubmissionId:randomUUID(),input:{entityId:'building-18',kind:'general',title:'SYNTHETIC undated request '+h.runId,text:'Synthetic operational correspondence.',applicantRelation:'other',relationBasis:'Synthetic local evidence.'}},h.people.resident,artifacts.resident);artifacts.request=p.state.requests.find(r=>r.title==='SYNTHETIC undated request '+h.runId).id;
  const request=p.state.requests.find(r=>r.id===artifacts.request);
  await h.mutate({action:'request.assign',id:request.id,version:request.version,assigneeId:a(),dueDate:today,deadlineBasis:'User selected actual date.',reason:'Synthetic exact correspondence assignment.'});
  p=await h.mutate({action:'request.submit',version:0,clientSubmissionId:randomUUID(),input:{entityId:'building-18',kind:'general',title:'SYNTHETIC own no-date '+h.runId,text:'Synthetic applicant correspondence without an invented date.',applicantRelation:'other',relationBasis:'Synthetic local evidence.'}},multi(),a());artifacts.undatedRequest=p.state.requests.find(r=>r.title==='SYNTHETIC own no-date '+h.runId).id;
  p=await h.mutate({action:'work.create',work:{entityId:'building-19',serviceId:artifacts.template,title:'=SYNTHETIC formula work '+h.runId,description:'Existing work process.',status:'planned',priority:'high',contractorId:null,dueDate:day(-1),plannedAmount:null,actualAmount:0,source:'Synthetic acceptance.'}});let w=p.state.works.find(w=>w.title==='=SYNTHETIC formula work '+h.runId);artifacts.work=w.id;
  await h.mutate({action:'work.assign',id:w.id,version:w.version,responsibility:{executorId:artifacts.executor,reviewerId:artifacts.executorB,reviewerDeputyId:null,reviewDueDate:day(2)},reason:'Same human through another membership must fail.'},undefined,undefined,422);
  p=await h.mutate({action:'work.assign',id:w.id,version:w.version,responsibility:{executorId:artifacts.executor,reviewerId:artifacts.reviewer,reviewerDeputyId:null,reviewDueDate:day(2)},reason:'Independent synthetic review.'});
  artifacts.original=await h.upload('building-19','operations-preserved');
  const planInput={organizationId:'org-manager',entityId:'building-19',templateId:artifacts.template,title:'SYNTHETIC recurring plan '+h.runId,description:'Real calendar source.',frequency:'daily',interval:1,startDate:today,endDate:day(10),weekdays:[],monthDay:1,executorId:artifacts.executor,reviewerId:artifacts.reviewer,reviewerDeputyId:null};
  let cal=await h.request('/api/calendar?from='+today+'&to='+day(10),{body:{action:'save',revision:(await h.get()).state.revision,version:0,input:planInput}});artifacts.plan=cal.savedPlanId;let plan=cal.plans.find(x=>x.id===artifacts.plan);
  cal=await h.request('/api/calendar?from='+today+'&to='+day(10),{body:{action:'status',id:plan.id,version:plan.version,revision:cal.workspace.state.revision,status:'active',reason:'Synthetic calendar action.'}});
  p=await h.mutate({action:'mandate.create',version:0,clientSubmissionId:randomUUID(),input:{subjectId:a(),organizationId:'org-manager',houseIds:['building-18'],functionKind:'representative',basisKind:'power_of_attorney',basisDetails:'Synthetic mandate material.',basisDate:today,validFrom:today,validTo:day(12),scope:'Synthetic operational scope.',restrictions:'Does not issue access.',documentIds:[],multiHouseBasis:'',delegationBasis:'',actingReason:'',actingCouncilBasis:'',parentPowerEndsOn:null}},multi(),a());artifacts.mandate=p.state.mandates.at(-1).id;
  const inc=await h.request('/api/city/incidents',{person:multi(),membership:a(),body:{action:'register',key:key(),revision:p.state.revision,input:{organizationId:'org-manager',entityId:'building-18',affectedEntityIds:['building-19'],category:'Synthetic',priority:'high',title:'SYNTHETIC incident '+h.runId,description:'No real city incident.',discoveredAt:new Date().toISOString(),dueDate:day(1),source:'Isolated acceptance.',documentIds:[]}}});artifacts.incident=inc.result.incidentId;
 });
 await check('All five sources and real missing dates; source filters, mine/overview, house, period and text',async()=>{
  const q=await queue('limit=100');for(const kind of ['request','work','incident','calendar','mandate'])assert.ok(q.items.some(r=>r.kind===kind),'Missing source '+kind);
  assert.ok(q.items.some(r=>r.kind==='access'));assert.ok(q.items.find(r=>r.sourceId===artifacts.undatedRequest).dueDate===null);assert.equal(q.timeZone,'Asia/Oral');assert.equal(q.today,today);
  for(const kind of ['request','work','incident','calendar','mandate']){const page=await queue('kind='+kind);assert.ok(page.items.length);assert.ok(page.items.every(r=>r.kind===kind));}
  const mine=await queue('responsibility=mine&limit=100');assert.ok(mine.items.every(r=>r.responsibility==='mine'));
  const house=await queue('houseId=building-18&limit=100');assert.ok(house.items.every(r=>r.houseIds.includes('building-18')));
  const text=await queue('search='+encodeURIComponent(h.runId)+'&limit=100');assert.ok(text.items.length);
  const dates=await queue('from='+today+'&to='+day(3)+'&limit=100');assert.ok(dates.items.every(r=>!r.dueDate||r.dueDate>=today&&r.dueDate<=day(3)));assert.ok(dates.items.some(r=>r.sourceId===artifacts.undatedRequest&&r.dueDate===null));
  const noDate=await queue('attention=no-date');assert.ok(noDate.items.some(r=>r.sourceId===artifacts.undatedRequest));
  for(const r of q.items){assert.ok(r.sourceId);assert.ok(Number.isInteger(r.sourceVersion));assert.ok(r.reason);assert.match(r.url,/workspace/);assert.match(r.url,/membershipId/);}
 });
 await check('Server pages and snapshot cursor reject changed filters, other membership and stale data',async()=>{
  const first=await queue('limit=2');assert.ok(first.nextCursor);const second=await queue('limit=2&cursor='+encodeURIComponent(first.nextCursor));assert.equal(new Set([...first.items,...second.items].map(r=>r.id)).size,first.items.length+second.items.length);
  await queue('limit=2&kind=work&cursor='+encodeURIComponent(first.nextCursor),multi(),a(),409);await queue('limit=2&cursor='+encodeURIComponent(first.nextCursor),multi(),b(),409);
  const state=await h.get(),e=item(state,'entities','building-18');await h.mutate({action:'entity.update',id:e.id,version:e.version,patch:{description:e.description+' Synthetic cursor revision.'}});await queue('limit=2&cursor='+encodeURIComponent(first.nextCursor),multi(),a(),409);
  artifacts.earlyCursor=first.nextCursor;
 });
 await check('Limited sections report unknown sources, denied house/search/cursor and hidden totals stay private',async()=>{
  const other=await portfolio('',multi(),b());assert.ok(other.items.every(x=>x.unknownSources.length>0));hidden(other,['building-18',artifacts.request,artifacts.incident]);
  const q=await queue('',multi(),b());hidden(q,[artifacts.request,artifacts.incident,artifacts.mandate,artifacts.work,h.people.multi.id,h.people.multi.email]);
  await queue('houseId=building-20',multi(),a(),[403,404]);await queue('houseId=missing-house',multi(),a(),[403,404]);
  const search=await queue('search='+encodeURIComponent(artifacts.request),multi(),b());assert.equal(search.total,0);assert.equal(search.items.length,0);
  await queue('limit=100001',multi(),a(),422);await queue('cursor=bad',multi(),a(),409);
 });
 await check('Actual request processing changes action and confirmed portfolio revision',async()=>{
  let p=await h.get(),r=item(p,'requests',artifacts.request);assert.equal(r.assigneeId,a());
  let q=await queue('kind=request');assert.equal(q.items.find(x=>x.sourceId===r.id).responsibility,'mine');r=item(p,'requests',r.id);await h.mutate({action:'request.respond',id:r.id,version:r.version,text:'Synthetic resolved answer.',documentIds:[]},multi(),a());
  q=await queue('kind=request');assert.equal(q.items.find(x=>x.sourceId===r.id).responsibility,'colleague');
  r=item(await h.get(h.people.resident,artifacts.resident),'requests',r.id);await h.mutate({action:'request.close',id:r.id,version:r.version,text:'Synthetic applicant confirms completion.'},h.people.resident,artifacts.resident);
  q=await queue('kind=request');assert.equal(q.items.some(x=>x.sourceId===r.id),false);assert.equal((await portfolio()).revision,q.revision);
 });
 await check('Existing executor/report/reviewer process removes work from queue without notification acknowledgement',async()=>{
  let p=await h.get(h.people.executor,artifacts.executor),w=item(p,'works',artifacts.work);p=await h.mutate({action:'work.update',id:w.id,version:w.version,status:'in_progress'},h.people.executor,artifacts.executor);w=item(p,'works',w.id);
  p=await h.mutate({action:'work-report.save',workId:w.id,workVersion:w.version,version:0,report:{periodFrom:today,periodTo:today,performedAt:today,summary:'Synthetic performed inspection.',result:'Synthetic actual completion.',quantity:null,unit:'',documentIds:[]}},h.people.executor,artifacts.executor);w=item(p,'works',w.id);let report=p.state.workReports.find(r=>r.workId===w.id);
  p=await h.mutate({action:'work-report.submit',id:report.id,version:report.version,workVersion:w.version},h.people.executor,artifacts.executor);w=item(p,'works',w.id);report=item(p,'workReports',report.id);
  const q=await queue('kind=work',h.people.reviewer,artifacts.reviewer);assert.ok(q.items.some(r=>r.sourceId===w.id&&r.responsibility==='mine'));
  await h.mutate({action:'work-report.review',id:report.id,version:report.version,workVersion:w.version,decision:'accept',comment:'Independent acceptance.'},h.people.executor,artifacts.executorB,403);
  p=await h.mutate({action:'work-report.review',id:report.id,version:report.version,workVersion:w.version,decision:'accept',comment:'Independent synthetic acceptance.'},h.people.reviewer,artifacts.reviewer);assert.equal(item(p,'works',w.id).status,'completed');assert.equal((await queue('kind=work')).items.some(r=>r.sourceId===w.id),false);artifacts.completedWork=item(p,'works',w.id);
 });
 await check('Personal views save, replay exact original command, concurrent revisions, edit/default/delete and isolation',async()=>{
  const v=await views(),body={action:'save',commandId:key(),expectedRevision:v.revision,name:'Утренний обход',filters:{houseId:'building-18',responsibility:'overview'}};
  let saved=await command('views',body);artifacts.view=saved.result.id;artifacts.viewCommand=body;assert.ok(saved.items.some(x=>x.id===artifacts.view));const state=await h.snapshot(),replay=await command('views',body);assert.equal(replay.result.id,artifacts.view);assert.equal(replay.result.replayed,true);assert.deepEqual(await h.snapshot(),state);
  await command('views',{...body,name:'Changed payload under same key'},multi(),a(),409);assert.equal((await views(multi(),b())).items.length,0);assert.equal((await views(h.people.executor,artifacts.executor)).items.length,0);
  let record=saved.items.find(x=>x.id===artifacts.view);saved=await viewCommand({action:'save',id:record.id,version:record.version,name:'Утренний кабинет',filters:{houseId:'building-18',kind:'incident'}});record=saved.items.find(x=>x.id===record.id);
  const beforeStale=await h.snapshot();await viewCommand({action:'save',id:record.id,version:record.version-1,name:'Stale window must retain draft',filters:{houseId:'building-19'}},409);assert.deepEqual(await h.snapshot(),beforeStale);
  const beforeDenied=await h.snapshot();await viewCommand({action:'save',name:'Forbidden view',filters:{houseId:'building-20'}},[403,404]);await viewCommand({action:'save',name:'x'.repeat(101),filters:{}},422);assert.deepEqual(await h.snapshot(),beforeDenied);
  saved=await viewCommand({action:'default',id:record.id,version:record.version});assert.equal(saved.defaultViewId,record.id);
  const current=await views(),common={expectedRevision:current.revision,action:'save',name:'Concurrent',filters:{}},results=await Promise.all([command('views',{...common,commandId:key()},multi(),a(),[200,409]),command('views',{...common,commandId:key()},multi(),a(),[200,409])]);assert.equal(results.filter(x=>x.result).length,1);
  let temp=await viewCommand({action:'save',name:'Удаляемый',filters:{}}),target=temp.items.find(x=>x.id===temp.result.id);await viewCommand({action:'delete',id:target.id,version:target.version});assert.equal((await views()).items.some(x=>x.id===target.id),false);
  await command('views',{action:'delete',commandId:key(),expectedRevision:(await views(multi(),b())).revision,id:artifacts.view,version:1},multi(),b(),[403,404]);
 });
 await check('Brief draft/publish/replay/history and immutable fixed snapshot have source IDs/versions',async()=>{
  const before=await briefs(),body={action:'draft',commandId:key(),expectedRevision:before.revision,title:'Оперативная сводка',houseIds:['building-18','building-19'],from:day(-30),to:day(30)};
  let saved=await command('briefs',body);artifacts.brief=saved.result.id;let detail=await briefs('id='+artifacts.brief);assert.equal(detail.item.status,'draft');assert.ok(detail.item.rows.length);assert.ok(detail.item.rows.some(r=>r.section==='confirmed'&&r.sourceId===artifacts.work));
  for(const row of detail.item.rows){assert.ok(row.sourceId);assert.ok(Number.isInteger(row.sourceVersion));assert.ok(row.link);}
  const snap=await h.snapshot(),replay=await command('briefs',body);assert.equal(replay.result.id,artifacts.brief);assert.deepEqual(await h.snapshot(),snap);
  const fixed=await briefCommand({action:'publish',id:artifacts.brief,version:detail.item.version});assert.equal(fixed.item.status,'fixed');assert.equal(fixed.item.history.at(-1).category,'domain');assert.ok(fixed.item.number);artifacts.fixed=structuredClone(fixed.item);
  await briefCommand({action:'draft',id:artifacts.brief,version:fixed.item.version,title:'Must not overwrite fixed',houseIds:['building-18'],from:day(-2),to:day(2)},[409,422]);
  await briefs('id='+artifacts.brief,multi(),b(),[403,404]);await briefs('id=brief_missing',multi(),a(),404);
 });
 await check('Brief current source drift and JSON/CSV export preserve provenance and protect formula cells',async()=>{
  const current=await h.request('/api/city/incidents?id='+artifacts.incident,{person:multi(),membership:a()}),inc=current.selected;
  await h.request('/api/city/incidents',{person:multi(),membership:a(),body:{action:'update',id:inc.id,version:inc.version,revision:current.revision,key:key(),input:{organizationId:inc.organizationId,entityId:inc.entityId,affectedEntityIds:inc.affectedEntityIds,category:inc.category,priority:inc.priority,title:inc.title+' updated',description:inc.description,discoveredAt:inc.discoveredAt,dueDate:inc.dueDate,source:inc.source,documentIds:inc.documentIds}}});
  const detail=await briefs('id='+artifacts.brief);assert.equal(detail.item.rows.find(r=>r.sourceId===artifacts.incident).changed,true);assert.equal(detail.item.rows.find(r=>r.sourceId===artifacts.incident).title,artifacts.fixed.rows.find(r=>r.sourceId===artifacts.incident).title);
  await briefs('id='+artifacts.brief+'&format=json&expectedRevision='+artifacts.fixed.sourceRevision,multi(),a(),409);
  const json=await briefs('id='+artifacts.brief+'&format=json');hidden(json,[h.people.multi.id,h.people.multi.email,'scopeKey','invitationToken']);
  const csv=await briefs('id='+artifacts.brief+'&format=csv',multi(),a(),200,{text:true});assert.match(csv,/Asia\/Oral/);assert.ok(csv.includes("'=SYNTHETIC"),'CSV formula must be prefixed');artifacts.csvBytes=new TextEncoder().encode(csv).length;
  const list=await briefs('houseId=building-18&from='+day(-30)+'&to='+day(30)+'&search='+encodeURIComponent('Оперативная')+'&limit=1');assert.ok(list.items.some(x=>x.id===artifacts.brief));
 });
 await check('Membership version changes independently of workspace revision invalidate cursor and saved scope safely',async()=>{
  const before=await queue('limit=1'),vBefore=await views();await updateMember(a(),{entityIds:['building-19']});const after=await queue('limit=1');assert.equal(after.revision,before.revision);assert.ok(after.membershipVersion>before.membershipVersion);await queue('limit=1&cursor='+encodeURIComponent(before.nextCursor),multi(),a(),409);
  const v=await views(),old=v.items.find(x=>x.id===artifacts.view);assert.equal(old.scopeChanged,true);assert.equal(old.applyBlocked,true);hidden(old,['building-18']);assert.equal(v.revision,vBefore.revision);
  const beforeReplay=await h.snapshot(),replay=await command('views',artifacts.viewCommand);assert.equal(replay.result.replayed,true);hidden(replay,['building-18']);assert.deepEqual(await h.snapshot(),beforeReplay);
  const detail=await briefs('id='+artifacts.brief);assert.equal(detail.item.scopeChanged,true);hidden(detail,['building-18',artifacts.request,artifacts.incident]);assert.deepEqual(detail.item.houseIds,['building-19']);
  const csv=await briefs('id='+artifacts.brief+'&format=csv',multi(),a(),200,{text:true});assert.equal(csv.includes('building-18'),false);assert.equal(csv.includes(artifacts.incident),false);
  await updateMember(a(),{entityIds:['building-18','building-19']});assert.equal((await views()).items.find(x=>x.id===artifacts.view).applyBlocked,false);assert.ok((await briefs('id='+artifacts.brief)).item.rows.some(r=>r.sourceId===artifacts.incident));
 });
 await check('Restart destroys runtime and preserves saved views, brief history, old work and exact R2 original',async()=>{
  artifacts.beforeRestart=await h.snapshot();artifacts.stoppedAt=new Date().toISOString();await h.stop();await h.start();artifacts.restartedAt=new Date().toISOString();phase='restart';assert.deepEqual(await h.snapshot(),artifacts.beforeRestart);
  assert.ok((await views()).items.some(v=>v.id===artifacts.view));const detail=await briefs('id='+artifacts.brief);assert.equal(detail.item.status,'fixed');assert.deepEqual(detail.item.history,artifacts.fixed.history);assert.equal(item(await h.get(),'works',artifacts.work).status,'completed');await h.download(artifacts.original);artifacts.afterRestart=await h.snapshot();assert.deepEqual(artifacts.afterRestart,artifacts.beforeRestart);
 });
 await check('One house, expiry, section withdrawal and full membership revoke are enforced on every new request',async()=>{
  await updateMember(a(),{entityIds:['building-19']});assert.equal((await portfolio()).items.length,1);await updateMember(a(),{modules:['overview']});const safe=await queue();hidden(safe,[artifacts.work,artifacts.incident,artifacts.mandate]);
  await updateMember(a(),{modules:allModules});const db=await h.runtime.getD1Database('DB');
  await db.prepare('UPDATE workspace_members SET valid_to=? WHERE id=?').bind(day(-1)+'T00:00:00Z',a()).run();await queue('',multi(),a(),[403,404]);await portfolio('',multi(),a(),[403,404]);await get('/api/operations/views',multi(),a(),[403,404]);await briefs('id='+artifacts.brief+'&format=csv',multi(),a(),[403,404]);await views(multi(),b());
  await db.prepare('UPDATE workspace_members SET valid_to=NULL WHERE id=?').bind(a()).run();const members=await h.request('/api/access?kind=members&limit=100'),member=members.items.find(m=>m.id===a());await h.request('/api/access',{body:{action:'member.revoke',id:a(),expectedVersion:member.version}});await queue('',multi(),a(),[403,404]);await portfolio('',multi(),a(),[403,404]);await get('/api/operations/views',multi(),a(),[403,404]);await briefs('id='+artifacts.brief,multi(),a(),[403,404]);
 });
}catch(e){failure=e.stack||e.message;console.error(failure);process.exitCode=1;}finally{await h.stop();}
const report={completed:!failure,failure,command:[process.execPath,...process.argv.slice(1)],startedAt,finishedAt:new Date().toISOString(),directory,passed:checks.filter(c=>c.result==='PASS').length,failed:checks.filter(c=>c.result==='FAIL').length,checks,artifact:artifacts.artifact,artifacts,httpRequests:h.requests.length,requests:h.requests,browser:false,syntheticOnly:true,externalTrafficDisabled:true};await writeReport(directory,'summary.json',report);console.log(JSON.stringify({completed:report.completed,passed:report.passed,failed:report.failed,httpRequests:report.httpRequests,directory}));
