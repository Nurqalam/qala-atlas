import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import { applyRegulatoryMutation, canCreateRegulatoryCase, regulatoryCasePermissions, regulatoryMeta, regulatoryProjection } from '../lib/regulatory.ts';
import { periodHasEnded, regulatoryNotices, reportingControlDate } from '../lib/regulatory-calendar.ts';
import { regulatoryRule, regulatorySources } from '../lib/regulatory-rules.ts';
import { applyGovernanceMutation } from '../lib/governance.ts';
import type { SectionKey, ViewRole, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';
import type { RegulatoryCaseInput, RegulatoryMutation } from '../lib/regulatory-contracts.ts';

const NOW = '2026-11-30T08:00:00.000Z';
const WORKSPACE = 'ws_' + 'e'.repeat(32);
const HOUSE = 'building-18';
const MODULES: SectionKey[] = ['overview', 'technical', 'utilities', 'condition', 'facade', 'finance', 'works', 'documents', 'relations', 'history'];
const OWNER: WorkspaceSession = {
  principalId: 'reg-owner-principal', ownerId: 'reg-owner-principal', email: 'owner@example.test',
  actor: 'Владелец', workspaceId: WORKSPACE, isOwner: true, membership: null,
};

function member(name: string, organizationId = 'org-manager', role: ViewRole = 'manager'): WorkspaceSession {
  const membership = {
    id: 'reg-member-' + name, workspaceId: WORKSPACE, principalId: 'reg-principal-' + name,
    email: name + '@example.test', organizationId, role, entityIds: [HOUSE], modules: [...MODULES],
    validFrom: '2020-01-01T00:00:00Z', validTo: '2099-01-01T00:00:00Z', revokedAt: null,
    version: 1, createdBy: OWNER.principalId,
  };
  return { ...OWNER, principalId: membership.principalId, email: membership.email, actor: membership.email, isOwner: false, membership };
}

const MANAGER = member('preparer');
const REVIEWER = member('reviewer');
const OTHER_ORGANIZATION = member('other', 'org-lift');
const RESIDENT = member('resident', 'org-manager', 'resident');
const PUBLIC = member('public', 'org-manager', 'public');
const LIFT = member('lift', 'org-manager', 'lift');

function fixture(): WorkspaceState {
  const state = createSeedState();
  state.organizationAssignments = ['org-manager', 'org-lift'].map(organizationId => ({
    id: 'reg-assignment-' + organizationId, organizationId, entityIds: [HOUSE], modules: [...MODULES],
    validFrom: '2020-01-01T00:00:00Z', validTo: '2099-01-01T00:00:00Z', source: 'Договор управления',
    revokedAt: null, version: 1, updatedAt: NOW, createdBy: 'Владелец', updatedBy: 'Владелец',
  }));
  for (const [id, entityId] of [['original-report', HOUSE], ['delivery-receipt', HOUSE], ['review-act', HOUSE], ['other-house-report', 'building-19']]) {
    state.documents.push({
      id, entityId, title: id, category: 'Отчёт', filename: id + '.pdf', uploadedAt: NOW, validUntil: null,
      visibility: 'staff', source: 'Загруженный документ', fileKey: 'test/' + id + '.pdf', mime: 'application/pdf', size: 200, version: 1,
    });
  }
  return state;
}

const MONTHLY: RegulatoryCaseInput = {
  entityId: HOUSE, ruleId: 'housing-monthly-report', period: '2026-10', triggerDate: null,
  dueDate: '2026-11-20', deadlineBasis: 'Пункт 1 статьи 46; контрольная дата по отчётному месяцу.',
  internalDueDate: '2026-11-18', applicabilityBasis: 'Организация управляет домом по договору.',
  details: 'Отчёт за октябрь с приложениями.', responsibleOrganizationId: 'org-manager',
  instructionId: null, workId: null, meetingId: null, remindDays: 3,
};

const MANUAL: RegulatoryCaseInput = {
  ...MONTHLY, ruleId: 'house-annual-inspection', period: '', triggerDate: '2026-11-01',
  dueDate: '2026-12-10', deadlineBasis: 'Срок осмотра установлен утверждённым планом.', internalDueDate: null,
};

function run(state: WorkspaceState, mutation: RegulatoryMutation, session = MANAGER, now = NOW): WorkspaceState {
  return applyRegulatoryMutation(state, session, mutation, now);
}
function create(state = fixture(), input = MONTHLY, session = MANAGER, now = NOW): WorkspaceState {
  return run(state, { action: 'regulatory.create', input }, session, now);
}
const last = (state: WorkspaceState) => state.regulatoryCases!.at(-1)!;
type Advance = Extract<RegulatoryMutation, { action: 'regulatory.advance' }>;
function advance(state: WorkspaceState, step: Advance['step'], patch: Partial<Advance> = {}, session = MANAGER, now = NOW): WorkspaceState {
  const record = last(state);
  return run(state, {
    action: 'regulatory.advance', id: record.id, version: record.version, step,
    comment: 'Документы и основание проверены.', occurredOn: '2026-11-30', documentIds: ['original-report'],
    ...patch,
  }, session, now);
}
function prepared(state = create()): WorkspaceState {
  return advance(state, 'prepare', { occurredOn: '2026-11-10' });
}
function provided(state = prepared()): WorkspaceState {
  return advance(state, 'provide', {
    occurredOn: '2026-11-12', documentIds: ['delivery-receipt'], channel: 'Личное вручение', recipientGroup: 'Совет дома',
  });
}
function closed(state = provided()): WorkspaceState {
  return advance(state, 'close', { occurredOn: '2026-11-15', documentIds: ['review-act'] }, REVIEWER);
}

function addGovernanceLinks(state: WorkspaceState, entityId: string): WorkspaceState {
  let next = applyGovernanceMutation(state, OWNER, {
    action: 'governance.instruction.save', version: 0,
    input: {
      entityId, title: 'Подготовить отчёт', kind: 'internal', description: 'Подготовить приложения', expectedResult: 'Отчёт',
      assigneeId: null, dueDate: '2026-12-01', reviewDueDate: null, remindDays: 3,
      basis: 'Внутренний план', documentIds: [], meetingId: null, workId: null,
      authorityName: '', authorityNumber: '', authorityDate: null, authorityDueDate: null,
    },
  }, [], NOW).state;
  next = applyGovernanceMutation(next, OWNER, {
    action: 'governance.meeting.save', version: 0,
    input: {
      entityId, title: 'Собрание собственников', initiator: 'management', initiatorName: 'Управляющая организация',
      basis: 'Договор управления', format: 'in_person', scheduledAt: '2026-12-01T18:00:00+05:00', votingEndsAt: null,
      location: 'Помещение управления', agenda: '1. Годовой план', noticeDate: null, noticeMethod: '', noticeDocumentIds: [],
      protocolDocumentId: null, protocolNumber: '', protocolDate: null, chair: '', secretary: '', decisions: '', publicationNote: '',
    },
  }, [], NOW).state;
  return next;
}

test('report calendar handles December, leap February, minimum applicable periods and invalid inputs', () => {
  assert.equal(reportingControlDate('monthly-report', '2026-12', '2025-09'), '2027-01-20');
  assert.equal(reportingControlDate('monthly-report', '2028-02', '2025-09'), '2028-03-20');
  assert.equal(reportingControlDate('annual-report', '2028', '2025'), '2029-04-01');
  assert.equal(reportingControlDate('monthly-report', '2025-09', '2025-09'), '2025-10-20');
  assert.equal(reportingControlDate('annual-report', '2025', '2025'), '2026-04-01');
  assert.equal(reportingControlDate('monthly-report', '2025-08', '2025-09'), null);
  assert.equal(reportingControlDate('annual-report', '2024', '2025'), null);
  for (const period of ['', '2026-00', '2026-13', '2026-1', '2026-11-01', '2026-11 ']) {
    assert.equal(reportingControlDate('monthly-report', period), null, period);
  }
  assert.equal(reportingControlDate('annual-report', '2026-01'), null);
  assert.equal(reportingControlDate('manual', '2026-11'), null);
});

test('period completion follows Aktau midnight rather than UTC or elapsed month lengths', () => {
  const record = last(create(fixture(), { ...MONTHLY, period: '2028-02', dueDate: '2028-03-20' }));
  assert.equal(periodHasEnded(record, '2028-02-29T18:59:59Z'), false);
  assert.equal(periodHasEnded(record, '2028-02-29T19:00:00Z'), true);
  const annual = { ...record, rule: { ...record.rule, calculation: 'annual-report' as const }, period: '2026' };
  assert.equal(periodHasEnded(annual, '2026-12-31T18:59:59Z'), false);
  assert.equal(periodHasEnded(annual, '2026-12-31T19:00:00Z'), true);
});

test('creation fixes reporting control date and rejects unsupported historical or malformed dates', () => {
  const before = fixture();
  const snapshot = structuredClone(before);
  const state = create(before);
  assert.deepEqual(before, snapshot);
  assert.equal(last(state).dueDate, '2026-11-20');
  assert.equal(last(state).version, 1);
  assert.equal(state.revision, before.revision + 1);
  assert.equal(last(state).events[0].action, 'created');
  assert.throws(() => create(fixture(), { ...MONTHLY, dueDate: '2026-11-21' }), { code: 'REGULATORY_DEADLINE' });
  assert.throws(() => create(fixture(), { ...MONTHLY, period: '2025-08', dueDate: '2025-09-20' }), { code: 'REGULATORY_PERIOD' });
  assert.throws(() => create(fixture(), { ...MONTHLY, ruleId: 'housing-annual-report', period: '2024', dueDate: '2025-04-01' }), { code: 'REGULATORY_PERIOD' });
  for (const dueDate of ['2026-02-29', '2026-02-30', '2026-13-01', '2026-11-20T00:00:00Z']) {
    assert.throws(() => create(fixture(), { ...MANUAL, dueDate }), { code: 'REGULATORY_DATE' });
  }
  assert.equal(last(create(fixture(), { ...MANUAL, dueDate: '2028-02-29' })).dueDate, '2028-02-29');
  assert.throws(() => create(fixture(), { ...MANUAL, triggerDate: null }), { code: 'REGULATORY_DATE' });
  assert.throws(() => create(fixture(), { ...MANUAL, period: '2026-11' }), { code: 'REGULATORY_PERIOD' });
  assert.throws(() => create(fixture(), { ...MANUAL, deadlineBasis: ' ' }), { code: 'REGULATORY_INPUT' });
  for (const remindDays of [-1, 91, NaN, 1.5]) assert.throws(() => create(fixture(), { ...MANUAL, remindDays }), { code: 'REGULATORY_REMINDER' });
});

test('a report cannot be prepared before its period ends or with an earlier preparation date', () => {
  const currentMonth = create(fixture(), { ...MONTHLY, period: '2026-11', dueDate: '2026-12-20' });
  assert.equal(regulatoryCasePermissions(currentMonth, MANAGER, last(currentMonth), NOW).prepare, false);
  assert.throws(() => advance(currentMonth, 'prepare'), { code: 'REGULATORY_STAGE' });
  assert.throws(() => advance(create(), 'prepare', { occurredOn: '2026-10-31' }), { code: 'REGULATORY_PERIOD_OPEN' });
  const valid = advance(currentMonth, 'prepare', { occurredOn: '2026-12-01' }, MANAGER, '2026-11-30T19:00:00Z');
  assert.equal(last(valid).preparedOn, '2026-12-01');
});

test('house and period are unique even after closure; stale versions cannot overwrite actions', () => {
  const state = create();
  assert.throws(() => create(state), { code: 'REGULATORY_DUPLICATE' });
  assert.throws(() => create(closed(provided(prepared(state)))), { code: 'REGULATORY_DUPLICATE' });
  const record = last(state);
  assert.throws(() => run(state, {
    action: 'regulatory.reschedule', id: record.id, version: 0, internalDueDate: '2026-12-01', remindDays: 3, reason: 'Перенос',
  }), { code: 'CONFLICT' });
  assert.throws(() => advance(prepared(state), 'provide', { version: record.version }), { code: 'CONFLICT' });
  const otherMonth = create(state, { ...MONTHLY, period: '2026-09', dueDate: '2026-10-20' });
  assert.equal(otherMonth.regulatoryCases!.length, 2);
  const otherHouse = create(state, { ...MONTHLY, entityId: 'building-19', responsibleOrganizationId: null }, OWNER);
  assert.equal(otherHouse.regulatoryCases!.length, 2);
});

test('rescheduling changes only the internal deadline and preserves overdue control, evidence and history', () => {
  let state = provided();
  const before = structuredClone(last(state));
  state = run(state, {
    action: 'regulatory.reschedule', id: before.id, version: before.version,
    internalDueDate: '2026-12-25', remindDays: 1, reason: 'Внутренний план устранения замечаний',
  });
  const record = last(state);
  assert.equal(record.dueDate, before.dueDate);
  assert.equal(record.deadlineBasis, before.deadlineBasis);
  assert.equal(record.status, 'provided');
  assert.deepEqual(record.documentIds, before.documentIds);
  assert.deepEqual(record.deliveryDocumentIds, before.deliveryDocumentIds);
  assert.deepEqual(record.events.slice(0, -1), before.events);
  assert.equal(record.events.at(-1)!.previousInternalDueDate, '2026-11-18');
  assert.equal(record.events.at(-1)!.internalDueDate, '2026-12-25');
  assert.equal(record.events.at(-1)!.comment, 'Внутренний план устранения замечаний');
  const notices = regulatoryNotices([record], NOW);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].kind, 'control');
  assert.equal(notices[0].severity, 'danger');
  assert.equal(notices[0].dueDate, '2026-11-20');
  assert.equal(notices[0].daysRemaining, -10);
  assert.deepEqual(regulatoryNotices([last(closed())], NOW), []);
});

