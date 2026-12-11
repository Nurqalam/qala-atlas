import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import { inspectAccess, validateAccessInspectionRequest } from '../lib/access-inspection.ts';
import type { AccessInspectionGrant, AccessInspectionResult } from '../lib/access-inspection-contracts.ts';
import type { BankStatement, DocumentRecord, OrganizationAssignment, SectionKey, WorkOrder, WorkReport, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceInvitation, WorkspaceMembership } from '../lib/membership-contracts.ts';

const NOW = '2026-12-01T10:00:00.000Z';
const CONTEXT = { workspaceId: 'ws_' + 'a'.repeat(32), ownerId: 'private-owner-identifier' };
const MODULES: SectionKey[] = ['overview', 'technical', 'utilities', 'condition', 'facade', 'finance', 'works', 'documents', 'relations', 'history'];
function member(patch: Partial<WorkspaceMembership> = {}): WorkspaceMembership {
  return { id: 'member-one', workspaceId: CONTEXT.workspaceId, principalId: 'private-principal-one', email: 'one@example.test', organizationId: 'org-manager', role: 'manager', entityIds: ['building-18'], modules: [...MODULES], validFrom: '2026-11-01T00:00:00.000Z', validTo: null, revokedAt: null, version: 3, createdBy: CONTEXT.ownerId, ...patch };
}
function assignment(patch: Partial<OrganizationAssignment> = {}): OrganizationAssignment {
  return { id: 'assignment-one', organizationId: 'org-manager', entityIds: ['building-18'], modules: [...MODULES], validFrom: '2026-11-01T00:00:00.000Z', validTo: null, revokedAt: null, source: 'Договор обслуживания', version: 2, updatedAt: NOW, createdBy: 'Владелец', updatedBy: 'Владелец', ...patch };
}
function fixture(patch: Partial<OrganizationAssignment> = {}): WorkspaceState { return { ...createSeedState(), organizationAssignments: [assignment(patch)] }; }
function grant(patch: Partial<AccessInspectionGrant> = {}): AccessInspectionGrant { return { role: 'manager', organizationId: 'org-manager', entityIds: ['building-18'], modules: [...MODULES], validTo: null, ...patch }; }
function invite(patch: Partial<WorkspaceInvitation> = {}): WorkspaceInvitation {
  return { id: 'invite-one', workspaceId: CONTEXT.workspaceId, email: 'one@example.test', ...grant(), expiresAt: '2026-12-05T10:00:00.000Z', createdAt: '2026-11-29T10:00:00.000Z', acceptedAt: null, revokedAt: null, ...patch };
}
function inspect(state = fixture(), value = member(), entityId: string | null = 'building-18') { return inspectAccess(state, CONTEXT, { kind: 'member', member: value }, entityId, NOW); }
function section(value: AccessInspectionResult, key: SectionKey) { return value.selected!.sections.find(item => item.section === key)!; }

test('inspection keeps issued modules distinct from current organization rights and explains narrowed finance', () => {
  const state = fixture({ modules: ['overview', 'works', 'documents'] });
  const before = structuredClone(state), original = member(), originalCopy = structuredClone(original);
  const result = inspect(state, original);
  assert.equal(result.subject.status, 'restricted');
  assert.equal(result.subject.version, 3);
  assert.equal(result.workspaceRevision, state.revision);
  assert.equal(result.assignment?.version, 2);
  assert.ok(result.configured.modules.includes('finance'));
  assert.ok(!result.effective.modules.includes('finance'));
  assert.equal(section(result, 'works').read.allowed, true);
  assert.equal(section(result, 'finance').read.allowed, false);
  assert.match(section(result, 'finance').read.reasons.join(' '), /исключён из закрепления/);
  assert.deepEqual(state, before);
  assert.deepEqual(original, originalCopy);
});

