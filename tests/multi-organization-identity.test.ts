import test from 'node:test';
import assert from 'node:assert/strict';
import type { Mutation, SectionKey, WorkspaceState, WorkResponsibilityInput } from '../lib/contracts.ts';
import type { WorkspaceMembership, WorkspaceSession } from '../lib/membership-contracts.ts';
import type { RequestInput, RequestMutation } from '../lib/request-contracts.ts';
import type { MandateInput } from '../lib/mandate-contracts.ts';
import { createSeedState } from '../lib/seed.ts';
import { applyMutation } from '../lib/domain.ts';
import { applyRequestMutation, canReadRequest, requestMeta, requestPermissions, requestProjection, validateStoredRequests } from '../lib/requests.ts';
import { applyMandateMutation, mandateMeta, mandateProjection, validateStoredMandates } from '../lib/mandates.ts';
import { applyWorkAssignment, workTeamResponse } from '../lib/work-responsibility.ts';
import { filterWorkspace } from '../lib/workspace-policy.ts';
import { documentBacklinks } from '../lib/document-links.ts';
import { buildRecordExport, recordExportCsv } from '../lib/record-export.ts';
import { loadRequestApplicantMembership } from '../lib/request-store.ts';
import { loadMandateSubjectMembership } from '../lib/mandate-store.ts';
import { loadMandateProjectionMemberships } from '../lib/mandate-server.ts';
import { SqliteD1 } from './sqlite-d1.ts';

const NOW = '2026-12-02T10:00:00.000Z', SPACE = 'ws_' + 'c'.repeat(32);
const KEY = '8ab4a4f2-572b-43d8-b827-809c30f3be45';
const OWNER: WorkspaceSession = { workspaceId: SPACE, ownerId: 'identity-owner', principalId: 'identity-owner', email: 'owner@example.test', actor: 'Владелец', isOwner: true, membership: null };
const MODULES: SectionKey[] = ['overview', 'technical', 'utilities', 'condition', 'facade', 'finance', 'works', 'documents', 'relations', 'history'];
function context(id: string, organizationId: string, principalId = 'person-x'): WorkspaceSession {
  const membership: WorkspaceMembership = { id, workspaceId: SPACE, principalId, email: `${principalId}@example.test`, organizationId, role: 'manager', entityIds: ['building-18'], modules: [...MODULES], validFrom: '2020-01-01T00:00:00.000Z', validTo: null, revokedAt: null, version: 1, createdBy: OWNER.principalId };
  return { ...OWNER, principalId, email: membership.email, actor: membership.email, isOwner: false, membership };
}
const A = context('identity-x-a', 'org-manager'), B = context('identity-x-b', 'org-lift');
const HANDLER = context('identity-handler', 'org-manager', 'independent-handler');
function fixture(): WorkspaceState {
  const state = createSeedState();
  state.organizationAssignments = ['org-manager', 'org-lift'].map(organizationId => ({ id: `identity-assignment-${organizationId}`, organizationId, entityIds: ['building-18'], modules: [...MODULES], validFrom: '2020-01-01T00:00:00.000Z', validTo: null, revokedAt: null, source: 'Синтетическое закрепление', version: 1, updatedAt: NOW, createdBy: 'Владелец', updatedBy: 'Владелец' }));
  state.documents.push({ id: 'identity-original', entityId: 'building-18', title: 'Общий доступный оригинал', category: 'Протокол', filename: 'original.txt', uploadedAt: NOW, validUntil: null, visibility: 'staff', source: 'Синтетический оригинал', fileKey: 'isolated/identity-original', mime: 'text/plain', size: 10, version: 1, demo: false });
  return state;
}
const INPUT: RequestInput = { entityId: 'building-18', kind: 'general', title: 'Приватный вопрос организации А', text: 'identity-private-request-a', applicantRelation: 'representative', relationBasis: 'Отдельное представительство организации А' };
const submit = (session = A, state = fixture(), kind: RequestInput['kind'] = 'general') => applyRequestMutation(state, session, { action: 'request.submit', version: 0, input: { ...INPUT, kind }, clientSubmissionId: KEY }, [], NOW).state;
function assign(state: WorkspaceState, handler = HANDLER): WorkspaceState {
  const record = state.requests!.at(-1)!;
  return applyRequestMutation(state, OWNER, { action: 'request.assign', id: record.id, version: record.version, assigneeId: handler.membership!.id, dueDate: '2026-12-08', deadlineBasis: 'Проверенный внутренний срок', reason: 'Назначение сотрудника' }, [handler.membership!], NOW).state;
}
function mandateInput(session = A): MandateInput {
  return { subjectId: session.membership!.id, organizationId: session.membership!.organizationId!, houseIds: ['building-18'], functionKind: 'chair', basisKind: 'meeting', basisDetails: 'identity-private-mandate-a', basisDate: '2026-12-01', validFrom: '2026-12-01', validTo: '2029-12-01', scope: 'Представление по решению', restrictions: 'По условиям решения', documentIds: ['identity-original'], multiHouseBasis: '', delegationBasis: '', actingReason: '', actingCouncilBasis: '', parentPowerEndsOn: null };
}
function draft(session = A, state = fixture(), input = mandateInput(session)): WorkspaceState {
  return applyMandateMutation(state, session, { action: 'mandate.create', version: 0, input, clientSubmissionId: KEY }, session.membership, NOW).state;
}
function submittedMandate(): WorkspaceState {
  const state = draft();
  return applyMandateMutation(state, A, { action: 'mandate.submit', id: state.mandates![0].id, version: 1 }, A.membership, NOW).state;
}

