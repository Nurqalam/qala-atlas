import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMutation, DomainError, financialSummary } from '../lib/domain.ts';
import { getCommitmentSettlement, OperationsError, readingHistory } from '../lib/operations.ts';
import { getHouseScopeId, isWithinHouseScope, isWorkReferenceInScope } from '../lib/house-scope.ts';
import { houseOperationTypes } from '../lib/house-operations-catalog.ts';
import { createSeedState } from '../lib/seed.ts';
import type { DocumentRecord, Entity, LedgerEntryInput, Mutation, WorkspaceState } from '../lib/contracts.ts';

const NOW = '2026-11-27T08:00:00.000Z';
const act = (state: WorkspaceState, mutation: Mutation) => applyMutation(state, mutation, 'Проверка цепочки', NOW);
function record(id: string, typeId: string, parentId = 'building-18'): Entity {
  return { id, typeId, parentId, name: id, description: '', address: '', status: 'active', visibility: 'staff', data: {}, source: 'Документ испытания', verified: false, updatedAt: NOW, version: 1 };
}
function fixture() {
  const state = createSeedState(); state.types.push(...structuredClone(houseOperationTypes));
  state.entities.push(record('defect-a', 'hop_defect'), record('estimate-a', 'hop_estimate'), record('contract-a', 'hop_contract'), record('defect-b', 'hop_defect', 'building-19'), record('estimate-b', 'hop_estimate', 'building-19'));
  return state;
}
const newWork = (patch: Record<string, unknown> = {}): Extract<Mutation, {action:'work.create'}>['work'] => ({ entityId: 'roof-18', title: 'Ремонт по дефектному акту', description: 'Примыкание кровли', status: 'planned', priority: 'normal', contractorId: 'org-contractor', dueDate: '2027-01-15', plannedAmount: 1000, actualAmount: 0, source: 'План ремонта', defectId: 'defect-a', estimateId: 'estimate-a', contractId: 'contract-a', ...patch });
function rejectUnchanged(state: WorkspaceState, mutation: unknown, code = 'VALIDATION') {
  const before = structuredClone(state), payload = structuredClone(mutation);
  assert.throws(() => act(state, mutation as Mutation), (error: unknown) => (error instanceof DomainError || error instanceof OperationsError) && error.code === code);
  assert.deepEqual(state, before); assert.deepEqual(mutation, payload);
}
function doc(workId: string, entityId = 'roof-18'): Omit<DocumentRecord, 'id'|'version'|'uploadedAt'> {
  return { workId, entityId, title: 'Акт выполненных работ', category: 'Акт', filename: 'act.pdf', validUntil: null, visibility: 'staff', source: 'Приёмочная комиссия', fileKey: 'local-act.pdf', mime: 'application/pdf', size: 100 };
}
const expense = (patch: Partial<LedgerEntryInput> = {}): LedgerEntryInput => ({ entityId: 'building-18', fund: 'current', kind: 'expense', amount: 150000, date: '2026-11-27', title: 'Оплата по обязательству', workId: 'work-lift-18', commitmentId: 'fin-4', source: 'Платёжный документ', ...patch });

test('typed workflow connects defect, estimate and contract without creating money or changing source records', () => {
  const before = fixture(), input = newWork(); const state = act(before, {action:'work.create',work:input});
  const work = state.works.at(-1)!;
  assert.equal(work.defectId, 'defect-a'); assert.equal(work.estimateId, 'estimate-a'); assert.equal(work.contractId, 'contract-a');
  assert.equal(work.acceptedAt, null); assert.equal(work.version, 1); assert.deepEqual(state.ledger, before.ledger);
  assert.deepEqual(before.works, createSeedState().works); assert.deepEqual(input, newWork());
  for (const patch of [{defectId:'estimate-a'}, {defectId:'defect-b'}, {estimateId:'estimate-b'}, {contractId:''}]) rejectUnchanged(before, {action:'work.create',work:newWork(patch)});
  rejectUnchanged(before, {action:'work.create',work:newWork({estimateId:'missing'})}, 'NOT_FOUND');
});

test('work revision changes plans atomically, preserves hidden or omitted fields and rejects stale or server-owned data', () => {
  let state = act(fixture(), {action:'work.create',work:newWork()}); const work = state.works.at(-1)!;
  state = act(state, {action:'work.revise',id:work.id,version:1,patch:{dueDate:'2027-02-01',priority:'high',description:'Уточнённый объём'}});
  const changed = state.works.at(-1)!;
  assert.equal(changed.version, 2); assert.equal(changed.dueDate, '2027-02-01'); assert.equal(changed.estimateId, work.estimateId); assert.equal(changed.plannedAmount, 1000);
  assert.equal((state.audit.at(-1)!.previous as typeof work).dueDate, '2027-01-15'); assert.equal(state.revision, 3);
  rejectUnchanged(state, {action:'work.revise',id:work.id,version:1,patch:{title:'Устарело'}}, 'CONFLICT');
  for (const patch of [{}, {entityId:'building-19'}, {actualAmount:200}, {status:'completed'}, {dueDate:'2027-02-30'}, {estimateId:'estimate-b'}]) rejectUnchanged(state, {action:'work.revise',id:work.id,version:2,patch});
});

