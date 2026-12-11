import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { applyMutation } from '../lib/domain.ts';
import { createSeedState } from '../lib/seed.ts';
import { houseOperationTypes } from '../lib/house-operations-catalog.ts';
import { applyWorkAssignment, workTeamResponse } from '../lib/work-responsibility.ts';
import { appendWorkEvent, applyInboxRead, workInbox } from '../lib/work-inbox.ts';
import { authorizeMutation, authorizeUpload, filterWorkspace, workPermissions } from '../lib/workspace-policy.ts';
import { workspaceWriteGuard } from '../lib/workspace-write-guard.ts';
import type { Mutation, OrganizationAssignment, SectionKey, ViewRole, WorkResponsibilityInput, WorkReportInput, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceMembership, WorkspaceSession } from '../lib/membership-contracts.ts';

const NOW = '2026-11-30T08:00:00.000Z';
const WORKSPACE = 'ws_' + 'e'.repeat(32);
const OWNER: WorkspaceSession = { principalId: 'principal-owner', email: 'owner@example.test', actor: 'Владелец', workspaceId: WORKSPACE, ownerId: 'principal-owner', isOwner: true, membership: null };
const MODULES: SectionKey[] = ['overview', 'technical', 'utilities', 'condition', 'facade', 'finance', 'works', 'documents', 'relations', 'history'];
function member(name: string, organizationId = 'org-manager', role: ViewRole = 'manager'): WorkspaceSession {
  const membership: WorkspaceMembership = { id: `member-${name}`, workspaceId: WORKSPACE, principalId: `principal-${name}`, email: `${name}@example.test`, organizationId, role, entityIds: ['building-18'], modules: [...MODULES], validFrom: '2020-01-01T00:00:00.000Z', validTo: '2099-01-01T00:00:00.000Z', revokedAt: null, version: 1, createdBy: OWNER.principalId };
  return { ...OWNER, principalId: membership.principalId, email: membership.email, actor: membership.email, isOwner: false, membership };
}
const WORKER = member('worker', 'org-manager', 'lift');
const COLLEAGUE = member('colleague', 'org-manager', 'lift');
const LEADER = member('leader');
const REVIEWER = member('reviewer', 'org-lift');
const DEPUTY = member('deputy', 'org-lift');
const OTHER = member('other', 'org-lift');
const MEMBERS = [WORKER, COLLEAGUE, LEADER, REVIEWER, DEPUTY, OTHER].map(context => context.membership!);
const responsibilities: WorkResponsibilityInput = { executorId: WORKER.membership!.id, reviewerId: REVIEWER.membership!.id, reviewerDeputyId: DEPUTY.membership!.id, reviewDueDate: '2026-12-02' };

function assignment(organizationId: string): OrganizationAssignment {
  return { id: `scope-${organizationId}`, organizationId, entityIds: ['building-18'], modules: [...MODULES], validFrom: '2020-01-01T00:00:00.000Z', validTo: '2099-01-01T00:00:00.000Z', revokedAt: null, version: 1, updatedAt: NOW, createdBy: 'Владелец', updatedBy: 'Владелец', source: 'Договор обслуживания' };
}
function fixture(): WorkspaceState {
  const state = createSeedState(); state.types.push(...structuredClone(houseOperationTypes));
  state.entities.push({ id: 'service-team', typeId: 'hop_service_plan', parentId: 'building-18', name: 'Осмотр кровли', description: 'Регламент работ', address: '', status: 'active', visibility: 'staff', data: {}, source: 'Договор', verified: false, updatedAt: NOW, version: 1, createdByOrganizationId: 'org-manager' });
  state.organizationAssignments = [assignment('org-manager'), assignment('org-lift')];
  return state;
}
const workInput: Extract<Mutation, { action: 'work.create' }>['work'] = { entityId: 'roof-18', title: 'Осмотр кровли', description: 'Проверить состояние', status: 'planned', priority: 'normal', contractorId: 'org-manager', dueDate: '2026-11-30', plannedAmount: null, actualAmount: 0, source: 'График обслуживания', serviceId: 'service-team' };
const reportInput: WorkReportInput = { periodFrom: '2026-11-01', periodTo: '2026-11-30', performedAt: '2026-11-30', summary: 'Осмотр выполнен', result: 'Примыкания проверены', quantity: null, unit: '', documentIds: [] };
const lastWork = (state: WorkspaceState) => state.works.at(-1)!;
const lastReport = (state: WorkspaceState) => state.workReports!.at(-1)!;

