import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWorkReportDraft, reconcileWorkReportDraft } from '../lib/work-report-form.ts';

const initial = () => buildWorkReportDraft({ periodFrom: '2026-11-01', periodTo: '2026-11-30', performedAt: '2026-11-25', summary: 'Очистка', result: 'Осмотр', quantity: null, unit: '', documentIds: ['doc-a'] });

test('a concurrent edit updates untouched report fields without replacing the employee input', () => {
  const baseline = initial();
  const draft = { ...baseline, summary: 'Очистка и обработка' };
  const latest = { ...baseline, performedAt: '2026-11-26', result: 'Осмотр комиссии' };
  const result = reconcileWorkReportDraft(baseline, draft, new Set(['summary']), latest);
  assert.deepEqual(result.conflicts, []);
  assert.equal(result.draft.summary, 'Очистка и обработка');
  assert.equal(result.draft.result, 'Осмотр комиссии');
  assert.equal(result.draft.performedAt, '2026-11-26');
  assert.equal(baseline.performedAt, '2026-11-25');
});

test('overlapping report edits and attachment changes remain explicit conflicts', () => {
  const baseline = initial();
  const draft = { ...baseline, result: 'Замеры исполнителя', documentIds: ['doc-a', 'doc-b'] };
  const latest = { ...baseline, result: 'Замеры второго сотрудника', documentIds: ['doc-a', 'doc-c'] };
  const result = reconcileWorkReportDraft(baseline, draft, new Set(['result', 'documentIds']), latest);
  assert.deepEqual(result.conflicts, ['result', 'documentIds']);
  assert.equal(result.draft.result, 'Замеры исполнителя');
  assert.deepEqual(result.draft.documentIds, ['doc-a', 'doc-b']);
  result.draft.documentIds.push('local-only');
  assert.deepEqual(draft.documentIds, ['doc-a', 'doc-b']);
});

test('matching changes and reordered attachment identifiers do not invent conflicts', () => {
  const baseline = initial();
  const draft = { ...baseline, quantity: '2', unit: 'шт.', documentIds: ['doc-b', 'doc-a'] };
  const latest = { ...baseline, quantity: '2', unit: 'шт.', documentIds: ['doc-a', 'doc-b'] };
  const result = reconcileWorkReportDraft(baseline, draft, new Set(['quantity', 'unit', 'documentIds']), latest);
  assert.deepEqual(result.conflicts, []);
  assert.equal(result.draft.quantity, '2');
});

test('a report created concurrently keeps local draft content and adopts only untouched fields', () => {
  const baseline = buildWorkReportDraft();
  const draft = { ...baseline, summary: 'Мой отчёт' };
  const latest = initial();
  const result = reconcileWorkReportDraft(baseline, draft, new Set(['summary']), latest);
  assert.deepEqual(result.conflicts, ['summary']);
  assert.equal(result.draft.summary, 'Мой отчёт');
  assert.equal(result.draft.periodFrom, '2026-11-01');
  assert.equal(result.draft.quantity, '');
});
