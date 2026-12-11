import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createSeedState } from '../lib/seed.ts';
import { applyRequestMutation, assertRequestsAppendOnly, canReadRequest, canSubmitRequest, requestCalendarDay, requestMeta, requestPermissions, requestProjection, requestTeamResponse, validateStoredRequests } from '../lib/requests.ts';
import type { HouseRequest, RequestInput, RequestMutation } from '../lib/request-contracts.ts';
import type { SectionKey, ViewRole, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceMembership, WorkspaceSession } from '../lib/membership-contracts.ts';
import { filterWorkspace } from '../lib/workspace-policy.ts';
import { workspaceWriteGuard } from '../lib/workspace-write-guard.ts';

const NOW = '2026-12-01T10:00:00.000Z', SPACE = 'ws_' + 'a'.repeat(32);
const OWNER: WorkspaceSession = { principalId: 'owner-principal', ownerId: 'owner-principal', email: 'owner@example.test', actor: 'Владелец', workspaceId: SPACE, isOwner: true, membership: null };
const SECTIONS: SectionKey[] = ['overview', 'works', 'documents', 'finance', 'history'];
function member(name: string, role: ViewRole = 'manager', organizationId: string | null = 'org-manager', roots = ['building-18']): WorkspaceSession {
  const membership: WorkspaceMembership = { id: `member-${name}`, workspaceId: SPACE, principalId: `principal-${name}`, email: `${name}@example.test`, organizationId, role, entityIds: roots, modules: [...SECTIONS], validFrom: '2020-01-01T00:00:00Z', validTo: '2099-01-01T00:00:00Z', revokedAt: null, version: 1, createdBy: OWNER.principalId };
  return { ...OWNER, isOwner: false, membership, principalId: membership.principalId, email: membership.email, actor: membership.email };
}
const APPLICANT = member('applicant', 'resident', null), NEIGHBOR = member('neighbor', 'resident', null), MANAGER = member('manager'), COLLEAGUE = member('colleague'), OTHER_ORG = member('other-org', 'manager', 'org-lift'), OTHER_HOUSE = member('other-house', 'manager', 'org-manager', ['building-19']);
const PUBLIC = member('public', 'public', null), LIFT = member('lift', 'lift');
const MEMBERS = [MANAGER, COLLEAGUE, OTHER_ORG, OTHER_HOUSE, LIFT, APPLICANT].map(session => session.membership!);
function fixture(): WorkspaceState {
  const state = createSeedState();
  state.organizationAssignments = ['org-manager', 'org-lift'].map(organizationId => ({ id: `assignment-${organizationId}`, organizationId, entityIds: ['building-18', 'building-19'], modules: [...SECTIONS], validFrom: '2020-01-01T00:00:00Z', validTo: '2099-01-01T00:00:00Z', source: 'Проверочное закрепление', revokedAt: null, version: 1, updatedAt: NOW, createdBy: 'Владелец', updatedBy: 'Владелец' }));
  return state;
}
const INPUT: RequestInput = { entityId: 'building-18', kind: 'general', title: 'Разъяснить порядок работ', text: 'Какие работы запланированы в доме?', applicantRelation: 'tenant', relationBasis: 'Пользуюсь помещением по договору; прошу общую информацию.' };
const last = (state: WorkspaceState): HouseRequest => state.requests!.at(-1)!;
function apply(state: WorkspaceState, mutation: RequestMutation, session = OWNER, now = NOW): WorkspaceState {
  const output = applyRequestMutation(state, session, mutation, MEMBERS, now);
  validateStoredRequests(output.state); assertRequestsAppendOnly(state, output.state);
  return output.state;
}
function submitted(kind: RequestInput['kind'] = 'general', session = APPLICANT, state = fixture()): WorkspaceState {
  return apply(state, { action: 'request.submit', version: 0, input: { ...INPUT, kind } }, session);
}
function assigned(state = submitted(), assignee = MANAGER): WorkspaceState {
  return apply(state, { action: 'request.assign', id: last(state).id, version: last(state).version, assigneeId: assignee.isOwner ? 'owner' : assignee.membership!.id, dueDate: '2026-12-08', deadlineBasis: 'Внутренний срок после проверки применимого основания и даты получения', reason: 'Назначен уполномоченный сотрудник' });
}
function action(state: WorkspaceState, name: 'request.info' | 'request.supplement' | 'request.respond' | 'request.close' | 'request.reopen', session: WorkspaceSession, text = 'Сведения по обращению'): WorkspaceState {
  return apply(state, { action: name, id: last(state).id, version: last(state).version, text }, session);
}
function confirm(state: WorkspaceState, session = MANAGER): WorkspaceState {
  return apply(state, { action: 'request.basis.review', id: last(state).id, version: last(state).version, decision: 'confirmed', reason: 'Проверены статус заявителя, основание представительства, письменное требование и состав выдаваемых сведений.' }, session);
}

