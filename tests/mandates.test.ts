import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import type { WorkspaceState, SectionKey } from '../lib/contracts.ts';
import type { WorkspaceMembership, WorkspaceSession } from '../lib/membership-contracts.ts';
import type { MandateInput, MandateMutation, MandateRecord } from '../lib/mandate-contracts.ts';
import { addMandateCalendarMonths, applyMandateMutation, assertMandatesAppendOnly, canReadMandate, mandateCalendarDay, mandateMeta, mandateProjection, mandateTermState, validateStoredMandates } from '../lib/mandates.ts';
import { filterWorkspace } from '../lib/workspace-policy.ts';
import { workspaceWriteGuard } from '../lib/workspace-write-guard.ts';
import { documentBacklinks } from '../lib/document-links.ts';

const NOW = '2026-12-02T10:00:00.000Z', SPACE = 'ws_' + 'a'.repeat(32);
const OWNER: WorkspaceSession = { principalId: 'principal-owner', ownerId: 'principal-owner', actor: 'Владелец', email: 'owner@example.test', workspaceId: SPACE, isOwner: true, membership: null };
const MODULES: SectionKey[] = ['overview', 'documents', 'finance', 'works', 'history'];
function member(name: string, houses = ['building-18', 'building-19'], organizationId = 'org-manager'): WorkspaceSession {
  const membership: WorkspaceMembership = { id: `member-${name}`, workspaceId: SPACE, principalId: `principal-${name}`, email: `${name}@example.test`, organizationId, role: 'manager', entityIds: houses, modules: [...MODULES], validFrom: '2020-01-01T00:00:00.000Z', validTo: null, revokedAt: null, version: 1, createdBy: OWNER.principalId };
  return { ...OWNER, ...{ principalId: membership.principalId, actor: membership.email, email: membership.email, membership, isOwner: false } };
}
const SUBJECT = member('subject'), COLLEAGUE = member('colleague'), OTHER_ORG = member('other-org', ['building-18'], 'org-lift');
const INPUT: MandateInput = { subjectId: SUBJECT.membership!.id, organizationId: 'org-manager', houseIds: ['building-18'], functionKind: 'chair', basisKind: 'meeting', basisDetails: 'Протокол собрания № 17 от 2 декабря 2026 года', basisDate: '2026-12-02', validFrom: '2026-12-02', validTo: '2029-12-02', scope: 'Представление ОСИ по вопросам текущего содержания дома', restrictions: 'В пределах решения собрания и применимых норм', documentIds: ['original-18'], multiHouseBasis: '', delegationBasis: '', actingReason: '', actingCouncilBasis: '', parentPowerEndsOn: null };
function fixture(): WorkspaceState {
  const state = createSeedState();
  state.organizationAssignments = ['org-manager', 'org-lift'].map(organizationId => ({ id: `assignment-${organizationId}`, organizationId, entityIds: ['building-18', 'building-19'], modules: [...MODULES], validFrom: '2020-01-01T00:00:00.000Z', validTo: null, source: 'Синтетическое закрепление', revokedAt: null, version: 1, updatedAt: NOW, createdBy: 'Владелец', updatedBy: 'Владелец' }));
  state.documents.push(...['18', '19'].map(number => ({ id: `original-${number}`, entityId: `building-${number}`, title: 'Разрешённый оригинал', category: 'Протокол', filename: `original-${number}.pdf`, uploadedAt: NOW, validUntil: null, visibility: 'members' as const, source: 'Синтетическая проверка', fileKey: `isolated/original-${number}`, mime: 'application/pdf', size: 70, version: 1, demo: false })));
  return state;
}
const last = (state: WorkspaceState): MandateRecord => state.mandates!.at(-1)!;
function apply(state: WorkspaceState, mutation: MandateMutation, session = SUBJECT, subject: WorkspaceMembership | null = SUBJECT.membership, now = NOW): WorkspaceState {
  const result = applyMandateMutation(state, session, mutation, subject, now); validateStoredMandates(result.state); assertMandatesAppendOnly(state, result.state); return result.state;
}
function draft(input = INPUT, session = SUBJECT, state = fixture()): WorkspaceState { return apply(state, { action: 'mandate.create', version: 0, input, clientSubmissionId: crypto.randomUUID() }, session, input.subjectId === 'owner' ? null : SUBJECT.membership); }
function submit(state = draft(), session = SUBJECT): WorkspaceState { return apply(state, { action: 'mandate.submit', id: last(state).id, version: last(state).version }, session); }
function review(state: WorkspaceState, decision: 'checked' | 'returned' = 'checked', session = OWNER, reason = 'Проверены комплектность, даты и заявленный объём материалов'): WorkspaceState { return apply(state, { action: 'mandate.review', id: last(state).id, version: last(state).version, decision, reason }, session); }
function terminate(state: WorkspaceState, session = OWNER, subject: WorkspaceMembership | null = SUBJECT.membership): WorkspaceState { return apply(state, { action: 'mandate.terminate', id: last(state).id, version: last(state).version, date: '2026-12-02', reason: 'Решение собрания о прекращении № 18', documentIds: [] }, session, subject); }

