import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHouseFinancialReport, houseFinancialReportCsv, houseFinancialReportPeriod, houseFinancialScopeCoverage } from '../lib/house-financial-report.ts';
import { createSeedState } from '../lib/seed.ts';
import { filterWorkspace, workspacePermissions } from '../lib/workspace-policy.ts';
import type { DocumentRecord, LedgerEntry, SectionKey, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';

const workspaceId = `ws_${'1'.repeat(32)}`;
const options = { houseId: 'building-18', workspaceId, periodKind: 'month' as const, period: '2026-11', generatedAt: '2026-12-01T08:00:00Z', isOwner: true };

function fixture(): WorkspaceState {
  const state = createSeedState();
  state.ledger = []; state.documents = []; state.tariffs = []; state.works = []; state.workReports = [];
  return state;
}
function entry(id: string, kind: LedgerEntry['kind'], amount: number, date: string, extra: Partial<LedgerEntry> = {}): LedgerEntry {
  return { id, entityId: 'building-18', fund: 'current', kind, amount, date, title: id, source: 'Платёжный документ', workId: null, ...extra };
}
function document(id: string, extra: Partial<DocumentRecord> = {}): DocumentRecord {
  return { id, entityId: 'building-18', title: 'Акт выполненных работ', category: 'Акт', filename: 'act.pdf', uploadedAt: options.generatedAt,
    validUntil: null, visibility: 'staff', source: 'Подрядчик', fileKey: 'private-storage-key-must-stay-private', mime: 'application/pdf', size: 100,
    version: 1, previewKind: 'pdf', ...extra };
}
function member(modules: SectionKey[]): WorkspaceSession {
  return { principalId: 'financial-reader', email: 'finance@example.test', actor: 'Читатель', workspaceId, ownerId: 'owner', isOwner: false,
    membership: { id: 'financial-member', workspaceId, principalId: 'financial-reader', email: 'finance@example.test', organizationId: null, role: 'manager', entityIds: ['building-18'], modules,
      validFrom: '2020-01-01T00:00:00Z', validTo: null, revokedAt: null, version: 1, createdBy: 'owner' } };
}

test('monthly and annual periods validate keys and handle leap years', () => {
  assert.equal(houseFinancialReportPeriod('month', '2024-02').to, '2024-02-29');
  assert.equal(houseFinancialReportPeriod('month', '2026-02').to, '2026-02-28');
  assert.deepEqual(houseFinancialReportPeriod('year', '2026'), { kind: 'year', key: '2026', from: '2026-01-01', to: '2026-12-31', label: '2026 год' });
  for (const period of ['2026', '2026-00', '2026-13', '2026-1', '2026-02-30', ' 2026-11', '0000-01']) {
    assert.throws(() => buildHouseFinancialReport(fixture(), { ...options, period }), { code: 'VALIDATION' });
  }
  assert.throws(() => houseFinancialReportPeriod('year', '2026-01'), { code: 'VALIDATION' });
});

test('the root must be a permitted house and snapshot metadata must be explicit', () => {
  const state = fixture();
  for (const houseId of ['missing', 'roof-18']) assert.throws(() => buildHouseFinancialReport(state, { ...options, houseId }), { code: 'NOT_FOUND' });
  assert.throws(() => buildHouseFinancialReport(state, { ...options, isOwner: false }), { code: 'FORBIDDEN' });
  assert.throws(() => buildHouseFinancialReport(state, { ...options, isOwner: false, permissions: { 'building-18': { read: ['works'], edit: ['finance'], accept: false } } }), { code: 'FORBIDDEN' });
  for (const generatedAt of ['', '2026-12-01', '2026-12-01T08:00:00', '2026-02-30T08:00:00Z']) assert.throws(() => buildHouseFinancialReport(state, { ...options, generatedAt }), { code: 'VALIDATION' });
  assert.throws(() => buildHouseFinancialReport(state, { ...options, workspaceId: '' }), { code: 'VALIDATION' });
});

test('opening + income - expenses = closing independently for current and savings funds', () => {
  const state = fixture(); state.ledger = [
    entry('start', 'opening', 100, '2026-10-01'), entry('before', 'expense', 20, '2026-10-31'),
    entry('income', 'income', 10.1, '2026-11-01'), entry('cost', 'expense', 30.2, '2026-11-30'),
    entry('savings-start', 'opening', 50, '2026-11-01', { fund: 'savings' }),
    entry('savings-cost', 'expense', 50, '2026-11-30', { fund: 'savings' }),
    entry('future', 'income', 999, '2026-12-01'),
  ];
  const report = buildHouseFinancialReport(state, options);
  assert.equal(report.funds.current.openingBalance, 80); assert.equal(report.funds.current.income, 10.1);
  assert.equal(report.funds.current.expenses, 30.2); assert.equal(report.funds.current.netMovement, -20.1);
  assert.equal(report.funds.current.closingBalance, 59.9); assert.equal(report.funds.current.balanceStatus, 'calculated');
  assert.equal(report.funds.savings.openingBalance, 50); assert.equal(report.funds.savings.closingBalance, 0);
  assert.equal(report.funds.savings.income, 0); assert.equal(report.funds.current.cashAsOf, '2026-11-30');
  assert.equal(report.entries.find(row => row.id === 'before')!.role, 'balance_basis');
  assert.ok(!report.entries.some(row => row.id === 'future')); assert.equal(report.basis.bankReconciled, false);
});

test('empty, commitment-only and flow-only funds do not invent an opening or a zero bank balance', () => {
  const state = fixture();
  let report = buildHouseFinancialReport(state, options);
  for (const fund of ['current', 'savings'] as const) {
    assert.equal(report.funds[fund].income, null); assert.equal(report.funds[fund].closingBalance, null); assert.equal(report.funds[fund].commitmentsRemaining, null);
  }
  state.ledger = [entry('promise', 'commitment', 300, '2026-11-01', { fund: 'savings' })];
  report = buildHouseFinancialReport(state, options);
  assert.equal(report.funds.savings.commitmentsRemaining, 300); assert.equal(report.funds.savings.income, null); assert.equal(report.funds.savings.cashAsOf, null);
  state.ledger.push(entry('cash-in', 'income', 0.1, '2026-11-02'), entry('cash-out', 'expense', 0.1, '2026-11-02'));
  report = buildHouseFinancialReport(state, options);
  assert.equal(report.funds.current.netMovement, 0); assert.equal(report.funds.current.closingBalance, null); assert.equal(report.funds.current.openingBalance, null);
  assert.ok(report.warnings.some(warning => warning.code === 'missing_opening' && warning.fund === 'current'));
});

test('a recorded zero is known, while every represented object ledger needs its own opening', () => {
  const state = fixture(); state.ledger = [entry('zero', 'opening', 0, '2026-11-01')];
  assert.equal(buildHouseFinancialReport(state, options).funds.current.closingBalance, 0);
  state.ledger.push(entry('roof-cost', 'expense', 50, '2026-11-02', { entityId: 'roof-18' }));
  assert.equal(buildHouseFinancialReport(state, options).funds.current.closingBalance, null);
  state.ledger.push(entry('roof-start', 'opening', 100, '2026-11-01', { entityId: 'roof-18' }));
  const report = buildHouseFinancialReport(state, options);
  assert.equal(report.funds.current.openingBalance, 100); assert.equal(report.funds.current.closingBalance, 50);
});

test('an opening after period start and conflicting openings make the balance unknown', () => {
  const state = fixture(); state.ledger = [entry('start', 'opening', 100, '2026-11-10'), entry('cost', 'expense', 20, '2026-11-12')];
  let report = buildHouseFinancialReport(state, options);
  assert.equal(report.funds.current.openingBalance, null); assert.equal(report.funds.current.closingBalance, null); assert.equal(report.funds.current.netMovement, -20);
  assert.ok(report.warnings.some(warning => warning.code === 'opening_inside_period'));
  state.ledger = [entry('first', 'opening', 100, '2026-01-01'), entry('second', 'opening', 200, '2026-10-01')];
  report = buildHouseFinancialReport(state, options);
  assert.equal(report.funds.current.closingBalance, null); assert.ok(report.warnings.some(warning => warning.code === 'conflicting_opening'));
});

test('opening entries are baselines and do not double count older flows', () => {
  const state = fixture(); state.ledger = [entry('older', 'income', 50, '2026-10-01'), entry('baseline', 'opening', 100, '2026-11-01'), entry('new', 'income', 10, '2026-11-30')];
  const report = buildHouseFinancialReport(state, options);
  assert.equal(report.funds.current.openingBalance, 100); assert.equal(report.funds.current.closingBalance, 110);
});

test('partial settlements honor the period end and retain cancelled payments as provenance', () => {
  const state = fixture(); state.ledger = [
    entry('obligation', 'commitment', 100, '2026-10-01'),
    entry('paid-before', 'expense', 10, '2026-10-20', { commitmentId: 'obligation' }),
    entry('paid-now', 'expense', 20, '2026-11-15', { commitmentId: 'obligation' }),
    entry('cancelled', 'expense', 20, '2026-11-20', { commitmentId: 'obligation', voidedAt: '2026-12-01T05:00:00Z', voidReason: 'Исправление' }),
    entry('paid-next', 'expense', 70, '2026-12-02', { commitmentId: 'obligation' }),
    entry('withdrawn', 'commitment', 25, '2026-11-05', { voidedAt: '2026-11-06T05:00:00Z', voidReason: 'Отмена' }),
  ];
  const report = buildHouseFinancialReport(state, options), commitment = report.commitments.find(row => row.id === 'obligation')!;
  assert.equal(commitment.status, 'partial'); assert.equal(commitment.paidAmount, 30); assert.equal(commitment.remainingAmount, 70);
  assert.deepEqual(commitment.paymentIds, ['paid-before', 'paid-now']); assert.deepEqual(commitment.voidedPaymentIds, ['cancelled']);
  assert.equal(report.funds.current.commitmentsRemaining, 70); assert.equal(report.funds.current.expenses, 20);
  assert.equal(report.funds.current.commitmentAsOf, '2026-11-15'); assert.ok(report.entries.some(row => row.id === 'cancelled' && row.voidedAt));
  assert.equal(report.commitments.find(row => row.id === 'withdrawn')!.status, 'voided');
  assert.ok(report.warnings.some(warning => warning.code === 'later_corrections'));
  const annual = buildHouseFinancialReport(state, { ...options, periodKind: 'year', period: '2026' });
  assert.equal(annual.commitments.find(row => row.id === 'obligation')!.status, 'paid'); assert.equal(annual.funds.current.commitmentsRemaining, 0);
});

test('the same work never settles a commitment without an explicit valid reference', () => {
  const state = fixture(); state.ledger = [entry('obligation', 'commitment', 100, '2026-11-01'), entry('unlinked-payment', 'expense', 30, '2026-11-02')];
  assert.equal(buildHouseFinancialReport(state, options).funds.current.commitmentsRemaining, 100);
  state.ledger.push(entry('wrong-fund', 'expense', 10, '2026-11-05', { fund: 'savings', commitmentId: 'obligation' }));
  const report = buildHouseFinancialReport(state, options);
  assert.equal(report.funds.current.commitmentsRemaining, null); assert.equal(report.funds.savings.expenses, 10);
  assert.equal(report.commitments[0].status, 'unknown'); assert.equal(report.commitments[0].paidAmount, 0);
  assert.ok(report.warnings.some(warning => warning.code === 'invalid_settlement'));
});

test('overpayment is visible as an inconsistency rather than silently clipped to zero', () => {
  const state = fixture(); state.ledger = [entry('obligation', 'commitment', 100, '2026-11-01'), entry('overpaid', 'expense', 110, '2026-11-02', { commitmentId: 'obligation' })];
  const report = buildHouseFinancialReport(state, options);
  assert.equal(report.commitments[0].paidAmount, 110); assert.equal(report.commitments[0].remainingAmount, null); assert.equal(report.funds.current.expenses, 110);
  assert.ok(report.warnings.some(warning => warning.code === 'overpaid_commitment'));
});

test('neighbouring houses, connected networks and malformed nested houses never join the ledger', () => {
  const state = fixture(); state.entities.find(entity => entity.id === 'building-19')!.parentId = 'roof-18';
  state.ledger = [entry('own', 'income', 1, '2026-11-01'), entry('other-house', 'income', 999, '2026-11-01', { entityId: 'building-19' }), entry('network', 'income', 777, '2026-11-01', { entityId: 'network-water-1' })];
  const report = buildHouseFinancialReport(state, options);
  assert.deepEqual(report.entries.map(row => row.id), ['own']); assert.equal(report.funds.current.income, 1);
});

test('financial projection and section permissions protect linked work, document and foreign identifiers', () => {
  const state = fixture(), seed = createSeedState(); state.works = [seed.works.find(work => work.id === 'work-lift-18')!];
  state.ledger = [entry('own', 'expense', 25, '2026-11-01', { workId: 'work-lift-18' }), entry('foreign', 'income', 999, '2026-11-01', { entityId: 'building-19' })];
  state.documents = [document('private-doc', { workId: 'work-lift-18', linkedRecordIds: ['own'] })];
  const user = member(['finance']);
  const report = buildHouseFinancialReport(filterWorkspace(state, user), { ...options, isOwner: false, permissions: workspacePermissions(state, user) });
  assert.equal(report.entries.length, 1); assert.equal(report.entries[0].workId, null); assert.deepEqual(report.documents, []); assert.deepEqual(report.works, []);
  const serialized = JSON.stringify(report);
  assert.ok(!serialized.includes('private-doc')); assert.ok(!serialized.includes('work-lift-18')); assert.ok(!serialized.includes('foreign'));
  const partial = buildHouseFinancialReport(state, { ...options, isOwner: false, permissions: { 'building-18': { read: ['finance'], edit: [], accept: false } } });
  assert.equal(partial.financialAccess, 'partial'); assert.equal(partial.funds.current.openingBalance, null); assert.equal(partial.funds.current.closingBalance, null);
});

test('works, primary documents and applicable tariffs retain their IDs without counting work cards as payments', () => {
  const state = fixture(), seed = createSeedState();
  const work = { ...seed.works.find(work => work.id === 'work-lift-18')!, dueDate: '2026-11-20', actualAmount: 999, plannedAmount: 1000 };
  state.works = [work];
  state.ledger = [entry('payment', 'expense', 30, '2026-11-20', { workId: work.id })];
  state.documents = [document('act', { workId: work.id, linkedRecordIds: ['payment', 'foreign-record'] })];
  state.tariffs = [
    { id: 'tariff', entityId: 'building-18', providerId: 'org-water', service: 'Вода', rate: 10.5, unit: 'м³', validFrom: '2026-01-01', validTo: null, category: 'Жильцы', basis: 'Приказ', demo: false },
    { id: 'old-tariff', entityId: 'building-18', providerId: 'org-water', service: 'Вода', rate: 5, unit: 'м³', validFrom: '2025-01-01', validTo: '2025-12-31', category: 'Жильцы', basis: 'Приказ', demo: false },
  ];
  const report = buildHouseFinancialReport(state, options);
  assert.equal(report.funds.current.expenses, 30); assert.equal(report.works[0].reportedActualAmount, 999); assert.equal(report.works[0].ledgerExpenses, 30);
  assert.deepEqual(report.works[0].ledgerExpenseIds, ['payment']); assert.deepEqual(report.entries[0].documentIds, ['act']);
  assert.deepEqual(report.documents[0].linkedRecordIds, ['payment', work.id]); assert.match(report.documents[0].downloadUrl, /\/api\/documents\/act\?/);
  assert.ok(!JSON.stringify(report).includes('private-storage-key')); assert.ok(!JSON.stringify(report).includes('foreign-record'));
  assert.deepEqual(report.tariffs.map(row => row.id), ['tariff']); assert.equal(report.basis.tariffRatesAppliedToCharges, false);
  state.ledger = [];
  const unpaid = buildHouseFinancialReport(state, options);
  assert.equal(unpaid.funds.current.expenses, null); assert.ok(unpaid.warnings.some(warning => warning.code === 'work_amount_without_payment'));
});

test('server coverage detects completely hidden descendant ledgers without exporting their identifiers', () => {
  const state = fixture();
  const house = { ...state.entities.find(entity => entity.id === 'building-18')!, visibility: 'public' as const };
  const hidden = { ...state.entities.find(entity => entity.id === 'roof-18')!, visibility: 'staff' as const, parentId: house.id };
  state.entities = [house, hidden];
  state.ledger = [entry('visible-opening', 'opening', 100, '2026-11-01'), entry('private-opening', 'opening', 200, '2026-11-01', { entityId: hidden.id })];
  const user = member(['finance']); user.membership!.role = 'resident';
  const permissions = workspacePermissions(state, user);
  const scope = houseFinancialScopeCoverage(state, permissions, false);
  assert.deepEqual(scope, { 'building-18': 'partial' });
  const projected = filterWorkspace(state, user);
  assert.deepEqual(projected.entities.map(entity => entity.id), [house.id]);
  const report = buildHouseFinancialReport(projected, { ...options, isOwner: false, permissions, scopeCoverage: scope[house.id] });
  assert.equal(report.financialAccess, 'partial'); assert.equal(report.funds.current.balanceStatus, 'partial');
  assert.equal(report.funds.current.openingBalance, null); assert.equal(report.funds.current.closingBalance, null);
  assert.ok(report.warnings.some(warning => warning.code === 'partial_financial_access'));
  assert.equal(buildHouseFinancialReport(state, options).funds.current.closingBalance, 300);
  assert.ok(!JSON.stringify({ scope, report }).includes(hidden.id));
  assert.ok(!JSON.stringify(report).includes('private-opening'));
});

test('only server-attested complete scope allows a member to calculate whole-house balances', () => {
  const state = fixture(); state.ledger = [entry('opening', 'opening', 100, '2026-11-01')];
  const user = member(['finance']), permissions = workspacePermissions(state, user);
  const projected = filterWorkspace(state, user), scope = houseFinancialScopeCoverage(state, permissions, false);
  assert.equal(scope['building-18'], 'full'); assert.ok(!Object.hasOwn(scope, 'building-19'));
  const report = buildHouseFinancialReport(projected, { ...options, isOwner: false, permissions, scopeCoverage: scope['building-18'] });
  assert.equal(report.financialAccess, 'full'); assert.equal(report.funds.current.closingBalance, 100);
  const unverified = buildHouseFinancialReport(projected, { ...options, isOwner: false, permissions });
  assert.equal(unverified.financialAccess, 'partial'); assert.equal(unverified.funds.current.closingBalance, null);
});

test('coverage never crosses another house boundary, including malformed nesting', () => {
  const state = fixture(); state.entities.find(entity => entity.id === 'building-19')!.parentId = 'roof-18';
  const user = member(['finance']), permissions = workspacePermissions(state, user);
  assert.equal(houseFinancialScopeCoverage(state, permissions)['building-18'], 'full');
  assert.ok(!Object.hasOwn(houseFinancialScopeCoverage(state, permissions), 'building-19'));
});

test('invalid dates, money precision, duplicate IDs and unsafe sums fail rather than falsify results', () => {
  const state = fixture();
  for (const value of [NaN, Infinity, -1, 0.001, 1e13]) {
    state.ledger = [entry('bad', 'income', value, '2026-11-01')];
    assert.throws(() => buildHouseFinancialReport(state, options), { code: 'VALIDATION' });
  }
  state.ledger = [entry('bad', 'income', 10, '2026-02-30')]; assert.throws(() => buildHouseFinancialReport(state, options), { code: 'VALIDATION' });
  state.ledger = [entry('duplicate', 'income', 1, '2026-11-01'), entry('duplicate', 'income', 1, '2026-11-01')];
  assert.throws(() => buildHouseFinancialReport(state, options), { code: 'VALIDATION' });
  state.ledger = Array.from({ length: 100 }, (_, index) => entry(`large-${index}`, 'income', 1e12, '2026-11-01'));
  assert.throws(() => buildHouseFinancialReport(state, options), { code: 'VALIDATION' });
});

test('a deterministic snapshot does not mutate input and ignores array ordering', () => {
  const state = fixture(); state.ledger = [entry('second', 'income', 0.2, '2026-11-02'), entry('first', 'income', 0.1, '2026-11-01')];
  state.documents = [document('z', { linkedRecordIds: ['first'] }), document('a', { linkedRecordIds: ['second'] })];
  const before = structuredClone(state), report = buildHouseFinancialReport(state, options);
  assert.deepEqual(state, before); assert.equal(report.funds.current.income, 0.3); assert.equal(report.workspaceRevision, state.revision);
  assert.deepEqual(buildHouseFinancialReport({ ...state, entities: state.entities.slice().reverse(), ledger: state.ledger.slice().reverse(), documents: state.documents.slice().reverse() }, options), report);
  assert.deepEqual(buildHouseFinancialReport(state, options), report);
  assert.doesNotThrow(() => JSON.stringify(report));
});

test('CSV preserves identifiers and unknown cells and neutralizes spreadsheet formulas', () => {
  const state = fixture(); state.entities.find(entity => entity.id === 'building-18')!.name = '=HYPERLINK("https://example.test")';
  state.ledger = [entry('id-1', 'income', 1, '2026-11-01', { title: '+SUM(1,2)', source: '@malicious' })];
  const csv = houseFinancialReportCsv(buildHouseFinancialReport(state, options));
  assert.ok(csv.startsWith('\uFEFF')); assert.match(csv, /"'\+SUM\(1,2\)"/); assert.match(csv, /"'@malicious"/);
  assert.match(csv, /"closingBalance","","KZT"/); assert.match(csv, /"id-1"/); assert.match(csv, /"workspace_revision"/);
  assert.match(csv, /"bankReconciled","false"/); assert.match(csv, /"officialForm","false"/);
});
