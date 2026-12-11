#!/usr/bin/env node
// C24-BRIEF-1: actual compiled Worker HTTP. No browser, production data or outbound requests.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { CityRuntime, newOutput, allModules, today, day, hash, item, hidden, writeReport } from './archive-legacy-operations-runtime.mjs';

const directory=await newOutput(process.argv[2]),startedAt=new Date().toISOString(),h=new CityRuntime(directory,'operations-review1'),checks=[],raw=[],artifacts={};
let phase='run',activeCheck='setup',failure,serial=0;
const key=()=> 'review1_'+h.runId+'_'+(++serial);
const personal=()=>({person:h.people.multi,membership:artifacts.a});
const alternate=()=>({person:h.people.multi,membership:artifacts.b});
const original=h.request.bind(h);
function safeTrace(value){if(Array.isArray(value))return value.map(safeTrace);if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([name,nested])=>[name,/token/i.test(name)?'<synthetic token redacted>':safeTrace(nested)]));return value;}
h.request=async(route,options={})=>{
 const response=await original(route,{...options,raw:true,expected:[200,201,400,401,403,404,409,413,422,500,503]});
 raw.push({phase,check:activeCheck,route,request:{person:Object.keys(h.people).find(name=>h.people[name]===(options.person||h.people.owner))||'synthetic',membership:options.membership||null,body:safeTrace(options.body??null),own:options.own||false},response:safeTrace(response)});
 const expected=Array.isArray(options.expected)?options.expected:[options.expected??200];assert.ok(expected.includes(response.status),`${route}: HTTP ${response.status}, expected ${expected}: ${JSON.stringify(response.payload).slice(0,2000)}`);
 return options.raw?response:response.payload;
};
async function check(name,execute){activeCheck=name;try{await execute();checks.push({phase,name,result:'PASS'});console.log('PASS '+name);}catch(error){checks.push({phase,name,result:'FAIL',error:error.message});throw error;}}
const getBrief=(id=artifacts.brief,extra={},suffix='')=>h.request('/api/operations/briefs?id='+encodeURIComponent(id)+suffix,{...personal(),...extra});
const queue=()=>h.request('/api/operations/queue?limit=100',personal());
const calendar=(id,context=personal())=>h.request('/api/calendar?'+new URLSearchParams({from:today,to:day(30),...(id?{planId:id}:{})}),context);
const inputOf=plan=>Object.fromEntries(['organizationId','entityId','templateId','title','description','frequency','interval','startDate','endDate','weekdays','monthDay','executorId','reviewerId','reviewerDeputyId'].map(name=>[name,plan[name]]));
async function planAction(id,action,values={},context=personal()){
 const current=await calendar(id,context),plan=current.plans.find(entry=>entry.id===id);assert.ok(plan);
 return h.request('/api/calendar?'+new URLSearchParams({from:today,to:day(30),planId:id}),{...context,body:{action,id,version:plan.version,...(['save','status'].includes(action)?{revision:current.workspace.state.revision}:{}),...values}});
}
async function createPlan(label,entityId,templateId,endDate=day(4)){
 const current=await calendar(),input={organizationId:'org-manager',entityId,templateId,title:label,description:'Synthetic authorized historical source.',frequency:'daily',interval:1,startDate:today,endDate,weekdays:[],monthDay:1,executorId:artifacts.a,reviewerId:artifacts.reviewer,reviewerDeputyId:null};
 const saved=await h.request('/api/calendar?from='+today+'&to='+day(30),{...personal(),body:{action:'save',revision:current.workspace.state.revision,version:0,input}}),id=saved.savedPlanId;assert.ok(id);
 await planAction(id,'status',{status:'active',reason:'Activate the isolated REVIEW1 source.'});return id;
}
async function createTemplate(entityId,label){
 const saved=await h.mutate({action:'entity.create',entity:{typeId:'hop_service_plan',name:label,parentId:entityId,description:'Synthetic REVIEW1 template.',address:'',status:'active',visibility:'staff',data:{serviceName:'Synthetic inspection'},source:'Isolated REVIEW1 fixture.'}});
 return saved.state.entities.find(entity=>entity.name===label).id;
}
async function createReview(status){
 const state=await h.get(h.people.multi,artifacts.a),entity=item(state,'entities','building-19');
 const saved=await h.mutate({action:'data-review.create',entityVersion:entity.version,input:{entityId:entity.id,section:'technical',status,source:'Synthetic REVIEW1 manual observation.',checkedOn:today,nextReviewOn:day(90),note:status==='confirmed'?'':'Synthetic source needs an update.',documentIds:[]}},h.people.multi,artifacts.a);
 const review=saved.state.dataReviews.at(-1);assert.equal(review.status,status);return review.id;
}
async function createAssignedRequest(label){
 const submitted=await h.mutate({action:'request.submit',version:0,clientSubmissionId:randomUUID(),input:{entityId:'building-19',kind:'general',title:label,text:'Synthetic private correspondence.',applicantRelation:'other',relationBasis:'Synthetic isolated participation.'}},h.people.resident,artifacts.resident);
 const record=submitted.state.requests.find(request=>request.title===label);assert.ok(record);
 await h.mutate({action:'request.assign',id:record.id,version:record.version,assigneeId:artifacts.a,dueDate:today,deadlineBasis:'Explicit synthetic control date.',reason:'Assign only this exact membership.'});return record.id;
}
async function updateMember(patch){
 const members=await h.request('/api/access?kind=members&limit=100'),member=members.items.find(entry=>entry.id===artifacts.a);assert.ok(member);
 const grant=Object.fromEntries(['organizationId','role','entityIds','modules','validTo'].map(name=>[name,member[name]]));
 return h.request('/api/access',{body:{action:'member.update',id:member.id,expectedVersion:member.version,grant:{...grant,...patch}}});
}
async function storedBriefHash(){const db=await h.runtime.getD1Database('DB'),row=await db.prepare("SELECT payload FROM module_records WHERE workspace_id=? AND collection='operationsBriefs' AND id=?").bind(h.workspace,artifacts.brief).first();assert.ok(row);return hash(row.payload);}
const historical=row=>Object.fromEntries(['type','sourceId','sourceVersion','title','status','dueDate','houseIds','section'].map(name=>[name,row[name]]));
async function assertRetained(label,ids,versions={}){
 const detail=await getBrief(),list=await h.request('/api/operations/briefs?limit=1&q='+encodeURIComponent(artifacts.briefTitle),personal()),json=await getBrief(artifacts.brief,{},'&format=json'),csv=await getBrief(artifacts.brief,{text:true},'&format=csv');
 assert.equal(detail.item.status,'fixed');assert.equal(detail.item.version,artifacts.fixed.version);assert.equal(detail.item.scopeChanged,false,label+' must not claim lost scope');assert.equal(detail.item.title,artifacts.fixed.title);assert.deepEqual(detail.item.history,artifacts.fixed.history);
 assert.equal(list.page.total,1);assert.equal(list.items[0].id,artifacts.brief);assert.equal(list.items[0].scopeChanged,false);assert.equal(list.items[0].title,artifacts.fixed.title);assert.deepEqual(list.items[0].history,artifacts.fixed.history);
 for(const id of ids){const before=artifacts.fixed.rows.find(row=>row.sourceId===id),after=detail.item.rows.find(row=>row.sourceId===id),exported=json.item.rows.find(row=>row.sourceId===id);assert.ok(before);assert.ok(after,label+' historical row '+id);assert.ok(exported);assert.deepEqual(historical(after),historical(before));assert.deepEqual(historical(exported),historical(before));assert.ok(csv.includes(id));assert.ok(csv.includes(before.title));if(versions[id]!==undefined){assert.equal(after.currentVersion,versions[id]);assert.equal(after.changed,versions[id]!==before.sourceVersion||JSON.stringify(after.currentReferences??[])!==JSON.stringify(before.references??[]));}}
 assert.equal(await storedBriefHash(),artifacts.fixedHash);return detail;
}
async function assertHidden(label,ids,titles){
 const detail=await getBrief(),list=await h.request('/api/operations/briefs?limit=100',personal()),json=await getBrief(artifacts.brief,{},'&format=json'),csv=await getBrief(artifacts.brief,{text:true},'&format=csv');
 assert.equal(detail.item.scopeChanged,true,label);assert.deepEqual(detail.item.history,artifacts.fixed.history);assert.equal(detail.item.version,artifacts.fixed.version);
 for(const response of [detail,list,json,csv])hidden(response,[...ids,...titles]);
 for(const id of ids)assert.equal(detail.item.rows.some(row=>row.sourceId===id),false);
 assert.equal(await storedBriefHash(),artifacts.fixedHash);return detail;
}

