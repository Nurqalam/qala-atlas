import test from 'node:test';
import assert from 'node:assert/strict';
import { canAccess, type AccessGrant } from '../lib/access.ts';
import { ALL_SECTIONS, authorizeMutation, authorizeUpload, filterWorkspace, organizationReferences } from '../lib/workspace-policy.ts';
import { getHouseRecordParents } from '../lib/house-passport-workspace.ts';
import { createSeedState } from '../lib/seed.ts';
import { houseOperationTypes } from '../lib/house-operations-catalog.ts';
import type { Entity, Mutation, SectionKey, WorkOrder, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';

const NOW='2026-11-27T08:00:00.000Z';
function fixture():WorkspaceState {
  const state=createSeedState(), base=state.entities.find(entity=>entity.id==='building-18')!;
  state.types.push(...structuredClone(houseOperationTypes.filter(type=>!state.types.some(known=>known.id===type.id))));
  const add=(id:string,typeId:string,parentId:string|null,visibility:Entity['visibility']='public')=>state.entities.push({...base,id,name:id,typeId,parentId,visibility,data:{}});
  add('audit-provider','organization','city-1');add('audit-hidden-provider','organization','city-1');add('audit-visible-provider','organization','building-18');
  for(const [id,type] of [['audit-defect','hop_defect'],['audit-estimate','hop_estimate'],['audit-contract','hop_contract']] as const) add(id,type,'building-18');
  add('audit-private-contract','hop_contract','building-18','staff');
  add('audit-outside-defect','hop_defect','building-19');
  state.works.push({id:'audit-work',entityId:'building-18',title:'Repair',description:'Repair scope',status:'planned',priority:'normal',contractorId:'audit-hidden-provider',dueDate:'2026-12-01',plannedAmount:500,actualAmount:0,acceptedAt:null,source:'Test',version:1,defectId:'audit-defect',estimateId:'audit-estimate',contractId:'audit-contract',acceptanceDocumentId:'audit-act'});
  state.documents.push({id:'audit-act',entityId:'building-18',workId:'audit-work',title:'Acceptance act',category:'Act',filename:'act.pdf',uploadedAt:NOW,validUntil:null,visibility:'staff',source:'Test',fileKey:'private/key',mime:'application/pdf',size:10,version:1});
  state.tariffs.push({id:'audit-tariff',entityId:'building-18',providerId:'audit-hidden-provider',service:'Service',rate:10,unit:'KZT',validFrom:'2026-01-01',validTo:null,category:'Residential',basis:'Agreement',demo:false,version:1});
  return state;
}
function session(modules:SectionKey[]=[...ALL_SECTIONS],role:'manager'|'lift'|'resident'='manager'):WorkspaceSession {
  return {principalId:'audit-member',email:'audit@example.test',actor:'Auditor',workspaceId:'ws_'+'a'.repeat(32),ownerId:'owner',isOwner:false,membership:{id:'member',workspaceId:'ws_'+'a'.repeat(32),principalId:'audit-member',email:'audit@example.test',organizationId:'audit-provider',role,entityIds:['building-18'],modules,validFrom:'2020-01-01T00:00:00.000Z',validTo:null,revokedAt:null,version:1,createdBy:'owner'}};
}
const denied=(state:WorkspaceState,user:WorkspaceSession,mutation:Mutation)=>assert.throws(()=>authorizeMutation(state,user,mutation),error=>!!error&&typeof error==='object'&&'status' in error&&[403,404].includes(Number(error.status)));
function workInput(state:WorkspaceState):Extract<Mutation,{action:'work.create'}>['work'] {
  const work=state.works.find(item=>item.id==='audit-work')!;
  return {entityId:work.entityId,title:work.title,description:work.description,status:'planned',priority:'normal',contractorId:null,dueDate:work.dueDate,plannedAmount:0,actualAmount:0,source:'Test'};
}

test('access periods compare instants, reject invalid calendar dates, and preserve inclusive start/exclusive end',()=>{
  const state=fixture(), grant:AccessGrant={principalId:'audit-member',role:'manager',entityIds:['building-18'],modules:['overview'],validFrom:'2026-11-27T13:00:00+05:00',validTo:null};
  assert.equal(canAccess(state,[grant],'audit-member','building-18','overview','read',NOW),true);
  assert.equal(canAccess(state,[{...grant,validTo:'2026-11-27T13:00:00+05:00'}],'audit-member','building-18','overview','read',NOW),false);
  for(const invalid of ['','invalid','2026-02-30','2026-11-27T08:00:00']) {
    assert.equal(canAccess(state,[{...grant,validFrom:invalid}],'audit-member','building-18','overview','read',NOW),false,invalid);
    assert.equal(canAccess(state,[{...grant,validTo:invalid}],'audit-member','building-18','overview','read',NOW),false,invalid);
  }
  assert.equal(canAccess(state,[grant],'audit-member','building-18','overview','read','invalid'),false);
});

test('organization references use the same strict calendar and instant boundaries as object permissions',()=>{
  const state=fixture(), user=session();
  for(const patch of [{validFrom:'2020-02-30T00:00:00Z'},{validTo:'2099-02-30T00:00:00Z'},{validFrom:'2020-01-01T00:00:00'},{validTo:''}]) {
    const invalid={...user,membership:{...user.membership!,...patch}};
    assert.deepEqual(organizationReferences(state,invalid,NOW),[],JSON.stringify(patch));
  }
  const atStart={...user,membership:{...user.membership!,validFrom:'2026-11-27T13:00:00+05:00'}};
  assert.deepEqual(organizationReferences(state,atStart,NOW),[{id:'audit-provider',name:'audit-provider'}]);
  assert.deepEqual(organizationReferences(state,{...atStart,membership:{...atStart.membership,validTo:'2026-11-27T13:00:00+05:00'}},NOW),[]);
});

test('new organization references require assigned or visible organizations, while unchanged hidden references remain editable',()=>{
  const state=fixture(), user=session(['overview','works','utilities'],'lift');
  for(const contractorId of ['audit-provider','audit-visible-provider']) assert.doesNotThrow(()=>authorizeMutation(state,user,{action:'work.create',work:{...workInput(state),contractorId}}));
  denied(state,user,{action:'work.create',work:{...workInput(state),contractorId:'audit-hidden-provider'}});
  const tariff={entityId:'building-18',providerId:'audit-provider',service:'New service',rate:5,unit:'KZT',validFrom:'2026-01-01',validTo:null,category:'Residential',basis:'Agreement'};
  assert.doesNotThrow(()=>authorizeMutation(state,user,{action:'tariff.create',tariff}));
  denied(state,user,{action:'tariff.create',tariff:{...tariff,providerId:'audit-hidden-provider'}});
  assert.doesNotThrow(()=>authorizeMutation(state,user,{action:'tariff.update',id:'audit-tariff',version:1,patch:{rate:20}}));
  assert.doesNotThrow(()=>authorizeMutation(state,user,{action:'tariff.update',id:'audit-tariff',version:1,patch:{providerId:'audit-hidden-provider',rate:20}}));
  denied(state,user,{action:'tariff.update',id:'audit-tariff',version:1,patch:{providerId:'unknown'}});
  assert.doesNotThrow(()=>authorizeMutation(state,user,{action:'work.revise',id:'audit-work',version:1,patch:{dueDate:'2026-12-02'}}));
  assert.doesNotThrow(()=>authorizeMutation(state,user,{action:'work.revise',id:'audit-work',version:1,patch:{contractorId:'audit-hidden-provider'}}));
});

test('work revisions preserve financial and linked-section permissions, including clearing a hidden estimate',()=>{
  const state=fixture(), user=session(['overview','works','condition'],'lift');
  for(const patch of [{plannedAmount:0},{plannedAmount:500},{estimateId:null},{estimateId:'audit-estimate'}]) {
    if(patch.estimateId==='audit-estimate') continue; // Sending an unchanged identifier does not mutate it.
    denied(state,user,{action:'work.revise',id:'audit-work',version:1,patch});
  }
  denied(state,user,{action:'work.create',work:{...workInput(state),estimateId:'audit-estimate'}});
  assert.doesNotThrow(()=>authorizeMutation(state,user,{action:'work.create',work:{...workInput(state),defectId:'audit-defect',contractId:'audit-contract'}}));
  denied(state,session(['overview','works']),{action:'work.create',work:{...workInput(state),defectId:'audit-defect'}});
  denied(state,user,{action:'work.create',work:{...workInput(state),defectId:'audit-outside-defect'}});
  assert.doesNotThrow(()=>authorizeMutation(state,session(),{action:'work.revise',id:'audit-work',version:1,patch:{plannedAmount:600}}));
});

test('completion checks acceptance role and document visibility independently',()=>{
  const state=fixture();
  denied(state,session(['overview','works','documents'],'lift'),{action:'work.update',id:'audit-work',version:1,status:'completed',acceptanceBasis:'Act accepted'});
  denied(state,session(['overview','works']),{action:'work.update',id:'audit-work',version:1,status:'completed',acceptanceDocumentId:'audit-act'});
  assert.doesNotThrow(()=>authorizeMutation(state,session(['overview','works','documents']),{action:'work.update',id:'audit-work',version:1,status:'completed',acceptanceDocumentId:'audit-act'}));
  denied(state,session(['overview','works','documents']),{action:'work.update',id:'audit-work',version:1,status:'completed',acceptanceDocumentId:'missing'});
});

test('document upload cannot create an invisible work association or cross the exact object boundary',()=>{
  const state=fixture();
  assert.doesNotThrow(()=>authorizeUpload(state,session(['overview','works','documents']),'building-18','staff','audit-work'));
  assert.throws(()=>authorizeUpload(state,session(['overview','documents']),'building-18','staff','audit-work'),{code:'WORK_ACCESS'});
  assert.throws(()=>authorizeUpload(state,session(['overview','works','documents']),'meter-water-a','staff','audit-work'),{code:'WORK_ACCESS'});
  assert.throws(()=>authorizeUpload(state,session(['overview','works','documents']),'building-18','members','audit-work'),{code:'VISIBILITY'});
});

test('filtered work links, organization references and document-work links cannot expose hidden sections',()=>{
  const state=fixture(), before=structuredClone(state);
  const limited=filterWorkspace(state,session(['overview','works','utilities'],'lift'));
  const work=limited.works.find(item=>item.id==='audit-work')!;
  assert.equal(work.estimateId,undefined);assert.equal(work.defectId,undefined);assert.equal(work.contractId,'audit-contract');
  assert.equal(work.acceptanceDocumentId,undefined);assert.equal(work.contractorId,null);assert.equal(work.contractorRestricted,true);
  assert.equal(work.plannedAmount,0);assert.equal(work.costsRestricted,true);
  const tariff=limited.tariffs.find(item=>item.id==='audit-tariff')!;assert.equal(tariff.providerId,'');assert.equal(tariff.providerRestricted,true);
  state.works.find(item=>item.id==='audit-work')!.contractorId='audit-provider';
  state.tariffs.find(item=>item.id==='audit-tariff')!.providerId='audit-provider';
  const assigned=filterWorkspace(state,session(['overview','works','utilities'],'lift'));
  assert.equal(assigned.works.find(item=>item.id==='audit-work')!.contractorId,'audit-provider');
  assert.equal(assigned.tariffs.find(item=>item.id==='audit-tariff')!.providerId,'audit-provider');
  const documents=filterWorkspace(before,session(['overview','documents'])).documents;
  const doc=documents.find(item=>item.id==='audit-act')!;assert.equal(doc.workId,undefined);assert.equal(doc.fileKey,null);
  const resident=filterWorkspace(before,session(['overview','works','documents','finance'],'resident')).works.find(item=>item.id==='audit-work')!;
  assert.equal(resident.acceptanceDocumentId,undefined);
  assert.deepEqual(before.works.find(item=>item.id==='audit-work')!.acceptanceDocumentId,'audit-act');
});

test('a finance-only participant may record cash but cannot associate an unreadable work',()=>{
  const state=fixture(), user=session(['overview','finance']);
  const entry={entityId:'building-18',fund:'current' as const,kind:'expense' as const,amount:10,date:'2026-11-27',title:'Expense',workId:null,source:'Test'};
  assert.doesNotThrow(()=>authorizeMutation(state,user,{action:'ledger.create',entry}));
  denied(state,user,{action:'ledger.create',entry:{...entry,workId:'audit-work'}});
  state.ledger.push({...entry,id:'audit-expense',workId:'audit-work'});
  assert.equal(filterWorkspace(state,user).ledger.find(item=>item.id==='audit-expense')!.workId,null);
});

test('house parent choices stop at direct and deep nested buildings while own estimates remain available',()=>{
  const state=fixture(), base=state.entities.find(entity=>entity.id==='building-18')!;
  state.entities.push({...base,id:'nested-house',typeId:'geo_building',parentId:'audit-defect'}, {...base,id:'nested-estimate',typeId:'hop_estimate',parentId:'nested-house'});
  const parents=getHouseRecordParents(state,'building-18','hop_estimate_line').map(entity=>entity.id);
  assert.ok(parents.includes('audit-estimate'));assert.ok(!parents.includes('nested-estimate'));
  assert.ok(!getHouseRecordParents(state,'building-18','hop_network_asset').some(entity=>entity.id==='nested-house'));
  assert.deepEqual(getHouseRecordParents(state,'nested-house','hop_estimate_line').map(entity=>entity.id),['nested-estimate']);
});
