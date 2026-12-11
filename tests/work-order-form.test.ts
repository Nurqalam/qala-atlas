import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWorkOrderDraft, reconcileWorkOrderDraft } from '../lib/work-order-form.ts';

test('work form preserves local title while adopting concurrent deadline and confirmed zero cost', () => {
  const baseline = buildWorkOrderDraft({ title: 'Осмотр', dueDate: '2026-12-01', plannedAmount: null });
  const local = { ...baseline, title: 'Осмотр кровли' };
  const current = { ...baseline, dueDate: '2026-12-02', plannedAmount: '0' };
  const merged = reconcileWorkOrderDraft(baseline, local, new Set(['title']), current);
  assert.deepEqual(merged.conflicts, []);
  assert.equal(merged.draft.title, 'Осмотр кровли');
  assert.equal(merged.draft.dueDate, '2026-12-02');
  assert.equal(merged.draft.plannedAmount, '0');
  assert.equal(baseline.plannedAmount, '');
});

test('work form exposes overlapping due date and service replacement without overwriting local values', () => {
  const baseline = buildWorkOrderDraft({ serviceId: 'service-a', dueDate: '2026-12-01' });
  const local = { ...baseline, serviceId: 'service-b', dueDate: '2026-12-03' };
  const current = { ...baseline, serviceId: 'service-c', dueDate: '2026-12-04' };
  const merged = reconcileWorkOrderDraft(baseline, local, new Set(['serviceId', 'dueDate']), current);
  assert.deepEqual(merged.conflicts, ['serviceId', 'dueDate']);
  assert.equal(merged.draft.serviceId, 'service-b');
  assert.equal(merged.draft.dueDate, '2026-12-03');
});

test('work form keeps explicit removal and distinguishes an unknown budget from zero', () => {
  const baseline = buildWorkOrderDraft({ estimateId: 'estimate-a', plannedAmount: 100 });
  const local = { ...baseline, estimateId: '', plannedAmount: '' };
  const current = { ...baseline, estimateId: 'estimate-b', plannedAmount: '0' };
  const merged = reconcileWorkOrderDraft(baseline, local, new Set(['estimateId', 'plannedAmount']), current);
  assert.deepEqual(merged.conflicts, ['plannedAmount', 'estimateId']);
  assert.equal(merged.draft.estimateId, '');
  assert.equal(merged.draft.plannedAmount, '');
});

test('work form does not invent a conflict for equal numeric costs or identical text changes', () => {
  const baseline = buildWorkOrderDraft({ title: 'Осмотр', plannedAmount: 100 });
  const local = { ...baseline, title: 'Осмотр кровли', plannedAmount: '150.00' };
  const current = { ...baseline, title: 'Осмотр кровли', plannedAmount: '150' };
  const merged = reconcileWorkOrderDraft(baseline, local, new Set(['title', 'plannedAmount']), current);
  assert.deepEqual(merged.conflicts, []);
  assert.equal(merged.draft.plannedAmount, '150.00');
});