test('root intersection and nested-house boundary remain the production scope', () => {
  const state = fixture();
  state.entities.find(entity => entity.id === 'building-19')!.parentId = 'building-18';
  const result = inspect(state, member(), 'building-19');
  assert.equal(section(result, 'overview').read.allowed, false);
  assert.ok(!result.effective.objects.some(entity => entity.id === 'building-19'));
  assert.match(section(result, 'overview').read.reasons.join(' '), /границы отдельных домов/);
  const narrower = inspect(fixture({ entityIds: ['roof-18'] }), member(), 'building-18');
  assert.equal(section(narrower, 'overview').read.allowed, false);
  assert.ok(narrower.effective.objects.some(entity => entity.id === 'roof-18'));
  assert.match(section(narrower, 'overview').read.reasons.join(' '), /область организации/);
});

test('revoked, expired and future memberships have no effective objects and distinct reasons', () => {
  for (const [patch, reason] of [
    [{ revokedAt: NOW }, /отозваны/],
    [{ validTo: NOW }, /срок истёк/],
    [{ validFrom: '2026-12-02T00:00:00.000Z' }, /ещё не начался/],
    [{ validFrom: '2026-02-30' }, /некорректно/],
  ] as const) {
    const result = inspect(fixture(), member(patch));
    assert.equal(result.subject.status, 'inactive');
    assert.equal(result.effective.readableEntityCount, 0);
    assert.equal(section(result, 'overview').read.allowed, false);
    assert.match(section(result, 'overview').read.reasons.join(' '), reason);
  }
});

test('organization archive and its revoked, future or expired mandate block inspector results', () => {
  const archived = fixture();
  archived.entities.find(entity => entity.id === 'org-manager')!.status = 'archived';
  assert.match(section(inspect(archived), 'works').read.reasons.join(' '), /Организация находится в архиве/);
  for (const [patch, reason] of [
    [{ revokedAt: NOW }, /Закрепление организации отозвано/],
    [{ validFrom: '2026-12-02T00:00:00.000Z' }, /Закрепление организации: срок ещё/],
    [{ validTo: NOW }, /Закрепление организации: срок истёк/],
  ] as const) {
    const result = inspect(fixture(patch));
    assert.equal(result.effective.readableEntityCount, 0);
    assert.match(section(result, 'works').edit.reasons.join(' '), reason);
  }
});

test('legacy organization without assignment is accurately described without inventing a denial', () => {
  const result = inspect(createSeedState());
  assert.equal(section(result, 'overview').read.allowed, true);
  assert.equal(result.assignment, null);
  assert.match(result.subject.notes.join(' '), /прежний доступ/);
});

test('foreign-authored card remains readable but cannot be modified or accepted', () => {
  const state = fixture();
  state.entities.find(entity => entity.id === 'roof-18')!.createdByOrganizationId = 'org-lift';
  const result = inspect(state, member(), 'roof-18');
  assert.equal(result.subject.status, 'restricted');
  assert.equal(section(result, 'works').read.allowed, true);
  assert.equal(section(result, 'works').edit.allowed, false);
  assert.equal(section(result, 'works').accept?.allowed, false);
  assert.match(section(result, 'works').edit.reasons.join(' '), /создана другой организацией/);
});

test('role restrictions and object visibility explain separate read/edit denials', () => {
  const state = fixture();
  state.entities.find(entity => entity.id === 'building-18')!.visibility = 'staff';
  const resident = inspect(state, member({ role: 'resident' }));
  assert.match(section(resident, 'overview').read.reasons.join(' '), /видимости объекта/);
  assert.match(section(resident, 'overview').edit.reasons.join(' '), /только чтение/);
  const worker = inspect(state, member({ role: 'lift' }));
  assert.equal(section(worker, 'works').edit.allowed, true);
  assert.equal(section(worker, 'works').accept?.allowed, false);
  assert.match(section(worker, 'finance').read.reasons.join(' '), /Роль участника/);
});

