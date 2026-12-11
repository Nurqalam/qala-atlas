#!/usr/bin/env node
// Actual portable-server HTTP checks. Only this run's new synthetic records
// are changed. Checkpoints and results must live outside the source directory.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TITLE = 'Проверка локального запуска v0.14';
const FORMAT = 'qala-portable-runtime-smoke-v1';
const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const options = {};
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i];
  if (!['--phase', '--base', '--state'].includes(key) || !process.argv[i + 1] || options[key]) throw new Error('Usage: node scripts/local-runtime-smoke.mjs --phase seed|verify-restart --base http://127.0.0.1:5173 [--state ABSOLUTE_PATH]');
  options[key] = process.argv[i + 1];
}
const phase = options['--phase'];
const base = options['--base'];
if (!['seed', 'verify-restart'].includes(phase)) throw new Error('An explicit --phase seed or verify-restart is required.');
if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/u.test(base || '') || Number(new URL(base).port) > 65535) throw new Error('An explicit http://127.0.0.1:PORT address is required; other hosts and URLs are refused.');
const requestedState = options['--state'] || process.env.QALA_SMOKE_STATE_FILE;
if (!requestedState || !path.isAbsolute(requestedState)) throw new Error('Set QALA_SMOKE_STATE_FILE or --state to an absolute checkpoint filename outside the project.');
const stateFile = path.resolve(requestedState);
const relativeState = path.relative(projectRoot, stateFile);
if (!relativeState.startsWith('..' + path.sep) && relativeState !== '..' && !path.isAbsolute(relativeState)) throw new Error('The checkpoint must be outside the source project.');
const resultFile = stateFile + '.' + phase + '.result.json';
const lockFile = stateFile + '.lock';
const startedAt = new Date().toISOString();
const checks = [];
let checkpoint, workspace, lock;
const hash = value => createHash('sha256').update(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex');
const expectedWorkspace = 'ws_' + hash('local-development-owner').slice(0, 32);

async function atomicJson(filename, value) {
  const temporary = filename + '.' + randomUUID() + '.tmp';
  try { await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); await rename(temporary, filename); }
  finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
}
async function save() { checkpoint.updatedAt = new Date().toISOString(); await atomicJson(stateFile, checkpoint); }
function pass(name) { checks.push({ name, result: 'PASS' }); }
function source(role) { return `${TITLE}; synthetic; run=${checkpoint.runId}; role=${role}`; }
function bySource(collection, role) {
  const found = (workspace.state[collection] || []).filter(item => item.source === source(role));
  assert.ok(found.length <= 1, `Duplicate records for this run: ${role}. No automatic repair is performed.`);
  return found[0];
}
function assertLocal(payload) {
  assert.equal(payload.meta?.workspaceId, expectedWorkspace, 'Not the expected fixed local owner workspace.');
  assert.equal(payload.meta?.isOwner, true); assert.equal(payload.meta?.role, 'owner');
  assert.equal(payload.meta?.signedIn, false); assert.equal(payload.meta?.storage, 'preview');
  assert.ok(Number.isSafeInteger(payload.state?.revision));
}
async function request(route, { body, headers = {}, expected = 200, binary = false } = {}) {
  const response = await fetch(base + route, {
    method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000),
    headers: { ...(checkpoint?.workspaceId ? { 'X-Qala-Workspace': checkpoint.workspaceId } : {}), ...headers,
      ...(body === undefined ? {} : { Origin: base, ...(body instanceof FormData ? {} : { 'Content-Type': 'application/json' }) }) },
    ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }),
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  if (response.status !== expected) {
    let detail = '';
    try { const parsed = JSON.parse(bytes.toString('utf8')); detail = parsed.code || 'JSON_ERROR'; } catch { detail = 'NON_JSON_RESPONSE'; }
    throw new Error(`${route.split('?')[0]} returned HTTP ${response.status}, expected ${expected} (${detail}).`);
  }
  return { response, bytes, body: binary ? undefined : JSON.parse(bytes.toString('utf8')) };
}
async function getWorkspace(headers = {}) {
  const result = await request('/api/workspace', { headers }); assertLocal(result.body); return result.body;
}
async function stableIdentity() {
  const initial = await getWorkspace();
  const forged = { 'oai-authenticated-user-id': 'synthetic-other-' + checkpoint.runId, 'oai-authenticated-user-email': 'synthetic@qala.test', 'oai-authenticated-user-full-name': 'Synthetic', 'oai-authenticated-user-full-name-encoding': 'percent-encoded-utf-8' };
  for (const [label, headers] of [['cookie', { Cookie: '__sites_local_auth=1' }], ['forged headers', forged], ['cookie and forged headers', { Cookie: '__sites_local_auth=1', ...forged }]]) {
    const candidate = await getWorkspace(headers);
    assert.equal(hash(candidate.state), hash(initial.state), 'Local state changed between identity variants: ' + label);
    pass('Fixed local owner and identical state with ' + label);
  }
  pass('Owner-only portable mode without cookies');
  return initial;
}
function protectedRecords(state) {
  return Object.fromEntries(Object.entries(state).filter(([, value]) => Array.isArray(value)).map(([collection, rows]) => [collection,
    Object.fromEntries(rows.map(row => { assert.equal(typeof row.id, 'string'); return [row.id, hash(row)]; }))]));
}
function assertPreviousRecordsUnchanged(state) {
  for (const [collection, records] of Object.entries(checkpoint.protectedRecords)) {
    const current = new Map((state[collection] || []).map(row => [row.id, hash(row)]));
    for (const [id, digest] of Object.entries(records)) assert.equal(current.get(id), digest, `A pre-existing ${collection} record changed or disappeared: ${id}`);
  }
  assert.deepEqual({ name: state.name, mode: state.mode, schemaVersion: state.schemaVersion }, checkpoint.protectedHeader);
}
async function mutate(mutation, expected = 200) {
  const result = await request('/api/workspace', { body: mutation, expected });
  if (expected === 200) { assertLocal(result.body); workspace = result.body; assertPreviousRecordsUnchanged(workspace.state); await save(); }
  return result;
}
async function ensureEntity(role, typeId, name, parentId) {
  let entity = bySource('entities', role);
  if (!entity) {
    await mutate({ action: 'entity.create', entity: { typeId, name, parentId, description: `${TITLE}. Только синтетические данные; не сведения о реальном объекте.`, address: 'Учебный адрес', status: 'active', visibility: 'staff', data: {}, source: source(role) } });
    entity = bySource('entities', role);
  }
  assert.ok(entity); assert.equal(entity.typeId, typeId); assert.equal(entity.parentId, parentId); assert.equal(entity.name, name);
  checkpoint.ids[role] = entity.id; await save(); return entity;
}
async function ensureWork() {
  let work = bySource('works', 'work');
  if (!work) {
    await mutate({ action: 'work.create', work: { entityId: checkpoint.ids.house, title: 'Синтетическая работа · проверка файлов и финансов', description: TITLE, status: 'planned', priority: 'normal', contractorId: null, dueDate: '2026-11-30', plannedAmount: null, actualAmount: 0, source: source('work') } });
    work = bySource('works', 'work');
  }
  assert.ok(work); assert.equal(work.entityId, checkpoint.ids.house); checkpoint.ids.work = work.id; await save();
}
async function ensureLedger(role, fund, kind, amount, date, commitmentId = null) {
  let entry = bySource('ledger', role);
  const workId = fund === 'current' && ['commitment', 'expense'].includes(kind) ? checkpoint.ids.work : null;
  if (!entry) {
    await mutate({ action: 'ledger.create', entry: { entityId: checkpoint.ids.house, fund, kind, amount, date, title: 'Синтетическая операция · ' + role, workId, commitmentId, source: source(role) } });
    entry = bySource('ledger', role);
  }
  assert.ok(entry);
  for (const [key, value] of Object.entries({ entityId: checkpoint.ids.house, fund, kind, amount, date, workId, commitmentId })) assert.equal(entry[key] ?? null, value, role + ': ' + key);
  checkpoint.ids[role] = entry.id; await save(); return entry;
}
function fixtureBytes() { return Buffer.from(`${TITLE}\nrun=${checkpoint.runId}\nSynthetic file without personal data.\n`, 'utf8'); }
async function ensureUpload() {
  let document = bySource('documents', 'attachment');
  if (!document) {
    const form = new FormData();
    form.set('file', new File([fixtureBytes()], `qala-local-smoke-${checkpoint.runId}.txt`, { type: 'text/plain' }));
    for (const [key, value] of Object.entries({ entityId: checkpoint.ids.house, workId: checkpoint.ids.work, title: 'Синтетический файл · проверка R2', category: 'Прочее', visibility: 'staff', dataClass: 'operational', source: source('attachment') })) form.set(key, value);
    const response = await request('/api/documents', { body: form }); assertLocal(response.body); workspace = response.body;
    assertPreviousRecordsUnchanged(workspace.state); document = bySource('documents', 'attachment');
  }
  assert.ok(document); assert.equal(document.entityId, checkpoint.ids.house); assert.equal(document.workId, checkpoint.ids.work); assert.equal(document.demo, false); assert.equal(document.dataClass, 'operational');
  checkpoint.ids.attachment = document.id; checkpoint.attachmentSha256 = hash(fixtureBytes()); await save();
}
async function verifyDownload() {
  const result = await request('/api/documents/' + encodeURIComponent(checkpoint.ids.attachment), { binary: true });
  assert.deepEqual(result.bytes, fixtureBytes()); assert.equal(hash(result.bytes), checkpoint.attachmentSha256);
  assert.match(result.response.headers.get('content-disposition') || '', /^attachment;/u);
  assert.equal(result.response.headers.get('x-content-type-options'), 'nosniff');
  pass('R2 attachment download matches exact uploaded bytes');
}
function parseCsv(text) {
  const rows = []; let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (i === 0 && ch === '\uFEFF') continue;
    if (ch === '"') { if (quoted && text[i + 1] === '"') { field += '"'; i++; } else quoted = !quoted; }
    else if (!quoted && ch === ',') { row.push(field); field = ''; }
    else if (!quoted && (ch === '\n' || ch === '\r')) { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(field); rows.push(row); row = []; field = ''; }
    else field += ch;
  }
  assert.equal(quoted, false, 'CSV has an unterminated quoted field.');
  if (field || row.length) { row.push(field); rows.push(row); }
  const headers = rows.shift(); assert.ok(headers?.includes('workspace_revision'));
  return rows.map(cells => { assert.equal(cells.length, headers.length); return Object.fromEntries(headers.map((key, i) => [key, cells[i]])); });
}
async function verifyFinance() {
  workspace = await getWorkspace(); assertPreviousRecordsUnchanged(workspace.state);
  const query = new URLSearchParams({ workspaceId: checkpoint.workspaceId, houseId: checkpoint.ids.house, periodKind: 'month', period: '2026-11', expectedRevision: String(workspace.state.revision) });
  const json = await request('/api/house-financial-report?' + query + '&format=json');
  const report = json.body;
  assert.equal(report.format, 'qala-atlas-house-financial-report'); assert.equal(report.workspaceRevision, workspace.state.revision); assert.equal(report.house.id, checkpoint.ids.house);
  assert.equal(report.financialAccess, 'full'); assert.equal(report.basis.bankReconciled, false); assert.equal(report.basis.officialForm, false);
  const expected = { current: { openingBalance: 1000, income: 250.25, expenses: 100.1, closingBalance: 1150.15, commitmentsRemaining: 199.9 }, savings: { openingBalance: 500, income: 50, expenses: 20, closingBalance: 530 } };
  for (const [fund, values] of Object.entries(expected)) {
    assert.equal(report.funds[fund].balanceStatus, 'calculated');
    for (const [key, value] of Object.entries(values)) assert.equal(report.funds[fund][key], value, `${fund}.${key}`);
  }
  assert.ok(report.entries.some(entry => entry.id === checkpoint.ids.currentVoided && entry.voidedAt));
  assert.ok(report.documents.some(document => document.id === checkpoint.ids.attachment));
  const expectedEntryIds = Object.keys(checkpoint.ids).filter(key => /^(current|savings)/u.test(key)).map(key => checkpoint.ids[key]).sort();
  assert.deepEqual(report.entries.map(entry => entry.id).sort(), expectedEntryIds);
  assert.equal(json.response.headers.get('x-qala-revision'), String(workspace.state.revision));
  pass('Financial JSON: fund arithmetic, cancellation, commitment remainder, document and exact record IDs');
  const csv = await request('/api/house-financial-report?' + query + '&format=csv', { binary: true });
  assert.match(csv.response.headers.get('content-type') || '', /^text\/csv/u);
  assert.equal(csv.response.headers.get('x-qala-revision'), String(workspace.state.revision));
  const rows = parseCsv(csv.bytes.toString('utf8'));
  for (const row of rows) { assert.equal(row.workspace_revision, String(workspace.state.revision)); assert.equal(row.house_id, checkpoint.ids.house); }
  for (const [fund, values] of Object.entries(expected)) for (const [key, value] of Object.entries(values)) {
    const matches = rows.filter(row => row.section === 'funds.' + fund && row.field === key);
    assert.equal(matches.length, 1); assert.equal(matches[0].value, String(value));
  }
  pass('Financial CSV contains the same revision and numeric results as JSON');
  const staleQuery = new URLSearchParams(query); staleQuery.set('expectedRevision', String(workspace.state.revision - 1));
  const stale = await request('/api/house-financial-report?' + staleQuery, { expected: 409 }); assert.equal(stale.body.code, 'CONFLICT');
  pass('Outdated financial report revision returns HTTP 409');
  checkpoint.financial = { period: '2026-11', expected, revision: workspace.state.revision, entries: expectedEntryIds, csvRows: rows.length }; await save();
}
function ownSnapshots(state) {
  return Object.fromEntries(['entities', 'works', 'ledger', 'documents'].map(collection => [collection,
    Object.fromEntries((state[collection] || []).filter(row => typeof row.source === 'string' && row.source.includes(`run=${checkpoint.runId};`)).map(row => [row.id, hash(row)]))]));
}
async function seed() {
  if (checkpoint.seedCompletedAt) throw new Error('This checkpoint already completed seed. Stop/start the server, then use --phase verify-restart.');
  await ensureEntity('root', 'city', TITLE, null);
  let house = await ensureEntity('house', 'building', 'Учебный дом · проверка сохранения v0.14', checkpoint.ids.root);
  const editedDescription = `${TITLE}. Изменение сохранено; run=${checkpoint.runId}.`;
  if (house.description !== editedDescription) await mutate({ action: 'entity.update', id: house.id, version: house.version, patch: { description: editedDescription } });
  house = bySource('entities', 'house'); assert.equal(house.description, editedDescription); assert.ok(house.version >= 2);
  const stale = await mutate({ action: 'entity.update', id: house.id, version: 1, patch: { description: 'Эта устаревшая запись должна быть отклонена.' } }, 409); assert.equal(stale.body.code, 'CONFLICT');
  pass('Create/read/update persists and stale object version returns HTTP 409');
  const equipment = await ensureEntity('equipment', 'equipment', 'Контрольный объект · архив v0.14', checkpoint.ids.house);
  if (!checkpoint.relationDeleted) {
    let relation = bySource('relations', 'relation');
    if (!relation && !checkpoint.ids.relation) { await mutate({ action: 'relation.create', relation: { fromId: house.id, toId: equipment.id, type: 'located', label: 'Синтетическая проверочная связь', source: source('relation') } }); relation = bySource('relations', 'relation'); }
    if (relation) { checkpoint.ids.relation = relation.id; await save(); await mutate({ action: 'relation.delete', id: relation.id }); }
    assert.ok(checkpoint.ids.relation); assert.ok(!workspace.state.relations.some(row => row.id === checkpoint.ids.relation)); checkpoint.relationDeleted = true; await save();
  }
  if (bySource('entities', 'equipment').status !== 'archived') await mutate({ action: 'entity.update', id: equipment.id, version: bySource('entities', 'equipment').version, patch: { status: 'archived' } });
  pass('Only the new synthetic relation is deleted; the new equipment record is archived');
  await ensureWork();
  await ensureLedger('currentOpening', 'current', 'opening', 1000, '2026-10-01');
  await ensureLedger('currentIncome', 'current', 'income', 250.25, '2026-11-05');
  const obligation = await ensureLedger('currentCommitment', 'current', 'commitment', 300, '2026-11-01');
  await ensureLedger('currentExpense', 'current', 'expense', 100.1, '2026-11-06', obligation.id);
  const cancelled = await ensureLedger('currentVoided', 'current', 'expense', 7.25, '2026-11-08');
  if (!cancelled.voidedAt) await mutate({ action: 'ledger.void', id: cancelled.id, version: cancelled.version, reason: TITLE + ': синтетическая проверка аннулирования' });
  await ensureLedger('savingsOpening', 'savings', 'opening', 500, '2026-10-01');
  await ensureLedger('savingsIncome', 'savings', 'income', 50, '2026-11-04');
  await ensureLedger('savingsExpense', 'savings', 'expense', 20, '2026-11-07');
  await ensureUpload(); await verifyDownload(); await verifyFinance();
  workspace = await getWorkspace(); assertPreviousRecordsUnchanged(workspace.state); pass('All pre-existing records remain byte-equivalent in their JSON representation');
  checkpoint.seedSnapshots = ownSnapshots(workspace.state); checkpoint.seedRevision = workspace.state.revision; checkpoint.seedCompletedAt = new Date().toISOString(); await save();
  pass('Seed checkpoint saved for a separate server stop/start verification');
}
async function verifyRestart() {
  assert.ok(checkpoint.seedCompletedAt && checkpoint.seedSnapshots, 'Complete seed before restart verification.');
  assert.deepEqual(ownSnapshots(workspace.state), checkpoint.seedSnapshots, 'Synthetic D1 records differ from the saved seed checkpoint.');
  assert.ok(!workspace.state.relations.some(row => row.id === checkpoint.ids.relation));
  assert.equal(bySource('entities', 'equipment')?.status, 'archived');
  pass('D1 object versions, archived record, ledger, work and document metadata match the saved checkpoint');
  await verifyDownload(); await verifyFinance(); assertPreviousRecordsUnchanged(workspace.state);
  pass('Pre-existing records remain unchanged after the external restart');
  checkpoint.restartVerifiedAt = new Date().toISOString(); await save();
}

