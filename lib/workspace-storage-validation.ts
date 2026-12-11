// One read-time contract shared by the Worker repository and the local archive.
// It does not normalize data, run transitions, or evaluate current permissions.
import type { WorkspaceState, StoredRecordVisitor } from './contracts.ts';
import { validateStoredIncidents } from './city-incidents.ts';
import { validateStoredPlans } from './recurring-plans.ts';
import { validateStoredMandates } from './mandates.ts';
import { validateStoredRequests } from './requests.ts';
import { validateStoredDataReviews } from './data-review-validation.ts';
import { validateStoredBankReconciliation } from './bank-reconciliation-validation.ts';
import { validateStoredDocuments } from './document-revisions.ts';

export const WORKSPACE_COLLECTIONS = ['works','documents','tariffs','ledger','audit','readings','organizationAssignments','workReports','workEvents','inboxReceipts','publications','governanceInstructions','governanceMeetings','governanceReceipts','regulatoryCases','dataReviews','bankStatements','bankReconciliationEvents','requests','requestEvents','requestReceipts','mandates','mandateEvents','mandateReceipts','recurringPlans','planOccurrences','cityIncidents','cityIncidentCommands','cityIncidentEvents','cityIncidentReceipts','documentCommands'] as const;
export type WorkspaceCollection = typeof WORKSPACE_COLLECTIONS[number];

export const STORED_WORKSPACE_CHECKS = [
  { collection: 'documents', validate: validateStoredDocuments, reason: 'Нарушены оригиналы, контрольные суммы, редакции или подтверждённые операции документа.' },
  { collection: 'cityIncidents', validate: validateStoredIncidents, reason: 'Нарушены параметры, версии, история или связи случая.' },
  { collection: 'recurringPlans', validate: validateStoredPlans, reason: 'Нарушены параметры, статус, версия, история или связи плана.' },
  { collection: 'mandates', validate: validateStoredMandates, reason: 'Нарушены материалы, статус, версия или история основания.' },
  { collection: 'requests', validate: validateStoredRequests, reason: 'Нарушены параметры, статус, версия, история или события обращения.' },
  { collection: 'dataReviews', validate: validateStoredDataReviews, reason: 'Нарушены параметры, версия или сохранённый снимок проверки актуальности.' },
  { collection: 'bankStatements', validate: validateStoredBankReconciliation, reason: 'Нарушены параметры, версия, оригинал или история банковской сверки.' },
] as const;

export function validateWorkspaceStorage(state: WorkspaceState, visit?: StoredRecordVisitor): void {
  for (const check of STORED_WORKSPACE_CHECKS) check.validate(state, visit);
}