test('access requires active membership, organization assignment, domain module and responsible organization', () => {
  const state = create();
  assert.ok(regulatoryMeta(state, MANAGER, NOW).createRuleIds[HOUSE].includes(MONTHLY.ruleId));
  assert.equal(canCreateRegulatoryCase(state, MANAGER, 'building-19', MONTHLY.ruleId, NOW), false);
  assert.equal(canCreateRegulatoryCase(state, MANAGER, 'roof-18', MONTHLY.ruleId, NOW), false);
  assert.equal(canCreateRegulatoryCase(state, MANAGER, 'roof-18', MANUAL.ruleId, NOW), true);
  for (const session of [OTHER_ORGANIZATION, RESIDENT, PUBLIC]) {
    assert.deepEqual(regulatoryProjection(state, session, state, NOW), []);
    assert.deepEqual(regulatoryMeta(state, session, NOW).cases, {});
    assert.throws(() => advance(state, 'prepare', {}, session), { code: 'REGULATORY_ACCESS' });
  }
  assert.equal(canCreateRegulatoryCase(state, LIFT, HOUSE, MANUAL.ruleId, NOW), false);
  const noFinance = { ...MANAGER, membership: { ...MANAGER.membership!, modules: ['overview', 'documents'] as SectionKey[] } };
  assert.equal(canCreateRegulatoryCase(state, noFinance, HOUSE, MONTHLY.ruleId, NOW), false);
  assert.deepEqual(regulatoryProjection(state, noFinance, state, NOW), []);
  const expired = { ...MANAGER, membership: { ...MANAGER.membership!, validTo: NOW } };
  const revoked = { ...MANAGER, membership: { ...MANAGER.membership!, revokedAt: NOW } };
  for (const session of [expired, revoked]) assert.deepEqual(regulatoryMeta(state, session, NOW).cases, {});
  state.organizationAssignments![0].revokedAt = NOW;
  assert.equal(canCreateRegulatoryCase(state, MANAGER, HOUSE, MONTHLY.ruleId, NOW), false);
  assert.deepEqual(regulatoryProjection(state, MANAGER, state, NOW), []);
});

