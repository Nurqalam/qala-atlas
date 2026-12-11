import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { sha, workspaceId, guardedWorkflowPatch } from './training-r10-plan.mjs';

export const liveOrigin='https://89.207.251.157';
export function client(origin,{trace=()=>{},allowLive=false}={}) {
  const base=new URL(origin);
  assert.equal(base.href,base.origin+'/','Use a bare origin.');
  assert.ok(base.protocol==='http:'&&base.hostname==='127.0.0.1'&&base.port || allowLive&&base.origin===liveOrigin,
    'Target must be an isolated loopback host or the explicitly approved training origin.');
  assert.notEqual(process.env.NODE_TLS_REJECT_UNAUTHORIZED,'0');
  let cookie='', current;
  async function call(path,{body,form,revision,binary=false,expected=200}={}) {
    assert.match(path,/^\/api\/[A-Za-z0-9/_-]+(?:\?.*)?$/u);
    assert.ok(!['/api/auth/','/api/admin/'].some(prefix=>path.startsWith(prefix))||path==='/api/auth/admin-login'||path==='/api/auth/logout');
    const url=new URL(path,base);
    if(!path.startsWith('/api/auth/'))url.searchParams.set('workspaceId',workspaceId);
    const write=body!==undefined||form!==undefined;
    const response=await fetch(url,{method:write?'POST':'GET',redirect:'error',cache:'no-store',
      headers:{...(base.hostname==='127.0.0.1'?{connection:'close'}:{}),...(cookie?{cookie}:{}),...(write?{origin:base.origin}:{}),...(body!==undefined?{'content-type':'application/json'}:{}),
        ...(revision===undefined?{}:{'x-qala-expected-revision':String(revision)})},
      body:body!==undefined ? JSON.stringify(body) : form, signal:AbortSignal.timeout(120_000)}).catch(error=>{throw new Error((write?'POST ':'GET ')+url.pathname+' transport failed: '+(error.cause?.code??error.name));});
    const bytes=Buffer.from(await response.arrayBuffer());
    assert.ok(bytes.length<=16_000_000,'Workspace response exceeded approved size');
    const json=response.headers.get('content-type')?.includes('application/json')&&!binary?JSON.parse(bytes):null;
    trace({method:write?'POST':'GET',path:url.pathname,action:body?.action??null,status:response.status,bytes:bytes.length,
      ...(json?.code?{code:json.code}:{}),revision:json?.state?.revision??json?.workspace?.state?.revision??null});
    assert.equal(response.status,expected,path.split('?')[0]+': '+(json?.code??'STATUS')+(path.startsWith('/api/auth/')?'':json?.error?' '+json.error:''));
    if(json?.state&&json.meta)current=json;
    if(json?.workspace?.state&&json.workspace.meta)current=json.workspace;
    return {json,bytes,response};
  }
  async function login() {
    const credentialFile=process.env.R10_LOCAL_CREDENTIALS_FILE;
    assert.ok(credentialFile,'Use an authorized synthetic credential file via R10_LOCAL_CREDENTIALS_FILE.');
    const selected=JSON.parse(await fs.readFile(credentialFile,'utf8')).accounts.find(item=>item.email==='admin@synthetic.invalid');
    assert.equal(typeof selected?.password,'string');
    const {json,response}=await call('/api/auth/admin-login',{body:{email:selected.email,password:selected.password}});
    assert.equal(json.account.admin,true);
    cookie=response.headers.get('set-cookie')?.split(';',1)[0];
    assert.ok(cookie,'No authenticated session was issued.');
    const {json:context}=await call('/api/workspace');
    assert.equal(context.meta.workspaceId,workspaceId);
    assert.equal(context.meta.isOwner,true);
    return context;
  }
  return {get state(){return current?.state;},call,login,refresh:async()=>(await call('/api/workspace')).json,
    logout:async()=>{if(cookie){try{await call('/api/auth/logout',{body:{}});}finally{cookie='';}}}};
}

function uuid(key){const h=sha(key);return [h.slice(0,8),h.slice(8,12),'5'+h.slice(13,16),'a'+h.slice(17,20),h.slice(20,32)].join('-');}
const sourceFor=key=>'QALA R10 '+key+' · Все сведения вымышлены. Учебный материал без реальных операций.';
const same=(row,fields)=>row&&Object.entries(fields).every(([key,value])=>isDeepStrictEqual(row[key],value));
function one(list, label) { assert.ok(list.length<=1,'Duplicate '+label);return list[0]; }

