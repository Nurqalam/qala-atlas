import type { Entity, WorkTeamParticipant, WorkspaceResponse } from './contracts.ts';

export type PlanStatus = 'draft' | 'active' | 'paused' | 'archived';
export interface RecurringPlanInput {
  organizationId: string; entityId: string; templateId: string; title: string; description: string;
  frequency: 'daily' | 'weekly' | 'monthly'; interval: number; startDate: string; endDate: string | null;
  weekdays: number[]; monthDay: number; executorId: string | null; reviewerId: string | null; reviewerDeputyId: string | null;
}
export interface PlanHistory { id: string; at: string; actorLabel: string; action: 'created' | 'updated' | 'status'; version: number; status: PlanStatus; reason: string; input: RecurringPlanInput }
export interface RecurringPlan extends RecurringPlanInput { id: string; version: number; status: PlanStatus; createdAt: string; updatedAt: string; history: PlanHistory[]; historyTotal?: number; canEdit?: boolean }
/** Internal immutable generation record. Only a safe link is returned to the client. */
export interface PlanOccurrence { id: string; entityId: string; planId: string; date: string; planVersion: number; workId: string; createdAt: string; snapshot: RecurringPlanInput }
export interface PlanOccurrenceLink { id: string; planId: string; date: string; planVersion: number; workId: string; createdAt: string }
export type CalendarKind = 'work' | 'acceptance' | 'request' | 'data-review' | 'regulatory' | 'mandate' | 'access';
export type CalendarStatus = 'today' | 'soon' | 'overdue' | 'upcoming' | 'completed' | 'historical';
export interface CalendarItem { id: string; sourceId: string; entityId: string; houseId: string | null; title: string; kind: CalendarKind; date: string; status: CalendarStatus; sourceStatus: string; dateKind: 'user-plan' | 'normative' | 'documented-period' | 'technical-access'; origin: string; url: string }
export interface CalendarQuery { from: string; to: string; entityId?: string; kind?: string; status?: string; search?: string }
export interface CalendarResponse {
  workspace: WorkspaceResponse;
  calendar: { items: CalendarItem[]; counts: Record<string, number>; from: string; to: string; revision: number; today: string; timeZone: 'Asia/Aqtau'; limit: number };
  plans: RecurringPlan[]; occurrences: PlanOccurrenceLink[]; planPage: { offset: number; limit: number; total: number; nextOffset: number | null };
  options: { entityIds: string[]; organizationIds: string[]; templates: Entity[]; participants: WorkTeamParticipant[] };
  savedPlanId?: string;
  result?: { dates: string[]; created: PlanOccurrenceLink[]; existing: PlanOccurrenceLink[]; processedFrom: string; processedTo: string; limit: number };
}
export type CalendarCommand =
 | { action: 'save'; revision: number; id?: string; version: number; input: RecurringPlanInput }
 | { action: 'status'; revision: number; id: string; version: number; status: PlanStatus; reason: string }
 | { action: 'preview'; input: RecurringPlanInput; from: string; to: string; id?: string; version?: number }
 | { action: 'generate'; id: string; version: number; from: string; to: string };