test('delegation cannot use another firm or an unassigned domain, including owner-created cases', () => {
  assert.throws(() => create(fixture(), { ...MONTHLY, responsibleOrganizationId: 'org-lift' }), { code: 'REGULATORY_ORGANIZATION' });
  assert.throws(() => create(fixture(), { ...MONTHLY, responsibleOrganizationId: null }), { code: 'REGULATORY_ORGANIZATION' });
  const missing = fixture();
  missing.organizationAssignments = [];
  assert.throws(() => create(missing, MONTHLY, OWNER), { code: 'REGULATORY_ORGANIZATION' });
  const limited = fixture();
  limited.organizationAssignments![0].modules = ['overview', 'documents'];
  assert.throws(() => create(limited, MONTHLY, OWNER), { code: 'REGULATORY_ORGANIZATION' });
  const ownerCase = create(fixture(), { ...MONTHLY, responsibleOrganizationId: null }, OWNER);
  assert.equal(regulatoryProjection(ownerCase, OWNER, ownerCase, NOW).length, 1);
  assert.equal(regulatoryProjection(ownerCase, MANAGER, ownerCase, NOW).length, 0);
});

test('related work stays within the same house and governance links require the exact entity', () => {
  let state = addGovernanceLinks(fixture(), HOUSE);
  const instructionId = state.governanceInstructions!.at(-1)!.id;
  const meetingId = state.governanceMeetings!.at(-1)!.id;
  state = create(state, { ...MONTHLY, instructionId, meetingId, workId: 'work-roof-18' }, OWNER);
  assert.equal(last(state).instructionId, instructionId);
  assert.equal(last(state).meetingId, meetingId);
  assert.equal(last(state).workId, 'work-roof-18');
  const other = addGovernanceLinks(fixture(), 'building-19');
  assert.throws(() => create(other, { ...MONTHLY, instructionId: other.governanceInstructions![0].id }, OWNER), { code: 'REGULATORY_LINK' });
  assert.throws(() => create(other, { ...MONTHLY, meetingId: other.governanceMeetings![0].id }, OWNER), { code: 'REGULATORY_LINK' });
  other.works.push({ ...other.works[0], id: 'work-other-house', entityId: 'building-19' });
  assert.throws(() => create(other, { ...MONTHLY, workId: 'work-other-house' }, OWNER), { code: 'REGULATORY_LINK' });
  assert.throws(() => create(fixture(), { ...MONTHLY, workId: 'work-water' }, OWNER), { code: 'REGULATORY_LINK' });
  assert.throws(() => create(fixture(), { ...MONTHLY, instructionId: 'missing-instruction' }, OWNER), { code: 'REGULATORY_LINK' });
});

