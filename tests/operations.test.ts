import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import { applyMutation, financialSummary } from '../lib/domain.ts';
import { currentTariffs, readingHistory, OperationsError } from '../lib/operations.ts';
import { buildHouseFinancialReport } from '../lib/house-financial-report.ts';
import type { LedgerEntryInput, MeterReadingInput, Mutation, TariffInput, WorkspaceState } from '../lib/contracts.ts';

const NOW = '2026-11-26T14:00:00.000Z';
const actor = 'Оператор проверки';
const apply = (state: WorkspaceState, mutation: Mutation) => applyMutation(state, mutation, actor, NOW);
const tariff = (patch: Partial<TariffInput> = {}): TariffInput => ({ entityId: 'building-19', providerId: 'org-water', service: 'Холодная вода', rate: 142.5, unit: '₸/м³', validFrom: '2026-01-01', validTo: '2026-12-31', category: 'Население', basis: 'Документ поставщика для теста', ...patch });
const entry = (patch: Partial<LedgerEntryInput> = {}): LedgerEntryInput => ({ entityId: 'building-19', fund: 'current', kind: 'income', amount: 100.25, date: '2026-11-26', title: 'Поступление', workId: null, source: 'Ведомость для теста', ...patch });
const reading = (patch: Partial<MeterReadingInput> = {}): MeterReadingInput => ({ meterId: 'meter-water-a', date: '2026-11-01', value: 300.2, source: 'Ручное показание для теста', ...patch });
function rejects(state: WorkspaceState, mutation: unknown, code = 'VALIDATION') {
  assert.throws(() => apply(state, mutation as Mutation), (error: unknown) => error instanceof OperationsError && error.code === code);
}

test('tariff create is versioned, provenance-bound and cannot mutate caller state', () => {
  const before = createSeedState(); const payload = tariff(); const after = apply(before, { action: 'tariff.create', tariff: payload });
  assert.equal(after.tariffs.length, before.tariffs.length + 1); assert.equal(after.revision, before.revision + 1);
  assert.equal(after.audit.length, before.audit.length + 1); assert.equal(after.tariffs.at(-1)!.version, 1);
  assert.equal(after.tariffs.at(-1)!.demo, false); assert.equal(after.tariffs.at(-1)!.updatedAt, NOW);
  assert.equal(after.audit.at(-1)!.actor, actor); after.tariffs.at(-1)!.rate = 123;
  assert.equal(payload.rate, 142.5); assert.equal((after.audit.at(-1)!.current as { rate: number }).rate, 142.5);
});

test('tariffs reject overlapping inclusive periods but accept adjacent non-overlapping periods', () => {
  let state = apply(createSeedState(), { action: 'tariff.create', tariff: tariff() });
  rejects(state, { action: 'tariff.create', tariff: tariff({ validFrom: '2026-12-31', validTo: '2027-12-31' }) });
  rejects(state, { action: 'tariff.create', tariff: tariff({ service: '  ХОЛОДНАЯ   ВОДА ', category: 'НАСЕЛЕНИЕ', validFrom: '2026-05-01', validTo: null }) });
  state = apply(state, { action: 'tariff.create', tariff: tariff({ validFrom: '2027-01-01', validTo: null }) });
  assert.equal(currentTariffs(state, 'building-19', '2026-12-31').length, 1);
  assert.equal(currentTariffs(state, 'building-19', '2027-01-01').length, 1);
});

test('tariff overlap key isolates object, category and supplier', () => {
  let state = apply(createSeedState(), { action: 'tariff.create', tariff: tariff() });
  for (const patch of [{ entityId: 'building-20' }, { category: 'Коммерция' }, { providerId: 'org-heat' }]) state = apply(state, { action: 'tariff.create', tariff: tariff(patch) });
  assert.equal(state.tariffs.length, 8);
});

test('tariff update handles legacy version and self exclusion, records previous snapshot', () => {
  const before = createSeedState(); const after = apply(before, { action: 'tariff.update', id: 'tariff-water', version: 1, patch: { validTo: '2026-12-31' } });
  const changed = after.tariffs.find(t => t.id === 'tariff-water')!;
  assert.equal(changed.version, 2); assert.equal(changed.demo, false); assert.equal(changed.validTo, '2026-12-31');
  assert.equal((after.audit.at(-1)!.previous as { validTo: null }).validTo, null);
  (after.audit.at(-1)!.previous as { rate: number }).rate = 0;
  assert.equal(before.tariffs.find(t => t.id === 'tariff-water')!.rate, 142.5);
  rejects(after, { action: 'tariff.update', id: 'tariff-water', version: 1, patch: { rate: 150 } }, 'CONFLICT');
});

