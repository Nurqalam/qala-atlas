import type { CityIncident, IncidentCommandRecord, IncidentEvent, IncidentReceipt, IncidentInbox } from './city-incident-contracts.ts';
import type { RecurringPlan, PlanOccurrence } from './calendar-contracts.ts';
import type { HouseRequest, RequestEvent, RequestReceipt, RequestMeta, RequestMutation } from './request-contracts.ts';
import type { MandateRecord, MandateEvent, MandateReceipt, MandateMeta, MandateMutation } from './mandate-contracts.ts';
import type { Publication, MediaMutation, PublicationPermissions, DocumentPreviewKind } from './media-contracts.ts';
import type { GovernanceInstruction, GovernanceMeeting, GovernanceReceipt, GovernanceMeta, GovernanceMutation } from './governance-contracts.ts';
import type { RegulatoryCase, RegulatoryMeta, RegulatoryMutation } from './regulatory-contracts.ts';
import type { DataReview, DataReviewMeta, DataReviewMutation } from './data-review-contracts.ts';
import type { BankStatement, BankReconciliationEvent, BankReconciliationMeta, BankReconciliationMutation } from './bank-reconciliation-contracts.ts';
export type { BankStatement, BankReconciliationEvent, BankReconciliationMeta, BankReconciliationMutation } from './bank-reconciliation-contracts.ts';
export type { DataReview, DataReviewInput, DataReviewMeta, DataReviewMutation, DataReviewFieldSnapshot, DataReviewFreshness, DataReviewFreshnessStatus } from './data-review-contracts.ts';
import type { DocumentDataClass, DATA_POLICY } from './data-governance.ts';
export type { RegulatoryCase, RegulatoryMeta, RegulatoryMutation } from './regulatory-contracts.ts';
export type { Publication, PublicationInput, PublicationPermissions, MediaMutation, DocumentPreviewKind } from './media-contracts.ts';
export type { GovernanceInstruction, GovernanceMeeting, GovernanceReceipt, GovernanceMeta, GovernanceMutation } from './governance-contracts.ts';

