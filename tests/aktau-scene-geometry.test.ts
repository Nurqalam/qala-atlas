import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { AktauBuilding, AktauDataset, MapPolygon } from '../lib/aktau-types.ts';
import { buildingHeight, fitBounds, groundAt, pickCanvasBuilding, pointInPolygon, projectPoint, spatialIndex, triangleOwner, visibleBounds } from '../lib/aktau-scene-geometry.ts';

const courtyard:MapPolygon = [[[0,0],[100,0],[100,100],[0,100],[0,0]],[[20,20],[20,80],[80,80],[80,20],[20,20]]];
test('courtyard holes are not building hit targets',()=>{
 assert.equal(pointInPolygon([10,10],courtyard),true);
 assert.equal(pointInPolygon([50,50],courtyard),false);
 assert.equal(pointInPolygon([110,50],courtyard),false);
 assert.equal(pointInPolygon([0,50],courtyard),true);
});
test('map projection and inverse preserve georeferenced coordinates through rotation',()=>{
 const size={width:900,height:600};
 for(const mode of ['2d','3d'] as const)for(const yaw of [0,.78,-1.9]){
  const view={center:[12000,-3000] as [number,number],scale:.14,yaw,mode};const source:[number,number]=[10432,-2214];const screen=projectPoint(source,0,view,size);const returned=groundAt(screen,view,size);
  assert.ok(Math.abs(source[0]-returned[0])<1e-7);assert.ok(Math.abs(source[1]-returned[1])<1e-7);
 }
});
test('switching assumed volumes off preserves measured and level-derived heights',()=>{
 for(const heightSource of ['height','levels','assumed'] as const){const b={height:18,heightSource} as AktauBuilding;assert.equal(buildingHeight(b,true),18);assert.equal(buildingHeight(b,false),heightSource==='assumed'?.6:18)}
});
test('spatial tiles include wide crossing buildings once and exclude unrelated objects',()=>{
 const a={id:'crossing',bounds:[-100,-100,900,900] as [number,number,number,number]},b={id:'outside',bounds:[3000,3000,3010,3010] as [number,number,number,number]};
 const index=spatialIndex([a,b],400);assert.deepEqual(index.query([750,750,850,850]).map(v=>v.id),['crossing']);assert.deepEqual(index.query([-200,-200,1000,1000]).map(v=>v.id),['crossing']);assert.equal(index.query([2000,2000,2500,2500]).length,0);
});
test('large polygons and a city-wide query do not disappear under grid bounds',()=>{
 const index=spatialIndex([{id:'wide',bounds:[-50000,-50000,50000,50000] as [number,number,number,number]},{id:'small',bounds:[0,0,10,10] as [number,number,number,number]}],100);
 assert.deepEqual(index.query([-100000,-100000,100000,100000]).map(v=>v.id),['wide','small']);assert.equal(index.query([30000,30000,30100,30100])[0].id,'wide');
});
test('merged mesh triangle boundaries resolve the correct original building',()=>{
 const ranges=[{id:'way/1',end:12},{id:'relation/2',end:48}];assert.equal(triangleOwner(ranges,0),'way/1');assert.equal(triangleOwner(ranges,11),'way/1');assert.equal(triangleOwner(ranges,12),'relation/2');assert.equal(triangleOwner(ranges,47),'relation/2');assert.equal(triangleOwner(ranges,48),null);assert.equal(triangleOwner(ranges,-1),null);
});
test('empty and invalid source geometry cannot block spatial indexing',()=>{
 const invalid = [Infinity, Infinity, -Infinity, -Infinity] as [number,number,number,number];
 const index=spatialIndex([{id:'empty',bounds:invalid},{id:'valid',bounds:[0,0,10,10] as [number,number,number,number]}]);
 assert.deepEqual(index.query([-10,-10,20,20]).map(item=>item.id),['valid']);assert.deepEqual(index.query(invalid),[]);
 assert.throws(()=>spatialIndex([],0),RangeError);
});
test('fit and viewport retain the requested city coverage in both modes',()=>{
 const bounds:[number,number,number,number]=[-1200,-3000,6000,8000],size={width:1000,height:700};for(const mode of ['2d','3d'] as const){const view=fitBounds(bounds,size,mode);const visible=visibleBounds(view,size,0);assert.ok(visible[0]<=bounds[0]&&visible[1]<=bounds[1]&&visible[2]>=bounds[2]&&visible[3]>=bounds[3]);}
});
test('canvas picking leaves large courtyard openings empty instead of using centre proximity',()=>{
 const building={id:'courtyard',polygons:[courtyard],bounds:[0,0,100,100],center:[50,50],height:9,heightSource:'assumed'} as AktauBuilding;
 const index=spatialIndex([building]),size={width:800,height:600},view=fitBounds([-50,-50,150,150],size,'3d');
 assert.equal(pickCanvasBuilding(projectPoint([50,50],9,view,size),view,size,index,9),undefined);
 assert.equal(pickCanvasBuilding(projectPoint([10,10],9,view,size),view,size,index,9)?.id,'courtyard');
});
test('actual Aktau roof points resolve their stable source IDs in both modes and after rotation',()=>{
 const data=JSON.parse(readFileSync(new URL('../public/data/aktau/city.json',import.meta.url),'utf8')) as AktauDataset;
 const index=spatialIndex(data.buildings),size={width:1000,height:650};
 const ids=['overture:02223f17-15c5-4545-a011-6e2b22cda189','overture:02b20cc7-2d33-4c65-abbd-133e988d66ae','overture:04264a1d-d31c-4bfb-b466-5a43d8ca0dae'];
 for(const id of ids){const building=data.buildings.find(item=>item.id===id);assert.ok(building,`Expected source feature ${id}`);
  for(const mode of ['2d','3d'] as const)for(const yaw of [0,.78])for(const estimated of [true,false]){
   const view=fitBounds([building.bounds[0]-220,building.bounds[1]-220,building.bounds[2]+220,building.bounds[3]+220],size,mode);view.yaw=yaw;
   const screen=projectPoint(building.center,mode==='3d'?buildingHeight(building,estimated):0,view,size);
   assert.equal(pickCanvasBuilding(screen,view,size,index,100,estimated)?.id,id,`${id}, mode=${mode}, yaw=${yaw}, estimated=${estimated}`);
  }
 }
});
