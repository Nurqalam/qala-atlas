#!/usr/bin/env node
// Real HTTP checks against an already initialized portable server. No auth override or seed.
// Diagnostic POSTs do not persist grants. The sole /api/access POST must fail before SQL.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FORMAT = 'qala-access-inspection-http-smoke-v1';
const usage = 'node tests/access-inspection-http-smoke.mjs --phase run|verify-restart --base http://127.0.0.1:5173 --checkpoint ABSOLUTE_PATH_OUTSIDE_PROJECT --out ABSOLUTE_NEW_PROOF_JSON';
if (process.argv.length === 3 && ['--help', '-h'].includes(process.argv[2])) { console.log(usage); process.exit(0); }
const options = {};
for (let index = 2; index < process.argv.length; index += 2) {
  const key = process.argv[index], value = process.argv[index + 1];
  if (!['--phase', '--base', '--checkpoint', '--out'].includes(key) || !value || Object.hasOwn(options, key)) throw new Error(usage);
  options[key] = value;
}
const phase = options['--phase'], base = options['--base'];
if (!['run', 'verify-restart'].includes(phase)) throw new Error('An explicit run or verify-restart phase is required. ' + usage);
const port = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/u.exec(base || '')?.[1];
if (!port || Number(port) > 65535) throw new Error('Only an explicit http://127.0.0.1:PORT address is accepted.');
for (const key of ['--checkpoint', '--out']) if (!options[key] || !path.isAbsolute(options[key])) throw new Error(`${key} must be an explicit absolute path outside the project.`);
const checkpointFile = path.resolve(options['--checkpoint']), outFile = path.resolve(options['--out']);
if (path.relative(checkpointFile, outFile) === '') throw new Error('Checkpoint and proof must use different files.');
const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const startedAt = new Date().toISOString(), runId = randomUUID(), checks = [];
const modules = ['overview', 'technical', 'utilities', 'condition', 'facade', 'finance', 'works', 'documents', 'relations', 'history'];
const inspectionRoute = '/api/access/inspection';
const missingId = 'access-http-missing-' + randomUUID();
let proofHandle, checkpointHandle, checkpointCommitted = false, checkpoint, before, after, selectedEntityId;
let managerFingerprint, publicFingerprint, inspectionSummary, baselineEstablished = false;

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
const hash = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(canonical(value))).digest('hex');
const expectedWorkspace = 'ws_' + hash('local-development-owner').slice(0, 32);
function outside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative);
}
async function checkedExternalPath(filename) {
  if (!outside(projectRoot, filename)) throw new Error('Checkpoint and proof must be outside the source project.');
  const canonicalRoot = await realpath(projectRoot);
  let ancestor = path.dirname(filename);
  while (true) {
    try {
      const resolved = await realpath(ancestor);
      if (!outside(canonicalRoot, path.resolve(resolved, path.relative(ancestor, filename)))) throw new Error('An output path resolves inside the source project.');
      break;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = path.dirname(ancestor);
      if (parent === ancestor) throw error;
      ancestor = parent;
    }
  }
  await mkdir(path.dirname(filename), { recursive: true });
  return path.join(await realpath(path.dirname(filename)), path.basename(filename));
}
async function writeJson(handle, value) {
  await handle.writeFile(JSON.stringify(value, null, 2) + '\n'); await handle.sync();
}
async function check(name, execute) {
  try { await execute(); checks.push({ name, result: 'PASS' }); console.log('PASS ' + name); }
  catch (error) { checks.push({ name, result: 'FAIL' }); throw error; }
}
function assertLocal(payload) {
  assert.equal(payload.meta?.workspaceId, expectedWorkspace, 'Not the fixed portable local owner workspace.');
  assert.equal(payload.meta?.isOwner, true); assert.equal(payload.meta?.role, 'owner');
  assert.equal(payload.meta?.signedIn, false); assert.equal(payload.meta?.storage, 'preview');
  assert.ok(Number.isSafeInteger(payload.state?.revision)); assert.ok(Array.isArray(payload.state?.entities));
}
async function request(route, { body, raw, expected = 200, origin = base, html = false, allowPlainOriginRejection = false } = {}) {
  const posting = body !== undefined || raw !== undefined;
  const pathname = route.split('?')[0];
  if (allowPlainOriginRejection) {
    assert.equal(pathname, inspectionRoute); assert.equal(posting, true);
    assert.equal(origin, 'https://foreign.invalid'); assert.equal(expected, 403); assert.equal(html, false);
  }
  if (posting && pathname !== inspectionRoute) {
    assert.equal(pathname, '/api/access', 'No workspace or document mutation route is permitted.');
    assert.equal(raw, undefined);
    assert.deepEqual(body, { action: 'member.revoke', id: missingId }, 'Only a missing-version revoke of a known-absent ID is permitted.');
    assert.equal(expected, 422); assert.equal(baselineEstablished, true);
  }
  if (!posting) assert.ok(['/', '/api/workspace', '/api/access'].includes(pathname), 'Unexpected read route.');
  const response = await fetch(base + route, {
    method: posting ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: { 'X-Qala-Workspace': expectedWorkspace, ...(posting ? { Origin: origin, 'Content-Type': 'application/json' } : {}) },
    ...(posting ? { body: raw ?? JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  let payload, frameworkOriginRejection = false;
  if (!html) {
    try { payload = JSON.parse(text); }
    catch {
      // The portable framework can reject this foreign Origin before the JSON route runs.
      if (allowPlainOriginRejection && response.status === 403 && /^text\/plain(?:;|$)/i.test(response.headers.get('content-type') || '')) frameworkOriginRejection = true;
      else throw new Error(`${pathname} returned a non-JSON response (HTTP ${response.status}).`);
    }
  }
  if (response.status !== expected) throw new Error(`${pathname} returned HTTP ${response.status}, expected ${expected} (${payload?.code || 'NO_ERROR_CODE'}).`);
  if (!html && !frameworkOriginRejection) assert.match(response.headers.get('cache-control') || '', /(?:^|,)\s*no-store(?:,|$)/, 'API responses must not be cached.');
  return html ? text : payload;
}
async function accessRows(kind) {
  const rows = [], seen = new Set(), seenCursors = new Set();
  let cursor, pages = 0;
  do {
    const query = new URLSearchParams({ kind, limit: '40' }); if (cursor) query.set('cursor', cursor);
    const page = await request('/api/access?' + query);
    assert.deepEqual(Object.keys(page).sort(), ['hasMore', 'items', 'kind', 'nextCursor']);
    assert.equal(page.kind, kind); assert.ok(Array.isArray(page.items)); assert.ok(page.items.length <= 40);
    assert.equal(typeof page.hasMore, 'boolean');
    assert.ok(page.nextCursor === null || typeof page.nextCursor === 'string' && page.nextCursor.length > 0 && page.nextCursor.length <= 4096);
    assert.equal(page.hasMore, page.nextCursor !== null);
    if (page.hasMore) assert.equal(page.items.length, 40);
    for (const item of page.items) {
      assert.equal(typeof item.id, 'string'); assert.equal(item.workspaceId, expectedWorkspace); assert.equal(typeof item.email, 'string');
      assert.ok(!seen.has(item.id), 'Duplicate registry row across pages.'); seen.add(item.id);
      assert.ok(Array.isArray(item.entityIds) && Array.isArray(item.modules));
      if (kind === 'members') assert.ok(Number.isSafeInteger(item.version) && item.version > 0);
      for (const key of ['token', 'tokenHash', 'token_hash', 'claim_token', 'claimToken', 'accepted_by']) assert.equal(Object.hasOwn(item, key), false, `Unexpected registry secret: ${key}`);
      rows.push(item);
    }
    cursor = page.nextCursor;
    if (cursor) { assert.ok(!seenCursors.has(cursor), 'Repeated registry cursor.'); seenCursors.add(cursor); }
    assert.ok(++pages <= 250, 'Registry exceeds the bounded 10,000-row HTTP smoke limit.');
  } while (cursor);
  const timeKey = kind === 'members' ? 'validFrom' : 'createdAt';
  for (let index = 1; index < rows.length; index++) {
    const previous = rows[index - 1], current = rows[index];
    assert.ok(previous[timeKey] > current[timeKey] || previous[timeKey] === current[timeKey] && previous.id > current.id, 'Registry keyset order changed.');
  }
  return rows;
}
function registrySnapshot(rows) { return { count: rows.length, sha256: hash(rows), records: rows.map(row => ({ id: row.id, sha256: hash(row) })) }; }
async function snapshot() {
  const workspace = await request('/api/workspace'); assertLocal(workspace);
  const members = await accessRows('members'), invitations = await accessRows('invitations');
  const legacy = await request('/api/access');
  assert.deepEqual(legacy.members, members.slice(0, 200)); assert.deepEqual(legacy.invitations, invitations.slice(0, 200));
  assert.deepEqual(legacy.hasMore, { members: members.length > 200, invitations: invitations.length > 200 });
  return { workspace, members, invitations, proof: {
    stateHash: hash(workspace.state), revision: workspace.state.revision,
    access: { members: registrySnapshot(members), invitations: registrySnapshot(invitations) },
  } };
}
function assertDecision(value) {
  assert.equal(typeof value?.allowed, 'boolean'); assert.ok(Array.isArray(value.reasons));
  assert.ok(value.reasons.every(reason => typeof reason === 'string' && reason.length > 0));
  assert.equal(value.allowed ? value.reasons.length === 0 : value.reasons.length > 0, true);
}
function assertInspection(result, role, house, revision) {
  assert.ok(Number.isFinite(Date.parse(result.checkedAt))); assert.equal(result.workspaceRevision, revision);
  assert.equal(result.subject?.kind, 'draft'); assert.equal(result.subject.id, null); assert.equal(result.subject.version, null);
  assert.equal(result.subject.role, role); assert.equal(result.subject.organizationId, null); assert.equal(result.subject.organizationName, null);
  assert.equal(result.subject.validTo, null); assert.ok(Array.isArray(result.subject.notes) && result.subject.notes.length > 0);
  assert.equal(result.assignment, null); assert.deepEqual(result.configured, { entityIds: [house.id], modules });
  assert.equal(result.selected?.entityId, house.id); assert.equal(result.selected.entityName, house.name);
  assert.deepEqual(result.selected.sections.map(item => item.section), modules);
  for (const section of result.selected.sections) { assertDecision(section.read); assertDecision(section.edit); if (section.accept) assertDecision(section.accept); }
  assert.equal(result.effective.readableEntityCount, result.effective.objects.length);
  assert.equal(result.effective.editableEntityCount, result.effective.objects.filter(item => item.editSections.length > 0).length);
  const forbidden = new Set(['principalId', 'createdByPrincipalId', 'submittedByPrincipalId', 'fileKey', 'token', 'tokenHash', 'token_hash', 'claim_token']);
  const inspectKeys = value => {
    if (Array.isArray(value)) { for (const item of value) inspectKeys(item); }
    else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) { assert.ok(!forbidden.has(key), 'Inspection exposed ' + key); inspectKeys(item); }
  };
  inspectKeys(result);
}
function inspectionFingerprint(result) {
  // Draft starts now on each request; both fields are clocks, not stored permissions.
  const { checkedAt: _checkedAt, ...stable } = result;
  const { validFrom: _validFrom, ...subject } = stable.subject;
  return hash({ ...stable, subject });
}
function assertCheckpoint(value) {
  assert.equal(value?.format, FORMAT); assert.equal(value.base, base); assert.equal(value.workspaceId, expectedWorkspace);
  assert.equal(value.completed, true); assert.equal(typeof value.selectedEntityId, 'string');
  assert.match(value.snapshot?.stateHash || '', /^[a-f0-9]{64}$/); assert.ok(Number.isSafeInteger(value.snapshot?.revision));
  for (const kind of ['members', 'invitations']) {
    const registry = value.snapshot.access?.[kind];
    assert.ok(Number.isSafeInteger(registry?.count) && registry.count >= 0); assert.match(registry?.sha256 || '', /^[a-f0-9]{64}$/);
    assert.ok(Array.isArray(registry?.records) && registry.records.length === registry.count);
  }
  assert.match(value.managerFingerprint || '', /^[a-f0-9]{64}$/); assert.match(value.publicFingerprint || '', /^[a-f0-9]{64}$/);
}

try {
  const canonicalCheckpoint = await checkedExternalPath(checkpointFile), canonicalOut = await checkedExternalPath(outFile);
  if (path.relative(canonicalCheckpoint, canonicalOut) === '') throw new Error('Checkpoint and proof resolve to the same file.');
  proofHandle = await open(outFile, 'wx', 0o600);
  if (phase === 'run') checkpointHandle = await open(checkpointFile, 'wx', 0o600);
  else {
    if (!outside(await realpath(projectRoot), await realpath(checkpointFile))) throw new Error('The checkpoint resolves inside the source project.');
    checkpoint = JSON.parse(await readFile(checkpointFile, 'utf8')); assertCheckpoint(checkpoint);
  }
  await check('Root page returns HTTP 200 from the explicit loopback server', async () => assert.match(await request('/', { html: true }), /<html[\s>]/i));
  await check('Portable owner workspace and complete paginated access registries are readable without auth headers', async () => {
    before = await snapshot();
    assert.ok(!before.members.some(row => row.id === missingId) && !before.invitations.some(row => row.id === missingId));
    baselineEstablished = true;
  });
  if (phase === 'verify-restart') await check('Workspace revision, full state hash and both access registries match the saved pre-restart checkpoint', async () => assert.deepEqual(before.proof, checkpoint.snapshot));
  const houses = before.workspace.state.entities.filter(entity => ['building', 'geo_building'].includes(entity.typeId) && entity.status !== 'archived' && !entity.createdByOrganizationId);
  const house = phase === 'verify-restart' ? houses.find(entity => entity.id === checkpoint.selectedEntityId)
    : houses.find(entity => entity.id === 'building-18') || houses.find(entity => entity.visibility === 'public') || houses[0];
  assert.ok(house, 'An existing active house without organization authorship is required; this smoke never creates one.');
  selectedEntityId = house.id;
  const draft = role => ({ subject: { kind: 'draft', grant: { role, organizationId: null, entityIds: [house.id], modules, validTo: null } }, entityId: house.id });
  await check('Manager draft inspection returns current metadata and full allowed house sections without saving access', async () => {
    const result = await request(inspectionRoute, { body: draft('manager') });
    assertInspection(result, 'manager', house, before.proof.revision);
    assert.deepEqual(result.effective.modules, modules);
    for (const section of result.selected.sections) { assert.equal(section.read.allowed, true); assert.equal(section.edit.allowed, true); }
    assert.equal(result.selected.sections.find(section => section.section === 'works').accept.allowed, true);
    managerFingerprint = inspectionFingerprint(result);
    inspectionSummary = { manager: { checkedAt: result.checkedAt, selectedEntityId: house.id, modules: result.effective.modules, readableEntityCount: result.effective.readableEntityCount } };
  });
  await check('Public-role draft cannot edit, accept work or read finance despite configured full modules', async () => {
    const result = await request(inspectionRoute, { body: draft('public') });
    assertInspection(result, 'public', house, before.proof.revision);
    assert.equal(result.effective.editableEntityCount, 0);
    assert.ok(result.effective.modules.every(section => ['overview', 'utilities', 'condition'].includes(section)));
    for (const section of result.selected.sections) { assert.equal(section.edit.allowed, false); if (section.accept) assert.equal(section.accept.allowed, false); }
    const finance = result.selected.sections.find(section => section.section === 'finance'); assert.equal(finance.read.allowed, false);
    assert.match(finance.read.reasons.join(' '), /роль/i);
    publicFingerprint = inspectionFingerprint(result);
    inspectionSummary.public = { checkedAt: result.checkedAt, modules: result.effective.modules, editableEntityCount: result.effective.editableEntityCount, financeAllowed: false };
  });
  await check('Malformed JSON and extra inspection fields are rejected', async () => {
    assert.equal((await request(inspectionRoute, { raw: '{"subject":', expected: 400 })).code, 'INVALID_JSON');
    assert.equal((await request(inspectionRoute, { body: { ...draft('manager'), unauthorized: true }, expected: 422 })).code, 'INSPECTION');
  });
  await check('Foreign-origin inspection is rejected before calculation', async () => {
    const rejected = await request(inspectionRoute, { body: draft('manager'), origin: 'https://foreign.invalid', expected: 403, allowPlainOriginRejection: true });
    if (rejected !== undefined) assert.equal(rejected.code, 'ORIGIN');
  });
  await check('Invalid registry cursor and unversioned revoke of an absent ID are rejected', async () => {
    assert.equal((await request('/api/access?kind=members&cursor=invalid!', { expected: 422 })).code, 'VALIDATION');
    assert.equal((await request('/api/access', { body: { action: 'member.revoke', id: missingId }, expected: 422 })).code, 'VERSION');
  });
  await check('Unknown membership and invitation inspections both return 404', async () => {
    for (const kind of ['member', 'invitation']) assert.equal((await request(inspectionRoute, { body: { subject: { kind, id: missingId }, entityId: house.id }, expected: 404 })).code, 'NOT_FOUND');
  });
  await check('Every diagnostic and rejected request leaves workspace and access registries unchanged', async () => {
    after = await snapshot(); assert.deepEqual(after.proof, before.proof);
  });
  if (phase === 'verify-restart') await check('Both role decisions are unchanged after the externally performed restart', async () => {
    assert.equal(managerFingerprint, checkpoint.managerFingerprint); assert.equal(publicFingerprint, checkpoint.publicFingerprint);
  });
  if (phase === 'run') {
    checkpoint = { format: FORMAT, completed: true, base, workspaceId: expectedWorkspace, runId, createdAt: startedAt, completedAt: new Date().toISOString(), selectedEntityId, snapshot: after.proof, managerFingerprint, publicFingerprint };
    await writeJson(checkpointHandle, checkpoint); checkpointCommitted = true;
  }
  const result = { format: FORMAT, result: 'PASS', phase, base, startedAt, finishedAt: new Date().toISOString(), runId, checkpointRunId: checkpoint.runId,
    passed: checks.length, checks, workspaceId: expectedWorkspace, selectedEntityId, before: before.proof, after: after.proof, inspection: inspectionSummary,
    managerFingerprint, publicFingerprint, checkpointFile, outFile,
    scope: 'Actual HTTP for the fixed portable owner; no seed, identity headers, invitations or successful mutations. Preservation covers API-visible workspace and complete access registries. Server restart is performed externally; independent-account access is not established by this check.' };
  await writeJson(proofHandle, result);
  console.log(JSON.stringify({ result: 'PASS', phase, passed: checks.length, workspaceId: expectedWorkspace, revision: after.proof.revision, stateHash: after.proof.stateHash, checkpointFile, outFile }, null, 2));
} catch (error) {
  let preservationError;
  if (baselineEstablished && !after) {
    try { after = await snapshot(); assert.deepEqual(after.proof, before.proof); }
    catch (failure) { preservationError = failure instanceof Error ? failure.message : String(failure); }
  }
  const result = { format: FORMAT, result: 'FAIL', phase, base, startedAt, finishedAt: new Date().toISOString(), runId, passed: checks.filter(check => check.result === 'PASS').length,
    checks, error: error instanceof Error ? error.message : String(error), preservationError, before: before?.proof, after: after?.proof, checkpointFile, outFile };
  let proofWritten = false;
  if (proofHandle) { try { await writeJson(proofHandle, result); proofWritten = true; } catch { /* Preserve the initial failure; existing files were never overwritten. */ } }
  console.error(JSON.stringify({ result: 'FAIL', phase, error: result.error, preservationError, passed: result.passed, outFile: proofWritten ? outFile : null }, null, 2));
  process.exitCode = 1;
} finally {
  if (proofHandle) await proofHandle.close();
  if (checkpointHandle) { await checkpointHandle.close(); if (!checkpointCommitted) await unlink(checkpointFile); }
}