test('resident submission uses server identity and leaves original input immutable without edit permissions', () => {
  const base = fixture(), frozen = structuredClone(base), state = submitted('general', APPLICANT, base), record = last(state);
  assert.deepEqual(base, frozen); assert.equal(record.applicantId, APPLICANT.membership!.id); assert.equal(record.applicantPrincipalId, APPLICANT.principalId);
  assert.equal(record.status, 'submitted'); assert.equal(record.version, 1); assert.equal(record.history.length, 1); assert.equal(record.ruleSnapshot, null);
  assert.equal(canSubmitRequest(base, APPLICANT, 'building-18', NOW), true); assert.equal(canSubmitRequest(base, PUBLIC, 'building-18', NOW), false);
  assert.throws(() => submitted('general', PUBLIC), { code: 'REQUEST_ACCESS' });
  for (const injected of [{ ...INPUT, applicantPrincipalId: OWNER.principalId }, { ...INPUT, status: 'closed' }, { ...INPUT, documentIds: ['secret'] }]) {
    assert.throws(() => applyRequestMutation(base, APPLICANT, { action: 'request.submit', version: 0, input: injected } as RequestMutation, MEMBERS, NOW), { code: 'REQUEST_VALIDATION' });
  }
});

test('only applicant owner and explicitly assigned current handler see private request text', () => {
  const initial = submitted(); assert.equal(requestProjection(initial, MANAGER, NOW).length, 0);
  const state = assigned(initial);
  for (const allowed of [OWNER, APPLICANT, MANAGER]) assert.equal(requestProjection(state, allowed, NOW).length, 1);
  for (const outsider of [NEIGHBOR, COLLEAGUE, OTHER_ORG, OTHER_HOUSE, PUBLIC]) {
    assert.equal(requestProjection(state, outsider, NOW).length, 0); assert.deepEqual(requestMeta(state, outsider, NOW).inbox.items, []);
    assert.throws(() => action(state, 'request.respond', outsider), { code: 'REQUEST_NOT_FOUND', status: 404 });
  }
});

test('handler roster requires current organization assignment and exact house rights; does not expose to residents', () => {
  const state = fixture(), roster = requestTeamResponse(state, OWNER, 'building-18', MEMBERS, NOW).participants.map(item => item.id);
  assert.deepEqual(new Set(roster), new Set(['owner', MANAGER.membership!.id, COLLEAGUE.membership!.id, OTHER_ORG.membership!.id]));
  assert.throws(() => requestTeamResponse(state, APPLICANT, 'building-18', MEMBERS, NOW), { code: 'REQUEST_ACCESS' });
  const noAssignment = fixture(); noAssignment.organizationAssignments = [];
  assert.deepEqual(requestTeamResponse(noAssignment, OWNER, 'building-18', MEMBERS, NOW).participants.map(item => item.id), ['owner']);
  const expired = { ...MANAGER.membership!, validTo: NOW }, wrongWorkspace = { ...MANAGER.membership!, workspaceId: 'ws_' + 'b'.repeat(32) }, revoked = { ...MANAGER.membership!, revokedAt: NOW };
  assert.equal(requestTeamResponse(state, OWNER, 'building-18', [expired, wrongWorkspace, revoked], NOW).participants.length, 1);
});

