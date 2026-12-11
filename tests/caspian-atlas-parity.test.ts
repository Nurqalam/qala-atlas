import test from 'node:test';
import assert from 'node:assert/strict';
import { OrthographicCamera, Vector3 } from 'three';
import {
  gableFaces, pickCanvasBuilding, pickSceneFeature, projectPoint, spatialIndex,
  syntheticDrawElevation, visibleSyntheticFeature, type SyntheticVisibility,
} from '../lib/aktau-scene-geometry.ts';
import {
  isSyntheticBuilding, projectSyntheticMap, syntheticBuildings, syntheticCoordinates, syntheticLayerKey,
  type SyntheticLayerKey, type SyntheticMapFeature,
} from '../lib/caspian-map.ts';
import type { MapPoint } from '../lib/aktau-types.ts';
import { createSeedState } from '../lib/seed.ts';
import type { FieldDefinition, SectionKey } from '../lib/contracts.ts';

const today = '2026-12-09T09:00:00Z';
const center: MapPoint = [-3220,0];
const size = { width: 1000, height: 700 };
const enabledLayers = new Set<SyntheticLayerKey>(['water','electric','lift','meter','stormwater']);
const visibility: SyntheticVisibility = { buildings:true, roads:true, areas:true, enabledLayers, engineeringDepth:'all' };