test('preparation requires uploaded original files and rejects empty, duplicate, demo or inaccessible evidence', () => {
  const state = create();
  assert.throws(() => advance(state, 'prepare', { documentIds: [] }), { code: 'REGULATORY_EVIDENCE' });
  assert.throws(() => advance(state, 'prepare', { documentIds: ['original-report', 'original-report'] }), { code: 'REGULATORY_EVIDENCE' });
  assert.throws(() => advance(state, 'prepare', { documentIds: ['doc-report'] }), { code: 'REGULATORY_ORIGINAL' });
  assert.throws(() => advance(state, 'prepare', { documentIds: ['missing-document'] }), { code: 'REGULATORY_EVIDENCE_ACCESS' });
  assert.throws(() => advance(state, 'prepare', { documentIds: ['other-house-report'] }), { code: 'REGULATORY_EVIDENCE_ACCESS' });
  const demo = structuredClone(state);
  demo.documents.find(document => document.id === 'original-report')!.demo = true;
  assert.throws(() => prepared(demo), { code: 'REGULATORY_ORIGINAL' });
  const noFile = structuredClone(state);
  noFile.documents.find(document => document.id === 'original-report')!.fileKey = null;
  assert.throws(() => prepared(noFile), { code: 'REGULATORY_ORIGINAL' });
  assert.equal(last(prepared(state)).status, 'prepared');
});

