import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRootReport, rootReportCsv } from '../lib/organization-report.ts';
import { filterWorkspace, workspacePermissions } from '../lib/workspace-policy.ts';
import { createSeedState } from '../lib/seed.ts';
import { houseOperationTypes } from '../lib/house-operations-catalog.ts';
import type { Entity, LedgerEntry, SectionKey, WorkReport, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';

const workspaceId = 'ws_' + '1'.repeat(32), generatedAt = '2026-11-30T08:00:00Z';
const options = { rootId: 'building-18', workspaceId, from: '2026-11-01', to: '2026-11-30', isOwner: true, generatedAt };
function fixture(): WorkspaceState {
  const state = createSeedState(), base = state.entities.find(entity => entity.id === 'building-18')!;
  state.types.push(...structuredClone(houseOperationTypes.filter(type => !state.types.some(existing => existing.id === type.id))));
  const add = (id: string, typeId: string, parentId: string, data: Entity['data'], status: Entity['status'] = 'active') => state.entities.push({ ...base, id, typeId, parentId, name: id, data, status });
  add('service-a', 'hop_service_plan', 'building-18', { serviceName: 'Уборка' });
  add('service-b', 'hop_business_service', 'service-a', { serviceName: 'Мойка окон' }, 'planned');
  add('service-report', 'hop_service_report', 'service-a', { periodFrom: '2026-11-01', periodTo: '2026-11-30', reportSummary: 'Выполнено' });
  add('report-undated', 'hop_house_report', 'building-18', { reportKind: 'Без периода' });
  add('report-outside', 'hop_house_report', 'building-18', { periodFrom: '2025-01-01', periodTo: '2025-01-31' });
  state.documents.push({ id: 'document-period', entityId: 'building-18', title: 'Акт', category: 'Акт', filename: 'act.pdf', uploadedAt: '2026-11-29T21:00:00Z', validUntil: null, visibility: 'staff', source: 'Test', fileKey: 'never-export-me', mime: 'application/pdf', size: 10, version: 1 });
  state.readings = [{ id: 'reading-period', entityId: 'meter-water-18', meterId: 'meter-water-18', date: '2026-11-30', value: 19000, source: 'Test', createdAt: generatedAt, version: 1, voidedAt: null, voidReason: null }];
  return state;
}
function member(modules: SectionKey[]): WorkspaceSession {
  return { principalId: 'report-user', email: 'report@example.test', actor: 'Report', workspaceId, ownerId: 'owner', isOwner: false,
    membership: { id: 'member-report', workspaceId, principalId: 'report-user', email: 'report@example.test', organizationId: null, role: 'manager', entityIds: ['building-18'], modules, validFrom: '2020-01-01T00:00:00Z', validTo: null, revokedAt: null, version: 1, createdBy: 'owner' } };
}
function entry(id: string, kind: LedgerEntry['kind'], amount: number, date: string, extra: Partial<LedgerEntry> = {}): LedgerEntry {
  return { id, entityId: 'building-18', fund: 'current', kind, amount, date, title: id, source: 'Test', workId: null, ...extra };
}

test('reports validate dates and reject a hidden or missing root', () => {
  const state = fixture();
  for (const period of [{ from: '2026-02-30' }, { to: '2026-13-01' }, { from: '' }, { from: '2026-12-01' }, { to: 'invalid' }]) assert.throws(() => buildRootReport(state, { ...options, ...period }), { code: 'VALIDATION' });
  assert.throws(() => buildRootReport(state, { ...options, rootId: 'missing' }), { code: 'NOT_FOUND' });
  const user = member(['overview']);
  assert.throws(() => buildRootReport(filterWorkspace(state, user), { ...options, rootId: 'building-19', isOwner: false }), { code: 'NOT_FOUND' });
  assert.doesNotThrow(() => buildRootReport(state, { ...options, from: '2024-02-29', to: '2024-02-29' }));
});

test('services, nested reports, dated documents and readings retain their identifiers', () => {
  const report = buildRootReport(fixture(), options);
  assert.equal(report.summary.services, 2); assert.equal(report.summary.activeServices, 1);
  assert.equal(report.summary.reports, 1); assert.equal(report.summary.undatedReports, 1);
  assert.ok(report.services.some(record => record.id === 'service-b'));
  assert.deepEqual(report.reportRecords.map(record => record.id), ['report-undated', 'service-report']);
  assert.equal(report.reportRecords.find(record => record.id === 'report-undated')!.data.reportPeriodMatch, 'unknown');
  assert.ok(report.documents.some(record => record.id === 'document-period')); assert.equal(report.summary.readings, 1);
  assert.ok(!JSON.stringify(report).includes('never-export-me'));
});

test('calendar boundaries use Aktau dates while date-only readings stay on their recorded day', () => {
  const state = fixture(), work = state.works.find(work => work.id === 'work-lift-18')!;
  work.status = 'completed'; work.acceptedAt = '2026-11-29T21:00:00Z';
  const report = buildRootReport(state, { ...options, from: '2026-11-30', to: '2026-11-30' });
  assert.ok(report.documents.some(record => record.id === 'document-period')); assert.equal(report.summary.completedInPeriod, 1); assert.equal(report.summary.readings, 1);
  const previous = buildRootReport(state, { ...options, from: '2026-11-29', to: '2026-11-29' });
  assert.ok(!previous.documents.some(record => record.id === 'document-period')); assert.equal(previous.summary.completedInPeriod, 0);
});

test('reports exclude neighbouring and erroneously nested foreign houses', () => {
  const state = fixture(), base = state.entities.find(entity => entity.id === 'building-18')!;
  state.entities.find(entity => entity.id === 'building-19')!.parentId = 'service-a';
  state.entities.push({ ...base, id: 'foreign-service', typeId: 'hop_service_plan', parentId: 'building-19' });
  state.ledger.push(entry('foreign-finance', 'income', 99, '2026-11-30', { entityId: 'building-19' }));
  const report = buildRootReport(state, options);
  assert.ok(!report.services.some(record => record.id === 'foreign-service')); assert.ok(!report.ledger.some(record => record.id === 'foreign-finance'));
});

test('no financial permission produces no financial totals or ledger rows', () => {
  const state = fixture(), user = member(['overview', 'works', 'documents', 'utilities']);
  const report = buildRootReport(filterWorkspace(state, user), { ...options, isOwner: false, permissions: workspacePermissions(state, user) });
  assert.equal(report.financialAccess, 'none'); assert.equal(report.finance, null); assert.deepEqual(report.ledger, []);
  assert.ok(report.works.every(record => !Object.hasOwn(record.data, 'plannedAmount') && !Object.hasOwn(record.data, 'actualAmount')));
});

test('partial financial scope does not claim a whole-house opening or closing balance', () => {
  const state = fixture();
  const report = buildRootReport(state, { ...options, isOwner: false, permissions: { 'building-18': { read: ['finance'], edit: [], accept: false } } });
  assert.equal(report.financialAccess, 'partial'); assert.equal(report.finance!.coverage, 'partial');
  assert.equal(report.finance!.current.openingBalance, null); assert.equal(report.finance!.current.closingBalance, null);
  assert.equal(report.finance!.current.income, 1600000);
});

test('cash flows without an opening record keep the balance unknown, while a recorded zero remains zero', () => {
  const state = fixture(); state.ledger = [entry('income', 'income', 100, '2026-11-10'), entry('expense', 'expense', 20, '2026-11-20')];
  const unknown = buildRootReport(state, options).finance!;
  assert.equal(unknown.current.netMovement, 80); assert.equal(unknown.current.openingBalance, null); assert.equal(unknown.current.closingBalance, null);
  assert.equal(unknown.savings.closingBalance, null); assert.equal(unknown.savings.commitmentsRemaining, null);
  state.ledger = [entry('opening', 'opening', 100, '2026-11-01'), entry('expense', 'expense', 100, '2026-11-20')];
  const zero = buildRootReport(state, options).finance!;
  assert.equal(zero.current.openingBalance, 100); assert.equal(zero.current.closingBalance, 0);
});

test('partial settlement is limited to the report end and voided or mismatched payments do not settle it', () => {
  const state = fixture(); state.ledger = [entry('commitment', 'commitment', 100, '2026-11-01'),
    entry('payment', 'expense', 30, '2026-11-15', { commitmentId: 'commitment' }),
    entry('future-payment', 'expense', 20, '2026-12-01', { commitmentId: 'commitment' }),
    entry('voided-payment', 'expense', 20, '2026-11-20', { commitmentId: 'commitment', voidedAt: generatedAt, voidReason: 'Correction' }),
    entry('wrong-fund', 'expense', 10, '2026-11-25', { commitmentId: 'commitment', fund: 'savings' }),
  ];
  const report = buildRootReport(state, options);
  assert.equal(report.finance!.current.commitmentsRemaining, 70); assert.equal(report.finance!.current.expenses, 30);
  assert.equal(report.finance!.savings.expenses, 10); assert.ok(!report.ledger.some(record => record.id === 'voided-payment'));
  assert.equal(buildRootReport(state, { ...options, to: '2026-12-31' }).finance!.current.commitmentsRemaining, 50);
});

test('balance requires opening entries for each represented cash ledger and treats an opening as its recorded baseline', () => {
  const state = fixture(); state.ledger = [entry('old-income', 'income', 50, '2026-10-01'), entry('opening', 'opening', 100, '2026-11-01'), entry('income', 'income', 20, '2026-11-20')];
  assert.equal(buildRootReport(state, options).finance!.current.closingBalance, 120);
  state.ledger.push(entry('child-expense', 'expense', 10, '2026-11-20', { entityId: 'roof-18' }));
  assert.equal(buildRootReport(state, options).finance!.current.closingBalance, null);
});

test('money aggregation uses decimal cents and refuses unsafe totals', () => {
  const state = fixture(); state.ledger = [entry('first', 'income', 0.1, '2026-11-01'), entry('second', 'income', 0.2, '2026-11-01')];
  assert.equal(buildRootReport(state, options).finance!.current.income, 0.3);
  state.ledger = Array.from({ length: 100 }, (_, i) => entry(`large-${i}`, 'income', 1e12, '2026-11-01'));
  assert.throws(() => buildRootReport(state, options), { code: 'VALIDATION' });
});

test('reports are deterministic for an explicit timestamp and do not mutate the source', () => {
  const state = fixture(), before = structuredClone(state);
  const first = buildRootReport(state, options), second = buildRootReport(state, options);
  assert.deepEqual(first, second); assert.deepEqual(state, before);
  const reversed = { ...state, entities: state.entities.slice().reverse(), works: state.works.slice().reverse(), documents: state.documents.slice().reverse() };
  assert.deepEqual(buildRootReport(reversed, options), first);
});

test('CSV reports carry canonical IDs, preserve unknown amounts as empty cells, and neutralise names', () => {
  const state = fixture(); state.entities.find(entity => entity.id === 'building-18')!.name = '=HYPERLINK("bad")'; state.ledger = [];
  const csv = rootReportCsv(buildRootReport(state, options));
  assert.ok(csv.startsWith('\uFEFF')); assert.ok(csv.includes('"service-report"')); assert.ok(csv.includes("'=HYPERLINK"));
  assert.ok(csv.includes('"closingBalance","","KZT"'));
});

function withExecutionReports(): WorkspaceState {
  const state = fixture(), work = state.works.find(work => work.id === 'work-lift-18')!;
  const add = (id: string, status: WorkReport['status'], periodFrom = '2026-11-01', periodTo = '2026-11-30', entityId = 'building-18') => {
    const workId = `${id}-work`;
    state.works.push({ ...work, id: workId, entityId, serviceId: 'service-a', status: status === 'accepted' ? 'completed' : status === 'submitted' ? 'acceptance' : 'in_progress', acceptedAt: status === 'accepted' ? generatedAt : null });
    const report: WorkReport = {
      id, workId, entityId, serviceId: 'service-a', status, version: status === 'accepted' ? 3 : 1,
      periodFrom, periodTo, performedAt: periodTo, summary: 'Выполненные действия', result: 'Результат', quantity: null, unit: '', documentIds: [],
      createdAt: generatedAt, updatedAt: generatedAt, createdBy: 'Автор', createdByPrincipalId: 'private-report-author', createdByOrganizationId: null,
      submittedAt: status === 'draft' ? null : generatedAt, acceptedAt: status === 'accepted' ? generatedAt : null, rounds: [],
    };
    (state.workReports ||= []).push(report);
  };
  add('execution-draft', 'draft'); add('execution-submitted', 'submitted'); add('execution-returned', 'returned'); add('execution-accepted', 'accepted');
  add('execution-old-period', 'accepted', '2026-10-01', '2026-10-31');
  add('execution-other-house', 'accepted', '2026-11-01', '2026-11-30', 'building-19');
  return state;
}

test('execution workflow status counts and record cards remain separate inventories', () => {
  const report = buildRootReport(withExecutionReports(), options);
  assert.equal(report.summary.reports, 1); assert.equal(report.summary.undatedReports, 1);
  assert.equal(report.summary.executionReports, 4); assert.equal(report.summary.executionDrafts, 1); assert.equal(report.summary.executionSubmitted, 1);
  assert.equal(report.summary.executionReturned, 1); assert.equal(report.summary.executionAccepted, 1); assert.equal(report.summary.executionUndated, 0);
  assert.equal(report.summary.executionAcceptedInPeriod, 2);
  assert.deepEqual(report.executionReports.map(record => record.id), ['execution-accepted', 'execution-draft', 'execution-returned', 'execution-submitted']);
  assert.ok(report.executionReports.every(record => record.kind === 'workReport' && record.data.reportPeriodMatch === 'overlap'));
  assert.ok(report.reportRecords.every(record => record.kind === 'entity'));
  assert.equal(report.basis.acceptance, 'recorded_workflow_decision');
});

test('acceptance timestamps follow Aktau calendar and do not create a ledger payment', () => {
  const state = withExecutionReports(); state.ledger = [];
  state.workReports!.find(report => report.id === 'execution-accepted')!.acceptedAt = '2026-11-29T21:00:00Z';
  const report = buildRootReport(state, { ...options, from: '2026-11-30', to: '2026-11-30' });
  assert.equal(report.summary.executionAcceptedInPeriod, 2); assert.equal(report.finance!.current.expenses, 0);
  assert.equal(report.finance!.current.closingBalance, null); assert.deepEqual(report.ledger, []);
  assert.equal(buildRootReport(state, { ...options, from: '2026-11-29', to: '2026-11-29' }).summary.executionAcceptedInPeriod, 0);
});

test('malformed execution report periods stay explicitly unknown and excluded from period counts', () => {
  const state = withExecutionReports(); state.workReports!.find(report => report.id === 'execution-draft')!.periodFrom = '';
  const report = buildRootReport(state, options);
  assert.equal(report.summary.executionReports, 3); assert.equal(report.summary.executionUndated, 1); assert.equal(report.summary.executionDrafts, 0);
  assert.equal(report.executionReports.find(record => record.id === 'execution-draft')!.data.reportPeriodMatch, 'unknown');
});

test('execution report exports keep canonical version and acceptance basis without treating them as house-card reports', () => {
  const state = withExecutionReports();
  state.ledger.push(entry('accepted-expense', 'expense', 125, '2026-11-30', { workId: 'execution-accepted-work', acceptedReportId: 'execution-accepted', acceptedReportVersion: 3 }));
  const report = buildRootReport(state, options), csv = rootReportCsv(report);
  const expense = report.ledger.find(record => record.id === 'accepted-expense')!;
  assert.equal(expense.data.acceptedReportId, 'execution-accepted'); assert.equal(expense.data.acceptedReportVersion, 3);
  assert.equal(report.executionReports.find(record => record.id === 'execution-accepted')!.version, 3);
  assert.ok(csv.includes('"executionReports","execution-accepted"')); assert.ok(csv.includes('acceptedReportVersion'));
  assert.ok(!JSON.stringify(report).includes('private-report-author'));
});

test('service reports aggregate only linked jobs, reports, exact work documents and authorized work costs', () => {
  const state = withExecutionReports(), reportId = 'execution-accepted', workId = `${reportId}-work`;
  const accepted = state.workReports!.find(report => report.id === reportId)!, work = state.works.find(work => work.id === workId)!;
  accepted.entityId = 'roof-18'; work.entityId = 'roof-18'; work.dueDate = '2026-11-30';
  state.documents.push({ ...state.documents.find(document => document.id === 'document-period')!, id: 'service-work-document', workId, entityId: 'roof-18' },
    { ...state.documents.find(document => document.id === 'document-period')!, id: 'other-roof-document', entityId: 'roof-18', workId: null },
    { ...state.documents.find(document => document.id === 'document-period')!, id: 'mismatched-report-document', entityId: 'building-19', workId });
  state.ledger = [entry('service-cost', 'expense', 125, '2026-11-30', { workId, acceptedReportId: reportId, acceptedReportVersion: accepted.version }),
    entry('unrelated-house-cost', 'expense', 250, '2026-11-30'),
    entry('foreign-cost', 'expense', 999, '2026-11-30', { entityId: 'building-19', workId }),
    entry('service-budget-opening', 'opening', 500, '2026-11-01', { workId }),
  ];
  const result = buildRootReport(state, { ...options, rootId: 'service-a' });
  assert.ok(result.works.some(record => record.id === workId)); assert.ok(result.executionReports.some(record => record.id === reportId));
  assert.ok(!result.executionReports.some(record => record.id === 'execution-other-house'));
  assert.deepEqual(result.documents.map(record => record.id), ['service-work-document']);
  assert.deepEqual(result.ledger.map(record => record.id), ['service-budget-opening', 'service-cost']);
  assert.equal(result.finance!.current.expenses, 125); assert.equal(result.finance!.current.closingBalance, null);
  assert.equal(result.basis.financialScope, 'object_ledgers_and_service_work_entries');
  const restricted = buildRootReport(state, { ...options, rootId: 'service-a', isOwner: false, permissions: { 'service-a': { read: ['overview', 'utilities', 'works', 'finance'], edit: [], accept: false }, 'roof-18': { read: ['works'], edit: [], accept: false } } });
  assert.deepEqual(restricted.ledger, []); assert.equal(restricted.financialAccess, 'partial'); assert.equal(restricted.finance!.current.closingBalance, null);
  const allowedHouse = buildRootReport(state, { ...options, rootId: 'service-a', isOwner: false, permissions: { 'building-18': { read: ['finance'], edit: [], accept: false } } });
  assert.equal(allowedHouse.finance!.current.expenses, 125); assert.equal(allowedHouse.financialAccess, 'partial');
  assert.ok(!allowedHouse.ledger.some(record => record.id === 'unrelated-house-cost'));
});
