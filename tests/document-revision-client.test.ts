import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hookComponent, elements, textOf, attribute, actualCallback } from './city-review1-component-harness.ts';
import { createWorkspaceTransport } from '../lib/workspace-context.ts';
import { createDocumentRevisionGuard, documentRevisionOutcomeUnknown, documentRevisionPending, sendDocumentRevision } from '../lib/document-revision-client.ts';
import { formatRecordRoute, parseRecordRoute } from '../lib/record-tree.ts';
import { documentPreviewKind, mediaDocumentUrl } from '../lib/document-preview.ts';
import type { DocumentRecord } from '../lib/contracts.ts';
import { closeDetailsOnEscape } from '../lib/disclosure-keyboard.ts';
import { WorkspaceNavigationTrail } from '../lib/workspace-navigation-trail.ts';

const source=readFileSync(new URL('../components/DocumentRevisionForm.tsx',import.meta.url),'utf8');
const library=readFileSync(new URL('../components/DocumentLibrary.tsx',import.meta.url),'utf8');
const app=readFileSync(new URL('../components/CityApp.tsx',import.meta.url),'utf8');
const WS='ws_'+'a'.repeat(32),A='membership-a',B='membership-b';
const base={id:'document-old',entityId:'house-18',title:'Акт обследования',filename:'old.txt',version:7,uploadedAt:'2026-12-04T08:00:00Z',size:3,mime:'text/plain',fileKey:null,visibility:'staff',validUntil:null,category:'Акт',source:'Проверочный материал'} as DocumentRecord;
const original=new File(['new-original-bytes'],'new.txt',{type:'text/plain'});
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
const success=()=>json({documentId:'document-new',state:{documents:[{...base,id:'document-new'}]},meta:{workspaceId:WS,membershipId:A}});
function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(done=>{resolve=done;});return{promise,resolve};}
function fixture(answer:()=>Promise<Response>|Response=success){
 const sent:Array<{url:string;body:FormData}>=[],committed:unknown[]=[],opened:string[]=[];let refreshes=0;
 const fetcher=(async(url:string|URL|Request,init?:RequestInit)=>{sent.push({url:String(url),body:init?.body as FormData});return answer();}) as typeof fetch;
 let transport=createWorkspaceTransport({workspaceId:WS,membershipId:A},fetcher);
 const harness=hookComponent('DocumentRevisionForm',source,'{submit,compare,useCurrentHead,current,reason,file,busy,error,uncertain,conflict,denied,completed,baseline,pending,setReason,setFile}',{useWorkspaceTransport:()=>transport,createDocumentRevisionGuard,documentRevisionPending,sendDocumentRevision,documentRevisionOutcomeUnknown});
 const props={document:base,head:base,meta:{workspaceId:WS,membershipId:A,membershipVersion:1,organizationName:'ОСИ А'},entityName:'Дом18',isContextCurrent:()=>true,onCommitted:(r:unknown)=>{committed.push(r);return true;},onOpenDocument:(id:string)=>opened.push(id),onRefresh:()=>{refreshes++;},onClose:()=>{}};
 function render(p:Record<string,unknown>=props){return harness.render(p);}
 function fill(){render();harness.call('setFile',original);harness.call('setReason','  Исправлено приложение к акту  ');render();}
 return{harness,props,render,fill,sent,committed,opened,get refreshes(){return refreshes;},select(mid:string){transport=createWorkspaceTransport({workspaceId:WS,membershipId:mid},fetcher);}};
}
const submit=(f:ReturnType<typeof fixture>)=>f.harness.call('submit',{preventDefault(){}}) as Promise<void>;

test('document revision actual form sends server command through exact shared membership transport and opens confirmed concrete ID',async()=>{
 const f=fixture();f.fill();await submit(f);
 assert.equal(f.sent.length,1);const wire=f.sent[0],url=new URL(wire.url,'http://synthetic.invalid');
 assert.equal(url.pathname,'/api/documents');assert.equal(url.searchParams.get('workspaceId'),WS);assert.equal(url.searchParams.get('membershipId'),A);
 assert.equal(wire.body.get('revisionOf'),base.id);assert.equal(wire.body.get('expectedHeadId'),base.id);assert.equal(wire.body.get('expectedVersion'),'7');assert.equal(wire.body.get('reason'),'Исправлено приложение к акту');
 assert.equal(await (wire.body.get('file') as File).text(),await original.text());assert.match(String(wire.body.get('clientSubmissionId')),/^[a-f0-9-]{36}$/u);
 for(const field of ['sha256','fileKey','documentId','uploadedAt','createdBy','number','familyId'])assert.equal(wire.body.has(field),false,'The client does not invent trusted '+field);
 assert.deepEqual(f.opened,['document-new']);assert.equal(f.committed.length,1);f.render();assert.equal(f.harness.capture.completed,true);
 await submit(f);assert.equal(f.sent.length,1,'Confirmed success cannot create another command from the old form.');f.harness.unmount();
});

