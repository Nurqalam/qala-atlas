import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import { houseOperationTypes } from '../lib/house-operations-catalog.ts';
import { ALL_SECTIONS } from '../lib/workspace-policy.ts';
import { applyIncidentCommand, incidentFingerprint } from '../lib/city-incidents.ts';
import type { IncidentCommand, IncidentInput } from '../lib/city-incident-contracts.ts';
import type { WorkspaceMembership, WorkspaceSession } from '../lib/membership-contracts.ts';
import { applyMutation } from '../lib/domain.ts';
import { CityClientError, cityRequest } from '../lib/city-client.ts';
import { createWorkspaceTransport } from '../lib/workspace-context.ts';
import { actualCallback, attribute, elements, incidentFormHarness, relationEditorHarness, relationSource, textOf } from './city-review1-component-harness.ts';

const NOW='2026-12-03T08:00:00.000Z',WS='ws_'+'e'.repeat(32);
const OWNER:WorkspaceSession={workspaceId:WS,ownerId:'owner-principal',principalId:'owner-principal',email:'owner@test.invalid',actor:'Owner',isOwner:true,membership:null};
const INPUT:IncidentInput={organizationId:'org-manager',entityId:'building-18',affectedEntityIds:['building-19'],category:'Synthetic review',priority:'normal',title:'User incident title',description:'Explicit synthetic scope and reported facts.',discoveredAt:NOW,dueDate:'2026-12-04',source:'Synthetic documented source.',documentIds:[]};
const member=(id:string):WorkspaceMembership=>({id,workspaceId:WS,principalId:id+'-principal',email:id+'@test.invalid',organizationId:'org-manager',role:'manager',entityIds:['building-18','building-19'],modules:[...ALL_SECTIONS],validFrom:'2020-01-01',validTo:null,revokedAt:null,version:1,createdBy:'Owner'});
const MEMBERS=[member('executor'),member('reviewer')];
const nativeJson=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
const plain=<T>(value:T):T=>JSON.parse(JSON.stringify(value));
function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(done=>{resolve=done;});return{promise,resolve};}