test('mandates are independent private records and do not modify grants or source documents', () => {
  const before = fixture(), original = structuredClone(before); const after = draft(INPUT, SUBJECT, before);
  assert.deepEqual(before, original); assert.deepEqual(after.organizationAssignments, original.organizationAssignments); assert.deepEqual(after.documents, original.documents);
  assert.equal(last(after).subjectPrincipalId, SUBJECT.principalId); assert.equal(last(after).subjectId, SUBJECT.membership!.id); assert.equal(last(after).status, 'draft');
  const second = draft(INPUT, SUBJECT, after); assert.equal(second.mandates!.length, 2, 'Separate grounds for the same function/person are allowed.');
});

test('draft preserves incomplete grounds but submission requires dates scope originals and required details', () => {
  const state = draft({ ...INPUT, basisDate: '', validFrom: '', validTo: null, basisDetails: '', scope: '', documentIds: [] });
  assert.equal(last(state).basisDetails, ''); assert.throws(() => submit(state), { code: 'MANDATE_VALIDATION' });
  assert.throws(() => submit(draft({ ...INPUT, documentIds: [] })), { code: 'MANDATE_VALIDATION' });
});

test('full return correct resubmit check edit new-round cycle preserves immutable snapshots and decisions', () => {
  let state = submit(); const first = structuredClone(last(state));
  state = review(state, 'returned', OWNER, 'Нужно уточнить предел представительства'); const returned = structuredClone(last(state));
  state = apply(state, { action: 'mandate.update', id: last(state).id, version: last(state).version, input: { ...INPUT, scope: 'Уточнённый объём по пункту 3 протокола' } });
  assert.equal(last(state).status, 'draft'); state = submit(state); state = review(state); const checked = structuredClone(last(state));
  assert.equal(last(state).status, 'checked'); assert.deepEqual(last(state).history.slice(0, returned.history.length), returned.history);
  assert.equal(last(state).history.filter(entry => entry.kind === 'submitted')[1].round, 2); assert.deepEqual(first.history[1].snapshot, INPUT);
  state = apply(state, { action: 'mandate.update', id: last(state).id, version: last(state).version, input: { ...INPUT, scope: 'Новая редакция ограниченного объёма' } });
  assert.equal(last(state).status, 'draft', 'Old verification must not apply to changed material.'); assert.deepEqual(last(state).history.slice(0, checked.history.length), checked.history);
  assert.throws(() => review(state), { code: 'CONFLICT' });
});

test('only current subject with every house and owner can read, mutate or receive private information', () => {
  const state = submit(), record = last(state);
  for (const outsider of [COLLEAGUE, OTHER_ORG]) {
    assert.equal(canReadMandate(state, outsider, record, NOW), false); assert.deepEqual(mandateProjection(state, outsider, NOW), []); assert.deepEqual(mandateMeta(state, outsider, NOW).inbox.items, []);
    assert.throws(() => apply(state, { action: 'mandate.update', id: record.id, version: record.version, input: INPUT }, outsider), { code: 'MANDATE_NOT_FOUND' });
  }
  const changed = member('subject', ['building-18'], 'org-lift'), revoked = { ...SUBJECT, membership: { ...SUBJECT.membership!, revokedAt: NOW } }, expired = { ...SUBJECT, membership: { ...SUBJECT.membership!, validTo: NOW } };
  for (const outsider of [changed, revoked, expired]) assert.equal(canReadMandate(state, outsider, record, NOW), false);
  const multi = submit(draft({ ...INPUT, houseIds: ['building-18', 'building-19'], multiHouseBasis: 'Общий фундамент подтверждён заявленным решением', documentIds: ['original-18', 'original-19'] }));
  assert.equal(canReadMandate(multi, member('subject', ['building-18']), last(multi), NOW), false, 'Losing one house hides the whole private multi-house record.');
  assert.equal(mandateProjection(multi, OWNER, NOW).length, 1, 'Owner retains historical oversight.');
});

