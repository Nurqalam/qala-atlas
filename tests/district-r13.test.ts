import assert from 'node:assert/strict';
import test from 'node:test';
import type { MapPoint } from '../lib/aktau-types.ts';
import type { SyntheticMapFeature } from '../lib/caspian-map.ts';
import { projectPoint } from '../lib/aktau-scene-geometry.ts';
import { illustrations } from '../components/district-r13.ts';
import { placeDistrictSigns } from '../components/labels-r13.ts';

const rect=(id:string,x:number,z:number,w:number,d:number,height:number,levels:number,kind:'house'|'shop'|'office'|'utility'='house'):SyntheticMapFeature=>{
  const l=x-w/2,r=x+w/2,t=z-d/2,b=z+d/2;
  return {id,entityId:id,kind,name:'Дом '+id+' · учебный',address:'Учебный район',description:'',center:[x,z],
    bounds:[l,t,r,b],coordinates:[0,0],height,levels,area:w*d,updatedAt:'',datasetKind:'training',links:[],
    polygon:[[l,t],[r,t],[r,b],[l,b],[l,t]]};
};
const buildings=[
  rect('Т-1',-100,-95,46,24,27,9),rect('Т-2',80,-95,60,22,18,6),
  rect('Т-3',-100,65,42,30,36,12),rect('Т-4',80,65,52,20,15,5),
  rect('Т-У1',-175,140,20,18,5,1,'utility'),rect('Т-Ю1',-35,150,44,26,12,3,'office'),
  rect('Т-М1',120,140,30,22,7,2,'shop'),
];
for(const mode of ['2d','3d'] as const)test('R13 '+mode+' labels leave roofs clickable, avoid neighbours and retain thematic text',()=>{
  const size={width:1030,height:655};
  const view={mode,yaw:mode==='2d'?0:.29,scale:mode==='2d'?1.3:1.55,center:[0,0] as MapPoint};
  const project=(p:MapPoint,y:number)=>projectPoint(p,y,view,size);
  const features=new Map(buildings.map(f=>[f.id,f]));
  const markers=new Map(buildings.map(f=>[f.id,{name:f.name,geometryTarget:true,badge:f.id==='Т-1'?'9 этажей':undefined}]));
  const source=buildings.map(f=>({id:f.id,x:project(f.center,0)[0],y:project(f.center,0)[1],label:true}));
  const signs=placeDistrictSigns(source,markers,features,project,size.width,size.height,true,'Т-1');
  assert.equal(signs.length,7);
  assert.equal(signs[0].caption,'Т-1 · 9 этажей');
  assert.equal(markers.get('Т-1')?.name,'Дом Т-1 · учебный');
  for(const [i,p] of signs.entries()){
    const f=features.get(p.id)!;
    assert.ok('polygon' in f);
    const hull=[...f.polygon.map(v=>project(v,0)),...f.polygon.map(v=>project(v,f.height))];
    const X=hull.map(v=>v[0]),Y=hull.map(v=>v[1]),half=p.signWidth!/2;
    assert.ok(p.y+13<Math.min(...Y)||p.y-13>Math.max(...Y)||p.x+half<Math.min(...X)||p.x-half>Math.max(...X));
    for(const q of signs.slice(i+1))assert.ok(Math.abs(q.x-p.x)>=half+q.signWidth!/2||Math.abs(q.y-p.y)>=26);
  }
});
test('R13 illustration cache follows authorized geometry, roof axis and height changes',()=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'document');
  const c=new Proxy({}, {get:()=>()=>undefined});
  Object.defineProperty(globalThis,'document',{configurable:true,value:{createElement:()=>({getContext:()=>c})}});
  try{
    const home=buildings[3];
    assert.ok(home.kind==='house');
    const pitched={...home,roof:{kind:'gable' as const,color:'#376852',rise:4,axis:'x' as const}};
    const faces=illustrations(pitched);
    assert.equal(faces.filter(f=>f.layer==='wall').length,4);
    assert.equal(faces.filter(f=>f.layer==='roof').length,2);
    assert.ok(faces.every(f=>f.owner===pitched));
    assert.ok(faces.filter(f=>f.layer==='wall').every(f=>f.a[1]===11));
    assert.ok(faces.filter(f=>f.layer==='roof').every(f=>f.c[1]>15&&f.c[2]===home.center[1]));
    assert.equal(illustrations(pitched),faces);
    assert.notEqual(illustrations(home),faces);
    assert.equal(illustrations(home).filter(f=>f.layer==='roof').length,1);
    const triangular={...home,polygon:home.polygon.filter((_,i)=>i!==1)};
    assert.deepEqual(illustrations(triangular),[]);
  }finally{
    if(previous)Object.defineProperty(globalThis,'document',previous);
    else Reflect.deleteProperty(globalThis,'document');
  }
});
test('R13 a narrow map keeps all seven IDs reachable without overlapping the zoom tools',()=>{
  for(const width of [315,335,360,375,390])for(const mode of ['2d','3d'] as const){
    const size={width,height:500},yaw=mode==='2d'?0:.29;
    const scale=(width-88)/(458*Math.cos(yaw)+418*Math.sin(yaw));
    const project=(p:MapPoint,y:number)=>projectPoint(p,y,{mode,yaw,scale,center:[0,0]},size);
    const features=new Map(buildings.map(f=>[f.id,f]));
    const markers=new Map(buildings.map(f=>[f.id,{name:f.name,geometryTarget:true}]));
    const source=buildings.map(f=>({id:f.id,x:project(f.center,0)[0],y:project(f.center,0)[1],label:true}));
    const signs=placeDistrictSigns(source,markers,features,project,width,size.height,true,null);
    assert.equal(signs.length,7,mode+' at '+width);
    for(const s of signs){
      assert.equal(s.caption,s.id);
      assert.ok(s.x+s.signWidth!/2<width-62||s.y+14<245);
    }
  }
});