async function commandFixture(action:'register'|'update'|'cancel'|'create-work',failure:number|'network'=503){
  let state=createSeedState();state.types.push(...structuredClone(houseOperationTypes));state.entities.push({id:'review1-service',typeId:'hop_service_plan',name:'Synthetic service',parentId:'building-18',description:'',address:'',status:'active',visibility:'staff',data:{},source:'Synthetic basis',verified:false,updatedAt:NOW,version:1,createdByOrganizationId:'org-manager'});
  async function commit(command:Exclude<IncidentCommand,{action:'read'}>){const result=applyIncidentCommand(state,OWNER,command,await incidentFingerprint(command),MEMBERS,NOW);state=result.state;return result.result;}
  if(action!=='register')await commit({action:'register',key:crypto.randomUUID(),revision:state.revision,input:INPUT});
  if(action==='create-work'){const record=state.cityIncidents!.at(-1)!;await commit({action:'assign',key:crypto.randomUUID(),revision:state.revision,id:record.id,version:record.version,responsibleId:'executor',reviewerId:'reviewer',reason:'Synthetic assignment with independent people.'});}
  state={...state,revision:10};
  const originalRecord=action==='register'?null:structuredClone(state.cityIncidents!.at(-1)!);
  const before={incidents:state.cityIncidents?.length||0,events:state.cityIncidentEvents?.length||0,commands:state.cityIncidentCommands?.length||0,works:state.works.length};
  const sent:IncidentCommand[]=[],saved:Array<{incidentId:string;workId?:string;replayed:boolean}>=[];let first=true,reloads=0,context=true;
  const transport=createWorkspaceTransport({workspaceId:WS},async(_path,init)=>{
    const command=JSON.parse(String(init?.body)) as Exclude<IncidentCommand,{action:'read'}>;sent.push(command);
    try{const result=await commit(command);saved.push(result);if(first){first=false;if(failure==='network')throw new TypeError('Synthetic lost response after save');if(failure!==200)return nativeJson({error:'Synthetic gateway response after save'},failure);}return nativeJson({revision:state.revision,result});}
    catch(error){if(error instanceof TypeError)throw error;const known=error as {status?:number;code?:string;message?:string};return nativeJson({error:known.message,code:known.code},known.status|| (known.code==='CONFLICT'?409:422));}
  });
  const form=incidentFormHarness();
  const snapshot=()=>({revision:state.revision,selected:action==='register'?null:plain(state.cityIncidents!.find(item=>item.id===originalRecord!.id)!),items:plain(state.cityIncidents||[]),options:{organizationIds:['org-manager'],participants:MEMBERS.map(m=>({id:m.id,label:m.email,organizationName:'Synthetic organization',canExecute:true,canReview:true})),templates:[{id:'review1-service',name:'Synthetic service'}]},permissions:{},inbox:{items:[],unreadCount:0,generatedAt:NOW}});
  let viewSnapshot=snapshot();
  const props=()=>({action,record:originalRecord,snapshot:viewSnapshot,workspace:state,meta:{isOwner:true,role:'owner',organizationId:'org-manager'},current:()=>context,run:(command:IncidentCommand)=>cityRequest({transport,current:()=>context,onScopeDenied:()=>assert.fail('No access denial expected')},'/api/city/incidents',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(command)}),onReload:()=>{reloads++;viewSnapshot=snapshot();},onSaved:(result:{result:{incidentId:string}})=>{assert.ok(result.result.incidentId);},onClose:()=>{}});
  form.render(props());form.call('setInput',plain(INPUT));form.call('setReason','Synthetic explicit action reason.');
  if(action==='create-work'){form.call('setTemplate','review1-service');form.call('setExecutor','executor');form.call('setReviewer','reviewer');form.call('setWorkTitle','Synthetic actual work');form.call('setWorkDescription','Execute and report through the existing workflow.');form.call('setWorkDue','2026-12-04');}
  form.render(props());
  return{form,props,snapshot,refresh:()=>{viewSnapshot=snapshot();return form.render(props());},state:()=>state,before,sent,saved,reloads:()=>reloads,context:(next:boolean)=>{context=next;},commit};
}

for(const failure of [500,502,503,504,'network'] as const)for(const action of ['register','update'] as const)test(`C23-6 actual ${action} preserves saved command after ${failure}, CAS and explicit compare produce no duplicate`,async()=>{
  const h=await commandFixture(action,failure);await h.form.call('submit',{preventDefault(){}});h.refresh();
  assert.equal(h.form.capture.uncertain,true);assert.equal(h.state().revision,11);assert.ok(h.form.capture.pending);
  const original=plain(h.sent[0]),pendingBefore=JSON.stringify(h.form.capture.pending),baseBefore=JSON.stringify(h.form.capture.base);
  h.form.call('compare');h.refresh();assert.equal(JSON.stringify(h.form.capture.base),baseBefore,'Explicit comparison cannot replace an unresolved command');assert.equal(JSON.stringify(h.form.capture.pending),pendingBefore);
  h.form.call('setInput',{...INPUT,title:'A later editable object must not mutate pending input'});const view=h.refresh();
  const retry=elements(view).find(element=>element.type==='button'&&textOf(element).includes('Повторить ту же команду'));assert.ok(retry);assert.equal(retry.props.disabled,false,'A newer stored version cannot block the original-key replay');
  await h.form.call('submit',{preventDefault(){}});h.refresh();assert.equal(h.sent.length,2);assert.deepEqual(h.sent[1],original);assert.equal(h.state().revision,11);assert.equal(h.reloads(),0);
  assert.equal(h.state().cityIncidents!.length,h.before.incidents+(action==='register'?1:0));assert.equal(h.state().cityIncidentEvents!.length,h.before.events+1);assert.equal(h.state().cityIncidentCommands!.length,h.before.commands+1);assert.equal(h.saved[1].replayed,true);assert.equal(h.saved[1].incidentId,h.saved[0].incidentId);assert.equal(h.form.capture.uncertain,false);
});
for(const action of ['cancel','create-work'] as const)test(`C23-6 actual ${action} replays saved503 with original identifiers after current status/version advances`,async()=>{
  const h=await commandFixture(action);await h.form.call('submit',{preventDefault(){}});h.refresh();assert.equal(h.form.capture.uncertain,true);
  const first=plain(h.sent[0]);await h.form.call('submit',{preventDefault(){}});h.refresh();assert.deepEqual(h.sent[1],first);assert.equal(h.state().revision,11);assert.equal(h.saved[1].incidentId,h.saved[0].incidentId);assert.equal(h.saved[1].workId,h.saved[0].workId);assert.equal(h.state().works.length,h.before.works+(action==='create-work'?1:0));assert.equal(h.state().cityIncidentEvents!.length,h.before.events+1);
});