test('subject identity organization active scope and server membership cannot be forged', () => {
  assert.throws(() => draft(INPUT, COLLEAGUE), { code: 'MANDATE_ACCESS' });
  assert.throws(() => draft({ ...INPUT, organizationId: 'org-lift' }), { code: 'MANDATE_ACCESS' });
  assert.throws(() => applyMandateMutation(fixture(), OWNER, { action: 'mandate.create', version: 0, input: INPUT, clientSubmissionId: crypto.randomUUID() }, { ...SUBJECT.membership!, workspaceId: 'another-space' }, NOW), { code: 'MANDATE_ACCESS' });
  const state = draft(); assert.throws(() => apply(state, { action: 'mandate.update', id: last(state).id, version: 1, input: { ...INPUT, subjectId: COLLEAGUE.membership!.id } }, OWNER), { code: 'MANDATE_VALIDATION' });
});

test('fresh membership returned for atomic save on preparation submission and review', () => {
  const mutation: MandateMutation = { action: 'mandate.create', version: 0, input: INPUT, clientSubmissionId: crypto.randomUUID() };
  const result = applyMandateMutation(fixture(), OWNER, mutation, SUBJECT.membership, NOW); assert.deepEqual(result.targetMemberships, [SUBJECT.membership]);
  const guard = workspaceWriteGuard(fixture(), SPACE, OWNER, NOW, result.targetMemberships); assert.match(guard.sql, /t\.version=\?/); assert.ok(guard.values.includes(SUBJECT.membership!.version));
  const state = submit(result.state), check = applyMandateMutation(state, OWNER, { action: 'mandate.review', id: last(state).id, version: last(state).version, decision: 'checked', reason: 'Проверены материалы' }, SUBJECT.membership, NOW); assert.deepEqual(check.targetMemberships, [SUBJECT.membership]);
  assert.throws(() => applyMandateMutation(state, OWNER, { action: 'mandate.review', id: last(state).id, version: last(state).version, decision: 'checked', reason: 'Попытка после отзыва' }, { ...SUBJECT.membership!, revokedAt: NOW }, NOW), { code: 'MANDATE_ACCESS' });
});

test('independent owner can return submitted materials after revocation organization change or assignment loss while checking stays forbidden', () => {
  const scenarios = [
    { name: 'membership revoked', member: { ...SUBJECT.membership!, revokedAt: NOW }, assignmentRevoked: false },
    { name: 'membership missing', member: null, assignmentRevoked: false },
    { name: 'organization changed', member: { ...SUBJECT.membership!, organizationId: 'org-lift', version: 2 }, assignmentRevoked: false },
    { name: 'organization assignment revoked', member: SUBJECT.membership, assignmentRevoked: true },
  ];
  for (const scenario of scenarios) {
    const state = submit(); if (scenario.assignmentRevoked) state.organizationAssignments![0].revokedAt = NOW;
    const before = structuredClone(state), record = last(state), decision = { action: 'mandate.review' as const, id: record.id, version: record.version, reason: 'Возвращено: актуальная область субъекта больше не соответствует поданным материалам.' };
    const meta = mandateMeta(state, OWNER, NOW, scenario.member ? [scenario.member] : []), rights = meta.permissions[record.id];
    assert.equal(rights.review, true, scenario.name); assert.equal(rights.returnMaterials, true, scenario.name); assert.equal(rights.checkMaterials, false, scenario.name);
    assert.throws(() => applyMandateMutation(state, OWNER, { ...decision, decision: 'checked' }, scenario.member, NOW), { code: 'MANDATE_ACCESS' }, scenario.name);
    assert.deepEqual(state, before, 'Rejected checking must not change the submitted record.');
    const returned = applyMandateMutation(state, OWNER, { ...decision, decision: 'returned' }, scenario.member, NOW);
    assert.deepEqual(returned.targetMemberships, [], 'A negative owner decision does not require a live subject grant.');
    validateStoredMandates(returned.state); assertMandatesAppendOnly(state, returned.state);
    assert.equal(last(returned.state).status, 'returned'); assert.equal(last(returned.state).history.at(-1)!.reason, decision.reason); assert.equal(returned.state.revision, state.revision + 1);
    assert.deepEqual(last(returned.state).history.slice(0, record.history.length), record.history);
    assert.throws(() => applyMandateMutation(returned.state, OWNER, { ...decision, decision: 'returned' }, scenario.member, NOW), { code: 'CONFLICT' });
  }
});