test('pending invitation is a forecast, while used/revoked/expired invitations grant no calculated access', () => {
  const state = fixture();
  const value = inspectAccess(state, CONTEXT, { kind: 'invitation', invitation: invite() }, 'building-18', NOW);
  assert.equal(value.subject.version, null);
  assert.equal(section(value, 'works').read.allowed, true);
  assert.match(value.subject.notes.join(' '), /До принятия.*не предоставляет доступ/);
  for (const [patch, reason] of [
    [{ acceptedAt: NOW }, /уже принято/], [{ revokedAt: NOW }, /Приглашение отозвано/],
    [{ expiresAt: NOW }, /Приглашение: срок истёк/], [{ validTo: NOW }, /Полномочия участника: срок истёк/],
    [{ createdAt: '2026-12-02T00:00:00.000Z' }, /Приглашение: срок ещё не начался/],
  ] as const) {
    const result = inspectAccess(state, CONTEXT, { kind: 'invitation', invitation: invite(patch) }, 'building-18', NOW);
    assert.equal(result.effective.readableEntityCount, 0);
    assert.match(section(result, 'overview').read.reasons.join(' '), reason);
  }
});

test('draft validates shape without requiring active organization or future expiry and never exposes a fabricated identity', () => {
  const state = fixture({ modules: ['overview'] });
  const request = validateAccessInspectionRequest(state, { subject: { kind: 'draft', grant: grant({ validTo: '2026-11-01T00:00:00Z' }) }, entityId: 'building-18' });
  assert.equal(request.subject.kind, 'draft');
  if (request.subject.kind !== 'draft') throw new Error('Expected draft');
  const result = inspectAccess(state, CONTEXT, request.subject, request.entityId, NOW);
  assert.equal(result.effective.readableEntityCount, 0);
  assert.equal(result.subject.id, null);
  assert.match(section(result, 'overview').read.reasons.join(' '), /срок истёк/);
  assert.doesNotMatch(section(result, 'overview').read.reasons.join(' '), /некорректно/);
  assert.match(result.subject.notes.join(' '), /Права не сохранены/);
  assert.doesNotMatch(JSON.stringify(result), /__inspection_|private-owner|principalId|createdBy/);
});

test('strict inspection input rejects unknown fields, supplied membership, invalid dates and oversized or duplicate scope', () => {
  const state = fixture();
  const valid = { subject: { kind: 'draft', grant: grant() }, entityId: 'building-18' };
  const cases: unknown[] = [null, [], {}, { ...valid, now: NOW }, { ...valid, entityId: 'missing' },
    { ...valid, subject: { kind: 'member', id: 'member-one', grant: grant() } },
    { ...valid, subject: { kind: 'owner', id: 'owner' } },
    { ...valid, subject: { kind: 'draft', id: 'member-one', grant: grant() } },
    ...[{ role: 'owner' }, { organizationId: 'missing' }, { organizationId: undefined }, { validTo: '2026-02-30' }, { validTo: undefined }, { entityIds: ['building-18', 'building-18'] }, { entityIds: [] }, { entityIds: Array(101).fill('building-18') }, { entityIds: ['missing'] }, { modules: ['overview', 'overview'] }, { modules: ['unknown'] }, { modules: [] }, { email: 'hidden@example.test' }].map(patch => ({ ...valid, subject: { kind: 'draft', grant: { ...grant(), ...patch } } })),
  ];
  for (const value of cases) assert.throws(() => validateAccessInspectionRequest(state, value), { status: 422 });
  assert.deepEqual(validateAccessInspectionRequest(state, { subject: { kind: 'member', id: 'member-one' }, entityId: null }), { subject: { kind: 'member', id: 'member-one' }, entityId: null });
});

test('foreign-workspace subjects and unknown selected objects are rejected', () => {
  assert.throws(() => inspect(fixture(), member({ workspaceId: 'another' })), { status: 404 });
  assert.throws(() => inspectAccess(fixture(), CONTEXT, { kind: 'invitation', invitation: invite({ workspaceId: 'another' }) }, null, NOW), { status: 404 });
  assert.throws(() => inspect(fixture(), member(), 'missing'), { status: 404 });
  assert.equal(inspect(fixture(), member(), null).selected, null);
});