test('a readable original from another house cannot establish performance for this house', () => {
  const state = create();
  assert.throws(() => advance(state, 'prepare', { documentIds: ['other-house-report'] }, OWNER), { code: 'REGULATORY_EVIDENCE_SCOPE' });
  const component = structuredClone(state);
  component.documents.find(document => document.id === 'original-report')!.entityId = 'roof-18';
  assert.equal(last(prepared(component)).status, 'prepared');
  for (const linkedRecordId of [last(state).id, HOUSE]) {
    const shared = structuredClone(state);
    shared.documents.find(document => document.id === 'other-house-report')!.linkedRecordIds = [linkedRecordId];
    assert.equal(last(advance(shared, 'prepare', { documentIds: ['other-house-report'] }, OWNER)).status, 'prepared');
    assert.throws(() => advance(shared, 'prepare', { documentIds: ['other-house-report'] }), { code: 'REGULATORY_EVIDENCE_ACCESS' });
  }
  const unrelated = structuredClone(state);
  unrelated.documents.find(document => document.id === 'other-house-report')!.linkedRecordIds = ['building-20'];
  assert.throws(() => advance(unrelated, 'prepare', { documentIds: ['other-house-report'] }, OWNER), { code: 'REGULATORY_EVIDENCE_SCOPE' });
});