test('assignment returns exact target membership for atomic version and mandate guards', () => {
  const state = submitted(), record = last(state);
  const result = applyRequestMutation(state, OWNER, { action: 'request.assign', id: record.id, version: record.version, assigneeId: MANAGER.membership!.id, dueDate: '2026-12-08', deadlineBasis: 'Проверенный внутренний срок', reason: 'Назначение' }, MEMBERS, NOW);
  assert.deepEqual(result.targetMemberships, [MANAGER.membership]);
  const guard = workspaceWriteGuard(state, SPACE, OWNER, NOW, result.targetMemberships);
  assert.match(guard.sql, /t\.version=\?/); assert.ok(guard.values.includes(MANAGER.membership!.version)); assert.ok(guard.values.includes('assignment-org-manager'));
  assert.throws(() => assigned(state, OTHER_HOUSE), { code: 'REQUEST_VALIDATION' });
  assert.throws(() => applyRequestMutation(state, APPLICANT, { action: 'request.assign', id: record.id, version: record.version, assigneeId: MANAGER.membership!.id, dueDate: '2026-12-08', deadlineBasis: 'Самоназначение', reason: 'Не разрешено' }, MEMBERS, NOW), { code: 'REQUEST_ACCESS' });
});

test('general request follows assign info supplement response close reopen with preserved history', () => {
  let state = assigned(); const original = structuredClone(last(state));
  state = action(state, 'request.info', MANAGER, 'Уточните участок работ'); assert.equal(last(state).status, 'needs_info');
  state = action(state, 'request.supplement', APPLICANT, 'Работы в первом подъезде'); assert.equal(last(state).status, 'in_progress');
  state = action(state, 'request.respond', MANAGER, 'Указан план и порядок работ'); assert.equal(last(state).status, 'answered');
  assert.throws(() => action(state, 'request.close', MANAGER), { code: 'REQUEST_ACCESS' });
  state = action(state, 'request.close', APPLICANT, 'Ответ понятен'); assert.equal(last(state).status, 'closed');
  state = action(state, 'request.reopen', APPLICANT, 'Требуется уточнить дату'); assert.equal(last(state).status, 'in_progress');
  assert.equal(last(state).text, original.text); assert.deepEqual(last(state).history.slice(0, original.history.length), original.history);
  assert.deepEqual(last(state).history.map(entry => entry.kind), ['submitted', 'assigned', 'info_requested', 'supplemented', 'responded', 'closed', 'reopened']);
});

test('document response requires separate-principal basis confirmation, never automatically from resident or manager role', () => {
  let state = assigned(submitted('financial_documents')); const record = last(state);
  assert.equal(record.basisDecision, 'pending'); assert.equal(record.ruleSnapshot?.calculation, 'manual'); assert.match(record.ruleSnapshot!.period, /одного месяца/);
  assert.throws(() => action(state, 'request.respond', MANAGER), { code: 'REQUEST_ACCESS' });
  assert.throws(() => confirm(state, APPLICANT), { code: 'REQUEST_ACCESS' });
  assert.throws(() => confirm(state, OWNER), { code: 'REQUEST_ACCESS' });
  state = confirm(state); state = action(state, 'request.respond', MANAGER, 'Ответ о порядке предоставления разрешённых копий');
  assert.equal(last(state).status, 'answered'); assert.equal(last(state).basisDecision, 'confirmed');
  assert.equal(last(state).ruleSnapshot?.capturedAt, NOW);
});

test('self-confirmation is forbidden even for workspace owner or a second membership of same principal', () => {
  let self = assigned(submitted('protocol_copy', OWNER), OWNER);
  assert.throws(() => confirm(self, OWNER), { code: 'REQUEST_ACCESS' }); assert.throws(() => action(self, 'request.respond', OWNER), { code: 'REQUEST_ACCESS' });
  const ownManagerRequest = assigned(submitted('protocol_copy', MANAGER));
  assert.throws(() => confirm(ownManagerRequest, MANAGER), { code: 'REQUEST_ACCESS' });
  const alternate = { ...COLLEAGUE, principalId: MANAGER.principalId, membership: { ...COLLEAGUE.membership!, principalId: MANAGER.principalId } };
  const mutation: RequestMutation = { action: 'request.assign', id: last(ownManagerRequest).id, version: last(ownManagerRequest).version, assigneeId: alternate.membership.id, dueDate: '2026-12-08', deadlineBasis: 'Срок', reason: 'Другая запись той же личности' };
  self = applyRequestMutation(ownManagerRequest, OWNER, mutation, [alternate.membership], NOW).state;
  assert.throws(() => confirm(self, alternate), { code: 'REQUEST_ACCESS' });
});