test('acceptance requires an explicit basis or a document belonging to this exact work', () => {
  let state = act(fixture(), {action:'work.create',work:newWork()}); const id = state.works.at(-1)!.id;
  state = act(state, {action:'work.update',id,version:1,status:'in_progress'});
  state = act(state, {action:'work.update',id,version:2,status:'acceptance'});
  rejectUnchanged(state, {action:'work.update',id,version:3,status:'completed'});
  rejectUnchanged(state, {action:'work.update',id,version:3,status:'completed',acceptanceBasis:42});
  const accepted = act(state, {action:'work.update',id,version:3,status:'completed',acceptanceBasis:' Акт № 14 от 27.11.2026 '});
  assert.equal(accepted.works.at(-1)!.acceptanceBasis, 'Акт № 14 от 27.11.2026'); assert.equal(accepted.works.at(-1)!.acceptedAt, NOW);
  assert.deepEqual(accepted.ledger, state.ledger);
  rejectUnchanged(accepted, {action:'work.revise',id,version:4,patch:{title:'Изменение принятой работы'}});
  rejectUnchanged(state, {action:'work.update',id,version:3,status:'completed',acceptanceDocumentId:state.documents[0].id});
  state = act(state, {action:'document.add',document:doc(id)}); const documentId = state.documents.at(-1)!.id;
  const byDocument = act(state, {action:'work.update',id,version:3,status:'completed',acceptanceDocumentId:documentId});
  assert.equal(byDocument.works.at(-1)!.acceptanceDocumentId, documentId); assert.equal(byDocument.works.at(-1)!.acceptanceBasis, null);
});

test('documents retain exact work identity when several jobs share one asset', () => {
  let state = act(fixture(), {action:'work.create',work:newWork()}); const a = state.works.at(-1)!.id;
  state = act(state, {action:'work.create',work:newWork({title:'Другая работа'})}); const b = state.works.at(-1)!.id;
  state = act(state, {action:'document.add',document:doc(a)});
  assert.equal(state.documents.at(-1)!.workId, a); assert.notEqual(state.documents.at(-1)!.workId, b);
  rejectUnchanged(state, {action:'document.add',document:doc(a,'building-18')});
  rejectUnchanged(state, {action:'document.add',document:doc('unknown')}, 'NOT_FOUND');
});

test('entity reparenting and type conversion cannot invalidate existing work references or payment history', () => {
  let state = act(fixture(), {action:'work.create',work:newWork()});
  for (const [id, patch] of [['estimate-a',{parentId:'building-19'}], ['estimate-a',{typeId:'hop_contract'}], ['roof-18',{parentId:'building-19'}]] as const) {
    rejectUnchanged(state, {action:'entity.update',id,version:1,patch});
  }
  rejectUnchanged(createSeedState(), {action:'entity.update',id:'lift-18-2',version:1,patch:{parentId:'building-19'}});
  rejectUnchanged(state, {action:'entity.update',id:'building-19',version:1,patch:{parentId:'building-18'}});
  state = act(state, {action:'work.revise',id:state.works.at(-1)!.id,version:1,patch:{estimateId:null}});
  assert.doesNotThrow(() => act(state, {action:'entity.update',id:'estimate-a',version:1,patch:{parentId:'building-19'}}));
});

test('house boundary survives malformed nested houses and explicit shared city infrastructure stays separate', () => {
  const state = fixture(); state.entities.find(entity => entity.id === 'building-19')!.parentId = 'building-18';
  assert.equal(getHouseScopeId(state,'defect-b'),'building-19'); assert.equal(isWithinHouseScope(state,'defect-b','building-18'),false);
  assert.equal(isWorkReferenceInScope(state,'roof-18','defect-b'),false);
  state.entities.push(record('network-estimate','hop_estimate','network-water-1'));
  assert.equal(isWorkReferenceInScope(state,'network-water-1','network-estimate'),true);
  assert.equal(isWorkReferenceInScope(state,'network-water-1','estimate-a'),false);
  state.works.push({...state.works[0],id:'foreign-work',entityId:'building-19'});
  rejectUnchanged(state,{action:'ledger.create',entry:expense({workId:'foreign-work',commitmentId:null})});
  state.ledger.push({...state.ledger[0],id:'foreign-opening',entityId:'building-19',amount:999});
  assert.equal(financialSummary(state,'building-18').total,financialSummary(createSeedState(),'building-18').total);
});

test('explicit partial and full settlement release exactly the amount paid without double reserving cash', () => {
  const original = createSeedState(), before = financialSummary(original,'building-18');
  let state = act(original,{action:'ledger.create',entry:expense()});
  assert.deepEqual(getCommitmentSettlement(state,'fin-4'),{settledAmount:150000,remainingAmount:280000,paymentCount:1});
  assert.equal(financialSummary(state,'building-18').funds.current.available,before.funds.current.available);
  assert.equal(financialSummary(state,'building-18').funds.current.commitmentsAsOf,'2026-11-27');
  state = act(state,{action:'ledger.create',entry:expense({amount:280000})});
  assert.deepEqual(getCommitmentSettlement(state,'fin-4'),{settledAmount:430000,remainingAmount:0,paymentCount:2});
  assert.equal(financialSummary(state,'building-18').funds.current.commitments,before.funds.current.commitments-430000);
  assert.equal(financialSummary(state,'building-18').current,before.current-430000);
  rejectUnchanged(state,{action:'ledger.create',entry:expense({amount:0.01})});
  assert.equal(original.ledger.length,8);
});

