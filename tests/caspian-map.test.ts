import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import type { Entity,FieldDefinition } from '../lib/contracts.ts';
import type { AktauDataset,MapPoint } from '../lib/aktau-types.ts';
import { projectSyntheticMap,syntheticArea,syntheticBuildings,syntheticCoordinates,syntheticSceneDataset,type SyntheticMapKind } from '../lib/caspian-map.ts';
import { fitBounds,pickCanvasBuilding,pickSceneFeature,projectPoint,spatialIndex } from '../lib/aktau-scene-geometry.ts';
import { formatAktauRoute,parseAktauRoute } from '../lib/house-passport-route.ts';
const now='2026-12-08T10:00:00Z';
function setup() {
  const state=createSeedState();state.entities=[];state.relations=[];
  const fields:FieldDefinition[]=[{key:'geo_longitude',label:'Долгота',type:'number',section:'technical'},{key:'geo_latitude',label:'Широта',type:'number',section:'technical'},{key:'geo_source_id',label:'Происхождение',type:'text',section:'technical'},{key:'geo_synthetic_geometry',label:'Контур',type:'text',section:'technical'}];
  state.types=[{id:'synthetic-test',label:'Учебный объект',plural:'Учебные объекты',icon:'Building2',color:'#886622',fields,version:1,builtIn:false}];
  function add(id:string,kind:SyntheticMapKind='house',x=-3221,z=0,width=46,depth=24) {
    const polygon:MapPoint[]=[[x-width/2,z-depth/2],[x+width/2,z-depth/2],[x+width/2,z+depth/2],[x-width/2,z+depth/2],[x-width/2,z-depth/2]],coords=syntheticCoordinates([x,z]);
    const entity:Entity={id,typeId:'synthetic-test',name:'УЧЕБНЫЙ '+id,parentId:null,description:'Вымышленные данные',address:'Условный Каспий',status:'active',visibility:'staff',data:{geo_longitude:coords[0],geo_latitude:coords[1],geo_source_id:`synthetic:caspian-v028:${id}`,geo_synthetic_geometry:JSON.stringify({kind,polygon,height:kind==='house'?27:kind==='office'?12:0,levels:kind==='house'?9:null})},source:'Синтетический набор',verified:false,updatedAt:now,version:1};state.entities.push(entity);return entity;
  }
  return {state,fields,add};
}
const all=()=>true;
test('C28 authorized seven principal footprints and six plots preserve IDs, projected heights and calculated areas',()=>{
  const {state,add}=setup();const kinds:SyntheticMapKind[]=['house','house','house','house','shop','office','utility'];
  kinds.forEach((kind,i)=>{add('principal-'+i,kind,-3350+i*40,0);if(i<6)add('plot-'+i,'plot',-3350+i*40,0,60,50);});
  const output=projectSyntheticMap(state,all);assert.equal(output.features.length,13);assert.equal(output.features.filter(f=>f.kind==='house').length,4);assert.equal(output.features.find(f=>f.kind==='office')!.height,12);
  for(const feature of output.features){assert.equal(feature.id,`synthetic:caspian-v028:${feature.entityId}`);assert.equal(feature.area,feature.kind==='plot'?3000:1104);assert.deepEqual(feature.coordinates,syntheticCoordinates(feature.center));}
});
test('C28 private names, geometry and counts are projected only after both object and field authorization',()=>{
  const {state,add}=setup();add('mine');add('FOREIGN_SENTINEL','office',-3200,140);
  const output=projectSyntheticMap(state,(id,section)=>id==='mine'&&['overview','technical'].includes(section));assert.equal(output.features.length,1);assert.equal(JSON.stringify(output).includes('FOREIGN_SENTINEL'),false);
  assert.equal(projectSyntheticMap(state,(_id,section)=>section==='overview').features.length,0);
});
test('C28 geometry moved to an unreadable registered section cannot escape through the map',()=>{
  const {state,add,fields}=setup();add('mine');fields.find(f=>f.key==='geo_synthetic_geometry')!.section='finance';
  assert.equal(projectSyntheticMap(state,(_id,section)=>section!=='finance').features.length,0);
});
for(const key of ['geo_synthetic_geometry','geo_source_id','geo_longitude','geo_latitude'])test(`C28 unregistered or duplicate ${key} fails closed`,()=>{
  const {state,add,fields}=setup();add('mine');const original=fields.find(f=>f.key===key)!;state.types[0].fields=fields.filter(f=>f!==original);assert.equal(projectSyntheticMap(state,all).features.length,0);state.types[0].fields=[...fields,{...original}];assert.equal(projectSyntheticMap(state,all).features.length,0);
});
test('C28 malformed geometry, source mismatch and coordinates inconsistent with contour fail closed',()=>{
  for(const corruption of ['open-ring','bad-source','coordinate','level','json']){const {state,add}=setup(),entity=add('mine'),geometry=JSON.parse(String(entity.data.geo_synthetic_geometry));if(corruption==='open-ring'){geometry.polygon.pop();entity.data.geo_synthetic_geometry=JSON.stringify(geometry);}if(corruption==='bad-source')entity.data.geo_source_id='overture:pretend';if(corruption==='coordinate')entity.data.geo_latitude=44;if(corruption==='level'){geometry.levels=3.5;entity.data.geo_synthetic_geometry=JSON.stringify(geometry);}if(corruption==='json')entity.data.geo_synthetic_geometry='{';assert.equal(projectSyntheticMap(state,all).features.length,0,corruption);}
});
test('C28 transient rendering preserves public dataset bytes, object identity and real city statistics',()=>{
  const {state,add}=setup();add('office','office');const dataset={schemaVersion:1,manifest:{statistics:{buildings:2,height:1,levels:1,assumed:0}},buildings:[],areas:[],roads:[],labels:[],bounds:[-4000,-1000,4000,1000],initialBounds:[-4000,-1000,4000,1000],boundary:[]} as unknown as AktauDataset;
  const before=JSON.stringify(dataset),rendered=syntheticSceneDataset(dataset,projectSyntheticMap(state,all).features);assert.equal(JSON.stringify(dataset),before);assert.equal(rendered.manifest,dataset.manifest);assert.equal(rendered.buildings[0].syntheticKind,'office');assert.equal(rendered.buildings[0].heightSource,'assumed');assert.equal(rendered.buildings[0].sourceUrl,'');assert.equal(syntheticSceneDataset(dataset,[]),dataset);
});
test('C28 synthetic feature and working record IDs round-trip in existing scoped map deep links',()=>{
  const {state,add}=setup();add('CS28-OFFICE','office');const feature=projectSyntheticMap(state,all).features[0],workspaceId='ws_'+'a'.repeat(32);
  const route={view:'city' as const,featureId:feature.id,location:{nodeId:'passport'},workspaceId,membershipId:'member-office',city:{tab:'objects' as const,objectId:feature.entityId}};
  const parsed=parseAktauRoute(formatAktauRoute(route));assert.equal(parsed?.featureId,feature.id);assert.equal(parsed?.city?.objectId,'CS28-OFFICE');assert.equal(parsed?.workspaceId,workspaceId);assert.equal(parsed?.membershipId,'member-office');
});
for(const mode of ['2d','3d'] as const)test(`C28 ${mode} CPU fallback selects a building before its enclosing plot`,()=>{
  const {state,add}=setup();add('plot','plot',-3221,0,80,60);add('house');
  const features=projectSyntheticMap(state,all).features;
  const buildings=syntheticBuildings(features),size={width:900,height:650},view=fitBounds([-3400,-150,-3050,150],size,mode),house=buildings.find(b=>b.entityId==='house')!;
  const screen=projectPoint(house.center,mode==='3d'?house.height:0,view,size);
  const visibility={buildings:true,areas:true,roads:true,enabledLayers:new Set<never>(),engineeringDepth:'all' as const};
  assert.equal(pickSceneFeature(screen,features,visibility,mode,(point,height)=>projectPoint(point,height,view,size),
    ()=>pickCanvasBuilding(screen,view,size,spatialIndex(buildings),36))?.entityId,'house');
  const plot=features.find(feature=>feature.kind==='plot');
  assert.ok(plot && 'polygon' in plot);assert.equal(syntheticArea(plot.polygon),4800);
  assert.equal(buildings.length,1,'The plot does not masquerade as a building');
});
