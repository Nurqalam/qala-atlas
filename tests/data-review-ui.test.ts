import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import { applyMutation } from '../lib/domain.ts';
import { applyDataReviewMutation, dataReviewMeta } from '../lib/data-review.ts';
import { createDataReviewIndex } from '../lib/data-review-status.ts';
import { dataReviewDateBounds, dataReviewSelectionKey, resolveDataReviewSelection } from '../lib/data-review-ui.ts';
import { getControlDataReviews } from '../lib/workspace-control.ts';
import { filterWorkspace, workspacePermissions } from '../lib/workspace-policy.ts';
import type { SectionKey, WorkspaceMeta } from '../lib/contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';

const NOW = '2026-12-01T10:00:00.000Z';
const ENTITY = 'historical-review-ui-asset';
const OWNER: WorkspaceSession = { principalId: 'ui-owner', ownerId: 'ui-owner', email: 'owner@qala.test', actor: 'Владелец', workspaceId: 'ws_' + 'a'.repeat(32), isOwner: true, membership: null };
const ownerMeta = { role: 'owner' as const, isOwner: true, canWrite: true };

function fixture() {
  let state = createSeedState();
  state.types.push({ id: 'review_ui_old_type', label: 'Старый тип', plural: 'Старые типы', icon: 'Box', color: '#111111', builtIn: false, version: 1,
    fields: [{ key: 'capacity', label: 'Мощность', type: 'number', section: 'technical' }] });
  state.types.push({ id: 'review_ui_new_type', label: 'Новый тип', plural: 'Новые типы', icon: 'Box', color: '#222222', builtIn: false, version: 1,
    fields: [{ key: 'capacity', label: 'Мощность', type: 'number', section: 'overview' }] });
  state.entities.push({ id: ENTITY, typeId: 'review_ui_old_type', name: 'Проверяемый объект', parentId: 'building-18', description: 'Карточка для сценария', address: '', status: 'active', visibility: 'public',
    data: { capacity: 12 }, source: 'Акт', verified: false, updatedAt: NOW, version: 1 });
  state = applyDataReviewMutation(state, OWNER, { action: 'data-review.create', entityVersion: 1,
    input: { entityId: ENTITY, section: 'technical', status: 'confirmed', source: 'Проверка по акту', checkedOn: '2026-12-01', nextReviewOn: null, note: '', documentIds: [] } }, NOW);
  return state;
}

test('a queued historical review opens after a real type change even when its section is absent from current rows', () => {
  const original = fixture();
  const state = applyMutation(original, { action: 'entity.update', id: ENTITY, version: 1, patch: { typeId: 'review_ui_new_type' } }, OWNER.actor, NOW);
  const meta = { ...ownerMeta, dataReview: dataReviewMeta(state, OWNER, NOW) };
  const projected = filterWorkspace(state, OWNER), index = createDataReviewIndex(projected);
  const queued = getControlDataReviews(projected, NOW).find(item => item.entityId === ENTITY)!;
  const addressed = projected.dataReviews!.find(item => item.id === queued.reviewId)!;
  assert.equal(queued.status, 'changed');
  assert.equal(index.sectionsFor(ENTITY).includes('technical'), false);
  const selected = resolveDataReviewSelection(projected, meta, dataReviewSelectionKey(addressed.entityId, addressed.section), NOW, index)!;
  assert.equal(selected.entity.id, ENTITY);
  assert.equal(selected.review!.id, addressed.id);
  assert.equal(selected.status, 'changed');
  assert.equal(selected.currentSection, false);
  assert.equal(selected.canCreate, false);
  assert.equal(selected.readOnlyReason, 'historical_section');
  assert.deepEqual(selected.review!.fields, original.dataReviews!.at(-1)!.fields);
  assert.equal(resolveDataReviewSelection(projected, meta, dataReviewSelectionKey(ENTITY, 'facade'), NOW, index), null, 'an absent section without a projected review is not invented');
});

test('an archived entity review remains addressable as history without entering queues or creating a new review', () => {
  const state = applyMutation(fixture(), { action: 'entity.update', id: ENTITY, version: 1, patch: { status: 'archived' } }, OWNER.actor, NOW);
  const meta = { ...ownerMeta, dataReview: dataReviewMeta(state, OWNER, NOW) };
  const projected = filterWorkspace(state, OWNER);
  const selected = resolveDataReviewSelection(projected, meta, dataReviewSelectionKey(ENTITY, 'technical'), NOW)!;
  assert.equal(selected.readOnlyReason, 'archived');
  assert.equal(selected.canCreate, false);
  assert.ok(selected.review);
  assert.equal(getControlDataReviews(projected, NOW).some(item => item.entityId === ENTITY), false);
  const staleCapabilities = { ...meta, dataReview: { generatedAt: NOW, createSections: { [ENTITY]: ['technical' as SectionKey] } } };
  assert.equal(resolveDataReviewSelection(projected, staleCapabilities, selected.key, NOW)!.canCreate, false);
});

