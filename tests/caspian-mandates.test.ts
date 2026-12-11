import test from 'node:test';
import assert from 'node:assert/strict';
import type { MandateInput } from '../lib/mandate-contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';
import { accountDefinitions, createCaspianState } from '../lib/caspian-seed.ts';
import { applyMandateMutation, canReadMandate, validateStoredMandates } from '../lib/mandates.ts';

const NOW='2026-12-08T12:00:00.000Z';
const owner:WorkspaceSession={principalId:'admin',ownerId:'admin',email:'admin@synthetic.invalid',actor:'Администратор',workspaceId:'workspace',isOwner:true,membership:null};
const office=accountDefinitions.find(a=>a.key==='office')!;
function fixture(){
  const state=createCaspianState(NOW);
  const membership={id:'member-office',workspaceId:'workspace',principalId:'principal-office',email:office.email,organizationId:office.organizationId,role:office.role,entityIds:office.roots,modules:office.modules,validFrom:'2026-12-01T00:00:00.000Z',validTo:null,revokedAt:null,version:1,createdBy:'admin'};
  const subject:WorkspaceSession={...owner,principalId:membership.principalId,email:membership.email,actor:office.label,isOwner:false,membership};
  state.organizationAssignments=[{id:'assign-office',organizationId:'ORG-OFFICE',entityIds:office.roots,modules:office.modules,validFrom:'2026-12-01T00:00:00.000Z',validTo:null,revokedAt:null,version:1,updatedAt:NOW,createdBy:'admin',updatedBy:'admin',source:'Учебное назначение'}];
  for(const [id,entityId] of [['original-office','FACILITY-OFFICE'],['original-shop','CS28-SHOP']])state.documents.push({id,entityId,title:'Unit fixture original',category:'Основание',filename:id+'.pdf',mime:'application/pdf',size:100,uploadedAt:NOW,validUntil:null,visibility:'members',source:'Изолированная проверка',fileKey:'unit/'+id,version:1,demo:false});
  const input:MandateInput={subjectId:membership.id,organizationId:'ORG-OFFICE',houseIds:['CS28-OFFICE'],functionKind:'representative',basisKind:'power_of_attorney',basisDetails:'УЧЕБНАЯ доверенность TEST-OFFICE',basisDate:'2026-12-01',validFrom:'2026-12-01',validTo:'2027-06-01',scope:'Собственные данные и документы офиса',restrictions:'Чужие объекты исключены; технические права отдельно',documentIds:['original-office'],multiHouseBasis:'',delegationBasis:'',actingReason:'',actingCouncilBasis:'',parentPowerEndsOn:null};
  return {state,membership,subject,input};
}

test('standalone office representative completes ordinary mandate commands without changing grants',()=>{
  const f=fixture(),assignments=structuredClone(f.state.organizationAssignments);
  let result=applyMandateMutation(f.state,f.subject,{action:'mandate.create',version:0,input:f.input,clientSubmissionId:crypto.randomUUID()},f.membership,NOW);
  let mandate=result.state.mandates!.at(-1)!;
  result=applyMandateMutation(result.state,f.subject,{action:'mandate.submit',id:mandate.id,version:mandate.version},f.membership,NOW);mandate=result.state.mandates!.at(-1)!;
  result=applyMandateMutation(result.state,owner,{action:'mandate.review',id:mandate.id,version:mandate.version,decision:'checked',reason:'Проверка учебного комплекта независимым участником'},f.membership,NOW);
  validateStoredMandates(result.state);mandate=result.state.mandates!.at(-1)!;
  assert.equal(mandate.status,'checked');assert.deepEqual(mandate.history.map(e=>e.kind),['created','submitted','checked']);assert.deepEqual(result.state.organizationAssignments,assignments);
  assert.equal(canReadMandate(result.state,{...f.subject,membership:{...f.membership,entityIds:['CS28-SHOP']}},mandate,NOW),false);
});

test('commercial mandate classification never accepts house functions, unrelated originals or utility-only objects',()=>{
  const f=fixture();
  for(const input of [{...f.input,functionKind:'chair' as const},{...f.input,documentIds:['original-shop']},{...f.input,houseIds:['CS28-UTILITY']}]) assert.throws(()=>applyMandateMutation(f.state,f.subject,{action:'mandate.create',version:0,input,clientSubmissionId:crypto.randomUUID()},f.membership,NOW),{code:'MANDATE_ACCESS'});
  assert.equal(f.state.mandates?.length??0,0);
});