function execute(state: WorkspaceState, mutation: Mutation, context = OWNER, now = NOW): WorkspaceState {
  authorizeMutation(state, context, mutation);
  const next = mutation.action === 'work.assign' ? applyWorkAssignment(state, context, mutation, MEMBERS, now).state : mutation.action === 'inbox.read' ? applyInboxRead(state, context, mutation, now) : applyMutation(state, mutation, context.actor, now, { organizationId: context.membership?.organizationId || null, principalId: context.principalId, isOwner: context.isOwner });
  return appendWorkEvent(state, next, mutation, now);
}
function planned(legacy = false): WorkspaceState { return execute(fixture(), { action: 'work.create', work: { ...workInput, ...(legacy ? { serviceId: null } : {}) } }, LEADER); }
function assign(state = planned(), input = responsibilities, context = OWNER): WorkspaceState { const work = lastWork(state); return execute(state, { action: 'work.assign', id: work.id, version: work.version, responsibility: input, reason: 'Распределение ответственности по договору' }, context); }
function start(state = assign()): WorkspaceState { const work = lastWork(state); return execute(state, { action: 'work.update', id: work.id, version: work.version, status: 'in_progress' }, WORKER); }
function draft(state = start()): WorkspaceState { const work = lastWork(state); return execute(state, { action: 'work-report.save', workId: work.id, workVersion: work.version, version: 0, report: reportInput }, WORKER); }
function submit(state = draft()): WorkspaceState { const work = lastWork(state), report = lastReport(state); return execute(state, { action: 'work-report.submit', id: report.id, version: report.version, workVersion: work.version }, WORKER); }
function review(state: WorkspaceState, decision: 'accept' | 'return', context = REVIEWER): WorkspaceState { const work = lastWork(state), report = lastReport(state); return execute(state, { action: 'work-report.review', id: report.id, version: report.version, workVersion: work.version, decision, comment: decision === 'accept' ? 'Результат проверен' : 'Дополнить описание результата' }, context); }

test('team directory restricts execution to contractor organization while independent reviewers retain their existing rights', () => {
  const state = planned(), work = lastWork(state);
  const team = workTeamResponse(state, LEADER, work.id, MEMBERS, NOW);
  assert.equal(team.participants.find(person => person.id === WORKER.membership!.id)?.canExecute, true);
  assert.equal(team.participants.find(person => person.id === REVIEWER.membership!.id)?.canExecute, false);
  assert.equal(team.participants.find(person => person.id === REVIEWER.membership!.id)?.canReview, true);
  assert.equal(team.participants.find(person => person.id === WORKER.membership!.id)?.canReview, false);
  assert.ok(!JSON.stringify(team).includes('principal-'));
  assert.throws(() => workTeamResponse(state, WORKER, work.id, MEMBERS, NOW), { code: 'WORK_ASSIGN' });
  assert.throws(() => workTeamResponse(state, OTHER, work.id, MEMBERS, NOW), { code: 'WORK_ASSIGN' });
});

test('team directory excludes expired, revoked, wrong-workspace, wrong-house and inactive organization participants', () => {
  const state = planned(), work = lastWork(state), base = WORKER.membership!;
  const rejected = [
    { ...base, id: 'expired', validTo: NOW }, { ...base, id: 'revoked', revokedAt: NOW },
    { ...base, id: 'foreign', workspaceId: 'other' }, { ...base, id: 'house', entityIds: ['building-19'] },
    { ...base, id: 'future', validFrom: '2098-01-01T00:00:00.000Z' }, { ...base, id: 'without-works', modules: ['overview'] as SectionKey[] },
  ];
  assert.deepEqual(workTeamResponse(state, OWNER, work.id, rejected, NOW).participants.map(person => person.id), ['owner']);
  state.organizationAssignments![0].revokedAt = NOW;
  assert.equal(workTeamResponse(state, OWNER, work.id, [base], NOW).participants.length, 1);
});

