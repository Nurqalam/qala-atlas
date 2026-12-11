import type { AuditEntry, LedgerEntry, WorkspaceState } from './contracts.ts';
import type { WorkspaceSession } from './membership-contracts.ts';
import type { NormalizedBankRow } from './bank-csv.ts';
import type { BankReconciliationEvent, BankReconciliationMeta, BankReconciliationMutation, BankStatement, BankStatementImportInput, BankStatementLine, TrustedBankImport } from './bank-reconciliation-contracts.ts';
import { BANK_MAX_RECORD_BYTES, BANK_MAX_STATEMENT_EVENTS, BANK_MAX_WORKSPACE_EVENTS, BANK_MAX_WORKSPACE_LINES, BANK_MAX_WORKSPACE_RECORD_BYTES } from './bank-reconciliation-contracts.ts';
import { bankCloseSnapshot, bankHouseScopeIds, bankLedgerMinor, bankLedgerSnapshot, createBankReconciliationIndex } from './bank-reconciliation-view.ts';
import { bankInputId, bankInputRecord, bankInputText, bankRecordBytes, validateBankMapping, validateBankReconciliationMutation, validateBankStatementImportInput, validateNormalizedBankRows, validateStoredBankReconciliation } from './bank-reconciliation-validation.ts';
import { authorizeMutation, canEditBankStatement, canReadHouseFinanceScope, permitted } from './workspace-policy.ts';
import { validateDocumentDataClass } from './data-governance.ts';
import { isBankScopeRoot } from './bank-reconciliation-view.ts';
import { applyOperationsMutation } from './operations.ts';
import { ApiError } from './api-error.ts';

function fail(message: string, code = 'BANK_INPUT', status = 422): never { throw new ApiError(status, code, message); }
const canonicalText = (value: string) => value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('ru');
const canonicalRow = (row: NormalizedBankRow) => [row.bookingDate, row.direction, row.amountMinor, canonicalText(row.reference), canonicalText(row.description)];
const sha256 = async (value: string): Promise<string> => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), byte => byte.toString(16).padStart(2, '0')).join('');
function timestamp(value: string): string {
  if (!Number.isFinite(Date.parse(value))) fail('Некорректное время сверки.');
  return new Date(value).toISOString();
}
function authorLabel(session: WorkspaceSession): string {
  const label = session.actor.replace(/[\u0000-\u001f\u007f]/gu, '').trim().slice(0, 180);
  return label && !label.includes(session.principalId) ? label : session.isOwner ? 'Владелец пространства' : 'Участник рабочего пространства';
}
function audit(statement: BankStatement, action: string, actor: string, at: string, event?: BankReconciliationEvent): AuditEntry {
  const descriptions: Record<string, string> = {
    'bank-statement.import': 'Загружен оригинал банковской выписки; автоматические проводки и сопоставления не выполнялись.',
    'bank-statement.match': 'Пользователь подтвердил сопоставление строки выписки с записью журнала.',
    'bank-statement.create-entry': 'По явному действию пользователя создана запись журнала и сопоставлена со строкой выписки.',
    'bank-statement.reset': 'Сопоставление или объяснение строки отменено с сохранением истории.',
    'bank-statement.exception': 'Расхождение по строке выписки объяснено пользователем.',
    'bank-statement.close': 'Сохранён неизменяемый результат разбора банковской выписки.',
    'bank-statement.reopen': 'Сверка повторно открыта; прежний результат сохранён.',
    'bank-statement.withdraw': 'Импорт выписки отозван; оригинал и история сохранены.',
  };
  return { id: 'audit-' + crypto.randomUUID(), entityId: statement.entityId, action, description: descriptions[action], actor, at,
    current: { id: statement.id, version: statement.version, status: statement.status, ...(event ? { eventId: event.id, kind: event.kind, lineId: event.lineId } : {}) } };
}

export function canImportBankStatement(state: WorkspaceState, session: WorkspaceSession, houseId: string, now = new Date().toISOString()): boolean {
  return state.entities.some(entity => entity.id === houseId && isBankScopeRoot(entity) && entity.status !== 'archived')
    && canReadHouseFinanceScope(state, session, houseId, now)
    && permitted(state, session, houseId, 'finance', 'edit', now)
    && permitted(state, session, houseId, 'documents', 'read', now)
    && permitted(state, session, houseId, 'documents', 'edit', now);
}
export function bankReconciliationMeta(state: WorkspaceState, session: WorkspaceSession, now = new Date().toISOString()): BankReconciliationMeta {
  return { importEntityIds: state.entities.filter(entity => isBankScopeRoot(entity) && canImportBankStatement(state, session, entity.id, now)).map(entity => entity.id),
    editableStatementIds: (state.bankStatements || []).filter(statement => statement.status !== 'withdrawn' && canEditBankStatement(state, session, statement, now)).map(statement => statement.id), generatedAt: now };
}

