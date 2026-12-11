/** Private house correspondence. A platform role is not proof of ownership or legal representation. */
export type RequestKind = 'general' | 'maintenance' | 'protocol_copy' | 'financial_documents';
export type RequestApplicantRelation = 'owner' | 'representative' | 'tenant' | 'other';
export type RequestStatus = 'submitted' | 'in_progress' | 'needs_info' | 'answered' | 'closed';
export type RequestBasisDecision = 'pending' | 'confirmed' | 'insufficient' | 'not_required';

export const requestKindLabels: Record<RequestKind, string> = {
  general: 'Общий вопрос', maintenance: 'Обслуживание и ремонт', protocol_copy: 'Копия протокола', financial_documents: 'Финансовые документы',
};
export const requestStatusLabels: Record<RequestStatus, string> = {
  submitted: 'Поступило', in_progress: 'В работе', needs_info: 'Нужны сведения', answered: 'Ответ подготовлен', closed: 'Закрыто заявителем',
};
export const requestRelationLabels: Record<RequestApplicantRelation, string> = {
  owner: 'Собственник', representative: 'Представитель', tenant: 'Наниматель / арендатор', other: 'Иное отношение',
};
export interface RequestInput {
  entityId: string; kind: RequestKind; title: string; text: string;
  applicantRelation: RequestApplicantRelation; relationBasis: string;
}
export interface RequestRuleSnapshot {
  ruleId: string; title: string; sourceUrl: string; article: string; period: string;
  capturedAt: string; applicability: string; calculation: 'manual';
}
export type RequestHistoryKind = 'submitted' | 'assigned' | 'basis_confirmed' | 'basis_insufficient' | 'info_requested' | 'supplemented' | 'responded' | 'closed' | 'reopened';
export interface RequestHistoryEntry {
  id: string; kind: RequestHistoryKind; at: string; text: string;
  actorRole: 'applicant' | 'handler' | 'owner'; actorLabel: string;
  /** Server storage only. Projections always remove these identity references. */
  actorPrincipalId?: string; actorParticipantId?: string;
  assigneeId?: string; assigneeLabel?: string; dueDate?: string; deadlineBasis?: string;
  documentIds?: string[]; documentsRestricted?: boolean;
}
export interface HouseRequest extends RequestInput {
  id: string; status: RequestStatus; version: number; createdAt: string; updatedAt: string;
  applicantId: string; applicantLabel: string;
  /** Server storage only; never part of a workspace response or export. */
  applicantPrincipalId?: string; assigneePrincipalId?: string | null;
  /** Server-only idempotency key, scoped to the authenticated applicant. */
  submissionId?: string;
  assigneeId: string | null; assigneeLabel: string | null; assigneeOrganizationId: string | null;
  dueDate: string | null; deadlineBasis: string; basisDecision: RequestBasisDecision; basisReason: string;
  ruleSnapshot: RequestRuleSnapshot | null; history: RequestHistoryEntry[];
  documentsRestricted?: boolean;
}
/** Server-only recipients; notices are separately projected against current access. */
export interface RequestEvent {
  id: string; entityId: string; requestId: string; requestVersion: number;
  kind: RequestHistoryKind; recipientIds: string[]; at: string;
}
/** Server-only read state, owned by one authenticated participant. */
export interface RequestReceipt { id: string; entityId: string; participantId: string; notificationId: string; readAt: string | null }
export interface RequestNotice {
  id: string; requestId: string; entityId: string; kind: RequestHistoryKind | 'due_soon' | 'overdue';
  title: string; detail: string; at: string; readAt: string | null; actionable: boolean;
  dueDate?: string; severity: 'info' | 'warning' | 'danger' | 'success';
}
export interface RequestPermissions {
  assign: boolean; reviewBasis: boolean; requestInfo: boolean; supplement: boolean;
  respond: boolean; close: boolean; reopen: boolean;
}
export interface RequestMeta {
  createEntityIds: string[]; permissions: Record<string, RequestPermissions>; generatedAt: string;
  inbox: { items: RequestNotice[]; unreadCount: number; generatedAt: string };
}
export interface RequestParticipant { id: string; label: string; organizationId: string | null; organizationName: string }
export interface RequestTeamResponse { entityId: string; participants: RequestParticipant[] }
export type RequestMutation =
 | { action: 'request.submit'; version: 0; input: RequestInput; clientSubmissionId?: string }
 | { action: 'request.assign'; id: string; version: number; assigneeId: string; dueDate: string; deadlineBasis: string; reason: string }
 | { action: 'request.basis.review'; id: string; version: number; decision: 'confirmed' | 'insufficient'; reason: string }
 | { action: 'request.info'; id: string; version: number; text: string }
 | { action: 'request.supplement'; id: string; version: number; text: string }
 | { action: 'request.respond'; id: string; version: number; text: string; documentIds?: string[] }
 | { action: 'request.close'; id: string; version: number; text: string }
 | { action: 'request.reopen'; id: string; version: number; text: string }
 | { action: 'request.inbox.read'; id: string; read: boolean };
