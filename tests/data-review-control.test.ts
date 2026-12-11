import test from 'node:test';
import assert from 'node:assert/strict';
import type { Entity } from '../lib/contracts.ts';
import type { DataReview } from '../lib/data-review-contracts.ts';
import { getControlDataReviews, getWorkspaceControlSummary } from '../lib/workspace-control.ts';

const entity = (id: string, version = 1, status: Entity['status'] = 'active'): Entity => ({ id, typeId: 'building', name: id, parentId: null,
  description: '', address: '', status, visibility: 'staff', data: {}, source: 'Synthetic source', verified: false, version, updatedAt: '2026-11-20T10:00:00.000Z' });
const review = (id: string, patch: Partial<DataReview> = {}): DataReview => ({ id, entityId: 'house', section: 'overview', status: 'confirmed',
  source: 'Synthetic evidence', checkedOn: '2026-11-29', nextReviewOn: '2026-12-20', note: 'Synthetic review', documentIds: [], reviewedEntityVersion: 1,
  version: 1, fields: [{ key: 'entity.name', label: 'Название', value: 'house' }], createdAt: '2026-11-29T10:00:00.000Z', createdBy: 'Reviewer', ...patch });

test('control uses the newest assessment and omits archived, hidden and unreviewed passports', () => {
  const state = { entities: [entity('house'), entity('archived', 1, 'archived'), entity('never-reviewed')], dataReviews: [
    review('previous', { status: 'needs_update' }),
    review('current', { createdAt: '2026-11-30T10:00:00.000Z' }),
    review('hidden-review', { entityId: 'hidden', status: 'needs_update' }),
    review('archived-review', { entityId: 'archived', status: 'needs_update' }),
  ] };
  const before = structuredClone(state);
  assert.deepEqual(getControlDataReviews(state, '2026-12-01'), []);
  state.dataReviews.push(review('new-observation', { status: 'unavailable', createdAt: '2026-12-01T10:00:00.000Z' }));
  assert.deepEqual(getControlDataReviews(state, '2026-12-01').map(item => [item.reviewId, item.status]), [['new-observation', 'unavailable']]);
  assert.deepEqual(state.dataReviews.slice(0, -1), before.dataReviews);
  assert.deepEqual(state.entities, before.entities);
});

test('review reminders respect the full due day in Aktau and show a changed version before a future deadline', () => {
  const state = { entities: [entity('house')], dataReviews: [review('due', { nextReviewOn: '2026-12-01' })] };
  assert.equal(getControlDataReviews(state, '2026-12-01T18:59:59Z')[0].status, 'due_soon');
  assert.equal(getControlDataReviews(state, '2026-12-01T19:00:00Z')[0].status, 'overdue');
  const updated = { ...state, entities: [entity('house', 2)], dataReviews: [review('not-yet-due')] };
  assert.deepEqual(getWorkspaceControlSummary({ ...updated, documents: [] }, {}, '2026-12-01').dataReviews.map(item => [item.reviewId, item.status, item.reviewedEntityVersion, item.entityVersion]), [['not-yet-due', 'changed', 1, 2]]);
});
