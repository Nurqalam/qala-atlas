import {test} from 'node:test';
import assert from 'node:assert/strict';
import {atlasIndex,entrances} from '../components/atlas-r13.ts';
import type {Entity, WorkspaceState,WorkspaceMeta} from '../lib/contracts.ts';
const e=(id:string,typeId:string,parentId:string|null,n=1)=>({id,parentId,typeId,data:{number:n},name:typeId+' '+n}) as unknown as Entity;
const rows=[e('h','building',null),e('a','entrance','h'),e('b','entrance','h',2),e('f','floor','a'),e('f2','floor','b'),e('p1','premise','f'),e('p37','premise','f2',37),e('other','building',null),e('p','premise','other'),e('x','entrance','y'),e('y','floor','x')];
const state={entities:rows,works:[{entityId:'p1',status:'acceptance'},{entityId:'h',status:'completed'},{entityId:'other',status:'planned'}],ledger:[{entityId:'h',kind:'expense',amount:3},{entityId:'h',kind:'expense',amount:100,voidedAt:'2026-01-01'}],documents:[],relations:[]} as unknown as WorkspaceState;
test('R13 cutaway respects actual parents and apartment numbering across entrances',()=>{
 const facts=atlasIndex(state,{role:'owner'} as WorkspaceMeta,['h']).get('h')!;
 assert.equal(facts.records.length,7);assert.equal(facts.works.length,1);
 assert.equal(facts.info.finance?.[0],'3 ₸');
 assert.deepEqual(entrances(facts.records).map(x=>x.floors[0].flats[0].no),[1,37]);
});
test('map cannot infer another entrance, financial entries or work without scope',()=>{
 const actor={role:'member',permissions:Object.fromEntries(['h','a','f','p1'].map(id=>[id,{read:['overview']}]))} as unknown as WorkspaceMeta;
 const index=atlasIndex(state,actor,['h','other']);const facts=index.get('h')!;
 assert.equal(index.has('other'),false);assert.equal(entrances(facts.records).length,1);assert.equal(facts.info.finance,undefined);assert.equal(facts.works.length,0);assert.equal(facts.info.works,undefined)
});
test('orphaned apartments and malformed cycles never become map entries',()=>{
 const facts=atlasIndex({...state,entities:rows.filter(x=>x.id!=='b')},{role:'owner'} as WorkspaceMeta,['h']).get('h')!;
 assert.deepEqual(facts.records.map(r=>r.id),['h','a','f','p1']);
});