test('insufficient basis asks for details; supplement, info request, reopen and reassignment invalidate old confirmation', () => {
  let state = assigned(submitted('protocol_copy'));
  state = apply(state, { action: 'request.basis.review', id: last(state).id, version: last(state).version, decision: 'insufficient', reason: 'Нужно уточнить полномочия представителя' }, MANAGER);
  assert.equal(last(state).status, 'needs_info'); assert.equal(last(state).basisDecision, 'insufficient');
  state = action(state, 'request.supplement', APPLICANT); assert.equal(last(state).basisDecision, 'pending');
  state = confirm(state); state = action(state, 'request.info', MANAGER); assert.equal(last(state).basisDecision, 'pending');
  state = action(state, 'request.supplement', APPLICANT); state = confirm(state); state = assigned(state, COLLEAGUE); assert.equal(last(state).basisDecision, 'pending');
  state = confirm(state, COLLEAGUE); state = action(state, 'request.respond', COLLEAGUE); state = action(state, 'request.reopen', APPLICANT); assert.equal(last(state).basisDecision, 'pending');
  assert.throws(() => action(state, 'request.respond', COLLEAGUE), { code: 'REQUEST_ACCESS' });
});

test('reassignment preserves correspondence but old handler loses record and historical notices', () => {
  let state = assigned();
  const oldNotice = requestMeta(state, MANAGER, NOW).inbox.items.find(item => item.kind === 'assigned')!;
  assert.ok(oldNotice); state = assigned(state, COLLEAGUE);
  assert.equal(canReadRequest(state, MANAGER, last(state), NOW), false); assert.deepEqual(requestMeta(state, MANAGER, NOW).inbox.items, []);
  assert.throws(() => apply(state, { action: 'request.inbox.read', id: oldNotice.id, read: true }, MANAGER), { code: 'REQUEST_NOTICE' });
  assert.equal(requestProjection(state, COLLEAGUE, NOW)[0].history.length, 3);
  assert.equal(requestMeta(state, COLLEAGUE, NOW).inbox.items.filter(item => item.kind === 'assigned').length, 1);
});

test('revoked expired narrowed and changed identity or organization cannot retain request privileges', () => {
  const state = assigned();
  const changed: WorkspaceSession[] = [
    { ...MANAGER, membership: { ...MANAGER.membership!, revokedAt: NOW } },
    { ...MANAGER, membership: { ...MANAGER.membership!, validTo: NOW } },
    { ...MANAGER, membership: { ...MANAGER.membership!, entityIds: ['building-19'] } },
    { ...MANAGER, membership: { ...MANAGER.membership!, role: 'resident' } },
    { ...MANAGER, membership: { ...MANAGER.membership!, organizationId: 'org-lift' } },
    { ...MANAGER, principalId: 'replacement', membership: { ...MANAGER.membership!, principalId: 'replacement' } },
  ];
  for (const session of changed) { assert.equal(requestProjection(state, session, NOW).length, 0); assert.deepEqual(requestMeta(state, session, NOW).inbox.items, []); }
  const revokedOrg = structuredClone(state); revokedOrg.organizationAssignments![0].revokedAt = NOW;
  assert.equal(requestProjection(revokedOrg, MANAGER, NOW).length, 0);
  const narrowedApplicant = { ...APPLICANT, membership: { ...APPLICANT.membership!, entityIds: ['building-19'] } };
  assert.equal(requestProjection(state, narrowedApplicant, NOW).length, 0);
});

test('request receipt is personal persistent idempotent and distinct from response or completion', () => {
  let state = assigned(); const notice = requestMeta(state, APPLICANT, NOW).inbox.items.find(item => item.kind === 'assigned')!, version = last(state).version;
  state = apply(state, { action: 'request.inbox.read', id: notice.id, read: true }, APPLICANT);
  assert.equal(last(state).version, version); assert.equal(last(state).status, 'in_progress');
  assert.equal(requestMeta(state, APPLICANT, NOW).inbox.items.find(item => item.id === notice.id)?.readAt, NOW);
  assert.equal(requestMeta(state, MANAGER, NOW).inbox.items.find(item => item.id === notice.id)?.readAt, null);
  assert.equal(apply(state, { action: 'request.inbox.read', id: notice.id, read: true }, APPLICANT), state);
  const reloaded = JSON.parse(JSON.stringify(state)) as WorkspaceState; validateStoredRequests(reloaded);
  assert.equal(requestMeta(reloaded, APPLICANT, NOW).inbox.items.find(item => item.id === notice.id)?.readAt, NOW);
  state = apply(state, { action: 'request.inbox.read', id: notice.id, read: false }, APPLICANT); assert.equal(state.requestReceipts!.length, 1);
  assert.throws(() => apply(state, { action: 'request.inbox.read', id: notice.id, read: true }, NEIGHBOR), { code: 'REQUEST_NOTICE' });
});

