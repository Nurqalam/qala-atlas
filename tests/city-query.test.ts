import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import { createCityAccess } from '../lib/city-access.ts';
import { permitted, ALL_SECTIONS } from '../lib/workspace-policy.ts';
import { buildCityQuery, cityResponse, parseCityQuery, CITY_LIMITS } from '../lib/city-query.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';

const now='2026-12-03T20:00:00Z',workspaceId='ws_'+'a'.repeat(32);
const owner:WorkspaceSession={workspaceId,ownerId:'owner',principalId:'owner',isOwner:true,email:'owner@test.invalid',actor:'Owner',membership:null};
function member(role:'manager'|'operator'|'resident'|'lift'|'public'='manager'):WorkspaceSession{return {...owner,isOwner:false,principalId:'person',membership:{id:'A',workspaceId,principalId:'person',email:'person@test.invalid',organizationId:'org-manager',role,entityIds:['building-18'],modules:[...ALL_SECTIONS],validFrom:'2020-01-01',validTo:null,revokedAt:null,version:1,createdBy:'Owner'}};}
const query=(s:ReturnType<typeof createSeedState>,p:string,c=owner)=>buildCityQuery(s,c,new URLSearchParams(p),now);

for(const role of ['manager','operator','resident','lift','public'] as const)test(`city read index matches existing policy for ${role} without union`,()=>{
  const s=createSeedState(),c=member(role),indexed=createCityAccess(s,c,now);
  for(const e of s.entities)for(const section of ALL_SECTIONS)assert.equal(indexed(e.id,section),permitted(s,c,e.id,section,'read',now),`${role}/${e.id}/${section}`);
  c.membership!.revokedAt=now;const revoked=createCityAccess(s,c,now);assert.equal(s.entities.some(e=>revoked(e.id)),false);
});
test('city index handles nested house boundary, district roots, organization mandate, revoked/expired and foreign exact membership',()=>{
  const s=createSeedState(),base=s.entities.find(e=>e.id==='building-18')!;
  s.entities.push({...base,id:'nested',parentId:base.id});
  const c=member();for(const roots of [['building-18'],[base.parentId!],['nested']]){c.membership!.entityIds=roots;const read=createCityAccess(s,c,now);for(const e of s.entities)assert.equal(read(e.id),permitted(s,c,e.id,'overview','read',now));}
  c.membership!.entityIds=['building-18'];s.organizationAssignments=[{id:'org-assignment',organizationId:'org-manager',entityIds:['building-19'],modules:['overview'],validFrom:'2020-01-01',validTo:null,revokedAt:null,version:1,updatedAt:now,createdBy:'Owner',updatedBy:'Owner',source:'Synthetic'}];
  assert.equal(createCityAccess(s,c,now)('building-18'),false);
  for(const patch of [{validTo:now},{principalId:'other'},{workspaceId:'ws_'+'b'.repeat(32)},{revokedAt:now}])assert.equal(createCityAccess(createSeedState(),{...c,membership:{...c.membership!,...patch}},now)('building-18'),false);
});
test('geography requires sourced WGS84 and technical read, educational Position3D never becomes coordinates',async()=>{
  const s=createSeedState(),e=s.entities.find(e=>e.id==='building-18')!;
  assert.ok(e.position);assert.equal((await query(s,'kind=object&objectId='+e.id)).item!.coordinates,null);
  // The positive fixture registers the fields it uses; raw undeclared fields
  // are intentionally unavailable after the REVIEW1 field-access correction.
  s.types.find(t=>t.id===e.typeId)!.fields.push({key:'geo_longitude',label:'Longitude',type:'number',section:'technical'},{key:'geo_latitude',label:'Latitude',type:'number',section:'technical'},{key:'geo_source_url',label:'Source',type:'text',section:'overview'});
  e.data={...e.data,geo_longitude:51.17,geo_latitude:43.65,geo_source_url:'https://synthetic.invalid/test'};
  assert.deepEqual((await query(s,'kind=object&objectId='+e.id)).item!.coordinates,[51.17,43.65]);
  const c=member();c.membership!.modules=['overview'];assert.equal((await query(s,'kind=object&objectId='+e.id,c)).item!.coordinates,null);
  for(const coords of [[0,0],[NaN,43],[51,91],[181,43]]){e.data.geo_longitude=coords[0];e.data.geo_latitude=coords[1];assert.equal((await query(s,'kind=object&objectId='+e.id)).item!.coordinates,null);}
});
test('scope is applied before facets, search, counts, direct ids and exports',async()=>{
  const s=createSeedState(),c=member(),hidden=s.entities.find(e=>e.id==='building-20')!;hidden.name='SECRET_SENTINEL';
  const response=await query(s,'limit=100',c);assert.equal(JSON.stringify(response).includes(hidden.id),false);assert.equal(JSON.stringify(response).includes(hidden.name),false);
  const empty=await query(s,'q=SECRET_SENTINEL',c);assert.equal(empty.items.length,0);assert.equal(empty.summary.visibleObjects,0);
  await assert.rejects(query(s,'kind=object&objectId='+hidden.id,c),{code:'CITY_OBJECT'});
  const csv=await cityResponse(await query(s,'format=csv',c),new URLSearchParams('format=csv')).text();assert.equal(csv.includes(hidden.id),false);
});
test('cursor is bound to snapshot, exact context including A→B→A version, filters, kind and page size',async()=>{
  const s=createSeedState(),c=member(),first=await query(s,'limit=2',c);assert.ok(first.nextCursor);
  const cursor=encodeURIComponent(first.nextCursor),second=await query(s,'limit=2&cursor='+cursor,c);assert.equal(second.items.some(e=>first.items.some(f=>e.id===f.id)),false);
  for(const p of ['limit=3','limit=2&q=x','limit=2&kind=map'])await assert.rejects(query(s,p+'&cursor='+cursor,c),{code:'CITY_CURSOR'});
  for(const altered of [{...c,membership:{...c.membership!,id:'B'}},{...c,membership:{...c.membership!,version:2}}])await assert.rejects(query(s,'limit=2&cursor='+cursor,altered),{code:'CITY_CURSOR'});
  s.revision++;await assert.rejects(query(s,'limit=2&cursor='+cursor,c),{code:'CITY_CURSOR'});
});
test('Asia/Oral day and work summary links apply exactly the same filters',async()=>{
  const s=createSeedState(),response=await query(s,'kind=summary');assert.equal(response.today,'2026-12-04');
  for(const status of ['in_progress','acceptance']){const list=await query(s,'workStatus='+status+'&limit=100');assert.equal(list.items.length,new Set(s.works.filter(w=>w.status===status).map(w=>w.entityId)).size);}
  assert.equal((await query(s,'geo=missing&limit=100')).summary.visibleObjects,s.entities.length);
  assert.equal((await query(s,'kind=map')).items.length,0);
});
test('CSV neutralizes formulas; full export refuses limits and never silently truncates',async()=>{
  const s=createSeedState();s.entities[0].name='=HYPERLINK("bad")';const response=await query(s,'format=csv');const csv=await cityResponse(response,new URLSearchParams('format=csv')).text();assert.ok(csv.includes("'=HYPERLINK"));assert.ok(csv.includes('revision'));assert.ok(csv.includes('criteria'));
  const e=s.entities[0];for(let i=0;i<CITY_LIMITS.export;i++)s.entities.push({...e,id:'volume'+i});await assert.rejects(query(s,'format=json'),{code:'CITY_EXPORT_LIMIT'});
  assert.equal((await query(s,'limit=100')).items.length,100);
});
test('response size validation rejects before returning an oversized successful body',async()=>{
  const s=createSeedState(),r=await query(s,'limit=1');r.items[0].source='a'.repeat(CITY_LIMITS.responseBytes);assert.throws(()=>cityResponse(r,new URLSearchParams()),{code:'CITY_RESPONSE_LIMIT'});assert.equal(s.revision,1);
});
test('organization filters use explicit work facts and work drilldowns preserve counts when several works share one object',async()=>{
  const s=createSeedState(),work=s.works[0];s.works=[{...work,id:'wa',entityId:'building-18',status:'in_progress',contractorId:'org-manager'},{...work,id:'wb',entityId:'building-18',status:'in_progress',contractorId:'org-manager'},{...work,id:'wc',entityId:'building-18',status:'in_progress',contractorId:'org-lift'}];
  const summary=await query(s,'kind=summary&organizationId=org-manager');assert.equal(summary.summary.inProgressWorks,2);
  const list=await query(s,'kind=works&organizationId=org-manager&workStatus=in_progress');assert.deepEqual(list.workItems!.map(w=>w.id),['wa','wb']);assert.equal(list.items.length,0);assert.equal(list.facets.organizations.some(o=>o.id==='org-manager'),true);
});
test('graph traversal terminates on a cycle and marks a node/depth boundary explicitly',async()=>{
  const s=createSeedState(),e=s.entities[0];s.entities=[e,...Array.from({length:210},(_,i)=>({...e,id:'graph-'+String(i).padStart(3,'0')}))];s.relations=s.entities.slice(1).map(node=>({id:'r-'+node.id,fromId:e.id,toId:node.id,type:'supplies' as const,label:'Synthetic',source:'Synthetic'}));
  s.relations.push({id:'cycle',fromId:'graph-001',toId:e.id,type:'supplies',label:'Cycle',source:'Synthetic'});
  const graph=await query(s,'kind=relations&objectId='+e.id);assert.equal(graph.truncated,true);assert.equal(graph.nodes!.length,200);assert.ok(graph.relations!.length<=500);
});
test('export expected revision fails safely, and successful response declares its revision',async()=>{
  const s=createSeedState();await assert.rejects(query(s,'format=json&expectedRevision=0'),{code:'CONFLICT'});
  const result=await query(s,'expectedRevision='+s.revision);assert.equal(cityResponse(result,new URLSearchParams()).headers.get('X-Qala-Revision'),String(s.revision));
});
for(const p of ['limit=0','limit=101','kind=map&limit=201','kind=bad','geo=bad','q=x&q=y','bbox=1,2,0,3','bbox=0,0,1,91','format=csv&cursor=bad','unknown=1','workStatus=bad'])test('query rejects '+p,()=>assert.throws(()=>parseCityQuery(new URLSearchParams(p))));