test('positive review capability requires supplied fresh subject rights and documents while return capability remains independent', () => {
  const state = submit(), record = last(state);
  assert.equal(mandateMeta(state, OWNER, NOW).permissions[record.id].checkMaterials, false, 'Unknown fresh rights must not promise that checking will succeed.');
  assert.equal(mandateMeta(state, OWNER, NOW).permissions[record.id].returnMaterials, true);
  assert.equal(mandateMeta(state, OWNER, NOW, [SUBJECT.membership!]).permissions[record.id].checkMaterials, true);
  const noFiles = { ...SUBJECT.membership!, modules: ['overview'] as SectionKey[] };
  const denied = mandateMeta(state, OWNER, NOW, [noFiles]).permissions[record.id]; assert.equal(denied.checkMaterials, false); assert.equal(denied.returnMaterials, true);
  const self = submit(draft({ ...INPUT, subjectId: 'owner' }, OWNER), OWNER);
  assert.equal(mandateMeta(self, OWNER, NOW, [SUBJECT.membership!]).permissions[last(self).id].checkMaterials, false);
  assert.equal(mandateMeta(self, OWNER, NOW, [SUBJECT.membership!]).permissions[last(self).id].returnMaterials, false);
});

test('owner self review and forged reviewer are rejected by server independently of UI', () => {
  const own = draft({ ...INPUT, subjectId: 'owner' }, OWNER), submitted = apply(own, { action: 'mandate.submit', id: last(own).id, version: 1 }, OWNER, null);
  assert.throws(() => review(submitted, 'checked', OWNER), { code: 'MANDATE_ACCESS' }); assert.throws(() => review(submitted, 'returned', OWNER), { code: 'MANDATE_ACCESS' });
  assert.equal(last(submitted).status, 'submitted'); assert.deepEqual(mandateMeta(submitted, OWNER, NOW).selfReviewBlockedIds, [last(submitted).id]);
  const state = submit(), forged = { action: 'mandate.review', id: last(state).id, version: last(state).version, decision: 'checked', reason: 'Подделанный проверяющий', reviewerId: 'someone-else' } as unknown as MandateMutation;
  assert.throws(() => apply(state, forged, OWNER), { code: 'MANDATE_VALIDATION' }); assert.throws(() => review(state, 'checked', SUBJECT), { code: 'MANDATE_ACCESS' });
});

test('competing reviews stale updates duplicate submit and create replay do not overwrite history', () => {
  const initial = fixture(), key = crypto.randomUUID(), create: MandateMutation = { action: 'mandate.create', version: 0, input: INPUT, clientSubmissionId: key };
  const created = apply(initial, create), replay = apply(created, create); assert.equal(replay, created);
  assert.throws(() => apply(created, { ...create, input: { ...INPUT, scope: 'Другой текст' } }), { code: 'MANDATE_SUBMISSION_CONFLICT' });
  const state = submit(created), decision = { action: 'mandate.review' as const, id: last(state).id, version: last(state).version, decision: 'checked' as const, reason: 'Независимо проверены материалы' }, checked = apply(state, decision, OWNER);
  assert.throws(() => apply(checked, decision, OWNER), { code: 'CONFLICT' });
  assert.throws(() => apply(state, { action: 'mandate.submit', id: last(state).id, version: 1 }), { code: 'CONFLICT' });
  assert.throws(() => apply(checked, { action: 'mandate.update', id: last(state).id, version: 1, input: INPUT }), { code: 'CONFLICT' });
  assert.deepEqual(last(checked).history.slice(0, last(state).history.length), last(state).history);
});

test('return and termination require specific explanation and termination preserves checked status separately', () => {
  const state = submit(); assert.throws(() => review(state, 'returned', OWNER, '   '), { code: 'MANDATE_VALIDATION' });
  const checked = review(state); assert.throws(() => apply(checked, { action: 'mandate.terminate', id: last(checked).id, version: last(checked).version, date: '2026-12-02', reason: '', documentIds: [] }, OWNER), { code: 'MANDATE_VALIDATION' });
  const ended = terminate(checked); assert.equal(last(ended).status, 'checked'); assert.equal(mandateTermState(last(ended), NOW), 'terminated');
  assert.deepEqual(last(ended).history.slice(0, last(checked).history.length), last(checked).history);
  assert.throws(() => apply(ended, { action: 'mandate.update', id: last(ended).id, version: last(ended).version, input: INPUT }, OWNER), { code: 'MANDATE_ACCESS' });
});

