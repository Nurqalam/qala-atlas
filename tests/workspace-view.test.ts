import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import type { WorkspaceResponse } from '../lib/contracts.ts';
import { createSeedState } from '../lib/seed.ts';
import { workspaceReadResponse, workspaceViewHeaders, readWorkspaceView, workspaceReplyJson, WORKSPACE_REPLY_LIMIT } from '../lib/workspace-view.ts';

const ws = 'ws_' + 'a'.repeat(32);
const endpoint = 'https://test.invalid/api/workspace';
function example(): WorkspaceResponse {
  const state = createSeedState();
  const event = {id:'event1',entityId:'H1',description:'test',actor:'A',at:'2026-12-11T01:02:03Z'};
  state.audit = [
    {...event,action:'entity.update',previous:{id:'H1',name:'old'},current:{id:'H1',name:'new',generatedAt:'test'}},
    {...event,id:'event2',action:'work.edit',previous:{id:'W1',details:'old'},current:{id:'W1',details:'changed'}},
    {...event,id:'event3',action:'governance.instruction.reschedule',previous:{id:'G1',dueDate:'2026-12-12'},current:{id:'G1',dueDate:'2026-12-16',changeReason:'holiday'}},
    {...event,id:'event4',action:'entity.update'},
  ];
  const meta: WorkspaceResponse['meta'] = {
    workspaceId:ws,role:'member',membershipId:'member',membershipVersion:3,isOwner:false,
    demonstration:true,signedIn:true,userLabel:'Member',storage:'preview',canWrite:true,
    permissions:{H1:{read:['overview'],edit:['overview'],accept:false}},createPermissions:{H1:['hop_estimate']},
    workInbox:{generatedAt:event.at,items:[],unreadCount:0},
    dataReview:{generatedAt:event.at,createSections:{H1:['overview']}},
    governance:{createEntityIds:[],instructions:{},meetings:{},inbox:{generatedAt:event.at,items:[],unreadCount:0}},
  };
  return {state,meta};
}
async function get(data: WorkspaceResponse, prior: WorkspaceResponse | null = null, principal='person-A') {
  const response = await workspaceReadResponse(new Request(endpoint,{headers:workspaceViewHeaders(prior)}),data,principal);
  assert.equal(response.headers.get('Cache-Control'),'no-store');
  return await response.json() as {snapshot?:WorkspaceResponse;clocks?:Record<string,string>;fingerprint:string};
}
test('workspace browser view is strictly opt-in and never changes the standard response or original ledger',async()=>{
  const data=example(), before=JSON.stringify(data);
  for (const request of [new Request(endpoint),new Request(endpoint,{headers:{'X-Qala-View':'unknown'}}),
      new Request(endpoint,{method:'POST',headers:workspaceViewHeaders(null)})]) {
    const response=await workspaceReadResponse(request,data,'person-A');
    assert.equal(await response.text(),before);
  }
  const small=readWorkspaceView(await get(data),null);
  const original=JSON.parse(before);
  assert.deepEqual(small.meta,original.meta);
  assert.deepEqual({...small.state,audit:[]},{...original.state,audit:[]});
  assert.deepEqual(small.state.audit[2],data.state.audit[2]);
  assert.deepEqual(small.state.audit[3],data.state.audit[3]);
  for(const i of [0,1]){
    const id=i===0?'H1':'W1';
    assert.deepEqual(small.state.audit[i],{...data.state.audit[i],previous:{id},current:{id}});
  }
  assert.equal(JSON.stringify(data),before);
  assert.equal(readWorkspaceView(data,small),data);
});
test('same authorized view sends clocks only, preserves every displayed timestamp and never mutates prior data',async()=>{
  const data=example(), original=readWorkspaceView(await get(data),null);
  const time='2026-12-12T01:02:03Z';
  data.meta.workInbox!.generatedAt=time;
  data.meta.governance!.inbox.generatedAt=time;
  data.meta.dataReview!.generatedAt=time;
  const delta=await get(data,original);
  assert.equal(delta.snapshot,undefined);
  assert.ok(JSON.stringify(delta).length<600);
  const current=readWorkspaceView(delta,original);
  assert.equal(current.state,original.state);
  assert.notEqual(original.meta.workInbox!.generatedAt,time);
  assert.deepEqual(current.meta,data.meta);
  assert.throws(()=>readWorkspaceView(delta,null));
  assert.throws(()=>readWorkspaceView(delta,structuredClone(original)));
  assert.throws(()=>readWorkspaceView({...delta,clocks:{}},original));
  assert.throws(()=>readWorkspaceView({...delta,fingerprint:'a'.repeat(64)},original));
  assert.ok((await get(data,structuredClone(original))).snapshot);
});
test('identity, roles, permission changes, data and deadlines invalidate a token at equal revision',async()=>{
  const data=example(), previous=readWorkspaceView(await get(data),null);
  assert.ok((await get(data,previous,'person-B')).snapshot);
  for (const change of [
    (d:WorkspaceResponse)=>{d.meta.role='viewer';},
    (d:WorkspaceResponse)=>{d.meta.membershipId='other';},
    (d:WorkspaceResponse)=>{d.meta.membershipVersion=4;},
    (d:WorkspaceResponse)=>{d.meta.workspaceId='ws_'+'b'.repeat(32);},
    (d:WorkspaceResponse)=>{d.meta.permissions={};},
    (d:WorkspaceResponse)=>{d.meta.createPermissions={};},
    (d:WorkspaceResponse)=>{d.meta.workInbox!.unreadCount=1;},
    (d:WorkspaceResponse)=>{d.state.revision++;},
    (d:WorkspaceResponse)=>{d.state.audit[0].description='changed';},
    (d:WorkspaceResponse)=>{d.state.audit[2].current={id:'G1',dueDate:'2027-01-01'};},
    (d:WorkspaceResponse)=>{d.state.entities=[];},
  ]) {
    const next=structuredClone(data);change(next);
    const result=await get(next,previous);
    assert.ok(result.snapshot);
    assert.deepEqual(readWorkspaceView(result,previous).meta,next.meta);
  }
});
test('only one in-flight city fetch is consumed by the map and abandoned reads are cancelled',async()=>{
  const source=readFileSync(new URL('../components/useAktauAssets.ts',import.meta.url),'utf8');
  const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const reads: {url:string;signal:AbortSignal}[]=[], cleanups: (()=>void)[]=[];
  const hooks={
    useState:(value:unknown)=>[value,()=>{}],
    useEffect:(effect:()=>undefined|(()=>void))=>{const stop=effect();if(stop)cleanups.push(stop);},
  };
  const request=(url:string,{signal}:{signal:AbortSignal})=>{
    reads.push({url,signal});
    return new Promise<Response>((_,reject)=>signal.addEventListener('abort',()=>reject(Error('cancelled'))));
  };
  const api={} as typeof import('../components/useAktauAssets');
  new Function('require','exports','fetch',js)((name:string)=>name==='react'?hooks:{},api,request);
  const cancel=api.primeAktauCity();
  assert.equal(reads.length,1);cancel?.();
  assert.equal(reads[0].signal.aborted,true);
  const release=api.primeAktauCity();
  try {
    api.useAktauAssets('city',null);
    release?.();
    assert.equal(reads[1].signal.aborted,false);
    assert.deepEqual(reads.slice(1).map(read=>read.url),['/data/aktau/city.json','/data/aktau/green-plaza-8.json','/data/aktau/places.json']);
  } finally { cleanups.forEach(stop=>stop()); release?.(); }
  assert.ok(reads.every(row=>row.signal.aborted));
});

test('a change reply keeps full audit snapshots while it fits and falls back to page-load history when it would not', () => {
  const small = example();
  assert.deepEqual(JSON.parse(workspaceReplyJson(small)), JSON.parse(JSON.stringify(small)));
  const large = example();
  const padding = 'я'.repeat(1_000_000);
  large.state.audit = Array.from({ length: 9 }, (_, index) => ({ id: 'bulk' + index, entityId: 'H1', action: 'entity.update', description: 'bulk',
    actor: 'A', at: '2026-12-11T01:02:03Z', previous: { id: 'H1', note: padding }, current: { id: 'H1', note: padding } }));
  const json = workspaceReplyJson(large);
  assert.ok(new TextEncoder().encode(json).byteLength < WORKSPACE_REPLY_LIMIT);
  const reply = JSON.parse(json) as WorkspaceResponse;
  assert.equal(reply.state.audit.length, 9);
  assert.deepEqual(reply.state.audit[0].previous, { id: 'H1' });
  assert.deepEqual(reply.state.audit[0].current, { id: 'H1' });
  assert.equal(reply.state.revision, large.state.revision);
  assert.equal(large.state.audit[0].current && (large.state.audit[0].current as { note: string }).note.length, 1_000_000, 'the stored audit is not changed');
});
