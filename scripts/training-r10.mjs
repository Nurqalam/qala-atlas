import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parseArgs } from 'node:util';
import { canonical, planR10, baselineHash, financeHash, sha, workspaceId } from './training-r10-plan.mjs';
import { applyBank, applyDocument, applyWorkflow, client, liveOrigin } from './training-r10-api.mjs';

import { applyOperationsSidecar } from './training-r10-operations-sidecar.mjs';

export const areaHash='28655d0a0584eaff6601c9a71ff03cc037a16db996c4c989c2574d79b372332f';
const read=async file=>JSON.parse(await fs.readFile(file,'utf8'));
const content=value=>JSON.stringify(canonical(value));
const hashObject=value=>sha(content(value));

export async function fixedInputs(paths) {
  const entries=await Promise.all([['baseline',baselineHash],['finance',financeHash],['area',areaHash]].map(async([key,expected])=>{
    assert.ok(paths[key], 'Missing --'+key);
    const bytes=await fs.readFile(paths[key]);
    assert.equal(sha(bytes),expected,'Pin does not match '+key);
    return [key,JSON.parse(bytes)];
  }));
  const input=Object.fromEntries(entries);
  return {...input,baseline:input.baseline.state};
}

export async function pinnedOriginals(directory, expected) {
  assert.ok(directory && /^[a-f0-9]{64}$/u.test(expected??''),'Use the reviewed originals manifest and its SHA-256.');
  const manifestBytes=await fs.readFile(path.join(directory,'manifest.json'));
  assert.equal(sha(manifestBytes),expected,'Originals manifest pin does not match.');
  const manifest=JSON.parse(manifestBytes);
  assert.equal(manifest.format,'qala-r10-russian-originals-v1');
  assert.equal(manifest.seedDate,'2026-12-10');
  const entries=new Map();
  for(const item of manifest.documents){
    assert.ok(!entries.has(item.key)&&/^R10-[A-Z0-9-]+\.pdf$/u.test(item.filename));
    const original=await fs.readFile(path.join(directory,item.filename));
    assert.equal(original.length,item.bytes);
    assert.equal(sha(original),item.sha256);
    assert.ok(original.subarray(0,5).equals(Buffer.from('%PDF-')));
    entries.set(item.key,{...item,original});
  }
  return {sha256:expected,entries};
}
function summarizePlan(plan,originals){
  const {specs,...prepared}=plan;
  return {...prepared,
    originals:specs.documents.map(row=>({key:row.key,entityId:row.entityId,title:row.title,category:row.category,links:row.linkedRecordIds??[]})),
    originalsManifestSha256:originals.sha256,
    bankPeriods:specs.banks, workflows:specs.workflows,
    digest:hashObject({baseRevision:plan.baseRevision,schema:plan.schema,batches:plan.batches,specs,originalsManifestSha256:originals.sha256}),
    requiresReviewedOpeningMigration:plan.changes.some(row=>row.opening),
  };
}