test('assignment validates actual identities, independent review, dates and explicit reason without mutating old state', () => {
  const state = planned(), original = structuredClone(state), work = lastWork(state);
  const valid = { action: 'work.assign' as const, id: work.id, version: work.version, responsibility: responsibilities, reason: 'Основание' };
  const invalid = [
    { ...valid, reason: '' }, { ...valid, reason: 'x'.repeat(1001) }, { ...valid, version: work.version - 1 },
    { ...valid, responsibility: { ...responsibilities, executorId: REVIEWER.membership!.id } },
    { ...valid, responsibility: { ...responsibilities, executorId: 'principal-worker' } },
    { ...valid, responsibility: { ...responsibilities, executorId: LEADER.membership!.id, reviewerId: LEADER.membership!.id } },
    { ...valid, responsibility: { ...responsibilities, reviewerDeputyId: REVIEWER.membership!.id } },
    { ...valid, responsibility: { ...responsibilities, reviewDueDate: '2026-02-30' } },
    { ...valid, responsibility: { ...responsibilities, reviewDueDate: '2026-11-29' } },
    { ...valid, responsibility: { ...responsibilities, executorLabel: 'Подмена автора' } },
    { ...valid, targetMemberships: [REVIEWER.membership] },
  ];
  for (const value of invalid) assert.throws(() => applyWorkAssignment(state, OWNER, value as never, MEMBERS, NOW));
  assert.deepEqual(state, original);
  const result = applyWorkAssignment(state, OWNER, valid, MEMBERS, NOW);
  assert.equal(lastWork(result.state).version, work.version + 1);
  assert.equal(lastWork(result.state).responsibility?.executorLabel, WORKER.email);
  assert.equal((result.state.audit.at(-1)!.current as { id: string }).id, work.id);
  assert.deepEqual(result.targetMemberships.map(member => member.id).sort(), [WORKER, REVIEWER, DEPUTY].map(context => context.membership!.id).sort());
});

test('personal assignment blocks colleague execution, report editing, legacy status and attachment bypasses', () => {
  const state = assign(), work = lastWork(state);
  assert.equal(workPermissions(state, WORKER, NOW)[work.id].edit, true);
  assert.equal(workPermissions(state, COLLEAGUE, NOW)[work.id].edit, false);
  assert.equal(workPermissions(state, WORKER, NOW)[work.id].documentUpload, true);
  assert.equal(workPermissions(state, REVIEWER, NOW)[work.id].documentUpload, true);
  assert.equal(workPermissions(state, COLLEAGUE, NOW)[work.id].documentUpload, false);
  const mutations: Mutation[] = [
    { action: 'work.update', id: work.id, version: work.version, status: 'in_progress' },
    { action: 'work.revise', id: work.id, version: work.version, patch: { title: 'Чужое изменение' } },
    { action: 'work-report.save', workId: work.id, workVersion: work.version, version: 0, report: reportInput },
  ];
  for (const mutation of mutations) assert.throws(() => execute(state, mutation, COLLEAGUE), { code: 'WORK_EXECUTOR' });
  assert.throws(() => authorizeUpload(state, COLLEAGUE, work.entityId, 'staff', work.id), { code: 'WORK_PARTICIPANT' });
  authorizeUpload(state, WORKER, work.entityId, 'staff', work.id);
  authorizeUpload(state, REVIEWER, work.entityId, 'staff', work.id);
});

test('organization manager can reassign a colleague work while another organization and execution role cannot', () => {
  const state = assign(), work = lastWork(state);
  assert.equal(workPermissions(state, LEADER, NOW)[work.id].assign, true);
  assert.equal(workPermissions(state, LEADER, NOW)[work.id].edit, false);
  assert.equal(workPermissions(state, WORKER, NOW)[work.id].assign, false);
  assert.equal(workPermissions(state, OTHER, NOW)[work.id].assign, false);
  const next = assign(state, { ...responsibilities, executorId: COLLEAGUE.membership!.id }, LEADER);
  assert.equal(workPermissions(next, WORKER, NOW)[work.id].edit, false);
  assert.equal(workPermissions(next, COLLEAGUE, NOW)[work.id].edit, true);
});