test('future appointment can be cancelled before start and no longer conflicts with the future auditor period', () => {
  const future = { ...INPUT, validFrom: '2027-01-01', validTo: '2030-01-01' };
  const checked = review(submit(draft(future))); assert.equal(mandateTermState(last(checked), NOW), 'future');
  const ended = terminate(checked); assert.equal(mandateTermState(last(ended), NOW), 'terminated');
  const next = submit(draft({ ...future, functionKind: 'auditor' }, SUBJECT, ended)); assert.equal(last(next).status, 'submitted');
  const blank = draft({ ...INPUT, basisDate: '', validFrom: '', validTo: null, basisDetails: '', scope: '', documentIds: [] });
  assert.equal(mandateTermState(last(terminate(blank)), NOW), 'terminated', 'Owner can retain a cancelled incomplete draft in history.');
});

test('calendar dates and leap/month ends use calendar arithmetic and Kazakhstan calendar day', () => {
  assert.equal(addMandateCalendarMonths('2024-02-29', 12), '2025-02-28'); assert.equal(addMandateCalendarMonths('2024-02-29', 36), '2027-02-28'); assert.equal(addMandateCalendarMonths('2026-08-31', 6), '2027-02-28');
  assert.equal(mandateCalendarDay('2026-12-01T20:00:00Z'), '2026-12-02');
  assert.throws(() => draft({ ...INPUT, basisDate: '2026-02-29' }), { code: 'MANDATE_VALIDATION' });
  const record = last(draft()); assert.equal(mandateTermState(record, '2026-12-01T10:00:00Z'), 'future'); assert.equal(mandateTermState(record, NOW), 'current'); assert.equal(mandateTermState(record, '2030-01-01T10:00:00Z'), 'expired');
  assert.equal(mandateTermState({ ...record, termination: { date: '2026-12-02', reason: 'Прекращено', documentIds: [] } }, NOW), 'terminated');
});

test('power of attorney requires issue date defaults to one year and respects 3 years and parent end', () => {
  const power = { ...INPUT, functionKind: 'representative' as const, basisKind: 'power_of_attorney' as const, basisDate: '2024-02-29', validFrom: '2024-02-29', validTo: null };
  assert.equal(last(submit(draft(power))).validTo, '2025-02-28');
  assert.throws(() => submit(draft({ ...power, basisDate: '' })), { code: 'MANDATE_VALIDATION' });
  assert.throws(() => draft({ ...power, validTo: '2027-03-01' }), { code: 'MANDATE_VALIDATION' });
  assert.throws(() => draft({ ...power, validTo: '2025-02-28', parentPowerEndsOn: '2025-02-27' }), { code: 'MANDATE_VALIDATION' });
  assert.throws(() => submit(draft({ ...power, parentPowerEndsOn: '2024-12-31' })), { code: 'MANDATE_VALIDATION' });
  assert.throws(() => submit(draft({ ...power, validFrom: '2026-01-01' })), { code: 'MANDATE_VALIDATION' }, 'The default one-year period must still end after its declared start.');
});

test('acting chair requires council basis has six calendar month cap and concrete exclusions', () => {
  const input: MandateInput = { ...INPUT, functionKind: 'acting_chair', basisKind: 'council_decision', basisDate: '2026-08-31', validFrom: '2026-08-31', validTo: '2027-02-28', actingReason: 'Невозможность исполнения председателем более 15 календарных дней по указанному решению', actingCouncilBasis: 'Протокол об избрании в совет № 12 и решение совета № 3' };
  const state = submit(draft(input)); assert.equal(last(state).status, 'submitted');
  assert.throws(() => draft({ ...input, validTo: '2027-03-01' }), { code: 'MANDATE_VALIDATION' }); assert.throws(() => submit(draft({ ...input, actingCouncilBasis: '' })), { code: 'MANDATE_VALIDATION' });
  assert.match(mandateMeta(state, SUBJECT, NOW).warnings[last(state).id].join(' '), /регистрация ОСИ/);
});

test('multi-house legal ground and delegated council decision required without inferring title relationships', () => {
  assert.throws(() => submit(draft({ ...INPUT, houseIds: ['building-18', 'building-19'] })), { code: 'MANDATE_VALIDATION' });
  assert.throws(() => submit(draft({ ...INPUT, basisKind: 'council_decision' })), { code: 'MANDATE_VALIDATION' });
  const state = submit(draft({ ...INPUT, basisKind: 'council_decision', delegationBasis: 'Решение собрания № 10 делегирует совету указанное действие' })); assert.equal(last(state).status, 'submitted');
  assert.match(mandateMeta(state, SUBJECT, NOW).warnings[last(state).id].join(' '), /ручной проверки/);
});

