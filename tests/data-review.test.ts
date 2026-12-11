import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import { applyMutation } from '../lib/domain.ts';
import { applyDataReviewMutation, canCreateDataReview, dataReviewMeta } from '../lib/data-review.ts';
import { createDataReviewIndex, dataReviewEvidenceDocuments, dataReviewFreshness, dataReviewSections, latestDataReview, maxDataReviewDate } from '../lib/data-review-status.ts';
import { assertDataReviewsAppendOnly, validateDataReviewInput, validateStoredDataReviews } from '../lib/data-review-validation.ts';
import { filterWorkspace, workspacePermissions } from '../lib/workspace-policy.ts';
import { buildRecordExport, createExportRecordIndex, recordExportCsv } from '../lib/record-export.ts';
import { documentBacklinks, documentsForRecord, mediaRecordReferences } from '../lib/document-links.ts';
import type { DataReviewInput, DataReviewMutation } from '../lib/data-review-contracts.ts';
import type { DocumentRecord, SectionKey, ViewRole, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';

const NOW = '2026-12-01T10:00:00.000Z';
const WORKSPACE = 'ws_' + 'd'.repeat(32);
const ASSET = 'review-test-asset', SECRET = 'review-test-hidden-asset', OTHER = 'review-test-other-house-asset';
const MODULES: SectionKey[] = ['overview', 'technical', 'utilities', 'condition', 'facade', 'finance', 'works', 'documents', 'relations', 'history'];
const OWNER: WorkspaceSession = { principalId: 'PRIVATE_OWNER_PRINCIPAL', ownerId: 'PRIVATE_OWNER_PRINCIPAL', email: 'owner@qala.test', actor: 'Владелец', workspaceId: WORKSPACE, isOwner: true, membership: null };

function member(name: string, role: ViewRole = 'manager', modules = MODULES): WorkspaceSession {
  const principalId = 'PRIVATE_PRINCIPAL_' + name;
  return { ...OWNER, principalId, email: name + '@qala.test', actor: 'Проверяющий ' + name, isOwner: false,
    membership: { id: 'review-member-' + name, workspaceId: WORKSPACE, principalId, email: name + '@qala.test', organizationId: 'org-manager', role,
      entityIds: ['building-18'], modules: [...modules], validFrom: '2020-01-01T00:00:00Z', validTo: '2099-01-01T00:00:00Z', revokedAt: null, version: 1, createdBy: OWNER.principalId } };
}
const MANAGER = member('manager'), RESIDENT = member('resident', 'resident');

function document(id: string, entityId = ASSET, visibility: DocumentRecord['visibility'] = 'members'): DocumentRecord {
  return { id, entityId, title: 'Документ ' + id, category: 'Акт проверки', filename: id + '.pdf', uploadedAt: NOW, validUntil: null,
    visibility, source: 'Загруженный акт', fileKey: 'PRIVATE_STORAGE/' + id, mime: 'application/pdf', size: 100, version: 1 };
}
function fixture(): WorkspaceState {
  const state = createSeedState();
  state.types.push({ id: 'review_asset', label: 'Проверяемая карточка', plural: 'Карточки', icon: 'Box', color: '#111111', builtIn: false, version: 1,
    fields: [
      { key: 'count', label: 'Количество', type: 'number', section: 'overview' },
      { key: 'flag', label: 'Признак', type: 'boolean', section: 'overview' },
      { key: 'missing', label: 'Неизвестное значение', type: 'text', section: 'overview' },
      { key: 'capacity', label: 'Мощность', type: 'number', section: 'technical', unit: 'кВт' },
      { key: 'providerOrganizationId', label: 'Связанный объект', type: 'text', section: 'technical' },
      { key: 'amount', label: 'Сумма в карточке', type: 'number', section: 'finance' },
    ] });
  for (const [id, parentId, visibility] of [[ASSET, 'building-18', 'public'], [SECRET, 'building-18', 'staff'], [OTHER, 'building-19', 'public']] as const) state.entities.push({
    id, typeId: 'review_asset', name: id, parentId, description: 'Исходное описание', address: 'Учебный адрес', status: 'active', visibility,
    source: 'Ввод сведений', verified: false, version: 3, updatedAt: '2026-11-30T20:00:00.000Z',
    data: { count: 0, flag: false, capacity: 12, providerOrganizationId: null, amount: 150 },
  });
  state.organizationAssignments = [{ id: 'review-assignment', organizationId: 'org-manager', entityIds: ['building-18'], modules: [...MODULES], validFrom: '2020-01-01T00:00:00Z', validTo: '2099-01-01T00:00:00Z',
    source: 'Договор', revokedAt: null, version: 1, updatedAt: NOW, createdBy: 'Владелец', updatedBy: 'Владелец' }];
  state.documents = [document('review-public-evidence'), document('review-private-evidence', ASSET, 'staff'), document('review-sibling-evidence', 'building-18'), document('review-other-evidence', OTHER)];
  state.dataReviews = [];
  return state;
}
function input(patch: Partial<DataReviewInput> = {}): DataReviewInput {
  return { entityId: ASSET, section: 'overview', status: 'confirmed', source: 'Сопоставлено с актом', checkedOn: '2026-12-01', nextReviewOn: null, note: '', documentIds: [], ...patch };
}
function create(state: WorkspaceState, patch: Partial<DataReviewInput> = {}, session = OWNER, now = NOW): WorkspaceState {
  const value = input(patch);
  return applyDataReviewMutation(state, session, { action: 'data-review.create', entityVersion: state.entities.find(entity => entity.id === value.entityId)?.version || 1, input: value }, now);
}
const last = (state: WorkspaceState) => state.dataReviews!.at(-1)!;

test('a review appends an immutable server snapshot and audit without verifying or changing the entity', () => {
  const before = fixture(), original = structuredClone(before);
  const next = create(before, { documentIds: ['review-public-evidence'] }, MANAGER);
  const review = last(next);
  assert.deepEqual(before, original);
  assert.equal(next.entities, before.entities);
  assert.equal(next.revision, before.revision + 1);
  assert.equal(review.reviewedEntityVersion, 3);
  assert.equal(review.version, 1);
  assert.equal(review.createdBy, MANAGER.actor);
  assert.equal(review.createdAt, NOW);
  assert.ok(review.id.startsWith('data-review-'));
  assert.deepEqual(review.fields.map(field => [field.key, field.value]), [
    ['entity.name', ASSET], ['entity.address', 'Учебный адрес'], ['entity.description', 'Исходное описание'], ['entity.status', 'active'], ['entity.source', 'Ввод сведений'],
    ['data.count', 0], ['data.flag', false], ['data.missing', null],
  ]);
  assert.equal(next.entities.find(entity => entity.id === ASSET)!.verified, false);
  assert.equal(next.audit.at(-1)!.action, 'data-review.create');
  assert.equal((next.audit.at(-1)!.current as { id: string }).id, review.id);
  assert.equal(JSON.stringify(review).includes(MANAGER.principalId), false);
  validateStoredDataReviews(next);
  assertDataReviewsAppendOnly(before, next);
});

test('section snapshots exclude unrelated fields and operational collections', () => {
  const state = create(fixture(), { section: 'finance' });
  assert.deepEqual(last(state).fields, [{ key: 'data.amount', label: 'Сумма в карточке', value: 150 }]);
  assert.deepEqual(dataReviewSections(state, ASSET), ['overview', 'technical', 'finance']);
  assert.deepEqual(dataReviewSections(state, 'missing'), []);
  assert.equal(canCreateDataReview(state, OWNER, ASSET, 'works', NOW), false);
  assert.throws(() => create(state, { section: 'works' }), { status: 403 });
  assert.equal(dataReviewFreshness(state, ASSET, 'overview', NOW).status, 'no_review');
  assert.equal(dataReviewFreshness(state, 'building-18', 'finance', NOW).status, 'no_review');
  assert.equal(state.ledger.length, fixture().ledger.length);
});

test('only the current section editor can create a review; revoked, expired and cross-scope grants fail closed', () => {
  const state = fixture();
  const technical = member('technical', 'manager', ['technical', 'history']);
  assert.equal(canCreateDataReview(state, technical, ASSET, 'technical', NOW), true);
  assert.equal(create(state, { section: 'technical' }, technical).dataReviews!.length, 1);
  for (const session of [RESIDENT, member('public', 'public'), member('overview', 'manager', ['overview']),
    { ...MANAGER, membership: { ...MANAGER.membership!, revokedAt: NOW } },
    { ...MANAGER, membership: { ...MANAGER.membership!, validTo: NOW } },
    { ...MANAGER, membership: { ...MANAGER.membership!, workspaceId: 'ws_' + 'a'.repeat(32) } }]) {
    assert.throws(() => create(state, { section: 'technical' }, session), { status: 403 });
  }
  assert.throws(() => create(state, { entityId: OTHER }, MANAGER), { status: 403 });
  const revoked = structuredClone(state); revoked.organizationAssignments![0].revokedAt = NOW;
  assert.throws(() => create(revoked, {}, MANAGER), { status: 403 });
  const archived = structuredClone(state); archived.entities.find(entity => entity.id === ASSET)!.status = 'archived';
  assert.throws(() => create(archived), { status: 403 });
  const foreignAuthor = structuredClone(state); foreignAuthor.entities.find(entity => entity.id === ASSET)!.createdByOrganizationId = 'org-lift';
  assert.throws(() => create(foreignAuthor, {}, MANAGER), { status: 403 });
  assert.deepEqual(dataReviewMeta(state, RESIDENT, NOW).createSections, {});
  assert.deepEqual(dataReviewMeta(state, technical, NOW).createSections[ASSET], ['technical']);
  const permissions = workspacePermissions(state, MANAGER);
  assert.deepEqual(dataReviewMeta(state, MANAGER, NOW, permissions), dataReviewMeta(state, MANAGER, NOW));
});

test('actual entity mutation invalidates prior reviews, retains snapshots, and a stale submission cannot silently rebase', () => {
  const first = create(fixture());
  const saved = structuredClone(last(first)), entity = first.entities.find(item => item.id === ASSET)!;
  const updated = applyMutation(first, { action: 'entity.update', id: ASSET, version: entity.version, patch: { description: 'Изменённое описание' } }, OWNER.actor, NOW);
  assert.equal(dataReviewFreshness(updated, ASSET, 'overview', NOW).status, 'changed');
  assert.equal(buildRecordExport(filterWorkspace(updated, OWNER), saved.id, { workspaceId: WORKSPACE, exportedAt: NOW }).root.data.freshnessStatus, 'changed');
  assert.deepEqual(updated.dataReviews![0], saved);
  const original = structuredClone(updated);
  assert.throws(() => applyDataReviewMutation(updated, OWNER, { action: 'data-review.create', entityVersion: entity.version, input: input() }, NOW), { status: 409, code: 'CONFLICT' });
  assert.deepEqual(updated, original);
  const second = create(updated, { note: 'Проверена новая версия' }, OWNER, '2026-12-01T10:01:00.000Z');
  assert.deepEqual(second.dataReviews![0], saved);
  assert.equal(second.dataReviews!.length, 2);
  assert.equal(last(second).reviewedEntityVersion, 4);
  assert.equal(last(second).fields.find(field => field.key === 'entity.description')!.value, 'Изменённое описание');
  assert.equal(dataReviewFreshness(second, ASSET, 'overview', NOW).status, 'confirmed');
  const correction = create(second, { status: 'unavailable', note: 'Перепроверка не удалась' }, OWNER, '2026-12-01T10:02:00.000Z');
  const oldExport = buildRecordExport(filterWorkspace(correction, OWNER), last(second).id, { workspaceId: WORKSPACE, exportedAt: NOW });
  assert.equal(oldExport.root.data.freshnessStatus, 'superseded');
  assert.equal(oldExport.root.data.status, 'confirmed');
  assert.equal(oldExport.root.data.isLatestReview, false);
  assert.equal(oldExport.root.data.supersededBy, last(correction).id);
  assert.ok(oldExport.root.links.some(link => link.id === last(correction).id && link.relationship === 'supersededBy'));
  const currentExport = buildRecordExport(filterWorkspace(correction, OWNER), last(correction).id, { workspaceId: WORKSPACE, exportedAt: NOW });
  assert.equal(currentExport.root.data.freshnessStatus, 'unavailable');
  assert.equal(currentExport.root.data.isLatestReview, true);
  assert.equal(currentExport.root.data.supersededBy, null);
});

test('future dates and confirmation predating the current version use the Aktau day, not UTC', () => {
  const state = fixture();
  assert.throws(() => create(state, { checkedOn: '2026-11-30' }), { status: 422, code: 'DATA_REVIEW_BEFORE_CHANGE' });
  assert.throws(() => create(state, { checkedOn: '2026-12-02' }, OWNER, '2026-12-01T18:59:59.000Z'), { status: 422, code: 'DATA_REVIEW_FUTURE' });
  assert.equal(last(create(state, { checkedOn: '2026-12-02' }, OWNER, '2026-12-01T19:00:00.000Z')).checkedOn, '2026-12-02');
  assert.equal(last(create(state, { checkedOn: '2026-11-30', status: 'needs_update', note: 'Наблюдение до изменения карточки' })).status, 'needs_update');
  for (const checkedOn of ['2026-02-29', '2026-13-01', '2026-12', '2026-12-01T00:00:00Z', '1899-12-31']) assert.throws(() => create(state, { checkedOn }), { status: 422 });
  for (const nextReviewOn of ['2026-12-01', '2026-11-30', '2031-12-02', '', '2031-02-29']) assert.throws(() => create(state, { nextReviewOn }), { status: 422 });
  assert.equal(last(create(state, { nextReviewOn: '2031-12-01' })).nextReviewOn, '2031-12-01');
  assert.equal(maxDataReviewDate('2028-02-29'), '2033-02-28');
});

test('due-soon includes seven days and the entire deadline day; changed and negative findings take precedence', () => {
  const state = create(fixture(), { nextReviewOn: '2026-12-10' });
  for (const [now, status, daysRemaining] of [
    ['2026-12-02', 'confirmed', 8], ['2026-12-03', 'due_soon', 7], ['2026-12-10T18:59:59.000Z', 'due_soon', 0], ['2026-12-10T19:00:00.000Z', 'overdue', -1],
  ] as const) assert.deepEqual({ ...dataReviewFreshness(state, ASSET, 'overview', now), review: null }, { status, daysRemaining, review: null });
  const changed = structuredClone(state); changed.entities.find(entity => entity.id === ASSET)!.version++;
  assert.equal(dataReviewFreshness(changed, ASSET, 'overview', '2026-12-11').status, 'changed');
  for (const status of ['needs_update', 'unavailable'] as const) {
    const next = create(state, { status, note: 'Требуется уточнение', nextReviewOn: '2026-12-02' }, OWNER, '2026-12-01T10:01:00.000Z');
    assert.equal(dataReviewFreshness(next, ASSET, 'overview', '2026-12-11').status, status);
  }
});

test('neither a file upload nor date-like entity fields automatically confirms a review', () => {
  const state = fixture(); state.documents.push(document('new-upload'));
  assert.equal(dataReviewFreshness(state, ASSET, 'overview', NOW).status, 'no_review');
  const reviewed = create(state);
  const afterUpload = { ...reviewed, revision: reviewed.revision + 1, documents: [...reviewed.documents, document('newer-upload')] };
  assert.equal(dataReviewFreshness(afterUpload, ASSET, 'overview', NOW).review!.id, last(reviewed).id);
  const afterEdit = applyMutation(afterUpload, { action: 'entity.update', id: ASSET, version: 3, patch: { source: 'Источник обновлён 2026-12-01' } }, OWNER.actor, NOW);
  assert.equal(dataReviewFreshness(afterEdit, ASSET, 'overview', NOW).status, 'changed');
});

test('evidence requires a readable uploaded document tied to the exact entity or an explicit entity link', () => {
  const state = fixture();
  state.documents.push({ ...document('linked-common', OTHER), linkedRecordIds: [ASSET] });
  assert.equal(last(create(state, { documentIds: ['linked-common'] })).documentIds[0], 'linked-common');
  assert.throws(() => create(state, { documentIds: ['linked-common'] }, MANAGER), { status: 403, code: 'DATA_REVIEW_DOCUMENT_ACCESS' });
  assert.throws(() => create(state, { documentIds: ['review-sibling-evidence'] }), { status: 422, code: 'DATA_REVIEW_DOCUMENT_SCOPE' });
  assert.throws(() => create(state, { documentIds: ['review-other-evidence'] }), { status: 422, code: 'DATA_REVIEW_DOCUMENT_SCOPE' });
  for (const patch of [{ fileKey: null }, { demo: true }, { size: 0 }]) {
    const next = structuredClone(state); Object.assign(next.documents[0], patch);
    assert.throws(() => create(next, { documentIds: [next.documents[0].id] }), { status: 422, code: 'DATA_REVIEW_ORIGINAL' });
  }
  assert.throws(() => create(state, { documentIds: ['does-not-exist'] }), { status: 403 });
  assert.throws(() => create(state, { documentIds: ['review-public-evidence', 'review-public-evidence'] }), { status: 422 });
  assert.deepEqual(dataReviewEvidenceDocuments(filterWorkspace(state, MANAGER), ASSET).map(item => item.id), ['review-public-evidence', 'review-private-evidence']);
  assert.deepEqual(dataReviewEvidenceDocuments(filterWorkspace(state, OWNER), ASSET).map(item => item.id), ['review-public-evidence', 'review-private-evidence', 'linked-common']);
  assert.deepEqual(dataReviewEvidenceDocuments(state, 'missing'), []);
});

test('payload cannot inject identities, snapshots, versions or unchecked fields and failures preserve state', () => {
  const state = fixture(), original = structuredClone(state);
  const mutation: DataReviewMutation = { action: 'data-review.create', entityVersion: 3, input: input() };
  for (const payload of [
    { ...mutation, createdBy: 'forged' }, { ...mutation, action: 'data-review.update' }, { ...mutation, entityVersion: '3' },
    { ...mutation, input: { ...mutation.input, fields: [] } }, { ...mutation, input: { ...mutation.input, reviewedEntityVersion: 100 } },
    { ...mutation, input: { ...mutation.input, status: { toString: 'confirmed' } } },
    { ...mutation, input: { ...mutation.input, source: '   ' } }, { ...mutation, input: { ...mutation.input, source: 'x'.repeat(1501) } },
    { ...mutation, input: { ...mutation.input, status: 'unavailable', note: '' } },
    { ...mutation, input: { ...mutation.input, note: 'x'.repeat(4001) } }, { ...mutation, input: { ...mutation.input, note: 'a\u0000b' } },
  ]) assert.throws(() => applyDataReviewMutation(state, OWNER, payload as DataReviewMutation, NOW), { status: 422 });
  assert.deepEqual(state, original);
  assert.equal(validateDataReviewInput(input({ source: '  Источник  ' })).source, 'Источник');
});

test('section or entity access revocation removes reviews, snapshots, notes, audit IDs and backlinks from every export', () => {
  const state = create(fixture(), { section: 'technical', source: 'PRIVATE_TECH_SOURCE', note: 'PRIVATE_TECH_NOTE', documentIds: ['review-public-evidence'] });
  const secretReview = last(create(state, { entityId: SECRET, source: 'PRIVATE_CHILD_SOURCE' })); state.dataReviews!.push(secretReview);
  const technicalId = state.dataReviews![0].id;
  state.documents[0].linkedRecordIds = [technicalId];
  const overviewOnly = member('overview', 'resident', ['overview', 'documents']);
  const visible = filterWorkspace(state, overviewOnly);
  assert.deepEqual(visible.dataReviews, []);
  assert.deepEqual(visible.documents[0].linkedRecordIds, []);
  assert.ok(visible.audit.every(item => item.action !== 'data-review.create'));
  assert.ok(mediaRecordReferences(visible).every(item => item.kind !== 'dataReview'));
  for (const id of [technicalId, secretReview.id]) assert.throws(() => buildRecordExport(visible, id, { workspaceId: WORKSPACE }), { code: 'NOT_FOUND' });
  const exportData = buildRecordExport(visible, 'building-18', { workspaceId: WORKSPACE, scope: 'subtree' });
  for (const output of [JSON.stringify(visible), JSON.stringify(exportData), recordExportCsv(exportData)]) for (const secret of [technicalId, secretReview.id, 'PRIVATE_TECH_SOURCE', 'PRIVATE_TECH_NOTE', 'PRIVATE_CHILD_SOURCE']) assert.equal(output.includes(secret), false, secret);
  const revoked = { ...MANAGER, membership: { ...MANAGER.membership!, revokedAt: NOW } };
  assert.deepEqual(filterWorkspace(state, revoked).dataReviews, []);
});

test('a readable review cannot disclose private evidence or historical hidden record references', () => {
  let state = fixture(); state.entities.find(entity => entity.id === ASSET)!.data.providerOrganizationId = SECRET;
  state = create(state, { section: 'technical', source: 'PRIVATE_REFERENCE_SOURCE', note: 'PRIVATE_REFERENCE_NOTE', documentIds: ['review-private-evidence', 'review-public-evidence'] });
  const visible = filterWorkspace(state, RESIDENT), review = last(visible);
  assert.equal(review.fields.find(field => field.key === 'data.providerOrganizationId')!.value, null);
  assert.equal(review.fieldsRestricted, true);
  assert.equal(review.documentsRestricted, true);
  assert.deepEqual(review.documentIds, ['review-public-evidence']);
  assert.equal(review.source, ''); assert.equal(review.note, '');
  const payload = buildRecordExport(visible, review.id, { workspaceId: WORKSPACE, scope: 'subtree' });
  assert.deepEqual(payload.records.map(record => record.id).sort(), [review.id, 'review-public-evidence'].sort());
  for (const output of [JSON.stringify(visible), JSON.stringify(payload), recordExportCsv(payload)]) for (const secret of [SECRET, 'review-private-evidence', 'PRIVATE_REFERENCE_SOURCE', 'PRIVATE_REFERENCE_NOTE', 'PRIVATE_STORAGE']) assert.equal(output.includes(secret), false, secret);
});

test('changing an entity type preserves stored history but does not restore historical sections or fields to a reader', () => {
  let state = create(fixture(), { section: 'technical', source: 'OLD_TYPE_SOURCE', note: 'OLD_TYPE_NOTE' });
  const before = structuredClone(last(state));
  state.types.push({ id: 'new_review_type', label: 'Новая схема', plural: 'Новые схемы', icon: 'Box', color: '#222222', builtIn: false, version: 1,
    fields: state.types.find(type => type.id === 'review_asset')!.fields.map(field => ({ ...field, section: field.section === 'technical' ? 'finance' : field.section })) });
  state = applyMutation(state, { action: 'entity.update', id: ASSET, version: 3, patch: { typeId: 'new_review_type', data: { capacity: 12 } } }, OWNER.actor, NOW);
  validateStoredDataReviews(state);
  assert.deepEqual(last(state), before);
  const reader = member('technical-only', 'resident', ['overview', 'technical']);
  const visible = filterWorkspace(state, reader);
  assert.equal(last(visible).fields.length, 0);
  assert.equal(last(visible).fieldsRestricted, true);
  assert.equal(last(visible).source, '');
  assert.equal(dataReviewFreshness(visible, ASSET, 'technical', NOW).status, 'changed');
});

test('addressed JSON/CSV and document backlinks retain the permitted review, snapshot and entity version', () => {
  const state = create(fixture(), { section: 'technical', source: '=1+1', note: 'Текст <b>без HTML-рендеринга</b>', documentIds: ['review-public-evidence'] }, MANAGER);
  const visible = filterWorkspace(state, MANAGER), review = last(visible);
  const options = { workspaceId: WORKSPACE, exportedAt: NOW };
  const index = createExportRecordIndex(visible, options);
  const payload = buildRecordExport(visible, review.id, { ...options, scope: 'subtree' });
  assert.equal(payload.root.kind, 'dataReview');
  assert.equal(payload.root.data.reviewedEntityVersion, 3);
  assert.equal(payload.root.data.currentEntityVersion, 3);
  assert.equal(payload.root.data.freshnessStatus, 'confirmed');
  assert.equal(payload.root.data.freshnessAsOf, NOW);
  assert.deepEqual(payload.root.data.fields, review.fields);
  assert.ok(index.get(ASSET)!.links.some(link => link.id === review.id));
  assert.ok(payload.root.links.some(link => link.id === ASSET));
  assert.ok(index.get('review-public-evidence')!.links.some(link => link.id === review.id));
  assert.deepEqual(documentsForRecord(visible, review.id).map(item => item.id), ['review-public-evidence']);
  assert.ok(documentBacklinks(visible, 'review-public-evidence').some(link => link.id === review.id && link.kind === 'dataReview'));
  const subtree = buildRecordExport(visible, 'building-18', { ...options, scope: 'subtree' });
  assert.ok(subtree.records.some(record => record.id === review.id));
  const csv = recordExportCsv(payload);
  assert.ok(csv.includes("'=1+1"));
  for (const output of [JSON.stringify(payload), csv]) for (const secret of [MANAGER.principalId, OWNER.principalId, 'PRIVATE_STORAGE']) assert.equal(output.includes(secret), false);
});

test('storage round trip preserves reviews and rejects corrupted or rewritten history', () => {
  const state = create(fixture());
  const restored: WorkspaceState = JSON.parse(JSON.stringify(state));
  validateStoredDataReviews(restored);
  assert.deepEqual(restored.dataReviews, state.dataReviews);
  assertDataReviewsAppendOnly(state, restored);
  const two = create(state, { status: 'needs_update', note: 'Новая оценка в ту же секунду' });
  assert.throws(() => assertDataReviewsAppendOnly(two, { dataReviews: [...two.dataReviews!].reverse() }), { status: 422, code: 'DATA_REVIEW_IMMUTABLE' });
  validateStoredDataReviews(createSeedState());
  for (const mutate of [
    (next: WorkspaceState) => { next.dataReviews![0].note = 'Изменён старый текст'; },
    (next: WorkspaceState) => { next.dataReviews = []; },
    (next: WorkspaceState) => { next.dataReviews![0].fields[0].value = 'Другие данные'; },
  ]) { const next = structuredClone(state); mutate(next); assert.throws(() => assertDataReviewsAppendOnly(state, next), { status: 422, code: 'DATA_REVIEW_IMMUTABLE' }); }
  for (const mutate of [
    (next: WorkspaceState) => { next.dataReviews!.push(structuredClone(last(next))); },
    (next: WorkspaceState) => { last(next).reviewedEntityVersion = 1000; },
    (next: WorkspaceState) => { last(next).checkedOn = '2027-01-01'; },
    (next: WorkspaceState) => { last(next).fields = []; },
    (next: WorkspaceState) => { last(next).fields[0].value = { unsafe: true } as unknown as string; },
    (next: WorkspaceState) => { Object.assign(last(next), { createdByPrincipalId: 'private' }); },
  ]) { const next = structuredClone(state); mutate(next); assert.throws(() => validateStoredDataReviews(next), { status: 500, code: 'DATA_REVIEW_STORAGE' }); }
});

test('a reusable review index matches production semantics, tie order, dates and new projections without rescanning', () => {
  let state = create(fixture(), { nextReviewOn: '2026-12-10' });
  state = create(state, { section: 'technical', status: 'unavailable', note: 'Нет акта' });
  state = create(state, { status: 'needs_update', note: 'Уточнить сведения' });
  const index = createDataReviewIndex(state);
  assert.equal(index.latestFor(ASSET, 'overview')!.status, 'needs_update');
  for (const entityId of [ASSET, SECRET, 'missing']) {
    assert.deepEqual(index.sectionsFor(entityId), dataReviewSections(state, entityId));
    for (const section of MODULES) {
      assert.deepEqual(index.latestFor(entityId, section), latestDataReview(state, entityId, section));
      for (const now of [NOW, '2026-12-11']) assert.deepEqual(index.freshnessFor(entityId, section, now), dataReviewFreshness(state, entityId, section, now));
    }
  }
  const independent = index.sectionsFor(ASSET); independent.pop();
  assert.deepEqual(index.sectionsFor(ASSET), ['overview', 'technical', 'finance']);
  const hidden = filterWorkspace(state, member('restricted-index', 'resident', ['overview']));
  assert.equal(createDataReviewIndex(hidden).freshnessFor(ASSET, 'technical', NOW).status, 'no_review');
});
