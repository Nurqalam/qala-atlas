import type { WorkspaceState, StoredRecordVisitor } from './contracts.ts';
import type { BankCsvMapping, NormalizedBankRow } from './bank-csv.ts';
import type { BankCloseSnapshot, BankLedgerSnapshot, BankReconciliationEvent, BankReconciliationMutation, BankStatement, BankStatementImportInput, BankStatementLine } from './bank-reconciliation-contracts.ts';
import { BANK_MAX_AMOUNT_MINOR, BANK_MAX_RECORD_BYTES, BANK_MAX_STATEMENT_EVENTS, BANK_MAX_STATEMENT_LINES, BANK_MAX_WORKSPACE_EVENTS, BANK_MAX_WORKSPACE_LINES, BANK_MAX_WORKSPACE_RECORD_BYTES } from './bank-reconciliation-contracts.ts';
import { bankStatementArithmetic, isBankScopeRoot } from './bank-reconciliation-view.ts';
import { houseAttentionDate } from './house-attention.ts';
import { ApiError } from './api-error.ts';

const inputKeys = ['entityId', 'fund', 'accountLabel', 'periodFrom', 'periodTo', 'openingBalanceMinor', 'closingBalanceMinor', 'overlapReason'];
const statementKeys = [...inputKeys, 'id', 'currency', 'version', 'status', 'sourceDocumentId', 'sourceDocumentVersion', 'sourceFileName', 'sourceSize', 'sourceSha256', 'normalizedRowsSha256', 'sourceMapping', 'sourceDelimiter', 'sourceEncoding', 'overlapStatementIds', 'lines', 'createdAt', 'createdBy', 'updatedAt'];
const rowKeys = ['rowNumber', 'bookingDate', 'direction', 'amountMinor', 'reference', 'description', 'balanceMinor'];
const snapshotKeys = ['id', 'entityId', 'fund', 'kind', 'version', 'amountMinor', 'date', 'title', 'source', 'workId', 'commitmentId', 'acceptedReportId', 'acceptedReportVersion'];
const eventKeys = ['id', 'statementId', 'entityId', 'statementVersion', 'kind', 'lineId', 'ledgerEntryId', 'ledgerSnapshot', 'reason', 'snapshot', 'createdAt', 'createdBy'];
const totalsKeys = ['creditMinor', 'debitMinor', 'movementMinor', 'matchedCreditMinor', 'matchedDebitMinor', 'exceptionCreditMinor', 'exceptionDebitMinor', 'ledgerIncomeMinor', 'ledgerExpenseMinor', 'ledgerUnmatchedIncomeMinor', 'ledgerUnmatchedExpenseMinor', 'expectedClosingMinor', 'balanceDifferenceMinor', 'runningBalanceMismatchCount'];

function fail(message: string, code = 'BANK_INPUT'): never { throw new ApiError(422, code, message); }
export function bankInputRecord(value: unknown, allowed: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Object.keys(value).some(key => !allowed.includes(key))) fail('Некорректные поля банковской сверки.');
  return value as Record<string, unknown>;
}
export function bankInputText(value: unknown, label: string, max = 1000, required = true): string {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value) || required && !value.trim()) fail(`${label}: укажите текст до ${max} символов.`);
  return value.trim();
}
export function bankInputId(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 256 || /[\u0000-\u0020\u007f]/u.test(value)) fail('Некорректный идентификатор банковской сверки.');
  return value;
}
function date(value: unknown): string {
  if (typeof value !== 'string' || !houseAttentionDate(value) || value < '1900-01-01') fail('Укажите существующую дату не ранее 1900 года.');
  return value;
}
function timestamp(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) fail('Некорректное время банковской сверки.');
  return value;
}
function integer(value: unknown, minimum = 1, maximum = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) fail('Некорректное целое число в банковской сверке.');
  return value;
}
function hash(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) fail('Некорректный контрольный отпечаток источника.');
  return value;
}
function minor(value: unknown, signed = false): number { return integer(value, signed ? -BANK_MAX_AMOUNT_MINOR : 1, BANK_MAX_AMOUNT_MINOR); }
function balance(value: unknown): number | null { return value === null ? null : minor(value, true); }
function fund(value: unknown): 'current' | 'savings' {
  if (value !== 'current' && value !== 'savings') fail('Выберите текущий или сберегательный фонд.');
  return value;
}
function equal(a: unknown, b: unknown): boolean { return JSON.stringify(a) === JSON.stringify(b); }
export function bankRecordBytes(value: unknown): number { return new TextEncoder().encode(JSON.stringify(value)).byteLength; }