test('representative may document independent per-house contracts without asserting that the houses form one OSI', () => {
  const input: MandateInput = { ...INPUT, functionKind: 'representative', basisKind: 'other', houseIds: ['building-18', 'building-19'], documentIds: ['original-18', 'original-19'], basisDetails: 'Договор представительства № 18 для первого дома и договор № 19 для второго дома', multiHouseBasis: 'Отдельные договоры и согласованный объём представительства по каждому дому; объединение домов не заявляется.' };
  const state = submit(draft(input)), guidance = mandateMeta(state, SUBJECT, NOW).warnings[last(state).id].join(' ');
  assert.equal(last(state).status, 'submitted'); assert.match(guidance, /решения или договоры/); assert.match(guidance, /Если заявлено управление несколькими домами одним ОСИ/);
  assert.doesNotMatch(guidance, /требуется объединение|обязательное объединение|должны быть объединены/);
});

test('known overlapping auditor/management functions blocked only in same house/person/period and chair+council allowed', () => {
  const checked = review(submit());
  const auditorDraft = draft({ ...INPUT, functionKind: 'auditor' }, SUBJECT, checked); assert.throws(() => submit(auditorDraft), { code: 'MANDATE_VALIDATION' });
  assert.equal(last(submit(draft({ ...INPUT, functionKind: 'council' }, SUBJECT, checked))).status, 'submitted');
  assert.equal(last(submit(draft({ ...INPUT, functionKind: 'auditor', houseIds: ['building-19'], documentIds: ['original-19'] }, SUBJECT, checked))).status, 'submitted');
  assert.equal(last(submit(draft({ ...INPUT, functionKind: 'auditor', basisDate: '2030-01-01', validFrom: '2030-01-01', validTo: '2033-01-01' }, SUBJECT, checked))).status, 'submitted');
  const ended = terminate(checked); assert.equal(last(submit(draft({ ...INPUT, functionKind: 'auditor' }, SUBJECT, ended))).status, 'submitted', 'Termination applies at the beginning of its date, so the new function can start that day.');
});

test('original document association checks every house actor and subject without trusting arrays', () => {
  assert.throws(() => draft({ ...INPUT, documentIds: ['original-19'] }), { code: 'MANDATE_ACCESS' });
  assert.throws(() => draft({ ...INPUT, documentIds: ['missing'] }), { code: 'MANDATE_ACCESS' });
  const demo = fixture(); demo.documents.find(item => item.id === 'original-18')!.demo = true; assert.throws(() => draft(INPUT, SUBJECT, demo), { code: 'MANDATE_VALIDATION' });
  const denied = fixture(); denied.documents.find(item => item.id === 'original-18')!.visibility = 'staff'; const resident = { ...SUBJECT, membership: { ...SUBJECT.membership!, role: 'resident' as const } };
  assert.throws(() => applyMandateMutation(denied, OWNER, { action: 'mandate.create', version: 0, input: INPUT, clientSubmissionId: crypto.randomUUID() }, resident.membership, NOW), { code: 'MANDATE_ACCESS' });
  assert.throws(() => applyMandateMutation(fixture(), OWNER, { action: 'mandate.create', version: 0, input: { ...INPUT, houseIds: ['building-18', 'building-19'], multiHouseBasis: 'Общий фундамент', documentIds: ['original-19'] }, clientSubmissionId: crypto.randomUUID() }, member('subject', ['building-18']).membership, NOW), { code: 'MANDATE_ACCESS' });
});

test('file permission removal redacts current historical and termination file IDs without rewriting saved history', () => {
  const checked = review(submit()), stored = structuredClone(last(checked)), noDocuments = { ...SUBJECT, membership: { ...SUBJECT.membership!, modules: ['overview'] as SectionKey[] } };
  const projected = mandateProjection(checked, noDocuments, NOW)[0]; assert.deepEqual(projected.documentIds, []); assert.equal(projected.documentsRestricted, true);
  for (const entry of projected.history) if (entry.snapshot) assert.deepEqual(entry.snapshot.documentIds, []);
  assert.deepEqual(last(checked), stored); assert.equal(JSON.stringify(projected).includes('original-18'), false);
  assert.equal(projected.subjectPrincipalId, undefined); assert.equal(projected.createdByPrincipalId, undefined); assert.equal(projected.clientSubmissionId, undefined);
  for (const entry of projected.history) { assert.equal(entry.actorPrincipalId, undefined); assert.equal(entry.actorParticipantId, undefined); }
});

