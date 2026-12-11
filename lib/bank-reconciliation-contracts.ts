import type { DocumentRecord, LedgerEntryInput, WorkspaceState } from './contracts.ts';
import type { BankCsvMapping, BankCsvDelimiter, NormalizedBankRow } from './bank-csv.ts';

export type BankFund = 'current' | 'savings';
export type BankStatementStatus = 'open' | 'closed' | 'withdrawn';
export type BankLineStatus = 'unmatched' | 'matched' | 'exception' | 'stale';
export type BankEventKind = 'match' | 'reset' | 'exception' | 'close' | 'reopen' | 'withdraw';

export interface BankStatementLine extends NormalizedBankRow {
  id: string;
  /** Canonical business fields, excluding CSV order and formatting. */
  fingerprint: string;
}

export interface BankStatementImportInput {
  entityId: string;
  fund: BankFund;
  accountLabel: string;
  periodFrom: string;
  periodTo: string;
  openingBalanceMinor: number | null;
  closingBalanceMinor: number | null;
  /** Required when another active statement shares period or transaction rows. */
  overlapReason: string;
}

/** Created by the multipart endpoint, never read from client-supplied JSON. */
export interface TrustedBankImport {
  statementId: string;
  document: DocumentRecord;
  sourceSha256: string;
  rows: NormalizedBankRow[];
  mapping: BankCsvMapping;
  delimiter: BankCsvDelimiter;
}

export interface BankStatement extends BankStatementImportInput {
  id: string;
  currency: 'KZT';
  version: number;
  status: BankStatementStatus;
  sourceDocumentId: string;
  sourceDocumentVersion: number;
  sourceFileName: string;
  sourceSize: number;
  sourceSha256: string;
  normalizedRowsSha256: string;
  sourceMapping: BankCsvMapping;
  sourceDelimiter: BankCsvDelimiter;
  sourceEncoding: 'utf-8';
  overlapStatementIds: string[];
  lines: BankStatementLine[];
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  /** Projection flags; never accepted as stored data. */
  linksRestricted?: boolean;
}

export interface BankLedgerSnapshot {
  id: string;
  entityId: string;
  fund: BankFund;
  kind: 'income' | 'expense';
  version: number;
  amountMinor: number;
  date: string;
  title: string;
  source: string;
  workId: string | null;
  commitmentId: string | null;
  acceptedReportId: string | null;
  acceptedReportVersion: number | null;
}

export interface BankCloseLine {
  lineId: string;
  status: 'matched' | 'exception';
  ledgerEntryId: string | null;
  /** May be null only in a restricted projection or for an exception. */
  ledgerSnapshot: BankLedgerSnapshot | null;
  reason: string;
}

export interface BankReconciliationTotals {
  creditMinor: number;
  debitMinor: number;
  movementMinor: number;
  matchedCreditMinor: number;
  matchedDebitMinor: number;
  exceptionCreditMinor: number;
  exceptionDebitMinor: number;
  ledgerIncomeMinor: number | null;
  ledgerExpenseMinor: number | null;
  ledgerUnmatchedIncomeMinor: number | null;
  ledgerUnmatchedExpenseMinor: number | null;
  expectedClosingMinor: number | null;
  balanceDifferenceMinor: number | null;
  runningBalanceMismatchCount: number;
}

export interface BankCloseSnapshot {
  capturedAt: string;
  statementVersion: number;
  outcome: 'matched' | 'exceptions';
  rows: BankCloseLine[];
  unmatchedLedger: BankLedgerSnapshot[];
  totals: BankReconciliationTotals;
  crossPeriodMatchCount: number;
  /** A supplied opening/closing pair is arithmetic evidence, not bank authentication. */
  balanceStatus: 'matched' | 'difference' | 'unknown';
  sourceSha256: string;
}

/** Separate append-only records keep a statement row bounded as history grows. */
export interface BankReconciliationEvent {
  id: string;
  statementId: string;
  entityId: string;
  statementVersion: number;
  kind: BankEventKind;
  lineId: string | null;
  ledgerEntryId: string | null;
  ledgerSnapshot: BankLedgerSnapshot | null;
  reason: string;
  snapshot: BankCloseSnapshot | null;
  createdAt: string;
  createdBy: string;
  /** Historical references/snapshots can be removed by current access rules. */
  linksRestricted?: boolean;
}

export interface BankReconciliationMeta {
  importEntityIds: string[];
  editableStatementIds: string[];
  generatedAt: string;
}

export type BankReconciliationMutation =
  | { action: 'bank-statement.match'; id: string; version: number; lineId: string; ledgerEntryId: string; ledgerVersion: number; reason: string }
  | { action: 'bank-statement.create-entry'; id: string; version: number; lineId: string; entry: LedgerEntryInput; reason: string }
  | { action: 'bank-statement.reset' | 'bank-statement.exception'; id: string; version: number; lineId: string; reason: string }
  | { action: 'bank-statement.close'; id: string; version: number; workspaceRevision: number; reason: string; acceptDifferences: boolean }
  | { action: 'bank-statement.reopen' | 'bank-statement.withdraw'; id: string; version: number; reason: string };

export type BankState = Pick<WorkspaceState, 'entities' | 'ledger' | 'documents'> & {
  bankStatements?: BankStatement[];
  bankReconciliationEvents?: BankReconciliationEvent[];
};

export interface BankMatchCandidate {
  id: string;
  version: number;
  entityId: string;
  title: string;
  date: string;
  amountMinor: number;
  dateDistance: number;
  referenceMatch: boolean;
}

export interface BankLineView {
  line: BankStatementLine;
  status: BankLineStatus;
  event: BankReconciliationEvent | null;
  ledgerEntryId: string | null;
  ledgerSnapshot: BankLedgerSnapshot | null;
  reason: string;
  staleReason: string | null;
  candidates: BankMatchCandidate[];
  candidateCount: number;
}

export interface BankStatementView {
  statement: BankStatement;
  lines: BankLineView[];
  events: BankReconciliationEvent[];
  totals: BankReconciliationTotals;
  unmatchedLedger: BankLedgerSnapshot[];
  counts: Record<BankLineStatus, number>;
  crossPeriodMatchCount: number;
  balanceStatus: 'matched' | 'difference' | 'unknown';
  hasDifferences: boolean;
  canClose: boolean;
  latestClose: BankReconciliationEvent | null;
  closeStale: boolean;
  closeStaleReasons: string[];
  sourceRestricted: boolean;
  blockingReasons: string[];
  invalidLedgerEntryIds: string[];
}

export const bankStatementStatusLabels: Record<BankStatementStatus, string> = { open: 'На сверке', closed: 'Разбор завершён', withdrawn: 'Отозвана' };
export const bankLineStatusLabels: Record<BankLineStatus, string> = { unmatched: 'Не сопоставлено', matched: 'Сопоставлено', exception: 'Расхождение объяснено', stale: 'Связь требует проверки' };
export const BANK_MAX_STATEMENT_LINES = 1000;
export const BANK_MAX_WORKSPACE_LINES = 10000;
export const BANK_MAX_WORKSPACE_EVENTS = 25000;
export const BANK_MAX_STATEMENT_EVENTS = 5000;
export const BANK_MAX_RECORD_BYTES = 1_500_000;
export const BANK_MAX_AMOUNT_MINOR = 100_000_000_000_000;
export const BANK_MAX_WORKSPACE_RECORD_BYTES = 32 * 1024 * 1024;