function parseInput(value: Record<string, unknown>): BankStatementImportInput {
  const periodFrom = date(value.periodFrom), periodTo = date(value.periodTo);
  if (periodFrom > periodTo) fail('Начало периода должно быть не позже окончания.');
  return { entityId: bankInputId(value.entityId), fund: fund(value.fund), accountLabel: bankInputText(value.accountLabel, 'Псевдоним счёта', 120),
    periodFrom, periodTo, openingBalanceMinor: balance(value.openingBalanceMinor), closingBalanceMinor: balance(value.closingBalanceMinor),
    overlapReason: bankInputText(value.overlapReason, 'Объяснение пересечения', 1000, false) };
}

export function validateBankStatementImportInput(value: unknown): BankStatementImportInput { return parseInput(bankInputRecord(value, inputKeys)); }

/** Zero-based column indexes are server-validated again even after the CSV preview. */
export function validateBankMapping(value: unknown): BankCsvMapping {
  const record = bankInputRecord(value, ['date', 'amount', 'debit', 'credit', 'description', 'reference', 'balance']);
  const normalized: BankCsvMapping = { date: integer(record.date, 0, 63) };
  for (const key of ['amount', 'debit', 'credit', 'description', 'reference', 'balance'] as const) if (Object.hasOwn(record, key)) normalized[key] = record[key] === null ? null : integer(record[key], 0, 63);
  const signedAmount = normalized.amount !== null && normalized.amount !== undefined;
  const debit = normalized.debit !== null && normalized.debit !== undefined, credit = normalized.credit !== null && normalized.credit !== undefined;
  if (signedAmount ? debit || credit : !debit || !credit) fail('Выберите одну сумму со знаком либо две колонки списания и зачисления.');
  const indexes = Object.values(normalized).filter(value => value !== null);
  if (new Set(indexes).size !== indexes.length) fail('Одна колонка не может выполнять две роли.');
  return normalized;
}

function parseRow(value: Record<string, unknown>): NormalizedBankRow {
  const direction = value.direction;
  if (direction !== 'credit' && direction !== 'debit') fail('Некорректное направление банковской операции.');
  if (typeof value.reference === 'string' && /[\r\n\t]/u.test(value.reference)) fail('Референс банка должен оставаться в одной строке.');
  return { rowNumber: integer(value.rowNumber, 2, 1_048_576), bookingDate: date(value.bookingDate), direction, amountMinor: minor(value.amountMinor),
    reference: bankInputText(value.reference, 'Референс банка', 160, false), description: bankInputText(value.description, 'Назначение платежа', 500, false), balanceMinor: balance(value.balanceMinor) };
}
export function validateNormalizedBankRows(value: unknown, input: BankStatementImportInput): NormalizedBankRow[] {
  if (!Array.isArray(value) || !value.length || value.length > BANK_MAX_STATEMENT_LINES) fail(`Выписка должна содержать от 1 до ${BANK_MAX_STATEMENT_LINES} строк.`, 'BANK_ROW_LIMIT');
  const rows = value.map(item => parseRow(bankInputRecord(item, rowKeys)));
  if (rows.some((row, index) => row.bookingDate < input.periodFrom || row.bookingDate > input.periodTo || index > 0 && row.rowNumber <= rows[index - 1].rowNumber)) fail('Даты строк должны входить в период, а номера — сохранять порядок исходного CSV.');
  if (rows.some(row => row.balanceMinor !== null) && !rows.every((row, index) => !index || row.bookingDate >= rows[index - 1].bookingDate) && !rows.every((row, index) => !index || row.bookingDate <= rows[index - 1].bookingDate)) fail('Для проверки построчных остатков CSV должен идти по датам в прямом или обратном порядке.');
  try { bankStatementArithmetic({ ...input, lines: rows as BankStatementLine[] }); } catch { fail('Итоги выписки превышают безопасную точность.', 'BANK_AMOUNT_LIMIT'); }
  return rows;
}