try{
 await h.start();artifacts.artifact=h.artifact;await h.migrate();await h.initialize();
 for(const person of [h.people.multi,h.people.reviewer,h.people.resident])await h.request('/api/workspace',{person,own:true});
 await check('Synthetic exact memberships, real plans, review, private request and original establish the fixed snapshot',async()=>{
  await h.assign('org-manager',['building-18','building-19','building-20']);await h.assign('org-lift',['building-19','building-20']);
  artifacts.a=await h.invite('multi','org-manager',['building-18','building-19']);artifacts.b=await h.invite('multi','org-lift',['building-19','building-20'],'manager',['overview','technical']);artifacts.reviewer=await h.invite('reviewer','org-manager',['building-18','building-19']);artifacts.resident=await h.invite('resident',null,['building-19'],'resident',['overview','works','documents']);
  const state=await h.get();await h.request('/api/house/schema',{body:{catalogVersion:'1.2.0',expectedRevision:state.state.revision}});
  artifacts.template18=await createTemplate('building-18','SYNTHETIC REVIEW1 template18 '+h.runId);artifacts.template19=await createTemplate('building-19','SYNTHETIC REVIEW1 template19 '+h.runId);artifacts.templateMove=await createTemplate('building-19','SYNTHETIC REVIEW1 movable template '+h.runId);
  artifacts.planTitle='SAVED-PAUSE-PLAN-'+h.runId;artifacts.plan=await createPlan(artifacts.planTitle,'building-19',artifacts.template19);
  artifacts.finalTitle='SAVED-LAST-OCCURRENCE-'+h.runId;artifacts.finalPlan=await createPlan(artifacts.finalTitle,'building-18',artifacts.template18,today);
  artifacts.horizonTitle='SAVED-HORIZON-PLAN-'+h.runId;artifacts.horizonPlan=await createPlan(artifacts.horizonTitle,'building-19',artifacts.template19);
  artifacts.moveTitle='SAVED-PRIVATE-MOVED-PLAN-'+h.runId;artifacts.movePlan=await createPlan(artifacts.moveTitle,'building-19',artifacts.templateMove);
  artifacts.oldReview=await createReview('needs_update');artifacts.requestTitle='=SAVED-PRIVATE-REQUEST-'+h.runId;artifacts.request=await createAssignedRequest(artifacts.requestTitle);artifacts.closedRequestTitle='SAVED-CLOSED-REQUEST-'+h.runId;artifacts.closedRequest=await createAssignedRequest(artifacts.closedRequestTitle);
  const current=await h.get(h.people.multi,artifacts.a),incident=await h.request('/api/city/incidents',{...personal(),body:{action:'register',key:key(),revision:current.state.revision,input:{organizationId:'org-manager',entityId:'building-18',affectedEntityIds:['building-19'],category:'Synthetic REVIEW1',priority:'normal',title:'SAVED-MULTI-HOUSE-'+h.runId,description:'Synthetic source requiring both houses.',discoveredAt:new Date().toISOString(),dueDate:day(2),source:'Isolated synthetic REVIEW1.',documentIds:[]}}});artifacts.incident=incident.result.incidentId;artifacts.incidentTitle='SAVED-MULTI-HOUSE-'+h.runId;
  artifacts.original=await h.upload('building-19','review1-original');const views=await h.request('/api/operations/views',personal()),savedView=await h.request('/api/operations/views',{...personal(),body:{action:'save',commandId:key(),expectedRevision:views.revision,name:'REVIEW1 personal saved view',filters:{houseId:'building-19'}}});artifacts.view=savedView.result.id;
  const currentBriefs=await h.request('/api/operations/briefs',personal());artifacts.briefTitle='REVIEW1 FIXED SNAPSHOT '+h.runId;let saved=await h.request('/api/operations/briefs',{...personal(),body:{action:'draft',commandId:key(),expectedRevision:currentBriefs.revision,title:artifacts.briefTitle,houseIds:['building-18','building-19'],from:today,to:day(30)}});artifacts.brief=saved.item.id;
  for(const id of [artifacts.plan,artifacts.finalPlan,artifacts.horizonPlan,artifacts.movePlan,artifacts.oldReview,artifacts.request,artifacts.closedRequest,artifacts.incident])assert.ok(saved.item.rows.some(row=>row.sourceId===id),'Initial actual source '+id);
  saved=await h.request('/api/operations/briefs',{...personal(),body:{action:'publish',commandId:key(),expectedRevision:saved.revision,id:artifacts.brief,version:saved.item.version}});artifacts.fixed=structuredClone(saved.item);artifacts.fixedHash=await storedBriefHash();assert.equal(saved.item.status,'fixed');await getBrief(artifacts.brief,{...alternate(),expected:404});
 });
 await check('Real edit and pause keep fixed rows/history/JSON/CSV while current queue correctly omits the paused plan',async()=>{
  let current=await calendar(artifacts.plan),plan=current.plans.find(entry=>entry.id===artifacts.plan);await planAction(plan.id,'save',{input:{...inputOf(plan),title:'CURRENT-CHANGED-TITLE-'+h.runId}});
  current=await planAction(plan.id,'status',{status:'paused',reason:'Real source lifecycle without an authorization change.'});plan=current.plans.find(entry=>entry.id===plan.id);assert.equal(plan.status,'paused');assert.equal((await queue()).items.some(row=>row.sourceId===plan.id),false);
  await assertRetained('Pause',[plan.id],{[plan.id]:plan.version});
 });
 await check('Real archive keeps the authorized historical row and fixed storage hash without expanding current queue',async()=>{
  const current=await planAction(artifacts.plan,'status',{status:'archived',reason:'Archive synthetic source without deleting it.'}),plan=current.plans.find(entry=>entry.id===artifacts.plan);assert.equal(plan.status,'archived');assert.equal((await queue()).items.some(row=>row.sourceId===plan.id),false);await assertRetained('Archive',[plan.id],{[plan.id]:plan.version});
 });
 await check('Generating the final actual occurrence preserves the plan snapshot at its truthful unchanged source version',async()=>{
  const before=(await calendar(artifacts.finalPlan)).plans.find(entry=>entry.id===artifacts.finalPlan),generated=await planAction(before.id,'generate',{from:today,to:today});assert.equal(generated.result.created.length,1);artifacts.generatedWork=generated.result.created[0].workId;const current=(await calendar(before.id)).plans.find(entry=>entry.id===before.id);assert.equal(current.status,'active');assert.equal(current.version,before.version);
  const q=await queue();assert.equal(q.items.some(row=>row.sourceId===before.id),false);assert.ok(q.items.some(row=>row.sourceId===artifacts.generatedWork));await assertRetained('Last generated occurrence',[before.id],{[before.id]:current.version});
 });
 await check('Moving the next recurrence beyond the explicit thirty-day horizon does not erase its fixed historical row',async()=>{
  let plan=(await calendar(artifacts.horizonPlan)).plans.find(entry=>entry.id===artifacts.horizonPlan);const current=await planAction(plan.id,'save',{input:{...inputOf(plan),startDate:day(60),endDate:day(65)}});plan=current.plans.find(entry=>entry.id===plan.id);assert.equal((await queue()).items.some(row=>row.sourceId===plan.id),false);await assertRetained('Horizon',[plan.id],{[plan.id]:plan.version});
 });
 await check('A new confirmed data review leaves the previous immutable assessment readable in fixed detail/list/exports',async()=>{
  artifacts.newReview=await createReview('confirmed');const state=await h.get(h.people.multi,artifacts.a);assert.ok(state.state.dataReviews.some(review=>review.id===artifacts.oldReview));assert.ok(state.state.dataReviews.some(review=>review.id===artifacts.newReview));assert.equal((await queue()).items.some(row=>row.sourceId===artifacts.oldReview),false);await assertRetained('Superseded review',[artifacts.oldReview],{[artifacts.oldReview]:1});
 });
 await check('Ordinary response and applicant closure keep a permitted historical request and its original submitted status',async()=>{
  let state=await h.get(h.people.multi,artifacts.a),request=item(state,'requests',artifacts.closedRequest);await h.mutate({action:'request.respond',id:request.id,version:request.version,text:'Synthetic actual response before applicant closure.',documentIds:[]},h.people.multi,artifacts.a);
  state=await h.get(h.people.resident,artifacts.resident);request=item(state,'requests',request.id);await h.mutate({action:'request.close',id:request.id,version:request.version,text:'Synthetic applicant confirms the result.'},h.people.resident,artifacts.resident);request=item(await h.get(h.people.multi,artifacts.a),'requests',request.id);assert.equal(request.status,'closed');assert.equal((await queue()).items.some(row=>row.sourceId===request.id),false);await assertRetained('Request closure',[request.id],{[request.id]:request.version});
 });
 await check('A current source template moved to a genuinely inaccessible house hides historical source IDs and labels',async()=>{
  const plan=(await calendar(artifacts.movePlan)).plans.find(entry=>entry.id===artifacts.movePlan);let template=item(await h.get(),'entities',artifacts.templateMove);
  await h.mutate({action:'entity.update',id:template.id,version:template.version,patch:{parentId:'building-20',name:'CURRENT-PRIVATE-HOUSE20-'+h.runId}});
  await calendar(plan.id,{});await h.request('/api/calendar?from='+today+'&to='+day(30)+'&planId='+plan.id,{...personal(),expected:404});await assertHidden('Source current house loss',[plan.id,artifacts.templateMove],[artifacts.moveTitle,'CURRENT-PRIVATE-HOUSE20-'+h.runId]);
  template=item(await h.get(),'entities',artifacts.templateMove);await h.mutate({action:'entity.update',id:template.id,version:template.version,patch:{parentId:'building-19',name:'SYNTHETIC REVIEW1 restored template '+h.runId}});const restored=await getBrief();assert.equal(restored.item.scopeChanged,false);assert.deepEqual(historical(restored.item.rows.find(row=>row.sourceId===plan.id)),historical(artifacts.fixed.rows.find(row=>row.sourceId===plan.id)));
 });
 await check('Genuine request participation transfer hides old request IDs/titles from every saved projection',async()=>{
  const request=item(await h.get(),'requests',artifacts.request);await h.mutate({action:'request.assign',id:request.id,version:request.version,assigneeId:artifacts.reviewer,dueDate:today,deadlineBasis:'Explicit synthetic transfer date.',reason:'Transfer only this correspondence to another person.'});await assertHidden('Participation loss',[request.id],[artifacts.requestTitle]);
 });
 await check('Real section downscope hides historical calendar sources without claiming they were deleted and restoration preserves IDs',async()=>{
  await updateMember({modules:allModules.filter(section=>section!=='utilities')});await assertHidden('Section loss',[artifacts.plan,artifacts.finalPlan,artifacts.horizonPlan,artifacts.movePlan],[artifacts.planTitle,artifacts.finalTitle,artifacts.horizonTitle,artifacts.moveTitle]);
  await updateMember({modules:allModules});const restored=await getBrief();for(const id of [artifacts.plan,artifacts.finalPlan,artifacts.horizonPlan,artifacts.movePlan])assert.ok(restored.item.rows.some(row=>row.sourceId===id));assert.equal(await storedBriefHash(),artifacts.fixedHash);
 });
 await check('Removing one house hides a multi-house historical source in full and returns no totals for its hidden part',async()=>{
  await updateMember({entityIds:['building-19']});const reduced=await assertHidden('House loss',[artifacts.finalPlan,artifacts.incident],[artifacts.finalTitle,artifacts.incidentTitle,'building-18']);assert.deepEqual(reduced.item.houseIds,['building-19']);assert.ok(reduced.item.rows.every(row=>row.houseIds.every(id=>id==='building-19')));
  await updateMember({entityIds:['building-18','building-19']});const restored=await getBrief();assert.ok(restored.item.rows.some(row=>row.sourceId===artifacts.incident));assert.ok(restored.item.rows.some(row=>row.sourceId===artifacts.finalPlan));
 });
 await check('Destroyed/new Worker preserves fixed payload/history and safe lifecycle/downscope projection, saved view and R2 original',async()=>{
  const before=await h.snapshot(),projected=await getBrief();artifacts.stoppedAt=new Date().toISOString();await h.stop();await h.start();phase='restart';artifacts.restartedAt=new Date().toISOString();assert.deepEqual(h.artifact,artifacts.artifact);assert.deepEqual(await h.snapshot(),before);assert.deepEqual((await getBrief()).item,projected.item);assert.equal(await storedBriefHash(),artifacts.fixedHash);assert.ok((await h.request('/api/operations/views',personal())).items.some(view=>view.id===artifacts.view));await h.download(artifacts.original,h.people.multi,artifacts.a);assert.deepEqual(await h.snapshot(),before);await assertHidden('Persisted participation loss',[artifacts.request],[artifacts.requestTitle]);
 });
 await check('Membership revocation denies fixed detail/list/history/exports and repeated saved commands after restart',async()=>{
  const members=await h.request('/api/access?kind=members&limit=100'),member=members.items.find(entry=>entry.id===artifacts.a);await h.request('/api/access',{body:{action:'member.revoke',id:member.id,expectedVersion:member.version}});
  for(const suffix of ['', '&format=json','&format=csv'])await getBrief(artifacts.brief,{expected:[403,404]},suffix);await h.request('/api/operations/briefs',{...personal(),expected:[403,404]});await h.request('/api/operations/views',{...personal(),expected:[403,404]});assert.equal(await storedBriefHash(),artifacts.fixedHash);
 });
}catch(error){failure=error.stack||error.message;console.error(failure);process.exitCode=1;}finally{await h.stop();}
const report={completed:!failure,failure,command:[process.execPath,...process.argv.slice(1)],startedAt,finishedAt:new Date().toISOString(),directory,artifact:artifacts.artifact,testSourceSha256:hash(await readFile(fileURLToPath(import.meta.url))),passed:checks.filter(entry=>entry.result==='PASS').length,failed:checks.filter(entry=>entry.result==='FAIL').length,checks,artifacts,httpRequests:h.requests.length,requests:h.requests,browserUsed:false,externalTrafficDisabled:true,syntheticOnly:true};
await writeReport(directory,'raw-requests-responses.json',raw);await writeReport(directory,'summary.json',report);console.log(JSON.stringify({completed:report.completed,passed:report.passed,failed:report.failed,httpRequests:report.httpRequests,directory}));