function teamFixture(): WorkspaceState {
  const state = fixture();
  state.entities.push({ ...state.entities.find(entity => entity.id === 'roof-18')!, id: 'inspection-service', typeId: 'hop_service_plan', name: 'Проверка кровли', parentId: 'building-18' });
  const work: WorkOrder = { id: 'inspection-work', entityId: 'building-18', title: 'Задание с независимой приёмкой', description: 'PRIVATE_WORK_CONTENT', status: 'acceptance', priority: 'normal', contractorId: 'org-manager', dueDate: '2026-12-03', plannedAmount: 987654321, actualAmount: 987654321, acceptedAt: null, source: 'Договор', version: 4, serviceId: 'inspection-service', responsibility: { executorId: 'member-one', reviewerId: 'member-two', reviewerDeputyId: null, reviewDueDate: '2026-12-03', executorLabel: 'Исполнитель', reviewerLabel: 'Проверяющий', reviewerDeputyLabel: null, updatedAt: NOW, updatedBy: 'owner', reason: 'Назначение' } };
  const report: WorkReport = { id: 'inspection-report', workId: work.id, entityId: work.entityId, serviceId: 'inspection-service', status: 'submitted', version: 2, createdAt: NOW, updatedAt: NOW, createdBy: 'Исполнитель', createdByPrincipalId: 'private-principal-one', createdByOrganizationId: 'org-manager', submittedAt: NOW, acceptedAt: null, periodFrom: '2026-11-01', periodTo: '2026-11-30', performedAt: '2026-11-30', summary: 'PRIVATE_REPORT_CONTENT', result: 'Выполнено', quantity: null, unit: '', documentIds: [], rounds: [{ number: 1, version: 1, submittedAt: NOW, submittedBy: 'Исполнитель', submittedByPrincipalId: 'private-principal-one', snapshot: { periodFrom: '2026-11-01', periodTo: '2026-11-30', performedAt: '2026-11-30', summary: 'PRIVATE_REPORT_CONTENT', result: 'Выполнено', quantity: null, unit: '', documentIds: [] }, decision: null, comment: '', reviewedAt: null, reviewedBy: null, reviewedByPrincipalId: null, acceptanceDocumentId: null }] };
  state.works = [work]; state.workReports = [report]; return state;
}

test('generic acceptance permission is distinct from assigned reviewer and self-report restrictions', () => {
  const state = teamFixture();
  const author = inspect(state);
  assert.equal(section(author, 'works').accept?.allowed, true);
  assert.equal(author.selected!.works[0].actions.review.allowed, false);
  assert.match(author.selected!.works[0].actions.review.reasons.join(' '), /собственный результат/);
  const reviewer = inspect(state, member({ id: 'member-two', principalId: 'private-principal-two' }));
  assert.equal(reviewer.selected!.works[0].actions.review.allowed, true);
  assert.deepEqual(reviewer.selected!.works[0].actions.review.reasons, []);
  const colleague = inspect(state, member({ id: 'member-three', principalId: 'private-principal-three' }));
  assert.equal(colleague.selected!.works[0].actions.review.allowed, false);
  assert.match(colleague.selected!.works[0].actions.review.reasons.join(' '), /не назначен проверяющим/);
});

test('unaccepted draft and invitation cannot assert personal assignments or independent review', () => {
  for (const source of [{ kind: 'draft', grant: grant() }, { kind: 'invitation', invitation: invite() }] as const) {
    const result = inspectAccess(teamFixture(), CONTEXT, source, 'building-18', NOW);
    assert.equal(result.selected!.works[0].actions.review.allowed, false);
    assert.match(result.selected!.works[0].actions.review.reasons.join(' '), /после принятия/);
    assert.equal(result.selected!.works[0].actions.documentUpload.allowed, false);
  }
});

