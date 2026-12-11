import type { WorkOrder, WorkReport, WorkStatus } from './contracts.ts';
import { houseAttentionDate } from './house-attention.ts';

export type WorkListStage = WorkStatus | 'returned';

export const workStatusLabels: Record<WorkListStage, string> = {
  planned: 'Запланировано',
  in_progress: 'В работе',
  acceptance: 'На приёмке',
  returned: 'На доработке',
  completed: 'Принято',
};

export const reportStatusLabels: Record<WorkReport['status'], string> = {
  draft: 'Черновик',
  submitted: 'На проверке',
  returned: 'На доработке',
  accepted: 'Принят',
};

export function getWorkListStage(work: WorkOrder, report?: WorkReport): WorkListStage {
  if (work.status === 'completed' || work.status === 'acceptance') return work.status;
  return report?.status === 'returned' ? 'returned' : work.status;
}

export function getWorkListDeadline(work: WorkOrder): string | null {
  if (work.status === 'completed') return null;
  return houseAttentionDate(work.status === 'acceptance' ? work.responsibility?.reviewDueDate : work.dueDate);
}

export function getWorkExecutorLabel(work: WorkOrder, contractorName?: string): string {
  if (work.responsibility?.participantsRestricted) return 'Доступ ограничен';
  const executor = work.responsibility?.executorLabel?.trim();
  if (executor) return executor;
  if (work.contractorRestricted) return 'Доступ ограничен';
  return contractorName?.trim() || 'Не назначен';
}