test('history resolution uses the current read projection and never revives hidden entities or sections', () => {
  const state = fixture();
  const member: WorkspaceSession = { ...OWNER, principalId: 'ui-member', isOwner: false,
    membership: { id: 'ui-member', workspaceId: OWNER.workspaceId, principalId: 'ui-member', email: 'member@qala.test', organizationId: null, role: 'resident', entityIds: [ENTITY], modules: ['overview', 'technical'],
      validFrom: '2020-01-01T00:00:00Z', validTo: '2099-01-01T00:00:00Z', revokedAt: null, version: 1, createdBy: OWNER.principalId } };
  const meta: Pick<WorkspaceMeta, 'canWrite' | 'role' | 'isOwner' | 'permissions' | 'dataReview'> = {
    canWrite: false, role: 'viewer', isOwner: false, permissions: workspacePermissions(state, member), dataReview: dataReviewMeta(state, member, NOW),
  };
  const visible = filterWorkspace(state, member), key = dataReviewSelectionKey(ENTITY, 'technical');
  const selected = resolveDataReviewSelection(visible, meta, key, NOW)!;
  assert.ok(selected.review);
  assert.equal(selected.canCreate, false);
  assert.equal(selected.readOnlyReason, 'permission');
  const removedSection = { ...meta, permissions: { [ENTITY]: { read: ['overview' as SectionKey], edit: [], accept: false } } };
  assert.equal(resolveDataReviewSelection(visible, removedSection, key, NOW), null, 'even stale projected history cannot bypass current read permissions');
  const revoked = { ...member, membership: { ...member.membership!, revokedAt: NOW } };
  assert.equal(resolveDataReviewSelection(filterWorkspace(state, revoked), meta, key, NOW), null, 'an absent projected entity cannot be restored from an old key');
  const noHistory = { ...visible, dataReviews: [], types: visible.types.map(type => type.id === 'review_ui_old_type' ? { ...type, fields: [] } : type) };
  assert.equal(resolveDataReviewSelection(noHistory, meta, key, NOW), null);
  for (const malformed of ['', ENTITY, ENTITY + '\0technical\0overview', ENTITY + '\0__proto__']) assert.equal(resolveDataReviewSelection(visible, meta, malformed, NOW), null);
});

test('a current editable selection uses the trusted create capability and current section edit rights', () => {
  const state = fixture(), key = dataReviewSelectionKey(ENTITY, 'technical');
  const meta = { ...ownerMeta, dataReview: dataReviewMeta(state, OWNER, NOW) };
  const selected = resolveDataReviewSelection(filterWorkspace(state, OWNER), meta, key, NOW)!;
  assert.equal(selected.currentSection, true);
  assert.equal(selected.canCreate, true);
  assert.equal(selected.readOnlyReason, null);
  assert.equal(resolveDataReviewSelection(state, { ...meta, canWrite: false }, key, NOW)!.canCreate, false);
  assert.equal(resolveDataReviewSelection(state, { ...meta, dataReview: undefined }, key, NOW)!.canCreate, false);
  const readOnlyMeta = { ...meta, isOwner: false, role: 'member' as const, permissions: { [ENTITY]: { read: ['technical' as SectionKey], edit: [], accept: false } } };
  assert.equal(resolveDataReviewSelection(state, readOnlyMeta, key, NOW)!.canCreate, false, 'a stale createSections entry cannot restore removed edit rights');
});

test('date boundaries never throw during incomplete, malformed or expanded-year input', () => {
  for (const value of ['', null, undefined, 2026, '2026-', '2026-02-', '2026-02-30', 'not-a-date', '10000-01-01', '275760-09-13', '2026-12-01T00:00:00Z', '0001-01-01', '1899-12-31', '9999-12-31']) {
    assert.doesNotThrow(() => dataReviewDateBounds(value), String(value));
    assert.deepEqual(dataReviewDateBounds(value), {}, String(value));
  }
  assert.deepEqual(dataReviewDateBounds('2026-12-01'), { min: '2026-12-02', max: '2031-12-01' });
  assert.deepEqual(dataReviewDateBounds('2028-02-29'), { min: '2028-03-01', max: '2033-02-28' });
  assert.deepEqual(dataReviewDateBounds('2026-12-31'), { min: '2027-01-01', max: '2031-12-31' });
});
