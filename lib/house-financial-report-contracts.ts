import type { DocumentPreviewKind, LedgerEntry, SectionKey, WorkspaceMeta, WorkStatus } from './contracts.ts';

export type HouseFinancialPeriodKind = 'month' | 'year';
export type HouseFinancialFund = LedgerEntry['fund'];

export interface HouseFinancialReportOptions {
  houseId: string;
  workspaceId: string;
  periodKind: HouseFinancialPeriodKind;
  /** YYYY-MM for a month, YYYY for a year. */
  period: string;
  /** Required: the builder never reads the clock or creates a random identifier. */
  generatedAt: string;
  /** Server-generated permissions, applied to an already authorized projection. */
  permissions?: WorkspaceMeta['permissions'];
  isOwner?: boolean;
  /** Server attestation over the original house hierarchy, never inferred from a filtered projection. */
  scopeCoverage?: 'full' | 'partial';
}

export interface HouseFinancialPeriod {
  kind: HouseFinancialPeriodKind;
  key: string;
  from: string;
  to: string;
  label: string;
}

export interface HouseFinancialWarning {
  code: string;
  message: string;
  fund?: HouseFinancialFund;
  recordIds: string[];
}

export interface HouseFinancialFundReport {
  openingBalance: number | null;
  income: number | null;
  expenses: number | null;
  netMovement: number | null;
  closingBalance: number | null;
  commitmentsRemaining: number | null;
  /** A recorded balance is arithmetic over ledger entries, never a bank balance. */
  balanceStatus: 'calculated' | 'unknown' | 'partial';
  entryCount: number;
  cashEntryCount: number;
  voidedEntryCount: number;
  commitmentCount: number;
  openingEntryIds: string[];
  cashAsOf: string | null;
  commitmentAsOf: string | null;
}

export interface HouseFinancialEntry {
  id: string;
  entityId: string;
  entityName: string;
  fund: HouseFinancialFund;
  kind: LedgerEntry['kind'];
  amount: number;
  date: string;
  title: string;
  source: string;
  version: number;
  workId: string | null;
  commitmentId: string | null;
  acceptedReportId: string | null;
  acceptedReportVersion: number | null;
  voidedAt: string | null;
  voidReason: string | null;
  documentIds: string[];
  role: 'period' | 'balance_basis' | 'commitment_basis';
  recordUrl: string;
}

export interface HouseFinancialCommitment {
  id: string;
  entityId: string;
  fund: HouseFinancialFund;
  title: string;
  date: string;
  amount: number;
  paidAmount: number;
  remainingAmount: number | null;
  status: 'unpaid' | 'partial' | 'paid' | 'voided' | 'unknown';
  paymentIds: string[];
  voidedPaymentIds: string[];
  documentIds: string[];
  workId: string | null;
  source: string;
  recordUrl: string;
}

export interface HouseFinancialWork {
  id: string;
  entityId: string;
  title: string;
  status: WorkStatus;
  dueDate: string;
  acceptedAt: string | null;
  plannedAmount: number | null;
  /** Current work-card value, not added to expenses or treated as a period payment. */
  reportedActualAmount: number | null;
  ledgerExpenses: number | null;
  ledgerExpenseIds: string[];
  estimateId: string | null;
  contractId: string | null;
  acceptedReportId: string | null;
  documentIds: string[];
  source: string;
  version: number;
  recordUrl: string;
}

export interface HouseFinancialDocument {
  id: string;
  entityId: string;
  title: string;
  category: string;
  filename: string;
  mime: string;
  size: number;
  uploadedAt: string;
  source: string;
  version: number;
  previewKind: DocumentPreviewKind | null;
  /** Only references to permitted report records. Storage keys are never exported. */
  linkedRecordIds: string[];
  workId: string | null;
  recordUrl: string;
  downloadUrl: string;
}

export interface HouseFinancialTariff {
  id: string;
  entityId: string;
  title: string;
  service: string;
  providerId: string | null;
  rate: number;
  unit: string;
  validFrom: string;
  validTo: string | null;
  category: string;
  basis: string;
  version: number;
  documentIds: string[];
  recordUrl: string;
}

/** Evidence for one account/fund/statement period; never added to the manual ledger totals. */
export interface HouseFinancialBankReconciliation {
  id: string;
  entityId: string;
  title: string;
  version: number;
  fund: HouseFinancialFund;
  accountLabel: string;
  periodFrom: string;
  periodTo: string;
  coversReportPeriod: boolean;
  amountScope: 'statement_period';
  status: 'open' | 'closed' | 'withdrawn';
  reviewStatus: 'open' | 'closed' | 'stale' | 'withdrawn';
  sourceDocumentId: string;
  sourceDocumentVersion: number;
  sourceSha256: string;
  lineCount: number;
  matchedLineCount: number;
  exceptionLineCount: number;
  unmatchedLineCount: number;
  staleLineCount: number;
  bankCredit: number;
  bankDebit: number;
  bankNetMovement: number;
  matchedCredit: number;
  matchedDebit: number;
  unmatchedLedgerIncome: number | null;
  unmatchedLedgerExpenses: number | null;
  statementOpeningBalance: number | null;
  statementClosingBalance: number | null;
  calculatedStatementClosingBalance: number | null;
  balanceDifference: number | null;
  balanceStatus: 'matched' | 'difference' | 'unknown';
  closeEventId: string | null;
  closedAt: string | null;
  closeStatementVersion: number | null;
  closureOutcome: 'matched' | 'exceptions' | null;
  closeStale: boolean;
  closeStaleReasons: string[];
  linksRestricted: boolean;
  recordUrl: string;
}

export interface HouseFinancialReport {
  format: 'qala-atlas-house-financial-report';
  formatVersion: 1;
  workspaceId: string;
  workspaceRevision: number;
  generatedAt: string;
  house: { id: string; name: string; address: string; typeId: string };
  classification?: { kind: 'training'; label: string };
  period: HouseFinancialPeriod;
  currency: 'KZT';
  financialAccess: 'full' | 'partial';
  funds: Record<HouseFinancialFund, HouseFinancialFundReport>;
  entries: HouseFinancialEntry[];
  commitments: HouseFinancialCommitment[];
  works: HouseFinancialWork[];
  documents: HouseFinancialDocument[];
  tariffs: HouseFinancialTariff[];
  calculations: ReturnType<typeof import('./training-utility-accounting.ts').accountingReportRows>;
  bankReconciliations: HouseFinancialBankReconciliation[];
  warnings: HouseFinancialWarning[];
  basis: {
    scope: 'house_and_descendants';
    financialRecords: 'manual_ledger';
    snapshot: 'current_authorized_projection';
    balances: 'explicit_opening_per_object_and_fund';
    bankReconciled: false;
    voidedEntriesExcluded: true;
    workCardAmountsAddedToExpenses: false;
    tariffRatesAppliedToCharges: boolean;
    officialForm: false;
    submittedExternally: false;
    timeZone: 'Asia/Aqtau';
    requiredSection: SectionKey;
  };
}
