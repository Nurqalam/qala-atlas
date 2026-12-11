import type { MapPoint } from '@/lib/aktau-types';
import { isSyntheticBuilding, type SyntheticMapFeature } from '../lib/caspian-map.ts';

type Vertex = [number,number,number];
export interface Illustration {
  owner: SyntheticMapFeature;
  layer: 'shore'|'yard'|'plot'|'shadow'|'road'|'wall'|'roof';
  a: Vertex; b: Vertex; c: Vertex;
  image: HTMLCanvasElement;
  normal?: MapPoint;
}
export type Project = (p: MapPoint, y: number) => MapPoint;
type Brush = CanvasRenderingContext2D;
const cache = new WeakMap<SyntheticMapFeature, Illustration[]>();

// Each surface belongs to one authorized geometry. Nothing adds records to the
// city, generates targets for hit-testing, or changes a roof or parcel extent.
function rectangular(f:SyntheticMapFeature) {
  if(!('polygon' in f) || f.polygon.length!==5) return false;
  const [l,t,r,b]=f.bounds;
  return f.polygon.every(([x,z])=>(x===l||x===r)&&(z===t||z===b)) && r-l>=2 && b-t>=2;
}
export function isIsland(f:SyntheticMapFeature) {
  return f.kind==='territory' && f.area>40000 && rectangular(f);
}
function surface(list:Illustration[],owner:SyntheticMapFeature,layer:Illustration['layer'],a:Vertex,b:Vertex,c:Vertex,
                 w:number,d:number,paint:(ctx:Brush)=>void,normal?:MapPoint) {
  if(w<.1||d<.1) return;
  const canvas=document.createElement('canvas');
  const scale=Math.min(layer==='shore'?3:layer==='wall'?7:5,1536/Math.max(w,d));
  canvas.width=Math.max(1,Math.ceil(w*scale));canvas.height=Math.max(1,Math.ceil(d*scale));
  const ctx=canvas.getContext('2d'); if(!ctx) return;
  ctx.scale(canvas.width/w,canvas.height/d);
  paint(ctx);
  list.push({owner,layer,a,b,c,image:canvas,normal});
}
function fill(c:Brush,x:number,y:number,w:number,h:number,color:string){
  c.fillStyle=color;c.fillRect(x,y,w,h);
}
function rect(c:Brush,x:number,y:number,w:number,h:number,color:string,weight:number) {
  c.lineWidth=weight;c.strokeStyle=color;c.strokeRect(x,y,w,h);
}
function orb(c:Brush,x:number,y:number,r:number,color:string){
  c.fillStyle=color;c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fill();
}
function tree(c:Brush,x:number,y:number,r:number) {
  const hue=Math.abs(Math.round(x*13+y*17))%3;
  orb(c,x+r*.55,y+r*.51,r*1.07,'#3f736836');
  orb(c,x,y,r,['#448565','#538d77','#629464'][hue]);
  orb(c,x-r*.22,y-r*.24,r*.84,['#72ac78','#76af95','#97b769'][hue]);
  orb(c,x-r*.46,y-r*.5,r*.47,'#d5efae70');
}
function promenade(c:Brush,w:number,d:number,pad:number) {
  // The land edge follows the returned outline. Water highlights outside it
  // are decorative only. This routine never references a child feature.
  c.translate(pad,pad);
  for(let i=4;i>=1;i--)rect(c,-i*4,-i*4,w+8*i,d+8*i,['','#c1f0e7','#a4e1dc','#92d8db','#86d2d7'][i],4.6);
  rect(c,-1.8,-1.8,w+3.6,d+3.6,'#f0fffa',1.4);
  fill(c,0,0,w,d,'#dce7d5');
  rect(c,1,1,w-2,d-2,'#779b9c',2);
  rect(c,5,5,w-10,d-10,'#f6eedb',6);
  rect(c,11,11,w-22,d-22,'#b4d4ac',6);
  rect(c,15,15,w-30,d-30,'#fffaf0',2.2);
  for(let i=12;i<w-8;i+=12) {
    tree(c,i,10,3.7+(i%5)*.35);tree(c,i,d-10,3.8+(i%7)*.25);
    if(i%36===0){fill(c,i-4,4,8,1.6,'#bb9876');fill(c,i-4,d-5,8,1.6,'#bb9876');}
  }
  for(let i=22;i<d-15;i+=13) {tree(c,10,i,4.7);tree(c,w-10,i,4.4);}
  // A neutral landscape texture on the large teaching parcel.
  const green='#c3dcb7';
  rect(c,32,32,w-64,d-64,'#fdf7e9',4);
  for(const x of [w*.5-12,w*.5+12])fill(c,x-1.7,33,3.4,d-66,'#fdfaf0');
  for(const z of [d*.125,d*.54,d*.775]){
    fill(c,32,z-2,w-64,4,'#fcfaee');
    for(let x=42;x<w-36;x+=16)tree(c,x,z-7,3.6+(x%6)*.22);
  }
  fill(c,w*.5-8,35,16,d-70,green);
  for(let z=45;z<d-37;z+=17)tree(c,w*.5+Math.sin(z)*3,z,4.8);
  for(const x of [40,w-40]){
    for(let z=34;z<d-32;z+=19)tree(c,x,z,4.2+(z%7)*.22);
  }
  for(let i=0;i<85;i++){
    const u=2+(i*39.75)%(w-10),v=2+(i*43.73)%(d-10),len=2+i%6;
    fill(c,u,-20-(i%8),len,.68,'#defcf9b0');fill(c,u,d+19+(i%10),len,.68,'#defcf9c0');
    fill(c,-30+(i%11),v,len*.6,.7,'#ddf9f98f');fill(c,w+20+(i%12),v,len*.7,.86,'#ddf9f9c0');
  }
}
function courtyard(c:Brush,f:SyntheticMapFeature,w:number,d:number){
  if(f.kind==='plot'){
    fill(c,0,0,w,d,'#b7d8b2');rect(c,.6,.6,w-1.2,d-1.2,'#83b597',1.2);
    rect(c,7.4,7.4,w-14.8,d-14.8,'#f5efdc',3.6);
    fill(c,w*.21,d*.21,w*.58,d*.58,'#e6ebd9');
    for(let i=6;i<w-3;i+=11){
      tree(c,i,4.5,3.4+i%3*.33);
      if(i/w<.19||i/w>.81||Math.abs(i/w-.5)<.11)tree(c,i,d-4.5,3.6);
    }
    for(let i=14;i<d-11;i+=11){tree(c,4,i,3.55);tree(c,w-4,i,3.75);}
    for(const p of [.35,.65])fill(c,w*p-2,d*.55,4,d*.45,'#faf5e9');
    return;
  }
  if(f.entityId==='CS28-PARKING'){
    fill(c,0,0,w,d,'#92a8b2');rect(c,.7,.7,w-1.4,d-1.4,'#fff5dd',.9);
    const n=Math.floor(w/4);
    for(let i=0;i<n;i++)for(const k of [0,1]){
      const x=w*i/n,z=k?d-8:0;
      fill(c,x,z,.48,8,'#faf8ef');
      if((i+k*3)%4===0)continue;
      fill(c,x+.83,z+1.5,2.7,5.2,'#567083');
      fill(c,x+.68,z+1,2.7,5.4,['#f4f4ed','#b96147','#536c82','#678d94','#e6c181'][(i+k)%5]);
      fill(c,x+.92,z+1.95,2.2,1.2,'#435b6c');
    }
  }else if(f.entityId==='CS28-YARD-H2'){
    fill(c,0,0,w,d,'#daab83');fill(c,2,2,w-4,d-4,'#6da996');
    rect(c,3,3,w-6,d-6,'#fffbee',.65);fill(c,w/2-.32,3,.64,d-6,'#fffbee');
    orb(c,w/2,d/2,4.2,'#fffbee');orb(c,w/2,d/2,3.5,'#6da996');
    for(const side of [3,w-8])rect(c,side,d/2-4,5,8,'#fffbee',.65);
  }else if(f.entityId==='CS28-GREEN'){
    fill(c,0,0,w,d,'#b1d39e');
    for(let i=5;i<w;i+=8){tree(c,i,5,3.9);tree(c,i,d-5,3.5);}
    fill(c,0,d*.5-1,w,2,'#fff6e6');
  }else if(f.entityId==='CS28-WASTE'){
    fill(c,0,0,w,d,'#b6c4bd'); for(let i=1;i<w-2;i+=3.5)fill(c,i,1,2.7,d-3,'#647b78');
  }else if(f.entityId==='COURTYARD-H2-LIGHT'){
    fill(c,0,d/2-.7,w,1.4,'#efe9d2');
    for(let i=0;i<4;i++){orb(c,(i+.5)*w/4,d/2,1.7,'#526d76');orb(c,(i+.5)*w/4,d/2,1.05,'#fff3ae');}
  }else fill(c,0,0,w,d,'#dce7d5');
}
function facade(c:Brush,f:SyntheticMapFeature,w:number,h:number,side:boolean,shade:boolean){
  const home=f.kind==='house',levels=Math.max(1,f.levels||1),step=h/levels;
  const accent='roof' in f && f.roof?'#4b826f':f.kind==='shop'||levels===6?'#c87c56':levels>10?'#496b87':'#4b9292';
  fill(c,0,0,w,h,home?'#fff6e7':'#e5efee');
  const n=home?(side?4:10):Math.max(3,Math.min(20,Math.round(w/3.6))),cw=w/n;
  if(f.kind==='utility'){
    for(let i=0;i<4;i++)fill(c,w*(.035+i*.25),h*.24,w*.18,h*.76,'#516878');
    fill(c,0,0,w,.65,'#728995');
  }else{
    for(let i=0;i<n;i++) {
      const x=i*cw,balcony=home&&!side&&(i===2||i===7);
      if(balcony)fill(c,x,0,cw,h,accent);
      if(home&&side&&i===2)fill(c,x+.4,0,cw*.25,h,'#D4DDCF');
      for(let j=0;j<levels;j++){
        const y=j*step,door=balcony&&j===levels-1;
        const inset=home&&!balcony?cw*.22:cw*.075,ww=cw-inset*2;
        const base=y+step*.17,hh=(door?.83:home?.57:.7)*step;
        fill(c,x+inset,base,ww,hh,(i+j*2)%7===1?'#87a9b0':(i+j)%4===2?'#527586':'#30576b');
        fill(c,x+inset,base,ww,.25,'#23475d');
        fill(c,x+cw*.5-.1,base,.2,hh,door?'#e5eeee':'#ccdada');
        if(balcony&&!door){
          fill(c,x,y+step*.65,cw,step*.33,'#a3c4c9');
          fill(c,x,y+step*.67,cw,.2,'#fffef4');
          fill(c,x,y+step*.92,cw,.29,'#668e93');
        }
        if(door)fill(c,x-.65,base-.2,cw+1.3,.55,'#e4d9c8');
      }
    }
    if(f.kind==='shop')fill(c,0,h*.41,w,1.05,accent);
    if(f.kind==='office')fill(c,w*.43,0,w*.14,h,accent);
    fill(c,0,0,w,.46,'#fffef6');
    fill(c,0,h-.38,w,.38,'#768e99');
  }
  if(shade)fill(c,0,0,w,h,'#244a653d');
}
function flatRoof(c:Brush,f:SyntheticMapFeature,w:number,d:number) {
  fill(c,0,0,w,d,'#fff9e8');rect(c,.2,.2,w-.4,d-.4,'#617f83',.42);
  fill(c,1,1,w-2,d-2,'#c3d1d1');fill(c,1,1,w-2,.9,'#8ea7ab');
  for(let i=1;i<5;i++)fill(c,i*w/5,2,.22,d-3,'#a5b8bd');
  const roofUnits=f.kind==='house'?[.25,.75]:[.5];
  for(const frac of roofUnits){
    const x=w*frac,z=d*.44,bw=Math.min(7,w*.21),bd=Math.min(5,d*.3);
    fill(c,x-bw*.5+1.4,z-bd*.5+1.5,bw,bd,'#7c9499');
    fill(c,x-bw*.5,z-bd*.5,bw,bd,'#f8f6ed');fill(c,x-bw*.35,z-bd*.32,bw*.44,bd*.64,'#90a5ad');
    for(const i of [-1,1]){fill(c,x+i*1.8-.85,d*.72,2.2,2.2,'#889fa1');fill(c,x+i*1.8-1.15,d*.7,2.15,2.15,'#edf3ec');}
  }
}
function build(f:SyntheticMapFeature) {
  const list:Illustration[]=[];
  const [l,t,r,b]=f.bounds,w=r-l,d=b-t;
  if(f.kind==='path'&&'path' in f){
    for(let i=1;i<f.path.length;i++){
      const [sx,sz]=f.path[i-1],[ex,ez]=f.path[i],length=Math.hypot(ex-sx,ez-sz);
      if(length<.1)continue;
      const width=f.entityId==='CS28-ROAD'?8:3,dx=(ez-sz)*width/2/length,dz=(sx-ex)*width/2/length;
      surface(list,f,'road',[sx+dx,.285,sz+dz],[ex+dx,.285,ez+dz],[sx-dx,.285,sz-dz],length,width,c=>{
        fill(c,0,0,length,width,width>4?'#96a8b1':'#fbf6ea');
        if(width<=4)return;
        fill(c,0,.35,length,.48,'#f8f9f6');fill(c,0,width-.83,length,.48,'#f8f9f6');
        for(let x=1;x<length;x+=8)fill(c,x,width/2-.25,4.4,.5,'#f7f4e2');
        for(const u of [.26,.73])for(let z=1;z<width-1;z+=1.2)fill(c,u*length,z,4.6,.68,'#ffffff');
      });
    }
    return list;
  }
  if(!rectangular(f))return list;
  if(isIsland(f)){
    const pad=34;
    surface(list,f,'shore',[l-pad,.1,t-pad],[r+pad,.1,t-pad],[l-pad,.1,b+pad],w+pad*2,d+pad*2,c=>promenade(c,w,d,pad));
  }else if(f.kind==='plot'||f.kind==='territory'){
    surface(list,f,f.kind==='plot'?'plot':'yard',[l,.14,t],[r,.14,t],[l,.14,b],w,d,c=>courtyard(c,f,w,d));
  }else if(isSyntheticBuilding(f)&&f.height>=1&&w>=6&&d>=5){
    const h=f.height-(f.roof?.rise??0);
    const shadow=Math.min(f.height*.58,24);
    surface(list,f,'shadow',[l,.2,t],[r+shadow,.2,t],[l,.2,b+shadow],w+shadow,d+shadow,c=>{
      c.fillStyle='#264c5840'; c.beginPath();c.moveTo(0,0);c.lineTo(w,0);c.lineTo(w+shadow,shadow*.64);c.lineTo(w+shadow,d+shadow*.64);
      c.lineTo(shadow,d+shadow*.64);c.lineTo(0,d);c.closePath();c.fill();
    });
    const paintWall=(x1:number,z1:number,x2:number,z2:number,nx:number,nz:number)=>{
      const W=Math.hypot(x2-x1,z2-z1),e=.11;
      surface(list,f,'wall',[x1+nx*e,h,z1+nz*e],[x2+nx*e,h,z2+nz*e],[x1+nx*e,.22,z1+nz*e],W,h,
        c=>facade(c,f,W,h,!!nx,nx>0||nz<0),[nx,nz]);
    };
    paintWall(l,b,r,b,0,1);paintWall(r,b,r,t,1,0);paintWall(r,t,l,t,0,-1);paintWall(l,t,l,b,-1,0);
    if(!f.roof)surface(list,f,'roof',[l,h+.12,t],[r,h+.12,t],[l,h+.12,b],w,d,c=>flatRoof(c,f,w,d));
    else {
      const roof=f.roof,alongX=roof.axis==='x',mx=(l+r)/2,mz=(t+b)/2;
      for(const front of [false,true]){
        const x=front?r:l,z=front?b:t;
        const A:Vertex=alongX?[l,h+.12,z]:[x,h+.12,t],B:Vertex=alongX?[r,h+.12,z]:[x,h+.12,b];
        const C:Vertex=alongX?[l,f.height+.12,mz]:[mx,f.height+.12,t];
        const W=alongX?w:d,D=(alongX?d:w)/2;
        surface(list,f,'roof',A,B,C,W,D,c=>{
          fill(c,0,0,W,D,roof.color);if(front)fill(c,0,0,W,D,'#ffffff35');
          for(let i=0;i<W;i+=2.7)fill(c,i,0,.29,D,'#c3e5c577');
          fill(c,0,D-.5,W,.5,'#9fc4a3');
        },alongX?[0,front?1:-1]:[front?1:-1,0]);
      }
    }
  }
  return list;
}
export function illustrations(f:SyntheticMapFeature):Illustration[] {
  const prev=cache.get(f);if(prev)return prev;
  const layers=build(f);cache.set(f,layers);return layers;
}
export function drawSurface(c:Brush,s:Illustration,project:Project) {
  const at=([x,y,z]:Vertex)=>project([x,z],y);
  const A=at(s.a),B=at(s.b),C=at(s.c);
  const ux=B[0]-A[0],uy=B[1]-A[1],vx=C[0]-A[0],vy=C[1]-A[1];
  if(Math.abs(ux*vy-vx*uy)<.5)return;
  c.save();
  c.transform(ux/s.image.width,uy/s.image.width,vx/s.image.height,vy/s.image.height,A[0],A[1]);
  c.drawImage(s.image,0,0);c.restore();
}