test('explicitly clearing a role blocks employee action without restoring legacy permissions', () => {
  const before = planned(), legacyWork = lastWork(before);
  assert.equal(workPermissions(before, COLLEAGUE, NOW)[legacyWork.id].edit, true);
  const cleared = assign(assign(before), { executorId: null, reviewerId: null, reviewerDeputyId: null, reviewDueDate: null });
  assert.ok(lastWork(cleared).responsibility);
  assert.equal(workPermissions(cleared, WORKER, NOW)[legacyWork.id].edit, false);
  assert.equal(workPermissions(cleared, LEADER, NOW)[legacyWork.id].assign, true);
  assert.equal(workPermissions(cleared, OWNER, NOW)[legacyWork.id].edit, true);
});

test('different organizations complete return, correction and acceptance with distinct personal report versions', () => {
  let state = submit(); const workId = lastWork(state).id, reportId = lastReport(state).id;
  assert.equal(workPermissions(state, OTHER, NOW)[workId].review, false);
  assert.equal(workPermissions(state, REVIEWER, NOW)[workId].review, true);
  assert.equal(workPermissions(state, DEPUTY, NOW)[workId].review, true);
  assert.throws(() => review(state, 'accept', OTHER), { code: 'REPORT_ACCESS' });
  state = review(state, 'return');
  assert.equal(workInbox(state, WORKER, NOW).items.find(item => item.kind === 'returned')?.actionable, true);
  const work = lastWork(state), report = lastReport(state);
  state = execute(state, { action: 'work-report.save', id: report.id, workId: work.id, workVersion: work.version, version: report.version, report: { ...reportInput, result: 'Исправлено по замечаниям' } }, WORKER);
  state = submit(state);
  const submittedItems = workInbox(state, REVIEWER, NOW).items.filter(item => item.kind === 'submitted');
  assert.equal(submittedItems.length, 2); assert.equal(submittedItems.filter(item => item.actionable).length, 1);
  assert.match(submittedItems.find(item => item.actionable)!.detail, /Проверьте результат/);
  assert.doesNotMatch(submittedItems.find(item => !item.actionable)!.detail, /Проверьте|Откройте|сохраните/);
  state = review(state, 'accept', DEPUTY);
  assert.equal(lastWork(state).status, 'completed'); assert.equal(lastReport(state).id, reportId);
  assert.equal(workPermissions(state, WORKER, NOW)[workId].documentUpload, true);
  assert.equal(workPermissions(state, OTHER, NOW)[workId].documentUpload, false);
  assert.equal(lastReport(state).rounds.length, 2); assert.equal(lastReport(state).rounds[1].reviewedByPrincipalId, DEPUTY.principalId);
  assert.equal(workInbox(state, WORKER, NOW).items.some(item => item.kind === 'accepted'), true);
  for (const recipient of [WORKER, REVIEWER]) for (const notice of workInbox(state, recipient, NOW).items) {
    assert.equal(notice.actionable, false);
    assert.doesNotMatch(notice.detail, /Проверьте|Откройте|внесите|отправьте|сохраните/);
  }
  assert.equal(workPermissions(state, LEADER, NOW)[workId].assign, false);
  assert.throws(() => assign(state), { code: 'WORK_ASSIGN' });
});

test('report author cannot become their own reviewer even after an executor replacement', () => {
  const managerWorker = member('worker');
  let state = planned();
  state = applyWorkAssignment(state, OWNER, { action: 'work.assign', id: lastWork(state).id, version: lastWork(state).version, responsibility: responsibilities, reason: 'Назначение' }, [...MEMBERS.filter(member => member.id !== managerWorker.membership!.id), managerWorker.membership!], NOW).state;
  state = start(state); state = draft(state);
  const team = workTeamResponse(state, OWNER, lastWork(state).id, [...MEMBERS.filter(member => member.id !== managerWorker.membership!.id), managerWorker.membership!], NOW);
  assert.equal(team.participants.find(person => person.id === managerWorker.membership!.id)?.canReview, false);
  assert.throws(() => applyWorkAssignment(state, OWNER, { action: 'work.assign', id: lastWork(state).id, version: lastWork(state).version, responsibility: { ...responsibilities, executorId: COLLEAGUE.membership!.id, reviewerId: managerWorker.membership!.id }, reason: 'Замена' }, [...MEMBERS.filter(member => member.id !== managerWorker.membership!.id), managerWorker.membership!], NOW), { code: 'PARTICIPANT_ACCESS' });
});