export function validateBankReconciliationMutation(value: unknown): BankReconciliationMutation {
  const common = ['action', 'id', 'version', 'reason'];
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('action' in value)) fail('Не указано действие сверки.');
  const action = value.action;
  const extra = action === 'bank-statement.match' ? ['lineId', 'ledgerEntryId', 'ledgerVersion'] : action === 'bank-statement.create-entry' ? ['lineId', 'entry'] : action === 'bank-statement.reset' || action === 'bank-statement.exception' ? ['lineId'] : action === 'bank-statement.close' ? ['acceptDifferences', 'workspaceRevision'] : action === 'bank-statement.reopen' || action === 'bank-statement.withdraw' ? [] : null;
  if (!extra) fail('Неизвестное действие банковской сверки.');
  const row = bankInputRecord(value, [...common, ...extra]);
  const parsed = { ...row, id: bankInputId(row.id), version: integer(row.version), reason: bankInputText(row.reason, 'Объяснение', 1000, !['bank-statement.match', 'bank-statement.close'].includes(String(action))) };
  if ('lineId' in parsed) bankInputId(parsed.lineId);
  if (action === 'bank-statement.match') { bankInputId(row.ledgerEntryId); integer(row.ledgerVersion); }
  if (action === 'bank-statement.close' && typeof row.acceptDifferences !== 'boolean') fail('Укажите явное подтверждение расхождений.');
  if (action === 'bank-statement.close') integer(row.workspaceRevision, 0);
  if (action === 'bank-statement.create-entry') bankInputRecord(row.entry, ['entityId', 'fund', 'kind', 'amount', 'date', 'title', 'workId', 'source', 'commitmentId']);
  return parsed as BankReconciliationMutation;
}

function validateSnapshot(value: unknown): asserts value is BankLedgerSnapshot {
  const row = bankInputRecord(value, snapshotKeys);
  if (Object.keys(row).length !== snapshotKeys.length) fail('Неполный снимок финансовой записи.');
  bankInputId(row.id); bankInputId(row.entityId); fund(row.fund); integer(row.version); minor(row.amountMinor); date(row.date);
  if (row.kind !== 'income' && row.kind !== 'expense') fail('Снимок должен относиться к движению денег.');
  bankInputText(row.title, 'Название записи', 200); bankInputText(row.source, 'Источник записи', 1000);
  for (const key of ['workId', 'commitmentId', 'acceptedReportId']) if (row[key] !== null) bankInputId(row[key]);
  if (row.acceptedReportVersion !== null) integer(row.acceptedReportVersion);
  if (row.acceptedReportId === null && row.acceptedReportVersion !== null) fail('Версия акта указана без акта.');
}