/** Optional diagnostics only; validators keep their ordinary read semantics. */
export type StoredRecordVisitor = (collection: string, id: unknown) => void;
export type FieldValue = string | number | boolean | null;
export type EntityStatus = 'active' | 'attention' | 'planned' | 'archived';
export type Visibility = 'public' | 'members' | 'staff';
export type SectionKey = 'overview' | 'technical' | 'utilities' | 'condition' | 'facade' | 'finance' | 'works' | 'documents' | 'relations' | 'history';
export interface FieldDefinition { key: string; label: string; type: 'text' | 'number' | 'date' | 'boolean' | 'select'; section: SectionKey; unit?: string; required?: boolean; options?: string[] }
export interface ObjectTypeDefinition { id: string; label: string; plural: string; icon: string; color: string; fields: FieldDefinition[]; builtIn: boolean; version: number }
export interface Position3D { x: number; z: number; width: number; depth: number; height: number; rotation?: number }
export interface Entity { id: string; typeId: string; name: string; parentId: string | null; description: string; address: string; status: EntityStatus; visibility: Visibility; data: Record<string, FieldValue>; position?: Position3D; source: string; verified: boolean; updatedAt: string; version: number; createdByOrganizationId?: string | null; createdBy?: string; createdAt?: string }
export interface Relation { id: string; fromId: string; toId: string; type: 'supplies' | 'maintains' | 'owns' | 'measures' | 'located' | 'adjacent' | 'serves'; label: string; source: string; validFrom?: string; validTo?: string; version?: number; updatedAt?: string; history?: RelationHistory[] }
export interface RelationHistory { version: number; at: string; actor: string; fromId: string; toId: string; type: Relation['type']; label: string; source: string; validFrom?: string; validTo?: string; reason: string }
export type WorkStatus = 'planned' | 'in_progress' | 'acceptance' | 'completed';
export interface WorkOrder { id: string; entityId: string; title: string; description: string; status: WorkStatus; priority: 'normal' | 'high'; contractorId: string | null; dueDate: string; plannedAmount: number | null; actualAmount: number; acceptedAt: string | null; source: string; version: number; costsRestricted?: boolean; contractorRestricted?: boolean; defectId?: string | null; estimateId?: string | null; contractId?: string | null; acceptanceDocumentId?: string | null; acceptanceBasis?: string | null; serviceId?: string | null; serviceProcess?: boolean; planSnapshot?: WorkPlanSnapshot; acceptedReportId?: string | null; createdByOrganizationId?: string | null; createdByPrincipalId?: string; createdBy?: string; createdAt?: string; responsibility?: WorkResponsibility; recurrence?: { planId: string; date: string; planVersion: number } }
export interface WorkResponsibilityInput { executorId: string | null; reviewerId: string | null; reviewerDeputyId: string | null; reviewDueDate: string | null }
export interface WorkResponsibility extends WorkResponsibilityInput { executorLabel: string | null; reviewerLabel: string | null; reviewerDeputyLabel: string | null; updatedAt: string; updatedBy: string; reason: string; participantsRestricted?: boolean }
export interface WorkTeamParticipant { id: string; label: string; organizationId: string | null; organizationName: string; role: 'owner' | ViewRole; canExecute: boolean; canReview: boolean }
export interface WorkTeamResponse { workId: string; workVersion: number; canAssign: boolean; participants: WorkTeamParticipant[] }
export type WorkInboxKind = 'assigned' | 'submitted' | 'returned' | 'accepted' | 'due_soon' | 'overdue' | 'review_due_soon' | 'review_overdue';
export interface WorkInboxItem { id: string; workId: string; entityId: string; kind: WorkInboxKind; title: string; detail: string; at: string; readAt: string | null; actionable: boolean; dueDate?: string; severity: 'info' | 'warning' | 'danger' | 'success' }
export interface WorkInbox { items: WorkInboxItem[]; unreadCount: number; generatedAt: string }
/** Server storage only: never included in a workspace response or addressable export. */
export interface WorkEvent { id: string; workId: string; entityId: string; kind: 'assigned' | 'submitted' | 'returned' | 'accepted'; recipientIds: string[]; at: string; workVersion: number }
/** A recipient can change only their own receipt, including virtual deadline items. */
export interface InboxReceipt { id: string; entityId: string; participantId: string; notificationId: string; readAt: string | null }
export type WorkTeamMutation = { action: 'work.assign'; id: string; version: number; responsibility: WorkResponsibilityInput; reason: string } | { action: 'inbox.read'; id: string; read: boolean };
export interface WorkPlanRecordSnapshot { id: string; typeId: string; name: string; version: number; description: string; source: string; data: Record<string, FieldValue>; fields: FieldDefinition[] }
export interface WorkPlanSnapshot { capturedAt: string; workVersion: number; title: string; description: string; dueDate: string; plannedAmount?: number | null; contractorId: string | null; service: WorkPlanRecordSnapshot | null; estimate: WorkPlanRecordSnapshot | null; estimateLines: WorkPlanRecordSnapshot[]; contract: WorkPlanRecordSnapshot | null; costsRestricted?: boolean }
export interface WorkReportInput { periodFrom: string; periodTo: string; performedAt: string; summary: string; result: string; quantity: number | null; unit: string; documentIds: string[] }
export type WorkReportStatus = 'draft' | 'submitted' | 'returned' | 'accepted';
export interface WorkReportRound { number: number; version: number; submittedAt: string; submittedBy: string; submittedByPrincipalId: string; snapshot: WorkReportInput; decision: 'accept' | 'return' | null; comment: string; reviewedAt: string | null; reviewedBy: string | null; reviewedByPrincipalId: string | null; acceptanceDocumentId: string | null }
export interface WorkReport extends WorkReportInput { id: string; workId: string; entityId: string; serviceId: string; status: WorkReportStatus; version: number; createdAt: string; updatedAt: string; createdBy: string; createdByPrincipalId: string; createdByOrganizationId: string | null; submittedAt: string | null; acceptedAt: string | null; rounds: WorkReportRound[]; canEdit?: boolean; canReview?: boolean }
export type ServiceWorkflowMutation =
 | { action: 'work-report.save'; workId: string; workVersion: number; id?: string; version: number; report: WorkReportInput }
 | { action: 'work-report.submit'; id: string; version: number; workVersion: number }
 | { action: 'work-report.review'; id: string; version: number; workVersion: number; decision: 'accept' | 'return'; comment: string; acceptanceDocumentId?: string | null };