for(const failure of ['network','408','503','bad-json'] as const)test('document revision actual '+failure+' retry keeps exact key, expected head, reason and file despite newer props',async()=>{
 let attempt=0;const f=fixture(()=>{attempt++;if(attempt>1)return success();if(failure==='network')throw Error('Connection lost');if(failure==='bad-json')return new Response('broken',{status:200});return json({error:'Исход не подтверждён'},Number(failure));});
 f.fill();await submit(f);f.render();assert.equal(f.harness.capture.uncertain,true);assert.equal(f.harness.capture.reason,'  Исправлено приложение к акту  ');
 // Even a late authoritative refresh may not alter an unresolved command.
 f.render({...f.props,head:{...base,id:'newer-head',version:99},canAppend:false,permissionReason:'Добавление недоступно из этой карточки.'});
 await submit(f);assert.equal(f.sent.length,2);
 for(const field of ['revisionOf','expectedHeadId','expectedVersion','reason','clientSubmissionId'])assert.equal(f.sent[0].body.get(field),f.sent[1].body.get(field),field);
 assert.equal(await(f.sent[0].body.get('file')as File).text(),await(f.sent[1].body.get('file')as File).text());assert.deepEqual(f.opened,['document-new']);f.harness.unmount();
});

test('document revision actual conflict keeps draft and requires explicit current-head choice before a fresh command',async()=>{
 let attempt=0;const f=fixture(()=>++attempt===1?json({error:'Документ изменился',code:'CONFLICT'},409):success());f.fill();await submit(f);f.render();
 assert.equal(f.harness.capture.conflict,true);assert.equal(f.harness.capture.uncertain,false);assert.equal(f.harness.capture.reason,'  Исправлено приложение к акту  ');assert.equal(f.harness.capture.file,original);
 await submit(f);assert.equal(f.sent.length,1);f.harness.call('useCurrentHead');f.render();assert.equal(f.harness.capture.conflict,true,'A fresh key requires explicit comparison first.');await f.harness.call('compare');assert.equal(f.refreshes,1);
 f.render({...f.props,head:{...base,id:'new-head',version:9}});f.harness.call('useCurrentHead');f.render({...f.props,head:{...base,id:'new-head',version:9}});await submit(f);
 assert.notEqual(f.sent[0].body.get('clientSubmissionId'),f.sent[1].body.get('clientSubmissionId'));assert.equal(f.sent[1].body.get('expectedHeadId'),'new-head');assert.equal(f.sent[1].body.get('expectedVersion'),'9');assert.equal(f.sent[1].body.get('reason'),f.sent[0].body.get('reason'));f.harness.unmount();
});

for(const boundary of ['A-B-A','unmount']as const)test('document revision actual delayed compare cannot change '+boundary+' form generation',async()=>{
 const late=deferred<void>(),f=fixture(()=>json({error:'Документ изменился',code:'CONFLICT'},409));f.fill();await submit(f);f.render({...f.props,onRefresh:()=>late.promise});
 const comparison=f.harness.call('compare')as Promise<void>;
 if(boundary==='unmount')f.harness.unmount();
 else{f.select(B);f.render({...f.props,meta:{...f.props.meta,membershipId:B},onRefresh:()=>late.promise});f.select(A);f.render({...f.props,onRefresh:()=>late.promise});f.render({...f.props,onRefresh:()=>late.promise});}
 const updates=f.harness.updates.length;late.resolve();await comparison;
 assert.equal(f.harness.updates.length,updates,'A prior comparison may not update readiness or errors after the form generation changes.');assert.equal(f.committed.length,0);assert.deepEqual(f.opened,[]);
 if(boundary!=='unmount'){assert.equal(f.harness.capture.reason,'');assert.equal(f.harness.capture.file,null);f.harness.unmount();}
});

