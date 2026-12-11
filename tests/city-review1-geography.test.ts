import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import { applyMutation } from '../lib/domain.ts';
import { authorizeMutation,filterWorkspace } from '../lib/workspace-policy.ts';
import { buildCityQuery,cityResponse } from '../lib/city-query.ts';
import type { FieldDefinition,Mutation,SectionKey,WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';

const now='2026-12-03T09:00:00Z',workspaceId='ws_'+'a'.repeat(32);
const owner:WorkspaceSession={workspaceId,ownerId:'owner',principalId:'owner',isOwner:true,email:'owner@synthetic.invalid',actor:'Owner',membership:null};
const member:WorkspaceSession={...owner,isOwner:false,principalId:'reader',membership:{id:'reader-access',principalId:'reader',workspaceId,email:'reader@synthetic.invalid',organizationId:'org-manager',role:'manager',entityIds:['building-18'],modules:['overview','technical'],validFrom:'2020-01-01',validTo:null,revokedAt:null,version:1,createdBy:'Owner'}};
const geo={geo_longitude:51.123456,geo_latitude:43.654321,geo_source_url:'https://synthetic.invalid/closed-source-url',geo_source_id:'VISIBLE-SYNTHETIC-SOURCE-ID'};
function setup(sections:Partial<Record<keyof typeof geo,SectionKey>>={}) {
  let state=createSeedState();
  const fields:FieldDefinition[]=Object.entries(geo).map(([key,value])=>({key,label:key,type:typeof value==='number'?'number':'text',section:sections[key as keyof typeof geo]||'technical'}));
  const mutate=(command:Mutation)=>{authorizeMutation(state,owner,command);state=applyMutation(state,command,owner.actor,now);};
  mutate({action:'type.create',definition:{id:'review1_geo',label:'Учебный геообъект',plural:'Учебные геообъекты',icon:'Box',color:'#123456',fields}});
  mutate({action:'entity.create',entity:{typeId:'review1_geo',name:'Учебный доступный объект',parentId:'building-18',description:'Проверка собственных синтетических полей',address:'',status:'active',visibility:'staff',source:'Учебный источник существования',data:{...geo}}});
  return{state,id:state.entities.at(-1)!.id};
}
const query=(state:WorkspaceState,params:Record<string,string>,session=member)=>buildCityQuery(state,session,new URLSearchParams(params),now);
async function assertHiddenGeography(state:WorkspaceState,id:string){
  const item=(await query(state,{kind:'object',objectId:id})).item!;assert.equal(item.coordinates,null);assert.equal(item.geoSource,null);
  assert.equal((await query(state,{kind:'map',typeId:'review1_geo'})).items.length,0);
  const summary=await query(state,{kind:'summary',typeId:'review1_geo',geo:'located'});assert.equal(summary.summary.locatedObjects,0);assert.equal(summary.summary.visibleObjects,0);
  assert.equal((await query(state,{kind:'objects',typeId:'review1_geo',geo:'missing'})).items.length,1);
  assert.equal((await query(state,{kind:'map',typeId:'review1_geo',bbox:'51,43,52,44'})).items.length,0);
  const params=new URLSearchParams({format:'csv',typeId:'review1_geo'}),csv=await cityResponse(await buildCityQuery(state,member,params,now),params).text();
  for(const marker of ['51.123456','43.654321',geo.geo_source_url,geo.geo_source_id])assert.equal(csv.includes(marker),false,marker);
}
for(const section of ['finance','documents'] as const)for(const component of ['geo_longitude','geo_latitude','source'] as const)test(`C23-1 actual ${section} field ${component} cannot escape through geography projections`,async()=>{
  const keys=component==='source'?['geo_source_url','geo_source_id'] as const:[component];
  const {state,id}=setup(Object.fromEntries(keys.map(key=>[key,section])));
  const projected=filterWorkspace(state,member).entities.find(e=>e.id===id)!;
  for(const key of keys)assert.equal(projected.data[key],undefined);
  await assertHiddenGeography(state,id);
});
test('C23-1 normal registered readable coordinates and source remain usable with technical access',async()=>{
  const{state,id}=setup();assert.deepEqual((await query(state,{kind:'object',objectId:id})).item!.coordinates,[51.123456,43.654321]);assert.equal((await query(state,{kind:'map',typeId:'review1_geo'})).items.length,1);
  const withoutTechnical={...member,membership:{...member.membership!,modules:['overview' as const]}};assert.equal((await query(state,{kind:'object',objectId:id},withoutTechnical)).item!.coordinates,null);
});
test('C23-1 source fallback reads only its own authorized field and never serializes the other source',async()=>{
  const{state,id}=setup({geo_source_url:'documents'}),item=(await query(state,{kind:'object',objectId:id})).item!;
  assert.deepEqual(item.coordinates,[51.123456,43.654321]);assert.equal(item.geoSource,geo.geo_source_id);assert.equal(JSON.stringify(item).includes(geo.geo_source_url),false);
  const other=setup({geo_source_id:'documents'}),otherItem=(await query(other.state,{kind:'object',objectId:other.id})).item!;assert.equal(otherItem.geoSource,geo.geo_source_url);assert.equal(JSON.stringify(otherItem).includes(geo.geo_source_id),false);
  other.state.entities.at(-1)!.data.geo_source_url='';await assertHiddenGeography(other.state,other.id);
});
for(const corruption of ['missing-type','missing-lon','duplicate-lat','missing-sources'] as const)test(`C23-1 ${corruption} schema fails closed without a raw-field fallback`,async()=>{
  const{state,id}=setup(),type=state.types.find(t=>t.id==='review1_geo')!;
  if(corruption==='missing-type')state.types=state.types.filter(t=>t!==type);
  if(corruption==='missing-lon')type.fields=type.fields.filter(f=>f.key!=='geo_longitude');
  if(corruption==='duplicate-lat')type.fields.push({...type.fields.find(f=>f.key==='geo_latitude')!});
  if(corruption==='missing-sources')type.fields=type.fields.filter(f=>!f.key.startsWith('geo_source_'));
  await assertHiddenGeography(state,id);
});
