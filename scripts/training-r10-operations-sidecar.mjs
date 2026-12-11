// Authorized owner-only R10 examples through ordinary production endpoints.
// No default view, permissions, direct storage access or historical rewrite.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const VIEW_NAME='R10 · Т-1 · очередь учебных работ';
const BRIEF_TITLE='R10 · учебные результаты и открытые дела Т-1–Т-4';
const FILTERS={houseId:'CS28-H1',kind:'work',responsibility:'overview'};
const HOUSES=['CS28-H1','CS28-H2','CS28-H3','CS28-H4'];
const PERIOD={from:'2026-10-01',to:'2026-12-31'};
const COMMANDS={view:'485e8f16-4c78-536b-a1b2-3ef70eb36de5',draft:'163342a4-2629-5291-a3c1-ddd05bb29ca6',publish:'b791c2dc-e111-5ce4-a00e-d57381f4b670'};
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sorted=value=>[...value].sort();
const immutableBrief=brief=>({id:brief.id,number:brief.number,title:brief.title,createdAt:brief.createdAt,capturedAt:brief.capturedAt,authorLabel:brief.authorLabel,sourceRevision:brief.sourceRevision,period:brief.period,houseIds:brief.houseIds,rows:brief.rows.map(row=>Object.fromEntries(Object.entries(row).filter(([key])=>!['currentVersion','changed','link','currentReferences'].includes(key))))});
function viewPayload(view){assert.equal(view.name,VIEW_NAME);assert.deepEqual(view.filters,FILTERS,'Existing R10 view filters differ; do not overwrite');assert.equal(view.isDefault,false,'R10 never changes an existing default choice');assert.equal(view.scopeChanged,false);assert.equal(view.applyBlocked,false);assert.equal(view.version,1,'Existing R10 view has been edited; do not overwrite');}
function briefPayload(brief){
 assert.equal(brief.title,BRIEF_TITLE);assert.deepEqual(sorted(brief.houseIds),HOUSES);assert.deepEqual(brief.period,PERIOD,'Existing R10 brief period differs; do not overwrite');assert.equal(brief.scopeChanged,false,'Existing R10 brief scope changed');
 assert.ok(Array.isArray(brief.rows)&&brief.rows.length>0,'A contentful source snapshot is required');
 assert.ok(brief.rows.every(row=>row.houseIds.length&&row.houseIds.every(id=>HOUSES.includes(id))&&typeof row.sourceId==='string'&&Number.isSafeInteger(row.sourceVersion)&&typeof row.link==='string'&&row.link),'Only current scoped source links are accepted');
 assert.equal(new Set(brief.rows.map(row=>row.type+':'+row.sourceId)).size,brief.rows.length);
 assert.equal(brief.history[0]?.action,'draft_saved');
 if(brief.status==='fixed'){assert.equal(brief.version,2);assert.deepEqual(brief.history.map(row=>row.action),['draft_saved','fixed']);assert.ok(brief.fixedAt);}
 else{assert.equal(brief.status,'draft');assert.equal(brief.version,1);assert.deepEqual(brief.history.map(row=>row.action),['draft_saved']);}
}