export async function verifyOriginal(api,document,bytes) {
  const result=await api.call('/api/documents/'+encodeURIComponent(document.id),{binary:true});
  assert.equal(sha(result.bytes),sha(bytes),'Original differs for '+document.id);
  assert.equal(document.sha256??sha(result.bytes),sha(bytes));
  return {id:document.id,sha256:sha(bytes),bytes:bytes.length};
}
export async function applyDocument(api,spec,{apply=false}={}) {
  const {filename,original:bytes}=spec;
  assert.match(filename,/^R10-[A-Z0-9-]+\.pdf$/u);
  assert.ok(Buffer.isBuffer(bytes)&&bytes.subarray(0,5).equals(Buffer.from('%PDF-')),'Missing prepared PDF '+spec.key);
  assert.equal(sha(bytes),spec.sha256,'Original pin failed '+spec.key);
  const links=[...new Set(spec.linkedRecordIds??[])].sort();
  let row=one(api.state.documents.filter(item=>item.entityId===spec.entityId&&item.filename===filename),'document '+spec.key);
  if(row){
    assert.ok(same(row,{title:spec.title,category:spec.category,source:sourceFor(spec.key),sha256:sha(bytes),...(spec.workId?{workId:spec.workId}:{})}),'Conflicting document '+spec.key);
  } else {
    if(!apply)return {status:'PENDING',key:spec.key,filename,sha256:sha(bytes),bytes:bytes.length};
    const form=new FormData();
    form.set('file',new File([bytes],filename,{type:'application/pdf'}));
    for(const [key,value] of Object.entries({clientSubmissionId:uuid(workspaceId+':'+spec.key),entityId:spec.entityId,title:spec.title,
      category:spec.category,visibility:spec.visibility??'staff',dataClass:'operational',source:sourceFor(spec.key),...(spec.workId?{workId:spec.workId}:{})})) form.set(key,value);
    const {json}=await api.call('/api/documents',{form,revision:api.state.revision});
    row=json.state.documents.find(item=>item.id===json.documentId);
    assert.ok(row?.sha256===sha(bytes),'Uploaded document cannot be confirmed: '+spec.key);
  }
  const existing=[...(row.linkedRecordIds??[])].sort();
  if(!isDeepStrictEqual(existing,links)){
    assert.ok(row.version===1&&!existing.length,'User changed original associations of '+spec.key);
    if(!apply)return {status:'PENDING_LINKS',key:spec.key,id:row.id,filename};
    const {json}=await api.call('/api/workspace',{body:{action:'document.links',id:row.id,version:row.version,linkedRecordIds:links,reason:'QALA R10 · Учебное основание и записи собственного объекта.'},revision:api.state.revision});
    row=json.state.documents.find(item=>item.id===row.id);
    assert.deepEqual([...(row.linkedRecordIds??[])].sort(),links);
  }
  return {status:'VERIFIED',key:spec.key,filename,...await verifyOriginal(api,row,bytes)};
}

