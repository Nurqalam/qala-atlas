import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import { applyOperationsMutation } from '../lib/operations.ts';
import { applyBankReconciliationMutation, bankReconciliationMeta, canImportBankStatement, importBankStatement } from '../lib/bank-reconciliation.ts';
import { bankHouseScopeIds, bankLedgerMinor, buildBankStatementView, createBankReconciliationIndex } from '../lib/bank-reconciliation-view.ts';
import { assertBankReconciliationAppendOnly, validateBankStatementImportInput, validateStoredBankReconciliation } from '../lib/bank-reconciliation-validation.ts';
import type { DocumentRecord, LedgerEntry, LedgerEntryInput, SectionKey, ViewRole, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';
import type { NormalizedBankRow } from '../lib/bank-csv.ts';
import type { BankReconciliationEvent, BankReconciliationMutation, BankStatementImportInput, TrustedBankImport } from '../lib/bank-reconciliation-contracts.ts';

const NOW = '2026-12-01T12:00:00.000Z';
const HOUSE = 'building-18', OTHER = 'building-19', CHILD = 'bank-test-child', HIDDEN = 'bank-test-hidden';
const WORKSPACE = 'ws_' + 'b'.repeat(32);
const MODULES: SectionKey[] = ['overview', 'technical', 'utilities', 'condition', 'facade', 'finance', 'works', 'documents', 'relations', 'history'];
const OWNER: WorkspaceSession = { principalId: 'PRIVATE_BANK_OWNER', ownerId: 'PRIVATE_BANK_OWNER', email: 'owner@bank.test', actor: 'Владелец', workspaceId: WORKSPACE, isOwner: true, membership: null };
function member(name: string, modules = MODULES, role: ViewRole = 'manager'): WorkspaceSession {
  return { ...OWNER, principalId: 'PRIVATE_BANK_' + name, email: name + '@bank.test', actor: 'Сотрудник ' + name, isOwner: false,
    membership: { id: 'bank-member-' + name, workspaceId: WORKSPACE, principalId: 'PRIVATE_BANK_' + name, email: name + '@bank.test', organizationId: 'org-manager', role,
      entityIds: [HOUSE], modules: [...modules], validFrom: '2020-01-01T00:00:00Z', validTo: '2099-01-01T00:00:00Z', revokedAt: null, version: 1, createdBy: OWNER.principalId } };
}
const MANAGER = member('manager');
function fixture(): WorkspaceState {
  const state = createSeedState();
  state.ledger = []; state.documents = []; state.bankStatements = []; state.bankReconciliationEvents = [];
  for (const [id, visibility] of [[CHILD, 'public'], [HIDDEN, 'staff']] as const) state.entities.push({ id, typeId: 'bank_asset', name: id, parentId: HOUSE, description: '', address: '', status: 'active', visibility, source: 'Тест', verified: false, version: 1, updatedAt: NOW, data: {} });
  state.types.push({ id: 'bank_asset', label: 'Оборудование', plural: 'Оборудование', icon: 'Box', color: '#000000', builtIn: false, version: 1, fields: [] });
  state.organizationAssignments = [{ id: 'bank-assignment', organizationId: 'org-manager', entityIds: [HOUSE], modules: [...MODULES], validFrom: '2020-01-01T00:00:00Z', validTo: '2099-01-01T00:00:00Z',
    source: 'Договор', revokedAt: null, version: 1, updatedAt: NOW, createdBy: 'Владелец', updatedBy: 'Владелец' }];
  return state;
}
function row(patch: Partial<NormalizedBankRow> = {}): NormalizedBankRow {
  return { rowNumber: 2, bookingDate: '2026-11-15', direction: 'credit', amountMinor: 10000, reference: 'BANK-101', description: 'Взнос', balanceMinor: null, ...patch };
}
function entry(id = 'ledger-test-income', patch: Partial<LedgerEntry> = {}): LedgerEntry {
  return { id, entityId: HOUSE, fund: 'current', kind: 'income', amount: 100, date: '2026-11-15', title: 'Взнос BANK-101', source: 'Журнал', workId: null, version: 1, voidedAt: null, voidReason: null, createdAt: NOW, ...patch };
}
function input(patch: Partial<BankStatementImportInput> = {}): BankStatementImportInput {
  return { entityId: HOUSE, fund: 'current', accountLabel: 'Основной счёт', periodFrom: '2026-11-01', periodTo: '2026-11-30', openingBalanceMinor: null, closingBalanceMinor: null, overlapReason: '', ...patch };
}
let serial = 0;
const digest = async (value: string): Promise<string> => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), byte => byte.toString(16).padStart(2, '0')).join('');
async function source(rows: NormalizedBankRow[] = [row()], entityId = HOUSE, patch: Partial<TrustedBankImport> = {}): Promise<TrustedBankImport> {
  const id = 'bank-statement-test-' + (++serial), original = JSON.stringify(rows), filename = 'source-' + serial + '.csv';
  const document: DocumentRecord = { id: 'bank-doc-' + serial, entityId, title: 'Банковская выписка', category: 'Банковская выписка', filename,
    uploadedAt: NOW, validUntil: null, visibility: 'staff', source: 'Исходный CSV банка', fileKey: 'PRIVATE_ORIGINAL/' + filename, mime: 'text/csv', size: new TextEncoder().encode(original).byteLength,
    version: 1, demo: false, dataClass: 'operational', bankStatementId: id, linkedRecordIds: [id] };
  return { statementId: id, document, sourceSha256: await digest(original), rows, mapping: { date: 0, amount: 1, reference: 2, description: 3 }, delimiter: ';', ...patch };
}
async function imported(state = fixture(), rows = [row()], patch: Partial<BankStatementImportInput> = {}, session = OWNER): Promise<WorkspaceState> {
  const value = input(patch);
  return importBankStatement(state, session, value, await source(rows, value.entityId), NOW);
}
const last = (state: WorkspaceState) => state.bankStatements!.at(-1)!;
const view = (state: WorkspaceState, id = last(state).id) => buildBankStatementView(state, id)!;
function act(state: WorkspaceState, value: Record<string, unknown>, session = OWNER): WorkspaceState {
  return applyBankReconciliationMutation(state, session, { id: last(state).id, version: last(state).version, reason: '', ...(value.action === 'bank-statement.close' ? { workspaceRevision: state.revision } : {}), ...value } as BankReconciliationMutation, NOW);
}
function match(state: WorkspaceState, ledgerId = state.ledger[0].id, lineId = last(state).lines[0].id, reason = '', session = OWNER): WorkspaceState {
  return act(state, { action: 'bank-statement.match', lineId, ledgerEntryId: ledgerId, ledgerVersion: state.ledger.find(entry => entry.id === ledgerId)?.version ?? 1, reason }, session);
}
function exception(state: WorkspaceState, lineId = last(state).lines[0].id): WorkspaceState {
  return act(state, { action: 'bank-statement.exception', lineId, reason: 'Требуется уточнение банка' });
}
function close(state: WorkspaceState, differences = false): WorkspaceState {
  return act(state, { action: 'bank-statement.close', acceptDifferences: differences, reason: differences ? 'Расхождения проверены и отражены в результате' : '' });
}

