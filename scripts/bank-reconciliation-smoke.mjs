#!/usr/bin/env node
// Real HTTP verification of one synthetic bank statement in the portable owner workspace.
// The operator performs the external server restart. verify-restart sends GET only.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TITLE = 'Проверка банковской сверки v0.16';
const FORMAT = 'qala-local-bank-reconciliation-smoke-v1';
const usage = 'node --experimental-strip-types scripts/bank-reconciliation-smoke.mjs --phase seed|verify-restart --base http://127.0.0.1:5173 --state ABSOLUTE_PATH_OUTSIDE_PROJECT';
if (process.argv.length === 3 && ['--help', '-h'].includes(process.argv[2])) { console.log(usage); process.exit(0); }
const options = {};
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i];
  if (!['--phase', '--base', '--state'].includes(key) || !process.argv[i + 1] || options[key]) throw new Error(usage);
  options[key] = process.argv[i + 1];
}
const phase = options['--phase'], base = options['--base'];
if (!['seed', 'verify-restart'].includes(phase)) throw new Error('An explicit seed or verify-restart phase is required. ' + usage);
const port = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/u.exec(base || '')?.[1];
if (!port || Number(port) > 65535) throw new Error('Only an explicit http://127.0.0.1:PORT address is accepted.');
const requestedState = options['--state'] || process.env.QALA_BANK_RECONCILIATION_SMOKE_STATE_FILE;
if (!requestedState || !path.isAbsolute(requestedState)) throw new Error('Set --state or QALA_BANK_RECONCILIATION_SMOKE_STATE_FILE to an absolute checkpoint path outside the project.');
const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const stateFile = path.resolve(requestedState), resultFile = stateFile + '.' + phase + '.result.json', lockFile = stateFile + '.lock';
const startedAt = new Date().toISOString(), checks = [];
const mapping = { date: 0, description: 1, reference: 2, amount: 3, balance: 4 };
const eventRoles = ['match-income', 'match-expense', 'reset-expense', 'rematch-expense', 'create-fee', 'close-first', 'reopen-first', 'close-second', 'reopen-correction', 'reset-stale', 'create-correction', 'close-final'];
let checkpoint, workspace, lock, csvBytes, csvPreview, buildBankStatementView, documentBacklinks, documentsForRecord;

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
const hash = value => createHash('sha256').update(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(canonical(value))).digest('hex');
const expectedWorkspace = 'ws_' + hash('local-development-owner').slice(0, 32);
const source = role => `${TITLE}; synthetic; run=${checkpoint.runId}; role=${role}`;
function pass(name) { checks.push({ name, result: 'PASS' }); }
function outside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative);
}
async function atomicJson(filename, value) {
  const temporary = filename + '.' + randomUUID() + '.tmp';
  try { await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); await rename(temporary, filename); }
  finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
}
async function save() { checkpoint.updatedAt = new Date().toISOString(); await atomicJson(stateFile, checkpoint); }
function assertLocal(payload) {
  assert.equal(payload.meta?.workspaceId, expectedWorkspace, 'Not the fixed local-development-owner workspace.');
  assert.equal(payload.meta?.isOwner, true); assert.equal(payload.meta?.role, 'owner');
  assert.equal(payload.meta?.signedIn, false); assert.equal(payload.meta?.storage, 'preview');
  assert.ok(Number.isSafeInteger(payload.state?.revision));
  assert.ok(Array.isArray(payload.state.bankStatements) && Array.isArray(payload.state.bankReconciliationEvents), 'The server does not expose v0.16 bank reconciliation.');
  assert.ok(Array.isArray(payload.meta.bankReconciliation?.importEntityIds) && Array.isArray(payload.meta.bankReconciliation?.editableStatementIds), 'Bank reconciliation permissions are missing.');
}
async function request(route, { body, expected = 200, binary = false } = {}) {
  if (phase === 'verify-restart' && body !== undefined) throw new Error('verify-restart never sends mutations.');
  const multipart = body instanceof FormData;
  const response = await fetch(base + route, {
    method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000),
    headers: { 'X-Qala-Workspace': expectedWorkspace, ...(body === undefined ? {} : { Origin: base, ...(multipart ? {} : { 'Content-Type': 'application/json' }) }) },
    ...(body === undefined ? {} : { body: multipart ? body : JSON.stringify(body) }),
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  if (response.status !== expected) {
    let code = 'NON_JSON_RESPONSE';
    try { code = JSON.parse(bytes.toString('utf8')).code || 'JSON_ERROR'; } catch { /* Do not disclose unrelated server records in error output. */ }
    throw new Error(`${route.split('?')[0]} returned HTTP ${response.status}, expected ${expected} (${code}).`);
  }
  return { response, bytes, body: binary ? undefined : JSON.parse(bytes.toString('utf8')) };
}
async function getWorkspace() { const result = await request('/api/workspace'); assertLocal(result.body); return result.body; }
function protectedRecords(state) {
  return Object.fromEntries(Object.entries(state).filter(([, rows]) => Array.isArray(rows)).map(([collection, rows]) => [collection,
    Object.fromEntries(rows.map(row => { assert.equal(typeof row.id, 'string'); return [row.id, hash(row)]; }))]));
}
function assertProtected(state) {
  for (const [collection, records] of Object.entries(checkpoint.protectedRecords)) {
    const current = new Map((state[collection] || []).map(row => [row.id, hash(row)]));
    for (const [id, digest] of Object.entries(records)) assert.equal(current.get(id), digest, `Pre-existing ${collection} record changed or disappeared: ${id}`);
  }
  assert.deepEqual({ name: state.name, mode: state.mode, schemaVersion: state.schemaVersion }, checkpoint.protectedHeader);
  for (const [id, digest] of Object.entries(checkpoint.eventHashes)) {
    assert.equal(hash(state.bankReconciliationEvents.find(event => event.id === id) ?? null), digest, `Saved bank history changed or disappeared: ${id}`);
  }
}
function bySource(collection, role) {
  const matches = workspace.state[collection].filter(row => row.source === source(role));
  assert.ok(matches.length <= 1, `Duplicate synthetic ${role} records. No automatic repair is attempted.`);
  if (checkpoint.ids[role]) assert.equal(matches[0]?.id, checkpoint.ids[role], `Saved ${role} record is missing or replaced.`);
  return matches[0];
}
function house() { const row = bySource('entities', 'house'); assert.ok(row, 'The synthetic house is missing.'); return row; }
function ledger(role) { const row = bySource('ledger', role); assert.ok(row, `The ${role} ledger entry is missing.`); return row; }
function statement(required = true) {
  const matches = workspace.state.bankStatements.filter(row => row.entityId === house().id && row.sourceSha256 === checkpoint.csvSha256);
  assert.ok(matches.length <= 1, 'The synthetic import has duplicate statements.');
  if (checkpoint.ids.statement) assert.equal(matches[0]?.id, checkpoint.ids.statement);
  if (required) assert.ok(matches[0], 'The synthetic statement is missing.');
  return matches[0];
}
function eventFor(role) {
  const matches = workspace.state.bankReconciliationEvents.filter(event => event.reason === source(role));
  assert.ok(matches.length <= 1, `Duplicate bank events for ${role}.`);
  if (checkpoint.ids[role]) assert.equal(matches[0]?.id, checkpoint.ids[role]);
  return matches[0];
}
function view() { const value = buildBankStatementView(workspace.state, statement().id, { candidates: false }); assert.ok(value); return value; }
function line(role) {
  const suffix = role === 'correction' ? 'expense' : role;
  const rows = statement().lines.filter(row => row.reference === checkpoint.runId + '-' + suffix);
  assert.equal(rows.length, 1, `Missing or duplicate ${role} CSV line.`); return rows[0];
}
async function acceptWorkspace(payload) {
  assertLocal(payload); workspace = payload; assertProtected(workspace.state); await save();
}
async function mutate(body) { const result = await request('/api/workspace', { body }); await acceptWorkspace(result.body); }
async function ensureHouse() {
  let row = bySource('entities', 'house');
  if (!row) {
    await mutate({ action: 'entity.create', entity: { typeId: 'building', name: TITLE, parentId: null, description: `${TITLE}. Только синтетические данные; не сведения о реальном доме.`, address: 'Учебный адрес', status: 'active', visibility: 'staff', data: {}, source: source('house') } });
    row = bySource('entities', 'house');
  }
  assert.ok(row); assert.equal(row.name, TITLE); assert.equal(row.typeId, 'building'); assert.equal(row.parentId, null);
  assert.ok(workspace.meta.bankReconciliation.importEntityIds.includes(row.id)); checkpoint.ids.house = row.id; await save();
}
function ledgerInput(role, amount, date, kind) {
  return { entityId: house().id, fund: 'current', kind, amount, date, title: `Синтетическая операция · ${role}`, workId: null, commitmentId: null, source: source(role) };
}
function assertLedger(role, input) {
  const entry = ledger(role);
  for (const [key, value] of Object.entries(input)) assert.deepEqual(entry[key], value, `${role}.${key}`);
  return entry;
}
async function ensureLedger(role, input) {
  if (!checkpoint.planned[role]) { assert.equal(bySource('ledger', role), undefined, 'An unplanned synthetic ledger entry exists.'); checkpoint.planned[role] = input; await save(); }
  assert.deepEqual(checkpoint.planned[role], input);
  if (!bySource('ledger', role)) await mutate({ action: 'ledger.create', entry: input });
  checkpoint.ids[role] = assertLedger(role, input).id; await save();
}
function importForm() {
  const planned = checkpoint.planned.import, form = new FormData();
  form.set('file', new Blob([csvBytes], { type: 'text/csv' }), planned.fileName);
  form.set('input', JSON.stringify(planned.input)); form.set('mapping', JSON.stringify(planned.mapping));
  form.set('delimiter', planned.delimiter); form.set('source', planned.source); form.set('dataClass', planned.dataClass);
  return form;
}
async function ensureImport() {
  if (!checkpoint.planned.import) {
    assert.equal(statement(false), undefined, 'An unplanned synthetic statement exists.');
    checkpoint.planned.import = { fileName: `qala-bank-smoke-${checkpoint.runId}.csv`, source: source('original'), dataClass: 'operational', delimiter: ';', mapping,
      input: { entityId: house().id, fund: 'current', accountLabel: `Учебный счёт ${checkpoint.runId}`, periodFrom: '2026-11-01', periodTo: '2026-11-30', openingBalanceMinor: 0, closingBalanceMinor: 74000, overlapReason: '' } };
    await save();
  }
  if (!statement(false)) {
    const response = await request('/api/bank-statements', { body: importForm() }); await acceptWorkspace(response.body);
    assert.equal(response.body.importedStatementId, statement().id);
  }
  const row = statement(), doc = bySource('documents', 'original'); assert.ok(doc);
  for (const [key, value] of Object.entries(checkpoint.planned.import.input)) assert.deepEqual(row[key], value, `Statement ${key}`);
  assert.equal(row.currency, 'KZT'); assert.equal(row.sourceSha256, checkpoint.csvSha256); assert.match(row.normalizedRowsSha256, /^[0-9a-f]{64}$/u);
  assert.deepEqual(row.sourceMapping, mapping); assert.equal(row.sourceDelimiter, ';'); assert.equal(row.sourceEncoding, 'utf-8');
  assert.equal(row.sourceDocumentId, doc.id); assert.equal(row.sourceDocumentVersion, doc.version);
  assert.equal(row.sourceFileName, checkpoint.planned.import.fileName); assert.equal(row.sourceSize, csvBytes.length);
  assert.deepEqual(row.lines.map(({ id, fingerprint, ...data }) => { assert.equal(typeof id, 'string'); assert.match(fingerprint, /^[0-9a-f]{64}$/u); return data; }), csvPreview.rows);
  assert.equal(doc.bankStatementId, row.id); assert.equal(doc.entityId, house().id); assert.equal(doc.visibility, 'staff'); assert.equal(doc.dataClass, 'operational'); assert.equal(doc.version, 1);
  assert.equal(doc.filename, row.sourceFileName); assert.equal(doc.size, csvBytes.length);
  checkpoint.ids.statement = row.id; checkpoint.ids.original = doc.id;
  const immutable = hash({ ...row, version: null, status: null, updatedAt: null });
  if (checkpoint.statementImmutableHash) assert.equal(immutable, checkpoint.statementImmutableHash, 'Imported rows or source provenance changed.');
  checkpoint.statementImmutableHash = immutable;
  if (checkpoint.documentHash) assert.equal(hash(doc), checkpoint.documentHash, 'The original document metadata changed.');
  checkpoint.documentHash = hash(doc); await save();
}
async function verifyDuplicateImport() {
  if (!checkpoint.duplicateRejected) {
    workspace = await getWorkspace(); assertProtected(workspace.state); const before = hash(workspace.state);
    await request('/api/bank-statements', { expected: 409, body: importForm() });
    workspace = await getWorkspace(); assert.equal(hash(workspace.state), before, 'A rejected duplicate import changed workspace records.');
    checkpoint.duplicateRejected = true; await save();
  }
  pass('The same CSV import returns HTTP 409 without creating extra statement, document, ledger or audit records');
}
async function ensureEvent(role, kind, makeBody) {
  let event = eventFor(role);
  if (!checkpoint.planned[role]) {
    assert.equal(event, undefined, `An unplanned ${role} event exists.`);
    checkpoint.planned[role] = { ...makeBody(), id: statement().id, version: statement().version, reason: source(role) }; await save();
  }
  const planned = checkpoint.planned[role];
  if (!event) {
    assert.equal(statement().version, planned.version, 'The synthetic statement changed outside the planned stage.');
    await mutate(planned); event = eventFor(role);
  }
  assert.ok(event); assert.equal(event.kind, kind); assert.equal(event.statementId, statement().id); assert.equal(event.entityId, house().id);
  assert.equal(event.statementVersion, planned.version + 1); assert.equal(event.lineId, planned.lineId ?? null);
  if (planned.ledgerEntryId) assert.equal(event.ledgerEntryId, planned.ledgerEntryId);
  if (kind === 'close') assert.ok(event.snapshot); else assert.equal(event.snapshot, null);
  if (checkpoint.eventHashes[event.id]) assert.equal(hash(event), checkpoint.eventHashes[event.id], `The ${role} event was rewritten.`);
  checkpoint.ids[role] = event.id; checkpoint.eventHashes[event.id] = hash(event); await save(); return event;
}
async function ensureMatch(role, rowRole, ledgerRole) {
  const event = await ensureEvent(role, 'match', () => ({ action: 'bank-statement.match', lineId: line(rowRole).id, ledgerEntryId: ledger(ledgerRole).id, ledgerVersion: ledger(ledgerRole).version }));
  assert.equal(event.ledgerEntryId, ledger(ledgerRole).id); assert.equal(event.ledgerSnapshot?.amountMinor, line(rowRole).amountMinor);
  assert.equal(event.ledgerSnapshot?.source, source(ledgerRole));
}
async function ensureCreatedMatch(role, entryRole, rowRole, input) {
  const event = await ensureEvent(role, 'match', () => ({ action: 'bank-statement.create-entry', lineId: line(rowRole).id, entry: input }));
  const entry = assertLedger(entryRole, input); assert.equal(event.ledgerEntryId, entry.id); assert.equal(event.ledgerSnapshot?.source, source(entryRole));
  checkpoint.ids[entryRole] = entry.id; await save();
}
function assertCloseSnapshot(event, expenseRole) {
  const snapshot = event.snapshot; assert.ok(snapshot); assert.equal(snapshot.outcome, 'matched'); assert.equal(snapshot.sourceSha256, checkpoint.csvSha256);
  assert.equal(snapshot.statementVersion, event.statementVersion); assert.equal(snapshot.balanceStatus, 'matched'); assert.equal(snapshot.crossPeriodMatchCount, 0);
  assert.deepEqual(snapshot.unmatchedLedger, []); assert.equal(snapshot.rows.length, 3);
  for (const [rowRole, ledgerRole] of [['income', 'income'], ['expense', expenseRole], ['fee', 'fee']]) {
    const saved = snapshot.rows.find(row => row.lineId === line(rowRole).id); assert.ok(saved); assert.equal(saved.status, 'matched');
    assert.equal(saved.ledgerEntryId, ledger(ledgerRole).id); assert.equal(saved.ledgerSnapshot?.version, 1); assert.equal(saved.ledgerSnapshot?.amountMinor, line(rowRole).amountMinor);
  }
  assert.equal(snapshot.totals.creditMinor, 100000); assert.equal(snapshot.totals.debitMinor, 26000); assert.equal(snapshot.totals.movementMinor, 74000);
  assert.equal(snapshot.totals.expectedClosingMinor, 74000); assert.equal(snapshot.totals.balanceDifferenceMinor, 0); assert.equal(snapshot.totals.runningBalanceMismatchCount, 0);
}
async function ensureClose(role, expenseRole) {
  const event = await ensureEvent(role, 'close', () => ({ action: 'bank-statement.close', workspaceRevision: workspace.state.revision, acceptDifferences: false })); assertCloseSnapshot(event, expenseRole);
}
async function ensureVoidAndStale() {
  if (!checkpoint.planned.void) {
    assert.equal(statement().status, 'closed'); assert.equal(view().latestClose?.id, checkpoint.ids['close-second']);
    checkpoint.planned.void = { action: 'ledger.void', id: ledger('expense').id, version: ledger('expense').version, reason: source('void-expense') }; await save();
  }
  if (!ledger('expense').voidedAt) await mutate(checkpoint.planned.void);
  assert.equal(ledger('expense').voidReason, checkpoint.planned.void.reason); assert.equal(ledger('expense').version, checkpoint.planned.void.version + 1);
  if (!checkpoint.staleVerified) {
    const current = view(); assert.equal(statement().status, 'closed'); assert.equal(current.latestClose?.id, checkpoint.ids['close-second']);
    assert.equal(current.counts.stale, 1); assert.equal(current.closeStale, true); assert.ok(current.closeStaleReasons.length > 0);
    assert.equal(current.lines.find(row => row.line.id === line('expense').id)?.status, 'stale');
    assertCloseSnapshot(eventFor('close-first'), 'expense'); assertCloseSnapshot(eventFor('close-second'), 'expense');
    checkpoint.staleVerified = true; await save();
  }
  pass('Voiding only the synthetic expense makes the closed result stale while both earlier close snapshots remain intact');
}
function assertFinalState() {
  assertProtected(workspace.state); const current = view(); assert.equal(statement().status, 'closed');
  assert.deepEqual(current.counts, { unmatched: 0, matched: 3, exception: 0, stale: 0 });
  assert.equal(current.closeStale, false); assert.equal(current.sourceRestricted, false); assert.equal(current.hasDifferences, false); assert.equal(current.balanceStatus, 'matched');
  assert.equal(current.latestClose?.id, checkpoint.ids['close-final']); assert.deepEqual(current.unmatchedLedger, []);
  assert.equal(current.totals.ledgerIncomeMinor, 100000); assert.equal(current.totals.ledgerExpenseMinor, 26000);
  assert.equal(current.lines.find(row => row.line.id === line('expense').id)?.ledgerEntryId, ledger('correction').id);
  const ownLedger = workspace.state.ledger.filter(row => row.entityId === house().id);
  assert.deepEqual(ownLedger.map(row => row.id).sort(), ['income', 'expense', 'fee', 'correction'].map(role => ledger(role).id).sort());
  assert.equal(ownLedger.filter(row => !row.voidedAt).length, 3); assert.ok(ledger('expense').voidedAt);
  const events = workspace.state.bankReconciliationEvents.filter(event => event.statementId === statement().id);
  assert.deepEqual(events.map(event => event.id).sort(), eventRoles.map(role => checkpoint.ids[role]).sort());
  assert.deepEqual(events.map(event => event.statementVersion).sort((a, b) => a - b), Array.from({ length: eventRoles.length }, (_, i) => i + 2));
  assert.equal(statement().version, eventRoles.length + 1);
  assert.equal(workspace.state.bankStatements.filter(row => row.entityId === house().id).length, 1);
  assert.equal(workspace.state.documents.filter(row => row.entityId === house().id).length, 1);
  for (const [role, expenseRole] of [['close-first', 'expense'], ['close-second', 'expense'], ['close-final', 'correction']]) assertCloseSnapshot(eventFor(role), expenseRole);
  assert.equal(hash({ ...statement(), version: null, status: null, updatedAt: null }), checkpoint.statementImmutableHash);
  assert.equal(hash(bySource('documents', 'original')), checkpoint.documentHash);
}
async function verifySource() {
  const row = statement(), doc = bySource('documents', 'original'); assert.ok(doc);
  const query = new URLSearchParams({ workspaceId: expectedWorkspace });
  const response = await request('/api/documents/' + encodeURIComponent(doc.id) + '?' + query, { binary: true });
  assert.deepEqual(response.bytes, csvBytes); assert.equal(hash(response.bytes), checkpoint.csvSha256); assert.equal(row.sourceSha256, hash(response.bytes));
  assert.match(response.response.headers.get('content-disposition') || '', /^attachment;/u); assert.equal(response.response.headers.get('x-content-type-options'), 'nosniff');
  const backlink = documentBacklinks(workspace.state, doc.id).find(link => link.id === row.id && link.kind === 'bankStatement' && link.relationship === 'Оригинал банковской выписки');
  assert.ok(backlink);
  assert.ok(documentsForRecord(workspace.state, row.id).some(document => document.id === doc.id));
  pass('The original CSV downloads with identical bytes and SHA-256 and has both statement/document backlinks');
}
function parseExportCsv(text) {
  const rows = []; let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]; if (i === 0 && ch === '\uFEFF') continue;
    if (ch === '"') { if (quoted && text[i + 1] === '"') { field += '"'; i++; } else quoted = !quoted; }
    else if (!quoted && ch === ',') { row.push(field); field = ''; }
    else if (!quoted && (ch === '\n' || ch === '\r')) { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(field); rows.push(row); row = []; field = ''; }
    else field += ch;
  }
  assert.equal(quoted, false); if (field || row.length) { row.push(field); rows.push(row); }
  const headers = rows.shift(); assert.ok(headers?.includes('field_path')); assert.equal(new Set(headers).size, headers.length);
  return rows.map(cells => { assert.equal(cells.length, headers.length); return Object.fromEntries(headers.map((key, i) => [key, cells[i]])); });
}
function csvFields(value, prefix = '') {
  return Object.entries(value).flatMap(([key, item]) => {
    const fieldPath = prefix + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1');
    if (item && typeof item === 'object' && !Array.isArray(item) && Object.keys(item).length) return csvFields(item, fieldPath);
    let text = item === null || item === undefined ? '' : typeof item === 'object' ? JSON.stringify(item) : String(item);
    if (typeof item === 'string' && (/^[\s\uFEFF]*[=+\-@]/u.test(text) || /^[\t\r\n]/u.test(text))) text = "'" + text;
    return [[fieldPath, text]];
  });
}
async function verifyExports() {
  const row = statement(), current = view(), query = new URLSearchParams({ workspaceId: expectedWorkspace, scope: 'record' });
  const route = '/api/records/' + encodeURIComponent(row.id) + '?' + query;
  const result = await request(route + '&format=json'), payload = result.body;
  assert.equal(payload.format, 'qala-atlas-records'); assert.equal(payload.workspaceId, expectedWorkspace); assert.equal(payload.workspaceRevision, workspace.state.revision);
  assert.equal(payload.scope, 'record'); assert.equal(payload.rootId, row.id); assert.equal(payload.binaryFilesIncluded, false); assert.equal(payload.records.length, 1);
  assert.equal(payload.root.kind, 'bankStatement'); assert.equal(payload.root.entityId, house().id); assert.equal(payload.root.version, row.version);
  for (const key of ['id', 'entityId', 'currency', 'fund', 'accountLabel', 'periodFrom', 'periodTo', 'status', 'version', 'openingBalanceMinor', 'closingBalanceMinor', 'sourceDocumentId', 'sourceDocumentVersion', 'sourceFileName', 'sourceSize', 'sourceSha256', 'normalizedRowsSha256', 'sourceMapping', 'sourceDelimiter', 'sourceEncoding', 'lines']) assert.deepEqual(payload.root.data[key], row[key], 'JSON ' + key);
  assert.deepEqual(payload.root.data.events, workspace.state.bankReconciliationEvents.filter(event => event.statementId === row.id));
  assert.deepEqual(payload.root.data.currentReview, { counts: current.counts, totals: current.totals, balanceStatus: current.balanceStatus, hasDifferences: current.hasDifferences, crossPeriodMatchCount: current.crossPeriodMatchCount, closeStale: current.closeStale, closeStaleReasons: current.closeStaleReasons, latestCloseEventId: current.latestClose?.id ?? null, sourceRestricted: current.sourceRestricted });
  assert.deepEqual(payload.root.data.lineReviews, current.lines.map(item => ({ lineId: item.line.id, status: item.status, ledgerEntryId: item.ledgerEntryId, reason: item.reason, staleReason: item.staleReason })));
  assert.ok(payload.root.links.some(link => link.id === checkpoint.ids.original && link.kind === 'document' && link.relationship === 'originalStatement'));
  assert.equal(result.response.headers.get('x-content-type-options'), 'nosniff');
  const csv = await request(route + '&format=csv', { binary: true }); assert.match(csv.response.headers.get('content-type') || '', /^text\/csv/u);
  const rows = parseExportCsv(csv.bytes.toString('utf8'));
  for (const item of rows) { assert.equal(item.workspace_id, expectedWorkspace); assert.equal(item.record_id, row.id); assert.equal(item.record_kind, 'bankStatement'); assert.equal(item.entity_id, house().id); assert.equal(item.version, String(row.version)); }
  const fields = csvFields(payload.root.data); assert.equal(rows.length, fields.length);
  for (const [fieldPath, text] of fields) { const matches = rows.filter(item => item.field_path === fieldPath); assert.equal(matches.length, 1, fieldPath); assert.equal(matches[0].value, text, fieldPath); }
  const document = await request('/api/records/' + encodeURIComponent(checkpoint.ids.original) + '?' + query + '&format=json');
  assert.equal(document.body.root.kind, 'document'); assert.equal(document.body.root.data.bankStatementId, row.id);
  assert.equal(Object.hasOwn(document.body.root.data, 'fileKey'), false); assert.equal(typeof document.body.root.data.downloadUrl, 'string');
  assert.ok(document.body.root.data.downloadUrl.includes(encodeURIComponent(checkpoint.ids.original)));
  pass('Addressed JSON and CSV preserve all statement rows, current review and immutable close history; document export links the original without a storage key');
}
function ownSnapshots() {
  return { house: hash(house()), statement: hash(statement()), document: hash(bySource('documents', 'original')),
    ledger: Object.fromEntries(['income', 'expense', 'fee', 'correction'].map(role => [ledger(role).id, hash(ledger(role))])),
    events: Object.fromEntries(workspace.state.bankReconciliationEvents.filter(event => event.statementId === statement().id).map(event => [event.id, hash(event)])),
    audit: Object.fromEntries(workspace.state.audit.filter(entry => entry.entityId === house().id).map(entry => [entry.id, hash(entry)])) };
}
async function seed() {
  if (checkpoint.seedCompletedAt) throw new Error('Seed already completed. Use the same checkpoint with --phase verify-restart; do not create another synthetic set.');
  await ensureHouse(); await ensureLedger('income', ledgerInput('income', 1000, '2026-11-02', 'income'));
  await ensureLedger('expense', ledgerInput('expense', 250, '2026-11-03', 'expense'));
  await ensureImport(); pass('One synthetic house, two cash entries and a three-line statement are created with an atomic original source');
  await verifyDuplicateImport();
  await ensureMatch('match-income', 'income', 'income'); await ensureMatch('match-expense', 'expense', 'expense');
  await ensureEvent('reset-expense', 'reset', () => ({ action: 'bank-statement.reset', lineId: line('expense').id }));
  await ensureMatch('rematch-expense', 'expense', 'expense');
  await ensureCreatedMatch('create-fee', 'fee', 'fee', ledgerInput('fee', 10, '2026-11-04', 'expense'));
  await ensureClose('close-first', 'expense');
  await ensureEvent('reopen-first', 'reopen', () => ({ action: 'bank-statement.reopen' })); await ensureClose('close-second', 'expense');
  pass('Explicit match, reset/rematch, creation of the missing fee, close, reasoned reopen and second close preserve their history');
  await ensureVoidAndStale();
  await ensureEvent('reopen-correction', 'reopen', () => ({ action: 'bank-statement.reopen' }));
  await ensureEvent('reset-stale', 'reset', () => ({ action: 'bank-statement.reset', lineId: line('expense').id }));
  await ensureCreatedMatch('create-correction', 'correction', 'expense', ledgerInput('correction', 250, '2026-11-03', 'expense'));
  await ensureClose('close-final', 'correction'); assertFinalState();
  pass('An explicit correction restores three current matches and preserves the voided entry, all 12 events and all three close snapshots');
  await verifySource(); await verifyExports(); workspace = await getWorkspace(); assertFinalState();
  checkpoint.seedSnapshots = ownSnapshots(); checkpoint.seedCompletedAt = new Date().toISOString(); await save();
  pass('All pre-existing records are unchanged; the same IDs and history are checkpointed for an external server restart');
}
async function verifyRestart() {
  assert.ok(checkpoint.seedCompletedAt && checkpoint.seedSnapshots && checkpoint.staleVerified && checkpoint.duplicateRejected, 'Complete the seed phase before restart verification.');
  assertFinalState(); assert.deepEqual(ownSnapshots(), checkpoint.seedSnapshots, 'Synthetic records or immutable history differ after restart.');
  pass('The same synthetic house, statement, source, four ledger records and all saved events/snapshots persist after restart');
  await verifySource(); await verifyExports(); workspace = await getWorkspace(); assertFinalState(); assert.deepEqual(ownSnapshots(), checkpoint.seedSnapshots);
  pass('Restart verification used GET only and all pre-existing records remain unchanged');
  checkpoint.restartVerifiedAt = new Date().toISOString(); await save();
}