test('another organization membership of the report author cannot independently review even a stale assignment', () => {
  const alternate = member('author-in-second-organization', 'org-lift');
  alternate.principalId = WORKER.principalId;
  alternate.membership!.principalId = WORKER.principalId;
  let state = submit();
  const work = lastWork(state), report = lastReport(state);
  const roster = workTeamResponse(state, OWNER, work.id, [...MEMBERS, alternate.membership!], NOW);
  assert.equal(roster.participants.some(person => person.id === alternate.membership!.id && person.canReview), false);
  // Runtime authorization must also reject an old incompatible assignment, independently of assignment validation.
  state = structuredClone(state);
  lastWork(state).responsibility!.reviewerId = alternate.membership!.id;
  assert.equal(workPermissions(state, alternate, NOW)[work.id].review, false);
  const mutation: Mutation = { action: 'work-report.review', id: report.id, version: report.version, workVersion: work.version, decision: 'accept', comment: 'Самопроверка через вторую организацию' };
  assert.throws(() => execute(state, mutation, alternate), { code: 'REPORT_ACCESS' });
  assert.throws(() => applyMutation(state, mutation, alternate.actor, NOW, { organizationId: alternate.membership!.organizationId, principalId: alternate.principalId, isOwner: false }), { code: 'VALIDATION' });
  assert.equal(lastReport(state).status, 'submitted');
  assert.equal(lastReport(state).rounds.at(-1)!.decision, null);
});

test('owner keeps its explicit workflow override for a local complete process', () => {
  let state = assign(planned(), { executorId: 'owner', reviewerId: 'owner', reviewerDeputyId: null, reviewDueDate: '2026-12-01' });
  state = execute(state, { action: 'work.update', id: lastWork(state).id, version: lastWork(state).version, status: 'in_progress' });
  state = execute(state, { action: 'work-report.save', workId: lastWork(state).id, workVersion: lastWork(state).version, version: 0, report: reportInput });
  state = execute(state, { action: 'work-report.submit', id: lastReport(state).id, version: lastReport(state).version, workVersion: lastWork(state).version });
  state = review(state, 'accept', OWNER);
  assert.equal(lastWork(state).status, 'completed');
});

test('legacy work gets server review capability and its assigned reviewer gate cannot be bypassed by old status API', () => {
  let state = assign(planned(true));
  state = start(state);
  state = execute(state, { action: 'work.update', id: lastWork(state).id, version: lastWork(state).version, status: 'acceptance' }, WORKER);
  const work = lastWork(state), mutation: Mutation = { action: 'work.update', id: work.id, version: work.version, status: 'completed', acceptanceBasis: 'Проверено' };
  assert.equal(workPermissions(state, REVIEWER, NOW)[work.id].review, true);
  assert.equal(workPermissions(state, OTHER, NOW)[work.id].review, false);
  assert.throws(() => execute(state, mutation, OTHER), { code: 'WORK_REVIEWER' });
  assert.equal(lastWork(execute(state, mutation, DEPUTY)).status, 'completed');
});

test('legacy owner-created work with a contractor cannot be assigned to another organization', () => {
  const before = execute(fixture(), { action: 'work.create', work: { ...workInput, serviceId: null } });
  const work = lastWork(before);
  assert.equal(work.createdByOrganizationId, null);
  assert.equal(workPermissions(before, OTHER, NOW)[work.id].assign, false);
  assert.throws(() => workTeamResponse(before, OTHER, work.id, MEMBERS, NOW), { code: 'WORK_ASSIGN' });
  const directory = workTeamResponse(before, OWNER, work.id, MEMBERS, NOW);
  assert.equal(directory.participants.find(person => person.id === OTHER.membership!.id)?.canExecute, false);
  assert.throws(() => assign(before, { ...responsibilities, executorId: OTHER.membership!.id }), { code: 'PARTICIPANT_ACCESS' });
  const next = assign(before);
  assert.equal(workPermissions(next, OTHER, NOW)[work.id].edit, false);
  assert.equal(workPermissions(next, WORKER, NOW)[work.id].edit, true);
});

