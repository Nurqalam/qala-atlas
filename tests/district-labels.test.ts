import test from 'node:test';
import assert from 'node:assert/strict';
import {fitDistrictLabels} from '../components/district-labels.ts';
const m=new Map([['U',{name:'Технический узел Т-У1 · учебный',category:'utility',geometryTarget:true}],['O',{name:'Офис Т-Ю1 · учебный',category:'office',geometryTarget:true}],['D',{name:'Учебный район',category:'training'}]]);
const marks=[{id:'U',x:167,y:404,label:true},{id:'O',x:341,y:402,label:true},{id:'D',x:62,y:102,label:true}];
test('Labels retain geometry anchors and leave space between adjacent district facilities',()=>{
 const a=fitDistrictLabels(marks,m,766,590);
 assert.deepEqual(a.map(p=>[p.id,p.x,p.y]),[['U',167,404],['O',341,402]]);
 assert.ok('caption' in a[0]&&a[0].caption==='Техузел Т-У1'&&a[0].capWidth+167+10<=341-28);
 assert.equal(m.get('U')?.name,'Технический узел Т-У1 · учебный');
});
test('Narrow map uses ID or marker only, overview retains district landmark',()=>{
 const a=fitDistrictLabels(marks,m,520,590);
 assert.ok('caption' in a[1]&&a[1].caption==='Т-Ю1'&&a[1].label);
 assert.equal(fitDistrictLabels(marks,m,443,590)[1].label,false);
 assert.equal(fitDistrictLabels(marks.slice(-1),m,443,590)[0]?.id,'D');
});
test('City-scale district caption reserves space without moving the marker or losing nearby places after zoom',()=>{
 const layer=new Map(m); layer.set('P',{name:'Магазин',category:'shop'});
 const district={id:'D',x:110,y:132,label:true};
 const place={id:'P',x:221,y:152,label:false};
 for (const width of [320,390,1166]){
   const a=fitDistrictLabels([place,district],layer,width,460);
   assert.deepEqual(a.map(p=>[p.id,p.x,p.y]),[['D',110,132]]);
   for (const p of [{...place,x:276},{...place,y:190},{...place,x:65}]){
     assert.deepEqual(fitDistrictLabels([district,p],layer,width,460).map(v=>v.id),['D','P']);
   }
   assert.deepEqual(fitDistrictLabels([place],layer,width,460).map(v=>v.id),['P']);
 }
 assert.deepEqual(fitDistrictLabels([...marks,place],layer,766,590).map(v=>v.id),['U','O','P']);
});
