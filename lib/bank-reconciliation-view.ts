import type { Entity, LedgerEntry } from './contracts.ts';
import { isHouseEntity } from './house-scope.ts';
import { houseAttentionDate } from './house-attention.ts';
import type { BankCloseSnapshot, BankLedgerSnapshot, BankLineView, BankMatchCandidate, BankReconciliationEvent, BankReconciliationTotals, BankState, BankStatement, BankStatementLine, BankStatementView } from './bank-reconciliation-contracts.ts';
import { BANK_MAX_AMOUNT_MINOR } from './bank-reconciliation-contracts.ts';

export interface BankClaim { statementId: string; lineId: string; eventId: string }
export interface BankViewOptions { candidates?: boolean }
export interface BankReconciliationIndex {
  claims: Map<string, BankClaim>;
  view(id: string, options?: BankViewOptions): BankStatementView | null;
}

export const isBankScopeRoot = (entity: Pick<Entity,'typeId'>) => isHouseEntity(entity) || entity.typeId === 'facility';

export function bankHouseScopeIds(state: Pick<BankState, 'entities'>, houseId: string): Set<string> {
  const house = state.entities.find(entity => entity.id === houseId);
  if (!house || !isBankScopeRoot(house)) return new Set();
  const children = new Map<string, Entity[]>();
  for (const entity of state.entities) if (entity.parentId) {
    const rows = children.get(entity.parentId) || []; rows.push(entity); children.set(entity.parentId, rows);
  }
  const seen = new Set<string>(), queue = [houseId];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    if (seen.has(id)) continue;
    seen.add(id);
    for (const entity of children.get(id) || []) if (!isBankScopeRoot(entity)) queue.push(entity.id);
  }
  return seen;
}

/** Existing ledger numbers are accepted only when they represent exact supported tiyn amounts. */
export function bankLedgerMinor(value: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > BANK_MAX_AMOUNT_MINOR / 100) return null;
  const minor = Math.round(value * 100);
  return Number.isSafeInteger(minor) && Math.abs(value * 100 - minor) <= 0.000001 ? minor : null;
}

export function bankLedgerSnapshot(entry: LedgerEntry): BankLedgerSnapshot | null {
  const amountMinor = bankLedgerMinor(entry.amount);
  const validText = (value: unknown, maximum: number) => typeof value === 'string' && !!value.trim() && value.length <= maximum && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value);
  const validId = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\u0000-\u0020\u007f]/u.test(value);
  if (!['income', 'expense'].includes(entry.kind) || entry.voidedAt || amountMinor === null || !houseAttentionDate(entry.date) || entry.date < '1900-01-01'
    || !validId(entry.id) || !validId(entry.entityId) || !['current', 'savings'].includes(entry.fund) || !Number.isSafeInteger(entry.version ?? 1) || (entry.version ?? 1) < 1
    || !validText(entry.title, 200) || !validText(entry.source, 1000) || [entry.workId, entry.commitmentId, entry.acceptedReportId].some(id => id !== undefined && id !== null && !validId(id))
    || entry.acceptedReportVersion !== undefined && (!Number.isSafeInteger(entry.acceptedReportVersion) || entry.acceptedReportVersion < 1 || !entry.acceptedReportId)) return null;
  return { id: entry.id, entityId: entry.entityId, fund: entry.fund, kind: entry.kind as 'income' | 'expense', version: entry.version ?? 1,
    amountMinor, date: entry.date, title: entry.title, source: entry.source, workId: entry.workId ?? null,
    commitmentId: entry.commitmentId ?? null, acceptedReportId: entry.acceptedReportId ?? null, acceptedReportVersion: entry.acceptedReportVersion ?? null };
}

export function bankSnapshotMatches(entry: LedgerEntry | undefined, saved: BankLedgerSnapshot | null): boolean {
  if (!entry || !saved) return false;
  const current = bankLedgerSnapshot(entry);
  return !!current && Object.keys(current).every(key => current[key as keyof BankLedgerSnapshot] === saved[key as keyof BankLedgerSnapshot]);
}