test('same person on a common house sees only the request belonging to the selected representation', () => {
  const state = assign(submit()), record = state.requests![0];
  assert.equal(canReadRequest(state, A, record, NOW), true);
  assert.equal(canReadRequest(state, B, record, NOW), false);
  assert.deepEqual(requestProjection(state, B, NOW), []);
  assert.deepEqual(requestMeta(state, B, NOW).inbox.items, []);
  assert.equal(requestPermissions(state, B, record, NOW).supplement, false);
  assert.throws(() => applyRequestMutation(state, B, { action: 'request.reopen', id: record.id, version: record.version, text: 'Из другой организации' }, [], NOW), { code: 'REQUEST_NOT_FOUND' });
});

test('the same request idempotency key creates separate records for A and B and retries stay within each', () => {
  const first = submit(), both = submit(B, first), again = submit(A, both);
  assert.equal(both.requests!.length, 2);
  assert.equal(again, both);
  assert.notEqual(both.requests![0].id, both.requests![1].id);
  assert.equal(requestProjection(both, A, NOW)[0].id, both.requests![0].id);
  assert.equal(requestProjection(both, B, NOW)[0].id, both.requests![1].id);
  validateStoredRequests(both);
});

test('a different representation of the applicant cannot independently confirm a document request', () => {
  const state = assign(submit(A, fixture(), 'protocol_copy'), B), record = state.requests![0];
  assert.equal(canReadRequest(state, B, record, NOW), true, 'B is the explicitly assigned handler, not the applicant.');
  assert.equal(requestPermissions(state, B, record, NOW).reviewBasis, false);
  assert.throws(() => applyRequestMutation(state, B, { action: 'request.basis.review', id: record.id, version: record.version, decision: 'confirmed', reason: 'Второе представительство того же человека' }, [], NOW), { code: 'REQUEST_ACCESS' });
  const confirmed = structuredClone(state); confirmed.requests![0].basisDecision = 'confirmed';
  assert.equal(requestPermissions(confirmed, B, confirmed.requests![0], NOW).respond, false);
});

test('response attachments require the saved applicant membership even when another membership can read the file', () => {
  const state = assign(submit()), record = state.requests![0];
  const response: RequestMutation = { action: 'request.respond', id: record.id, version: record.version, text: 'Ответ с оригиналом', documentIds: ['identity-original'] };
  assert.throws(() => applyRequestMutation(state, HANDLER, response, [], NOW, B.membership), { code: 'REQUEST_ACCESS' });
  const accepted = applyRequestMutation(state, HANDLER, response, [], NOW, A.membership);
  assert.deepEqual(accepted.targetMemberships, [A.membership]);
  for (const lost of [{ ...A.membership!, revokedAt: NOW }, { ...A.membership!, validTo: NOW }, { ...A.membership!, entityIds: ['building-19'] }]) {
    assert.throws(() => applyRequestMutation(state, HANDLER, response, [], NOW, lost), { code: 'REQUEST_ACCESS' });
  }
  const textOnly = applyRequestMutation(state, HANDLER, { ...response, documentIds: [] }, [], NOW, null);
  assert.equal(textOnly.state.requests![0].status, 'answered');
});

