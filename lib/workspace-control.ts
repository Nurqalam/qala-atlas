import type { DocumentRecord, WorkspaceMeta, WorkspaceState } from './contracts.ts';
import type { GovernanceNotice } from './governance-contracts.ts';
import type { RegulatoryNotice } from './regulatory-contracts.ts';
import { getAktauCalendarDate, houseAttentionDate } from './house-attention.ts';
import type { DataReviewFreshnessStatus } from './data-review-contracts.ts';
import { createDataReviewIndex } from './data-review-status.ts';
import { dataReviewSectionLabels } from './data-review-contracts.ts';
import { createBankReconciliationIndex } from './bank-reconciliation-view.ts';

export interface ControlBankStatementItem {
  statementId: string;
  entityId: string;
  title: string;
  fund: 'current' | 'savings';
  version: number;
  periodFrom: string;
  periodTo: string;
  status: 'stale' | 'unresolved' | 'ready_to_close';
  unmatchedCount: number;
  staleCount: number;
  exceptionCount: number;
  unmatchedLedgerCount: number;
  hasDifferences: boolean;
}

export interface ControlDataReviewItem {
  reviewId: string;
  entityId: string;
  title: string;
  status: Exclude<DataReviewFreshnessStatus, 'no_review' | 'confirmed'>;
  dueDate: string | null;
  reviewedEntityVersion: number;
  entityVersion: number;
}

export type ControlDocumentStatus = 'expired' | 'today' | 'expiring';
export interface ControlDocumentItem {
  documentId: string;
  entityId: string;
  title: string;
  category: string;
  version: number;
  validUntil: string;
  daysRemaining: number;
  status: ControlDocumentStatus;
}
export interface WorkspaceControlSummary {
  today: string;
  notices: GovernanceNotice[];
  unreadCount: number;
  documents: ControlDocumentItem[];
  expiredCount: number;
  endingCount: number;
  regulatoryNotices: RegulatoryNotice[];
  regulatoryControlCount: number;
  regulatoryInternalCount: number;
  regulatoryOverdueCount: number;
  dataReviews: ControlDataReviewItem[];
  bankStatements: ControlBankStatementItem[];
}

const DAY_MS = 86_400_000;
const HORIZON_DAYS = 7;

/** The queue contains saved, visible imports only. Empty or unavailable ledgers do not invent imports. */
export function getControlBankStatements(state:Pick<WorkspaceState,'documents'> & Partial<Pick<WorkspaceState,'entities'|'ledger'|'bankStatements'|'bankReconciliationEvents'>>):ControlBankStatementItem[] {
  if(!state.entities||!state.ledger||!state.bankStatements?.length) return [];
  const entities=new Set(state.entities.filter(entity=>entity.status!=='archived').map(entity=>entity.id));
  const documents=new Map(state.documents.map(document=>[document.id,document]));
  const index=createBankReconciliationIndex({...state,entities:state.entities,ledger:state.ledger});
  const result:ControlBankStatementItem[]=[];
  for(const statement of state.bankStatements) {
    const source=documents.get(statement.sourceDocumentId);
    if(!entities.has(statement.entityId)||statement.status==='withdrawn'||!source||source.entityId!==statement.entityId||source.bankStatementId!==statement.id) continue;
    const view=index.view(statement.id,{candidates:false});
    if(!view||statement.status==='closed'&&!view.closeStale) continue;
    result.push({statementId:statement.id,entityId:statement.entityId,title:statement.accountLabel,fund:statement.fund,version:statement.version,
      periodFrom:statement.periodFrom,periodTo:statement.periodTo,status:statement.status==='closed'?'stale':view.canClose?'ready_to_close':'unresolved',
      unmatchedCount:view.counts.unmatched,staleCount:view.counts.stale,exceptionCount:view.counts.exception,
      unmatchedLedgerCount:view.unmatchedLedger.length,hasDifferences:view.hasDifferences});
  }
  const order={stale:0,unresolved:1,ready_to_close:2};
  return result.sort((a,b)=>order[a.status]-order[b.status]||a.periodTo.localeCompare(b.periodTo)||a.statementId.localeCompare(b.statementId));
}

