import type { WorkResponsibilityInput } from './contracts.ts';

export const workResponsibilityInputKeys = ['executorId', 'reviewerId', 'reviewerDeputyId', 'reviewDueDate'] as const;
export type WorkResponsibilityInputKey = typeof workResponsibilityInputKeys[number];
export type WorkResponsibilityDraft = Record<WorkResponsibilityInputKey, string>;

export function buildWorkResponsibilityDraft(value?: Partial<WorkResponsibilityInput> | null): WorkResponsibilityDraft {
  return {
    executorId: value?.executorId || '',
    reviewerId: value?.reviewerId || '',
    reviewerDeputyId: value?.reviewerDeputyId || '',
    reviewDueDate: value?.reviewDueDate || '',
  };
}

/** Reconciliation is explicit: preserve local edits and surface overlapping changes. */
export function reconcileWorkResponsibilityDraft(
  baseline: WorkResponsibilityDraft,
  draft: WorkResponsibilityDraft,
  dirty: ReadonlySet<WorkResponsibilityInputKey>,
  latest: WorkResponsibilityDraft,
): { draft: WorkResponsibilityDraft; conflicts: WorkResponsibilityInputKey[] } {
  const conflicts = workResponsibilityInputKeys.filter(key => dirty.has(key) && baseline[key] !== latest[key] && draft[key] !== latest[key]);
  const merged = Object.fromEntries(workResponsibilityInputKeys.map(key => [key, dirty.has(key) ? draft[key] : latest[key]])) as WorkResponsibilityDraft;
  return { draft: merged, conflicts };
}

export function workResponsibilityInput(draft: WorkResponsibilityDraft): WorkResponsibilityInput {
  return {
    executorId: draft.executorId || null,
    reviewerId: draft.reviewerId || null,
    reviewerDeputyId: draft.reviewerDeputyId || null,
    reviewDueDate: draft.reviewDueDate || null,
  };
}