test('same workId alone never guesses which obligation to settle', () => {
  const state = act(createSeedState(),{action:'ledger.create',entry:expense({commitmentId:null})});
  assert.deepEqual(getCommitmentSettlement(state,'fin-4'),{settledAmount:0,remainingAmount:430000,paymentCount:0});
  assert.equal(financialSummary(state,'building-18').funds.current.available,5480000);
});

test('settlement rejects other funds, objects, jobs, invalid dates, non-expenses and overpayment atomically', () => {
  const state = createSeedState();
  for (const patch of [{fund:'savings'}, {entityId:'building-19'}, {workId:'work-roof-18'}, {kind:'income'}, {kind:'commitment'}, {date:'2026-11-25'}, {amount:430000.01}]) rejectUnchanged(state,{action:'ledger.create',entry:expense(patch as Partial<LedgerEntryInput>)});
  rejectUnchanged(state,{action:'ledger.create',entry:expense({commitmentId:'fin-1'})},'NOT_FOUND');
  rejectUnchanged(state,{action:'ledger.create',entry:expense({commitmentId:'unknown'})},'NOT_FOUND');
  const voided=act(state,{action:'ledger.void',id:'fin-4',version:1,reason:'Отменено основание'});
  rejectUnchanged(voided,{action:'ledger.create',entry:expense()});
});

test('voiding settlement restores its obligation; an obligation with active settlement cannot be voided', () => {
  let state=act(createSeedState(),{action:'ledger.create',entry:expense()}); const payment=state.ledger.at(-1)!;
  rejectUnchanged(state,{action:'ledger.void',id:'fin-4',version:1,reason:'Ошибка'});
  state=act(state,{action:'ledger.void',id:payment.id,version:1,reason:'Возврат ошибочной записи'});
  assert.deepEqual(getCommitmentSettlement(state,'fin-4'),{settledAmount:0,remainingAmount:430000,paymentCount:0});
  assert.deepEqual(financialSummary(state,'building-18'),financialSummary(createSeedState(),'building-18'));
  state=act(state,{action:'ledger.void',id:'fin-4',version:1,reason:'Отменено основание'});
  assert.equal(getCommitmentSettlement(state,'fin-4'),null); assert.equal(state.ledger.find(entry=>entry.id===payment.id)!.commitmentId,'fin-4');
});

test('settlement preserves exact cents across fractional payments', () => {
  let state=act(createSeedState(),{action:'ledger.create',entry:expense({kind:'commitment',amount:0.3,commitmentId:null,title:'Дробное обязательство'})});
  const commitmentId=state.ledger.at(-1)!.id;
  state=act(state,{action:'ledger.create',entry:expense({amount:0.1,commitmentId})});
  state=act(state,{action:'ledger.create',entry:expense({amount:0.2,commitmentId})});
  assert.deepEqual(getCommitmentSettlement(state,commitmentId),{settledAmount:0.3,remainingAmount:0,paymentCount:2});
});

test('meter baseline and type changes cannot corrupt already recorded readings', () => {
  let state=createSeedState(); const type=state.types.find(type=>type.id==='meter')!;
  type.fields.push({key:'initialReading',label:'Начальное показание',type:'number',section:'utilities'},{key:'initialReadingDate',label:'Дата начального показания',type:'date',section:'utilities'});
  state.types.push({...structuredClone(type),id:'meter_clone',label:'Другой тип'});
  state=act(state,{action:'reading.create',reading:{meterId:'meter-water-a',date:'2026-11-20',value:100,source:'Показание'}});
  rejectUnchanged(state,{action:'entity.update',id:'meter-water-a',version:1,patch:{data:{initialReading:101}}});
  rejectUnchanged(state,{action:'entity.update',id:'meter-water-a',version:1,patch:{data:{initialReading:90,initialReadingDate:'2026-11-21'}}});
  rejectUnchanged(state,{action:'entity.update',id:'meter-water-a',version:1,patch:{typeId:'meter_clone'}});
  state=act(state,{action:'entity.update',id:'meter-water-a',version:1,patch:{data:{initialReading:90,initialReadingDate:'2026-11-01'}}});
  assert.equal(readingHistory(state,'meter-water-a')[0].consumption,10);
});

test('provider type cannot orphan existing tariff identity', () => {
  const state=createSeedState(); const type=state.types.find(type=>type.id==='organization')!;
  state.types.push({...structuredClone(type),id:'supplier_other',label:'Другой объект'});
  rejectUnchanged(state,{action:'entity.update',id:'org-water',version:1,patch:{typeId:'supplier_other'}});
});
