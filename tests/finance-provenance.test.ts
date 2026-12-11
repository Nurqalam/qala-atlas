import test from 'node:test';
import assert from 'node:assert/strict';
import { financialSummary } from '../lib/domain.ts';
import { createSeedState } from '../lib/seed.ts';
import type { LedgerEntry } from '../lib/contracts.ts';

function entry(patch: Partial<LedgerEntry> = {}): LedgerEntry {
  return {id:'entry',entityId:'building-18',fund:'current',kind:'income',amount:100,date:'2026-11-01',title:'Запись',workId:null,source:'Предоставленный документ',...patch};
}
function summary(entries: LedgerEntry[], entityId: string | undefined = 'building-18') {
  const state = createSeedState(); state.ledger = entries;
  return financialSummary(state, entityId);
}

test('current-only records leave savings unknown rather than a known zero', () => {
  const value = summary([entry({kind:'opening',amount:1000})]);
  assert.equal(value.current,1000); assert.equal(value.funds.current.hasOpening,true);
  assert.equal(value.funds.current.hasCashEntries,true); assert.equal(value.funds.current.cashAsOf,'2026-11-01');
  assert.equal(value.funds.savings.hasCashEntries,false); assert.equal(value.funds.savings.hasEntries,false);
  assert.equal(value.funds.savings.cashAsOf,null); assert.equal(value.hasCommitments,false);
});

test('savings-only and a true zero net total retain independent fund provenance', () => {
  const value = summary([
    entry({id:'in',fund:'savings',amount:100.10}),
    entry({id:'out',fund:'savings',kind:'expense',amount:100.10,date:'2026-11-03'}),
  ]);
  assert.equal(value.savings,0); assert.equal(value.funds.savings.hasCashEntries,true);
  assert.equal(value.funds.savings.hasOpening,false); assert.equal(value.funds.savings.cashEntryCount,2);
  assert.equal(value.funds.savings.cashAsOf,'2026-11-03'); assert.equal(value.funds.current.hasCashEntries,false);
});

test('commitment-only history does not imply money available in either fund', () => {
  const value = summary([entry({kind:'commitment',fund:'savings',date:'2026-11-20',amount:800})]);
  assert.equal(value.hasEntries,true); assert.equal(value.hasCashEntries,false);
  assert.equal(value.hasCommitments,true); assert.equal(value.commitments,800);
  assert.equal(value.cashAsOf,null); assert.equal(value.commitmentsAsOf,'2026-11-20');
  assert.equal(value.funds.savings.cashAsOf,null); assert.equal(value.funds.savings.hasCashEntries,false);
  assert.equal(value.funds.savings.commitmentEntryCount,1);
});

test('later obligations never refresh the date of older cash records', () => {
  const value = summary([
    entry({id:'start',kind:'opening',amount:1000,date:'2026-10-01'}),
    entry({id:'cost',kind:'expense',amount:250.15,date:'2026-10-05'}),
    entry({id:'future',kind:'commitment',amount:200,date:'2026-11-26'}),
  ]);
  assert.equal(value.current,749.85); assert.equal(value.available,549.85);
  assert.equal(value.asOf,'2026-11-26'); assert.equal(value.cashAsOf,'2026-10-05');
  assert.equal(value.funds.current.cashAsOf,'2026-10-05'); assert.equal(value.funds.current.commitmentsAsOf,'2026-11-26');
  assert.equal(value.funds.current.hasOpening,true);
});

test('voided cash, opening and obligations do not contribute amounts or provenance', () => {
  const value = summary([
    entry({id:'opening',kind:'opening',voidedAt:'2026-11-26T10:00:00Z'}),
    entry({id:'commitment',kind:'commitment',fund:'savings',voidedAt:'2026-11-26T10:00:00Z'}),
  ]);
  assert.equal(value.total,0); assert.equal(value.commitments,0);
  assert.equal(value.hasEntries,false); assert.equal(value.hasCashEntries,false); assert.equal(value.hasCommitments,false);
  assert.equal(value.funds.current.hasOpening,false); assert.equal(value.asOf,null); assert.equal(value.cashAsOf,null);
});

test('empty ledger is distinct from recorded monetary zero', () => {
  const value = summary([]);
  assert.equal(value.hasEntries,false); assert.equal(value.funds.current.entryCount,0);
  assert.equal(value.funds.savings.entryCount,0); assert.equal(value.asOf,null);
  assert.equal(value.cashAsOf,null); assert.equal(value.commitmentsAsOf,null);
});

test('workspace summary includes each record once while house summary keeps descendants only', () => {
  const state = createSeedState();
  state.ledger = [entry({id:'house',kind:'opening',amount:1000}),entry({id:'roof',entityId:'roof-18',kind:'expense',amount:70}),entry({id:'other',entityId:'building-19',fund:'savings',kind:'income',amount:200})];
  const all = financialSummary(state); const house = financialSummary(state,'building-18');
  assert.equal(all.total,1130); assert.equal(all.funds.current.cashEntryCount,2); assert.equal(all.funds.savings.cashEntryCount,1);
  assert.equal(house.total,930); assert.equal(house.funds.savings.hasCashEntries,false);
  assert.equal(financialSummary(state,'missing').hasEntries,false);
});