export async function applyOperationsSidecar(api,{apply=false}={}){
 assert.equal(typeof api.call,'function');assert.equal(typeof api.refresh,'function');
 const context=await api.refresh();assert.equal(context.meta?.isOwner,true,'R10 sidecar requires the existing authenticated workspace owner');
 const summary={module:'operationsSidecarR10',status:'PENDING',apply,view:null,brief:null,commands:[],defaultChanged:false};
 async function get(route){const{json}=await api.call(route);assert.ok(json&&Number.isSafeInteger(json.revision));assert.equal(json.revision,api.state.revision,'Current revision changed; re-read before applying');return json;}
 async function post(route,body){const oldRevision=api.state.revision;assert.equal(body.expectedRevision,oldRevision);const{json}=await api.call(route,{body,revision:oldRevision});assert.equal(json.revision,oldRevision+1,'Unexpected mutation result; do not rewrite a stable command payload');assert.equal(json.result?.appliedRevision,json.revision);await api.refresh();assert.equal(api.state.revision,json.revision,'Concurrent workspace change after sidecar command');summary.commands.push({action:body.action,commandId:body.commandId,expectedRevision:oldRevision,appliedRevision:json.revision});return json;}
 const portfolio=await get('/api/operations/portfolio?limit=100');assert.equal(portfolio.administrative,true);assert.equal(portfolio.nextCursor,null,'Full current portfolio required');assert.ok(HOUSES.every(id=>portfolio.items.some(row=>row.id===id)),'All four current training houses must be in the authenticated portfolio');
 let views=await get('/api/operations/views');const initialDefault=views.defaultViewId;
 let matches=views.items.filter(row=>row.name===VIEW_NAME);assert.ok(matches.length<=1,'Duplicate R10 view names; do not guess');let view=matches[0];
 if(!view&&apply){views=await post('/api/operations/views',{action:'save',commandId:COMMANDS.view,expectedRevision:api.state.revision,name:VIEW_NAME,filters:FILTERS});matches=views.items.filter(row=>row.name===VIEW_NAME);assert.equal(matches.length,1);view=matches[0];}
 if(view){viewPayload(view);summary.view={status:'VERIFIED',id:view.id,version:view.version,filterPayloadSha256:hash({name:VIEW_NAME,filters:FILTERS}),default:false};}else summary.view={status:'PENDING',name:VIEW_NAME};
 assert.equal(views.defaultViewId,initialDefault,'Default view must remain unchanged');
 let listing=await get('/api/operations/briefs?limit=100');assert.equal(listing.page.nextCursor,null,'Full brief metadata page required');let briefs=listing.items.filter(row=>row.title===BRIEF_TITLE);assert.ok(briefs.length<=1,'Duplicate R10 brief titles; do not guess');let brief;
 if(briefs.length){const detail=await get('/api/operations/briefs?id='+encodeURIComponent(briefs[0].id));brief=detail.item;briefPayload(brief);}
 else if(apply){const response=await post('/api/operations/briefs',{action:'draft',commandId:COMMANDS.draft,expectedRevision:api.state.revision,title:BRIEF_TITLE,houseIds:HOUSES,from:PERIOD.from,to:PERIOD.to});brief=response.item;briefPayload(brief);}
 if(brief?.status==='draft'&&apply){const before=hash(immutableBrief(brief)),response=await post('/api/operations/briefs',{action:'publish',commandId:COMMANDS.publish,expectedRevision:api.state.revision,id:brief.id,version:brief.version});brief=response.item;briefPayload(brief);assert.equal(hash(immutableBrief(brief)),before,'Fixing must preserve the captured source payload');}
 if(brief){summary.brief={status:brief.status==='fixed'?'VERIFIED':'PENDING',id:brief.id,version:brief.version,sourceRevision:brief.sourceRevision,period:brief.period,houseIds:brief.houseIds,rows:brief.rows.length,sections:Object.fromEntries(['open','confirmed','unresolved','upcoming'].map(section=>[section,brief.rows.filter(row=>row.section===section).length])),snapshotSha256:hash(immutableBrief(brief)),history:brief.history.map(row=>row.action)};}else summary.brief={status:'PENDING',title:BRIEF_TITLE};
 const finalViews=await get('/api/operations/views');assert.equal(finalViews.defaultViewId,initialDefault,'Default view changed during sidecar apply');if(summary.view.id){const final=finalViews.items.find(row=>row.id===summary.view.id);assert.ok(final);viewPayload(final);}
 summary.status=summary.view.status==='VERIFIED'&&summary.brief.status==='VERIFIED'?'VERIFIED':'PENDING';summary.revision=api.state.revision;
 return summary;
}