function validateClose(value: unknown, statement: BankStatement, event: BankReconciliationEvent, currentLines: Map<string, BankReconciliationEvent>): asserts value is BankCloseSnapshot {
  const row = bankInputRecord(value, ['capturedAt', 'statementVersion', 'outcome', 'rows', 'unmatchedLedger', 'totals', 'crossPeriodMatchCount', 'balanceStatus', 'sourceSha256']);
  if (timestamp(row.capturedAt) !== event.createdAt || row.statementVersion !== event.statementVersion || hash(row.sourceSha256) !== statement.sourceSha256) fail('Снимок результата относится к другой версии или источнику.');
  if (!Array.isArray(row.rows) || row.rows.length !== statement.lines.length || !Array.isArray(row.unmatchedLedger) || row.unmatchedLedger.length > 10000) fail('Неполный снимок результата сверки.');
  const lines = row.rows, ledgerIds = new Set<string>();
  for (let index = 0; index < statement.lines.length; index++) {
    const line = bankInputRecord(lines[index], ['lineId', 'status', 'ledgerEntryId', 'ledgerSnapshot', 'reason']), expected = currentLines.get(statement.lines[index].id);
    if (!expected || !['match', 'exception'].includes(expected.kind) || line.lineId !== statement.lines[index].id || line.status !== (expected.kind === 'match' ? 'matched' : 'exception') || line.ledgerEntryId !== expected.ledgerEntryId || !equal(line.ledgerSnapshot, expected.ledgerSnapshot) || line.reason !== expected.reason) fail('Снимок не соответствует подтверждённым строкам.');
    if (expected.ledgerEntryId) ledgerIds.add(expected.ledgerEntryId);
  }
  const unmatched = row.unmatchedLedger as BankLedgerSnapshot[];
  for (const entry of unmatched) {
    validateSnapshot(entry);
    if (ledgerIds.has(entry.id) || entry.fund !== statement.fund || entry.date < statement.periodFrom || entry.date > statement.periodTo) fail('Некорректный список записей журнала без сопоставления.');
    ledgerIds.add(entry.id);
  }
  const totals = bankInputRecord(row.totals, totalsKeys);
  if (Object.keys(totals).length !== totalsKeys.length) fail('Неполные итоги сверки.');
  for (const [key, value] of Object.entries(totals)) if (value !== null || !['expectedClosingMinor', 'balanceDifferenceMinor'].includes(key)) integer(value, ['movementMinor', 'expectedClosingMinor', 'balanceDifferenceMinor'].includes(key) ? -Number.MAX_SAFE_INTEGER : 0);
  const arithmetic = bankStatementArithmetic(statement);
  for (const [key, value] of Object.entries(arithmetic)) if (totals[key] !== value) fail('Итоги не совпадают с неизменяемыми строками выписки.');
  const sum = (kind: 'match' | 'exception', direction: 'credit' | 'debit') => statement.lines.reduce((total, line) => total + (currentLines.get(line.id)?.kind === kind && line.direction === direction ? line.amountMinor : 0), 0);
  if (totals.matchedCreditMinor !== sum('match', 'credit') || totals.matchedDebitMinor !== sum('match', 'debit') || totals.exceptionCreditMinor !== sum('exception', 'credit') || totals.exceptionDebitMinor !== sum('exception', 'debit')) fail('Некорректное распределение сумм сверки.');
  if (totals.ledgerUnmatchedIncomeMinor !== unmatched.filter(entry => entry.kind === 'income').reduce((total, entry) => total + entry.amountMinor, 0) || totals.ledgerUnmatchedExpenseMinor !== unmatched.filter(entry => entry.kind === 'expense').reduce((total, entry) => total + entry.amountMinor, 0) || Number(totals.ledgerIncomeMinor) < Number(totals.ledgerUnmatchedIncomeMinor) || Number(totals.ledgerExpenseMinor) < Number(totals.ledgerUnmatchedExpenseMinor)) fail('Некорректные итоги финансового журнала.');
  const crossPeriod = [...currentLines.values()].filter(line => line.kind === 'match' && line.ledgerSnapshot && (line.ledgerSnapshot.date < statement.periodFrom || line.ledgerSnapshot.date > statement.periodTo)).length;
  if (row.crossPeriodMatchCount !== crossPeriod) fail('Некорректная проверка дат сопоставления.');
  const balanceStatus = arithmetic.balanceDifferenceMinor === null ? 'unknown' : arithmetic.balanceDifferenceMinor === 0 && !arithmetic.runningBalanceMismatchCount ? 'matched' : 'difference';
  const differences = Number(totals.exceptionCreditMinor) > 0 || Number(totals.exceptionDebitMinor) > 0 || unmatched.length > 0 || crossPeriod > 0 || arithmetic.balanceDifferenceMinor !== null && arithmetic.balanceDifferenceMinor !== 0 || arithmetic.runningBalanceMismatchCount > 0;
  if (row.balanceStatus !== balanceStatus || row.outcome !== (differences ? 'exceptions' : 'matched')) fail('Результат скрывает расхождения или неизвестный баланс.');
  if (differences && !event.reason.trim()) fail('Для завершения с расхождениями требуется объяснение.');
}