test('current manual deadline uses Oral midnight without claiming a working-day calendar', () => {
  const state = assigned(); assert.equal(requestCalendarDay('2026-12-01T19:00:00Z'), '2026-12-02');
  assert.ok(requestMeta(state, MANAGER, NOW).inbox.items.some(item => item.kind === 'due_soon'));
  assert.ok(requestMeta(state, MANAGER, '2026-12-08T19:00:00Z').inbox.items.some(item => item.kind === 'overdue'));
  assert.equal(requestMeta(state, APPLICANT, NOW).inbox.items.some(item => item.kind === 'due_soon'), false);
  const complete = action(state, 'request.respond', MANAGER);
  assert.equal(requestMeta(complete, MANAGER, '2026-12-09T10:00:00Z').inbox.items.some(item => item.kind === 'overdue'), false);
});

test('stale versions invalid dates empty reasons unknown fields and invalid transitions leave state unchanged', () => {
  const state = assigned(), before = structuredClone(state), record = last(state);
  assert.throws(() => apply(state, { action: 'request.respond', id: record.id, version: record.version - 1, text: 'Устаревший ответ' }, MANAGER), { code: 'CONFLICT', status: 409 });
  assert.throws(() => action(state, 'request.close', APPLICANT), { code: 'REQUEST_ACCESS' });
  assert.throws(() => action(state, 'request.supplement', APPLICANT), { code: 'REQUEST_ACCESS' });
  for (const dueDate of ['2026-02-30', '2026-11-30', '123456-01-01']) assert.throws(() => apply(state, { action: 'request.assign', id: record.id, version: record.version, assigneeId: MANAGER.membership!.id, dueDate, deadlineBasis: 'Срок', reason: 'Назначение' }), { code: 'REQUEST_VALIDATION' });
  assert.throws(() => apply(state, { action: 'request.respond', id: record.id, version: record.version, text: '  ' }, MANAGER), { code: 'REQUEST_VALIDATION' });
  assert.throws(() => applyRequestMutation(state, MANAGER, { action: 'request.respond', id: record.id, version: record.version, text: 'Ответ', applicantId: 'owner' } as RequestMutation, MEMBERS, NOW), { code: 'REQUEST_VALIDATION' });
  assert.deepEqual(state, before);
});

test('all projections strip principal identities and raw events/receipts, including owner projection', () => {
  let state = assigned(); state = action(state, 'request.respond', MANAGER);
  for (const session of [OWNER, APPLICANT, MANAGER, NEIGHBOR]) {
    const projection = filterWorkspace(state, session), encoded = JSON.stringify(projection.requests || []);
    assert.equal(Object.hasOwn(projection, 'requestEvents'), false); assert.equal(Object.hasOwn(projection, 'requestReceipts'), false);
    for (const principal of [OWNER.principalId, APPLICANT.principalId, MANAGER.principalId]) assert.equal(encoded.includes(principal), false);
    assert.equal(projection.audit.some(item => item.action.startsWith('request.')), false);
  }
  assert.equal(requestProjection(state, MANAGER, NOW)[0].applicantLabel, 'Заявитель');
});

