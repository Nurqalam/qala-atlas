import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createCaspianState, CASPIAN_BOUNDS, CASPIAN_CENTER } from '../lib/caspian-seed.ts';
import { projectSyntheticMap, syntheticCoordinates } from '../lib/caspian-map.ts';
import { boundsIntersect, pointInPolygon, pointInRing } from '../lib/aktau-scene-geometry.ts';

const root=fileURLToPath(new URL('../',import.meta.url));
const principalKeys=['H1','H2','H3','H4','SHOP','OFFICE','UTILITY'];
const expected=[[-100,-95,46,24,27], [80,-95,60,22,18], [-100,65,42,30,36], [80,65,52,20,15], [120,140,30,22,7], [-35,150,44,26,12], [-175,140,20,18,5]];
const epsilon=1e-7;
function cross(a,b,c){return (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);}
function segments(a,b,c,d){
  const on=(p,q,r)=>Math.abs(cross(p,q,r))<epsilon&&r[0]>=Math.min(p[0],q[0])-epsilon&&r[0]<=Math.max(p[0],q[0])+epsilon&&r[1]>=Math.min(p[1],q[1])-epsilon&&r[1]<=Math.max(p[1],q[1])+epsilon;
  return cross(a,b,c)*cross(a,b,d)<-epsilon&&cross(c,d,a)*cross(c,d,b)<-epsilon||on(a,b,c)||on(a,b,d)||on(c,d,a)||on(c,d,b);
}
function edges(points){return points.slice(1).map((point,index)=>[points[index],point]);}
function simpleRing(points){const lines=edges(points);return !lines.some(([a,b],i)=>lines.some(([c,d],j)=>j>i+1&&!(i===0&&j===lines.length-1)&&segments(a,b,c,d)));}
function pointSegmentDistance(point,a,b){const dx=b[0]-a[0],dz=b[1]-a[1],t=Math.max(0,Math.min(1,((point[0]-a[0])*dx+(point[1]-a[1])*dz)/(dx*dx+dz*dz||1)));return Math.hypot(point[0]-a[0]-t*dx,point[1]-a[1]-t*dz);}
function segmentDistance(a,b,c,d){return segments(a,b,c,d)?0:Math.min(pointSegmentDistance(a,c,d),pointSegmentDistance(b,c,d),pointSegmentDistance(c,a,b),pointSegmentDistance(d,a,b));}
function polygonIntersects(ring,polygon){
  return ring.some(point=>pointInPolygon(point,polygon))||polygon[0].some(point=>pointInRing(point,ring))||edges(ring).some(([a,b])=>polygon.some(other=>edges(other).some(([c,d])=>segments(a,b,c,d))));
}
function ringInWater(points,water,closed){
  const polygon=water.find(polygon=>points.every(point=>pointInPolygon(point,polygon)));
  return !!polygon&&!edges(points).some(([a,b])=>polygon.some(ring=>edges(ring).some(([c,d])=>segments(a,b,c,d))))&&(!closed||!polygon.slice(1).some(hole=>hole.some(point=>pointInRing(point,points))));
}
export function proveCaspianGeometry(state,dataset) {
  const projected=projectSyntheticMap(state,()=>true),features=projected.features,byId=new Map(features.map(feature=>[feature.entityId,feature]));
  const checks=[],check=(name,pass,details={})=>checks.push({name,status:pass?'PASS':'FAIL',...details});
  const waterArea=dataset.areas.find(area=>area.kind==='water'&&/Каспий/i.test(area.name||''))||dataset.areas.find(area=>area.kind==='water'&&area.polygons.some(poly=>pointInPolygon(CASPIAN_CENTER,poly)));
  if(!waterArea)throw new Error('Caspian water polygon absent from immutable city source');
  const district=[[CASPIAN_BOUNDS[0],CASPIAN_BOUNDS[1]],[CASPIAN_BOUNDS[2],CASPIAN_BOUNDS[1]],[CASPIAN_BOUNDS[2],CASPIAN_BOUNDS[3]],[CASPIAN_BOUNDS[0],CASPIAN_BOUNDS[3]],[CASPIAN_BOUNDS[0],CASPIAN_BOUNDS[1]]];
  const insideDistrict=p=>p[0]>=CASPIAN_BOUNDS[0]&&p[0]<=CASPIAN_BOUNDS[2]&&p[1]>=CASPIAN_BOUNDS[1]&&p[1]<=CASPIAN_BOUNDS[3];
  const realOverlaps=ring=>dataset.buildings.filter(building=>boundsIntersect([Math.min(...ring.map(p=>p[0])),Math.min(...ring.map(p=>p[1])),Math.max(...ring.map(p=>p[0])),Math.max(...ring.map(p=>p[1]))],building.bounds)&&building.polygons.some(polygon=>polygonIntersects(ring,polygon))).map(building=>building.id);
  check('all registered stored geometries accepted by normal field guards',features.length===state.entities.filter(entity=>typeof entity.data.geo_synthetic_geometry==='string').length,{rawCount:state.entities.filter(entity=>typeof entity.data.geo_synthetic_geometry==='string').length,projectedCount:features.length});
  check('district rectangle inside actual Caspian water polygon',ringInWater(district,waterArea.polygons,true),{waterFeatureId:waterArea.id});
  check('district rectangle inside initial map bounds',district.every(p=>p[0]>=dataset.initialBounds[0]&&p[0]<=dataset.initialBounds[2]&&p[1]>=dataset.initialBounds[1]&&p[1]<=dataset.initialBounds[3]));
  const districtOverlap=realOverlaps(district);check('district rectangle has no real building overlap',districtOverlap.length===0,{realBuildingOverlaps:districtOverlap});
  check('exact seven principal buildings and four residential houses',principalKeys.every(key=>byId.has('CS28-'+key))&&features.filter(feature=>['house','shop','office','utility'].includes(feature.kind)).length===7&&features.filter(feature=>feature.kind==='house').length===4);
  check('exact six independent plots',features.filter(feature=>feature.kind==='plot').length===6);
  const records=[];
  for(const feature of features){
    const vertices=feature.polygon||feature.path,overlaps=feature.polygon?realOverlaps(feature.polygon):[];
    const coordinates=syntheticCoordinates(feature.center),entity=state.entities.find(entity=>entity.id===feature.entityId);
    const result={entityId:feature.entityId,geometryId:feature.id,kind:feature.kind,centerLocal:feature.center,coordinates:feature.coordinates,boundsLocal:feature.bounds,areaSquareMetres:feature.area,heightMetres:feature.height,levels:feature.levels,insideDistrict:vertices.every(insideDistrict),insideWater:ringInWater(vertices,waterArea.polygons,!!feature.polygon),simpleContour:!feature.polygon||simpleRing(feature.polygon),realBuildingOverlaps:overlaps,coordinateDifference:coordinates.map((value,index)=>Math.abs(value-feature.coordinates[index])),declaredArea:entity?.data.landArea??null};
    records.push(result);
    check(feature.entityId+' contained and georeferenced',result.insideDistrict&&result.insideWater&&result.simpleContour&&!overlaps.length&&result.coordinateDifference.every(value=>value<1e-8),{entityId:feature.entityId});
    if(feature.kind==='plot')check(feature.entityId+' area equals stored contour',typeof entity.data.landArea==='number'&&Math.abs(entity.data.landArea-feature.area)<1e-6,{entityId:feature.entityId,stored:entity.data.landArea,calculated:feature.area});
  }
  for(const [index,key] of principalKeys.entries()){
    const feature=byId.get('CS28-'+key),[x,z,width,depth,height]=expected[index];
    check('pinned footprint '+key,!!feature&&Math.abs(feature.center[0]-CASPIAN_CENTER[0]-x)<epsilon&&Math.abs(feature.center[1]-z)<epsilon&&Math.abs(feature.bounds[2]-feature.bounds[0]-width)<epsilon&&Math.abs(feature.bounds[3]-feature.bounds[1]-depth)<epsilon&&feature.height===height);
    if(key!=='UTILITY'){
      const plot=byId.get('CS28-PLOT-'+key);
      check('own plot contains '+key,!!plot&&feature.polygon.every(point=>pointInRing(point,plot.polygon)));
    }
  }
  const plots=features.filter(feature=>feature.kind==='plot'),principals=features.filter(feature=>['house','shop','office','utility'].includes(feature.kind));
  for(const [name,list] of [['principal footprints',principals],['independent parcels',plots]]){
    const pairs=[];for(let i=0;i<list.length;i++)for(let j=i+1;j<list.length;j++)if(polygonIntersects(list[i].polygon,[list[j].polygon]))pairs.push([list[i].entityId,list[j].entityId]);
    check(name+' do not overlap each other',pairs.length===0,{overlaps:pairs});
  }
  const commonRoutes=features.filter(feature=>feature.path),routeIntersections=[];
  for(const route of commonRoutes)for(const plot of plots)if(route.path.some(point=>pointInRing(point,plot.polygon))||edges(route.path).some(([a,b])=>edges(plot.polygon).some(([c,d])=>segmentDistance(a,b,c,d)<=(route.kind==='network'?.9:4))))routeIntersections.push({route:route.entityId,plot:plot.entityId});
  check('common through routes and utility corridors stay outside private parcels',routeIntersections.length===0,{intersections:routeIntersections});
  const officePlot=byId.get('CS28-PLOT-OFFICE'),officeCrossings=[];
  for(const feature of features){if(['CS28-OFFICE','CS28-PLOT-OFFICE'].includes(feature.entityId)||feature.entityId.startsWith('NET-OFFICE'))continue;if(feature.polygon&&polygonIntersects(feature.polygon,[officePlot.polygon]))officeCrossings.push(feature.entityId);}
  check('reserved office parcel is clear of foreign final geometry',officeCrossings.length===0,{intersections:officeCrossings});
  return {format:'qala-caspian-final-geometry-v1',status:checks.every(check=>check.status==='PASS')?'PASS':'FAIL',dataRevision:state.revision,datasetId:dataset.manifest.datasetId,districtBoundsLocal:CASPIAN_BOUNDS,districtCoordinates:district.map(syntheticCoordinates),waterFeatureId:waterArea.id,statisticsUnchanged:dataset.manifest.statistics,checks,records,limitations:['Synthetic planning geometry only; no real island, property title, survey or utility certification.','Common route clearance includes the displayed8m road ribbon and1.8m network symbol. Utility inlet rectangles inside their own parcels are intentional own equipment.']};
}
function retainedState(directory){
  const db=new DatabaseSync(path.join(path.resolve(directory),'application.sqlite'),{readOnly:true});
  try{db.exec('BEGIN');const installation=db.prepare('SELECT workspace_id FROM qala_installation WHERE id=1').get();if(!installation)throw new Error('No prepared installation');const workspaceId=installation.workspace_id,header=db.prepare('SELECT revision FROM workspaces WHERE id=?').get(workspaceId),types=db.prepare('SELECT payload FROM object_types WHERE workspace_id=?').all(workspaceId).map(row=>JSON.parse(row.payload)),entities=db.prepare('SELECT payload FROM entities WHERE workspace_id=?').all(workspaceId).map(row=>JSON.parse(row.payload));db.exec('COMMIT');return {revision:header.revision,types,entities};}finally{db.close();}
}
async function main(){
  const args=process.argv.slice(2),options={};for(let i=0;i<args.length;i+=2){if(!['--data','--out'].includes(args[i])||!args[i+1]||options[args[i]])throw new Error('Use [--data private-profile] [--out proof.json]');options[args[i]]=args[i+1];}
  const source=path.join(root,'public/data/aktau/city.json'),bytes=fs.readFileSync(source),dataset=JSON.parse(bytes),state=options['--data']?retainedState(options['--data']):createCaspianState('2026-12-08T10:00:00Z'),proof=proveCaspianGeometry(state,dataset);
  proof.source={path:'public/data/aktau/city.json',bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};proof.stateSource=options['--data']?'retained read-only SQLite snapshot':'source fixture';proof.generatedAt=new Date().toISOString();
  if(options['--out']){const filename=path.resolve(options['--out']);fs.mkdirSync(path.dirname(filename),{recursive:true});fs.writeFileSync(filename,JSON.stringify(proof,null,2)+'\n');}
  console.log(JSON.stringify({status:proof.status,checks:proof.checks.length,failed:proof.checks.filter(check=>check.status!=='PASS'),geometries:proof.records.length,source:proof.source,stateSource:proof.stateSource}));if(proof.status!=='PASS')process.exitCode=1;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();