function retained(before,after, except=[]) {
  const byId=new Map(after.map(row=>[row.id,row]));
  return before.every(row=>except.includes(row.id)||isDeepStrictEqual(row,byId.get(row.id)));
}
const priorKeys=['entities','relations','tariffs','ledger','documents','bankStatements','bankReconciliationEvents','readings','works','organizationAssignments','requests','mandates','regulatoryCases','publications','governanceMeetings','governanceInstructions'];
export function assertPreservation(before,after,plan,results) {
  const membersWithFinal = new Set(results.workflows.filter(row=>row.status==='VERIFIED').map(row=>row.id));
  const originalsWithFinal = new Set(results.documents.filter(row=>row.status==='VERIFIED').map(row=>row.id));
  const banksWithFinal = new Set(results.banks.filter(row=>row.status==='VERIFIED').map(row=>row.statementId));
  const updates=plan.changes.filter(step=>step.body.action==='entity.update').map(step=>step.body.id);
  const openings=plan.changes.filter(step=>step.body.action==='ledger.void').map(step=>step.body.id);
  for(const key of priorKeys) {
    const except=key==='entities'?[...updates,...plan.specs.workflows.flatMap(row=>(row.after??[]).map(item=>item.entityId))]:key==='ledger'?openings:key==='documents'?[...originalsWithFinal]:
      key==='bankStatements'?[...banksWithFinal]:['works','workReports','requests','regulatoryCases','publications','governanceMeetings','governanceInstructions'].includes(key)?[...membersWithFinal]:[];
    assert.ok(retained(before[key]??[],after[key]??[],except),'Existing collection changed unexpectedly: '+key);
  }
  for(const old of before.entities){
    const entity=after.entities.find(row=>row.id===old.id);
    assert.equal(entity?.parentId,old.parentId);
    assert.equal(entity.typeId,old.typeId);
    assert.deepEqual(entity.position,old.position);
    assert.equal(entity.data.geo_synthetic_geometry,old.data.geo_synthetic_geometry);
  }
}

export async function evaluateR10({mode,api,input,originals,openingApproval,planDigest,journal=async()=>{},approvedRevision}) {
  const before=api.state;
  const plan=await planR10(before,input.baseline,input.finance,input.area);
  const prepared=summarizePlan(plan,originals);
  assert.equal(originals.entries.size,plan.specs.documents.length,'Original count differs from plan.');
  for(const spec of plan.specs.documents){
    const entry=originals.entries.get(spec.key);
    assert.ok(entry&&entry.specSha256===hashObject(spec)&&entry.entityId===spec.entityId,'Original does not match the planned record '+spec.key);
  }
  if(plan.status==='CONFLICT')return prepared;
  if(mode==='apply'){
    assert.equal(approvedRevision,prepared.baseRevision,'Workspace changed; repeat plan.');
    assert.equal(planDigest,prepared.digest,'Exact reviewed plan hash required.');
    if(prepared.requiresReviewedOpeningMigration){
      assert.equal(openingApproval,financeHash,'Opening changes require explicit proposal SHA approval.');
    }
    if(plan.schema){
      await api.call('/api/house/schema',{body:plan.schema,revision:before.revision});
      await journal({stage:'schema',revision:api.state.revision});
    }
    for(const [index,body] of plan.batches.entries()){
      assert.equal(api.state.revision,body.expectedRevision,'Revision has changed during apply. Re-plan; do not replay.');
      await api.call('/api/workspace',{body,revision:body.expectedRevision});
      assert.equal(api.state.revision,body.expectedRevision+1);
      await journal({stage:'data',index,revision:api.state.revision,commands:body.commands.length});
    }
  }
  const options={apply:mode==='apply'};
  const results={documents:[],banks:[],workflows:[]};
  const docs=new Map(),refs=new Map();
  for(const item of plan.specs.documents.filter(spec=>!spec.workRef)){
    const result=await applyDocument(api,{...item,...originals.entries.get(item.key)},options);
    results.documents.push(result);
    if(result.status==='VERIFIED')docs.set(item.key,result);
    if(options.apply)await journal({stage:'document',...result,revision:api.state.revision});
  }
  for(const item of plan.specs.banks){
    const result=await applyBank(api,item,options);
    results.banks.push(result);
    if(options.apply)await journal({stage:'bank',...result,revision:api.state.revision});
  }
  const deferred=plan.specs.documents.filter(item=>item.workRef);
  const tracked=new Set();
  for(const item of plan.specs.workflows){
    for(const original of deferred.filter(doc=>!tracked.has(doc.key)&&refs.has(doc.workRef))){
      const result=await applyDocument(api,{...original,...originals.entries.get(original.key),workId:refs.get(original.workRef).id},options);
      tracked.add(original.key);
      results.documents.push(result);
      if(result.status==='VERIFIED')docs.set(original.key,result);
      if(options.apply)await journal({stage:'work-document',...result,revision:api.state.revision});
    }
    const result=await applyWorkflow(api,item,{docs,refs,baseline:input.baseline},options);
    results.workflows.push(result);
    if(options.apply)await journal({stage:'workflow',...result,revision:api.state.revision});
  }
  for(const document of deferred.filter(item=>!tracked.has(item.key)))results.documents.push({status:'PENDING_WORK',key:document.key});
  if(options.apply&&results.workflows.some(row=>row.status!=='VERIFIED')){
    for(const [index,item] of plan.specs.workflows.entries()){
      if(results.workflows[index].status==='VERIFIED')continue;
      results.workflows[index]=await applyWorkflow(api,item,{docs,refs,baseline:input.baseline},{apply:false});
    }
  }
  const sidecar=await applyOperationsSidecar(api,options);
  const complete=sidecar.status==='VERIFIED'&&Object.values(results).flat().every(row=>row.status==='VERIFIED');
  if(mode==='apply')assertPreservation(before,api.state,plan,results);
  if(mode==='verify')assert.ok(plan.status==='DATA_NO_OP'&&complete,'Seed verification found pending rows, ambiguous workflow state or data conflicts.');
  return {...prepared,status:mode==='apply'?(complete?'APPLIED':'PARTIAL'):
    plan.status==='DATA_NO_OP'&&complete?'NO_OP':mode==='verify'?'INCOMPLETE':'READY',
    ...results,sidecar,actualRevision:api.state.revision,
  };
}

