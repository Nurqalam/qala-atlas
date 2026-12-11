#!/usr/bin/env node
// Local managed-preview integration only. Synthetic headers are never hosted credentials.
// No application or file mutation is allowed until two independent identities are verified.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOUSE_OPERATIONS_CATALOG_VERSION } from '../lib/house-operations-catalog.ts';

const usage = 'QALA_TEST_BASE=http://127.0.0.1:PORT node tests/chairman-http-smoke.mjs --phase run|verify-restart --checkpoint ABSOLUTE_PATH_OUTSIDE_PROJECT --out ABSOLUTE_NEW_PROOF_JSON';

/** Reuses the scenario with an explicit test transport; this never supplies production identity. */
export async function runChairmanSmoke({ phase, base, checkpointPath, outPath, transport = globalThis.fetch, transportKind = 'http', workerArtifact = null }) {
const FORMAT = transportKind === 'compiled-worker' ? 'qala-chairman-worker-smoke-v1' : 'qala-chairman-http-smoke-v1';
if (!['run', 'verify-restart'].includes(phase)) throw new Error('An explicit run or verify-restart phase is required. ' + usage);
if (!['http', 'compiled-worker'].includes(transportKind)) throw new Error('Unknown test transport.');
if (transportKind === 'http') {
  const port = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/u.exec(base || '')?.[1];
  if (!port || Number(port) > 65535) throw new Error('Only an explicit QALA_TEST_BASE=http://127.0.0.1:PORT address is accepted.');
} else if (base !== 'https://qala-worker.invalid' || transport === globalThis.fetch || !workerArtifact) throw new Error('Compiled-worker checks require an explicit isolated adapter and artifact identity.');
for (const [key, value] of [['--checkpoint', checkpointPath], ['--out', outPath]]) if (!value || !path.isAbsolute(value)) throw new Error(`${key} must be an explicit absolute path outside the source project.`);
const checkpointFile = path.resolve(checkpointPath), outFile = path.resolve(outPath);
if (checkpointFile === outFile) throw new Error('Checkpoint and proof must use different files.');
const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const startedAt = new Date().toISOString(), checks = [];
const modules = ['overview', 'technical', 'utilities', 'condition', 'facade', 'finance', 'works', 'documents', 'relations', 'history'];
let proofHandle, checkpointHandle, checkpointCommitted = false, checkpoint;
let runId = randomUUID(), workspaceId = '', identitiesVerified = false, owner, chairmanA, chairmanB;
let artifacts = {}, finalSnapshot, outcome, httpRequests = 0;

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
const hash = value => createHash('sha256').update(typeof value === 'string' || value instanceof Uint8Array ? value : JSON.stringify(canonical(value))).digest('hex');
const identity = name => ({ principalId: `chairman-qa-${name}-${runId}`, email: `chairman-qa-${name}-${runId}@qala.test` });
const expectedWorkspace = person => 'ws_' + hash(person.principalId).slice(0, 32);
const identityHeaders = person => ({ 'oai-authenticated-user-id': person.principalId, 'oai-authenticated-user-email': person.email });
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
      const parent = path.dirname(ancestor); if (parent === ancestor) throw error; ancestor = parent;
    }
  }
  await mkdir(path.dirname(filename), { recursive: true });
  return path.join(await realpath(path.dirname(filename)), path.basename(filename));
}
async function writeJson(handle, value) { await handle.writeFile(JSON.stringify(value, null, 2) + '\n'); await handle.sync(); }
async function check(name, execute) {
  try { await execute(); checks.push({ name, result: 'PASS' }); console.log('PASS ' + name); }
  catch (error) { checks.push({ name, result: 'FAIL' }); throw error; }
}
function assertOwnIdentity(payload, person) {
  assert.equal(payload.meta?.workspaceId, expectedWorkspace(person), 'The server did not honor an independent synthetic identity; portable local-owner servers are not supported.');
  assert.equal(payload.meta?.isOwner, true); assert.equal(payload.meta?.role, 'owner');
  assert.equal(payload.meta?.signedIn, true, 'Synthetic identity was not resolved by the managed preview.');
  assert.ok(Number.isSafeInteger(payload.state?.revision)); assert.ok(Array.isArray(payload.state?.entities));
}
async function request(route, { person = owner, body, form, expected = 200, ownWorkspace = false, binary = false } = {}) {
  const posting = body !== undefined || form !== undefined;
  if (posting) {
    assert.equal(phase, 'run', 'Restart verification may not mutate data.');
    assert.equal(identitiesVerified, true, 'Independent identities must be verified before any mutation.');
    assert.equal(workspaceId, expectedWorkspace(owner), 'Only the synthetic owner workspace may be changed.');
    assert.ok(['/api/access', '/api/invitations/accept', '/api/workspace', '/api/documents', '/api/house/schema'].includes(route), 'Unexpected mutation route.');
  }
  assert.ok(route.startsWith('/api/') && !route.includes('://'), 'Only API paths on the explicit loopback origin are accepted.');
  httpRequests += 1;
  const response = await transport(base + route, {
    method: posting ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: { ...identityHeaders(person), ...(!ownWorkspace && workspaceId ? { 'X-Qala-Workspace': workspaceId } : {}), ...(posting ? { Origin: base, ...(form ? {} : { 'Content-Type': 'application/json' }) } : {}) },
    ...(posting ? { body: form || JSON.stringify(body) } : {}),
  });
  assert.match(response.headers.get('cache-control') || '', /(?:^|,)\s*(?:private,\s*)?no-store(?:,|$)/, 'API responses must not be cached.');
  if (binary && expected === 200) {
    assert.equal(response.status, expected, `Unexpected binary response for ${route}.`);
    return new Uint8Array(await response.arrayBuffer());
  }
  let payload;
  try { payload = await response.json(); }
  catch { throw new Error(`${route} returned a non-JSON response (HTTP ${response.status}).`); }
  assert.equal(response.status, expected, `${route}: HTTP ${response.status}, expected ${expected}; ${payload?.code || 'NO_ERROR_CODE'}`);
  return payload;
}
const get = (person = owner, expected = 200) => request('/api/workspace', { person, expected });
const mutate = (body, person = owner, expected = 200) => request('/api/workspace', { person, body, expected });
const grant = (organizationId, entityIds, selectedModules = modules) => ({ organizationId, role: 'manager', entityIds, modules: [...selectedModules], validTo: null });
const updateMember = (member, nextGrant, expected = 200, person = owner) => request('/api/access', { person, expected, body: { action: 'member.update', id: member.id, expectedVersion: member.version, grant: nextGrant } });
const entity = (payload, id) => { const value = payload.state.entities.find(item => item.id === id); assert.ok(value, `Expected entity ${id}.`); return value; };
const absent = (payload, id) => assert.equal(payload.state.entities.some(item => item.id === id), false, `Entity ${id} is outside this member's scope.`);
function fileBytes(label) { return new TextEncoder().encode(`QALA synthetic chairman HTTP proof\n${runId}\n${label}\nКонтроль целостности документа: дом и автор.\n`); }
async function upload(person, entityId, label, expected = 200) {
  const bytes = fileBytes(label), filename = `chairman-${label}.txt`, form = new FormData();
  form.set('file', new File([bytes], filename, { type: 'text/plain' }));
  form.set('entityId', entityId); form.set('title', `Проверка председателя: ${label}`); form.set('category', 'Проверочный документ');
  form.set('visibility', 'staff'); form.set('dataClass', 'operational'); form.set('source', 'Синтетическая проверка независимых участников; не рабочий документ.');
  const result = await request('/api/documents', { person, form, expected });
  if (expected !== 200) return result;
  const document = result.state.documents.find(item => item.filename === filename && item.entityId === entityId);
  assert.ok(document, 'Uploaded document is linked to its selected entity.'); assert.equal(document.size, bytes.byteLength);
  return { id: document.id, entityId, filename, bytes: bytes.byteLength, sha256: hash(bytes) };
}
async function assertDownload(person, document, expected = 200) {
  const value = await request('/api/documents/' + encodeURIComponent(document.id), { person, binary: true, expected });
  if (expected === 200) { assert.equal(value.byteLength, document.bytes); assert.equal(hash(value), document.sha256); }
}
async function accessRows() {
  const result = await request('/api/access?kind=members&limit=40');
  assert.equal(result.kind, 'members'); assert.equal(result.hasMore, false); assert.equal(result.nextCursor, null);
  for (const row of result.items) {
    assert.equal(Object.hasOwn(row, 'principalId'), false); assert.equal(Object.hasOwn(row, 'createdBy'), false);
  }
  assert.equal(result.items.length, 2); return result.items;
}
async function assertOwnerMemberDetail(member, person) {
  const detail = (await request('/api/access/members/' + encodeURIComponent(member.id))).member;
  const { principalId, createdBy, ...publicFields } = detail;
  assert.deepEqual(publicFields, member);
  assert.equal(principalId, person.principalId); assert.equal(createdBy, owner.principalId);
}
async function snapshot() {
  const own = await get(), member = await get(chairmanA), rows = await accessRows();
  const exportedOwner = await request('/api/export'), exportedMember = await request('/api/export', { person: chairmanA });
  assert.equal(exportedOwner.scope, 'full'); assert.equal(exportedMember.scope, 'permitted');
  assert.equal(hash(exportedOwner.state), hash(own.state)); assert.equal(hash(exportedMember.state), hash(member.state));
  assert.equal(own.state.workEvents, undefined); assert.equal(own.state.inboxReceipts, undefined);
  return { revision: own.state.revision, ownerStateSha256: hash(own.state), memberStateSha256: hash(member.state), accessSha256: hash(rows) };
}
function assertCheckpoint(value) {
  assert.equal(value?.format, FORMAT); assert.equal(value.completed, true); assert.equal(value.base, base);
  assert.equal(value.transportKind, transportKind); assert.deepEqual(value.workerArtifact, workerArtifact);
  assert.match(value.runId || '', /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.match(value.workspaceId || '', /^ws_[a-f0-9]{32}$/);
  assert.ok(Number.isSafeInteger(value.snapshot?.revision));
  for (const key of ['ownerStateSha256', 'memberStateSha256', 'accessSha256']) assert.match(value.snapshot[key] || '', /^[a-f0-9]{64}$/);
  for (const key of ['memberAId', 'memberBId', 'createdRecordId']) assert.equal(typeof value.artifacts?.[key], 'string');
  for (const key of ['house18File', 'house19File', 'house20File']) {
    const document = value.artifacts[key]; assert.equal(typeof document?.id, 'string'); assert.equal(typeof document.entityId, 'string');
    assert.ok(Number.isSafeInteger(document.bytes) && document.bytes > 0); assert.match(document.sha256 || '', /^[a-f0-9]{64}$/);
  }
}
async function assertFinalState() {
  const own = await get(), current = await get(chairmanA), rows = await accessRows();
  const a = rows.find(member => member.id === artifacts.memberAId), b = rows.find(member => member.id === artifacts.memberBId);
  assert.ok(a && b); assert.equal(a.revokedAt, null); assert.ok(b.revokedAt);
  assert.deepEqual(a.entityIds, ['building-19']); assert.equal(a.organizationId, 'org-manager');
  assert.equal(a.id, artifacts.memberAId); assert.equal(b.id, artifacts.memberBId);
  assert.equal(a.email, chairmanA.email.toLowerCase()); assert.equal(b.email, chairmanB.email.toLowerCase());
  await assertOwnerMemberDetail(a, chairmanA); await assertOwnerMemberDetail(b, chairmanB);
  assert.equal(current.meta.organizationId, 'org-manager'); assert.equal(current.meta.currentParticipantId, a.id);
  assert.deepEqual(current.meta.assignedEntityIds, ['building-19']);
  entity(current, 'building-19'); absent(current, 'building-18'); absent(current, 'building-20'); absent(current, artifacts.createdRecordId);
  const authored = entity(own, artifacts.createdRecordId);
  assert.equal(authored.createdByOrganizationId, 'org-manager'); assert.equal(authored.createdBy, chairmanA.email);
  assert.equal(authored.parentId, 'building-18'); assert.equal(authored.name, 'Уточнённая услуга председателя · HTTP');
  assert.equal(entity(own, 'roof-18').description, 'Проверка исправления кровли председателем · ' + runId);
  assert.equal(entity(own, 'building-19').description, 'Проверка второго дома председателя · ' + runId);
  for (const document of [artifacts.house18File, artifacts.house19File, artifacts.house20File]) {
    const stored = own.state.documents.find(item => item.id === document.id); assert.ok(stored); assert.equal(stored.entityId, document.entityId);
    const audit = own.state.audit.find(item => item.action === 'document.add' && item.current?.id === document.id);
    assert.ok(audit); assert.equal(audit.actor, document === artifacts.house20File ? chairmanB.email : chairmanA.email);
    await assertDownload(owner, document);
  }
  await assertDownload(chairmanA, artifacts.house19File);
  await assertDownload(chairmanA, artifacts.house18File, 404);
  await assertDownload(chairmanA, artifacts.house20File, 404);
  await get(chairmanB, 403); await assertDownload(chairmanB, artifacts.house20File, 403);
  const audit = own.state.audit.find(item => item.entityId === artifacts.createdRecordId && item.action === 'entity.update');
  assert.ok(audit); assert.equal(audit.actor, chairmanA.email);
}

try {
  const canonicalCheckpoint = await checkedExternalPath(checkpointFile), canonicalOut = await checkedExternalPath(outFile);
  if (canonicalCheckpoint === canonicalOut) throw new Error('Checkpoint and proof resolve to the same file.');
  proofHandle = await open(outFile, 'wx', 0o600);
  if (phase === 'run') checkpointHandle = await open(checkpointFile, 'wx', 0o600);
  else {
    if (!outside(await realpath(projectRoot), await realpath(checkpointFile))) throw new Error('The checkpoint resolves inside the source project.');
    checkpoint = JSON.parse(await readFile(checkpointFile, 'utf8')); assertCheckpoint(checkpoint); runId = checkpoint.runId;
  }
  owner = identity('owner'); chairmanA = identity('a'); chairmanB = identity('b');
  await check('Two synthetic principals resolve to distinct own workspaces before any application mutation', async () => {
    const own = await request('/api/workspace', { person: owner, ownWorkspace: true }); assertOwnIdentity(own, owner);
    const second = await request('/api/workspace', { person: chairmanA, ownWorkspace: true }); assertOwnIdentity(second, chairmanA);
    assert.notEqual(own.meta.workspaceId, second.meta.workspaceId); workspaceId = own.meta.workspaceId;
    assert.notEqual(workspaceId, 'ws_' + hash('local-development-owner').slice(0, 32)); identitiesVerified = true;
  });
  if (phase === 'verify-restart') {
    assert.equal(checkpoint.workspaceId, workspaceId); artifacts = checkpoint.artifacts;
    await check('Saved memberships, authored records, scope restrictions and original file bytes survive the external restart', assertFinalState);
    await check('Full owner/member state, registry and both exports match the pre-restart checkpoint', async () => {
      finalSnapshot = await snapshot(); assert.deepEqual(finalSnapshot, checkpoint.snapshot);
    });
  } else {
    let own = await get();
    await check('Fresh isolated workspace has the required houses and no previously accepted participants', async () => {
      for (const id of ['building-18', 'building-19', 'building-20', 'roof-18', 'lift-19-1', 'org-manager', 'org-lift']) entity(own, id);
      const access = await request('/api/access'); assert.equal(access.members.length, 0); assert.equal(access.invitations.length, 0);
    });
    await check('Owner assigns two houses to one organization and a separate third house to another', async () => {
      own = await request('/api/house/schema', { body: { catalogVersion: HOUSE_OPERATIONS_CATALOG_VERSION, expectedRevision: own.state.revision } });
      for (const [organizationId, entityIds] of [['org-manager', ['building-18', 'building-19']], ['org-lift', ['building-20']]]) {
        own = await mutate({ action: 'organization.assign', version: 0, assignment: { organizationId, entityIds, modules, validFrom: '2020-01-01T00:00:00.000Z', validTo: null, source: 'Синтетическая проверка председателей v0.18; не рабочее закрепление.' } });
      }
    });
    let memberA, memberB;
    const acceptedMemberships = new Map();
    await check('Email-bound invitations reject the other account and cannot be accepted twice', async () => {
      for (const [person, nextGrant] of [[chairmanA, grant('org-manager', ['building-18'])], [chairmanB, grant('org-lift', ['building-20'])]]) {
        const invitation = await request('/api/access', { body: { action: 'invitation.create', invitation: { email: person.email, ...nextGrant } } });
        const wrongPerson = person === chairmanA ? chairmanB : chairmanA;
        await request('/api/invitations/accept', { person: wrongPerson, body: { token: invitation.token }, expected: 403 });
        const accepted = await request('/api/invitations/accept', { person, body: { token: invitation.token } }); assert.equal(accepted.workspaceId, workspaceId);
        assert.equal(typeof accepted.membershipId, 'string'); assert.ok(accepted.membershipId);
        acceptedMemberships.set(person.email.toLowerCase(), { id: accepted.membershipId, grant: nextGrant });
        await request('/api/invitations/accept', { person, body: { token: invitation.token }, expected: 403 });
      }
      const rows = await accessRows(); memberA = rows.find(item => item.id === acceptedMemberships.get(chairmanA.email.toLowerCase()).id); memberB = rows.find(item => item.id === acceptedMemberships.get(chairmanB.email.toLowerCase()).id);
      for (const [email, accepted] of acceptedMemberships) {
        const row = rows.find(item => item.id === accepted.id); assert.ok(row); assert.equal(row.email, email);
        assert.equal(row.organizationId, accepted.grant.organizationId); assert.equal(row.role, accepted.grant.role);
        assert.deepEqual(row.entityIds, accepted.grant.entityIds); assert.deepEqual(row.modules, accepted.grant.modules);
      }
      assert.ok(memberA && memberB); assert.notEqual(memberA.id, memberB.id); artifacts.memberAId = memberA.id; artifacts.memberBId = memberB.id;
    });
    await check('Each chairman sees only assigned houses and descendants with their personal membership', async () => {
      const a = await get(chairmanA), b = await get(chairmanB);
      assert.equal(a.meta.currentParticipantId, memberA.id); assert.equal(b.meta.currentParticipantId, memberB.id);
      assert.equal(a.meta.organizationId, 'org-manager'); assert.equal(b.meta.organizationId, 'org-lift');
      entity(a, 'building-18'); entity(a, 'roof-18'); absent(a, 'building-19'); absent(a, 'building-20');
      entity(b, 'building-20'); absent(b, 'building-18'); absent(b, 'building-19');
      assert.deepEqual(a.meta.assignedEntityIds, ['building-18']); assert.deepEqual(b.meta.assignedEntityIds, ['building-20']);
      await request('/api/access', { person: chairmanA, expected: 403 });
      await assertOwnerMemberDetail(memberA, chairmanA);
      await request('/api/access/members/' + encodeURIComponent(memberA.id), { person: chairmanA, expected: 403 });
    });
    await check('Chairman edits a descendant and creates organization-owned service records with preserved author history', async () => {
      let a = await get(chairmanA), roof = entity(a, 'roof-18');
      a = await mutate({ action: 'entity.update', id: roof.id, version: roof.version, patch: { description: 'Проверка исправления кровли председателем · ' + runId } }, chairmanA);
      const input = { typeId: 'hop_service_plan', name: 'Услуга председателя · HTTP', parentId: 'building-18', description: 'Синтетическая проверка', address: '', status: 'active', visibility: 'staff', data: { serviceName: 'Проверка закрепления домов' }, source: 'Синтетическая проверка независимого участника.' };
      a = await mutate({ action: 'entity.create', entity: input }, chairmanA);
      const created = a.state.entities.find(item => item.name === input.name); assert.ok(created); artifacts.createdRecordId = created.id;
      await mutate({ action: 'entity.update', id: created.id, version: created.version, patch: { name: 'Уточнённая услуга председателя · HTTP' } }, chairmanA);
      const stored = entity(await get(), created.id); assert.equal(stored.createdByOrganizationId, 'org-manager'); assert.equal(stored.createdBy, chairmanA.email);
      await mutate({ action: 'entity.update', id: 'building-20', version: entity(own, 'building-20').version, patch: { name: 'Запрещённое изменение' } }, chairmanA, 403);
    });
    await check('Documents are linked to the chosen house and preserve exact bytes without cross-organization access', async () => {
      artifacts.house18File = await upload(chairmanA, 'roof-18', 'house18'); artifacts.house20File = await upload(chairmanB, 'building-20', 'house20');
      await assertDownload(chairmanA, artifacts.house18File); await assertDownload(owner, artifacts.house18File);
      await assertDownload(chairmanA, artifacts.house20File, 404); await assertDownload(chairmanB, artifacts.house18File, 404);
      await upload(chairmanA, 'building-20', 'forbidden-house20', 403);
    });
    const originalMemberA = structuredClone(memberA);
    await check('Owner extends the existing chairman from one house to two without another invitation or identity change', async () => {
      const before = await get(), response = await updateMember(memberA, grant('org-manager', ['building-18', 'building-19'])); memberA = response.member;
      assert.equal(memberA.version, originalMemberA.version + 1);
      for (const key of ['id', 'principalId', 'email', 'validFrom', 'createdBy']) assert.equal(memberA[key], originalMemberA[key]);
      await assertOwnerMemberDetail(memberA, chairmanA);
      const a = await get(chairmanA); entity(a, 'building-18'); entity(a, 'building-19'); entity(a, 'lift-19-1'); absent(a, 'building-20');
      assert.deepEqual(a.meta.assignedEntityIds, ['building-18', 'building-19']); assert.equal(a.meta.currentParticipantId, originalMemberA.id);
      assert.equal(hash((await get()).state), hash(before.state), 'Updating membership must not alter stored business records.');
    });
    await check('A stale change or stale revoke cannot overwrite newly assigned houses; members cannot grant themselves access', async () => {
      await updateMember(originalMemberA, grant('org-manager', ['building-18']), 409);
      await request('/api/access', { body: { action: 'member.revoke', id: originalMemberA.id, expectedVersion: originalMemberA.version }, expected: 409 });
      await updateMember(memberA, grant('org-manager', ['building-18', 'building-19']), 403, chairmanA);
      const current = (await accessRows()).find(item => item.id === memberA.id); assert.deepEqual(current, memberA);
      await assertOwnerMemberDetail(memberA, chairmanA);
    });
    await check('The same account edits the second house and uploads its separate document', async () => {
      const a = await get(chairmanA), house = entity(a, 'building-19');
      await mutate({ action: 'entity.update', id: house.id, version: house.version, patch: { description: 'Проверка второго дома председателя · ' + runId } }, chairmanA);
      artifacts.house19File = await upload(chairmanA, house.id, 'house19'); await assertDownload(chairmanA, artifacts.house19File);
      const ownReadback = await get(); assert.equal(entity(ownReadback, house.id).description, 'Проверка второго дома председателя · ' + runId);
    });
    await check('Removing the first house blocks edits, uploads, exports and known document URLs while preserving its records', async () => {
      const before = await get(); memberA = (await updateMember(memberA, grant('org-manager', ['building-19']))).member;
      const a = await get(chairmanA); absent(a, 'building-18'); absent(a, 'roof-18'); absent(a, artifacts.createdRecordId); entity(a, 'building-19');
      await assertDownload(chairmanA, artifacts.house18File, 404); await assertDownload(owner, artifacts.house18File);
      await mutate({ action: 'entity.update', id: artifacts.createdRecordId, version: entity(before, artifacts.createdRecordId).version, patch: { name: 'Запрещено после снятия дома' } }, chairmanA, 403);
      await upload(chairmanA, 'building-18', 'forbidden-after-shrink', 403);
      const exported = await request('/api/export', { person: chairmanA }); absent(exported, 'building-18');
      assert.equal(exported.state.documents.some(item => item.id === artifacts.house18File.id), false);
      assert.equal(hash((await get()).state), hash(before.state), 'Scope reduction and rejected writes must preserve existing data.');
    });
    await check('Revoking the other chairman immediately blocks the workspace and its previously known document URL', async () => {
      const before = await get();
      await request('/api/access', { body: { action: 'member.revoke', id: memberB.id, expectedVersion: memberB.version } });
      await get(chairmanB, 403); await assertDownload(chairmanB, artifacts.house20File, 403);
      await updateMember(memberB, grant('org-lift', ['building-20']), 409);
      assert.equal(hash((await get()).state), hash(before.state)); await assertDownload(owner, artifacts.house20File);
    });
    await check('Final readback retains authored records and all files with correct reduced and revoked permissions', assertFinalState);
    await check('Owner/member exports and paginated registry produce a stable persistence checkpoint', async () => { finalSnapshot = await snapshot(); });
    checkpoint = { format: FORMAT, completed: true, phase: 'run', base, transportKind, workerArtifact, runId, workspaceId, at: new Date().toISOString(), artifacts, snapshot: finalSnapshot };
    await writeJson(checkpointHandle, checkpoint); checkpointCommitted = true;
  }
  const environment = transportKind === 'compiled-worker'
    ? 'Compiled application Worker executed by an isolated Miniflare/workerd test runtime with its own D1 and R2. Three synthetic request identities, two organizations and three houses. No managed-preview socket HTTP or independent hosted sign-in is verified.'
    : 'Explicit loopback managed preview; three synthetic request identities; two organizations; three houses. This is not a real independent hosted sign-in test.';
  outcome = { format: FORMAT, completed: true, phase, base, transportKind, workerArtifact, runId, workspaceId, startedAt, finishedAt: new Date().toISOString(), environment, node: process.version, platform: process.platform, artifacts, snapshot: finalSnapshot, checks, httpRequests, passed: checks.filter(item => item.result === 'PASS').length, failed: 0 };
  await writeJson(proofHandle, outcome); console.log(JSON.stringify({ completed: true, phase, transportKind, passed: outcome.passed, failed: 0, workspaceId }));
} catch (error) {
  outcome = { format: FORMAT, completed: false, phase, base, transportKind, workerArtifact, runId, workspaceId, startedAt, finishedAt: new Date().toISOString(), identitiesVerified, checks, httpRequests, passed: checks.filter(item => item.result === 'PASS').length, failed: Math.max(1, checks.filter(item => item.result === 'FAIL').length), error: error instanceof Error ? error.message : String(error) };
  if (proofHandle) await writeJson(proofHandle, outcome);
  console.error(error instanceof Error ? error.message : String(error));
} finally {
  if (checkpointHandle) { await checkpointHandle.close(); if (!checkpointCommitted) await unlink(checkpointFile); }
  if (proofHandle) await proofHandle.close();
}
return outcome;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  try {
    if (process.argv.length === 3 && ['--help', '-h'].includes(process.argv[2])) console.log(usage);
    else {
      const options = {};
      for (let index = 2; index < process.argv.length; index += 2) {
        const key = process.argv[index], value = process.argv[index + 1];
        if (!['--phase', '--checkpoint', '--out'].includes(key) || !value || Object.hasOwn(options, key)) throw new Error(usage);
        options[key] = value;
      }
      const result = await runChairmanSmoke({ phase: options['--phase'], base: process.env.QALA_TEST_BASE, checkpointPath: options['--checkpoint'], outPath: options['--out'] });
      if (!result.completed) process.exitCode = 1;
    }
  } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
}