/** Stored records remain readable when a ledger is later voided, moved, or unavailable. */
export function validateStoredBankReconciliation(state: Pick<WorkspaceState, 'bankStatements' | 'bankReconciliationEvents' | 'entities' | 'documents'>, visit?:StoredRecordVisitor): void {
  try {
    const statements = state.bankStatements ?? [], events = state.bankReconciliationEvents ?? [];
    if (!Array.isArray(statements) || !Array.isArray(events) || events.length > BANK_MAX_WORKSPACE_EVENTS) fail('Превышен объём истории сверки.');
    const byId = new Map<string, BankStatement>(), documents = new Map(state.documents.map(document => [document.id, document])), documentIds = new Set<string>();
    let lineCount = 0, bytes = 0;
    for (const statement of statements) {
      visit?.('bankStatements',statement?.id);
      const row = bankInputRecord(statement, statementKeys), parsed = parseInput(row), id = bankInputId(row.id);
      if (byId.has(id) || !equal({ ...statement, ...parsed }, statement)) fail('Повторяющаяся или ненормализованная выписка.');
      byId.set(id, statement); integer(row.version); bankInputId(row.sourceDocumentId); integer(row.sourceDocumentVersion); integer(row.sourceSize, 1, 1_048_576);
      bankInputText(row.sourceFileName, 'Имя файла', 255); hash(row.sourceSha256); hash(row.normalizedRowsSha256); validateBankMapping(row.sourceMapping);
      if (row.currency !== 'KZT' || row.sourceEncoding !== 'utf-8' || ![',', ';', '\t'].includes(String(row.sourceDelimiter)) || !['open', 'closed', 'withdrawn'].includes(String(row.status))) fail('Некорректные параметры выписки.');
      timestamp(row.createdAt); timestamp(row.updatedAt); bankInputText(row.createdBy, 'Автор', 180);
      if (statement.updatedAt < statement.createdAt || !state.entities.some(entity => entity.id === statement.entityId && isBankScopeRoot(entity))) fail('Исходный объект выписки отсутствует.');
      if (!Array.isArray(row.overlapStatementIds) || new Set(row.overlapStatementIds).size !== row.overlapStatementIds.length) fail('Некорректные ссылки на пересечения.');
      for (const overlapId of row.overlapStatementIds) if (bankInputId(overlapId) === id) fail('Выписка не может пересекаться сама с собой.');
      if (row.overlapStatementIds.length && !parsed.overlapReason) fail('Отсутствует объяснение пересечения выписок.');
      if (!Array.isArray(row.lines)) fail('Отсутствуют строки выписки.');
      const parsedRows = validateNormalizedBankRows(statement.lines.map(line => {
        const item = bankInputRecord(line, [...rowKeys, 'id', 'fingerprint']); bankInputId(item.id); hash(item.fingerprint);
        return Object.fromEntries(rowKeys.map(key => [key, item[key]]));
      }), parsed);
      if (new Set(statement.lines.map(line => line.id)).size !== statement.lines.length || statement.lines.some((line, index) => !equal({ ...line, ...parsedRows[index] }, line))) fail('Повторяющиеся или ненормализованные строки выписки.');
      lineCount += statement.lines.length;
      const document = documents.get(statement.sourceDocumentId);
      if (!document || documentIds.has(document.id) || document.bankStatementId !== statement.id || document.entityId !== statement.entityId || document.visibility !== 'staff'
        || typeof document.fileKey !== 'string' || !document.fileKey || document.fileKey.length > 2048 || /[\u0000-\u001f\u007f]/u.test(document.fileKey) || document.demo
        || document.version !== statement.sourceDocumentVersion || document.filename !== statement.sourceFileName || document.size !== statement.sourceSize
        || document.mime !== 'text/csv' || !/\.csv$/iu.test(document.filename) || document.uploadedAt !== statement.createdAt || !['operational', 'public_source'].includes(document.dataClass || '')
        || document.workId || document.linkedRecordIds?.some(link => link !== statement.id)) fail('Оригинал выписки отсутствует либо его привязка изменена.');
      bankInputText(document.source, 'Источник выписки', 1500); bankInputText(document.title, 'Название оригинала', 1000); bankInputText(document.category, 'Категория оригинала', 180);
      documentIds.add(document.id);
      const size = bankRecordBytes(statement); if (size > BANK_MAX_RECORD_BYTES) fail('Слишком большой документ выписки.'); bytes += size;
    }
    if (lineCount > BANK_MAX_WORKSPACE_LINES) fail('Превышен лимит строк выписок в пространстве.');
    for (const statement of statements) if (statement.overlapStatementIds.some(id => !byId.has(id))) fail('Историческая ссылка на выписку отсутствует.');
    for (const document of state.documents) if (document.bankStatementId !== undefined && (!byId.has(document.bankStatementId) || byId.get(document.bankStatementId)!.sourceDocumentId !== document.id)) fail('Оригинал не связан с сохранённой выпиской.');
    const history = new Map<string, BankReconciliationEvent[]>(), eventIds = new Set<string>();
    for (const event of events) {
      visit?.('bankReconciliationEvents',event?.id);
      const row = bankInputRecord(event, eventKeys), statement = byId.get(bankInputId(row.statementId));
      const id = bankInputId(row.id);
      if (eventIds.has(id) || !statement || event.entityId !== statement.entityId) fail('Некорректная привязка события сверки.');
      eventIds.add(id); integer(row.statementVersion, 2); timestamp(row.createdAt); bankInputText(row.createdBy, 'Автор', 180);
      if (bankInputText(row.reason, 'Объяснение', 1000, false) !== event.reason) fail('Ненормализованное объяснение.');
      if (!['match', 'reset', 'exception', 'close', 'reopen', 'withdraw'].includes(String(row.kind))) fail('Неизвестное сохранённое событие.');
      for (const key of ['lineId', 'ledgerEntryId']) if (row[key] !== null) bankInputId(row[key]);
      if (row.ledgerSnapshot !== null) validateSnapshot(row.ledgerSnapshot);
      const list = history.get(statement.id) || []; list.push(event); history.set(statement.id, list);
      const size = bankRecordBytes(event); if (size > BANK_MAX_RECORD_BYTES) fail('Слишком большой снимок результата сверки.'); bytes += size;
    }
    if (bytes > BANK_MAX_WORKSPACE_RECORD_BYTES) fail('Превышен безопасный объём сохранённой сверки.');
    const claims = new Set<string>(), activeHashes = new Set<string>(), normalizedHashes = new Set<string>();
    for (const statement of statements) {
      visit?.('bankStatements',statement?.id);
      const list = history.get(statement.id) || [], lines = new Map<string, BankReconciliationEvent>(), lineIds = new Set(statement.lines.map(line => line.id));
      let status: BankStatement['status'] = 'open', at = statement.createdAt;
      if (list.length > BANK_MAX_STATEMENT_EVENTS || statement.version !== list.length + 1) fail('Некорректная версия истории выписки.');
      for (let index = 0; index < list.length; index++) {
        const event = list[index];
        if (event.statementVersion !== index + 2 || event.createdAt < at || status === 'withdrawn') fail('История выписки нарушает порядок версий.');
        at = event.createdAt;
        if (['match', 'reset', 'exception'].includes(event.kind)) {
          if (status !== 'open' || !event.lineId || !lineIds.has(event.lineId) || event.snapshot !== null) fail('Недопустимое изменение строки закрытой выписки.');
          const previous = lines.get(event.lineId), line = statement.lines.find(line => line.id === event.lineId)!;
          if (event.kind === 'match') {
            if (previous && previous.kind !== 'reset' || !event.ledgerEntryId || !event.ledgerSnapshot || event.ledgerSnapshot.id !== event.ledgerEntryId || event.ledgerSnapshot.fund !== statement.fund || event.ledgerSnapshot.kind !== (line.direction === 'credit' ? 'income' : 'expense') || event.ledgerSnapshot.amountMinor !== line.amountMinor || event.ledgerSnapshot.date !== line.bookingDate && !event.reason) fail('Некорректное подтверждение сопоставления.');
          } else {
            if (event.ledgerEntryId !== null || event.ledgerSnapshot !== null || !event.reason || (event.kind === 'reset' ? !previous || previous.kind === 'reset' : previous && previous.kind !== 'reset')) fail('Некорректное объяснение или отмена сопоставления.');
          }
          lines.set(event.lineId, event);
        } else {
          if (event.lineId !== null || event.ledgerEntryId !== null || event.ledgerSnapshot !== null) fail('Событие выписки не должно менять отдельную строку.');
          if (event.kind === 'close') {
            if (status !== 'open') fail('Выписка уже закрыта.');
            validateClose(event.snapshot, statement, event, lines); status = 'closed';
          } else {
            if (event.snapshot !== null || !event.reason || event.kind === 'reopen' && status !== 'closed') fail('Некорректное повторное открытие или отзыв.');
            status = event.kind === 'withdraw' ? 'withdrawn' : 'open';
          }
        }
      }
      if (status !== statement.status || at !== statement.updatedAt) fail('Состояние выписки не соответствует её истории.');
      if (status !== 'withdrawn') {
        const normalizedKey = [statement.entityId, statement.fund, statement.accountLabel.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase(), statement.normalizedRowsSha256].join('|');
        if (activeHashes.has(statement.sourceSha256) || normalizedHashes.has(normalizedKey)) fail('Повторный активный импорт выписки.');
        activeHashes.add(statement.sourceSha256); normalizedHashes.add(normalizedKey);
        for (const event of lines.values()) if (event.kind === 'match' && event.ledgerEntryId) {
          if (claims.has(event.ledgerEntryId)) fail('Запись журнала сопоставлена более чем одной строке.');
          claims.add(event.ledgerEntryId);
        }
      }
    }
  } catch {
    throw new ApiError(500, 'BANK_STORAGE', 'Не удалось проверить сохранённую историю банковской сверки.');
  }
}