test('private request links history receipts and export are not exposed through the same person in B', () => {
  let state = assign(submit()); const record = state.requests![0];
  state = applyRequestMutation(state, HANDLER, { action: 'request.info', id: record.id, version: record.version, text: 'identity-private-info-a' }, [], NOW).state;
  const notice = requestMeta(state, A, NOW).inbox.items[0]; assert.ok(notice);
  state = applyRequestMutation(state, A, { action: 'request.inbox.read', id: notice.id, read: true }, [], NOW).state;
  state.documents.find(item => item.id === 'identity-original')!.linkedRecordIds = [record.id];
  assert.throws(() => applyRequestMutation(state, B, { action: 'request.inbox.read', id: notice.id, read: true }, [], NOW), { code: 'REQUEST_NOTICE' });
  const projected = filterWorkspace(state, B);
  assert.equal(projected.requests?.length || 0, 0);
  assert.deepEqual(projected.documents.find(item => item.id === 'identity-original')!.linkedRecordIds, []);
  assert.equal(documentBacklinks(projected, 'identity-original').some(item => item.id === record.id), false);
  const exported = buildRecordExport(projected, 'building-18', { workspaceId: SPACE, exportedAt: NOW, scope: 'subtree' });
  for (const output of [JSON.stringify(projected), JSON.stringify(exported), recordExportCsv(exported)]) {
    for (const secret of [record.id, INPUT.text, 'identity-private-info-a', A.membership!.id]) assert.equal(output.includes(secret), false, secret);
  }
  assert.equal(requestMeta(state, A, NOW).inbox.items.find(item => item.id === notice.id)!.readAt, NOW);
});

test('mandate idempotency and private records remain separate for two representations of one creator', () => {
  const first = draft(), both = draft(B, first);
  assert.equal(both.mandates!.length, 2);
  assert.equal(draft(A, both), both);
  assert.equal(mandateProjection(both, A, NOW).length, 1);
  assert.equal(mandateProjection(both, B, NOW).length, 1);
  assert.equal(mandateProjection(both, B, NOW)[0].subjectId, B.membership!.id);
  validateStoredMandates(both);
});

test('a neighboring membership cannot restore a lost mandate subject but independent return stays available', () => {
  const state = submittedMandate(), record = state.mandates![0], before = structuredClone(state);
  assert.deepEqual(mandateProjection(state, B, NOW), []);
  assert.deepEqual(mandateMeta(state, B, NOW).inbox.items, []);
  assert.equal(mandateMeta(state, OWNER, NOW, [B.membership!]).permissions[record.id].checkMaterials, false);
  assert.throws(() => applyMandateMutation(state, OWNER, { action: 'mandate.review', id: record.id, version: record.version, decision: 'checked', reason: 'Вместо А передано Б' }, B.membership, NOW), { code: 'MANDATE_ACCESS' });
  const result = applyMandateMutation(state, OWNER, { action: 'mandate.review', id: record.id, version: record.version, decision: 'returned', reason: 'Исходный доступ утрачен' }, null, NOW);
  assert.equal(result.state.mandates![0].status, 'returned');
  assert.deepEqual(result.state.mandates![0].history.slice(0, record.history.length), before.mandates![0].history);
  assert.deepEqual(result.targetMemberships, []);
});

test('incompatible documented functions stay principal based across two organizations', () => {
  const first = submittedMandate(), second = draft(B, first, { ...mandateInput(B), functionKind: 'auditor' });
  const record = second.mandates!.at(-1)!;
  assert.throws(() => applyMandateMutation(second, B, { action: 'mandate.submit', id: record.id, version: 1 }, B.membership, NOW), { code: 'MANDATE_VALIDATION' });
});