const signed = (line: Pick<BankStatementLine, 'direction' | 'amountMinor'>): number => line.direction === 'credit' ? line.amountMinor : -line.amountMinor;
const dayNumber = (day: string): number => Math.round(Date.parse(day + 'T00:00:00Z') / 86_400_000);
const normalized = (value: string): string => value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('ru');
function exactSum(values: number[]): number {
  const total = values.reduce((sum, value) => sum + BigInt(value), BigInt(0));
  if (total > BigInt(Number.MAX_SAFE_INTEGER) || total < -BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Итог банковской сверки превышает безопасную точность.');
  return Number(total);
}

/** CSV order is retained. A descending statement is checked from its oldest row. */
export function bankStatementArithmetic(statement: Pick<BankStatement, 'lines' | 'openingBalanceMinor' | 'closingBalanceMinor'>) {
  const creditMinor = exactSum(statement.lines.filter(line => line.direction === 'credit').map(line => line.amountMinor));
  const debitMinor = exactSum(statement.lines.filter(line => line.direction === 'debit').map(line => line.amountMinor));
  const movementMinor = exactSum([creditMinor, -debitMinor]);
  const expectedClosingMinor = statement.openingBalanceMinor === null ? null : exactSum([statement.openingBalanceMinor, movementMinor]);
  const balanceDifferenceMinor = expectedClosingMinor === null || statement.closingBalanceMinor === null ? null : exactSum([statement.closingBalanceMinor, -expectedClosingMinor]);
  const ascending = statement.lines.every((line, index, list) => !index || line.bookingDate >= list[index - 1].bookingDate);
  const descending = statement.lines.every((line, index, list) => !index || line.bookingDate <= list[index - 1].bookingDate);
  const mismatches = (rows: BankStatementLine[]) => {
    let count = 0, previousBalance = statement.openingBalanceMinor;
    for (const line of rows) {
      const expected = previousBalance === null ? null : exactSum([previousBalance, signed(line)]);
      if (line.balanceMinor !== null && expected !== null && line.balanceMinor !== expected) count++;
      previousBalance = line.balanceMinor ?? expected;
    }
    if (previousBalance !== null && statement.closingBalanceMinor !== null && previousBalance !== statement.closingBalanceMinor && rows.some(line => line.balanceMinor !== null)) count++;
    return count;
  };
  // For same-day records the file may list either chronological direction.
  const runningBalanceMismatchCount = ascending && descending ? Math.min(mismatches(statement.lines), mismatches([...statement.lines].reverse()))
    : descending ? mismatches([...statement.lines].reverse()) : mismatches(statement.lines);
  return { creditMinor, debitMinor, movementMinor, expectedClosingMinor, balanceDifferenceMinor, runningBalanceMismatchCount };
}

export function createBankReconciliationIndex(state: BankState): BankReconciliationIndex {
  const statements = new Map((state.bankStatements || []).map(statement => [statement.id, statement]));
  const ledger = new Map(state.ledger.map(entry => [entry.id, entry]));
  const events = new Map<string, BankReconciliationEvent[]>(), latest = new Map<string, Map<string, BankReconciliationEvent>>();
  const scopes = new Map<string, Set<string>>();
  const scopeFor = (houseId: string) => { if (!scopes.has(houseId)) scopes.set(houseId, bankHouseScopeIds(state, houseId)); return scopes.get(houseId)!; };
  for (const event of state.bankReconciliationEvents || []) {
    const list = events.get(event.statementId) || []; list.push(event); events.set(event.statementId, list);
    if (event.lineId && ['match', 'reset', 'exception'].includes(event.kind)) {
      const rows = latest.get(event.statementId) || new Map<string, BankReconciliationEvent>(), before = rows.get(event.lineId);
      if (!before || before.statementVersion <= event.statementVersion) rows.set(event.lineId, event);
      latest.set(event.statementId, rows);
    }
  }
  for (const list of events.values()) list.sort((a, b) => a.statementVersion - b.statementVersion || a.id.localeCompare(b.id));
  const claims = new Map<string, BankClaim>(), validClaims = new Set<string>();
  function invalidMatch(statement: BankStatement, line: BankStatementLine, event: BankReconciliationEvent): string | null {
    if (event.linksRestricted || !event.ledgerEntryId || !event.ledgerSnapshot) return 'Связанные сведения недоступны в текущей области доступа.';
    const entry = ledger.get(event.ledgerEntryId);
    if (!entry) return 'Запись журнала больше недоступна.';
    if (entry.voidedAt) return 'Запись журнала аннулирована.';
    if (!scopeFor(statement.entityId).has(entry.entityId) || entry.fund !== statement.fund) return 'Запись журнала относится к другому дому или фонду.';
    if (entry.kind !== (line.direction === 'credit' ? 'income' : 'expense') || bankLedgerMinor(entry.amount) !== line.amountMinor) return 'Направление или сумма записи журнала изменились.';
    if (!bankSnapshotMatches(entry, event.ledgerSnapshot)) return 'Версия или содержание записи журнала изменились.';
    return null;
  }
  for (const statement of statements.values()) if (statement.status !== 'withdrawn') {
    const lines = new Map(statement.lines.map(line => [line.id, line]));
    for (const event of latest.get(statement.id)?.values() || []) if (event.kind === 'match' && event.ledgerEntryId && event.lineId) {
      claims.set(event.ledgerEntryId, { statementId: statement.id, lineId: event.lineId, eventId: event.id });
      const line = lines.get(event.lineId);
      if (line && !invalidMatch(statement, line, event)) validClaims.add(event.ledgerEntryId);
    }
  }
  const cache = new Map<string, BankStatementView>();
  function view(id: string, options: BankViewOptions = {}): BankStatementView | null {
    const statement = statements.get(id);
    if (!statement) return null;
    const cacheKey = id + ':' + (options.candidates !== false);
    if (cache.has(cacheKey)) return cache.get(cacheKey)!;
    const scope = scopeFor(statement.entityId), history = events.get(id) || [];
    const eligible = state.ledger.filter(entry => scope.has(entry.entityId) && entry.fund === statement.fund && !entry.voidedAt && (entry.kind === 'income' || entry.kind === 'expense'));
    const periodLedger = eligible.filter(entry => entry.date >= statement.periodFrom && entry.date <= statement.periodTo);
    const invalidLedger = eligible.filter(entry => !houseAttentionDate(entry.date) || entry.date >= statement.periodFrom && entry.date <= statement.periodTo && !bankLedgerSnapshot(entry));
    const invalidLedgerEntryIds = invalidLedger.map(entry => entry.id);
    const candidateIndex = new Map<string, Map<number, LedgerEntry[]>>();
    if (options.candidates !== false) for (const entry of eligible) {
      const snapshot = bankLedgerSnapshot(entry), amountMinor = snapshot?.amountMinor;
      if (amountMinor === undefined || claims.has(entry.id)) continue;
      const key = entry.kind + ':' + amountMinor, dates = candidateIndex.get(key) || new Map<number, LedgerEntry[]>(), day = dayNumber(entry.date);
      const list = dates.get(day) || []; list.push(entry); dates.set(day, list); candidateIndex.set(key, dates);
    }
    const lines: BankLineView[] = statement.lines.map(line => {
      const event = latest.get(id)?.get(line.id) || null;
      const staleReason = event?.kind === 'match' ? invalidMatch(statement, line, event) : null;
      const status = event?.kind === 'match' ? staleReason ? 'stale' : 'matched' : event?.kind === 'exception' ? 'exception' : 'unmatched';
      const candidates: BankMatchCandidate[] = [];
      if (status === 'unmatched' && options.candidates !== false) {
        const dates = candidateIndex.get((line.direction === 'credit' ? 'income' : 'expense') + ':' + line.amountMinor), day = dayNumber(line.bookingDate);
        const reference = normalized(line.reference);
        for (let offset = -7; offset <= 7; offset++) for (const entry of dates?.get(day + offset) || []) candidates.push({
          id: entry.id, version: entry.version ?? 1, entityId: entry.entityId, title: entry.title, date: entry.date, amountMinor: line.amountMinor,
          dateDistance: Math.abs(offset), referenceMatch: reference.length > 1 && normalized(entry.title + ' ' + entry.source).includes(reference),
        });
        candidates.sort((a, b) => Number(b.referenceMatch) - Number(a.referenceMatch) || a.dateDistance - b.dateDistance || a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
      }
      return { line, status, event, ledgerEntryId: event?.kind === 'match' ? event.ledgerEntryId : null,
        ledgerSnapshot: event?.kind === 'match' ? event.ledgerSnapshot : null, reason: event?.reason || '', staleReason,
        candidates: candidates.slice(0, 20), candidateCount: candidates.length };
    });
    const counts = { unmatched: 0, matched: 0, exception: 0, stale: 0 };
    for (const row of lines) counts[row.status]++;
    const unmatchedLedger = periodLedger.filter(entry => !validClaims.has(entry.id)).map(bankLedgerSnapshot).filter((entry): entry is BankLedgerSnapshot => !!entry);
    const crossPeriodMatchCount = lines.filter(row => row.status === 'matched' && row.ledgerSnapshot && (row.ledgerSnapshot.date < statement.periodFrom || row.ledgerSnapshot.date > statement.periodTo)).length;
    const arithmetic = bankStatementArithmetic(statement), { balanceDifferenceMinor, runningBalanceMismatchCount } = arithmetic;
    let ledgerOverflow = false;
    const ledgerSum = (kind: 'income' | 'expense', unmatched = false): number | null => {
      if (invalidLedger.some(entry => entry.kind === kind)) return null;
      const rows = unmatched ? unmatchedLedger.filter(entry => entry.kind === kind) : periodLedger.filter(entry => entry.kind === kind);
      try { return exactSum(rows.map(entry => 'amountMinor' in entry ? entry.amountMinor : bankLedgerMinor(entry.amount)!)); }
      catch {
        ledgerOverflow = true;
        for (const entry of rows) if (!invalidLedgerEntryIds.includes(entry.id)) invalidLedgerEntryIds.push(entry.id);
        return null;
      }
    };
    const totals: BankReconciliationTotals = { ...arithmetic,
      matchedCreditMinor: exactSum(lines.filter(row => row.status === 'matched' && row.line.direction === 'credit').map(row => row.line.amountMinor)),
      matchedDebitMinor: exactSum(lines.filter(row => row.status === 'matched' && row.line.direction === 'debit').map(row => row.line.amountMinor)),
      exceptionCreditMinor: exactSum(lines.filter(row => row.status === 'exception' && row.line.direction === 'credit').map(row => row.line.amountMinor)),
      exceptionDebitMinor: exactSum(lines.filter(row => row.status === 'exception' && row.line.direction === 'debit').map(row => row.line.amountMinor)),
      ledgerIncomeMinor: ledgerSum('income'), ledgerExpenseMinor: ledgerSum('expense'),
      ledgerUnmatchedIncomeMinor: ledgerSum('income', true), ledgerUnmatchedExpenseMinor: ledgerSum('expense', true) };
    const sourceRestricted = !!statement.linksRestricted || !state.documents.some(document => document.id === statement.sourceDocumentId && document.entityId === statement.entityId);
    const blockingReasons: string[] = [];
    if (counts.unmatched) blockingReasons.push('Остались строки выписки без сопоставления или объяснения.');
    if (counts.stale) blockingReasons.push('Сначала проверьте устаревшие связи с журналом.');
    if (invalidLedger.length) blockingReasons.push('В журнале есть некорректные суммы, даты или записи; завершение сверки недоступно.');
    if (ledgerOverflow) blockingReasons.push('Суммы журнала превышают безопасную точность. Итоги не рассчитаны; завершение сверки недоступно.');
    if (sourceRestricted) blockingReasons.push('Часть исходных сведений или истории недоступна.');
    const balanceStatus = balanceDifferenceMinor === null ? 'unknown' : balanceDifferenceMinor === 0 && runningBalanceMismatchCount === 0 ? 'matched' : 'difference';
    const hasDifferences = counts.exception > 0 || unmatchedLedger.length > 0 || crossPeriodMatchCount > 0 || (balanceDifferenceMinor !== null && balanceDifferenceMinor !== 0) || runningBalanceMismatchCount > 0 || invalidLedgerEntryIds.length > 0;
    const latestClose = history.filter(event => event.kind === 'close').at(-1) || null;
    const closeStaleReasons: string[] = [];
    if (latestClose) {
      if (!latestClose.snapshot || latestClose.linksRestricted) closeStaleReasons.push('Часть сохранённого результата недоступна.');
      if (statement.status !== 'closed') closeStaleReasons.push('После сохранённого результата сверка была открыта повторно или отозвана.');
      if (counts.stale || counts.unmatched) closeStaleReasons.push('Текущие связи больше не подтверждают все сохранённые строки.');
      if (sourceRestricted || invalidLedgerEntryIds.length) closeStaleReasons.push('Текущие сведения не позволяют подтвердить прежний результат.');
      if (latestClose.snapshot && (JSON.stringify(latestClose.snapshot.totals) !== JSON.stringify(totals)
        || JSON.stringify(latestClose.snapshot.unmatchedLedger) !== JSON.stringify(unmatchedLedger)
        || latestClose.snapshot.crossPeriodMatchCount !== crossPeriodMatchCount)) closeStaleReasons.push('После завершения изменился финансовый журнал или его сопоставления.');
    }
    const result: BankStatementView = { statement, lines, events: history, totals, unmatchedLedger, counts, crossPeriodMatchCount, balanceStatus, hasDifferences,
      canClose: statement.status === 'open' && blockingReasons.length === 0, latestClose, closeStale: closeStaleReasons.length > 0,
      closeStaleReasons, sourceRestricted, blockingReasons, invalidLedgerEntryIds };
    cache.set(cacheKey, result); return result;
  }
  return { claims, view };
}

export function buildBankStatementView(state: BankState, id: string, options?: BankViewOptions): BankStatementView | null {
  return createBankReconciliationIndex(state).view(id, options);
}

export function bankCloseSnapshot(view: BankStatementView, capturedAt: string, version: number): BankCloseSnapshot {
  return { capturedAt, statementVersion: version, outcome: view.hasDifferences ? 'exceptions' : 'matched',
    rows: view.lines.map(row => ({ lineId: row.line.id, status: row.status === 'matched' ? 'matched' : 'exception', ledgerEntryId: row.ledgerEntryId,
      ledgerSnapshot: row.ledgerSnapshot ? { ...row.ledgerSnapshot } : null, reason: row.reason })),
    unmatchedLedger: view.unmatchedLedger.map(entry => ({ ...entry })), totals: { ...view.totals }, crossPeriodMatchCount: view.crossPeriodMatchCount,
    balanceStatus: view.balanceStatus, sourceSha256: view.statement.sourceSha256 };
}