test('tariff mutations validate source basis, providers, calendar dates, ranges and numeric rates', () => {
  const state = createSeedState();
  for (const patch of [{ rate: -1 }, { rate: NaN }, { rate: Infinity }, { rate: '123' }, { basis: ' ' }, { providerId: 'building-18' }, { validFrom: '2026-02-30' }, { validTo: '2025-12-31' }]) rejects(state, { action: 'tariff.create', tariff: tariff(patch as Partial<TariffInput>) });
  rejects(state, { action: 'tariff.create', tariff: tariff({ entityId: 'missing' }) }, 'NOT_FOUND');
  rejects(state, { action: 'tariff.create', tariff: { ...tariff(), demo: true } });
  rejects(state, { action: 'tariff.update', id: 'tariff-water', version: 1, patch: {} });
  assert.throws(() => currentTariffs(state, 'building-18', '2026-02-30'), OperationsError);
});

test('each meter keeps an independent reading series without inventing the first consumption', () => {
  const before = createSeedState(); let state = apply(before, { action: 'reading.create', reading: reading() });
  state = apply(state, { action: 'reading.create', reading: reading({ meterId: 'meter-water-b', value: 10 }) });
  state = apply(state, { action: 'reading.create', reading: reading({ date: '2026-11-20', value: 310.4 }) });
  const history = readingHistory(state, 'meter-water-a');
  assert.equal(history[0].consumption, null); assert.equal(history[1].consumption, 10.2);
  assert.equal(history[1].previousValue, 300.2); assert.equal(history[1].previousDate, '2026-11-01');
  assert.equal(readingHistory(state, 'meter-water-b')[0].consumption, null);
  assert.equal(before.readings, undefined); assert.equal(before.entities.find(e => e.id === 'meter-water-a')!.data.reading, 245.3);
  assert.equal(state.readings![0].entityId, 'meter-water-a');
});

test('historical reading insertion validates both neighbours, including duplicate dates', () => {
  let state = apply(createSeedState(), { action: 'reading.create', reading: reading({ value: 100, date: '2026-11-01' }) });
  state = apply(state, { action: 'reading.create', reading: reading({ value: 200, date: '2026-11-20' }) });
  rejects(state, { action: 'reading.create', reading: reading({ value: 90, date: '2026-11-10' }) });
  rejects(state, { action: 'reading.create', reading: reading({ value: 201, date: '2026-11-10' }) });
  rejects(state, { action: 'reading.create', reading: reading({ value: 100, date: '2026-11-01' }) });
  state = apply(state, { action: 'reading.create', reading: reading({ value: 150, date: '2026-11-10' }) });
  assert.deepEqual(readingHistory(state, 'meter-water-a').map(r => r.consumption), [null, 50, 50]);
});

test('explicit meter baseline is used and enforces chronology and non-decreasing values', () => {
  let state = createSeedState(); const m = state.entities.find(e => e.id === 'meter-water-a')!;
  m.data.initialReading = 20; m.data.initialReadingDate = '2026-10-01';
  rejects(state, { action: 'reading.create', reading: reading({ date: '2026-10-01', value: 21 }) });
  rejects(state, { action: 'reading.create', reading: reading({ value: 19 }) });
  state = apply(state, { action: 'reading.create', reading: reading({ value: 22.5 }) });
  assert.equal(readingHistory(state, m.id)[0].consumption, 2.5);
  assert.equal(readingHistory(state, m.id)[0].baseline, true);
  assert.equal(readingHistory(state, m.id)[0].previousDate, '2026-10-01');
});

test('reading validation rejects non-meters, forged links/server fields and invalid numbers', () => {
  const state = createSeedState();
  for (const patch of [{ meterId: 'building-18' }, { date: '2026-11-31' }, { value: -1 }, { value: NaN }, { value: Infinity }, { value: '1' }, { source: '' }]) rejects(state, { action: 'reading.create', reading: reading(patch as Partial<MeterReadingInput>) });
  for (const extra of [{ entityId: 'meter-water-b' }, { id: 'forged' }, { version: 100 }, { voidedAt: NOW }]) rejects(state, { action: 'reading.create', reading: { ...reading(), ...extra } });
  rejects(state, { action: 'reading.create', reading: reading({ meterId: 'missing' }) }, 'NOT_FOUND');
});