test('assignment does not expand access to hidden documents, service details or finance', () => {
  let state = draft(); const work = lastWork(state);
  state.documents.push({ id: 'evidence', entityId: work.entityId, workId: work.id, title: 'Акт', category: 'Акт', filename: 'act.pdf', uploadedAt: NOW, validUntil: null, visibility: 'staff', source: 'Документ', fileKey: 'private/file', mime: 'application/pdf', size: 4, version: 1 });
  lastReport(state).documentIds.push('evidence'); state = submit(state);
  const restricted = structuredClone(REVIEWER); restricted.membership!.modules = ['overview', 'works', 'utilities'];
  assert.equal(workPermissions(state, restricted, NOW)[work.id].review, false);
  assert.equal(workPermissions(state, restricted, NOW)[work.id].documentUpload, false);
  assert.throws(() => review(state, 'accept', restricted), { code: 'REPORT_ACCESS' });
  const projected = filterWorkspace(state, WORKER);
  assert.equal(projected.works.find(item => item.id === work.id)?.costsRestricted, true);
  assert.equal(projected.works.find(item => item.id === work.id)?.planSnapshot?.plannedAmount, undefined);
  assert.ok(projected.documents.every(document => document.fileKey === null));
});

test('membership and organization revocation take effect for assignment, actions and personal notifications', () => {
  const state = assign(), work = lastWork(state), expired = structuredClone(WORKER);
  expired.membership!.revokedAt = NOW;
  assert.equal(workPermissions(state, expired, NOW)[work.id], undefined);
  assert.deepEqual(workInbox(state, expired, NOW).items, []);
  assert.throws(() => execute(state, { action: 'work.update', id: work.id, version: work.version, status: 'in_progress' }, expired));
  const revokedOrganization = structuredClone(state); revokedOrganization.organizationAssignments!.find(item => item.organizationId === 'org-manager')!.revokedAt = NOW;
  assert.deepEqual(workInbox(revokedOrganization, WORKER, NOW).items, []);
  const changedHouse = structuredClone(WORKER); changedHouse.membership!.entityIds = ['building-19'];
  assert.deepEqual(workInbox(state, changedHouse, NOW).items, []);
});

test('notifications have a recipient boundary and read receipts are personal, persistent and idempotent', () => {
  let state = submit();
  const notice = workInbox(state, REVIEWER, NOW).items.find(item => item.kind === 'submitted')!;
  assert.ok(notice); assert.equal(notice.readAt, null);
  assert.equal(workInbox(state, OTHER, NOW).items.length, 0);
  assert.throws(() => applyInboxRead(state, OTHER, { action: 'inbox.read', id: notice.id, read: true }, NOW), { code: 'INBOX_ITEM' });
  assert.throws(() => applyInboxRead(state, REVIEWER, { action: 'inbox.read', id: notice.id, read: true, participantId: WORKER.membership!.id } as never, NOW), { code: 'VALIDATION' });
  state = applyInboxRead(state, REVIEWER, { action: 'inbox.read', id: notice.id, read: true }, NOW);
  assert.equal(workInbox(state, REVIEWER, NOW).items.find(item => item.id === notice.id)?.readAt, NOW);
  assert.equal(workInbox(state, DEPUTY, NOW).items.find(item => item.id === notice.id)?.readAt, null);
  assert.equal(applyInboxRead(state, REVIEWER, { action: 'inbox.read', id: notice.id, read: true }, NOW), state);
  state = applyInboxRead(state, REVIEWER, { action: 'inbox.read', id: notice.id, read: false }, NOW);
  assert.equal(workInbox(state, REVIEWER, NOW).items.find(item => item.id === notice.id)?.readAt, null);
  assert.equal(state.inboxReceipts?.length, 1);
});

