import test from 'node:test';
import assert from 'node:assert/strict';
import type { DocumentRecord, GovernanceInstruction, WorkspaceMeta, WorkspaceState } from '../lib/contracts.ts';
import type { GovernanceNotice } from '../lib/governance-contracts.ts';
import type { RegulatoryCase, RegulatoryMeta, RegulatoryNotice } from '../lib/regulatory-contracts.ts';
import { getControlDocumentDeadlines, getWorkspaceControlSummary } from '../lib/workspace-control.ts';

const document = (id: string, validUntil: string | null): DocumentRecord => ({ id, entityId: 'house', title: id,
  category: 'Договор', filename: id + '.pdf', uploadedAt: '2026-11-20T10:00:00Z', validUntil,
  visibility: 'staff', source: 'Документ', fileKey: 'private/key', mime: 'application/pdf', size: 10, version: 1 });

test('document expiry includes today and the seventh day, excludes later and invalid dates', () => {
  const documents = [document('yesterday', '2026-11-29'), document('today', '2026-11-30'), document('day7', '2026-12-07'),
    document('day8', '2026-12-08'), document('no-date', null), document('rollover', '2026-02-30'),
    document('partial', '2026-12'), document('timestamp', '2026-11-30T10:00:00Z')];
  const before = structuredClone(documents);
  const items = getControlDocumentDeadlines(documents, '2026-11-30');
  assert.deepEqual(items.map(item => [item.documentId, item.daysRemaining, item.status]), [
    ['yesterday', -1, 'expired'], ['today', 0, 'today'], ['day7', 7, 'expiring'],
  ]);
  assert.deepEqual(documents, before);
  assert.ok(!JSON.stringify(items).includes('private/key'));
});

test('expiry changes at Aktau midnight without depending on browser timezone', () => {
  const documents = [document('last-day', '2026-11-30')];
  assert.equal(getControlDocumentDeadlines(documents, '2026-11-30T18:59:59Z')[0].status, 'today');
  assert.equal(getControlDocumentDeadlines(documents, '2026-11-30T19:00:00Z')[0].status, 'expired');
  assert.deepEqual(getControlDocumentDeadlines(documents, '2026-12-01T00:00:00+05:00'), getControlDocumentDeadlines(documents, '2026-11-30T19:00:00Z'));
});

test('control uses only permitted notice metadata and currently projected documents and instructions', () => {
  const notice = (id: string, instructionId: string, readAt: string | null = null): GovernanceNotice => ({ id, instructionId, readAt,
    entityId: 'house', title: id, detail: '', dueDate: '2026-11-30', severity: 'info', at: '2026-11-30T10:00:00Z' });
  const state: Pick<WorkspaceState, 'documents' | 'governanceInstructions'> = {
    documents: [document('visible', '2026-11-30')],
    governanceInstructions: [{ id: 'visible' }, { id: 'without-notice' }] as GovernanceInstruction[],
  };
  const meta: Pick<WorkspaceMeta, 'governance' | 'workInbox'> = { governance: { createEntityIds: [], instructions: {}, meetings: {},
    inbox: { items: [notice('first', 'visible', '2026-11-30T11:00:00Z'), notice('second', 'visible'), notice('stale', 'hidden')],
      unreadCount: 99, generatedAt: '2026-11-29T19:00:00Z' } } };
  const summary = getWorkspaceControlSummary(state, meta);
  assert.equal(summary.today, '2026-11-30');
  assert.deepEqual(summary.notices.map(item => item.id), ['first', 'second']);
  assert.equal(summary.unreadCount, 1);
  assert.equal(summary.expiredCount, 0);
  assert.equal(summary.endingCount, 1);
  assert.deepEqual(summary.documents.map(item => item.documentId), ['visible']);
  assert.equal(getWorkspaceControlSummary(state, {}, '2026-11-30').notices.length, 0);
  assert.equal(getWorkspaceControlSummary({ documents: [], governanceInstructions: [] }, meta).documents.length, 0);
});