test('work assignment rejects one person as executor and reviewer through A and B', () => {
  const state = applyMutation(fixture(), { action: 'work.create', work: { entityId: 'roof-18', title: 'Осмотр', description: 'Проверка кровли', status: 'planned', priority: 'normal', contractorId: 'org-manager', dueDate: '2026-12-05', plannedAmount: null, actualAmount: 0, source: 'График', serviceId: null } }, OWNER.actor, NOW, { organizationId: null, principalId: OWNER.principalId, isOwner: true });
  const work = state.works.at(-1)!, members = [A.membership!, B.membership!];
  const team = workTeamResponse(state, OWNER, work.id, members, NOW);
  assert.equal(team.participants.find(item => item.id === A.membership!.id)!.canExecute, true);
  assert.equal(team.participants.find(item => item.id === B.membership!.id)!.canReview, true);
  const responsibility: WorkResponsibilityInput = { executorId: A.membership!.id, reviewerId: B.membership!.id, reviewerDeputyId: null, reviewDueDate: '2026-12-06' };
  const assign = (input: WorkResponsibilityInput, roster = members) => applyWorkAssignment(state, OWNER, { action: 'work.assign', id: work.id, version: work.version, responsibility: input, reason: 'Отдельные сотрудники' }, roster, NOW);
  assert.throws(() => assign(responsibility), { code: 'SELF_REVIEW' });
  const otherA = context('review-y-a', 'org-manager', 'person-y'), otherB = context('review-y-b', 'org-lift', 'person-y');
  assert.throws(() => assign({ ...responsibility, reviewerId: otherA.membership!.id, reviewerDeputyId: otherB.membership!.id }, [...members, otherA.membership!, otherB.membership!]), { code: 'REVIEWER_DUPLICATE' });
  assert.equal(assign({ executorId: 'owner', reviewerId: 'owner', reviewerDeputyId: null, reviewDueDate: '2026-12-06' }).state.works.at(-1)!.responsibility!.executorId, 'owner');
});

test('SQL recipient and subject lookups use saved IDs as well as principal and workspace', async t => {
  const db = new SqliteD1(); t.after(() => db.close());
  db.sqlite.prepare('INSERT INTO workspaces(id,owner_id,name,initialized,created_at) VALUES(?,?,?,1,?)').run(SPACE, OWNER.principalId, 'Синтетическая база', NOW);
  const insert = db.sqlite.prepare('INSERT INTO workspace_members(id,workspace_id,principal_id,email,organization_id,role,entity_ids,modules,valid_from,valid_to,revoked_at,version,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)');
  for (const member of [A.membership!, B.membership!]) insert.run(member.id, member.workspaceId, member.principalId, member.email, member.organizationId, member.role, JSON.stringify(member.entityIds), JSON.stringify(member.modules), member.validFrom, member.validTo, member.revokedAt, member.version, member.createdBy);
  const requestState = submit(), request = requestState.requests![0], mandateState = submittedMandate(), mandate = mandateState.mandates![0];
  const mutation: Extract<Mutation, { action: 'mandate.review' }> = { action: 'mandate.review', id: mandate.id, version: mandate.version, decision: 'checked', reason: 'Проверка' };
  assert.equal((await loadRequestApplicantMembership(db, OWNER, request, NOW))!.id, A.membership!.id);
  assert.equal((await loadMandateSubjectMembership(db, OWNER, mandateState, mutation, NOW))!.id, A.membership!.id);
  assert.deepEqual((await loadMandateProjectionMemberships(db, mandateState, OWNER, NOW))!.map(member => member.id), [A.membership!.id]);
  for (const change of ["revoked_at='2026-12-02T10:00:00.000Z'", "revoked_at=NULL,valid_to='2026-12-02T10:00:00.000Z'", "valid_to=NULL,principal_id='another-person'", "principal_id='person-x',workspace_id='other-space'"]) {
    // Disable the FK only for the final corruption/foreign workspace scenario.
    db.sqlite.exec('PRAGMA foreign_keys=OFF');
    db.sqlite.exec(`UPDATE workspace_members SET ${change} WHERE id='identity-x-a'`);
    assert.equal(await loadRequestApplicantMembership(db, OWNER, request, NOW), null, change);
    assert.equal(await loadMandateSubjectMembership(db, OWNER, mandateState, mutation, NOW), null, change);
    assert.deepEqual(await loadMandateProjectionMemberships(db, mandateState, OWNER, NOW), [], change);
  }
});