const allowedOptions={
  base:{type:'string'},baseline:{type:'string'},finance:{type:'string'},area:{type:'string'},output:{type:'string'},
  approvedRevision:{type:'string'},approvePlan:{type:'string'},approveOpening:{type:'string'},
  originals:{type:'string'},originalsSha256:{type:'string'},
  reviewedBackup:{type:'string'},backupSha256:{type:'string'},approveLive:{type:'boolean'},
};
async function main() {
  const {values,positionals}=parseArgs({options:allowedOptions,allowPositionals:true});
  const [mode]=positionals;
  assert.ok(positionals.length===1&&['plan','dry-run','apply','verify'].includes(mode),'Expected dry-run, plan, apply or verify.');
  assert.ok(values.base&&values.output,'Use explicit --base and --output.');
  const target=new URL(values.base);
  if(target.origin===liveOrigin&&mode==='apply'){
    assert.ok(values.approveLive&&values.reviewedBackup&&/^[a-f0-9]{64}$/u.test(values.backupSha256??''),'Live application requires an explicit current full backup pin.');
    assert.equal(sha(await fs.readFile(values.reviewedBackup)),values.backupSha256);
  }
  const input=await fixedInputs(values);
  const originals=await pinnedOriginals(values.originals,values.originalsSha256);
  const dir=path.resolve(values.output);
  await fs.mkdir(dir);
  const journal=entry=>fs.appendFile(path.join(dir,'journal.jsonl'),JSON.stringify(entry)+'\n');
  const api=client(values.base,{allowLive:values.approveLive,trace:entry=>{trace.push(entry);}});
  const trace=[];
  try {
    await api.login();
    const result=await evaluateR10({mode,api,input,originals,openingApproval:values.approveOpening,planDigest:values.approvePlan,
      journal,approvedRevision:values.approvedRevision===undefined?undefined:Number(values.approvedRevision)});
    await fs.writeFile(path.join(dir,'result.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});
    console.log(JSON.stringify({status:result.status,workspaceId,revision:result.actualRevision??result.baseRevision,digest:result.digest}));
    if(['CONFLICT','PARTIAL','INCOMPLETE'].includes(result.status))process.exitCode=1;
  }finally{
    await api.logout();
    await fs.writeFile(path.join(dir,'requests.json'),JSON.stringify(trace,null,2)+'\n',{flag:'wx'});
  }
}

if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(import.meta.filename))await main();