test('read-only recipient may acknowledge an existing notification but gains no work action', () => {
  const state = assign(), readonly = structuredClone(WORKER);
  readonly.membership!.role = 'resident';
  // Make the report target/service visible to an authorized resident for this scenario.
  state.entities.find(entity => entity.id === 'service-team')!.visibility = 'members';
  const item = workInbox(state, readonly, NOW).items.find(item => item.kind === 'assigned');
  assert.ok(item); assert.equal(item.actionable, false);
  authorizeMutation(state, readonly, { action: 'inbox.read', id: item.id, read: true });
  const next = applyInboxRead(state, readonly, { action: 'inbox.read', id: item.id, read: true }, NOW);
  assert.equal(workInbox(next, readonly, NOW).unreadCount, 0);
  assert.equal(workPermissions(next, readonly, NOW)[lastWork(next).id].edit, false);
});

test('deadline notifications use Aktau midnight, include the seventh day and move from execution to review', () => {
  const state = assign(); const work = lastWork(state);
  const beforeMidnight = '2026-11-30T18:59:59.999Z', afterMidnight = '2026-11-30T19:00:00.000Z';
  assert.equal(workInbox(state, WORKER, beforeMidnight).items.some(item => item.kind === 'due_soon'), true);
  assert.equal(workInbox(state, WORKER, beforeMidnight).items.some(item => item.kind === 'overdue'), false);
  assert.equal(workInbox(state, WORKER, afterMidnight).items.some(item => item.kind === 'overdue'), true);
  assert.equal(workInbox(state, REVIEWER, NOW).items.some(item => item.kind.startsWith('review_')), false);
  const future = structuredClone(state); lastWork(future).dueDate = '2026-12-07';
  assert.equal(workInbox(future, WORKER, NOW).items.some(item => item.kind === 'due_soon'), true);
  lastWork(future).dueDate = '2026-12-08';
  assert.equal(workInbox(future, WORKER, NOW).items.some(item => item.kind === 'due_soon'), false);
  const submitted = submit(draft(start(state)));
  assert.equal(workInbox(submitted, WORKER, NOW).items.some(item => item.kind === 'due_soon'), false);
  assert.equal(workInbox(submitted, REVIEWER, NOW).items.some(item => item.kind === 'review_due_soon' && item.workId === work.id), true);
  assert.equal(workInbox(submitted, REVIEWER, '2026-12-02T19:00:00.000Z').items.some(item => item.kind === 'review_overdue'), true);
});

test('work events are generated once per work version and every response excludes private event and receipt collections', () => {
  const previous = planned(), work = lastWork(previous), mutation: Mutation = { action: 'work.assign', id: work.id, version: work.version, responsibility: responsibilities, reason: 'Назначение' };
  const next = execute(previous, mutation);
  assert.equal(appendWorkEvent(previous, next, mutation, NOW), next);
  const notice = workInbox(next, WORKER, NOW).items.find(item => item.kind === 'assigned')!;
  const read = applyInboxRead(next, WORKER, { action: 'inbox.read', id: notice.id, read: true }, NOW);
  for (const session of [OWNER, WORKER, REVIEWER, member('resident', 'org-manager', 'resident')]) {
    const projection = filterWorkspace(read, session);
    assert.equal(Object.hasOwn(projection, 'workEvents'), false);
    assert.equal(Object.hasOwn(projection, 'inboxReceipts'), false);
  }
});

test('resident projection retains review date but strips assigned IDs, emails and change reason', () => {
  const state = assign(), resident = member('resident', 'org-manager', 'resident');
  const projection = filterWorkspace(state, resident);
  const responsibility = projection.works.find(work => work.id === lastWork(state).id)!.responsibility!;
  assert.equal(responsibility.reviewDueDate, '2026-12-02');
  assert.equal(responsibility.executorId, null); assert.equal(responsibility.reviewerLabel, null); assert.equal(responsibility.reason, '');
  assert.equal(responsibility.participantsRestricted, true);
  assert.ok(!JSON.stringify(projection).includes(WORKER.email));
  assert.ok(!JSON.stringify(projection).includes(REVIEWER.membership!.id));
  assert.ok(!JSON.stringify(projection).includes('principal-worker'));
});

