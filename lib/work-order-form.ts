import type { WorkOrder } from './contracts.ts';

export const workOrderDraftKeys = ['title', 'serviceId', 'description', 'dueDate', 'priority', 'contractorId', 'plannedAmount', 'source', 'defectId', 'estimateId', 'contractId'] as const;
export type WorkOrderDraftKey = typeof workOrderDraftKeys[number];
export type WorkOrderDraft = Record<Exclude<WorkOrderDraftKey, 'priority'>, string> & { priority: WorkOrder['priority'] };

export function buildWorkOrderDraft(work?: Partial<WorkOrder> | null): WorkOrderDraft {
  return {
    title: work?.title || '', serviceId: work?.serviceId || '', description: work?.description || '', dueDate: work?.dueDate || '',
    priority: work?.priority || 'normal', contractorId: work?.contractorId || '', plannedAmount: work?.plannedAmount == null ? '' : String(work.plannedAmount),
    source: work?.source || '', defectId: work?.defectId || '', estimateId: work?.estimateId || '', contractId: work?.contractId || '',
  };
}

function equal(key: WorkOrderDraftKey, a: string, b: string): boolean {
  if (key === 'plannedAmount' && a !== '' && b !== '' && Number.isFinite(Number(a)) && Number.isFinite(Number(b))) return Number(a) === Number(b);
  return a === b;
}

/** Adopts only untouched current fields; overlapping local changes need a visible decision. */
export function reconcileWorkOrderDraft(baseline: WorkOrderDraft, draft: WorkOrderDraft, dirty: ReadonlySet<WorkOrderDraftKey>, current: WorkOrderDraft): { draft: WorkOrderDraft; conflicts: WorkOrderDraftKey[] } {
  const conflicts = workOrderDraftKeys.filter(key => dirty.has(key) && !equal(key, baseline[key], current[key]) && !equal(key, draft[key], current[key]));
  const next = Object.fromEntries(workOrderDraftKeys.map(key => [key, dirty.has(key) ? draft[key] : current[key]])) as WorkOrderDraft;
  return { draft: next, conflicts };
}
