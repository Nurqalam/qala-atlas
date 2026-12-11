import type { WorkTeamParticipant } from './contracts.ts';

export type IncidentStatus = 'registered' | 'assigned' | 'in_progress' | 'review' | 'closed' | 'cancelled';
export type IncidentPriority = 'low' | 'normal' | 'high' | 'critical';
export const incidentStatusLabels: Record<IncidentStatus,string> = {registered:'Зарегистрирован',assigned:'Назначен',in_progress:'Выполнение',review:'Проверка результата',closed:'Завершён',cancelled:'Отменён'};
export const incidentPriorityLabels: Record<IncidentPriority,string> = {low:'Низкий',normal:'Обычный',high:'Высокий',critical:'Критический'};
export interface IncidentInput {
  organizationId: string; entityId: string; affectedEntityIds: string[];
  category: string; priority: IncidentPriority; title: string; description: string;
  discoveredAt: string; dueDate: string | null; source: string; documentIds: string[];
}
export interface IncidentWorkLink {
  workId: string; required: boolean; createdAt: string; incidentVersion: number;
  /** Immutable creation facts; the work's live status is read separately. */
  title: string; dueDate: string; templateId: string;
  /** Read-only current state; not part of the saved creation fact. */
  current?: {status:string;version:number;acceptedAt:string|null};
}
export interface IncidentClosure {
  at: string; actorLabel: string; reason: string; confirmation: string;
  works: Array<{workId:string; workVersion:number; acceptedAt:string; reportId:string|null; reportVersion:number|null}>;
  documentIds: string[];
}
export interface IncidentHistoryEntry {
  id: string; at: string; actorLabel: string; action: string; version: number;
  status: IncidentStatus; reason: string; input: IncidentInput;
  responsibleId: string | null; responsibleLabel: string | null;
  reviewerId: string | null; reviewerLabel: string | null;
  closure?: IncidentClosure;
}
export interface CityIncident extends IncidentInput {
  id: string; number: string; workspaceId: string; version: number; status: IncidentStatus;
  registeredAt: string; updatedAt: string; responsibleId: string | null; responsibleLabel: string | null;
  reviewerId: string | null; reviewerLabel: string | null;
  works: IncidentWorkLink[]; history: IncidentHistoryEntry[]; closures: IncidentClosure[];
  /** Private source pointer is projected only after correspondence authorization. */
  sourceRequestId?: string;
  documentsRestricted?: boolean;
}
/** Persisted server-only replay record; never sent to a client or export. */
export interface IncidentCommandRecord {
  id: string; entityId: string; participantId: string; principalId: string; key: string;
  fingerprint: string; incidentId: string; workId?: string; at: string;
}
export interface IncidentEvent { id:string; entityId:string; incidentId:string; version:number; kind:string; recipientIds:string[]; at:string }
export interface IncidentReceipt { id:string; entityId:string; participantId:string; notificationId:string; readAt:string|null }
export type IncidentAction = 'update'|'assign'|'start'|'review'|'return'|'close'|'reopen'|'cancel'|'create-work';
interface IncidentCommandBase { key:string; revision:number }
interface ExistingIncidentCommand extends IncidentCommandBase {id:string;version:number}
export type IncidentCommand =
  | (IncidentCommandBase & {action:'register';input:IncidentInput;sourceRequestId?:string})
  | (ExistingIncidentCommand & {action:'update';input:IncidentInput})
  | (ExistingIncidentCommand & {action:'assign';responsibleId:string;reviewerId:string|null;reason:string})
  | (ExistingIncidentCommand & {action:'start'|'review'|'return'|'reopen'|'cancel';reason:string})
  | (ExistingIncidentCommand & {action:'close';reason:string;confirmation:string;documentIds:string[]})
  | (ExistingIncidentCommand & {action:'create-work';templateId:string;title:string;description:string;dueDate:string;executorId:string;reviewerId:string;required:boolean;reason:string})
  | {action:'read';id:string;read:boolean};
export interface IncidentNotice {id:string;incidentId:string;entityId:string;title:string;detail:string;at:string;readAt:string|null;actionable:boolean;severity:'info'|'warning'|'danger'|'success'}
export interface IncidentInboxQuery {cursor?:string;limit?:number;read?:'all'|'read'|'unread'}
export interface IncidentInbox {
  items:IncidentNotice[];unreadCount:number;generatedAt:string;limit:number;
  /** total follows the read filter; totalAll and unreadCount cover all currently authorized notices. */
  total:number;totalAll:number;revision:number;cursor:string|null;nextCursor:string|null;read:'all'|'read'|'unread';
}
export interface IncidentPermissions {update:boolean;assign:boolean;start:boolean;review:boolean;return:boolean;close:boolean;reopen:boolean;cancel:boolean;'create-work':boolean}
export interface IncidentResponse {
  revision:number;generatedAt:string;date:string;scope:string;
  items:CityIncident[];selected:CityIncident|null;
  page:{limit:number;total:number;nextCursor:string|null};
  permissions:Record<string,IncidentPermissions>;
  options:{entityIds:string[];organizationIds:string[];templates:Array<{id:string;name:string}>;participants:WorkTeamParticipant[]};
  inbox:IncidentInbox;
  result?:{incidentId:string;workId?:string;replayed:boolean};
}