test('repository guards reject deleting or rewriting old correspondence and events while accepting normal append', () => {
  const state = assigned(), advanced = action(state, 'request.respond', MANAGER); assert.doesNotThrow(() => assertRequestsAppendOnly(state, advanced));
  const edits = [
    (next: WorkspaceState) => { next.requests = []; },
    (next: WorkspaceState) => { next.requests![0].text = 'Переписанный исходный текст'; },
    (next: WorkspaceState) => { next.requests![0].history[0].text = 'Переписанная история'; },
    (next: WorkspaceState) => { next.requests![0].status = 'closed'; },
    (next: WorkspaceState) => { next.requestEvents = []; },
    (next: WorkspaceState) => { next.requestEvents![0].recipientIds.push('other'); },
  ];
  for (const edit of edits) { const next = structuredClone(state); edit(next); assert.throws(() => assertRequestsAppendOnly(state, next), { code: 'REQUEST_HISTORY' }); }
  const legacy = fixture(); delete legacy.requests; delete legacy.requestEvents; delete legacy.requestReceipts;
  assert.doesNotThrow(() => validateStoredRequests(legacy)); assert.deepEqual(requestProjection(legacy, OWNER, NOW), []);
});

test('archived house prevents new requests and handling but retains authorized historical reading', () => {
  const state = assigned(); state.entities.find(item => item.id === 'building-18')!.status = 'archived';
  assert.equal(canSubmitRequest(state, APPLICANT, 'building-18', NOW), false); assert.equal(requestPermissions(state, OWNER, last(state), NOW).assign, false);
  assert.equal(requestProjection(state, MANAGER, NOW).length, 0); assert.equal(requestProjection(state, APPLICANT, NOW).length, 1);
  assert.throws(() => submitted('general', APPLICANT, state), { code: 'REQUEST_ACCESS' });
});

function documentFixture(): WorkspaceState {
  const state = fixture();
  state.documents.push({ id: 'request-shared-original', entityId: 'building-18', title: 'Разрешённая копия', category: 'Протокол', filename: 'protocol-copy.txt', uploadedAt: NOW, validUntil: null, visibility: 'members', source: 'Подготовленный оригинал', fileKey: 'test/request-shared-original', mime: 'text/plain', size: 20, version: 1 });
  state.documents.push({ ...state.documents.at(-1)!, id: 'request-staff-original', title: 'Закрытый служебный файл', visibility: 'staff', fileKey: 'test/request-staff-original' });
  state.documents.push({ ...state.documents.at(-2)!, id: 'request-other-house', entityId: 'building-19', fileKey: 'test/request-other-house' });
  state.documents.push({ ...state.documents.at(-3)!, id: 'request-demo-file', demo: true, fileKey: null });
  return state;
}
function attached(state: WorkspaceState, documentIds: string[] = ['request-shared-original'], applicantMembership: WorkspaceMembership | null = APPLICANT.membership, handler = MANAGER) {
  return applyRequestMutation(state, handler, { action: 'request.respond', id: last(state).id, version: last(state).version, text: 'Подготовленная копия доступна по ссылке при действующих правах.', documentIds }, MEMBERS, NOW, applicantMembership);
}

test('response links actual same-house readable originals with applicant membership included in atomic guards', () => {
  const state = confirm(assigned(submitted('protocol_copy', APPLICANT, documentFixture()))), result = attached(state);
  assert.equal(last(result.state).status, 'answered'); assert.deepEqual(last(result.state).history.at(-1)!.documentIds, ['request-shared-original']);
  assert.deepEqual(result.targetMemberships, [APPLICANT.membership]);
  assert.deepEqual(requestProjection(result.state, APPLICANT, NOW)[0].history.at(-1)!.documentIds, ['request-shared-original']);
  validateStoredRequests(result.state); assertRequestsAppendOnly(state, result.state);
});

test('file links cannot publish staff files other-house files missing originals or spoofed applicant identity', () => {
  const state = confirm(assigned(submitted('protocol_copy', APPLICANT, documentFixture()))), before = structuredClone(state);
  for (const documentId of ['request-staff-original', 'request-other-house', 'missing-file']) assert.throws(() => attached(state, [documentId]), { code: 'REQUEST_ACCESS' });
  assert.throws(() => attached(state, ['request-demo-file']), { code: 'REQUEST_VALIDATION' });
  assert.throws(() => attached(state, ['request-shared-original', 'request-shared-original']), { code: 'REQUEST_VALIDATION' });
  assert.throws(() => attached(state, ['request-shared-original'], COLLEAGUE.membership), { code: 'REQUEST_ACCESS' });
  assert.deepEqual(state, before);
});