for(const boundary of ['unmount','document','A-B-A','membership-version']as const)test('document revision actual late success cannot cross '+boundary+' generation',async()=>{
 const late=deferred<Response>(),f=fixture(()=>late.promise);f.fill();const pending=submit(f);
 if(boundary==='unmount')f.harness.unmount();
 else if(boundary==='document'){f.render({...f.props,document:{...base,id:'different-document'}});f.render({...f.props,document:{...base,id:'different-document'}});}
 else if(boundary==='membership-version'){f.render({...f.props,meta:{...f.props.meta,membershipVersion:2}});f.render({...f.props,meta:{...f.props.meta,membershipVersion:2}});}
 else{f.select(B);f.render({...f.props,meta:{...f.props.meta,membershipId:B}});f.select(A);f.render();f.render();}
 const before=f.harness.updates.length;late.resolve(success());await pending;
 assert.equal(f.committed.length,0);assert.deepEqual(f.opened,[]);assert.equal(f.harness.updates.length,before,'Old finally/callback cannot change the new form.');
 if(boundary!=='unmount'){assert.equal(f.harness.capture.reason,'');assert.equal(f.harness.capture.file,null);f.harness.unmount();}
});

test('document revision scoped denial hides controls at headers and a global membership denial reaches the existing context owner',async()=>{
 const denied:string[]=[];const f=fixture(()=>json({error:'Представительство отозвано',code:'MEMBERSHIP_ACCESS'},403));
 // Actual shared observer path, also exercised with its global denial callback.
 const transport=createWorkspaceTransport({workspaceId:WS,membershipId:A},(async()=>json({error:'Представительство отозвано',code:'MEMBERSHIP_ACCESS'},403))as typeof fetch,message=>denied.push(message));
 await assert.rejects(sendDocumentRevision({transport,current:()=>true,onScopeDenied:()=>{}},documentRevisionPending({revisionOf:base.id,expectedHeadId:base.id,expectedVersion:7,file:original,reason:'Исправление'},null)));
 assert.deepEqual(denied,['Представительство отозвано']);f.fill();await submit(f);const tree=f.render();assert.equal(f.harness.capture.denied,true);assert.equal(f.committed.length,0);assert.equal(elements(tree).some(el=>el.type==='input'),false);assert.match(textOf(tree),/больше недоступен/);f.harness.unmount();
});

test('document revision local validation does not claim an unknown server outcome or freeze an invalid file',async()=>{
 const f=fixture();f.fill();f.harness.call('setFile',new File([], 'empty.txt'));f.render();await submit(f);f.render();assert.equal(f.sent.length,0);assert.equal(f.harness.capture.uncertain,false);assert.match(String(f.harness.capture.error),/непустой/);f.harness.unmount();
});

test('document revision actual form rejects a second concurrent dispatch and a stale root response never opens a record',async()=>{
 const late=deferred<Response>(),f=fixture(()=>late.promise);f.fill();const first=submit(f);await submit(f);assert.equal(f.sent.length,1);
 const changed={...f.props,onCommitted:()=>false};f.render(changed);
 // The original callback belongs to its original generation; a context guard may reject it.
 let current=true;const g=fixture(()=>success());g.fill();g.render({...g.props,isContextCurrent:()=>current,onCommitted:()=>false});await submit(g);assert.deepEqual(g.opened,[]);g.render({...g.props,isContextCurrent:()=>current,onCommitted:()=>false});assert.equal(g.harness.capture.completed,true);await submit(g);assert.equal(g.sent.length,1);current=false;g.harness.unmount();
 late.resolve(success());await first;assert.equal(f.sent.length,1);f.harness.unmount();
});

test('document revision actual scoped denial hides private form before a delayed denial body is parsed',async()=>{
 let controller!:ReadableStreamDefaultController<Uint8Array>;
 const body=new ReadableStream<Uint8Array>({start(value){controller=value;}});
 const f=fixture(()=>new Response(body,{status:404}));f.fill();const pending=submit(f);
 await new Promise<void>(resolve=>setImmediate(resolve));const tree=f.render();
 assert.equal(f.harness.capture.denied,true);assert.equal(elements(tree).some(el=>el.type==='input'||el.type==='textarea'),false);assert.equal(textOf(tree).includes('Исправлено приложение'),false);
 controller.enqueue(new TextEncoder().encode(JSON.stringify({code:'NOT_FOUND',error:'Документ недоступен'})));controller.close();await pending;assert.deepEqual(f.opened,[]);assert.equal(f.committed.length,0);f.harness.unmount();
});

