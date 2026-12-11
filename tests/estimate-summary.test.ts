import test from 'node:test';
import assert from 'node:assert/strict';
import type { Entity } from '../lib/contracts.ts';
import { getEstimateSummary } from '../lib/estimate-summary.ts';

const entity = (id: string, typeId: string, parentId: string | null, data: Entity['data'] = {}): Entity => ({ id, typeId, parentId, name: id, description: '', address: '', data, status: 'active', visibility: 'staff', source: 'Документ', verified: false, updatedAt: '2026-11-27', version: 1 });
const estimate = (data: Entity['data'] = {}) => entity('estimate', 'hop_estimate', 'house', data);
const line = (id: string, data: Entity['data'], parentId = 'estimate') => entity(id, 'hop_estimate_line', parentId, data);

test('estimate separates document line amounts, declared total and quantity-price base without interpreting tax text', () => {
  const state = { entities: [estimate({ documentTotal: 1200, currency: 'KZT' }), line('a', { quantity: 2, unitPrice: 400, lineTotal: 900, taxTreatment: 'НДС включён, коэффициент по документу' }), line('b', { quantity: 1, unitPrice: 200, lineTotal: 350 })] };
  const original = structuredClone(state);
  const summary = getEstimateSummary(state, 'estimate')!;
  assert.equal(summary.documentTotal, 1200);
  assert.equal(summary.recordedTotal, 1250);
  assert.equal(summary.calculatedBaseTotal, 1000);
  assert.equal(summary.difference, 50);
  assert.equal(summary.lines[0].taxTreatment, 'НДС включён, коэффициент по документу');
  assert.deepEqual(state, original);
});

test('incomplete amounts stay unknown while an explicitly recorded zero remains zero', () => {
  const state = { entities: [estimate({ documentTotal: 0 }), line('zero', { quantity: 0, unitPrice: 40, lineTotal: 0 }), line('missing', { quantity: 2 })] };
  const summary = getEstimateSummary(state, 'estimate')!;
  assert.equal(summary.recordedLines, 1);
  assert.equal(summary.calculatedLines, 1);
  assert.equal(summary.documentTotal, 0);
  assert.equal(summary.lines[0].recordedTotal, 0);
  assert.equal(summary.lines[0].baseTotal, 0);
  assert.equal(summary.recordedTotal, null);
  assert.equal(summary.calculatedBaseTotal, null);
  assert.equal(summary.difference, null);
  assert.equal(getEstimateSummary({ entities: [estimate({ documentTotal: 0 }), state.entities[1]] }, 'estimate')!.difference, 0);
});

test('decimal products round per position to kopecks without binary midpoint errors, including scientific notation', () => {
  const summary = getEstimateSummary({ entities: [estimate({ documentTotal: 0.3 }), line('a', { quantity: 1, unitPrice: 1.005, lineTotal: 0.1 }), line('b', { quantity: 1e-7, unitPrice: 50000, lineTotal: 0.2 })] }, 'estimate')!;
  assert.equal(summary.lines[0].baseTotal, 1.01);
  assert.equal(summary.lines[1].baseTotal, 0.01);
  assert.equal(summary.calculatedBaseTotal, 1.02);
  assert.equal(summary.recordedTotal, 0.3);
  assert.equal(summary.difference, 0);
});

test('invalid runtime numbers, negative values, strings and fractional document kopecks are not coerced into valid amounts', () => {
  const summary = getEstimateSummary({ entities: [estimate({ documentTotal: 1.001 }), line('nan', { quantity: NaN, unitPrice: 2, lineTotal: Infinity }), line('negative', { quantity: -1, unitPrice: -2, lineTotal: -3 }), line('string', { quantity: '4', unitPrice: true, lineTotal: '8' }), line('fractional', { quantity: 2, unitPrice: 3, lineTotal: 6.001 })] }, 'estimate')!;
  assert.equal(summary.documentTotal, null);
  assert.equal(summary.recordedTotal, null);
  assert.equal(summary.calculatedBaseTotal, null);
  assert.equal(summary.calculatedLines, 1);
  assert.equal(summary.recordedLines, 0);
  assert.ok(summary.issues.length);
  assert.ok(summary.lines.every(item => item.issues.length));
});

