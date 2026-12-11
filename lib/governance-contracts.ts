/** Administrative correspondence and meeting records; maintenance remains in WorkOrder. */
export type GovernanceInstructionKind = 'internal' | 'owners_decision' | 'received_order';
export type GovernanceInstructionStatus = 'draft' | 'issued' | 'answered' | 'returned' | 'closed' | 'withdrawn';
export interface GovernanceInstructionInput {
  entityId: string; title: string; kind: GovernanceInstructionKind; description: string; expectedResult: string;
  assigneeId: string | null; dueDate: string; reviewDueDate: string | null; remindDays: number;
  basis: string; documentIds: string[]; meetingId: string | null; workId: string | null;
  authorityName: string; authorityNumber: string; authorityDate: string | null; authorityDueDate: string | null;
}
export interface GovernanceResponse {
  id: string; number: number; text: string; documentIds: string[]; submittedAt: string; submittedBy: string;
  submittedByParticipantId: string; submittedByPrincipalId?: string;
  decision: 'accepted' | 'returned' | null; comment: string; reviewedAt: string | null; reviewedBy: string | null;
}
export interface GovernanceInstruction extends GovernanceInstructionInput {
  id: string; status: GovernanceInstructionStatus; version: number; assigneeLabel: string | null;
  createdAt: string; updatedAt: string; createdBy: string; createdByParticipantId: string; createdByPrincipalId?: string;
  createdByOrganizationId: string | null; issuedAt: string | null; closedAt: string | null;
  responses: GovernanceResponse[]; changeReason: string; documentsRestricted?: boolean; linksRestricted?: boolean;
}
export type GovernanceMeetingStatus = 'draft' | 'announced' | 'recorded' | 'cancelled';
export type GovernanceInitiator = 'chair' | 'management' | 'council' | 'revisor' | 'owners_group' | 'parking_storage_group' | 'inspectorate';
export interface GovernanceMeetingInput {
  entityId: string; title: string; initiator: GovernanceInitiator; initiatorName: string; basis: string;
  format: 'in_person' | 'written' | 'electronic'; scheduledAt: string; votingEndsAt: string | null; location: string;
  agenda: string; noticeDate: string | null; noticeMethod: string; noticeDocumentIds: string[];
  protocolDocumentId: string | null; protocolNumber: string; protocolDate: string | null;
  chair: string; secretary: string; decisions: string; publicationNote: string;
}
export interface GovernanceMeeting extends GovernanceMeetingInput {
  id: string; status: GovernanceMeetingStatus; version: number; createdAt: string; updatedAt: string;
  createdBy: string; createdByParticipantId: string; createdByPrincipalId?: string; createdByOrganizationId: string | null;
  announcedAt: string | null; recordedAt: string | null; cancelReason: string; documentsRestricted?: boolean;
}
export interface GovernanceReceipt { id: string; entityId: string; participantId: string; notificationId: string; readAt: string | null }
export interface GovernanceNotice { id: string; instructionId: string; entityId: string; title: string; detail: string; dueDate: string | null; severity: 'info' | 'warning' | 'danger'; readAt: string | null; at: string }
export interface GovernanceInstructionPermissions { edit: boolean; issue: boolean; respond: boolean; review: boolean; reschedule: boolean; withdraw: boolean }
export interface GovernanceMeetingPermissions { edit: boolean; announce: boolean; record: boolean; cancel: boolean }
export interface GovernanceMeta {
  createEntityIds: string[];
  instructions: Record<string, GovernanceInstructionPermissions>;
  meetings: Record<string, GovernanceMeetingPermissions>;
  inbox: { items: GovernanceNotice[]; unreadCount: number; generatedAt: string };
}
export interface GovernanceParticipant { id: string; label: string; organizationId: string | null; organizationName: string }
export interface GovernanceTeamResponse { entityId: string; participants: GovernanceParticipant[] }
export type GovernanceMutation =
 | { action: 'governance.instruction.save'; id?: string; version: number; input: GovernanceInstructionInput }
 | { action: 'governance.instruction.issue'; id: string; version: number }
 | { action: 'governance.instruction.respond'; id: string; version: number; text: string; documentIds: string[] }
 | { action: 'governance.instruction.review'; id: string; version: number; responseId: string; decision: 'accept' | 'return'; comment: string }
 | { action: 'governance.instruction.reschedule'; id: string; version: number; assigneeId: string; dueDate: string; reviewDueDate: string | null; remindDays: number; reason: string }
 | { action: 'governance.instruction.withdraw'; id: string; version: number; reason: string }
 | { action: 'governance.meeting.save'; id?: string; version: number; input: GovernanceMeetingInput }
 | { action: 'governance.meeting.announce'; id: string; version: number }
 | { action: 'governance.meeting.record'; id: string; version: number }
 | { action: 'governance.meeting.cancel'; id: string; version: number; reason: string }
 | { action: 'governance.inbox.read'; id: string; read: boolean };