test('shrinking current mandate scope does not disclose older multi-house snapshots or associated decisions after house access is removed', () => {
  const fields = ['basisDetails', 'scope', 'restrictions', 'multiHouseBasis', 'delegationBasis', 'actingReason', 'actingCouncilBasis'] as const;
  const sentinels = fields.map(field => `closed-house-19-private-${field}`), returnedReason = 'closed-house-19-private-returned-reason', checkedReason = 'closed-house-19-private-checked-reason';
  const previousInput: MandateInput = { ...INPUT, functionKind: 'representative', basisKind: 'other', houseIds: ['building-19', 'building-18'], documentIds: ['original-19', 'original-18'] };
  fields.forEach((field, index) => { previousInput[field] = sentinels[index]; });
  let state = submit(draft(previousInput)); state = review(state, 'returned', OWNER, returnedReason); state = submit(state); state = review(state, 'checked', OWNER, checkedReason);
  const oldHistory = structuredClone(last(state).history), currentInput: MandateInput = { ...INPUT, functionKind: 'representative', basisKind: 'other' };
  state = apply(state, { action: 'mandate.update', id: last(state).id, version: last(state).version, input: currentInput });
  const stored = structuredClone(state), reduced = member('subject', ['building-18']), projected = mandateProjection(state, reduced, NOW), record = projected[0];
  assert.equal(projected.length, 1, 'The authorized current record must remain usable.'); assert.deepEqual(record.houseIds, ['building-18']); assert.equal(record.historyRestricted, true);
  for (const entry of record.history.slice(0, oldHistory.length)) {
    assert.equal(entry.historyRestricted, true); assert.equal(entry.snapshot, undefined); assert.equal(entry.reason, ''); assert.equal(entry.documentIds, undefined);
  }
  assert.equal(record.history.at(-1)!.historyRestricted, undefined); assert.deepEqual(record.history.at(-1)!.snapshot?.houseIds, ['building-18']);
  const permitted = filterWorkspace(state, reduced), exported = JSON.stringify({ format: 'qala-atlas-json', scope: 'permitted', state: permitted });
  for (const output of [JSON.stringify(projected), JSON.stringify(permitted.mandates), exported]) {
    for (const hidden of [...sentinels, returnedReason, checkedReason, 'building-19', 'original-19']) assert.equal(output.includes(hidden), false, `Hidden historical content leaked: ${hidden}`);
  }
  const ownerHistory = JSON.stringify(mandateProjection(state, OWNER, NOW));
  for (const visible of [...sentinels, returnedReason, checkedReason, 'building-19', 'original-19']) assert.equal(ownerHistory.includes(visible), true, 'Owner retains complete material history.');
  assert.deepEqual(last(state).history.slice(0, oldHistory.length), oldHistory); assert.deepEqual(state, stored);
  assert.equal(JSON.stringify(mandateProjection(state, SUBJECT, NOW)).includes(returnedReason), true, 'Restoring scope can read the retained history without rewriting it.');
  const ownerNotice = mandateMeta(state, OWNER, NOW).inbox.items.find(item => item.kind === 'submitted')!;
  assert.equal(ownerNotice.entityId, 'building-18', 'The visible link follows the authorized current record.');
  const read = apply(state, { action: 'mandate.inbox.read', id: ownerNotice.id, read: true }, OWNER);
  assert.equal(read.mandateReceipts!.find(item => item.notificationId === ownerNotice.id)!.entityId, 'building-19', 'The private receipt keeps the original event scope.');
  assert.equal(mandateMeta(read, OWNER, NOW).inbox.items.find(item => item.id === ownerNotice.id)!.readAt, NOW);
  assert.equal(JSON.stringify(filterWorkspace(read, reduced)).includes('building-19'), false, 'Private receipt storage cannot reintroduce the old house in the export.');
});