/** Keep room for a final reopen/withdraw; history is never deleted to free capacity. */
function ensureCapacity(state: WorkspaceState, action: 'import' | BankReconciliationEvent['kind'], id: string): void {
  const statements = state.bankStatements || [], events = state.bankReconciliationEvents || [], active = statements.filter(statement => statement.status !== 'withdrawn').length;
  if (statements.reduce((count, statement) => count + statement.lines.length, 0) > BANK_MAX_WORKSPACE_LINES) fail('В пространстве достигнут лимит 10 000 строк банковских выписок.', 'BANK_CAPACITY');
  const statementEvents = events.filter(event => event.statementId === id).length;
  const ownReserve = action === 'withdraw' ? 0 : action === 'reopen' ? 1 : 2;
  const reserve = Math.max(0, active * 2 - (action === 'reopen' ? 1 : 0));
  if (statementEvents > BANK_MAX_STATEMENT_EVENTS - ownReserve || events.length > BANK_MAX_WORKSPACE_EVENTS - reserve) fail('Достигнут лимит истории банковской сверки. История сохранена; доступен отзыв импорта.', 'BANK_CAPACITY');
  let bytes = 0;
  for (const record of [...statements, ...events]) {
    const size = bankRecordBytes(record);
    if (size > BANK_MAX_RECORD_BYTES) fail('Результат сверки превышает допустимый размер одной записи.', 'BANK_CAPACITY');
    bytes += size;
  }
  if (bytes > BANK_MAX_WORKSPACE_RECORD_BYTES - Math.max(0, active * 16_384 - (action === 'reopen' ? 8192 : 0))) fail('Достигнут лимит объёма банковской сверки. История сохранена; доступен отзыв импорта.', 'BANK_CAPACITY');
}

/** The original bytes and SHA are produced by the trusted multipart route, never by JSON mutations. */
export async function importBankStatement(state: WorkspaceState, session: WorkspaceSession, input: BankStatementImportInput, source: TrustedBankImport, now = new Date().toISOString()): Promise<WorkspaceState> {
  const value = validateBankStatementImportInput(input), createdAt = timestamp(now);
  if (!canImportBankStatement(state, session, value.entityId, createdAt)) fail('Для импорта нужны полный доступ к финансам дома и его составных частей, редактирование финансов и документов дома.', 'BANK_ACCESS', 403);
  bankInputRecord(source, ['statementId', 'document', 'sourceSha256', 'rows', 'mapping', 'delimiter']);
  const id = bankInputId(source.statementId), rows = validateNormalizedBankRows(source.rows, value), mapping = validateBankMapping(source.mapping);
  const document = source.document;
  bankInputRecord(document, ['id', 'entityId', 'title', 'category', 'filename', 'uploadedAt', 'validUntil', 'visibility', 'source', 'fileKey', 'mime', 'size', 'version', 'demo', 'workId', 'linkedRecordIds', 'previewKind', 'dataClass', 'bankStatementId']);
  bankInputId(document.id); bankInputText(document.filename, 'Имя файла', 255); bankInputText(document.source, 'Источник выписки', 1500);
  if (typeof source.sourceSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(source.sourceSha256) || ![',', ';', '\t'].includes(source.delimiter)) fail('Сервер не подтвердил исходный CSV.', 'BANK_SOURCE');
  if (document.entityId !== value.entityId || document.bankStatementId !== id || document.visibility !== 'staff' || !document.fileKey || document.demo || document.version !== 1 || !Number.isSafeInteger(document.size) || document.size <= 0 || document.size > 1_048_576 || document.mime !== 'text/csv' || !/\.csv$/iu.test(document.filename) || document.uploadedAt !== createdAt || document.workId || document.linkedRecordIds?.some(link => link !== id)) fail('Импорт требует нового оригинала CSV, привязанного к этому дому и сверке.', 'BANK_SOURCE');
  validateDocumentDataClass(document, 'staff');
  const existingIds = new Set(Object.values(state).flatMap(value => Array.isArray(value) ? value.flatMap(record => record && typeof record === 'object' && 'id' in record ? [record.id] : []) : []));
  if (id === document.id || existingIds.has(id) || existingIds.has(document.id) || state.documents.some(item => item.fileKey === document.fileKey)) fail('Идентификатор или оригинал уже используется.', 'BANK_SOURCE');
  const active = (state.bankStatements || []).filter(statement => statement.status !== 'withdrawn');
  if (active.some(statement => statement.sourceSha256 === source.sourceSha256)) fail('Этот оригинал уже импортирован. Откройте существующую сверку либо сначала отзовите ошибочный импорт.', 'BANK_DUPLICATE', 409);
  const normalizedRowsSha256 = await sha256(JSON.stringify(rows.map(row => [...canonicalRow(row), row.balanceMinor]).map(row => JSON.stringify(row)).sort()));
  if (active.some(statement => statement.entityId === value.entityId && statement.fund === value.fund && canonicalText(statement.accountLabel) === canonicalText(value.accountLabel) && statement.normalizedRowsSha256 === normalizedRowsSha256)) fail('Такие же строки уже импортированы для этого дома, фонда и счёта.', 'BANK_DUPLICATE', 409);
  const fingerprints = await Promise.all(rows.map(row => sha256(JSON.stringify(canonicalRow(row))))), uniqueFingerprints = new Set(fingerprints);
  const overlaps = active.filter(statement => statement.entityId === value.entityId && statement.fund === value.fund
    && (statement.periodFrom <= value.periodTo && statement.periodTo >= value.periodFrom || statement.lines.some(line => uniqueFingerprints.has(line.fingerprint))));
  if (overlaps.length && !value.overlapReason) fail('Период или строки пересекаются с действующей выпиской этого дома и фонда. Укажите причину отдельного импорта и проверьте повторяющиеся операции.', 'BANK_OVERLAP');
  const lines: BankStatementLine[] = rows.map((row, index) => ({ ...row, id: id + '-line-' + (index + 1), fingerprint: fingerprints[index] }));
  const statement: BankStatement = { ...value, id, currency: 'KZT', version: 1, status: 'open', sourceDocumentId: document.id, sourceDocumentVersion: document.version,
    sourceFileName: document.filename, sourceSize: document.size, sourceSha256: source.sourceSha256, normalizedRowsSha256, sourceMapping: mapping,
    sourceDelimiter: source.delimiter, sourceEncoding: 'utf-8', overlapStatementIds: overlaps.map(statement => statement.id), lines,
    createdAt, updatedAt: createdAt, createdBy: authorLabel(session) };
  const next: WorkspaceState = { ...state, revision: state.revision + 1, documents: [...state.documents, structuredClone(document)],
    bankStatements: [...(state.bankStatements || []), statement], bankReconciliationEvents: [...(state.bankReconciliationEvents || [])],
    audit: [...state.audit, audit(statement, 'bank-statement.import', statement.createdBy, createdAt)] };
  ensureCapacity(next, 'import', id); validateStoredBankReconciliation(next);
  return next;
}