test('document revision concrete navigation uses the existing record route and exact context after refresh',()=>{
 const link=formatRecordRoute('document-new',WS,A);assert.deepEqual(parseRecordRoute(link),{id:'document-new',workspaceId:WS,membershipId:A});
 const committed=()=>true,refresh=()=>{},open=()=>{},current=()=>true;
 assert.equal(attribute('DocumentDetails','onCommitted',app,{acceptResponse:committed}),committed);
 assert.equal(attribute('DocumentDetails','onOpenDocument',app,{openWorkspaceRecord:open}),open);
 assert.equal(attribute('DocumentDetails','isContextCurrent',app,{isContextCurrent:current}),current);
 assert.equal(attribute('DocumentDetails','onRefresh',app,{load:refresh}),refresh);
});

test('CityApp actual library document callback opens exact original and writes the same context for refresh',()=>{
 const documentIds:string[]=[],errors:string[]=[],writes:Array<{state:unknown;url:string}>=[];let current=true;
 const location={hash:'#workspace/documents'},history={state:{tab:'existing-local-tab'},replaceState(state:unknown){this.state=state as {tab:string};},pushState(state:unknown,_title:string,url:string){writes.push({state,url});this.state=state as {tab:string};location.hash=url;}};
 const navigation=new WorkspaceNavigationTrail(),scope=WS+A;
 navigation.adopt(history as unknown as History,location.hash,scope,'Документы',{page:'documents'});
 const open=actualCallback('openDocument',app,{isContextCurrent:()=>current,canNavigate:()=>true,projection:{current:null},state:{documents:[base]},setDocumentId:(id:string)=>documentIds.push(id),setError:(message:string)=>errors.push(message),formatRecordRoute,activeWorkspaceId:WS,membershipId:A,meta:{membershipId:B},writeInternalHash:(url:string)=>navigation.push(history as unknown as History,location.hash,url,scope,'Документы')});
 open(base.id);assert.deepEqual(documentIds,[base.id]);assert.deepEqual(errors,['']);assert.equal(writes.length,1);assert.deepEqual(parseRecordRoute(location.hash),{id:base.id,workspaceId:WS,membershipId:A});
 assert.equal(history.state.tab,'existing-local-tab');assert.ok(navigation.identity(writes[0].state));
 assert.deepEqual(navigation.ancestors(history.state,location.hash,scope),[{label:'Документы',offset:-1}]);
 open(base.id);assert.equal(writes.length,1,'Opening the same exact original does not add a duplicate history entry.');
 current=false;open('document-from-late-response');assert.deepEqual(documentIds,[base.id,base.id]);assert.equal(writes.length,1,'A stale context may not navigate or open a different file.');
});

test('CityApp actual document callback preserves resolved membership when selector state is initially empty',()=>{
 const location={hash:'#workspace/documents'},opened:string[]=[];
 const open=actualCallback('openDocument',app,{isContextCurrent:()=>true,canNavigate:()=>true,projection:{current:null},state:{documents:[base]},setDocumentId:(id:string)=>opened.push(id),setError:()=>{},formatRecordRoute,activeWorkspaceId:WS,membershipId:'',meta:{membershipId:A},writeInternalHash:(url:string)=>{location.hash=url}});
 open(base.id);assert.deepEqual(opened,[base.id]);assert.deepEqual(parseRecordRoute(location.hash),{id:base.id,workspaceId:WS,membershipId:A});
});

