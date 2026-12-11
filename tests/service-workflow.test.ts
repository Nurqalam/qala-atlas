import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMutation } from '../lib/domain.ts';
import { createSeedState } from '../lib/seed.ts';
import { houseOperationTypes } from '../lib/house-operations-catalog.ts';
import { authorizeMutation, filterWorkspace, workPermissions } from '../lib/workspace-policy.ts';
import type { Entity, Mutation, WorkReportInput, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';

const NOW = '2026-11-30T08:00:00.000Z';
const OWNER: WorkspaceSession = { principalId:'owner',email:'owner@test.invalid',actor:'Владелец',workspaceId:'ws_test',ownerId:'owner',isOwner:true,membership:null };
function member(principalId='worker',organizationId='org-manager',modules=['overview','technical','utilities','condition','facade','finance','works','documents','relations','history']): WorkspaceSession {
  return { principalId,email:`${principalId}@test.invalid`,actor:principalId,workspaceId:'ws_test',ownerId:'owner',isOwner:false,
    membership:{id:`member-${principalId}`,workspaceId:'ws_test',principalId,email:`${principalId}@test.invalid`,organizationId,role:'manager',entityIds:['building-18'],modules:modules as NonNullable<WorkspaceSession['membership']>['modules'],validFrom:'2020-01-01',validTo:'2099-01-01',revokedAt:null,version:1,createdBy:'owner'} };
}
function entity(id:string,typeId:string,parentId='building-18'):Entity {
  return {id,typeId,parentId,name:id,description:'Описание условий',address:'',status:'active',visibility:'staff',data:{},source:'Источник испытания',verified:false,updatedAt:NOW,version:1};
}
function fixture() {
  const state=createSeedState();state.types.push(...structuredClone(houseOperationTypes));
  state.entities.push({...entity('service-a','hop_service_plan'),createdByOrganizationId:'org-manager'},entity('estimate-a','hop_estimate'),entity('estimate-line-a','hop_estimate_line','estimate-a'),entity('contract-a','hop_contract'),entity('service-b','hop_service_plan','building-19'));
  return state;
}
function execute(state:WorkspaceState,mutation:Mutation,session=OWNER) {
  authorizeMutation(state,session,mutation);
  return applyMutation(state,mutation,session.actor,NOW,{organizationId:session.membership?.organizationId||null,principalId:session.principalId,isOwner:session.isOwner});
}
const input:Extract<Mutation,{action:'work.create'}>['work']={entityId:'roof-18',title:'Проверить кровлю',description:'План обслуживания',status:'planned',priority:'normal',contractorId:'org-manager',dueDate:'2026-11-30',plannedAmount:120000,actualAmount:0,source:'Договор',serviceId:'service-a',estimateId:'estimate-a',contractId:'contract-a'};
const reportInput:WorkReportInput={periodFrom:'2026-11-01',periodTo:'2026-11-30',performedAt:'2026-11-29',summary:'Проверены примыкания',result:'Дефект устранён, проведена проверка',quantity:2,unit:'узла',documentIds:[]};
const lastWork=(state:WorkspaceState)=>state.works.at(-1)!;
const lastReport=(state:WorkspaceState)=>state.workReports!.at(-1)!;
function started(session=OWNER) {
  const state=execute(fixture(),{action:'work.create',work:{...input}},session);const work=lastWork(state);
  return execute(state,{action:'work.update',id:work.id,version:work.version,status:'in_progress'},session);
}
function draft(state=started(),session=OWNER,data=reportInput) {
  const work=lastWork(state);
  return execute(state,{action:'work-report.save',workId:work.id,workVersion:work.version,version:0,report:data},session);
}
function submit(state=draft(),session=OWNER) {
  return execute(state,{action:'work-report.submit',id:lastReport(state).id,version:lastReport(state).version,workVersion:lastWork(state).version},session);
}
function review(state:WorkspaceState,decision:'accept'|'return',session=OWNER,comment='Результат проверен') {
  return execute(state,{action:'work-report.review',id:lastReport(state).id,version:lastReport(state).version,workVersion:lastWork(state).version,decision,comment},session);
}
function rejection(state:WorkspaceState,mutation:unknown,session=OWNER,code?:string) {
  const before=structuredClone(state),payload=structuredClone(mutation);
  assert.throws(()=>execute(state,mutation as Mutation,session),(error:unknown)=>!!error&&(!code||(error as {code:string}).code===code));
  assert.deepEqual(state,before);assert.deepEqual(mutation,payload);
}

test('service execution preserves submitted rounds through return, correction and acceptance atomically',()=>{
  const before=fixture();let state=submit(draft(started()));
  assert.equal(lastWork(state).status,'acceptance');assert.equal(lastReport(state).status,'submitted');
  const first=structuredClone(lastReport(state).rounds[0]);
  state=review(state,'return',OWNER,'Добавить результат испытания');
  assert.equal(lastWork(state).status,'in_progress');assert.equal(lastReport(state).status,'returned');
  assert.equal(lastReport(state).rounds[0].comment,'Добавить результат испытания');
  const oldVersion=lastReport(state).version,oldWorkVersion=lastWork(state).version;
  state=execute(state,{action:'work-report.save',id:lastReport(state).id,version:oldVersion,workId:lastWork(state).id,workVersion:oldWorkVersion,report:{...reportInput,result:'Испытание выполнено, протечек нет'}});
  assert.equal(lastReport(state).version,oldVersion+1);assert.equal(lastWork(state).version,oldWorkVersion+1);
  assert.deepEqual(lastReport(state).rounds[0].snapshot,first.snapshot);
  state=submit(state);state=review(state,'accept');
  assert.equal(lastWork(state).status,'completed');assert.equal(lastReport(state).status,'accepted');
  assert.equal(lastWork(state).acceptedReportId,lastReport(state).id);assert.equal(lastWork(state).acceptedAt,NOW);
  assert.equal(lastReport(state).rounds.length,2);assert.equal(lastReport(state).rounds[1].decision,'accept');
  assert.equal(lastReport(state).rounds[1].snapshot.result,'Испытание выполнено, протечек нет');
  assert.deepEqual(state.ledger,before.ledger);assert.equal(state.audit.at(-1)!.action,'work-report.review');
});

test('plan freezes service, estimate lines, contract and budget versions while sources remain editable',()=>{
  let state=started();const frozen=structuredClone(lastWork(state).planSnapshot!);
  assert.equal(frozen.service!.id,'service-a');assert.equal(frozen.estimateLines[0].id,'estimate-line-a');assert.equal(frozen.contract!.id,'contract-a');
  for (const id of ['service-a','estimate-a','estimate-line-a','contract-a']) state=execute(state,{action:'entity.update',id,version:1,patch:{name:`Изменённая ${id}`}});
  assert.deepEqual(lastWork(state).planSnapshot,frozen);assert.equal(frozen.plannedAmount,120000);assert.equal(frozen.workVersion,1);
  rejection(state,{action:'work.revise',id:lastWork(state).id,version:lastWork(state).version,patch:{serviceId:null}});
  rejection(state,{action:'work.revise',id:lastWork(state).id,version:lastWork(state).version,patch:{plannedAmount:1}});
});

test('ordinary work status API cannot bypass submission or review of a service report',()=>{
  let state=started();rejection(state,{action:'work.update',id:lastWork(state).id,version:lastWork(state).version,status:'acceptance'});
  state=submit(draft(state));rejection(state,{action:'work.update',id:lastWork(state).id,version:lastWork(state).version,status:'completed',acceptanceBasis:'Обход отчёта'});
  rejection(state,{action:'work.revise',id:lastWork(state).id,version:lastWork(state).version,patch:{serviceId:null}});
});

test('report and work versions both guard every write, duplicate creation and immutable submitted data',()=>{
  let state=draft();const work=lastWork(state),report=lastReport(state);
  rejection(state,{action:'work-report.save',workId:work.id,workVersion:work.version,version:0,report:reportInput},OWNER,'CONFLICT');
  rejection(state,{action:'work-report.submit',id:report.id,version:report.version,workVersion:work.version-1},OWNER,'CONFLICT');
  rejection(state,{action:'work-report.submit',id:report.id,version:report.version-1,workVersion:work.version},OWNER,'CONFLICT');
  state=submit(state);
  rejection(state,{action:'work-report.save',workId:work.id,id:report.id,workVersion:lastWork(state).version,version:lastReport(state).version,report:reportInput});
  rejection(state,{action:'work-report.submit',id:report.id,workVersion:lastWork(state).version,version:lastReport(state).version});
  state=review(state,'accept');
  rejection(state,{action:'work-report.review',id:report.id,workVersion:lastWork(state).version,version:lastReport(state).version,decision:'return',comment:'Позднее изменение'});
});

test('dates, evidence, quantity and server-owned fields validate without partial writes',()=>{
  const state=started(),work=lastWork(state);
  for (const patch of [{summary:''},{result:''},{periodTo:'2026-10-31'},{performedAt:'2026-10-30'},{performedAt:'2026-11-31'},{periodTo:'2027-01-01'},{quantity:-1},{quantity:1,unit:''},{documentIds:['missing']},{createdByOrganizationId:'org-lift'},{status:'accepted'}]) {
    rejection(state,{action:'work-report.save',workId:work.id,workVersion:work.version,version:0,report:{...reportInput,...patch}});
  }
  const emptyQuantity=draft(state,OWNER,{...reportInput,quantity:null,unit:''});assert.equal(lastReport(emptyQuantity).quantity,null);
  const submitted=submit(emptyQuantity);
  rejection(submitted,{action:'work-report.review',id:lastReport(submitted).id,version:lastReport(submitted).version,workVersion:lastWork(submitted).version,decision:'return',comment:' '});
  rejection(submitted,{action:'work-report.review',id:lastReport(submitted).id,version:lastReport(submitted).version,workVersion:lastWork(submitted).version,decision:'accept',comment:''});
});

test('service and document references cannot cross houses or works',()=>{
  for(const serviceId of ['service-b','estimate-a','missing']) rejection(fixture(),{action:'work.create',work:{...input,serviceId}});
  let state=started();const work=lastWork(state);
  state.documents.push({id:'foreign-doc',entityId:work.entityId,workId:'another-work',title:'Чужой акт',category:'Акт',filename:'act.txt',uploadedAt:NOW,validUntil:null,visibility:'staff',source:'Испытание',fileKey:'private-storage-key',mime:'text/plain',size:20,version:1});
  rejection(state,{action:'work-report.save',workId:work.id,workVersion:work.version,version:0,report:{...reportInput,documentIds:['foreign-doc']}});
  state=submit(draft(state));
  rejection(state,{action:'work-report.review',id:lastReport(state).id,version:lastReport(state).version,workVersion:lastWork(state).version,decision:'accept',comment:'Проверено',acceptanceDocumentId:'foreign-doc'});
  rejection(state,{action:'entity.update',id:'service-a',version:1,patch:{parentId:'building-19'}});
  rejection(state,{action:'entity.update',id:'service-a',version:1,patch:{typeId:'hop_contract'}});
});

test('execution is confined to assigned organization despite overlapping house access',()=>{
  const staff=member(),foreign=member('foreign','org-lift');
  let state=started(staff);const work=lastWork(state);
  assert.equal(work.createdByOrganizationId,'org-manager');
  rejection(state,{action:'work-report.save',workId:work.id,workVersion:work.version,version:0,report:reportInput},foreign,'WORK_EXECUTOR');
  rejection(fixture(),{action:'work.create',work:{...input,contractorId:'org-lift',plannedAmount:0,estimateId:null}},foreign,'SERVICE_AUTHOR');
  state=draft(state,staff);const report=lastReport(state);
  rejection(state,{action:'work-report.submit',id:report.id,version:report.version,workVersion:lastWork(state).version},foreign,'REPORT_ACCESS');
  const scoped=filterWorkspace(state,foreign);assert.equal(scoped.workReports!.length,1);assert.equal(scoped.workReports![0].canEdit,false);
  const legacy=execute(fixture(),{action:'work.create',work:{...input,serviceId:null,contractorId:'org-lift',plannedAmount:0,estimateId:null}},foreign);
  rejection(legacy,{action:'work.revise',id:lastWork(legacy).id,version:1,patch:{serviceId:'service-a'}},foreign,'SERVICE_AUTHOR');
});

test('stable identity prevents author or submitter reviewing their own report but permits another reviewer',()=>{
  const staff=member();let state=submit(draft(started(staff),staff),staff);
  const renamed={...staff,actor:'Другое отображаемое имя'};
  assert.equal(workPermissions(state,renamed)[lastWork(state).id].review,false);
  rejection(state,{action:'work-report.review',id:lastReport(state).id,version:lastReport(state).version,workVersion:lastWork(state).version,decision:'accept',comment:'Сам себе проверил'},renamed,'REPORT_ACCESS');
  const reviewer=member('reviewer');assert.equal(workPermissions(state,reviewer)[lastWork(state).id].review,true);
  state=review(state,'accept',reviewer);assert.equal(lastReport(state).rounds[0].reviewedByPrincipalId,'reviewer');
});

test('owner can review a locally entered report and owner action stays attributable',()=>{
  const state=review(submit(),'accept');assert.equal(lastReport(state).rounds[0].submittedByPrincipalId,'owner');assert.equal(lastReport(state).rounds[0].reviewedByPrincipalId,'owner');
});

test('revoked membership and excluded organization assignment reject ongoing report mutations',()=>{
  const staff=member();const state=draft(started(staff),staff),work=lastWork(state),report=lastReport(state);
  const mutation:Mutation={action:'work-report.submit',id:report.id,version:report.version,workVersion:work.version};
  rejection(state,mutation,{...staff,membership:{...staff.membership!,revokedAt:NOW}});
  rejection(state,mutation,{...staff,membership:{...staff.membership!,validTo:'2021-01-01'}});
  const assigned=execute(state,{action:'organization.assign',version:0,assignment:{organizationId:'org-manager',entityIds:['building-19'],modules:['overview','utilities','works'],validFrom:'2020-01-01',validTo:null,source:'Проверка области'}});
  rejection(assigned,mutation,staff);
});

test('hidden evidence cannot be removed through a projected draft or accepted unseen',()=>{
  const staff=member();let state=started(staff);const work=lastWork(state);
  state.documents.push({id:'evidence-a',entityId:work.entityId,workId:work.id,title:'Протокол',category:'Акт',filename:'act.txt',uploadedAt:NOW,validUntil:null,visibility:'staff',source:'Испытание',fileKey:'private-storage-key',mime:'text/plain',size:20,version:1});
  state=draft(state,staff,{...reportInput,documentIds:['evidence-a']});
  const limited=member('worker','org-manager',['overview','utilities','works']);
  assert.equal(workPermissions(state,limited)[work.id].report,false);
  assert.deepEqual(filterWorkspace(state,limited).workReports![0].documentIds,[]);
  rejection(state,{action:'work-report.save',id:lastReport(state).id,version:lastReport(state).version,workId:work.id,workVersion:lastWork(state).version,report:reportInput},limited,'REPORT_ACCESS');
  state=submit(state,staff);const reviewer=member('reviewer','org-manager',['overview','utilities','works']);
  assert.equal(workPermissions(state,reviewer)[work.id].review,false);
  rejection(state,{action:'work-report.review',id:lastReport(state).id,version:lastReport(state).version,workVersion:lastWork(state).version,decision:'accept',comment:'Проверено'},reviewer,'REPORT_ACCESS');
});

test('projection removes financial snapshots, hidden references and principal identities while retaining protected-process marker',()=>{
  let state=fixture();const serviceType=state.types.find(type=>type.id==='hop_service_plan')!;
  serviceType.fields.push({key:'privateBudget',label:'Закрытая сумма',type:'number',section:'finance'},{key:'providerOrganizationId',label:'Организация',type:'text',section:'utilities'});
  state.entities.find(entity=>entity.id==='service-a')!.data={privateBudget:987654,providerOrganizationId:'org-water'};
  state=execute(state,{action:'work.create',work:{...input}});state=execute(state,{action:'work.update',id:lastWork(state).id,version:1,status:'in_progress'});state=submit(draft(state));
  const limited=member('limited','org-manager',['overview','utilities','works']);const projection=filterWorkspace(state,limited),work=lastWork(projection);
  assert.equal(work.serviceProcess,true);assert.equal(work.planSnapshot!.plannedAmount,undefined);assert.equal(work.planSnapshot!.estimate,null);assert.deepEqual(work.planSnapshot!.estimateLines,[]);
  assert.equal(work.planSnapshot!.service!.data.privateBudget,undefined);assert.equal(work.planSnapshot!.service!.data.providerOrganizationId,null);
  assert.equal(work.createdByPrincipalId,undefined);assert.equal(lastReport(projection).createdByPrincipalId,'');assert.equal(lastReport(projection).rounds[0].submittedByPrincipalId,'');
  assert.equal(JSON.stringify(projection).includes('987654'),false);
  const noService=filterWorkspace(state,member('no-service','org-manager',['works']));
  assert.equal(lastWork(noService).serviceId,undefined);assert.equal(lastWork(noService).serviceProcess,true);assert.equal(lastWork(noService).planSnapshot!.service,null);assert.deepEqual(noService.workReports,[]);
  assert.equal(lastWork(state).planSnapshot!.service!.data.privateBudget,987654);
});

test('owner work projection and raw audit snapshots omit internal principal IDs without changing stored provenance',()=>{
  const state=review(submit(),'accept'), before=structuredClone(state), projection=filterWorkspace(state,OWNER);
  assert.equal(lastWork(projection).createdByPrincipalId,undefined);
  assert.equal(lastReport(projection).createdByPrincipalId,'');
  assert.equal(lastReport(projection).rounds[0].submittedByPrincipalId,'');
  assert.equal(lastReport(projection).rounds[0].reviewedByPrincipalId,null);
  assert.equal(lastReport(projection).createdBy,lastReport(state).createdBy);
  assert.equal(lastReport(projection).rounds[0].reviewedBy,lastReport(state).rounds[0].reviewedBy);
  const audit=projection.audit.filter(entry=>entry.action.startsWith('work.')||entry.action.startsWith('work-report.'));
  for(const entry of audit){
    const snapshots=JSON.stringify([entry.previous,entry.current]);
    assert.equal(snapshots.includes('createdByPrincipalId'),false);
    assert.equal(snapshots.includes('submittedByPrincipalId'),false);
    assert.equal(snapshots.includes('reviewedByPrincipalId'),false);
  }
  assert.equal(lastReport(state).createdByPrincipalId,OWNER.principalId);
  assert.equal(lastReport(state).rounds[0].reviewedByPrincipalId,OWNER.principalId);
  assert.deepEqual(state,before);
});

test('expense waits for accepted report and records its exact stable version without fabricating money',()=>{
  let state=submit();const work=lastWork(state);
  const entry={entityId:'building-18',fund:'current' as const,kind:'expense' as const,amount:1300,date:'2026-11-30',title:'Расход по акту',workId:work.id,source:'Финансовое основание'};
  rejection(state,{action:'ledger.create',entry});
  state=review(state,'accept');const report=lastReport(state),before=state.ledger.length;
  assert.equal(state.ledger.length,before);state=execute(state,{action:'ledger.create',entry});
  assert.equal(state.ledger.at(-1)!.acceptedReportId,report.id);assert.equal(state.ledger.at(-1)!.acceptedReportVersion,report.version);assert.equal(state.ledger.at(-1)!.amount,1300);
  rejection(state,{action:'ledger.create',entry:{...entry,acceptedReportId:'spoofed'}});
  const projected=filterWorkspace(state,member('finance','org-manager',['finance']));assert.equal(projected.ledger.at(-1)!.acceptedReportId,undefined);assert.equal(projected.ledger.at(-1)!.acceptedReportVersion,undefined);
});

test('client cannot inject provenance, plan snapshots, accepted report or workflow marker',()=>{
  for(const patch of [{planSnapshot:{}},{acceptedReportId:'r'},{serviceProcess:false},{createdByPrincipalId:'other'},{createdByOrganizationId:'org-lift'}]) rejection(fixture(),{action:'work.create',work:{...input,...patch}});
  const state=started();rejection(state,{action:'work.update',id:lastWork(state).id,version:lastWork(state).version,status:'in_progress',serviceId:null});
});

test('an unknown plan amount stays unknown through employee creation, persistence, start and owner projection',()=>{
  const staff=member('worker','org-manager',['overview','utilities','works']);
  let state=execute(fixture(),{action:'work.create',work:{...input,plannedAmount:null,estimateId:null}},staff);
  assert.equal(lastWork(state).plannedAmount,null);
  const stored=JSON.parse(JSON.stringify(state)) as WorkspaceState;
  assert.equal(lastWork(stored).plannedAmount,null);
  state=execute(stored,{action:'work.update',id:lastWork(stored).id,version:1,status:'in_progress'},staff);
  assert.equal(lastWork(state).planSnapshot!.plannedAmount,null);
  assert.equal(lastWork(filterWorkspace(state,OWNER)).plannedAmount,null);
  assert.equal(lastWork(filterWorkspace(state,OWNER)).planSnapshot!.plannedAmount,null);
});

test('an explicit zero plan remains zero and null does not relax amount validation or edit authorization',()=>{
  const staff=member('worker','org-manager',['overview','utilities','works']);
  let state=execute(fixture(),{action:'work.create',work:{...input,plannedAmount:0,estimateId:null}},staff);
  assert.equal(lastWork(state).plannedAmount,0);
  rejection(state,{action:'work.revise',id:lastWork(state).id,version:1,patch:{plannedAmount:null}},staff,'FORBIDDEN');
  state=execute(state,{action:'work.update',id:lastWork(state).id,version:1,status:'in_progress'},staff);
  assert.equal(lastWork(state).planSnapshot!.plannedAmount,0);
  for(const plannedAmount of [-1,'0','',undefined]) rejection(fixture(),{action:'work.create',work:{...input,plannedAmount}});
});