test('file recipient must currently retain membership and both readers need document access', () => {
  const state = confirm(assigned(submitted('financial_documents', APPLICANT, documentFixture())));
  const recipientChanges: Array<WorkspaceMembership | null> = [null,
    { ...APPLICANT.membership!, revokedAt: NOW },
    { ...APPLICANT.membership!, validTo: NOW },
    { ...APPLICANT.membership!, modules: ['overview'] },
    { ...APPLICANT.membership!, entityIds: ['building-19'] },
  ];
  for (const candidate of recipientChanges) assert.throws(() => attached(state, ['request-shared-original'], candidate), { code: 'REQUEST_ACCESS' });
  const handlerWithoutDocuments = { ...MANAGER, membership: { ...MANAGER.membership!, modules: ['overview', 'works'] as SectionKey[] } };
  assert.throws(() => attached(state, ['request-shared-original'], APPLICANT.membership, handlerWithoutDocuments), { code: 'REQUEST_ACCESS' });
  assert.equal(last(attached(state, [], null).state).status, 'answered', 'A textual reply can still be recorded without pretending to deliver a restricted file.');
});

test('file-link projection hides IDs after access narrowing while preserving stored history', () => {
  const state = attached(confirm(assigned(submitted('protocol_copy', APPLICANT, documentFixture())))).state;
  const narrowed = { ...APPLICANT, membership: { ...APPLICANT.membership!, modules: ['overview'] as SectionKey[] } };
  const projection = requestProjection(state, narrowed, NOW)[0];
  assert.deepEqual(projection.history.at(-1)!.documentIds, []); assert.equal(projection.history.at(-1)!.documentsRestricted, true); assert.equal(projection.documentsRestricted, true);
  assert.equal(JSON.stringify(projection).includes('request-shared-original'), false); assert.equal(JSON.stringify(projection).includes('Разрешённая копия'), false);
  assert.deepEqual(last(state).history.at(-1)!.documentIds, ['request-shared-original']);
  const changedFileVisibility = structuredClone(state); changedFileVisibility.documents.find(item => item.id === 'request-shared-original')!.visibility = 'staff';
  assert.deepEqual(requestProjection(changedFileVisibility, APPLICANT, NOW)[0].history.at(-1)!.documentIds, []);
});

test('owner applicant can receive a permitted original without a synthetic membership or self-review bypass', () => {
  const state = confirm(assigned(submitted('protocol_copy', OWNER, documentFixture())));
  const result = attached(state, ['request-staff-original'], null);
  assert.equal(result.targetMemberships.length, 0); assert.deepEqual(last(result.state).history.at(-1)!.documentIds, ['request-staff-original']);
  assert.equal(requestProjection(result.state, OWNER, NOW)[0].history.at(-1)!.documentIds!.length, 1);
});

test('SQLite target guard prevents attaching files after recipient permissions change during the write', () => {
  const state = confirm(assigned(submitted('protocol_copy', APPLICANT, documentFixture()))), output = attached(state);
  const guard = workspaceWriteGuard(state, SPACE, OWNER, NOW, output.targetMemberships), db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE workspaces(id TEXT PRIMARY KEY, revision INTEGER); CREATE TABLE workspace_members(id TEXT, workspace_id TEXT, principal_id TEXT, version INTEGER, revoked_at TEXT, valid_from TEXT, valid_to TEXT);');
    db.prepare('INSERT INTO workspaces VALUES(?,?)').run(SPACE, state.revision);
    const membership = APPLICANT.membership!;
    db.prepare('INSERT INTO workspace_members VALUES(?,?,?,?,?,?,?)').run(membership.id, SPACE, membership.principalId, membership.version, null, membership.validFrom, membership.validTo);
    const statement = db.prepare('UPDATE workspaces SET revision=revision+1 WHERE id=?' + guard.sql);
    assert.equal(statement.run(SPACE, ...guard.values as Array<string | number | null>).changes, 1);
    db.prepare('UPDATE workspace_members SET version=version+1 WHERE id=?').run(membership.id);
    assert.equal(statement.run(SPACE, ...guard.values as Array<string | number | null>).changes, 0);
    db.prepare('UPDATE workspace_members SET version=?,revoked_at=? WHERE id=?').run(membership.version, NOW, membership.id);
    assert.equal(statement.run(SPACE, ...guard.values as Array<string | number | null>).changes, 0);
  } finally { db.close(); }
});