test('C23-6 definitive422 permits correction with a new command and no prior write',async()=>{
  let state=createSeedState();state.revision=10;const form=incidentFormHarness(),sent:IncidentCommand[]=[];let reloads=0;
  const transport=createWorkspaceTransport({workspaceId:WS},async(_path,init)=>{const command=JSON.parse(String(init?.body)) as Exclude<IncidentCommand,{action:'read'}>;sent.push(command);try{const applied=applyIncidentCommand(state,OWNER,command,await incidentFingerprint(command),MEMBERS,NOW);state=applied.state;return nativeJson({revision:state.revision,result:applied.result});}catch(error){const known=error as {status:number;code:string;message:string};return nativeJson({error:known.message,code:known.code},known.status);}});
  const snapshot={revision:10,selected:null,items:[],options:{organizationIds:['org-manager'],participants:[],templates:[]},permissions:{},inbox:{items:[],unreadCount:0}};
  const props={action:'register',record:null,snapshot,workspace:state,meta:{isOwner:true,role:'owner'},current:()=>true,run:(command:IncidentCommand)=>cityRequest({transport,current:()=>true,onScopeDenied:()=>{}},'/api/city/incidents',{method:'POST',body:JSON.stringify(command)}),onReload:()=>{reloads++;},onSaved:()=>{},onClose:()=>{}};
  form.render(props);form.call('setInput',{...INPUT,source:''});form.render(props);await form.call('submit',{preventDefault(){}});form.render(props);assert.equal(state.revision,10);assert.equal(state.cityIncidents?.length||0,0);assert.equal(form.capture.pending,null);assert.equal(form.capture.uncertain,false);assert.equal(reloads,0);
  form.call('setInput',plain(INPUT));form.render(props);await form.call('submit',{preventDefault(){}});assert.equal(state.revision,11);assert.equal(state.cityIncidents!.length,1);assert.notEqual((sent[0] as {key:string}).key,(sent[1] as {key:string}).key);
});

for(const action of ['register','update'] as const)test(`C23-6 definitive409 ${action} keeps the existing explicit revision comparison working`,async()=>{
  const h=await commandFixture(action,200);await h.commit({action:'register',key:crypto.randomUUID(),revision:10,input:{...INPUT,title:'Unrelated saved case'}});
  await h.form.call('submit',{preventDefault(){}});const view=h.refresh();assert.equal(h.form.capture.uncertain,false);assert.equal(h.form.capture.pending,null);assert.equal(h.reloads(),1);const button=elements(view).find(element=>element.type==='button'&&textOf(element).includes('Сверено с ревизией 11'));assert.ok(button);(button.props.onClick as ()=>void)();h.refresh();await h.form.call('submit',{preventDefault(){}});assert.deepEqual(h.sent.map(c=>(c as {revision:number}).revision),[10,11]);assert.notEqual((h.sent[0] as {key:string}).key,(h.sent[1] as {key:string}).key);
});
test('C23-6 context loss clears the mounted form boundary before an unknown response can set retry state',async()=>{
  const h=await commandFixture('register');h.context(false);const count=h.form.updates.length;await h.form.call('submit',{preventDefault(){}});assert.equal(h.sent.length,0);assert.equal(h.form.updates.length,count);
});
test('C23-6 error classification leaves validation/conflict/access definitive and all gateway/server failures unresolved',()=>{for(const status of[500,501,502,503,504,599,408])assert.equal(new CityClientError('Unknown',status).outcomeUnknown,true);for(const status of[400,401,403,404,409,413,422])assert.equal(new CityClientError('Rejected',status).outcomeUnknown,false);});