test('only active direct estimate positions are summed, never a nested foreign house or another estimate', () => {
  const archived = { ...line('archived', { quantity: 1, unitPrice: 100, lineTotal: 100 }), status: 'archived' as const };
  const summary = getEstimateSummary({ entities: [estimate({ documentTotal: 10 }), line('own', { quantity: 1, unitPrice: 10, lineTotal: 10 }), archived, entity('nested-house', 'building', 'estimate'), line('foreign', { quantity: 1, unitPrice: 999, lineTotal: 999 }, 'nested-house'), entity('other', 'hop_estimate', 'estimate'), line('other-line', { quantity: 1, unitPrice: 888, lineTotal: 888 }, 'other'), entity('not-line', 'hop_contract', 'estimate', { lineTotal: 777 })] }, 'estimate')!;
  assert.equal(summary.lineCount, 1);
  assert.equal(summary.archivedLineCount, 1);
  assert.deepEqual(summary.lines.map(item => item.id), ['own']);
  assert.equal(summary.recordedTotal, 10);
  assert.equal(summary.difference, 0);
});

test('estimate periods validate the calendar and order without inventing absent endpoints', () => {
  const get = (data: Entity['data']) => getEstimateSummary({ entities: [estimate(data)] }, 'estimate')!;
  assert.equal(get({}).period.status, 'not_set');
  assert.deepEqual(get({ periodFrom: '2026-11-27' }).period, { from: '2026-11-27', to: null, status: 'partial' });
  assert.equal(get({ periodFrom: '2024-02-29', periodTo: '2024-02-29' }).period.status, 'complete');
  assert.equal(get({ periodFrom: '2026-02-29', periodTo: '2026-03-01' }).period.status, 'invalid');
  assert.equal(get({ periodFrom: '2026-12-01', periodTo: '2026-11-30' }).period.status, 'invalid');
});

test('overflow of a product or complete subtotal becomes unavailable with an explanation', () => {
  const product = getEstimateSummary({ entities: [estimate(), line('huge', { quantity: 1e12, unitPrice: 100, lineTotal: 1e15 })] }, 'estimate')!;
  assert.equal(product.calculatedBaseTotal, null);
  assert.equal(product.recordedTotal, null);
  assert.ok(product.lines[0].issues.length >= 2);
  const total = getEstimateSummary({ entities: [estimate(), line('a', { quantity: 1, unitPrice: 7e11, lineTotal: 7e11 }), line('b', { quantity: 1, unitPrice: 7e11, lineTotal: 7e11 })] }, 'estimate')!;
  assert.equal(total.recordedLines, 2);
  assert.equal(total.recordedTotal, null);
  assert.equal(total.calculatedBaseTotal, null);
  assert.equal(total.issues.length, 2);
});

test('missing, wrong-type and empty filtered estimates do not imply a known zero or reconstruct hidden values', () => {
  assert.equal(getEstimateSummary({ entities: [] }, 'missing'), null);
  assert.equal(getEstimateSummary({ entities: [entity('house', 'building', null)] }, 'house'), null);
  const empty = getEstimateSummary({ entities: [estimate()] }, 'estimate')!;
  assert.equal(empty.lineCount, 0);
  assert.equal(empty.recordedTotal, null);
  assert.equal(empty.calculatedBaseTotal, null);
  const filtered = getEstimateSummary({ entities: [estimate(), line('hidden', {})] }, 'estimate')!;
  assert.equal(filtered.documentTotal, null);
  assert.equal(filtered.recordedTotal, null);
  assert.equal(filtered.difference, null);
});