test('report lifecycle requires delivery proof and independent review; reopening preserves each completed round', () => {
  const created = create();
  const before = structuredClone(created);
  let state = prepared(created);
  assert.deepEqual(created, before);
  assert.equal(last(state).preparedByPrincipalId, MANAGER.principalId);
  assert.equal(regulatoryCasePermissions(state, REVIEWER, last(state), NOW).close, false);
  assert.throws(() => advance(state, 'close', {}, REVIEWER), { code: 'REGULATORY_STAGE' });
  assert.throws(() => advance(state, 'provide', { channel: '', recipientGroup: 'Совет дома' }), { code: 'REGULATORY_INPUT' });
  assert.throws(() => advance(state, 'provide', { channel: 'Почта', recipientGroup: '' }), { code: 'REGULATORY_INPUT' });
  assert.throws(() => advance(state, 'provide', { documentIds: [], channel: 'Почта', recipientGroup: 'Совет дома' }), { code: 'REGULATORY_EVIDENCE' });
  state = provided(state);
  assert.equal(last(state).status, 'provided');
  assert.equal(last(state).deliveryChannel, 'Личное вручение');
  assert.equal(last(state).recipientGroup, 'Совет дома');
  assert.deepEqual(last(state).deliveryDocumentIds, ['delivery-receipt']);
  assert.ok(regulatoryMeta(state, MANAGER, NOW).notices.some(notice => notice.caseId === last(state).id));
  assert.equal(regulatoryCasePermissions(state, MANAGER, last(state), NOW).close, false);
  assert.throws(() => advance(state, 'close'), { code: 'REGULATORY_STAGE' });
  state = closed(state);
  const completed = structuredClone(last(state));
  assert.equal(completed.status, 'closed');
  assert.equal(regulatoryMeta(state, MANAGER, NOW).notices.length, 0);
  assert.throws(() => advance(state, 'prepare'), { code: 'REGULATORY_STAGE' });
  state = advance(state, 'reopen', { occurredOn: '2026-11-20', documentIds: [], comment: 'Получены замечания к приложению.' });
  const reopened = last(state);
  assert.equal(reopened.status, 'open');
  assert.equal(reopened.preparedByPrincipalId, null);
  assert.equal(reopened.preparedOn, null);
  assert.equal(reopened.providedOn, null);
  assert.equal(reopened.closedOn, null);
  assert.deepEqual(reopened.documentIds, []);
  assert.deepEqual(reopened.events.slice(0, -1), completed.events);
  assert.deepEqual(reopened.events.find(event => event.action === 'provided')!.documentIds, ['delivery-receipt']);
  assert.equal(reopened.events.find(event => event.action === 'provided')!.recipientGroup, 'Совет дома');
  state = advance(state, 'prepare', { occurredOn: '2026-11-21' });
  assert.equal(last(state).events.filter(event => event.action === 'prepared').length, 2);
  assert.equal(last(state).dueDate, completed.dueDate);
});

test('prepared or provided materials can return for correction without inventing a closure or deleting earlier evidence', () => {
  for (const initial of [prepared(), provided()]) {
    const old = structuredClone(last(initial));
    assert.equal(regulatoryCasePermissions(initial, MANAGER, last(initial), NOW).reopen, true);
    let state = advance(initial, 'reopen', {
      occurredOn: '2026-11-20', documentIds: [], comment: 'В приложении обнаружена ошибка; требуется исправленный файл.',
    });
    assert.deepEqual(last(state).events.slice(0, -1), old.events);
    assert.equal(last(state).status, 'open');
    assert.equal(last(state).events.some(event => event.action === 'closed'), false);
    assert.equal(last(state).events.some(event => event.action === 'not_applicable'), false);
    state.documents.push({
      ...state.documents.find(document => document.id === 'original-report')!,
      id: 'corrected-report', title: 'Исправленный отчёт', filename: 'corrected-report.pdf', fileKey: 'test/corrected-report.pdf',
    });
    state = advance(state, 'prepare', { occurredOn: '2026-11-21', documentIds: ['corrected-report'] });
    assert.deepEqual(last(state).documentIds, ['corrected-report']);
    assert.deepEqual(last(state).deliveryDocumentIds, []);
    const rounds = last(state).events.filter(event => event.action === 'prepared');
    assert.deepEqual(rounds.map(event => event.documentIds), [['original-report'], ['corrected-report']]);
    assert.equal(last(state).dueDate, old.dueDate);
    assert.equal(last(state).rule.version, old.rule.version);
  }
});