function parentEditor(){
  const editorEpoch={current:0};let generation=0,selection:unknown=null,nonce=0,changed=0,context=true;
  const env={valid:()=>context,editorEpoch,setEditorGeneration:(value:number)=>{generation=value;},setEditor:(value:unknown)=>{selection=value;},setNonce:(fn:(n:number)=>number)=>{nonce=fn(nonce);},onChanged:()=>{changed++;}};
  const open=actualCallback('openEditor',relationSource,env),close=actualCallback('closeEditor',relationSource,env);
  return{open,close,current:()=>actualCallback('editorCurrent',relationSource,{...env,editorGeneration:generation}) as ()=>boolean,onSaved:()=>attribute('RelationEditor','onSaved',relationSource,{...env,closeEditor:close,editorGeneration:generation}),onClose:()=>attribute('Modal','onClose',relationSource,{...env,closeEditor:close,editorGeneration:generation}),generation:()=>generation,state:()=>({selection,nonce,changed}),context:(next:boolean)=>{context=next;}};
}
for(const sameId of[true,false])for(const result of['success','error'] as const)test(`C23-7 parent exact form callback cannot close ${sameId?'same-ID reopened':'another-ID'} editor B after ${result} from A`,async()=>{
  const s=createSeedState(),a=s.relations[0],b=sameId?a:s.relations[1],parent=parentEditor();parent.open(a);const savedA=parent.onSaved(),closeA=parent.onClose();closeA();parent.open(b);const before=parent.state();savedA();closeA();assert.deepEqual(parent.state(),before);assert.equal(parent.current()(),true);
});
for(const sameId of[true,false])for(const result of['success','error'] as const)test(`C23-7 actual closed editor save ignores late ${result}; ${sameId?'same-ID':'other-ID'} B retains input and A may have saved`,async()=>{
  let state=createSeedState();const originalA=structuredClone(state.relations[0]),b=sameId?originalA:structuredClone(state.relations[1]),wire=deferred<Response>(),parent=parentEditor();let writes=0;
  const transport=createWorkspaceTransport({workspaceId:WS},async(_url,init)=>{const command=JSON.parse(String(init?.body));state=applyMutation(state,command,'Synthetic owner',NOW);writes++;return wire.promise;});
  parent.open(originalA);const a=relationEditorHarness(),propsA={objectId:originalA.fromId,relation:originalA,workspace:state,meta:{isOwner:true,role:'owner'},current:parent.current(),client:{transport,current:()=>true,onScopeDenied:()=>{}},onSaved:parent.onSaved()};a.render(propsA);a.call('setReason','Synthetic corrected relation source.');a.render(propsA);const pending=a.call('save',{preventDefault(){}});await new Promise(resolve=>setTimeout(resolve,0));assert.equal(writes,1);
  parent.onClose()();a.unmount();parent.open(b);const editorB=relationEditorHarness(),propsB={...propsA,relation:b,current:parent.current(),onSaved:parent.onSaved()};editorB.render(propsB);editorB.call('setInput',{...editorB.capture.input as object,label:'UNSAVED B TEXT'});editorB.render(propsB);const before=parent.state(),updates=a.updates.length;
  wire.resolve(result==='success'?nativeJson({revision:state.revision,relation:state.relations.find(r=>r.id===originalA.id)}):nativeJson({error:'Synthetic late gateway failure'},503));await pending;
  assert.deepEqual(parent.state(),before);assert.equal((editorB.capture.input as {label:string}).label,'UNSAVED B TEXT');assert.equal(a.updates.length,updates);assert.equal(writes,1);assert.equal(state.relations.find(r=>r.id===originalA.id)!.version,2);
});
for(const result of['success','error'] as const)test(`C23-7 editor-owned unmount guards late ${result} even when the surrounding panel stays current`,async()=>{
  const s=createSeedState(),relation=s.relations[0],wire=deferred<Response>();let saved=0;
  const transport=createWorkspaceTransport({workspaceId:WS},async()=>wire.promise),editor=relationEditorHarness(),props={objectId:relation.fromId,relation,workspace:s,meta:{isOwner:true,role:'owner'},current:()=>true,client:{transport,current:()=>true,onScopeDenied:()=>{}},onSaved:()=>{saved++;}};editor.render(props);const pending=editor.call('save',{preventDefault(){}});editor.unmount();const count=editor.updates.length;wire.resolve(result==='success'?nativeJson({revision:2,relation}):nativeJson({error:'Late error'},503));await pending;assert.equal(saved,0);assert.equal(editor.updates.length,count);
});
for(const sameId of[true,false])for(const result of['success','error'] as const)test(`C23-7 actual compare suppresses late ${result} after opening ${sameId?'same-ID':'other-ID'} B and keeps B draft`,async()=>{
  const s=createSeedState(),relation=s.relations[0],b=sameId?relation:s.relations[1],wire=deferred<Response>(),parent=parentEditor();parent.open(relation);const transport=createWorkspaceTransport({workspaceId:WS},async()=>wire.promise),editor=relationEditorHarness(),props={objectId:relation.fromId,relation,workspace:s,meta:{isOwner:true,role:'owner'},current:parent.current(),client:{transport,current:()=>true,onScopeDenied:()=>{}},onSaved:parent.onSaved()};editor.render(props);const pending=editor.call('compare');parent.onClose()();editor.unmount();parent.open(b);
  const editorB=relationEditorHarness(),propsB={...props,relation:b,current:parent.current(),onSaved:parent.onSaved()};editorB.render(propsB);editorB.call('setInput',{...editorB.capture.input as object,label:'B DRAFT DURING OLD COMPARE'});editorB.render(propsB);
  const before=parent.state(),count=editor.updates.length;wire.resolve(result==='success'?nativeJson({relations:[{...relation,version:2}],items:[]}):nativeJson({error:'Late compare failure'},503));await pending;assert.deepEqual(parent.state(),before);assert.equal(editor.updates.length,count);assert.equal((editorB.capture.input as {label:string}).label,'B DRAFT DURING OLD COMPARE');
});
for(const operation of['save','compare'] as const)test(`C23-7 context change suppresses ${operation} side effects in the still-open instance`,async()=>{
  const s=createSeedState(),relation=s.relations[0],wire=deferred<Response>(),parent=parentEditor();parent.open(relation);const transport=createWorkspaceTransport({workspaceId:WS},async()=>wire.promise),editor=relationEditorHarness(),props={objectId:relation.fromId,relation,workspace:s,meta:{isOwner:true,role:'owner'},current:parent.current(),client:{transport,current:()=>true,onScopeDenied:()=>{}},onSaved:parent.onSaved()};editor.render(props);const pending=editor.call(operation,{preventDefault(){}});parent.context(false);const count=editor.updates.length;wire.resolve(nativeJson({revision:2,relation,relations:[relation],items:[]}));await pending;assert.equal(editor.updates.length,count);assert.equal(parent.state().changed,0);
});