try {
  if (!outside(projectRoot, stateFile)) throw new Error('The checkpoint must be outside the source project.');
  await mkdir(path.dirname(stateFile), { recursive: true });
  const canonicalParent = await realpath(path.dirname(stateFile));
  if (!outside(await realpath(projectRoot), path.join(canonicalParent, path.basename(stateFile)))) throw new Error('The checkpoint resolves inside the source project.');
  lock = await open(lockFile, 'wx', 0o600); await lock.writeFile(JSON.stringify({ pid: process.pid, phase, startedAt }) + '\n');
  try { checkpoint = JSON.parse(await readFile(stateFile, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (checkpoint) {
    assert.equal(checkpoint.format, FORMAT); assert.equal(checkpoint.base, base); assert.equal(checkpoint.workspaceId, expectedWorkspace);
    assert.match(checkpoint.runId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
    assert.ok(checkpoint.protectedRecords && checkpoint.protectedHeader && checkpoint.ids && checkpoint.planned && checkpoint.eventHashes);
  } else if (phase !== 'seed') throw new Error('The seed checkpoint does not exist.');
  workspace = await getWorkspace();
  const [parser, bankView, documentLinks, template] = await Promise.all([
    import('../lib/bank-csv.ts'), import('../lib/bank-reconciliation-view.ts'), import('../lib/document-links.ts'),
    readFile(new URL('../docs/examples/bank-statement-synthetic.csv', import.meta.url), 'utf8'),
  ]);
  ({ buildBankStatementView } = bankView); ({ documentBacklinks, documentsForRecord } = documentLinks);
  if (!checkpoint) {
    assert.ok(!workspace.state.entities.some(row => row.name === TITLE || row.source?.startsWith(TITLE + '; synthetic; run=')), 'A v0.16 synthetic house already exists. Recover its original checkpoint instead of creating duplicates.');
    checkpoint = { format: FORMAT, title: TITLE, base, workspaceId: expectedWorkspace, runId: randomUUID(), createdAt: startedAt, ids: {}, planned: {}, eventHashes: {},
      protectedRecords: protectedRecords(workspace.state), protectedHeader: { name: workspace.state.name, mode: workspace.state.mode, schemaVersion: workspace.state.schemaVersion } };
  } else assertProtected(workspace.state);
  assert.equal(template.split('SYNTHETIC-RUN').length - 1, 3, 'The expected synthetic fixture has changed.');
  csvBytes = Buffer.from(template.replaceAll('SYNTHETIC-RUN', checkpoint.runId), 'utf8');
  if (checkpoint.csvSha256) assert.equal(hash(csvBytes), checkpoint.csvSha256, 'The fixture bytes differ from this run\'s saved source.');
  checkpoint.csvSha256 = hash(csvBytes); csvPreview = parser.previewBankCsv(csvBytes.toString('utf8'), mapping, ';');
  assert.equal(csvPreview.canImport, true); assert.equal(csvPreview.rows.length, 3); assert.equal(csvPreview.summary.netMinor, 74000);
  await save(); pass('The actual HTTP server uses the fixed portable owner, exposes v0.16 permissions and accepts the exact synthetic CSV preview');
  if (phase === 'seed') await seed(); else await verifyRestart();
  const result = { result: 'PASS', phase, title: TITLE, startedAt, finishedAt: new Date().toISOString(), passed: checks.length, checks, workspaceId: expectedWorkspace, runId: checkpoint.runId, ids: checkpoint.ids, sourceSha256: checkpoint.csvSha256, stateFile,
    limitations: ['Only this run\'s synthetic house, statement, source and four ledger records are created or changed.', 'The operator stops and restarts the real server; the script cannot prove a restart occurred.', 'Staleness and backlinks use shipped pure helpers on state returned over HTTP.', 'Duplicate rejection checks unchanged workspace records, not independent inspection of orphan objects in storage.', 'This local-owner smoke does not prove separate-account permissions, a real bank integration or production readiness.'] };
  await atomicJson(resultFile, result);
  console.log(JSON.stringify({ result: 'PASS', phase, passed: checks.length, workspaceId: expectedWorkspace, ids: checkpoint.ids, sourceSha256: checkpoint.csvSha256, stateFile, resultFile }, null, 2));
} catch (error) {
  const failure = { result: 'FAIL', phase, startedAt, finishedAt: new Date().toISOString(), passed: checks.length, checks, error: error instanceof Error ? error.message : String(error), runId: checkpoint?.runId, stateFile };
  let written = false; if (lock) { try { await atomicJson(resultFile, failure); written = true; } catch { /* Preserve the original error. */ } }
  console.error(JSON.stringify({ result: 'FAIL', phase, passed: checks.length, error: failure.error, stateFile, resultFile: written ? resultFile : null }, null, 2)); process.exitCode = 1;
} finally {
  if (lock) { await lock.close(); await unlink(lockFile); }
}