test('internal inspection can close after preparation, and a justified exclusion requires evidence', () => {
  const state = advance(create(fixture(), MANUAL), 'prepare');
  assert.equal(last(state).rule.requiresDelivery, false);
  assert.equal(regulatoryCasePermissions(state, REVIEWER, last(state), NOW).close, true);
  assert.equal(last(advance(state, 'close', {}, REVIEWER)).status, 'closed');
  assert.throws(() => advance(create(), 'not_applicable', { documentIds: [] }), { code: 'REGULATORY_EVIDENCE' });
  const excluded = advance(create(), 'not_applicable', { documentIds: ['review-act'], comment: 'Документированное прекращение обязанности.' });
  assert.equal(last(excluded).status, 'not_applicable');
  assert.deepEqual(regulatoryNotices([last(excluded)], NOW), []);
  assert.equal(last(advance(excluded, 'reopen', { documentIds: [] })).status, 'open');
});

test('completed events reject future dates and reverse preparation, delivery and closure chronology', () => {
  assert.throws(() => advance(create(), 'prepare', { occurredOn: '2026-12-01' }), { code: 'REGULATORY_FUTURE' });
  assert.throws(() => advance(create(), 'prepare', { occurredOn: '2026-11-31' }), { code: 'REGULATORY_DATE' });
  assert.throws(() => advance(prepared(), 'provide', {
    occurredOn: '2026-11-09', channel: 'Почта', recipientGroup: 'Совет дома', documentIds: ['delivery-receipt'],
  }), { code: 'REGULATORY_CHRONOLOGY' });
  assert.throws(() => advance(provided(), 'close', { occurredOn: '2026-11-11' }, REVIEWER), { code: 'REGULATORY_CHRONOLOGY' });
  assert.throws(() => advance(closed(), 'reopen', { occurredOn: '2026-11-14', documentIds: [] }), { code: 'REGULATORY_CHRONOLOGY' });
  assert.throws(() => advance(provided(), 'not_applicable', { occurredOn: '2026-11-11', documentIds: ['review-act'] }), { code: 'REGULATORY_CHRONOLOGY' });
  const reopened = advance(closed(), 'reopen', { occurredOn: '2026-11-20', documentIds: [] });
  assert.throws(() => advance(reopened, 'prepare', { occurredOn: '2026-11-19' }), { code: 'REGULATORY_CHRONOLOGY' });
});

test('hidden evidence prevents review and is removed from both active fields and immutable-history projections', () => {
  const state = provided();
  const restricted = { ...REVIEWER, membership: { ...REVIEWER.membership!, modules: ['overview', 'finance'] as SectionKey[] } };
  assert.equal(regulatoryCasePermissions(state, restricted, last(state), NOW).close, false);
  assert.throws(() => advance(state, 'close', {}, restricted), { code: 'REGULATORY_STAGE' });
  const view = { ...state, documents: [], works: [], governanceInstructions: [], governanceMeetings: [] };
  const projected = regulatoryProjection(state, restricted, view, NOW)[0];
  assert.equal(projected.documentsRestricted, true);
  assert.deepEqual(projected.documentIds, []);
  assert.deepEqual(projected.deliveryDocumentIds, []);
  assert.ok(projected.events.every(event => event.documentIds.length === 0));
  assert.equal(projected.createdByPrincipalId, '');
  assert.equal(projected.preparedByPrincipalId, null);
  assert.equal(projected.createdBy, 'Участник организации');
  assert.ok(projected.events.every(event => event.actor === 'Участник организации'));
  for (const sensitive of [MANAGER.principalId, MANAGER.email, 'original-report', 'delivery-receipt']) {
    assert.equal(JSON.stringify(projected).includes(sensitive), false, sensitive);
  }
  const ownerView = regulatoryProjection(state, OWNER, state, NOW)[0];
  assert.equal(ownerView.createdByPrincipalId, '');
  assert.equal(ownerView.preparedByPrincipalId, null);
  assert.deepEqual(last(state).documentIds, ['original-report']);
});