test('reading void keeps evidence, recomputes subsequent consumption and allows dated correction', () => {
  let state = createSeedState();
  for (const [date, value] of [['2026-11-01', 100], ['2026-11-10', 150], ['2026-11-20', 200]] as const) state = apply(state, { action: 'reading.create', reading: reading({ date, value }) });
  const middle = state.readings![1]; const snapshot = structuredClone(middle);
  state = apply(state, { action: 'reading.void', id: middle.id, version: 1, reason: 'Ошибка ввода' });
  assert.equal(state.readings!.length, 3); assert.deepEqual(middle, snapshot);
  assert.deepEqual(readingHistory(state, middle.meterId).map(r => r.consumption), [null, null, 100]);
  assert.equal(state.readings![1].voidReason, 'Ошибка ввода'); assert.equal(state.readings![1].version, 2);
  rejects(state, { action: 'reading.void', id: middle.id, version: 1, reason: 'Повтор' }, 'CONFLICT');
  rejects(state, { action: 'reading.void', id: middle.id, version: 2, reason: 'Повтор' }, 'CONFLICT');
  state = apply(state, { action: 'reading.create', reading: reading({ date: '2026-11-10', value: 140 }) });
  assert.deepEqual(readingHistory(state, middle.meterId).filter(r => !r.voidedAt).map(r => r.consumption), [null, 40, 60]);
});

test('zero consumption is distinct from missing baseline and zero is valid reading', () => {
  let state = apply(createSeedState(), { action: 'reading.create', reading: reading({ value: 0 }) });
  state = apply(state, { action: 'reading.create', reading: reading({ value: 0, date: '2026-11-02' }) });
  assert.deepEqual(readingHistory(state, 'meter-water-a').map(r => r.consumption), [null, 0]);
});

test('reading differences retain meaningful fractional digits for large and tiny values', () => {
  let state = apply(createSeedState(), { action: 'reading.create', reading: reading({ value: 0 }) });
  state = apply(state, { action: 'reading.create', reading: reading({ value: 100000000000.1, date: '2026-11-02' }) });
  state = apply(state, { action: 'reading.create', reading: reading({ meterId: 'meter-water-b', value: 1e-8 }) });
  state = apply(state, { action: 'reading.create', reading: reading({ meterId: 'meter-water-b', value: 2e-8, date: '2026-11-02' }) });
  assert.equal(readingHistory(state, 'meter-water-a')[1].consumption, 100000000000.1);
  assert.equal(readingHistory(state, 'meter-water-b')[1].consumption, 1e-8);
});

test('ledger append separates funds and outstanding obligations without changing work state', () => {
  const before = createSeedState(); let state = apply(before, { action: 'ledger.create', entry: entry({ kind: 'opening', amount: 1000 }) });
  state = apply(state, { action: 'ledger.create', entry: entry({ amount: 0.1 }) });
  state = apply(state, { action: 'ledger.create', entry: entry({ amount: 0.2, fund: 'savings' }) });
  state = apply(state, { action: 'ledger.create', entry: entry({ kind: 'expense', amount: 10.25 }) });
  state = apply(state, { action: 'ledger.create', entry: entry({ kind: 'commitment', amount: 15 }) });
  const summary = financialSummary(state, 'building-19');
  assert.equal(summary.current, 989.85); assert.equal(summary.savings, 0.2); assert.equal(summary.total, 990.05);
  assert.equal(summary.commitments, 15); assert.equal(summary.available, 975.05);
  assert.deepEqual(state.works, before.works); assert.equal(state.audit.length, before.audit.length + 5);
});

test('one active opening is allowed per exact object/fund and void correction preserves original', () => {
  let state = createSeedState();
  rejects(state, { action: 'ledger.create', entry: entry({ entityId: 'building-18', kind: 'opening' }) });
  rejects(state, { action: 'ledger.create', entry: entry({ entityId: 'building-18', fund: 'savings', kind: 'opening' }) });
  state = apply(state, { action: 'ledger.void', id: 'fin-1', version: 1, reason: 'Исправление входящего остатка' });
  assert.equal(state.ledger.find(l => l.id === 'fin-1')!.amount, 6800000);
  assert.equal(financialSummary(state, 'building-18').current, 680000);
  state = apply(state, { action: 'ledger.create', entry: entry({ entityId: 'building-18', kind: 'opening', amount: 6000000 }) });
  assert.equal(financialSummary(state, 'building-18').current, 6680000);
  rejects(state, { action: 'ledger.void', id: 'fin-1', version: 2, reason: 'Повтор' }, 'CONFLICT');
});

