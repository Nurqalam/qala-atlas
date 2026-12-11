import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWorkResponsibilityDraft, reconcileWorkResponsibilityDraft, workResponsibilityInput } from '../lib/work-responsibility-form.ts';

test('responsibility form preserves the user selection while adopting an unrelated current deadline', () => {
  const baseline = buildWorkResponsibilityDraft({ executorId: 'member-a', reviewerId: 'member-b', reviewDueDate: '2026-12-01' });
  const draft = { ...baseline, executorId: 'member-c' };
  const latest = { ...baseline, reviewDueDate: '2026-12-02' };
  const result = reconcileWorkResponsibilityDraft(baseline, draft, new Set(['executorId']), latest);
  assert.deepEqual(result.conflicts, []);
  assert.equal(result.draft.executorId, 'member-c');
  assert.equal(result.draft.reviewDueDate, '2026-12-02');
  assert.equal(baseline.reviewDueDate, '2026-12-01');
});

test('responsibility form exposes simultaneous conflicting participant and deadline edits', () => {
  const baseline = buildWorkResponsibilityDraft({ reviewerId: 'member-a', reviewDueDate: '2026-12-01' });
  const draft = { ...baseline, reviewerId: 'member-b', reviewDueDate: '2026-12-02' };
  const latest = { ...baseline, reviewerId: 'member-c', reviewDueDate: '2026-12-03' };
  const result = reconcileWorkResponsibilityDraft(baseline, draft, new Set(['reviewerId', 'reviewDueDate']), latest);
  assert.deepEqual(result.conflicts, ['reviewerId', 'reviewDueDate']);
  assert.equal(result.draft.reviewerId, 'member-b');
  assert.equal(result.draft.reviewDueDate, '2026-12-02');
});

test('responsibility form does not ask for a conflict decision when both changes agree', () => {
  const baseline = buildWorkResponsibilityDraft({ executorId: 'member-a' });
  const draft = { ...baseline, executorId: 'member-b' };
  const result = reconcileWorkResponsibilityDraft(baseline, draft, new Set(['executorId']), { ...draft });
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(result.draft, draft);
});

test('responsibility form retains explicit removal when the current assignment changes', () => {
  const baseline = buildWorkResponsibilityDraft({ reviewerDeputyId: 'member-a' });
  const draft = { ...baseline, reviewerDeputyId: '' };
  const latest = { ...baseline, reviewerDeputyId: 'member-b' };
  const result = reconcileWorkResponsibilityDraft(baseline, draft, new Set(['reviewerDeputyId']), latest);
  assert.deepEqual(result.conflicts, ['reviewerDeputyId']);
  assert.equal(result.draft.reviewerDeputyId, '');
  assert.equal(workResponsibilityInput(result.draft).reviewerDeputyId, null);
});

test('responsibility form represents absent assignments and dates as null, including an empty new form', () => {
  assert.deepEqual(workResponsibilityInput(buildWorkResponsibilityDraft()), { executorId: null, reviewerId: null, reviewerDeputyId: null, reviewDueDate: null });
  assert.deepEqual(workResponsibilityInput(buildWorkResponsibilityDraft({ executorId: 'owner', reviewDueDate: '2026-12-01' })), { executorId: 'owner', reviewerId: null, reviewerDeputyId: null, reviewDueDate: '2026-12-01' });
});