/** Only existing, accessible assessments produce reminders; an empty passport does not create an alert. */
export function getControlDataReviews(state: Pick<WorkspaceState, 'entities' | 'dataReviews'>, now: Date | string): ControlDataReviewItem[] {
  const entities = new Map(state.entities.filter(entity => entity.status !== 'archived').map(entity => [entity.id, entity]));
  const reviewIndex = createDataReviewIndex({ ...state, types: [] });
  const keys = new Set<string>();
  const result: ControlDataReviewItem[] = [];
  for (const review of state.dataReviews || []) {
    const key = JSON.stringify([review.entityId, review.section]);
    if (keys.has(key) || !entities.has(review.entityId)) continue;
    keys.add(key);
    const current = reviewIndex.latestFor(review.entityId, review.section)!;
    const status = reviewIndex.freshnessFor(review.entityId, review.section, now).status;
    if (status === 'no_review' || status === 'confirmed') continue;
    result.push({ reviewId: current.id, entityId: current.entityId, title: dataReviewSectionLabels[current.section], status,
      dueDate: current.nextReviewOn, reviewedEntityVersion: current.reviewedEntityVersion, entityVersion: entities.get(current.entityId)!.version });
  }
  const order: Record<ControlDataReviewItem['status'], number> = { overdue: 0, needs_update: 1, changed: 2, unavailable: 3, due_soon: 4 };
  return result.sort((a, b) => order[a.status] - order[b.status] || (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || a.reviewId.localeCompare(b.reviewId));
}

/** Uses only the document's stated expiry date; upload dates do not imply expiry. */
export function getControlDocumentDeadlines(documents: readonly DocumentRecord[], now: Date | string): ControlDocumentItem[] {
  const todayIndex = Date.parse(getAktauCalendarDate(now) + 'T00:00:00.000Z') / DAY_MS;
  const result: ControlDocumentItem[] = [];
  for (const document of documents) {
    const validUntil = houseAttentionDate(document.validUntil);
    if (!validUntil) continue;
    const daysRemaining = Date.parse(validUntil + 'T00:00:00.000Z') / DAY_MS - todayIndex;
    if (daysRemaining > HORIZON_DAYS) continue;
    result.push({ documentId: document.id, entityId: document.entityId, title: document.title, category: document.category,
      version: document.version, validUntil, daysRemaining,
      status: daysRemaining < 0 ? 'expired' : daysRemaining === 0 ? 'today' : 'expiring' });
  }
  return result.sort((a, b) => a.validUntil.localeCompare(b.validUntil) || a.title.localeCompare(b.title, 'ru') || a.documentId.localeCompare(b.documentId));
}

/** State and metadata must be the server's access-filtered projection. No alerts are inferred from hidden records. */
export function getWorkspaceControlSummary(
  state: Pick<WorkspaceState, 'documents' | 'governanceInstructions' | 'regulatoryCases'> & Partial<Pick<WorkspaceState, 'entities' | 'dataReviews' | 'ledger' | 'bankStatements' | 'bankReconciliationEvents'>>,
  meta: Pick<WorkspaceMeta, 'governance' | 'workInbox' | 'regulatory' | 'bankReconciliation'>,
  now: Date | string = meta.bankReconciliation?.generatedAt || meta.regulatory?.generatedAt || meta.governance?.inbox.generatedAt || meta.workInbox?.generatedAt || new Date(),
): WorkspaceControlSummary {
  const today = getAktauCalendarDate(now);
  const instructionIds = new Set((state.governanceInstructions || []).map(item => item.id));
  // Preserve server ordering and omit a stale notification if its target left the accessible projection.
  const notices = (meta.governance?.inbox.items || []).filter(item => instructionIds.has(item.instructionId));
  const cases = new Map((state.regulatoryCases || []).filter(item => !['closed', 'not_applicable'].includes(item.status)).map(item => [item.id, item]));
  const regulatoryNotices = (meta.regulatory?.notices || []).filter(item => {
    const record = cases.get(item.caseId);
    if (!record || record.entityId !== item.entityId) return false;
    // Ignore a notification from a previous internal plan or a terminal/stale target projection.
    return item.kind === 'control' ? record.dueDate === item.dueDate
      : record.internalDueDate === item.dueDate && record.internalDueDate !== record.dueDate;
  });
  const documents = getControlDocumentDeadlines(state.documents, today);
  return { today, notices, unreadCount: notices.filter(item => !item.readAt).length, documents,
    expiredCount: documents.filter(item => item.status === 'expired').length,
    endingCount: documents.filter(item => item.status !== 'expired').length,
    regulatoryNotices,
    regulatoryControlCount: regulatoryNotices.filter(item => item.kind === 'control').length,
    regulatoryInternalCount: regulatoryNotices.filter(item => item.kind === 'internal').length,
    regulatoryOverdueCount: regulatoryNotices.filter(item => item.daysRemaining < 0).length,
    dataReviews: getControlDataReviews({ entities: state.entities || [], dataReviews: state.dataReviews }, now),
    bankStatements:getControlBankStatements(state) };
}