test('work inspection explains incomplete evidence and never copies work costs or report contents', () => {
  const state = teamFixture(); state.workReports![0].documentIds = ['missing-evidence'];
  const result = inspect(state, member({ id: 'member-two', principalId: 'private-principal-two' }));
  assert.equal(result.selected!.works[0].actions.review.allowed, false);
  assert.match(result.selected!.works[0].actions.review.reasons.join(' '), /Не все документы/);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_REPORT_CONTENT|PRIVATE_WORK_CONTENT|987654321|private-principal|private-owner/);
});

function bankFixture(): WorkspaceState {
  const state = fixture();
  const document: DocumentRecord = { id: 'bank-original', entityId: 'building-18', title: 'Оригинал банка', category: 'Банковская выписка', filename: 'PRIVATE_FILENAME.csv', uploadedAt: NOW, validUntil: null, visibility: 'staff', source: 'Банк', fileKey: 'PRIVATE_FILE_KEY', mime: 'text/csv', size: 800, version: 1, bankStatementId: 'bank-statement' };
  const statement: BankStatement = { id: 'bank-statement', entityId: 'building-18', fund: 'current', accountLabel: 'PRIVATE_ACCOUNT_NUMBER', periodFrom: '2026-11-01', periodTo: '2026-11-30', openingBalanceMinor: 987654321, closingBalanceMinor: 987654321, overlapReason: '', currency: 'KZT', version: 1, status: 'open', sourceDocumentId: document.id, sourceDocumentVersion: 1, sourceFileName: document.filename, sourceSize: document.size, sourceSha256: 'a'.repeat(64), normalizedRowsSha256: 'b'.repeat(64), sourceMapping: { date: 0, amount: 1, reference: 2, description: 3 }, sourceDelimiter: ';', sourceEncoding: 'utf-8', overlapStatementIds: [], lines: [], createdAt: NOW, createdBy: 'PRIVATE_CREATOR', updatedAt: NOW };
  state.documents = [document]; state.bankStatements = [statement]; return state;
}

test('bank original depends on full-house financial scope and produces metadata without financial contents', () => {
  const state = bankFixture();
  const full = inspect(state);
  assert.equal(full.selected!.documents[0].read.allowed, true);
  assert.equal(full.selected!.bankStatements[0].read.allowed, true);
  assert.equal(full.selected!.bankStatements[0].edit.allowed, true);
  assert.doesNotMatch(JSON.stringify(full), /PRIVATE_FILE|PRIVATE_ACCOUNT|PRIVATE_CREATOR|987654321|sourceSha256|sourceMapping/);
  const narrowed = inspect(state, member({ modules: ['overview', 'documents'] }));
  assert.equal(narrowed.selected!.documents[0].read.allowed, false);
  assert.equal(narrowed.selected!.bankStatements[0].read.allowed, false);
  assert.match(narrowed.selected!.documents[0].read.reasons.join(' '), /финансам всего дома/);
  assert.match(full.subject.notes.join(' '), /не подтверждает наличие его файла/);
});

test('bank linkage corruption and archived target prevent misleading original/edit permission', () => {
  const state = bankFixture(); state.documents[0].visibility = 'members';
  const invalid = inspect(state);
  assert.equal(invalid.selected!.bankStatements[0].read.allowed, false);
  assert.match(invalid.selected!.documents[0].read.reasons.join(' '), /Связь оригинала/);
  state.documents[0].visibility = 'staff'; state.entities.find(entity => entity.id === 'building-18')!.status = 'archived';
  const archived = inspect(state);
  assert.equal(archived.selected!.bankStatements[0].read.allowed, true);
  assert.equal(archived.selected!.bankStatements[0].edit.allowed, false);
  assert.match(archived.selected!.bankStatements[0].edit.reasons.join(' '), /архиве/);
});
