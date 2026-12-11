import type { WorkReportInput } from './contracts.ts';

export const workReportInputKeys = ['periodFrom', 'periodTo', 'performedAt', 'summary', 'result', 'quantity', 'unit', 'documentIds'] as const;
export type WorkReportInputKey = typeof workReportInputKeys[number];
export type WorkReportDraft = Omit<WorkReportInput, 'quantity'> & { quantity: string };
export function buildWorkReportDraft(report?: WorkReportInput): WorkReportDraft {
  return report ? { periodFrom: report.periodFrom, periodTo: report.periodTo, performedAt: report.performedAt, summary: report.summary, result: report.result, quantity: report.quantity === null ? '' : String(report.quantity), unit: report.unit, documentIds: [...report.documentIds] }
    : { periodFrom: '', periodTo: '', performedAt: '', summary: '', result: '', quantity: '', unit: '', documentIds: [] };
}
function equal(key: WorkReportInputKey, a: WorkReportDraft[WorkReportInputKey], b: WorkReportDraft[WorkReportInputKey]): boolean {
  return key === 'documentIds' && Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every(id => b.includes(id)) : a === b;
}
/** Only an explicit user reconciliation adopts newer versions; edited fields require a choice on overlap. */
export function reconcileWorkReportDraft(baseline: WorkReportDraft, draft: WorkReportDraft, dirty: ReadonlySet<WorkReportInputKey>, latest: WorkReportDraft): { draft: WorkReportDraft; conflicts: WorkReportInputKey[] } {
  const conflicts = workReportInputKeys.filter(key => dirty.has(key) && !equal(key, baseline[key], latest[key]) && !equal(key, draft[key], latest[key]));
  const merged = Object.fromEntries(workReportInputKeys.map(key => [key, dirty.has(key) ? draft[key] : latest[key]])) as WorkReportDraft;
  return { draft: { ...merged, documentIds: [...merged.documentIds] }, conflicts };
}