test('document detail actual render uses only permitted history and hides restricted lineage labels/numbers',()=>{
 const noop=()=>null,transport=createWorkspaceTransport({workspaceId:WS,membershipId:A},fetch);
 const details=hookComponent('DocumentDetails',library.replace('export function DocumentDetails','function DocumentDetails'),'{revisions,head,blockedReason}',{
  useWorkspaceTransport:()=>transport,useMemo:(fn:()=>unknown)=>fn(),closeDetailsOnEscape,createDocumentAssociationIndex:()=>({backlinks:()=>[]}),canEditModule:()=>false,documentPreviewKind,mediaDocumentUrl,fileSize:(size:number)=>size+' байт',today:()=> '2026-12-04',
  RecordIdentity:noop,DocumentImage:noop,PdfDocumentPreview:noop,DocumentRevisionForm:noop,DocumentLinkForm:noop,Download:noop,ExternalLink:noop,Link2:noop,Upload:noop,FileText:noop,CalendarClock:noop,DOCUMENT_DATA_CLASSES:[],kindLabels:{},
 },'article');
 const protectedDoc={...base,revisionRestricted:true,revision:{familyId:'family-hidden',parentId:'hidden-parent',number:77,reason:'HIDDEN-REASON',createdBy:'HIDDEN-AUTHOR'}};
 const hiddenSibling={...base,id:'hidden-sibling',filename:'HIDDEN-FILE',revision:{familyId:'family-hidden',number:78,reason:'HIDDEN-SIBLING'}};
 const tree=details.render({state:{documents:[protectedDoc,hiddenSibling],entities:[]},meta:{workspaceId:WS,membershipId:A,documentRevisionPermissions:{[base.id]:{append:false,reason:'Нет права добавления.'}}},documentId:base.id,onSubmit:()=>true,onOpenRecord:noop,onCommitted:()=>true,onRefresh:noop});
 const text=textOf(tree);for(const secret of ['HIDDEN-REASON','HIDDEN-AUTHOR','HIDDEN-FILE','HIDDEN-SIBLING','Редакция 77','Редакция 78'])assert.equal(text.includes(secret),false,secret);
 assert.match(text,/Связь редакций недоступна/);assert.match(text,/контрольная сумма не сохранена/);assert.match(text,/Нет права добавления/);assert.equal(elements(tree).some(el=>el.type==='button'&&textOf(el)==='Добавить редакцию'),false);
 details.unmount();
});

test('document detail keeps an already open operation form mounted when a confirmed child disables the old card action',()=>{
 const noop=()=>null,form=()=>null,transport=createWorkspaceTransport({workspaceId:WS,membershipId:A},fetch);
 const details=hookComponent('DocumentDetails',library.replace('export function DocumentDetails','function DocumentDetails'),'{setRevising}',{
  useWorkspaceTransport:()=>transport,useMemo:(fn:()=>unknown)=>fn(),closeDetailsOnEscape,createDocumentAssociationIndex:()=>({backlinks:()=>[]}),canEditModule:()=>false,documentPreviewKind,mediaDocumentUrl,fileSize:(size:number)=>size+' байт',today:()=> '2026-12-04',RecordIdentity:noop,DocumentImage:noop,PdfDocumentPreview:noop,DocumentRevisionForm:form,DocumentLinkForm:noop,Download:noop,ExternalLink:noop,Link2:noop,Upload:noop,FileText:noop,CalendarClock:noop,DOCUMENT_DATA_CLASSES:[],kindLabels:{},
 },'article');
 const props={state:{documents:[base],entities:[]},meta:{workspaceId:WS,membershipId:A,membershipVersion:1,documentRevisionPermissions:{[base.id]:{append:true}}},documentId:base.id,onSubmit:()=>true,onOpenRecord:noop,onCommitted:()=>true,onRefresh:noop};
 details.render(props);details.call('setRevising',true);const first=details.render(props),firstForm=elements(first).find(el=>el.type===form);assert.ok(firstForm);
 const child={...base,id:'newer-child',revision:{familyId:base.id,parentId:base.id,number:2}};
 const after=details.render({...props,state:{documents:[base,child],entities:[]},meta:{...props.meta,documentRevisionPermissions:{[base.id]:{append:false,reason:'Добавление редакции недоступно из этой карточки.'}}}});
 const surviving=elements(after).find(el=>el.type===form);assert.ok(surviving,'An unresolved operation must not disappear merely because a child is now visible.');assert.equal(surviving.props.canAppend,false);assert.equal((surviving.props.head as DocumentRecord).id,child.id);details.unmount();
});

test('document revision actual form validates the same minimum explanation before any server dispatch',async()=>{
 const f=fixture();f.fill();f.harness.call('setReason',' x ');f.render();await submit(f);f.render();assert.equal(f.sent.length,0);assert.equal(f.harness.capture.uncertain,false);assert.match(String(f.harness.capture.error),/от 3 до 1000/);f.harness.unmount();
});
