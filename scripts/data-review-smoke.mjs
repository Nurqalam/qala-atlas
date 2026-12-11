#!/usr/bin/env node
// Explicit, owner-only HTTP verification of v0.15 on a real portable server.
// Only this run's synthetic entity is edited. verify-restart performs no POST.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TITLE = 'Проверка актуальности сведений v0.15';
const FORMAT = 'qala-local-data-review-smoke-v1';
const usage = 'node scripts/data-review-smoke.mjs --phase seed|verify-restart --base http://127.0.0.1:5173 --state ABSOLUTE_PATH_OUTSIDE_PROJECT';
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
const requestedState = options['--state'] || process.env.QALA_DATA_REVIEW_SMOKE_STATE_FILE;
if (!requestedState || !path.isAbsolute(requestedState)) throw new Error('Set --state or QALA_DATA_REVIEW_SMOKE_STATE_FILE to an absolute checkpoint path outside the project.');
const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const stateFile = path.resolve(requestedState), resultFile = stateFile + '.' + phase + '.result.json', lockFile = stateFile + '.lock';
const startedAt = new Date().toISOString(), checks = [];
let checkpoint, workspace, lock, dataReviewFreshness;

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
const hash = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(canonical(value))).digest('hex');
const expectedWorkspace = 'ws_' + hash('local-development-owner').slice(0, 32);
const source = role => `${TITLE}; synthetic; run=${checkpoint.runId}; role=${role}`;
const initialDescription = () => `${TITLE}. Синтетический объект; не сведения о реальном доме. run=${checkpoint.runId}.`;
const editedDescription = () => `${TITLE}. Описание изменено после первой проверки; только синтетические данные. run=${checkpoint.runId}.`;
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
function localDay() {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Aqtau', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}
function assertLocal(payload) {
  assert.equal(payload.meta?.workspaceId, expectedWorkspace, 'Not the fixed local-development-owner workspace.');
  assert.equal(payload.meta?.isOwner, true); assert.equal(payload.meta?.role, 'owner');
  assert.equal(payload.meta?.signedIn, false); assert.equal(payload.meta?.storage, 'preview');
  assert.ok(Number.isSafeInteger(payload.state?.revision));
  assert.ok(Array.isArray(payload.state.dataReviews), 'The server does not expose v0.15 dataReviews. No records will be created.');
  assert.ok(payload.meta.dataReview?.createSections && typeof payload.meta.dataReview.createSections === 'object', 'The server does not expose data-review permissions.');
}
async function request(route, { body, expected = 200, csv = false } = {}) {
  if (phase === 'verify-restart' && body !== undefined) throw new Error('verify-restart never sends mutations.');
  const response = await fetch(base + route, {
    method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000),
    headers: { 'X-Qala-Workspace': expectedWorkspace, ...(body === undefined ? {} : { Origin: base, 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (response.status !== expected) {
    let code = 'NON_JSON_RESPONSE';
    try { code = JSON.parse(text).code || 'JSON_ERROR'; } catch { /* Never print a server body containing other records. */ }
    throw new Error(`${route.split('?')[0]} returned HTTP ${response.status}, expected ${expected} (${code}).`);
  }
  return { response, body: csv ? text : JSON.parse(text) };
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
}
function bySource(collection, role) {
  const matches = workspace.state[collection].filter(row => row.source === source(role));
  assert.ok(matches.length <= 1, `Duplicate synthetic ${role} records. No automatic repair is attempted.`);
  if (checkpoint.ids[role]) assert.equal(matches[0]?.id, checkpoint.ids[role], `Saved ${role} record is missing or replaced.`);
  return matches[0];
}
function entity() { const row = bySource('entities', 'entity'); assert.ok(row, 'The synthetic entity is missing.'); return row; }
function review(role) { const row = bySource('dataReviews', role); assert.ok(row, `The ${role} review is missing.`); return row; }
async function mutate(body) {
  const result = await request('/api/workspace', { body }); assertLocal(result.body); workspace = result.body;
  assertProtected(workspace.state); await save();
}
async function ensureEntity() {
  let row = bySource('entities', 'entity');
  if (!row) {
    await mutate({ action: 'entity.create', entity: { typeId: 'building', name: TITLE, parentId: null, description: initialDescription(), address: 'Учебный адрес', status: 'active', visibility: 'staff', data: {}, source: source('entity') } });
    row = bySource('entities', 'entity');
  }
  assert.ok(row); assert.equal(row.name, TITLE); assert.equal(row.typeId, 'building'); assert.equal(row.parentId, null);
  assert.ok(workspace.meta.dataReview.createSections[row.id]?.includes('overview'), 'Overview review is not allowed for the new synthetic entity.');
  checkpoint.ids.entity = row.id; await save();
}
async function ensureReview(role, description) {
  let row = bySource('dataReviews', role);
  if (!checkpoint.planned[role]) {
    assert.equal(row, undefined, 'An unplanned review already exists for this run.');
    checkpoint.planned[role] = { entityVersion: entity().version, input: { entityId: entity().id, section: 'overview', status: 'confirmed', source: source(role), checkedOn: localDay(), nextReviewOn: null, note: `${TITLE}; ${role}; только контроль программного поведения.`, documentIds: [] } };
    await save();
  }
  const planned = checkpoint.planned[role];
  if (!row) {
    const before = hash(entity());
    await mutate({ action: 'data-review.create', ...planned });
    assert.equal(hash(entity()), before, 'Creating a review changed the entity, its version or verification flag.');
    row = bySource('dataReviews', role);
  }
  assert.ok(row); assert.match(row.id, /^data-review-/u); assert.equal(row.version, 1);
  assert.equal(row.reviewedEntityVersion, planned.entityVersion);
  for (const [key, value] of Object.entries(planned.input)) assert.deepEqual(row[key], value, `${role}.${key}`);
  assert.ok(Number.isFinite(Date.parse(row.createdAt))); assert.ok(typeof row.createdBy === 'string' && row.createdBy.length > 0);
  assert.ok(Array.isArray(row.fields), 'An immutable fields snapshot is required.');
  assert.equal(row.fields.find(field => field.key === 'entity.description')?.value, description);
  if (checkpoint.reviewHashes[role]) assert.equal(hash(row), checkpoint.reviewHashes[role], `${role} history was rewritten.`);
  checkpoint.ids[role] = row.id; checkpoint.reviewHashes[role] = hash(row); await save();
  return row;
}
function assertFreshness(status, role) {
  const result = dataReviewFreshness(workspace.state, checkpoint.ids.entity, 'overview', new Date().toISOString());
  assert.equal(result.status, status); assert.equal(result.review?.id, checkpoint.ids[role]);
}
async function editOwnEntity() {
  const first = review('initial'); assert.equal(hash(first), checkpoint.reviewHashes.initial);
  if (!checkpoint.edit) {
    assert.equal(entity().version, first.reviewedEntityVersion); assert.equal(entity().description, initialDescription());
    checkpoint.edit = { beforeVersion: entity().version, description: editedDescription() }; await save();
  }
  if (entity().description !== checkpoint.edit.description) {
    assert.equal(entity().version, checkpoint.edit.beforeVersion, 'The synthetic entity was edited outside this smoke run.');
    await mutate({ action: 'entity.update', id: checkpoint.ids.entity, version: checkpoint.edit.beforeVersion, patch: { description: checkpoint.edit.description } });
  }
  assert.equal(entity().version, checkpoint.edit.beforeVersion + 1);
  assert.equal(hash(review('initial')), checkpoint.reviewHashes.initial, 'Editing an entity rewrote its earlier review.');
  checkpoint.editedEntityVersion = entity().version; await save();
}
async function verifyStale() {
  workspace = await getWorkspace(); assertProtected(workspace.state);
  const before = hash(workspace.state);
  const result = await request('/api/workspace', { expected: 409, body: { action: 'data-review.create', entityVersion: review('initial').reviewedEntityVersion,
    input: { ...checkpoint.planned.initial.input, source: source('rejected-stale'), checkedOn: localDay() } } });
  assert.equal(result.body.code, 'CONFLICT');
  workspace = await getWorkspace(); assert.equal(hash(workspace.state), before, 'A rejected stale review modified workspace state.');
  pass('An outdated entityVersion returns HTTP 409 and makes no state change');
}
function parseCsv(text) {
  const rows = []; let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]; if (i === 0 && ch === '\uFEFF') continue;
    if (ch === '"') { if (quoted && text[i + 1] === '"') { field += '"'; i++; } else quoted = !quoted; }
    else if (!quoted && ch === ',') { row.push(field); field = ''; }
    else if (!quoted && (ch === '\n' || ch === '\r')) { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(field); rows.push(row); row = []; field = ''; }
    else field += ch;
  }
  assert.equal(quoted, false); if (field || row.length) { row.push(field); rows.push(row); }
  const headers = rows.shift(); assert.ok(headers?.includes('field_path'));
  return rows.map(cells => { assert.equal(cells.length, headers.length); return Object.fromEntries(headers.map((key, i) => [key, cells[i]])); });
}
async function verifyExports() {
  for (const role of ['initial', 'current']) {
    const row = review(role), query = new URLSearchParams({ workspaceId: expectedWorkspace, scope: 'record' });
    const route = '/api/records/' + encodeURIComponent(row.id) + '?' + query;
    const json = await request(route + '&format=json'), payload = json.body;
    assert.equal(payload.format, 'qala-atlas-records'); assert.equal(payload.workspaceId, expectedWorkspace);
    assert.equal(payload.workspaceRevision, workspace.state.revision); assert.equal(payload.rootId, row.id); assert.equal(payload.scope, 'record');
    assert.equal(payload.binaryFilesIncluded, false); assert.equal(payload.records.length, 1);
    assert.equal(payload.root.kind, 'dataReview'); assert.equal(payload.root.entityId, checkpoint.ids.entity); assert.equal(payload.root.version, 1);
    const exportedKeys = ['id', 'entityId', 'section', 'status', 'source', 'checkedOn', 'nextReviewOn', 'note', 'documentIds', 'reviewedEntityVersion', 'createdAt', 'createdBy', 'fields'];
    for (const key of exportedKeys) assert.deepEqual(payload.root.data[key], row[key], `JSON ${role}.${key}`);
    const currentFields = { currentEntityVersion: entity().version, freshnessStatus: role === 'initial' ? 'changed' : 'confirmed', isLatestReview: role === 'current', supersededBy: role === 'initial' ? checkpoint.ids.current : null };
    for (const [key, value] of Object.entries(currentFields)) assert.equal(payload.root.data[key], value, `JSON ${role}.${key}`);
    assert.ok(Number.isFinite(Date.parse(payload.root.data.freshnessAsOf)));
    assert.equal(json.response.headers.get('x-content-type-options'), 'nosniff');
    const csv = await request(route + '&format=csv', { csv: true });
    assert.match(csv.response.headers.get('content-type') || '', /^text\/csv/u);
    const csvRows = parseCsv(csv.body);
    for (const item of csvRows) { assert.equal(item.workspace_id, expectedWorkspace); assert.equal(item.record_id, row.id); assert.equal(item.record_kind, 'dataReview'); assert.equal(item.entity_id, checkpoint.ids.entity); assert.equal(item.version, '1'); }
    for (const key of exportedKeys) {
      const values = csvRows.filter(item => item.field_path === '/' + key); assert.equal(values.length, 1, `CSV ${role}.${key}`);
      const expected = row[key] === null ? '' : typeof row[key] === 'object' ? JSON.stringify(row[key]) : String(row[key]);
      assert.equal(values[0].value, expected, `CSV ${role}.${key}`);
    }
    for (const [key, value] of Object.entries(currentFields)) {
      const values = csvRows.filter(item => item.field_path === '/' + key); assert.equal(values.length, 1);
      assert.equal(values[0].value, value === null ? '' : String(value), `CSV ${role}.${key}`);
    }
    assert.ok(Number.isFinite(Date.parse(csvRows.find(item => item.field_path === '/freshnessAsOf')?.value)));
  }
  pass('Both immutable reviews export through addressed JSON and CSV with their exact fields snapshots');
}
function ownSnapshots() {
  const rows = workspace.state.dataReviews.filter(row => row.entityId === checkpoint.ids.entity);
  assert.deepEqual(rows.map(row => row.id).sort(), [checkpoint.ids.initial, checkpoint.ids.current].sort());
  return { entity: hash(entity()), reviews: Object.fromEntries(rows.map(row => [row.id, hash(row)])) };
}
async function seed() {
  if (checkpoint.seedCompletedAt) throw new Error('Seed already completed. Reuse this checkpoint with --phase verify-restart; do not create a second synthetic set.');
  await ensureEntity(); await ensureReview('initial', initialDescription());
  if (!checkpoint.initialConfirmed) {
    assertFreshness('confirmed', 'initial'); checkpoint.initialConfirmed = true; await save();
  }
  pass('The first confirmed review captures the original entity fields without modifying that entity');
  await editOwnEntity();
  if (!bySource('dataReviews', 'current')) assertFreshness('changed', 'initial');
  pass('Editing only the synthetic entity preserves the first review and exposes its older entity version');
  await verifyStale(); await ensureReview('current', editedDescription()); assertFreshness('confirmed', 'current');
  assert.equal(hash(review('initial')), checkpoint.reviewHashes.initial);
  pass('A second confirmed review restores freshness while the original review remains unchanged');
  await verifyExports(); workspace = await getWorkspace(); assertProtected(workspace.state);
  checkpoint.seedSnapshots = ownSnapshots(); checkpoint.seedCompletedAt = new Date().toISOString(); await save();
  pass('Pre-existing records are unchanged and the checkpoint is saved for an external server restart');
}
async function verifyRestart() {
  assert.ok(checkpoint.seedCompletedAt && checkpoint.seedSnapshots, 'Complete seed before restart verification.');
  assert.deepEqual(ownSnapshots(), checkpoint.seedSnapshots, 'Synthetic entity or review history differs after restart.');
  assert.equal(entity().version, checkpoint.editedEntityVersion);
  assert.equal(review('initial').fields.find(field => field.key === 'entity.description')?.value, initialDescription());
  assert.equal(review('current').fields.find(field => field.key === 'entity.description')?.value, editedDescription());
  assertFreshness('confirmed', 'current'); pass('Entity versions and both immutable review snapshots persist after restart');
  await verifyExports(); assertProtected(workspace.state); pass('Pre-existing records remain unchanged; restart verification sent no mutations');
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
    assert.ok(checkpoint.protectedRecords && checkpoint.protectedHeader && checkpoint.ids && checkpoint.planned && checkpoint.reviewHashes);
  } else if (phase !== 'seed') throw new Error('The seed checkpoint does not exist.');
  workspace = await getWorkspace();
  ({ dataReviewFreshness } = await import('../lib/data-review-status.ts'));
  if (!checkpoint) {
    assert.ok(!workspace.state.entities.some(row => row.name === TITLE || row.source?.startsWith(TITLE + '; synthetic; run=')), 'A v0.15 synthetic entity already exists. Recover its original checkpoint instead of creating duplicates.');
    checkpoint = { format: FORMAT, title: TITLE, base, workspaceId: expectedWorkspace, runId: randomUUID(), createdAt: startedAt, ids: {}, planned: {}, reviewHashes: {},
      protectedRecords: protectedRecords(workspace.state), protectedHeader: { name: workspace.state.name, mode: workspace.state.mode, schemaVersion: workspace.state.schemaVersion } };
    await save();
  } else assertProtected(workspace.state);
  pass('The actual HTTP server uses the fixed portable local owner and exposes v0.15 review permissions');
  if (phase === 'seed') await seed(); else await verifyRestart();
  const result = { result: 'PASS', phase, title: TITLE, startedAt, finishedAt: new Date().toISOString(), passed: checks.length, checks, workspaceId: expectedWorkspace, runId: checkpoint.runId, ids: checkpoint.ids, stateFile,
    limitations: ['Only one synthetic entity and two new reviews are created in the existing local owner workspace.', 'The operator stops and restarts the server; the script does not stop it.', 'Freshness is evaluated by the shipped pure helper on state read through HTTP.', 'This check does not prove independent-account permissions or production readiness.'] };
  await atomicJson(resultFile, result);
  console.log(JSON.stringify({ result: 'PASS', phase, passed: checks.length, workspaceId: expectedWorkspace, ids: checkpoint.ids, stateFile, resultFile }, null, 2));
} catch (error) {
  const failure = { result: 'FAIL', phase, startedAt, finishedAt: new Date().toISOString(), passed: checks.length, checks, error: error instanceof Error ? error.message : String(error), runId: checkpoint?.runId, stateFile };
  let written = false; if (lock) { try { await atomicJson(resultFile, failure); written = true; } catch { /* Preserve the original error. */ } }
  console.error(JSON.stringify({ result: 'FAIL', phase, passed: checks.length, error: failure.error, stateFile, resultFile: written ? resultFile : null }, null, 2)); process.exitCode = 1;
} finally {
  if (lock) { await lock.close(); await unlink(lockFile); }
}