function regulatoryCase(id: string, status: RegulatoryCase['status'] = 'open'): RegulatoryCase {
  return { id, entityId: 'house', title: 'Отчёт', dueDate: '2026-11-29', internalDueDate: '2026-12-02', status } as RegulatoryCase;
}
function regulatoryNotice(id: string, caseId: string, kind: RegulatoryNotice['kind'] = 'control', dueDate = kind === 'control' ? '2026-11-29' : '2026-12-02'): RegulatoryNotice {
  const daysRemaining = (Date.parse(dueDate + 'T00:00:00Z') - Date.parse('2026-11-30T00:00:00Z')) / 86_400_000;
  return { id, caseId, entityId: 'house', title: 'Отчёт', kind, dueDate, daysRemaining, severity: daysRemaining < 0 ? 'danger' : 'warning' };
}
function regulatoryMeta(notices: RegulatoryNotice[]): RegulatoryMeta {
  return { createRuleIds: {}, cases: {}, notices, generatedAt: '2026-11-29T19:00:00Z' };
}

test('regulatory control omits hidden, closed and nonapplicable cases even when stale notices remain in metadata', () => {
  const state = { documents: [], regulatoryCases: [regulatoryCase('visible'), regulatoryCase('closed', 'closed'), regulatoryCase('excluded', 'not_applicable')] };
  const meta = { regulatory: regulatoryMeta(['visible', 'hidden', 'closed', 'excluded'].map(id => regulatoryNotice(id + '-notice', id))) };
  const summary = getWorkspaceControlSummary(state, meta);
  assert.equal(summary.today, '2026-11-30');
  assert.deepEqual(summary.regulatoryNotices.map(item => item.caseId), ['visible']);
  assert.equal(summary.regulatoryControlCount, 1);
  assert.equal(summary.regulatoryOverdueCount, 1);
  assert.equal(summary.unreadCount, 0, 'deadline counters do not masquerade as unread personal receipts');
});

test('regulatory original and internal deadlines remain separately visible and a rescheduled stale date is removed', () => {
  const state = { documents: [], regulatoryCases: [regulatoryCase('report')] };
  const meta = { regulatory: regulatoryMeta([regulatoryNotice('control', 'report'), regulatoryNotice('internal', 'report', 'internal')]) };
  const before = structuredClone({ state, meta });
  const summary = getWorkspaceControlSummary(state, meta);
  assert.deepEqual(summary.regulatoryNotices.map(item => [item.kind, item.dueDate, item.daysRemaining]), [['control', '2026-11-29', -1], ['internal', '2026-12-02', 2]]);
  assert.equal(summary.regulatoryControlCount, 1);
  assert.equal(summary.regulatoryInternalCount, 1);
  assert.equal(summary.regulatoryOverdueCount, 1);
  const moved = { ...state, regulatoryCases: state.regulatoryCases.map(item => ({ ...item, internalDueDate: '2026-12-05' })) };
  assert.deepEqual(getWorkspaceControlSummary(moved, meta).regulatoryNotices.map(item => item.kind), ['control']);
  assert.deepEqual({ state, meta }, before);
});

test('regulatory metadata never invents alerts from a case or crosses its object identity', () => {
  const state = { documents: [], regulatoryCases: [regulatoryCase('report')] };
  assert.deepEqual(getWorkspaceControlSummary(state, {}, '2026-11-30').regulatoryNotices, []);
  const foreign = { ...regulatoryNotice('foreign', 'report'), entityId: 'other-house' };
  const duplicateDate = regulatoryNotice('same-internal-date', 'report', 'internal', '2026-11-29');
  const sameDates = { ...state, regulatoryCases: [{ ...state.regulatoryCases[0], internalDueDate: '2026-11-29' }] };
  const summary = getWorkspaceControlSummary(sameDates, { regulatory: regulatoryMeta([foreign, duplicateDate, regulatoryNotice('original', 'report')]) });
  assert.deepEqual(summary.regulatoryNotices.map(item => item.id), ['original']);
  assert.equal(summary.regulatoryInternalCount, 0);
});