export interface DocumentAccessAnchor { kind: 'work' | 'workReport' | 'request' | 'mandate'; id: string }
/** Storage actor IDs and access anchors are omitted from public projections. */
export interface DocumentRevisionMetadata { familyId: string; parentId: string | null; number: number; reason: string; createdBy: string; createdByPrincipalId?: string; createdByMembershipId?: string | null; createdByOrganizationId?: string | null; accessAnchors?: DocumentAccessAnchor[] }
export interface DocumentRecord { id: string; entityId: string; title: string; category: string; filename: string; uploadedAt: string; validUntil: string | null; visibility: Visibility; source: string; fileKey: string | null; mime: string; size: number; version: number; demo?: boolean; workId?: string | null; linkedRecordIds?: string[]; previewKind?: DocumentPreviewKind; dataClass?: DocumentDataClass; bankStatementId?: string; sha256?: string; revision?: DocumentRevisionMetadata; revisionRestricted?: boolean }
/** Server-only durable idempotency receipt; never part of workspace/export projections. */
export interface DocumentCommandRecord { id: string; entityId: string; documentId: string; sourceDocumentId: string | null; principalId: string; membershipId: string | null; payloadSha256: string; expectedHeadId: string | null; expectedVersion: number; at: string }
export interface Tariff { id: string; entityId: string; providerId: string; service: string; rate: number; unit: string; validFrom: string; validTo: string | null; category: string; basis: string; demo: boolean; version?: number; updatedAt?: string; providerRestricted?: boolean }
export interface LedgerEntry { id: string; entityId: string; fund: 'current' | 'savings'; kind: 'opening' | 'income' | 'expense' | 'commitment'; amount: number; date: string; title: string; workId: string | null; source: string; version?: number; voidedAt?: string | null; voidReason?: string | null; createdAt?: string; commitmentId?: string | null; acceptedReportId?: string | null; acceptedReportVersion?: number }
export interface MeterReading { id: string; meterId: string; entityId: string; date: string; value: number; source: string; createdAt: string; version: number; voidedAt: string | null; voidReason: string | null }
export type MeterReadingInput = Pick<MeterReading, 'meterId' | 'date' | 'value' | 'source'>;
export type LedgerEntryInput = Pick<LedgerEntry, 'entityId' | 'fund' | 'kind' | 'amount' | 'date' | 'title' | 'workId' | 'source' | 'commitmentId'>;
export type TariffInput = Omit<Tariff, 'id' | 'demo' | 'version' | 'updatedAt' | 'providerRestricted'>;
export type OperationsMutation =
 | { action: 'tariff.create'; provisionedId?: string; tariff: TariffInput }
 | { action: 'tariff.update'; id: string; version: number; patch: Partial<TariffInput> }
 | { action: 'reading.create'; provisionedId?: string; reading: MeterReadingInput }
 | { action: 'reading.void'; id: string; version: number; reason: string }
 | { action: 'ledger.create'; provisionedId?: string; entry: LedgerEntryInput }
 | { action: 'ledger.void'; id: string; version: number; reason: string };
