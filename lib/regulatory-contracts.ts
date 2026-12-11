import type { SectionKey } from './contracts.ts';

export type RegulatoryStatus = 'open' | 'prepared' | 'provided' | 'closed' | 'not_applicable';
export interface RegulatoryRuleSnapshot {
  id: string;
  version: string;
  title: string;
  requiredSection: SectionKey;
  deadlineLabel: string;
  calculation: 'monthly-report' | 'annual-report' | 'manual';
  requiresDelivery: boolean;
  sourceArticle: string;
  sources: Array<{ title: string; url: string; checkedAt: string }>;
}
export interface RegulatoryCaseInput {
  entityId: string;
  ruleId: string;
  period: string;
  triggerDate: string | null;
  dueDate: string;
  deadlineBasis: string;
  internalDueDate: string | null;
  applicabilityBasis: string;
  details: string;
  responsibleOrganizationId: string | null;
  instructionId: string | null;
  workId: string | null;
  meetingId: string | null;
  remindDays: number;
}
export interface RegulatoryEvent {
  id: string;
  action: 'created' | 'updated' | 'prepared' | 'provided' | 'closed' | 'not_applicable' | 'reopened' | 'rescheduled';
  at: string;
  occurredOn: string | null;
  actor: string;
  comment: string;
  from: RegulatoryStatus | null;
  to: RegulatoryStatus;
  documentIds: string[];
  channel?: string;
  recipientGroup?: string;
  previousInternalDueDate?: string | null;
  internalDueDate?: string | null;
}
export interface RegulatoryCase extends Omit<RegulatoryCaseInput, 'ruleId'> {
  id: string;
  title: string;
  rule: RegulatoryRuleSnapshot;
  status: RegulatoryStatus;
  version: number;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  createdByPrincipalId: string;
  preparedByPrincipalId: string | null;
  preparedOn: string | null;
  providedOn: string | null;
  closedOn: string | null;
  documentIds: string[];
  deliveryDocumentIds: string[];
  deliveryChannel: string;
  recipientGroup: string;
  events: RegulatoryEvent[];
  documentsRestricted?: boolean;
  linksRestricted?: boolean;
}
export interface RegulatoryPermissions {
  edit: boolean;
  prepare: boolean;
  provide: boolean;
  close: boolean;
  reopen: boolean;
  exclude: boolean;
  reschedule: boolean;
}
export interface RegulatoryNotice {
  id: string;
  caseId: string;
  entityId: string;
  title: string;
  dueDate: string;
  kind: 'control' | 'internal';
  severity: 'danger' | 'warning';
  daysRemaining: number;
}
export interface RegulatoryMeta {
  createRuleIds: Record<string, string[]>;
  cases: Record<string, RegulatoryPermissions>;
  notices: RegulatoryNotice[];
  generatedAt: string;
}
export type RegulatoryMutation =
  | { action: 'regulatory.create'; input: RegulatoryCaseInput }
  | { action: 'regulatory.update'; id: string; version: number; details: string; applicabilityBasis: string; instructionId: string | null; workId: string | null; meetingId: string | null; reason: string }
  | { action: 'regulatory.advance'; id: string; version: number; step: 'prepare' | 'provide' | 'close' | 'not_applicable' | 'reopen'; comment: string; occurredOn: string; documentIds: string[]; channel?: string; recipientGroup?: string }
  | { action: 'regulatory.reschedule'; id: string; version: number; internalDueDate: string | null; remindDays: number; reason: string };

export const regulatoryStatusLabels: Record<RegulatoryStatus, string> = {
  open: 'На контроле', prepared: 'Материалы подготовлены', provided: 'Предоставление зафиксировано',
  closed: 'Внутренняя проверка завершена', not_applicable: 'Неприменимость зафиксирована',
};