test('hidden related IDs are projected away without changing the server-side links', () => {
  const linked = addGovernanceLinks(fixture(), HOUSE);
  const instructionId = linked.governanceInstructions![0].id;
  const meetingId = linked.governanceMeetings![0].id;
  const state = create(linked, { ...MONTHLY, instructionId, meetingId, workId: 'work-roof-18' }, OWNER);
  const view = { ...state, works: [], governanceInstructions: [], governanceMeetings: [] };
  const projected = regulatoryProjection(state, MANAGER, view, NOW)[0];
  assert.equal(projected.linksRestricted, true);
  assert.equal(projected.instructionId, null);
  assert.equal(projected.meetingId, null);
  assert.equal(projected.workId, null);
  for (const id of [instructionId, meetingId, 'work-roof-18']) assert.equal(JSON.stringify(projected).includes(id), false);
  assert.equal(last(state).instructionId, instructionId);
  assert.equal(last(state).meetingId, meetingId);
  assert.equal(last(state).workId, 'work-roof-18');
});

test('a hidden related work blocks editing and decisions without losing the original link', () => {
  const state = create(fixture(), { ...MONTHLY, workId: 'work-roof-18' });
  const narrowed = { ...MANAGER, membership: { ...MANAGER.membership!, modules: ['overview', 'finance', 'documents'] as SectionKey[] } };
  const record = last(state);
  const permissions = regulatoryCasePermissions(state, narrowed, record, NOW);
  assert.equal(permissions.edit, false);
  assert.equal(permissions.prepare, false);
  assert.equal(permissions.exclude, false);
  assert.throws(() => run(state, {
    action: 'regulatory.update', id: record.id, version: record.version, details: 'Изменение описания',
    applicabilityBasis: record.applicabilityBasis, instructionId: null, meetingId: null, workId: null, reason: 'Обновление',
  }, narrowed), { code: 'REGULATORY_FROZEN' });
  assert.throws(() => advance(state, 'prepare', {}, narrowed), { code: 'REGULATORY_STAGE' });
  assert.throws(() => advance(state, 'not_applicable', {}, narrowed), { code: 'REGULATORY_STAGE' });
  const postponed = run(state, {
    action: 'regulatory.reschedule', id: record.id, version: record.version, internalDueDate: '2026-12-02',
    remindDays: 2, reason: 'Перенос внутренней проверки без изменения связанного дела.',
  }, narrowed);
  assert.equal(last(postponed).workId, 'work-roof-18');
  assert.equal(last(postponed).dueDate, record.dueDate);
});

test('withdrawn historical evidence remains a review blocker after a case is reopened', () => {
  let state = advance(closed(), 'reopen', { documentIds: [] });
  state = { ...state, documents: state.documents.filter(document => document.id !== 'delivery-receipt') };
  assert.equal(regulatoryCasePermissions(state, MANAGER, last(state), NOW).prepare, false);
  assert.throws(() => advance(state, 'prepare'), { code: 'REGULATORY_STAGE' });
  const projected = regulatoryProjection(state, MANAGER, state, NOW)[0];
  assert.equal(projected.documentsRestricted, true);
  assert.equal(JSON.stringify(projected).includes('delivery-receipt'), false);
});

test('source and rule snapshots survive catalog changes and do not silently rewrite historical cases', () => {
  const state = create();
  const record = last(state);
  const snapshot = structuredClone(record.rule);
  const rule = regulatoryRule(MONTHLY.ruleId)!;
  const source = regulatorySources.find(item => rule.sourceIds.includes(item.id))!;
  const original = { version: rule.version, title: rule.title, sourceArticle: rule.sourceArticle, sourceTitle: source.title };
  try {
    rule.version = '2099-01-01';
    rule.title = 'Новая редакция каталога';
    rule.sourceArticle = 'Новая статья';
    source.title = 'Новое название источника';
    const changed = run(state, {
      action: 'regulatory.reschedule', id: record.id, version: record.version,
      internalDueDate: '2026-12-01', remindDays: 2, reason: 'Уточнение внутреннего плана',
    });
    assert.deepEqual(last(changed).rule, snapshot);
    assert.equal(last(changed).title, snapshot.title);
    assert.equal(last(changed).dueDate, record.dueDate);
    const projected = regulatoryProjection(changed, OWNER, changed, NOW)[0];
    projected.rule.sources[0].title = 'Изменение клиентской копии';
    assert.deepEqual(last(changed).rule, snapshot);
    assert.throws(() => create(changed), { code: 'REGULATORY_DUPLICATE' });
  } finally {
    rule.version = original.version;
    rule.title = original.title;
    rule.sourceArticle = original.sourceArticle;
    source.title = original.sourceTitle;
  }
});