test('work revision cannot silently move an assignment to a different service/contractor or beyond review deadline', () => {
  const state = assign(), work = lastWork(state);
  for (const patch of [{ contractorId: 'org-lift' }, { serviceId: null }, { dueDate: '2026-12-03' }]) assert.throws(() => execute(state, { action: 'work.revise', id: work.id, version: work.version, patch }));
  const cleared = assign(state, { executorId: null, reviewerId: null, reviewerDeputyId: null, reviewDueDate: null });
  assert.equal(lastWork(execute(cleared, { action: 'work.revise', id: work.id, version: lastWork(cleared).version, patch: { contractorId: 'org-lift' } })).contractorId, 'org-lift');
});

test('manager can revise a cleared planned assignment without receiving execution rights', () => {
  let state = assign(); const work = lastWork(state);
  state.entities.push({ ...state.entities.find(entity => entity.id === 'service-team')!, id: 'service-replacement', name: 'Уточнённая услуга' });
  state = assign(state, { executorId: null, reviewerId: null, reviewerDeputyId: null, reviewDueDate: null }, LEADER);
  assert.equal(workPermissions(state, LEADER, NOW)[work.id].revise, true);
  assert.equal(workPermissions(state, LEADER, NOW)[work.id].edit, false);
  state = execute(state, { action: 'work.revise', id: work.id, version: lastWork(state).version, patch: { serviceId: 'service-replacement' } }, LEADER);
  assert.equal(lastWork(state).serviceId, 'service-replacement');
  assert.throws(() => execute(state, { action: 'work.update', id: work.id, version: lastWork(state).version, status: 'in_progress' }, LEADER), { code: 'WORK_EXECUTOR' });
  state = assign(state, responsibilities, LEADER);
  assert.equal(lastWork(start(state)).status, 'in_progress');
});

test('production SQL atomically rejects assignee revocation, version change, expiration and changed organization mandate', () => {
  const target = REVIEWER.membership!, state = fixture();
  for (const change of ['none', 'revoked', 'version', 'expired', 'principal', 'organization-revoked', 'organization-expired']) {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE workspaces(id TEXT PRIMARY KEY,owner_id TEXT,revision INTEGER); CREATE TABLE workspace_members(id TEXT,workspace_id TEXT,principal_id TEXT,version INTEGER,revoked_at TEXT,valid_from TEXT,valid_to TEXT); CREATE TABLE module_records(workspace_id TEXT,collection TEXT,id TEXT,payload TEXT);');
    db.prepare('INSERT INTO workspaces VALUES (?,?,?)').run(WORKSPACE, OWNER.principalId, 9);
    db.prepare('INSERT INTO workspace_members VALUES (?,?,?,?,?,?,?)').run(target.id, WORKSPACE, target.principalId, target.version, null, target.validFrom, target.validTo);
    const mandate = structuredClone(state.organizationAssignments!.find(item => item.organizationId === target.organizationId)!);
    if (change === 'organization-revoked') mandate.revokedAt = NOW;
    if (change === 'organization-expired') mandate.validTo = NOW;
    db.prepare('INSERT INTO module_records VALUES (?,?,?,?)').run(WORKSPACE, 'organizationAssignments', mandate.id, JSON.stringify(mandate));
    if (change === 'revoked') db.prepare('UPDATE workspace_members SET revoked_at=?').run(NOW);
    if (change === 'version') db.exec('UPDATE workspace_members SET version=2');
    if (change === 'expired') db.prepare('UPDATE workspace_members SET valid_to=?').run(NOW);
    if (change === 'principal') db.exec("UPDATE workspace_members SET principal_id='intruder'");
    try {
      const guard = workspaceWriteGuard(state, WORKSPACE, OWNER, NOW, [target]);
      const changed = db.prepare('UPDATE workspaces SET revision=10 WHERE id=? AND revision=9' + guard.sql).run(WORKSPACE, ...guard.values as Array<string | number | null>).changes;
      assert.equal(Number(changed), change === 'none' ? 1 : 0, change);
    } finally { db.close(); }
  }
});