function bankOriginal(state,spec) {
  const rows=spec.entries.map(id=>state.ledger.find(record=>record.id===id&&!record.voidedAt));
  assert.ok(rows.every(Boolean),'Missing ledger row for '+spec.key);
  return Buffer.from('Date;Amount;Purpose;Reference\r\n'+rows.map(row=>[row.date,((row.kind==='expense'?-1:1)*row.amount).toFixed(2),
    'Synthetic R10 '+row.kind,row.id].join(';')).join('\r\n')+'\r\n','utf8');
}
export async function applyBank(api,spec,{apply=false}={}) {
  if(!spec.entries.every(id=>api.state.ledger.some(row=>row.id===id&&!row.voidedAt)))return {status:'PENDING',key:spec.key};
  const bytes=bankOriginal(api.state,spec), filename='R10-'+spec.key+'.csv';
  const hash=sha(bytes);
  let statement=one((api.state.bankStatements??[]).filter(row=>row.entityId===spec.entityId&&row.fund===spec.fund&&row.periodFrom===spec.from&&
      row.periodTo===spec.to),'bank '+spec.key);
  if(statement)assert.equal(statement.sourceSha256,hash,'Conflicting bank period '+spec.key);
  else{
    if(!apply)return {status:'PENDING',key:spec.key,filename,sha256:hash};
    const form=new FormData();
    form.set('file',new File([bytes],filename,{type:'text/csv'}));
    form.set('input',JSON.stringify({entityId:spec.entityId,fund:spec.fund,accountLabel:'Учебный '+spec.fund+' счёт · '+spec.key,
      periodFrom:spec.from,periodTo:spec.to,openingBalanceMinor:Math.round(spec.opening*100),closingBalanceMinor:Math.round(spec.closing*100),overlapReason:''}));
    form.set('mapping',JSON.stringify({date:0,amount:1,description:2,reference:3}));
    form.set('delimiter',';');form.set('source',sourceFor(spec.key));form.set('dataClass','operational');
    const {json}=await api.call('/api/bank-statements',{form,revision:api.state.revision});
    statement=json.state.bankStatements.find(item=>item.id===json.importedStatementId);
    assert.ok(statement,'Missing new bank statement '+spec.key);
  }
  for(const row of statement.lines){
    const ledger=api.state.ledger.find(item=>item.id===row.reference);
    assert.ok(ledger&&spec.entries.includes(ledger.id)&&ledger.entityId===spec.entityId&&ledger.fund===spec.fund);
    const latest=(api.state.bankReconciliationEvents??[]).filter(e=>e.statementId===statement.id&&e.lineId===row.id).at(-1);
    if(latest){
      assert.ok(latest.kind==='match'&&(latest.ledgerEntryId===ledger.id||latest.match?.ledgerEntryId===ledger.id),'Conflicting reconciliation '+spec.key);
      continue;
    }
    if(!apply)return {status:'PENDING_MATCH',key:spec.key,id:statement.id};
    const {json}=await api.call('/api/workspace',{body:{action:'bank-statement.match',id:statement.id,version:statement.version,lineId:row.id,
      ledgerEntryId:ledger.id,ledgerVersion:ledger.version??1,reason:'QALA R10 · Сумма, дата и учебный реквизит совпадают.'},revision:api.state.revision});
    statement=json.state.bankStatements.find(item=>item.id===statement.id);
  }
  if(statement.status!=='closed'){
    assert.equal(statement.status,'open','Bank status changed in '+spec.key);
    if(!apply)return {status:'PENDING_CLOSE',key:spec.key,id:statement.id};
    const {json}=await api.call('/api/workspace',{body:{action:'bank-statement.close',id:statement.id,version:statement.version,workspaceRevision:api.state.revision,
      reason:'QALA R10 · Все учебные строки сопоставлены, входящий и исходящий остатки сходятся.',acceptDifferences:false},revision:api.state.revision});
    statement=json.state.bankStatements.find(item=>item.id===statement.id);
    assert.equal(statement.status,'closed');
  }
  const document=api.state.documents.find(row=>row.id===statement.sourceDocumentId);
  assert.ok(document,'Missing bank original '+spec.key);
  return {status:'VERIFIED',key:spec.key,statementId:statement.id,...await verifyOriginal(api,document,bytes)};
}

function fill(value,context) {
  if(Array.isArray(value))return value.map(child=>fill(child,context));
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,child])=>[key,fill(child,context)]));
  if(typeof value!=='string'||!value.startsWith('$'))return value;
  const [kind,key]=value.split(':');
  let reference=context.refs.get(key);
  if(reference&&(kind==='$ref'||kind==='$refVersion')){
    const work=context.state?.works.find(item=>item.id===reference.id);
    if(work){
      assert.ok(same(work,Object.fromEntries(['id','entityId','title','source','serviceId','description','contractorId','dueDate'].map(field=>[field,reference[field]]))),
        'CONFLICT '+key+' referenced work changed');
      reference=work;
    }
  }
  const replacement=kind==='$id'?context.record?.id:kind==='$version'?context.record?.version:kind==='$revision'?context.revision:
    kind==='$doc'?context.docs.get(key)?.id:kind==='$ref'?reference?.id:kind==='$refVersion'?reference?.version:undefined;
  return replacement;
}

