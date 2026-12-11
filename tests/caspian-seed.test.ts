import test from 'node:test';
import assert from 'node:assert/strict';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';
import { applyMutation } from '../lib/domain.ts';
import { filterWorkspace } from '../lib/workspace-policy.ts';
import { isHouseOperationsSchemaComplete } from '../lib/house-operations-catalog.ts';
import { accountDefinitions, caseDefinitions, caspianStructuralCoverage, createCaspianState, originalDefinitions } from '../lib/caspian-seed.ts';

const NOW='2026-12-08T12:00:00.000Z';
const session=(key:string):WorkspaceSession=>{
  const definition=accountDefinitions.find(a=>a.key===key)!;
  const membership={id:'member-'+key,workspaceId:'workspace',principalId:'principal-'+key,email:definition.email,organizationId:definition.organizationId,role:definition.role,entityIds:definition.roots,modules:definition.modules,validFrom:'2026-12-01T00:00:00.000Z',validTo:null,revokedAt:null,version:1,createdBy:'admin'};
  return {principalId:membership.principalId,email:membership.email,actor:definition.label,workspaceId:'workspace',ownerId:'admin',isOwner:false,membership};
};

test('Caspian fixture uses ordinary editable records and does not bring old data or fabricate process outcomes',()=>{
  const state=createCaspianState({createdAt:NOW});
  assert.equal(isHouseOperationsSchemaComplete(state.types),true);
  assert.equal(state.entities.filter(e=>e.typeId==='building').length,4);
  assert.equal(state.entities.filter(e=>e.typeId==='facility'&&e.data.geo_synthetic_geometry).length,3);
  assert.equal(new Set(state.entities.map(e=>e.id)).size,state.entities.length);
  assert.equal(state.entities.some(e=>e.id==='block-samal'||e.name.includes('Самал')),false);
  for(const entity of state.entities) assert.doesNotThrow(()=>applyMutation(state,{action:'entity.update',id:entity.id,version:entity.version,patch:{data:entity.data}},'Проверяющий',NOW),entity.id);
  for(const collection of ['works','documents','ledger','tariffs','readings','workReports','requests','mandates','recurringPlans'] as const) assert.equal(state[collection]?.length??0,0,collection+' must be created through real commands');
  const coverage=caspianStructuralCoverage(state);
  assert.equal(coverage.modules.length,24);assert.ok(coverage.modules.every(m=>m.recordIds.length));
  assert.equal(coverage.types.length,28);
  assert.deepEqual(coverage.types.filter(t=>!t.recordIds.length).map(t=>t.id),['hop_charge_period']);
  assert.equal(coverage.templates.length,74);
  for(const template of coverage.templates) if(template.status==='applicable') assert.ok(state.entities.some(e=>e.id===template.recordId));else assert.ok(template.reason.length>20);
  assert.equal(caseDefinitions.length,12);assert.ok(coverage.cases.every(c=>c.actualRecordIds.length===c.recordIds.length));
  assert.equal(originalDefinitions.length,40);assert.equal(new Set(originalDefinitions.map(d=>d.key)).size,40);
  assert.ok(originalDefinitions.every(d=>state.entities.some(e=>e.id===d.entityId)));
  for(const estimate of state.entities.filter(e=>e.typeId==='hop_estimate')){
    const lines=state.entities.filter(e=>e.parentId===estimate.id&&e.typeId==='hop_estimate_line');
    assert.equal(lines.reduce((total,line)=>total+Number(line.data.lineTotal),0),estimate.data.documentTotal,estimate.id);
    for(const line of lines)assert.equal(Number(line.data.quantity)*Number(line.data.unitPrice),line.data.lineTotal,line.id);
  }
});

test('separate commercial and lift scopes project only their own structures and geometry',()=>{
  const state=createCaspianState(NOW);
  for(const key of ['office','shop','lift','resident','unassigned']){
    const projection=filterWorkspace(state,session(key));
    if(key==='office'){assert.ok(projection.entities.some(e=>e.id==='CS28-OFFICE'));assert.ok(projection.entities.some(e=>e.id==='CS28-PLOT-OFFICE'));assert.equal(projection.entities.some(e=>e.id==='CS28-SHOP'),false);assert.equal(projection.entities.some(e=>e.typeId==='building'),false);}
    if(key==='shop'){assert.ok(projection.entities.some(e=>e.id==='CS28-SHOP'));assert.equal(projection.entities.some(e=>e.id==='CS28-OFFICE'),false);}
    if(key==='lift'){assert.ok(projection.entities.some(e=>e.id==='SVC-H1-LIFT'));assert.equal(projection.entities.some(e=>e.id==='CS28-H1'),false);assert.equal(projection.entities.some(e=>e.id==='ACCOUNT-H3-CURRENT'),false);assert.equal(projection.entities.some(e=>e.id==='CS28-H2'),false);}
    if(key==='resident'){assert.ok(projection.entities.some(e=>e.id==='CS28-H2'));assert.equal(projection.entities.some(e=>e.id==='CS28-H1'),false);}
    if(key==='unassigned')assert.equal(projection.entities.length,0);
  }
});

test('optional absent equipment is explicitly excluded from service assignment',()=>{
  const state=createCaspianState(NOW),coverage=caspianStructuralCoverage(state);
  for(const templateId of ['engineering:6','engineering:7','lifts:5','sanitation:5','energy:3']){
    const row=coverage.templates.find(t=>t.templateId===templateId)!;assert.equal(row.status,'not_applicable');assert.equal(row.recordId,null);
  }
  assert.equal(state.entities.some(e=>e.typeId==='lift'&&e.parentId==='CS28-H4'),false);
  assert.match(String(state.entities.find(e=>e.id==='CS28-H4')!.data.accessibility),/нет/u);
});

test('case navigation lists cannot disclose foreign, removed, malformed or unprojected record IDs',()=>{
  const state=createCaspianState(NOW),record=state.entities.find(e=>e.id==='CS28-OFFICE-C01')!;
  const foreign='CS28-SHOP',own='FACILITY-OFFICE';
  record.data.caseRecordIds=JSON.stringify([foreign,own,'missing-original','hop_facility_asset',own]);
  const before=structuredClone(state);
  const projected=filterWorkspace(state,session('office')).entities.find(e=>e.id===record.id)!;
  assert.deepEqual(JSON.parse(String(projected.data.caseRecordIds)),[own]);assert.deepEqual(state,before);
  for(const invalid of ['{broken',JSON.stringify({id:own}),JSON.stringify(new Array(501).fill(own))]){
    record.data.caseRecordIds=invalid;
    assert.equal(filterWorkspace(state,session('office')).entities.find(e=>e.id===record.id)!.data.caseRecordIds,'[]');
  }
});