try {
  await mkdir(path.dirname(stateFile), { recursive: true });
  lock = await open(lockFile, 'wx', 0o600); await lock.writeFile(JSON.stringify({ pid: process.pid, phase, startedAt }) + '\n');
  try { checkpoint = JSON.parse(await readFile(stateFile, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (checkpoint) {
    assert.equal(checkpoint.format, FORMAT); assert.equal(checkpoint.base, base); assert.equal(checkpoint.workspaceId, expectedWorkspace); assert.match(checkpoint.runId, /^[0-9a-f-]{36}$/u);
  } else {
    if (phase !== 'seed') throw new Error('The seed checkpoint does not exist.');
    checkpoint = { format: FORMAT, title: TITLE, base, workspaceId: expectedWorkspace, runId: randomUUID(), createdAt: startedAt, ids: {} };
  }
  workspace = await stableIdentity();
  if (!checkpoint.protectedRecords) {
    checkpoint.protectedRecords = protectedRecords(workspace.state);
    checkpoint.protectedHeader = { name: workspace.state.name, mode: workspace.state.mode, schemaVersion: workspace.state.schemaVersion };
    await save();
  } else assertPreviousRecordsUnchanged(workspace.state);
  if (phase === 'seed') await seed(); else await verifyRestart();
  const result = { result: 'PASS', phase, title: TITLE, startedAt, finishedAt: new Date().toISOString(), passed: checks.length, checks, workspaceId: checkpoint.workspaceId, runId: checkpoint.runId, ids: checkpoint.ids, stateFile, limitations: ['A new synthetic tree inside the fixed local owner workspace; no second workspace API is claimed.', 'The operator performs the server stop/start between phases; this script does not stop servers.', 'No existing entity is edited; a synthetic relation is deleted and a synthetic equipment record is archived.', 'Local HTTP/D1/R2 verification does not prove multi-account access or production readiness.'] };
  await atomicJson(resultFile, result);
  console.log(JSON.stringify({ result: 'PASS', phase, passed: checks.length, workspaceId: checkpoint.workspaceId, rootId: checkpoint.ids.root, houseId: checkpoint.ids.house, stateFile, resultFile }, null, 2));
} catch (error) {
  const failure = { result: 'FAIL', phase, startedAt, finishedAt: new Date().toISOString(), passed: checks.length, checks, error: error instanceof Error ? error.message : String(error), runId: checkpoint?.runId, stateFile };
  let reportWritten = false;
  if (lock) { try { await atomicJson(resultFile, failure); reportWritten = true; } catch {} }
  console.error(JSON.stringify({ result: 'FAIL', phase, passed: checks.length, error: failure.error, stateFile, resultFile: reportWritten ? resultFile : null }, null, 2));
  process.exitCode = 1;
} finally {
  if (lock) { await lock.close(); await unlink(lockFile); }
}
