import type { SyntheticMapFeature } from '@/lib/caspian-map';
import type { Project } from './district-r13';

type Target = {id:string; x:number; y:number; label:boolean; caption?:string; capWidth?:number; edge?:boolean; signWidth?:number};
type Marker = {name:string; geometryTarget?:boolean; badge?:string};
type Box = [number,number,number,number];
function touch(a:Box,b:Box) { return a[0]<b[2]&&a[2]>b[0]&&a[1]<b[3]&&a[3]>b[1]; }
const extent=(points:number[][]):Box=>[Math.min(...points.map(p=>p[0])),Math.min(...points.map(p=>p[1])),Math.max(...points.map(p=>p[0])),Math.max(...points.map(p=>p[1]))];

/** Layout only the teaching labels. Both the marker and the geometry retain
 * the same target ID. Never place a badge over another building or a control. */
export function placeDistrictSigns(
  source:Target[],byId:Map<string,Marker>,features:Map<string,SyntheticMapFeature>,
  project:Project,width:number,height:number,estimated:boolean,selectedId:string|null
):Target[]{
  if(!source.some(p=>byId.get(p.id)?.geometryTarget))return source;
  const obstacles:Box[]=[
    [0,0,Math.min(width-60,305),103],[width-75,0,width,90],
    [width-(width<420?63:77),height-255,width,height],[0,height-45,width,height],
    [0,height-75,145,height]
  ];
  if(width>665)obstacles.push([0,height-250,148,height-70]);
  const boxes=new Map<string,Box>();
  for(const p of source){
    const item=byId.get(p.id),f=features.get(p.id);
    if(!item?.geometryTarget||!f||!('polygon' in f)){
      obstacles.push([p.x-18,p.y-19,p.x+(p.label?Math.min(180,(item?.name.length||0)*8+24):19),p.y+19]);continue;
    }
    const corners=f.polygon.slice(0,4);
    const footprint=extent(corners.flatMap(point=>[project(point,0),project(point,estimated?f.height:.6)]));
    boxes.set(p.id,footprint); obstacles.push(footprint);
  }
  const placed:Target[]=[];
  for(const p of [...source].sort((a,b)=>Number(b.id===selectedId)-Number(a.id===selectedId))){
    const f=boxes.get(p.id),item=byId.get(p.id);
    if(!f||!item){placed.push(p);continue;}
    const title=item.name.replace(/\s*·\s*учебн(?:ый|ая|ое)\s*$/iu,'').replace(/^Технический узел /u,'Техузел ');
    const code=title.match(/Т-[А-ЯЁ]?\d+$/u)?.[0]||title;
    const full=item.badge?code+' · '+item.badge:title;
    const x=(f[0]+f[2])/2,y=(f[1]+f[3])/2;
    let chosen:Target|undefined;
    const compact=width<420;
    for(const text of compact&&p.id!==selectedId?[code]:[full,code]){
      const w=Math.min(width>550?203:139,Math.ceil(compact&&text===code?23+6.7*text.length:31+7.55*text.length));
      const candidates=[[x,f[1]-20],[x,f[3]+20],[f[2]+w/2+8,y],[f[0]-w/2-8,y],
                        [x+w*.32,f[1]-20],[x-w*.32,f[1]-20],[x+w*.32,f[3]+20],[x-w*.32,f[3]+20]];
      if(compact)for(const dx of [1,-1])for(const dy of [-1,1]){
        candidates.push([x+dx*(w*.5+5),y+dy*23],[x+dx*(w*.5+8),y+dy*34],[x+dx*8,y+dy*42]);
      }
      // At phone widths the shop and the zoom controls share the south-east corner.
      // Try a slightly wider ring, keeping all seven actual footprints unobscured.
      if(text===code)for(const radius of [48,58,70,84,96])for(let angle=0;angle<16;angle++){
        const theta=angle*Math.PI/8;candidates.push([x+Math.cos(theta)*radius,y+Math.sin(theta)*radius]);
      }
      for(const [cx,cy] of candidates){
        const X=Math.round(cx),Y=Math.round(cy);
        const rect:Box=[X-w/2-3,Y-15,X+w/2+3,Y+15];
        if(rect[0]<3||rect[1]<3||rect[2]>width-3||rect[3]>height-3||obstacles.some(b=>touch(b,rect)))continue;
        obstacles.push(rect);chosen={...p,x:X,y:Y,edge:true,caption:text,label:true,signWidth:w};break;
      }
      if(chosen)break;
    }
    if(chosen)placed.push(chosen);
  }
  return placed;
}