test('personal events read receipts are isolated and disappear immediately after org change', () => {
  const state = submit(), ownerInbox = mandateMeta(state, OWNER, NOW).inbox.items; assert.equal(ownerInbox.length, 1); assert.equal(ownerInbox[0].kind, 'submitted');
  assert.deepEqual(mandateMeta(state, SUBJECT, NOW).inbox.items, []); assert.deepEqual(mandateMeta(state, COLLEAGUE, NOW).inbox.items, []);
  const read = apply(state, { action: 'mandate.inbox.read', id: ownerInbox[0].id, read: true }, OWNER); assert.equal(mandateMeta(read, OWNER, NOW).inbox.unreadCount, 0);
  assert.throws(() => apply(read, { action: 'mandate.inbox.read', id: ownerInbox[0].id, read: true }, COLLEAGUE), { code: 'MANDATE_NOTICE' });
  const returned = review(read, 'returned'), subjectInbox = mandateMeta(returned, SUBJECT, NOW).inbox.items; assert.equal(subjectInbox.length, 1); assert.equal(subjectInbox[0].readAt, null);
  assert.deepEqual(mandateMeta(returned, member('subject', ['building-18'], 'org-lift'), NOW).inbox.items, []);
  assert.equal(mandateMeta(returned, OWNER, NOW).inbox.items.find(item => item.id === ownerInbox[0].id)!.readAt, NOW);
});

test('technical intersection reports fresh access separately and historical owner termination survives revocation', () => {
  const state = review(submit()), record = last(state), noMember = mandateMeta(state, OWNER, NOW, []);
  assert.equal(noMember.technicalAccess[record.id].state, 'unavailable'); assert.deepEqual(noMember.effectiveHouseIds[record.id], []);
  const partial = mandateMeta(state, OWNER, NOW, [{ ...SUBJECT.membership!, entityIds: ['building-19'] }]); assert.deepEqual(partial.effectiveHouseIds[record.id], []);
  const fresh = mandateMeta(state, OWNER, NOW, [SUBJECT.membership!]); assert.deepEqual(fresh.effectiveHouseIds[record.id], ['building-18']); assert.equal(fresh.technicalAccess[record.id].role, 'manager');
  const ended = terminate(state, OWNER, null); assert.equal(last(ended).termination!.reason, 'Решение собрания о прекращении № 18');
});

test('legacy read/projection leaves state shape hash and absent optional arrays unchanged', () => {
  const legacy = fixture(), before = JSON.stringify(legacy); delete legacy.mandates; delete legacy.mandateEvents; delete legacy.mandateReceipts;
  const original = JSON.stringify(legacy); validateStoredMandates(legacy); mandateMeta(legacy, OWNER, NOW); mandateProjection(legacy, OWNER, NOW); const filtered = filterWorkspace(legacy, OWNER);
  assert.equal(JSON.stringify(legacy), original); assert.equal(JSON.stringify(legacy), before); assert.equal(Object.hasOwn(filtered, 'mandates'), false); assert.equal(Object.hasOwn(filtered, 'mandateEvents'), false);
});

test('repository guard rejects altered snapshots decisions deletions and event recipients', () => {
  const previous = review(submit()), changed = structuredClone(previous); changed.mandates![0].history[1].snapshot!.scope = 'Переписано задним числом';
  assert.throws(() => assertMandatesAppendOnly(previous, changed), { code: 'MANDATE_HISTORY' });
  const deletion = { ...previous, mandates: [] }; assert.throws(() => assertMandatesAppendOnly(previous, deletion), { code: 'MANDATE_HISTORY' });
  const event = structuredClone(previous); event.mandateEvents![0].recipientIds.push(COLLEAGUE.membership!.id); assert.throws(() => assertMandatesAppendOnly(previous, event), { code: 'MANDATE_HISTORY' });
  const detached = structuredClone(previous); detached.mandates![0].scope = 'Текущее поле подменено без снимка'; assert.throws(() => validateStoredMandates(detached), { code: 'MANDATE_VALIDATION' });
  const repeated = structuredClone(previous); repeated.mandates![0].history.push({ ...repeated.mandates![0].history.at(-1)!, id: 'forged-history' }); repeated.mandates![0].version++; assert.throws(() => validateStoredMandates(repeated), { code: 'MANDATE_VALIDATION' });
});

test('document backlinks and common projections never reveal a hidden private mandate or its identifiers', () => {
  const state = submit(); state.documents.find(item => item.id === 'original-18')!.linkedRecordIds = [last(state).id];
  const projected = filterWorkspace(state, COLLEAGUE), serial = JSON.stringify(projected); assert.equal(serial.includes(last(state).id), false); assert.equal(serial.includes(INPUT.basisDetails), false); assert.equal(serial.includes(SUBJECT.principalId), false);
  assert.equal(documentBacklinks(projected, 'original-18').some(item => item.id === last(state).id), false);
});