function assertMatch(state: WorkspaceState, statement: BankStatement, line: BankStatementLine, ledger: LedgerEntry | undefined, expectedVersion: number, reason: string): asserts ledger is LedgerEntry {
  if (!ledger || !bankHouseScopeIds(state, statement.entityId).has(ledger.entityId) || ledger.fund !== statement.fund) fail('Запись журнала недоступна в этом доме и фонде.', 'BANK_LEDGER_SCOPE');
  if ((ledger.version ?? 1) !== expectedVersion) fail('Запись журнала изменилась. Проверьте её новую версию.', 'CONFLICT', 409);
  if (ledger.voidedAt || ledger.kind !== (line.direction === 'credit' ? 'income' : 'expense') || bankLedgerMinor(ledger.amount) !== line.amountMinor || !bankLedgerSnapshot(ledger)) fail('Сопоставление требует действующего дохода или расхода с точной суммой и направлением.', 'BANK_MATCH');
  if (ledger.date !== line.bookingDate && !reason) fail('Объясните различие даты банка и даты записи журнала.', 'BANK_DATE_REASON');
}

/** Every action is explicit, self-authorizing, versioned, and returns one atomic workspace revision. */
export function applyBankReconciliationMutation(state: WorkspaceState, session: WorkspaceSession, mutation: BankReconciliationMutation, now = new Date().toISOString()): WorkspaceState {
  const value = validateBankReconciliationMutation(mutation), createdAt = timestamp(now);
  const statement = state.bankStatements?.find(statement => statement.id === value.id);
  if (!statement || !canEditBankStatement(state, session, statement, createdAt)) fail('Сверка недоступна для изменения.', 'BANK_ACCESS', 403);
  if (statement.version !== value.version) fail('Сверка уже изменилась. Обновите данные и повторно проверьте действие.', 'CONFLICT', 409);
  if (value.action === 'bank-statement.close' && value.workspaceRevision !== state.revision) fail('Финансовые сведения изменились после просмотра результата. Обновите данные и заново подтвердите завершение.', 'BANK_REVIEW_STALE', 409);
  if (statement.status === 'withdrawn') fail('Отозванный импорт сохраняется только для истории.', 'BANK_WITHDRAWN', 409);
  if (createdAt < statement.updatedAt) fail('Время действия предшествует последнему изменению сверки.');
  const actor = authorLabel(session), version = statement.version + 1;
  const kind = value.action.slice('bank-statement.'.length) === 'create-entry' ? 'match' : value.action.slice('bank-statement.'.length) as BankReconciliationEvent['kind'];
  const event: BankReconciliationEvent = { id: 'bank-event-' + crypto.randomUUID(), statementId: statement.id, entityId: statement.entityId, statementVersion: version,
    kind, lineId: null, ledgerEntryId: null, ledgerSnapshot: null, reason: value.reason, snapshot: null, createdAt, createdBy: actor };
  let base = state;
  let status: BankStatement['status'] = statement.status;
  if (value.action === 'bank-statement.withdraw') status = 'withdrawn';
  else if (value.action === 'bank-statement.reopen') {
    if (status !== 'closed') fail('Повторно открыть можно только завершённую сверку.', 'BANK_STATUS', 409);
    status = 'open';
  } else {
    if (status !== 'open') fail('Сначала повторно откройте завершённую сверку.', 'BANK_STATUS', 409);
    const index = createBankReconciliationIndex(state), view = index.view(statement.id, { candidates: false })!;
    if (value.action === 'bank-statement.close') {
      if (!view.canClose) fail(view.blockingReasons.join(' ') || 'Не все строки разобраны.', 'BANK_INCOMPLETE');
      if (view.hasDifferences && (!value.acceptDifferences || !value.reason)) fail('Подтвердите завершение с расхождениями и объясните результат.', 'BANK_DIFFERENCES');
      event.snapshot = bankCloseSnapshot(view, createdAt, version); status = 'closed';
    } else {
      if (!('lineId' in value)) fail('Не указана строка выписки.', 'BANK_LINE');
      const row = view.lines.find(row => row.line.id === value.lineId);
      if (!row) fail('Строка выписки не найдена.', 'BANK_LINE');
      event.lineId = row.line.id;
      if (value.action === 'bank-statement.reset') {
        if (row.status === 'unmatched') fail('У строки нет действующего сопоставления или объяснения.', 'BANK_LINE_STATE', 409);
      } else {
        if (row.status !== 'unmatched') fail('Сначала отмените прежнее сопоставление или объяснение строки.', 'BANK_LINE_STATE', 409);
        if (value.action === 'bank-statement.match') {
          const ledger = state.ledger.find(entry => entry.id === value.ledgerEntryId);
          assertMatch(state, statement, row.line, ledger, value.ledgerVersion, value.reason);
          if (index.claims.has(ledger.id)) fail('Эта запись журнала уже связана с другой строкой действующей выписки.', 'BANK_LEDGER_CLAIMED', 409);
          event.ledgerEntryId = ledger.id; event.ledgerSnapshot = bankLedgerSnapshot(ledger);
        } else if (value.action === 'bank-statement.create-entry') {
          if (!bankHouseScopeIds(state, statement.entityId).has(value.entry.entityId) || value.entry.fund !== statement.fund || value.entry.kind !== (row.line.direction === 'credit' ? 'income' : 'expense') || bankLedgerMinor(value.entry.amount) !== row.line.amountMinor) fail('Новая запись должна относиться к дому, фонду, направлению и точной сумме строки.', 'BANK_MATCH');
          if (!permitted(state, session, value.entry.entityId, 'finance', 'edit', createdAt)) fail('Нет права создавать финансовую запись на выбранном объекте.', 'BANK_ACCESS', 403);
          const ledgerMutation = { action: 'ledger.create' as const, entry: value.entry };
          authorizeMutation(state, session, ledgerMutation);
          base = applyOperationsMutation(state, ledgerMutation, actor, createdAt)!;
          const ledger = base.ledger.at(-1)!;
          assertMatch(base, statement, row.line, ledger, 1, value.reason);
          event.ledgerEntryId = ledger.id; event.ledgerSnapshot = bankLedgerSnapshot(ledger);
        }
      }
    }
  }
  const updated: BankStatement = { ...statement, version, status, updatedAt: createdAt };
  const next: WorkspaceState = { ...base, revision: state.revision + 1,
    bankStatements: (base.bankStatements || []).map(statement => statement.id === updated.id ? updated : statement),
    bankReconciliationEvents: [...(base.bankReconciliationEvents || []), event], audit: [...base.audit, audit(updated, value.action, actor, createdAt, event)] };
  ensureCapacity(next, event.kind, statement.id); validateStoredBankReconciliation(next);
  return next;
}