function immutableWorkflowFields(spec,context) {
  const first=spec.steps[0].body;
  const data=fill(first.input??first.work??first.report??first.publication??{},context);
  const omitted=new Set(['status','ruleId','actualAmount']);
  return Object.fromEntries(Object.entries(data).filter(([key])=>!omitted.has(key)));
}
function equalWorkflowValue(key,actual,expected) {
  if(key==='scheduledAt'&&typeof actual==='string'&&typeof expected==='string') return Date.parse(actual)===Date.parse(expected);
  return isDeepStrictEqual(actual,expected);
}
function guardWorkflowRow(spec,row,context) {
  const immutable=immutableWorkflowFields(spec,context);
  for(const [key,value] of Object.entries(immutable)) {
    assert.ok(value!==undefined&&equalWorkflowValue(key,row[key],value),'CONFLICT '+spec.key+' at '+key);
  }
  const progress=spec.steps.findLastIndex(step=>same(row,step.expect));
  if(['requests','governanceMeetings','publications','governanceInstructions','recurringPlans','regulatoryCases'].includes(spec.collection)) {
    assert.ok(progress>=0&&Number.isSafeInteger(row.version)&&row.version===progress+1,'CONFLICT '+spec.key+' version or stage');
  }
  if(spec.collection==='requests') {
    const assigned=spec.steps.find(step=>step.body.action==='request.assign');
    const responded=spec.steps.find(step=>step.body.action==='request.respond');
    const kinds=row.history?.map(event=>event.kind)??[];
    const expected=['submitted',...(progress>=1?['assigned']:[]),...(progress>=2?['responded']:[])];
    assert.deepEqual(kinds,expected,'CONFLICT '+spec.key+' unrelated request history');
    if(assigned&&progress>=1){
      assert.equal(row.dueDate,assigned.body.dueDate,'CONFLICT '+spec.key+' due date');
      assert.equal(row.assigneeId,assigned.body.assigneeId,'CONFLICT '+spec.key+' assignee');
      assert.equal(row.deadlineBasis,assigned.body.deadlineBasis,'CONFLICT '+spec.key+' deadline basis');
    }
    if(responded&&progress>=2){
      const last=row.history.at(-1), expectedReply=fill(responded.body,context);
      assert.equal(last.text,expectedReply.text,'CONFLICT '+spec.key+' response content');
      assert.deepEqual(last.documentIds,expectedReply.documentIds,'CONFLICT '+spec.key+' response evidence');
    }
  }
}
export async function applyWorkflow(api,spec,context,{apply=false}={}) {
  async function find() {
    let values=api.state[spec.collection]??[];
    if(spec.readRoute){
      const {json}=await api.call(spec.readRoute);
      values=(spec.recordsPath??spec.collection).split('.').reduce((object,key)=>object?.[key],json)??[];
    }
    const criteria=fill(spec.identify,{...context,state:api.state});
    if(Object.values(criteria).some(value=>value===undefined))return undefined;
    const collision=Object.fromEntries(Object.entries(criteria).filter(([key])=>['entityId','title','workId','triggerDate'].includes(key)));
    const row=one(values.filter(item=>same(item,Object.keys(collision).length?collision:criteria)),'workflow '+spec.key);
    if(row){
      assert.ok(same(row,criteria),'CONFLICT '+spec.key+' provenance marker');
      guardWorkflowRow(spec,row,context);
    }
    return row;
  }
  let row=await find();
  if(row&&!same(row,spec.final)){
    const index=spec.steps.findLastIndex(step=>same(row,step.expect));
    assert.ok(index>=0,'Workflow was altered: '+spec.key);
  }
  const past=row?spec.steps.findLastIndex(step=>same(row,step.expect)):-1;
  if(!same(row,spec.final)) for(const step of spec.steps.slice(past+1)){
    if(!apply)return {status:'PENDING',key:spec.key,id:row?.id};
    const body=fill(step.body,{...context,record:row,revision:api.state.revision,state:api.state});
    assert.ok(Object.values(body).every(value=>value!==undefined),'Missing reference '+spec.key);
    await api.call(step.route??'/api/workspace',{body,revision:api.state.revision});
    row=await find();
    assert.ok(same(row,step.expect),'Workflow postcondition '+spec.key);
    if(row)context.refs.set(spec.key,row);
  }
  if(row)context.refs.set(spec.key,row);
  for(const item of spec.after??[]){
    const body=guardedWorkflowPatch(api.state,context.baseline,item.entityId,item.fields);
    if(body&&!apply)return {status:'PENDING_EVIDENCE',key:spec.key,id:row?.id};
    if(body)await api.call('/api/workspace',{body,revision:api.state.revision});
  }
  return {status:same(row,spec.final)?'VERIFIED':'IN_PROGRESS',key:spec.key,id:row?.id,domainStatus:row?.status};
}