test('a recorded zero opening can be created and reported, while zero flows and obligations stay invalid', () => {
  const before = createSeedState();
  const after = apply(before, { action: 'ledger.create', entry: entry({ kind: 'opening', amount: 0, date: '2026-11-01' }) });
  const opening = after.ledger.at(-1)!;
  assert.equal(opening.kind, 'opening'); assert.equal(opening.amount, 0); assert.equal(opening.version, 1);
  assert.equal(after.revision, before.revision + 1); assert.equal(after.audit.at(-1)!.action, 'ledger.create');
  const report = buildHouseFinancialReport(after, { houseId: 'building-19', workspaceId: 'ws_' + '1'.repeat(32), periodKind: 'month', period: '2026-11', generatedAt: '2026-12-01T08:00:00Z', isOwner: true });
  assert.equal(report.funds.current.openingBalance, 0); assert.equal(report.funds.current.closingBalance, 0);
  assert.equal(report.funds.current.balanceStatus, 'calculated');
  rejects(after, { action: 'ledger.create', entry: entry({ kind: 'opening', amount: 0 }) });
  for (const kind of ['income', 'expense', 'commitment'] as const) rejects(before, { action: 'ledger.create', entry: entry({ kind, amount: 0 }) });
  const cancelled = apply(after, { action: 'ledger.void', id: opening.id, version: 1, reason: 'Исправление даты остатка' });
  const corrected = apply(cancelled, { action: 'ledger.create', entry: entry({ kind: 'opening', amount: 0, date: '2026-10-31' }) });
  assert.ok(corrected.ledger.find(row => row.id === opening.id)!.voidedAt);
  assert.equal(corrected.ledger.at(-1)!.amount, 0);
});

test('financial work links allow own descendants and reject unrelated work', () => {
  const state = createSeedState();
  const after = apply(state, { action: 'ledger.create', entry: entry({ entityId: 'building-18', kind: 'expense', workId: 'work-lift-18' }) });
  assert.equal(after.ledger.at(-1)!.workId, 'work-lift-18'); assert.deepEqual(after.works, state.works);
  rejects(state, { action: 'ledger.create', entry: entry({ entityId: 'building-19', workId: 'work-lift-18' }) });
  rejects(state, { action: 'ledger.create', entry: entry({ workId: 'missing' }) }, 'NOT_FOUND');
});

test('ledger validation rejects fractional cents, invalid funds, forged fields and missing provenance', () => {
  const state = createSeedState();
  for (const patch of [{ amount: 0 }, { amount: -1 }, { amount: NaN }, { amount: Infinity }, { amount: 1.001 }, { fund: 'foreign' }, { kind: 'payment_verified' }, { date: '2026-02-30' }, { source: ' ' }, { title: '' }]) rejects(state, { action: 'ledger.create', entry: entry(patch as Partial<LedgerEntryInput>) });
  rejects(state, { action: 'ledger.create', entry: { ...entry(), voidedAt: NOW } });
  rejects(state, { action: 'ledger.void', id: 'fin-2', version: 1, reason: '' });
  rejects(state, { action: 'ledger.void', id: 'fin-2', version: 9, reason: 'Исправление' }, 'CONFLICT');
  rejects(state, { action: 'ledger.create', entry: entry(), paid: true });
});

test('voiding financial entry removes it from totals and keeps immutable historical snapshots', () => {
  const before = createSeedState(); const old = before.ledger.find(l => l.id === 'fin-3')!;
  const after = apply(before, { action: 'ledger.void', id: old.id, version: 1, reason: 'Ошибка суммы' });
  assert.equal(financialSummary(after, 'building-18').expenses, 0);
  assert.equal(financialSummary(after, 'building-18').current, 8400000);
  assert.equal(after.ledger.length, before.ledger.length); assert.equal(old.voidedAt, undefined);
  assert.equal(after.audit.at(-1)!.action, 'ledger.void');
  assert.equal((after.audit.at(-1)!.current as LedgerEntryInput).amount, old.amount);
});

test('operational payloads reject prototype keys and malformed objects without partial mutation', () => {
  const state = createSeedState(); const before = JSON.stringify(state);
  for (const payload of [null, [], JSON.parse('{"__proto__": {"polluted":true}}')]) rejects(state, { action: 'ledger.create', entry: payload });
  rejects(state, { action: 'tariff.update', id: 'tariff-water', version: 1, patch: { constructor: 'bad' } });
  assert.equal(JSON.stringify(state), before);
});
