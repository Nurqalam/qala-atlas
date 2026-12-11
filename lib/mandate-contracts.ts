/** Documented grounds for a function. These records confer no platform permission. */
export type MandateFunction = 'chair' | 'acting_chair' | 'council' | 'auditor' | 'representative';
export type MandateBasisKind = 'meeting' | 'council_decision' | 'power_of_attorney' | 'other';
export type MandateStatus = 'draft' | 'submitted' | 'returned' | 'checked';
export type MandateTermState = 'future' | 'current' | 'expired' | 'terminated';
export const mandateFunctionLabels: Record<MandateFunction, string> = { chair: 'Председатель ОСИ', acting_chair: 'И.о. председателя', council: 'Член совета', auditor: 'Ревизор', representative: 'Представитель / доверенность' };
export const mandateBasisLabels: Record<MandateBasisKind, string> = { meeting: 'Решение собрания', council_decision: 'Решение совета', power_of_attorney: 'Доверенность', other: 'Иное основание' };
export const mandateStatusLabels: Record<MandateStatus, string> = { draft: 'Черновик', submitted: 'Подано', returned: 'Возвращено', checked: 'Материалы проверены' };
export const mandateTermLabels: Record<MandateTermState, string> = { future: 'Ещё не началось', current: 'В пределах срока', expired: 'Истекло', terminated: 'Прекращено' };
export interface MandateInput {
  subjectId: string; organizationId: string; houseIds: string[]; functionKind: MandateFunction;
  basisKind: MandateBasisKind; basisDetails: string; basisDate: string; validFrom: string; validTo: string | null;
  scope: string; restrictions: string; documentIds: string[]; multiHouseBasis: string; delegationBasis: string;
  actingReason: string; actingCouncilBasis: string; parentPowerEndsOn: string | null;
}
export type MandateHistoryKind = 'created' | 'updated' | 'submitted' | 'checked' | 'returned' | 'terminated';
export interface MandateHistoryEntry {
  id: string; kind: MandateHistoryKind; at: string; actorLabel: string; reason: string;
  /** Server storage only. Never returned through workspace/export/backlinks. */
  actorPrincipalId?: string; actorParticipantId?: string;
  snapshot?: MandateInput; round?: number; documentIds?: string[]; date?: string; documentsRestricted?: boolean;
  /** Projection-only marker: content belongs to a historical scope no longer available. */
  historyRestricted?: boolean;
}
export interface MandateTermination { date: string; reason: string; documentIds: string[]; documentsRestricted?: boolean; historyRestricted?: boolean }
export interface MandateRecord extends MandateInput {
  id: string; entityId: string; subjectLabel: string; subjectPrincipalId?: string;
  status: MandateStatus; version: number; createdAt: string; updatedAt: string; createdBy: string;
  createdByPrincipalId?: string; clientSubmissionId?: string;
  history: MandateHistoryEntry[]; termination: MandateTermination | null; documentsRestricted?: boolean; historyRestricted?: boolean;
}
export interface MandateEvent { id: string; entityId: string; mandateId: string; mandateVersion: number; kind: MandateHistoryKind; recipientIds: string[]; at: string }
export interface MandateReceipt { id: string; entityId: string; participantId: string; notificationId: string; readAt: string | null }
export interface MandateNotice { id: string; mandateId: string; entityId: string; kind: MandateHistoryKind; title: string; detail: string; at: string; readAt: string | null; actionable: boolean; severity: 'info' | 'warning' | 'danger' | 'success' }
export interface MandatePermissions {
  edit: boolean; submit: boolean; review: boolean; terminate: boolean;
  /** Decision-specific capabilities. Server projections always populate these fields. */
  checkMaterials?: boolean; returnMaterials?: boolean;
}
export interface MandateMeta {
  createHouseIds: string[]; permissions: Record<string, MandatePermissions>; generatedAt: string;
  effectiveHouseIds: Record<string, string[]>; termStates: Record<string, MandateTermState>; selfReviewBlockedIds: string[];
  technicalAccess: Record<string, { state: 'current' | 'unavailable' | 'not_evaluated'; role: string; houseIds: string[]; detail: string }>;
  warnings: Record<string, string[]>; inbox: { items: MandateNotice[]; unreadCount: number; generatedAt: string };
}
export type MandateMutation =
 | { action: 'mandate.create'; version: 0; input: MandateInput; clientSubmissionId: string }
 | { action: 'mandate.update'; id: string; version: number; input: MandateInput }
 | { action: 'mandate.submit'; id: string; version: number }
 | { action: 'mandate.review'; id: string; version: number; decision: 'checked' | 'returned'; reason: string }
 | { action: 'mandate.terminate'; id: string; version: number; date: string; reason: string; documentIds: string[] }
 | { action: 'mandate.inbox.read'; id: string; read: boolean };