test('import atomically preserves original, immutable normalized rows, SHA and scope; it creates no money or match', async () => {
  const before = fixture(), original = structuredClone(before), trusted = await source();
  const next = await importBankStatement(before, MANAGER, input(), trusted, NOW), statement = last(next);
  assert.deepEqual(before, original);
  assert.equal(next.revision, before.revision + 1);
  assert.equal(next.ledger, before.ledger);
  assert.equal(next.documents.length, 1);
  assert.equal(next.documents[0].bankStatementId, statement.id);
  assert.equal(next.documents[0].visibility, 'staff');
  assert.equal(statement.sourceSha256, trusted.sourceSha256);
  assert.equal(statement.sourceDocumentId, trusted.document.id);
  assert.equal(statement.sourceDocumentVersion, 1);
  assert.equal(statement.currency, 'KZT');
  assert.equal(statement.status, 'open');
  assert.equal(statement.version, 1);
  assert.equal(statement.createdBy, MANAGER.actor);
  assert.equal(JSON.stringify(statement).includes(MANAGER.principalId), false);
  assert.equal(statement.lines[0].amountMinor, 10000);
  assert.match(statement.lines[0].fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(next.bankReconciliationEvents!.length, 0);
  assert.equal(next.audit.at(-1)!.action, 'bank-statement.import');
  assert.equal(view(next).counts.unmatched, 1);
  validateStoredBankReconciliation(next); assertBankReconciliationAppendOnly(before, next);
  trusted.document.title = 'Изменение внешнего объекта'; trusted.rows[0].description = 'Изменение внешнего массива';
  assert.equal(next.documents[0].title, 'Банковская выписка'); assert.equal(statement.lines[0].description, 'Взнос');
});

test('imports require full raw house finance scope and document editing, including current organization assignment', async () => {
  const state = fixture();
  assert.equal(canImportBankStatement(state, MANAGER, HOUSE, NOW), true);
  assert.equal(bankReconciliationMeta(state, MANAGER, NOW).importEntityIds.includes(HOUSE), true);
  for (const session of [member('docs', ['documents']), member('finance', ['finance']), member('resident', MODULES, 'resident'), member('public', MODULES, 'public'),
    { ...MANAGER, membership: { ...MANAGER.membership!, revokedAt: NOW } }, { ...MANAGER, membership: { ...MANAGER.membership!, validTo: NOW } }]) {
    await assert.rejects(() => imported(state, [row()], {}, session), { status: 403, code: 'BANK_ACCESS' });
  }
  await assert.rejects(() => imported(state, [row()], { entityId: OTHER }, MANAGER), { status: 403 });
  const archived = structuredClone(state); archived.entities.find(entity => entity.id === HOUSE)!.status = 'archived';
  await assert.rejects(() => imported(archived), { status: 403 });
  const revoked = structuredClone(state); revoked.organizationAssignments![0].revokedAt = NOW;
  await assert.rejects(() => imported(revoked, [row()], {}, MANAGER), { status: 403 });
  const hidden = structuredClone(state); hidden.entities.find(entity => entity.id === HIDDEN)!.createdByOrganizationId = 'org-lift';
  assert.equal(canImportBankStatement(hidden, MANAGER, HOUSE, NOW), true, 'full finance read does not require permission to edit every descendant');
});

test('input rejects fractional minor units, malformed rows, excess rows, injected snapshots and invalid original binding', async () => {
  for (const patch of [{ fund: 'reserve' }, { periodFrom: '2026-02-30' }, { periodTo: '2026-10-31' }, { openingBalanceMinor: 0.1 }, { closingBalanceMinor: Infinity }, { entityId: '' }, { accountLabel: ' ' }, { sourceSha256: 'forged' }]) {
    assert.throws(() => validateBankStatementImportInput({ ...input(), ...patch }), { status: 422 });
  }
  for (const bad of [row({ amountMinor: 0 }), row({ amountMinor: -1 }), row({ amountMinor: 0.01 }), row({ amountMinor: Number.MAX_SAFE_INTEGER }), row({ bookingDate: '2026-12-01' }), row({ rowNumber: 1 }), row({ balanceMinor: 0.1 }), { ...row(), fingerprint: 'fake' }]) {
    await assert.rejects(() => imported(fixture(), [bad]), { status: 422 });
  }
  await assert.rejects(() => imported(fixture(), []), { code: 'BANK_ROW_LIMIT' });
  await assert.rejects(() => imported(fixture(), Array.from({ length: 1001 }, (_, index) => row({ rowNumber: index + 2 }))), { code: 'BANK_ROW_LIMIT' });
  await assert.rejects(() => imported(fixture(), Array.from({ length: 100 }, (_, index) => row({ rowNumber: index + 2, amountMinor: 100_000_000_000_000 }))), { code: 'BANK_AMOUNT_LIMIT' });
  for (const patch of [{ visibility: 'public' }, { bankStatementId: 'other' }, { entityId: OTHER }, { fileKey: null }, { demo: true }, { version: 2 }, { size: 0 }, { dataClass: 'personal' }]) {
    const trusted = await source(); Object.assign(trusted.document, patch);
    await assert.rejects(() => importBankStatement(fixture(), OWNER, input(), trusted, NOW), { status: 422 });
  }
  const trusted = await source(); trusted.mapping = { date: 0, amount: 0 };
  await assert.rejects(() => importBankStatement(fixture(), OWNER, input(), trusted, NOW), { status: 422 });
});

test('exact SHA duplicates are rejected workspace-wide, normalized duplicates ignore formatting/order but respect account scope', async () => {
  const rows = [row(), row({ rowNumber: 3, direction: 'debit', amountMinor: 2500, reference: 'BANK-102', description: 'Расход' })];
  const firstSource = await source(rows), first = await importBankStatement(fixture(), OWNER, input(), firstSource, NOW);
  const duplicate = await source(rows, OTHER, { sourceSha256: firstSource.sourceSha256 });
  await assert.rejects(() => importBankStatement(first, OWNER, input({ entityId: OTHER, fund: 'savings', accountLabel: 'Другой счёт' }), duplicate, NOW), { status: 409, code: 'BANK_DUPLICATE' });
  const reversed = [row({ ...rows[1], rowNumber: 2, description: ' РАСХОД ' }), row({ ...rows[0], rowNumber: 4, reference: ' bank-101 ' })];
  const normalizedDuplicate = await source(reversed);
  await assert.rejects(() => importBankStatement(first, OWNER, input({ accountLabel: '  ОСНОВНОЙ   СЧЁТ ', overlapReason: 'Повторная выгрузка' }), normalizedDuplicate, NOW), { code: 'BANK_DUPLICATE' });
  const differentAccount = await importBankStatement(first, OWNER, input({ accountLabel: 'Второй счёт', overlapReason: 'Это отдельный счёт того же фонда' }), normalizedDuplicate, NOW);
  assert.equal(differentAccount.bankStatements!.length, 2);
  assert.deepEqual(last(differentAccount).overlapStatementIds, [last(first).id]);
  const withdrawn = act(first, { action: 'bank-statement.withdraw', reason: 'Ошибка настройки импорта' });
  const reimport = await importBankStatement(withdrawn, OWNER, input(), await source(rows), NOW);
  assert.equal(reimport.bankStatements!.length, 2);
  assert.equal(reimport.bankStatements![0].status, 'withdrawn');
  assert.equal(reimport.documents.length, 2);
});

test('overlapping periods require explicit reason even with a different account alias; duplicate-looking rows are retained', async () => {
  const first = await imported();
  await assert.rejects(() => imported(first, [row({ description: 'Другой взнос' })], { accountLabel: 'Второй счёт' }), { code: 'BANK_OVERLAP' });
  const sameRows = [row({ amountMinor: 20000 }), row({ amountMinor: 20000, rowNumber: 3 })];
  const next = await imported(first, sameRows, { overlapReason: 'Отдельный счёт и проверяем повторяющиеся платежи', accountLabel: 'Второй счёт' });
  assert.equal(last(next).lines.length, 2);
  assert.equal(last(next).lines[0].fingerprint, last(next).lines[1].fingerprint);
  assert.notEqual(last(next).lines[0].id, last(next).lines[1].id);
  assert.equal(view(next).totals.creditMinor, 40000);
});

test('candidate suggestions are exact money and direction, scoped to descendants, limited by dates, never automatic', async () => {
  const state = fixture();
  state.ledger = [entry('exact-child', { entityId: CHILD }), entry('second', { date: '2026-11-16', title: 'Без референса' }),
    entry('different-fund', { fund: 'savings' }), entry('different-house', { entityId: OTHER }), entry('different-direction', { kind: 'expense' }),
    entry('different-amount', { amount: 100.01 }), entry('far-date', { date: '2026-11-23' }), entry('voided', { voidedAt: NOW }), entry('opening', { kind: 'opening' }), entry('commitment', { kind: 'commitment' })];
  const next = await imported(state), result = view(next);
  assert.deepEqual(result.lines[0].candidates.map(candidate => candidate.id), ['exact-child', 'second']);
  assert.equal(result.lines[0].candidateCount, 2); assert.equal(result.lines[0].status, 'unmatched');
  assert.equal(next.bankReconciliationEvents!.length, 0);
  assert.equal(result.lines[0].candidates[0].referenceMatch, true);
  assert.equal(buildBankStatementView(next, 'unknown'), null);
  assert.deepEqual(buildBankStatementView(next, last(next).id, { candidates: false })!.lines[0].candidates, []);
  const nested = structuredClone(next); nested.entities.find(entity => entity.id === OTHER)!.parentId = HOUSE;
  assert.equal(bankHouseScopeIds(nested, HOUSE).has(OTHER), false);
});

test('matching is explicit versioned history and rejects wrong amount, fund, direction, opening, obligation, void and house', async () => {
  const state = fixture(); state.ledger = [entry()];
  const ready = await imported(state), before = structuredClone(ready), next = match(ready, state.ledger[0].id, last(ready).lines[0].id, '', MANAGER);
  assert.deepEqual(ready, before); assert.equal(next.revision, ready.revision + 1); assert.equal(last(next).version, 2);
  assert.equal(next.ledger, ready.ledger); assert.equal(next.bankReconciliationEvents!.length, 1);
  assert.equal(next.bankReconciliationEvents![0].statementVersion, 2);
  assert.equal(next.bankReconciliationEvents![0].ledgerSnapshot!.amountMinor, 10000);
  assert.equal(view(next).counts.matched, 1);
  for (const patch of [{ amount: 100.01 }, { amount: 0.001 }, { fund: 'savings' }, { kind: 'expense' }, { kind: 'opening' }, { kind: 'commitment' }, { voidedAt: NOW }, { entityId: OTHER }]) {
    const wrong = structuredClone(ready); Object.assign(wrong.ledger[0], patch);
    assert.throws(() => match(wrong), { status: 422 });
  }
  assert.throws(() => match(ready, 'missing'), { code: 'BANK_LEDGER_SCOPE' });
  assert.throws(() => act(ready, { action: 'bank-statement.match', lineId: last(ready).lines[0].id, ledgerEntryId: ready.ledger[0].id, ledgerVersion: 2 }), { status: 409 });
  assert.throws(() => act(next, { action: 'bank-statement.reset', version: 1, lineId: last(next).lines[0].id, reason: 'Версия устарела' }), { status: 409 });
  assert.throws(() => act(ready, { action: 'bank-statement.match', lineId: last(ready).lines[0].id, ledgerEntryId: ready.ledger[0].id, ledgerVersion: 1, ledgerSnapshot: {} }), { status: 422 });
});

test('manual matches across dates require explanation and cross-period matches close only as differences', async () => {
  const state = fixture(); state.ledger = [entry('outside-period', { date: '2026-10-31' })];
  const ready = await imported(state);
  assert.equal(view(ready).lines[0].candidateCount, 0);
  assert.throws(() => match(ready), { code: 'BANK_DATE_REASON' });
  const matched = match(ready, 'outside-period', last(ready).lines[0].id, 'Журнал отражён раньше банковского проведения');
  assert.equal(view(matched).crossPeriodMatchCount, 1); assert.equal(view(matched).hasDifferences, true);
  assert.throws(() => close(matched), { code: 'BANK_DIFFERENCES' });
  const closed = close(matched, true);
  assert.equal(view(closed).latestClose!.snapshot!.outcome, 'exceptions');
  assert.equal(view(closed).latestClose!.snapshot!.balanceStatus, 'unknown');
});

test('one ledger can be claimed by only one active statement, including stale matches until reset or withdrawal', async () => {
  const state = fixture(); state.ledger = [entry()];
  let first = match(await imported(state)); const firstId = last(first).id, firstLine = last(first).lines[0].id;
  let both = await imported(first, [row({ description: 'Повторное наблюдение' })], { accountLabel: 'Другая выгрузка', overlapReason: 'Проверка повторов' });
  assert.equal(view(both).lines[0].candidateCount, 0);
  assert.throws(() => match(both), { status: 409, code: 'BANK_LEDGER_CLAIMED' });
  both = { ...both, ledger: both.ledger.map(item => ({ ...item, title: 'Изменённое описание', version: 2 })) };
  assert.equal(view(both, firstId).counts.stale, 1);
  assert.throws(() => match(both), { code: 'BANK_LEDGER_CLAIMED' });
  const released = act(both, { action: 'bank-statement.reset', id: firstId, version: 2, lineId: firstLine, reason: 'Перенос связи после проверки' });
  const rematched = match(released);
  assert.equal(view(rematched).counts.matched, 1);
  assert.equal(view(rematched, firstId).counts.unmatched, 1);
  first = act(first, { action: 'bank-statement.withdraw', reason: 'Исходный импорт отозван' });
  const replacement = await imported(first, [row()], { accountLabel: 'Основной счёт' });
  assert.equal(view(match(replacement)).counts.matched, 1);
});

test('each mutation rechecks current membership, document scope and full descendant finance access', async () => {
  const state = fixture(); state.ledger = [entry()];
  const ready = await imported(state, [row()], {}, MANAGER);
  const forbidden = [{ ...MANAGER, membership: { ...MANAGER.membership!, revokedAt: NOW } }, member('docs-only', ['documents']), member('finance-only', ['finance'])];
  for (const session of forbidden) assert.throws(() => match(ready, ready.ledger[0].id, last(ready).lines[0].id, '', session), { status: 403 });
  const hidden = structuredClone(ready); hidden.entities.find(entity => entity.id === HIDDEN)!.createdByOrganizationId = 'org-lift';
  assert.equal(view(match(hidden, hidden.ledger[0].id, last(hidden).lines[0].id, '', MANAGER)).counts.matched, 1);
  assert.throws(() => act(hidden, { action: 'bank-statement.create-entry', lineId: last(hidden).lines[0].id, reason: 'Попытка записи на чужом объекте', entry: { entityId: HIDDEN, fund: 'current', kind: 'income', amount: 100, date: '2026-11-15', title: 'Взнос', source: 'Выписка', workId: null } }, MANAGER), { status: 403 });
  const rebound = structuredClone(ready); rebound.documents[0].entityId = OTHER;
  assert.throws(() => match(rebound), { status: 403 });
  assert.equal(bankReconciliationMeta(ready, MANAGER, NOW).editableStatementIds.includes(last(ready).id), true);
});

test('void, financial changes or moving a matched descendant invalidate current evidence without rewriting history', async () => {
  const state = fixture(); state.ledger = [entry('child-income', { entityId: CHILD })];
  const closed = close(match(await imported(state))), saved = structuredClone(closed.bankReconciliationEvents);
  assert.equal(view(closed).closeStale, false);
  const voided = applyOperationsMutation(closed, { action: 'ledger.void', id: 'child-income', version: 1, reason: 'Исправление журнала' }, OWNER.actor, NOW)!;
  assert.equal(view(voided).counts.stale, 1); assert.equal(view(voided).closeStale, true);
  assert.deepEqual(voided.bankReconciliationEvents, saved); validateStoredBankReconciliation(voided);
  const moved = structuredClone(closed); moved.entities.find(entity => entity.id === CHILD)!.parentId = OTHER;
  assert.equal(view(moved).counts.stale, 1); assert.equal(view(moved).closeStale, true); validateStoredBankReconciliation(moved);
  const missing = { ...closed, ledger: [] };
  assert.equal(view(missing).counts.stale, 1); validateStoredBankReconciliation(missing);
  for (const patch of [{ version: 2 }, { title: 'Новая статья' }, { source: 'Иной источник' }, { amount: 101 }, { fund: 'savings' }, { date: '2026-11-16' }]) {
    const changed = structuredClone(closed); Object.assign(changed.ledger[0], patch);
    assert.equal(view(changed).counts.stale, 1);
  }
});

test('close requires every row accounted and an explicit, explained outcome for exceptions, extra journal money or balance differences', async () => {
  const ready = await imported();
  assert.throws(() => close(ready), { code: 'BANK_INCOMPLETE' });
  assert.throws(() => act(ready, { action: 'bank-statement.exception', lineId: last(ready).lines[0].id, reason: '' }), { status: 422 });
  const explained = exception(ready);
  assert.equal(view(explained).counts.exception, 1); assert.equal(view(explained).hasDifferences, true);
  assert.throws(() => close(explained), { code: 'BANK_DIFFERENCES' });
  assert.throws(() => act(explained, { action: 'bank-statement.close', acceptDifferences: true }), { code: 'BANK_DIFFERENCES' });
  const closed = close(explained, true);
  assert.equal(last(closed).status, 'closed'); assert.equal(view(closed).latestClose!.snapshot!.outcome, 'exceptions');
  assert.equal(view(closed).latestClose!.snapshot!.rows[0].ledgerEntryId, null);
  const state = fixture(); state.ledger = [entry(), entry('extra-income', { amount: 25 })];
  const extra = match(await imported(state));
  assert.equal(view(extra).unmatchedLedger.length, 1); assert.equal(view(extra).totals.ledgerUnmatchedIncomeMinor, 2500);
  assert.throws(() => close(extra), { code: 'BANK_DIFFERENCES' });
  assert.equal(view(close(extra, true)).latestClose!.snapshot!.unmatchedLedger[0].id, 'extra-income');
});

test('unknown balances remain unknown; known opening and closing are exact arithmetic, never a fabricated opening ledger', async () => {
  const state = fixture(); state.ledger = [entry(), entry('expense', { amount: 30, kind: 'expense', date: '2026-11-16' })];
  const rows = [row({ balanceMinor: 110000 }), row({ rowNumber: 3, direction: 'debit', amountMinor: 3000, bookingDate: '2026-11-16', reference: 'FEE', balanceMinor: 107000 })];
  let ready = await imported(state, rows, { openingBalanceMinor: 100000, closingBalanceMinor: 107000 });
  ready = match(ready); ready = match(ready, 'expense', last(ready).lines[1].id);
  const closed = close(ready), result = view(closed);
  assert.equal(result.balanceStatus, 'matched'); assert.equal(result.totals.movementMinor, 7000);
  assert.equal(result.totals.expectedClosingMinor, 107000); assert.equal(result.totals.balanceDifferenceMinor, 0);
  assert.equal(result.totals.runningBalanceMismatchCount, 0); assert.equal(result.latestClose!.snapshot!.outcome, 'matched');
  assert.equal(closed.ledger.length, 2); assert.equal(closed.ledger.some(entry => entry.kind === 'opening'), false);
  const simple = fixture(); simple.ledger = [entry()];
  const unknown = close(match(await imported(simple)));
  assert.equal(view(unknown).balanceStatus, 'unknown'); assert.equal(view(unknown).latestClose!.snapshot!.totals.expectedClosingMinor, null);
  const wrongBalance = match(await imported(simple, [row()], { openingBalanceMinor: 0, closingBalanceMinor: 9999 }));
  assert.equal(view(wrongBalance).totals.balanceDifferenceMinor, -1); assert.throws(() => close(wrongBalance), { code: 'BANK_DIFFERENCES' });
  assert.equal(view(close(wrongBalance, true)).balanceStatus, 'difference');
});

test('running balance checks support chronological and reverse CSV and reject unordered balance rows', async () => {
  const asc = [row({ bookingDate: '2026-11-10', balanceMinor: 10000 }), row({ rowNumber: 3, bookingDate: '2026-11-11', direction: 'debit', amountMinor: 2500, balanceMinor: 7500 })];
  const a = await imported(fixture(), asc, { openingBalanceMinor: 0, closingBalanceMinor: 7500 });
  const desc = [...asc].reverse().map((line, index) => ({ ...line, rowNumber: index + 2 }));
  const b = await imported(fixture(), desc, { openingBalanceMinor: 0, closingBalanceMinor: 7500 });
  assert.equal(view(a).totals.runningBalanceMismatchCount, 0); assert.equal(view(b).totals.runningBalanceMismatchCount, 0);
  const wrong = await imported(fixture(), [asc[0], { ...asc[1], balanceMinor: 7499 }], { openingBalanceMinor: 0, closingBalanceMinor: 7500 });
  assert.ok(view(wrong).totals.runningBalanceMismatchCount > 0);
  await assert.rejects(() => imported(fixture(), [asc[0], { ...asc[1], bookingDate: '2026-11-12' }, row({ rowNumber: 4, bookingDate: '2026-11-11', balanceMinor: 17500 })]), { status: 422 });
});

test('close snapshots remain immutable through reopen/reset/rematch and later additional ledger money', async () => {
  const state = fixture(); state.ledger = [entry()];
  const closed = close(match(await imported(state))), savedClose = structuredClone(view(closed).latestClose);
  assert.throws(() => act(closed, { action: 'bank-statement.reset', lineId: last(closed).lines[0].id, reason: 'Изменение' }), { code: 'BANK_STATUS' });
  assert.throws(() => act(closed, { action: 'bank-statement.reopen', reason: '' }), { status: 422 });
  const reopened = act(closed, { action: 'bank-statement.reopen', reason: 'Проверка поступившего уточнения' });
  assert.equal(view(reopened).closeStale, true);
  const reset = act(reopened, { action: 'bank-statement.reset', lineId: last(reopened).lines[0].id, reason: 'Повторная проверка связи' });
  const reclosed = close(match(reset));
  assert.equal(view(reclosed).closeStale, false);
  assert.deepEqual(reclosed.bankReconciliationEvents!.find(event => event.id === savedClose!.id), savedClose);
  assert.equal(reclosed.bankReconciliationEvents!.filter(event => event.kind === 'close').length, 2);
  const moreMoney = { ...reclosed, ledger: [...reclosed.ledger, entry('after-close', { amount: 1 })] };
  assert.equal(view(moreMoney).closeStale, true);
  assert.deepEqual(moreMoney.bankReconciliationEvents, reclosed.bankReconciliationEvents);
  assertBankReconciliationAppendOnly(closed, reclosed);
});

test('close rejects a stale reviewed workspace even when the statement version did not change', async () => {
  const state = fixture(); state.ledger = [entry()];
  const ready = match(await imported(state));
  const request: BankReconciliationMutation = { action: 'bank-statement.close', id: last(ready).id, version: last(ready).version, workspaceRevision: ready.revision, acceptDifferences: true, reason: 'Проверен показанный пользователю результат' };
  const changed = applyOperationsMutation(ready, { action: 'ledger.create', entry: { entityId: HOUSE, fund: 'current', kind: 'income', amount: 25, date: '2026-11-20', title: 'Новое поступление', source: 'Новый источник', workId: null } }, OWNER.actor, NOW)!;
  const snapshot = structuredClone(changed);
  assert.equal(last(changed).version, last(ready).version);
  assert.throws(() => applyBankReconciliationMutation(changed, OWNER, request, NOW), { status: 409, code: 'BANK_REVIEW_STALE' });
  assert.deepEqual(changed, snapshot);
  const voided = applyOperationsMutation(ready, { action: 'ledger.void', id: ready.ledger[0].id, version: 1, reason: 'Уточнение после просмотра' }, OWNER.actor, NOW)!;
  assert.throws(() => applyBankReconciliationMutation(voided, OWNER, request, NOW), { status: 409, code: 'BANK_REVIEW_STALE' });
  assert.throws(() => applyBankReconciliationMutation(ready, OWNER, { ...request, workspaceRevision: undefined } as unknown as BankReconciliationMutation, NOW), { status: 422 });
  assert.equal(view(close(changed, true)).latestClose!.snapshot!.unmatchedLedger.length, 1);
});

test('explicit create-entry validates the ledger and confirms its match in one revision with no partial writes', async () => {
  const ready = await imported(), original = structuredClone(ready);
  const ledgerInput: LedgerEntryInput = { entityId: CHILD, fund: 'current', kind: 'income', amount: 100, date: '2026-11-15', title: 'Недостающий взнос', source: 'Пользователь сверил банковскую строку', workId: null };
  const next = act(ready, { action: 'bank-statement.create-entry', lineId: last(ready).lines[0].id, entry: ledgerInput, reason: 'Запись отсутствовала в журнале' }, MANAGER);
  assert.deepEqual(ready, original); assert.equal(next.revision, ready.revision + 1); assert.equal(next.ledger.length, 1);
  assert.equal(next.ledger[0].source, ledgerInput.source); assert.equal(next.ledger[0].entityId, CHILD);
  assert.equal(view(next).counts.matched, 1); assert.equal(next.bankReconciliationEvents!.length, 1);
  assert.equal(next.bankReconciliationEvents![0].kind, 'match'); assert.equal(next.bankReconciliationEvents![0].ledgerEntryId, next.ledger[0].id);
  assert.deepEqual(next.audit.slice(-2).map(entry => entry.action), ['ledger.create', 'bank-statement.create-entry']);
  for (const patch of [{ amount: 99.99 }, { entityId: OTHER }, { fund: 'savings' }, { kind: 'commitment' }, { title: '' }, { source: '' }, { workId: 'missing-work' }, { commitmentId: 'missing-obligation' }]) {
    assert.throws(() => act(ready, { action: 'bank-statement.create-entry', lineId: last(ready).lines[0].id, entry: { ...ledgerInput, ...patch }, reason: 'Явное исправление' }));
    assert.deepEqual(ready, original);
  }
});

test('create-entry preserves commitment settlement validation and never exceeds or silently settles obligations', async () => {
  const state = fixture(); state.ledger = [entry('obligation', { kind: 'commitment', amount: 50, date: '2026-11-01' })];
  const ready = await imported(state, [row({ direction: 'debit', amountMinor: 10000 })]);
  const ledgerInput: LedgerEntryInput = { entityId: HOUSE, fund: 'current', kind: 'expense', amount: 100, date: '2026-11-15', title: 'Расход', source: 'Выписка', workId: null, commitmentId: 'obligation' };
  assert.throws(() => act(ready, { action: 'bank-statement.create-entry', lineId: last(ready).lines[0].id, entry: ledgerInput, reason: 'Проверка оплаты' }), /превышает/);
  assert.equal(ready.ledger.length, 1); assert.equal(ready.bankReconciliationEvents!.length, 0);
  const independent = act(ready, { action: 'bank-statement.create-entry', lineId: last(ready).lines[0].id, entry: { ...ledgerInput, commitmentId: null }, reason: 'Расход без связи с обязательством' });
  assert.equal(independent.ledger[1].commitmentId, null);
});

test('a stale match can be corrected by explicit new ledger after reopen/reset while old ledger and all evidence stay', async () => {
  const state = fixture(); state.ledger = [entry()];
  const closed = close(match(await imported(state))), oldLedgerId = closed.ledger[0].id, priorEvents = structuredClone(closed.bankReconciliationEvents);
  const voided = applyOperationsMutation(closed, { action: 'ledger.void', id: oldLedgerId, version: 1, reason: 'Ошибка исходной записи' }, OWNER.actor, NOW)!;
  let next = act(voided, { action: 'bank-statement.reopen', reason: 'Исправление журнала' });
  assert.throws(() => close(next), { code: 'BANK_INCOMPLETE' });
  next = act(next, { action: 'bank-statement.reset', lineId: last(next).lines[0].id, reason: 'Аннулированная запись заменяется новой' });
  next = act(next, { action: 'bank-statement.create-entry', lineId: last(next).lines[0].id, reason: 'Явное исправление', entry: { entityId: HOUSE, fund: 'current', kind: 'income', amount: 100, date: '2026-11-15', title: 'Исправленный взнос', source: 'Банковская сверка', workId: null } });
  next = close(next);
  assert.equal(view(next).closeStale, false); assert.equal(next.ledger.length, 2); assert.equal(next.ledger[0].voidedAt, NOW);
  assert.notEqual(view(next).lines[0].ledgerEntryId, oldLedgerId); assert.deepEqual(next.bankReconciliationEvents!.slice(0, priorEvents!.length), priorEvents);
});

test('withdraw keeps originals, snapshots and financial entries, releases claims and forbids future actions', async () => {
  const state = fixture(); state.ledger = [entry()];
  const closed = close(match(await imported(state))), withdrawn = act(closed, { action: 'bank-statement.withdraw', reason: 'Ошибочный источник отозван' });
  assert.equal(last(withdrawn).status, 'withdrawn'); assert.equal(withdrawn.documents, closed.documents); assert.equal(withdrawn.ledger, closed.ledger);
  assert.deepEqual(withdrawn.bankReconciliationEvents!.slice(0, -1), closed.bankReconciliationEvents);
  assert.equal(createBankReconciliationIndex(withdrawn).claims.size, 0);
  assert.throws(() => act(withdrawn, { action: 'bank-statement.reopen', reason: 'Попытка восстановления' }), { code: 'BANK_WITHDRAWN' });
  assert.equal(bankReconciliationMeta(withdrawn, OWNER, NOW).editableStatementIds.includes(last(withdrawn).id), false);
});

test('immutable guard blocks original substitution, source/line rewriting and historical event/snapshot deletion', async () => {
  const state = fixture(); state.ledger = [entry()];
  const closed = close(match(await imported(state)));
  for (const patch of [{ fileKey: 'replaced' }, { version: 2 }, { visibility: 'public' }, { entityId: OTHER }, { filename: 'other.csv' }, { mime: 'text/plain' }, { size: 1 }, { source: 'Changed' }, { linkedRecordIds: [] }, { bankStatementId: undefined }, { title: 'New title' }]) {
    const changed = structuredClone(closed); Object.assign(changed.documents[0], patch);
    assert.throws(() => assertBankReconciliationAppendOnly(closed, changed), { code: 'BANK_SOURCE_IMMUTABLE' });
  }
  const noDocument = { ...closed, documents: [] };
  assert.throws(() => assertBankReconciliationAppendOnly(closed, noDocument), { code: 'BANK_SOURCE_IMMUTABLE' });
  for (const mutate of [
    (state: WorkspaceState) => { state.bankStatements![0].lines[0].amountMinor = 9999; },
    (state: WorkspaceState) => { state.bankStatements![0].sourceSha256 = 'f'.repeat(64); },
    (state: WorkspaceState) => { state.bankStatements = []; },
    (state: WorkspaceState) => { state.bankReconciliationEvents!.pop(); },
    (state: WorkspaceState) => { state.bankReconciliationEvents![0].reason = 'Переписанная причина'; },
    (state: WorkspaceState) => { state.bankReconciliationEvents![1].snapshot!.totals.creditMinor = 1; },
  ]) {
    const changed = structuredClone(closed); mutate(changed);
    assert.throws(() => assertBankReconciliationAppendOnly(closed, changed), { code: 'BANK_IMMUTABLE' });
  }
});

test('stored validation fails closed on malformed versions, projections, history and forged close summaries', async () => {
  const state = fixture(); state.ledger = [entry()];
  const closed = close(match(await imported(state)));
  for (const mutate of [
    (state: WorkspaceState) => { state.bankStatements![0].version = 10; },
    (state: WorkspaceState) => { state.bankStatements![0].status = 'open'; },
    (state: WorkspaceState) => { state.bankStatements![0].linksRestricted = true; },
    (state: WorkspaceState) => { state.bankReconciliationEvents![0].ledgerSnapshot = null; },
    (state: WorkspaceState) => { delete (state.bankReconciliationEvents![0].ledgerSnapshot as Partial<LedgerEntry>).title; },
    (state: WorkspaceState) => { state.bankReconciliationEvents![1].snapshot!.rows = []; },
    (state: WorkspaceState) => { state.bankReconciliationEvents![1].snapshot!.balanceStatus = 'matched'; },
    (state: WorkspaceState) => { state.bankReconciliationEvents![1].snapshot!.totals.matchedCreditMinor = 1; },
    (state: WorkspaceState) => { state.bankReconciliationEvents!.reverse(); },
    (state: WorkspaceState) => { state.entities.find(entity => entity.id === HOUSE)!.typeId = 'bank_asset'; },
    (state: WorkspaceState) => { state.documents[0].bankStatementId = 'missing'; },
  ]) {
    const changed = structuredClone(closed); mutate(changed);
    assert.throws(() => validateStoredBankReconciliation(changed), { status: 500, code: 'BANK_STORAGE' });
  }
  const ledgerGone = { ...closed, ledger: [] };
  assert.doesNotThrow(() => validateStoredBankReconciliation(ledgerGone));
});

test('projected originals may have no file key, while hidden primary ledger refs force stale evidence', async () => {
  const state = fixture(); state.ledger = [entry()];
  const closed = close(match(await imported(state))), projected = structuredClone(closed);
  projected.documents[0].fileKey = null;
  assert.equal(view(projected).sourceRestricted, false); assert.equal(view(projected).closeStale, false);
  projected.ledger = [];
  projected.bankReconciliationEvents![0] = { ...projected.bankReconciliationEvents![0], ledgerEntryId: null, ledgerSnapshot: null, linksRestricted: true };
  projected.bankReconciliationEvents![1] = { ...projected.bankReconciliationEvents![1], snapshot: null, linksRestricted: true };
  assert.equal(view(projected).counts.stale, 1); assert.equal(view(projected).closeStale, true);
});

test('unsupported legacy precision cannot be rounded into a match or silently omitted at close', async () => {
  for (const value of [0, -1, NaN, Infinity, 0.001, 1e12 + 1]) assert.equal(bankLedgerMinor(value), null);
  assert.equal(bankLedgerMinor(0.29), 29); assert.equal(bankLedgerMinor(10.01), 1001);
  const state = fixture(); state.ledger = [entry(), entry('bad-precision', { amount: 0.001 })];
  const matched = match(await imported(state));
  assert.deepEqual(view(matched).invalidLedgerEntryIds, ['bad-precision']);
  assert.equal(view(matched).canClose, false); assert.throws(() => close(matched, true), { code: 'BANK_INCOMPLETE' });
  assert.equal(view(matched).totals.ledgerIncomeMinor, null);
  const badDate = { ...matched, ledger: [matched.ledger[0], entry('unknown-date', { date: 'not-a-date' })] };
  assert.equal(view(badDate).totals.ledgerIncomeMinor, null); assert.equal(view(badDate).canClose, false);
});

test('large legacy ledger totals become unknown and block closure without breaking the view or reporting zero', async () => {
  const state = fixture(); state.ledger = [entry()];
  const matched = match(await imported(state));
  const over = { ...matched, ledger: [...matched.ledger, ...Array.from({ length: 91 }, (_, index) => entry('huge-' + index, { amount: 1e12 }))] };
  const result = view(over);
  assert.equal(result.totals.ledgerIncomeMinor, null); assert.equal(result.totals.ledgerUnmatchedIncomeMinor, null);
  assert.equal(result.totals.ledgerExpenseMinor, 0); assert.equal(result.totals.creditMinor, 10000);
  assert.equal(result.canClose, false); assert.ok(result.invalidLedgerEntryIds.length >= 91);
  assert.throws(() => close(over, true), { code: 'BANK_INCOMPLETE' });
});

test('event quota reserves final reopen and withdrawal without deleting history', async () => {
  const initial = await imported(), statement = last(initial), lineId = statement.lines[0].id;
  const events: BankReconciliationEvent[] = Array.from({ length: 4996 }, (_, index) => ({ id: 'bank-event-capacity-' + index, statementId: statement.id, entityId: HOUSE,
    statementVersion: index + 2, kind: index % 2 ? 'reset' : 'exception', lineId, ledgerEntryId: null, ledgerSnapshot: null,
    reason: 'Историческая проверка', snapshot: null, createdAt: NOW, createdBy: 'Владелец' }));
  let near: WorkspaceState = { ...initial, bankStatements: [{ ...statement, version: 4997 }], bankReconciliationEvents: events };
  validateStoredBankReconciliation(near);
  near = exception(near); near = close(near, true);
  assert.equal(near.bankReconciliationEvents!.length, 4998);
  near = act(near, { action: 'bank-statement.reopen', reason: 'Последняя проверка' });
  assert.equal(near.bankReconciliationEvents!.length, 4999);
  assert.throws(() => act(near, { action: 'bank-statement.reset', lineId, reason: 'Нет места для дальнейшей истории' }), { code: 'BANK_CAPACITY' });
  const withdrawn = act(near, { action: 'bank-statement.withdraw', reason: 'История сохранена, импорт отозван' });
  assert.equal(withdrawn.bankReconciliationEvents!.length, 5000); assert.equal(last(withdrawn).status, 'withdrawn');
  assert.deepEqual(withdrawn.bankReconciliationEvents!.slice(0, 4999), near.bankReconciliationEvents);
});