function fixture() {
  const state = createSeedState();
  state.entities = []; state.relations = [];
  const fields: FieldDefinition[] = [
    { key:'geo_longitude', label:'Долгота', type:'number', section:'technical' },
    { key:'geo_latitude', label:'Широта', type:'number', section:'technical' },
    { key:'geo_source_id', label:'Учебная геометрия', type:'text', section:'technical' },
    { key:'geo_synthetic_geometry', label:'Фигура', type:'text', section:'technical' },
    { key:'geo_dataset_kind', label:'Учебные данные', type:'text', section:'overview' },
    { key:'area', label:'Площадь', type:'number', section:'technical' },
  ];
  state.types = [{ id:'atlas', label:'Объект', plural:'Объекты', icon:'MapPin', color:'#14598e', fields, version:1, builtIn:false }];
  function add(id: string, position: MapPoint, geometry: object, parentId: string | null = null, floorArea?: number) {
    const [lon,lat] = syntheticCoordinates(position);
    state.entities.push({
      id, name:id, typeId:'atlas', description:'Вымышленные данные', address:'Каспий', parentId, status:'active',
      visibility:'staff', data:{
        geo_longitude:lon,geo_latitude:lat,geo_source_id:`synthetic:caspian-v028:${id}`,
        geo_synthetic_geometry:JSON.stringify({height:0,levels:null,...geometry}),geo_dataset_kind:'training',area:floorArea ?? 0,
      }, source:'Учебная схема', verified:false, updatedAt:today, version:1,
    });
  }
  const supply = (fromId: string, toId: string) => {
    state.relations.push({ id:fromId+':'+toId, fromId, toId, type:'supplies', label:'Разрешённая связь', source:'Учебная схема' });
  };
  const box = (x0:number,z0:number,x1:number,z1:number):MapPoint[] => [[x0,z0],[x1,z0],[x1,z1],[x0,z1],[x0,z0]];
  add('plot',center,{ kind:'plot',polygon:box(-3290,-60,-3150,60) });
  add('home',[-3185,0],{ kind:'house',polygon:box(-3205,-12,-3165,12),height:15,levels:5,roof:{kind:'gable',rise:3,axis:'x',color:'#376852'} },null,4800);
  add('lift',[-3175,4],{ kind:'lift',point:[-3175,4],floor:1,stops:5 },'home');
  add('meter',[-3190,-4],{ kind:'meter',point:[-3190,-4],floor:0,resource:'water' },'home');
  add('water-start',[-3280,0],{ kind:'node',point:[-3280,0],resource:'water' });
  add('water-end',[-3220,0],{ kind:'node',point:[-3220,0],resource:'water' });
  add('water',[-3250,0],{ kind:'network',path:[[-3280,0],[-3220,0]],elevation:-1.5,resource:'water' });
  supply('water-start','water'); supply('water','water-end');
  add('electric-start',[-3250,-45],{ kind:'node',point:[-3250,-45],resource:'electric' });
  add('electric-end',[-3250,45],{ kind:'node',point:[-3250,45],resource:'electric' });
  add('electric',[-3250,0],{ kind:'network',path:[[-3250,-45],[-3250,45]],resource:'electric' });
  supply('electric-start','electric'); supply('electric','electric-end');
  return state;
}
const all = () => true;
const entity = (features:SyntheticMapFeature[],id:string) => features.find(feature => feature.entityId===id)!;
test('training projection keeps point endpoints and building measurements separate from the crossing network', () => {
  const { features } = projectSyntheticMap(fixture(),all,today);
  const water = entity(features,'water'), electric = entity(features,'electric'), house = entity(features,'home');
  assert.ok(water.kind==='network' && 'path' in water && electric.kind==='network' && 'path' in electric);
  assert.deepEqual(water.endpointIds,['water-start','water-end']);
  assert.deepEqual(electric.endpointIds,['electric-start','electric-end']);
  assert.equal(water.length,60); assert.equal(electric.length,90);
  assert.equal(water.links.some(link=>link.entityId==='electric'),false);
  assert.ok(isSyntheticBuilding(house));
  assert.equal(house.height,15); assert.equal(house.levels,5); assert.equal(house.area,960); assert.equal(house.floorArea,4800);
  const faces = gableFaces(syntheticBuildings(features)[0],true);
  assert.equal(faces.filter(face=>face.roof).length,2);
  assert.deepEqual([...new Set(faces.flatMap(face=>face.vertices.map(vertex=>vertex.height)))].sort(),[12,15]);
});
test('scope with no access to a foreign endpoint excludes its entire segment, and a hidden relation emits no endpoint IDs', () => {
  const state = fixture();
  const { features } = projectSyntheticMap(state,(id)=>id!=='water-end',today);
  assert.equal(features.some(feature=>feature.entityId==='water'),false);
  assert.doesNotMatch(JSON.stringify(features),/water-end/u);
  const techOnly = projectSyntheticMap(state,(_id,section:SectionKey)=>section!=='relations',today).features;
  const water=entity(techOnly,'water');
  assert.ok(water.kind==='network' && 'path' in water);
  assert.equal(water.endpointIds,undefined);
  assert.equal(water.links.length,0);
  state.relations[1].toId='electric-end';
  assert.equal(projectSyntheticMap(state,all,today).features.some(feature=>feature.entityId==='water'),false);
});
test('assigned lift without a readable building remains one point and exposes no parent ID', () => {
  const { features } = projectSyntheticMap(fixture(),id=>id==='lift',today);
  assert.equal(features.length,1);
  const lift=features[0];
  assert.equal(lift.kind,'lift'); assert.equal(lift.links.length,0);
  assert.ok(!('insideId' in lift));
  assert.ok(!('floor' in lift));
  assert.equal(visibleSyntheticFeature(lift,visibility),true);
});
type Projection = (point: MapPoint,height: number) => MapPoint;
function renderProjection(kind:'canvas'|'webgl',mode:'2d'|'3d',yaw:number): Projection {
  const scale = 4;
  if (kind === 'canvas') return (point,height)=>projectPoint(point,height,{center,scale,yaw,mode},size);
  const orthographic = new OrthographicCamera(-size.width/scale/2,size.width/scale/2,size.height/scale/2,-size.height/scale/2,1,4000);
  const radius=1000;
  if (mode === '2d') {
    orthographic.position.set(center[0],radius,center[1]);
    orthographic.up.set(Math.sin(yaw),0,-Math.cos(yaw));
  } else {
    orthographic.position.set(center[0]+radius*Math.sin(yaw)*.76,.65*radius,center[1]+radius*Math.cos(yaw)*.76);
  }
  orthographic.lookAt(center[0],0,center[1]);orthographic.updateMatrixWorld();
  return (point,height)=>{
    const pos=new Vector3(point[0],height,point[1]).project(orthographic);
    return [(pos.x+1)*size.width/2,(1-pos.y)*size.height/2];
  };
}
for (const kind of ['canvas','webgl'] as const) for (const mode of ['2d','3d'] as const) {
  test(`physical IDs and layer picking agree with ${kind} ${mode} projection at yaw π`, () => {
    const {features}=projectSyntheticMap(fixture(),all,today);
    const project=renderProjection(kind,mode,Math.PI);
    const hit = (point:MapPoint,height:number,options=visibility,pickBuilding=()=>undefined) =>
      pickSceneFeature(project(point,height),features,options,mode,project,pickBuilding);
    const water = entity(features,'water');
    const waterHeight = syntheticDrawElevation(water,visibility,mode);
    assert.equal(hit([-3270,0],waterHeight)?.entityId,'water');
    assert.equal(hit([-3280,0],waterHeight)?.entityId,'water-start','Endpoint wins where the line starts');
    const withoutWater={ ...visibility, enabledLayers:new Set<SyntheticLayerKey>(['electric','meter','lift']) };
    assert.equal(hit([-3270,0],waterHeight,withoutWater)?.entityId,'plot');
    assert.equal(hit([-3250,0],waterHeight,withoutWater)?.entityId,'electric','Only the visible resource is selectable at the crossing');
    const interior = {...visibility,interior:{entityId:'home',floor:4}};
    const lift=entity(features,'lift');
    const liftHeight=syntheticDrawElevation(lift,interior,mode);
    assert.equal(hit([-3175,4],liftHeight,interior)?.entityId,'lift');
    assert.notEqual(hit([-3175,4],liftHeight,visibility)?.entityId,'lift');
    const home = syntheticBuildings(features)[0];
    const view = { center,scale:4,yaw:Math.PI,mode };
    const ground = mode==='2d'?0:home.height;
    const screen = project(home.center,ground);
    const selected=pickSceneFeature(screen,features,visibility,mode,project,()=>kind === 'canvas'
      ? pickCanvasBuilding(screen,view,size,spatialIndex([home]),30)
      : home);
    assert.equal(selected?.entityId,'home');
    assert.equal(syntheticLayerKey(entity(features,'meter')),'meter');
  });
}