export interface AuditEntry { id: string; entityId: string | null; action: string; description: string; actor: string; at: string; previous?: unknown; current?: unknown }
export interface OrganizationAssignmentInput { organizationId: string; entityIds: string[]; modules: SectionKey[]; validFrom: string; validTo: string | null; source: string }
export interface OrganizationAssignment extends OrganizationAssignmentInput { id: string; revokedAt: string | null; revokeReason?: string | null; version: number; updatedAt: string; createdBy: string; updatedBy: string }
/** Read-only navigation metadata; never contains incident bodies or grants. */
export interface CaseNavigationReference { id: string; title: string; kind: 'city-incident'; sourceRequestId?: string }
export interface WorkspaceState { caseNavigationReferences?: CaseNavigationReference[]; schemaVersion: 1; revision: number; name: string; mode: 'demo' | 'operational'; entities: Entity[]; relations: Relation[]; types: ObjectTypeDefinition[]; works: WorkOrder[]; documents: DocumentRecord[]; tariffs: Tariff[]; ledger: LedgerEntry[]; readings?: MeterReading[]; audit: AuditEntry[]; organizationAssignments?: OrganizationAssignment[]; workReports?: WorkReport[]; workEvents?: WorkEvent[]; inboxReceipts?: InboxReceipt[]; publications?: Publication[]; governanceInstructions?: GovernanceInstruction[]; governanceMeetings?: GovernanceMeeting[]; governanceReceipts?: GovernanceReceipt[]; regulatoryCases?: RegulatoryCase[]; dataReviews?: DataReview[]; bankStatements?: BankStatement[]; bankReconciliationEvents?: BankReconciliationEvent[]; requests?: HouseRequest[]; requestEvents?: RequestEvent[]; requestReceipts?: RequestReceipt[]; mandates?: MandateRecord[]; mandateEvents?: MandateEvent[]; mandateReceipts?: MandateReceipt[]; recurringPlans?: RecurringPlan[]; planOccurrences?: PlanOccurrence[]; cityIncidents?: CityIncident[]; cityIncidentCommands?: IncidentCommandRecord[]; cityIncidentEvents?: IncidentEvent[]; cityIncidentReceipts?: IncidentReceipt[]; documentCommands?: DocumentCommandRecord[] }
export type ViewRole = 'operator' | 'manager' | 'lift' | 'resident' | 'public';
export interface WorkPermissions { edit: boolean; report: boolean; submit: boolean; review: boolean; assign?: boolean; revise?: boolean; documentUpload?: boolean }
export interface WorkspaceMeta { canWrite: boolean; platformAdmin?: boolean; storage: 'cloud' | 'preview' | 'standalone'; signedIn: boolean; userLabel: string; role: 'owner' | 'viewer' | 'member'; demonstration: boolean; workspaceId?: string; membershipId?: string | null; membershipVersion?: number; isOwner?: boolean; organizationRefs?: Array<{ id: string; name: string }>; organizationId?: string | null; organizationName?: string; assignedEntityIds?: string[]; createPermissions?: Record<string, string[]>; trainingReportRecordIds?: string[]; workPermissions?: Record<string, WorkPermissions>; currentParticipantId?: string; workInbox?: WorkInbox; publicationPermissions?: Record<string, PublicationPermissions>; publicationCreateEntityIds?: string[]; governance?: GovernanceMeta; regulatory?: RegulatoryMeta; dataReview?: DataReviewMeta; bankReconciliation?: BankReconciliationMeta; requests?: RequestMeta; mandates?: MandateMeta; cityIncidents?: {inbox:Pick<IncidentInbox,'items'|'unreadCount'|'generatedAt'> & Partial<Omit<IncidentInbox,'items'|'unreadCount'|'generatedAt'>>}; dataPolicy?: typeof DATA_POLICY; documentRevisionPermissions?: Record<string, {append: boolean; reason?: string}>; houseFinancialScope?: Record<string, 'full' | 'partial'>; permissions?: Record<string, { read: SectionKey[]; edit: SectionKey[]; accept: boolean }> }
export interface WorkspaceResponse { state: WorkspaceState; meta: WorkspaceMeta }
export type WorkRevision = Partial<Pick<WorkOrder, 'title' | 'description' | 'priority' | 'contractorId' | 'dueDate' | 'plannedAmount' | 'defectId' | 'estimateId' | 'contractId' | 'serviceId' | 'source'>>;
export type Mutation =
 | { action: 'organization.assign'; version: number; assignment: OrganizationAssignmentInput }
 | { action: 'organization.revoke'; id: string; version: number; reason: string }
 | { action: 'entity.create'; provisionedId?: string; entity: Omit<Entity,'id'|'version'|'updatedAt'|'verified'|'createdByOrganizationId'|'createdBy'|'createdAt'> }
 | { action: 'entity.update'; id: string; version: number; patch: Partial<Omit<Entity,'id'|'version'|'updatedAt'|'verified'|'createdByOrganizationId'|'createdBy'|'createdAt'>> }
 | { action: 'relation.create'; provisionedId?: string; relation: Omit<Relation,'id'|'version'|'history'|'updatedAt'> }
 | { action: 'relation.update'; id: string; version: number; relation: Omit<Relation,'id'|'version'|'history'|'updatedAt'>; reason: string }
 | { action: 'relation.delete'; id: string; version?: number }
 | { action: 'work.create'; work: Omit<WorkOrder,'id'|'version'|'acceptedAt'|'costsRestricted'|'contractorRestricted'|'acceptanceDocumentId'|'acceptanceBasis'|'serviceProcess'|'planSnapshot'|'acceptedReportId'|'createdByOrganizationId'|'createdByPrincipalId'|'createdBy'|'createdAt'|'responsibility'|'recurrence'> }
 | { action: 'work.revise'; id: string; version: number; patch: WorkRevision }
 | { action: 'work.update'; id: string; version: number; status: WorkStatus; acceptanceDocumentId?: string | null; acceptanceBasis?: string | null }
 | { action: 'type.create'; definition: Omit<ObjectTypeDefinition,'version'|'builtIn'> }
 | { action: 'type.field.add'; typeId: string; version?: number; field: FieldDefinition }
 | { action: 'document.add'; document: Omit<DocumentRecord,'id'|'version'|'uploadedAt'|'bankStatementId'|'revision'|'sha256'> }
 | OperationsMutation
 | ServiceWorkflowMutation
 | WorkTeamMutation
 | MediaMutation
 | GovernanceMutation
 | RegulatoryMutation
 | DataReviewMutation
 | BankReconciliationMutation
 | RequestMutation
 | MandateMutation
 | {action:'incident.read';id:string;read:boolean};