/** Enforced by the repository for every write, including writes from other modules. */
export function assertBankReconciliationAppendOnly(previous: Pick<WorkspaceState, 'bankStatements' | 'bankReconciliationEvents' | 'documents'>, next: Pick<WorkspaceState, 'bankStatements' | 'bankReconciliationEvents' | 'documents'>): void {
  const before = previous.bankStatements || [], after = next.bankStatements || [], oldEvents = previous.bankReconciliationEvents || [], newEvents = next.bankReconciliationEvents || [];
  const immutable = (statement: BankStatement) => Object.fromEntries(Object.entries(statement).filter(([key]) => !['version', 'status', 'updatedAt'].includes(key)));
  if (after.length < before.length || before.some((statement, index) => !after[index] || !equal(immutable(statement), immutable(after[index]))) || newEvents.length < oldEvents.length || oldEvents.some((event, index) => !equal(event, newEvents[index]))) fail('Источник, строки и прежние результаты банковской сверки неизменяемы.', 'BANK_IMMUTABLE');
  const nextDocuments = new Map(next.documents.map(document => [document.id, document]));
  for (const statement of before) {
    const document = previous.documents.find(document => document.id === statement.sourceDocumentId);
    if (!document || !equal(document, nextDocuments.get(statement.sourceDocumentId))) fail('Оригинал банковской выписки нельзя изменить, заменить или удалить.', 'BANK_SOURCE_IMMUTABLE');
  }
  const oldDocumentIds = new Set(previous.documents.map(document => document.id));
  for (const statement of after.slice(before.length)) if (oldDocumentIds.has(statement.sourceDocumentId)) fail('Импорт создаёт новый оригинал атомарно со сверкой.', 'BANK_SOURCE_IMMUTABLE');
}
