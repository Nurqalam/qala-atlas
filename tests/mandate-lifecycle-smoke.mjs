// Synthetic HTTP lifecycle for the unchanged compiled Worker. Invoked only by its isolated adapter.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { open, readFile } from 'node:fs/promises';

const FORMAT = 'qala-mandate-worker-smoke-v1';
const BASE = 'https://qala-mandate-worker.invalid';
const modules = ['overview', 'technical', 'utilities', 'condition', 'facade', 'finance', 'works', 'documents', 'relations', 'history'];
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
const hash = value => createHash('sha256').update(typeof value === 'string' || value instanceof Uint8Array ? value : JSON.stringify(canonical(value))).digest('hex');
const grantsHash = rows => hash(rows.map(row => Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'version'))));
const day = offset => { const date = new Date(); date.setUTCDate(date.getUTCDate() + offset); return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Oral', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date); };

export async function runMandateLifecycleSmoke({ phase, checkpointPath, outPath, transport, readStorageSnapshot, withMissingOriginal, workerArtifact }) {
  assert.ok(['run', 'verify-restart'].includes(phase));
  assert.ok(typeof transport === 'function' && transport !== globalThis.fetch, 'An isolated Worker transport is required.');
  assert.match(workerArtifact?.serverTreeSha256 || '', /^[a-f0-9]{64}$/);
  let proofHandle, checkpointHandle, checkpoint, workspaceId = '', identitiesVerified = false;
  let runId = randomUUID(), artifacts = {}, finalSnapshot, people, outcome, httpRequests = 0;
  const checks = [], startedAt = new Date().toISOString();
  const identity = name => ({ principalId: `mandate-qa-${name}-${runId}`, email: `mandate-qa-${name}-${runId}@qala.test` });
  const ownWorkspace = person => 'ws_' + hash(person.principalId).slice(0, 32);
  const owner = () => people.owner;
  async function write(handle, value) { await handle.writeFile(JSON.stringify(value, null, 2) + '\n'); await handle.sync(); }
  async function check(name, execute) {
    try { await execute(); checks.push({ name, result: 'PASS' }); console.log('PASS ' + name); }
    catch (error) { checks.push({ name, result: 'FAIL' }); throw error; }
  }
  async function request(route, { person = owner(), membership = person.membershipId, body, form, binary = false, expected = 200, own = false, code, raw = false } = {}) {
    assert.ok(/^\/api\/[A-Za-z0-9_/?=&%.-]+$/.test(route));
    const posting = body !== undefined || form !== undefined;
    if (posting) {
      assert.equal(phase, 'run', 'Restart verification never mutates data.');
      assert.equal(identitiesVerified, true);
      assert.equal(workspaceId, ownWorkspace(owner()));
      assert.ok(['/api/workspace', '/api/access', '/api/invitations/accept', '/api/documents'].includes(route));
    }
    httpRequests += 1;
    const response = await transport(BASE + route, {
      method: posting ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { 'oai-authenticated-user-id': person.principalId, 'oai-authenticated-user-email': person.email,
        ...(!own && workspaceId ? { 'X-Qala-Workspace': workspaceId } : {}),
        ...(!own && person.principalId !== owner().principalId && membership ? { 'x-qala-membership-id': membership } : {}),
        ...(posting ? { Origin: BASE, ...(!form ? { 'Content-Type': 'application/json' } : {}) } : {}) },
      ...(posting ? { body: form || JSON.stringify(body) } : {}),
    });
    assert.match(response.headers.get('cache-control') || '', /\bno-store\b/);
    if (binary && expected === 200) { assert.equal(response.status, expected); return new Uint8Array(await response.arrayBuffer()); }
    let payload;
    try { payload = await response.json(); } catch { throw new Error(`${route}: non-JSON HTTP ${response.status}`); }
    const allowed = Array.isArray(expected) ? expected : [expected];
    assert.ok(allowed.includes(response.status), `${route}: HTTP ${response.status}, expected ${allowed}; ${payload?.code || 'NO_ERROR_CODE'}: ${payload?.error || ''}`);
    if (code) assert.equal(payload.code, code);
    return raw ? { status: response.status, payload } : payload;
  }
  const get = (person = owner(), expected = 200) => request('/api/workspace', { person, expected });
  const mutate = (body, person = owner(), expected = 200, code) => request('/api/workspace', { person, body, expected, code });
  const records = payload => payload.state.mandates || [];
  const record = (payload, id) => { const found = records(payload).find(item => item.id === id); assert.ok(found, 'Expected visible mandate ' + id); return found; };
  const meta = payload => { assert.ok(payload.meta.mandates, 'Compiled Worker does not expose mandate metadata.'); return payload.meta.mandates; };
  const notice = (payload, mandateId, kind) => { const found = meta(payload).inbox.items.find(item => item.mandateId === mandateId && item.kind === kind); assert.ok(found, `Expected ${kind} notice for ${mandateId}`); return found; };
  const grant = (entityIds, organizationId = 'org-manager', extra = {}) => ({ role: 'manager', entityIds, organizationId, modules: [...modules], validTo: null, ...extra });
  const updateMember = (member, nextGrant, expected = 200, code) => request('/api/access', { body: { action: 'member.update', id: member.id, expectedVersion: member.version, grant: nextGrant }, expected, code });
  const memberDetail = async id => (await request('/api/access/members/' + id)).member;
  async function members() {
    const result = await request('/api/access?kind=members&limit=40'); assert.equal(result.hasMore, false);
    const ids = artifacts.membershipIds ? Object.values(artifacts.membershipIds) : null;
    assert.equal(result.items.length, artifacts.subjectBMemberId ? 5 : 4);
    if (ids) assert.deepEqual(result.items.map(item => item.id).sort(), [...ids].sort());
    for (const item of result.items) { assert.equal(Object.hasOwn(item, 'principalId'), false); assert.equal(Object.hasOwn(item, 'createdBy'), false); }
    return result.items;
  }
  async function action(person, id, value, expected = 200, code) { const current = record(await get(person), id); return mutate({ id, version: current.version, ...value }, person, expected, code); }
  function baseInput(subjectId, patch = {}) {
    return { subjectId, organizationId: 'org-manager', houseIds: ['building-18'], functionKind: 'representative', basisKind: 'power_of_attorney',
      basisDetails: artifacts.privateText, basisDate: artifacts.today, validFrom: artifacts.today, validTo: artifacts.end,
      scope: 'Получение эксплуатационных сведений по указанному дому.', restrictions: 'Без регистрации ОСИ, платежей и выдачи доступа.', documentIds: [artifacts.documents.shared.id],
      multiHouseBasis: '', delegationBasis: '', actingReason: '', actingCouncilBasis: '', parentPowerEndsOn: null, ...patch };
  }
  function inputOf(item, patch = {}) {
    const keys = ['subjectId', 'organizationId', 'houseIds', 'functionKind', 'basisKind', 'basisDetails', 'basisDate', 'validFrom', 'validTo', 'scope', 'restrictions', 'documentIds', 'multiHouseBasis', 'delegationBasis', 'actingReason', 'actingCouncilBasis', 'parentPowerEndsOn'];
    return { ...Object.fromEntries(keys.map(key => [key, item[key]])), ...patch };
  }
  function assertNoServerFields(payload) {
    assert.equal(payload.state.mandateEvents, undefined); assert.equal(payload.state.mandateReceipts, undefined);
    for (const item of records(payload)) {
      assert.equal(item.subjectPrincipalId, undefined); assert.equal(item.createdByPrincipalId, undefined); assert.equal(item.clientSubmissionId, undefined);
      for (const entry of item.history) { assert.equal(entry.actorPrincipalId, undefined); assert.equal(entry.actorParticipantId, undefined); }
    }
    assert.equal(JSON.stringify(payload.state.audit).includes('mandate.'), false, 'General audit must not disclose private mandate history.');
  }
  function assertHidden(payload, id, privateText = artifacts.privateText) {
    assert.equal(records(payload).some(item => item.id === id), false);
    if (payload.meta) { assert.equal(Object.hasOwn(meta(payload).permissions, id), false); assert.equal(meta(payload).inbox.items.some(item => item.mandateId === id), false); }
    assert.equal(JSON.stringify(payload).includes(id), false, 'Hidden mandate ID leaked through backlinks, audit or metadata.');
    assert.equal(JSON.stringify(payload).includes(privateText), false, 'Private basis leaked outside its projection.');
    assertNoServerFields(payload);
  }
  async function uploadFile(entityId, label) {
    const bytes = new TextEncoder().encode(`QALA mandates integration original\n${runId}\n${label}\nСинтетический исходный файл без персональных данных.\n`);
    const filename = `mandate-${label}-${runId}.txt`, form = new FormData();
    form.set('file', new File([bytes], filename, { type: 'text/plain' })); form.set('entityId', entityId); form.set('title', 'Проверочный оригинал ' + label);
    form.set('category', 'Синтетическая проверка'); form.set('visibility', 'members'); form.set('dataClass', 'operational'); form.set('source', 'Изолированный сценарий v0.20.');
    const payload = await request('/api/documents', { form }), document = payload.state.documents.find(item => item.filename === filename);
    assert.ok(document); assert.equal(document.demo, false); assert.equal(document.size, bytes.byteLength);
    return { id: document.id, entityId, filename, size: bytes.byteLength, sha256: hash(bytes) };
  }
  async function download(person, document, expected = 200) {
    const value = await request('/api/documents/' + encodeURIComponent(document.id), { person, binary: true, expected });
    if (expected === 200) { assert.equal(value.byteLength, document.size); assert.equal(hash(value), document.sha256); }
  }
  async function snapshot() {
    const own = await get(), projections = {};
    for (const name of ['owner', 'subject', 'subjectB', 'limited', 'otherManager']) {
      const response = name === 'owner' ? own : await get(people[name]), exported = await request('/api/export', { person: people[name] });
      assertNoServerFields(response); assertNoServerFields(exported); assert.equal(hash(exported.state), hash(response.state));
      projections[name] = { stateSha256: hash(response.state), mandatesSha256: hash(records(response)), permissionsSha256: hash(meta(response).permissions),
        inboxSha256: hash(meta(response).inbox.items), unreadCount: meta(response).inbox.unreadCount };
    }
    await get(people.neighbor, 403);
    const stored = await readStorageSnapshot(workspaceId);
    const expectedIds = [artifacts.mainId, artifacts.ownerId, artifacts.futureId, artifacts.expiredId, artifacts.revokedId, ...Object.values(artifacts.reviewRecords || {})];
    assert.deepEqual(records(own).map(item => item.id).sort(), expectedIds.sort(), 'Only explicitly created independent records may be persisted.');
    const expectedEvents = records(own).filter(item => item.subjectId !== 'owner').reduce((sum, item) => sum + item.history.filter(entry => ['submitted', 'checked', 'returned', 'terminated'].includes(entry.kind)).length, 0);
    assert.equal(expectedIds.length, 9); assert.equal(expectedEvents, 17, 'B creates no mandate/event; invitation reactivation creates no duplicate record.');
    assert.equal(stored.collections.mandates.rows, expectedIds.length); assert.equal(stored.collections.mandateEvents.rows, expectedEvents); assert.equal(stored.collections.mandateReceipts.rows, 2);
    const memberDetails = { a: hash(await memberDetail(artifacts.subjectMemberId)), b: hash(await memberDetail(artifacts.subjectBMemberId)) };
    return { revision: own.state.revision, projections, membershipIds: artifacts.membershipIds, memberDetails, membersSha256: hash(await members()), storage: stored };
  }
  async function assertReviewRegressions() {
    const own = await get();
    for (const id of [artifacts.reviewRecords.orgChanged, artifacts.reviewRecords.assignmentRevoked, artifacts.revokedId]) {
      const item = record(own, id); assert.equal(item.status, 'returned'); assert.equal(item.history.at(-1).kind, 'returned');
      assert.equal(item.history.filter(entry => entry.kind === 'checked').length, 0, 'Lapsed scope must never receive a checked decision.');
    }
    const historical = record(own, artifacts.reviewRecords.historical), restricted = record(await get(people.limited), historical.id);
    assert.equal(restricted.historyRestricted, true); assert.ok(restricted.history.some(entry => entry.historyRestricted));
    assert.equal(JSON.stringify(restricted).includes(artifacts.oldScopeSecret), false); assert.equal(JSON.stringify(restricted).includes(artifacts.oldDecisionSecret), false);
    assert.equal(JSON.stringify(restricted).includes('building-19'), false); assert.equal(JSON.stringify(restricted).includes(artifacts.documents.second.id), false);
    assert.ok(JSON.stringify(historical).includes(artifacts.oldScopeSecret)); assert.ok(JSON.stringify(historical).includes(artifacts.oldDecisionSecret));
    const exported = await request('/api/export', { person: people.limited });
    for (const secret of [artifacts.oldScopeSecret, artifacts.oldDecisionSecret, artifacts.documents.second.id]) assert.equal(JSON.stringify(exported).includes(secret), false);
    const neutral = record(own, artifacts.reviewRecords.neutralRepresentative); assert.equal(neutral.functionKind, 'representative'); assert.equal(neutral.basisKind, 'other');
    assert.equal(neutral.status, 'checked'); assert.deepEqual(neutral.houseIds, ['building-18', 'building-19']); assert.equal(neutral.multiHouseBasis, artifacts.neutralHouseBasis);
    const b = await get(people.subjectB), bExport = await request('/api/export', { person: people.subjectB });
    assert.ok(b.state.entities.some(item => item.id === 'building-18'));
    for (const id of [artifacts.mainId, artifacts.reviewRecords.orgChanged, artifacts.reviewRecords.neutralRepresentative]) { assertHidden(b, id); assertHidden(bExport, id); }
    assert.equal(JSON.stringify(b).includes(artifacts.returnNoticeId), false);
    const returned = record(await get(people.subject), artifacts.reviewRecords.orgChanged);
    assert.equal(returned.status, 'returned'); notice(await get(people.subject), returned.id, 'returned');
    assert.equal((await memberDetail(artifacts.subjectMemberId)).revokedAt, null);
    assert.equal((await memberDetail(artifacts.subjectBMemberId)).revokedAt, null);
  }
  async function assertFinalState() {
    const own = await get(), main = record(own, artifacts.mainId), subject = await get(people.subject);
    assert.equal(main.status, 'checked'); assert.equal(main.termination.reason, artifacts.terminationReason); assert.equal(main.history.length, main.version);
    assert.equal(meta(own).termStates[main.id], 'terminated'); assert.equal(meta(subject).termStates[main.id], 'terminated');
    assert.equal(main.history.filter(item => item.kind === 'submitted').length, 3); assert.equal(main.history.filter(item => item.kind === 'checked').length, 2);
    assert.equal(record(own, artifacts.ownerId).status, 'submitted'); assert.ok(meta(own).selfReviewBlockedIds.includes(artifacts.ownerId));
    assert.equal(meta(own).termStates[artifacts.futureId], 'future'); assert.equal(meta(own).termStates[artifacts.expiredId], 'expired');
    assert.ok(notice(subject, main.id, 'returned').readAt); assert.equal(meta(own).inbox.items.some(item => item.mandateId === main.id && item.kind === 'returned'), false);
    assert.ok(meta(own).inbox.items.find(item => item.id === artifacts.ownerReadNoticeId)?.readAt);
    for (const name of ['limited', 'otherManager']) assertHidden(await get(people[name]), main.id);
    await get(people.neighbor, 403); record(own, artifacts.revokedId);
    for (const document of Object.values(artifacts.documents)) await download(owner(), document);
    await download(people.subject, artifacts.documents.shared); await download(people.subject, artifacts.documents.otherHouse, 404); await download(people.neighbor, artifacts.documents.shared, 403);
    await download(people.subjectB, artifacts.documents.shared); await download(people.subjectB, artifacts.documents.second, 404);
  }
  try {
    proofHandle = await open(outPath, 'wx', 0o600);
    if (phase === 'run') checkpointHandle = await open(checkpointPath, 'wx', 0o600);
    else { checkpoint = JSON.parse(await readFile(checkpointPath, 'utf8')); assert.equal(checkpoint.format, FORMAT); assert.equal(checkpoint.completed, true); assert.deepEqual(checkpoint.workerArtifact, workerArtifact); runId = checkpoint.runId; artifacts = checkpoint.artifacts; }
    people = Object.fromEntries(['owner', 'subject', 'neighbor', 'limited', 'otherManager'].map(name => [name, identity(name)]));
    await check('Five synthetic principals resolve to distinct workspaces before any mutation', async () => {
      const found = new Set();
      for (const person of Object.values(people)) { const payload = await request('/api/workspace', { person, own: true }); assert.equal(payload.meta.workspaceId, ownWorkspace(person)); assert.equal(payload.meta.isOwner, true); assert.equal(found.has(payload.meta.workspaceId), false); found.add(payload.meta.workspaceId); }
      workspaceId = ownWorkspace(owner()); assert.notEqual(workspaceId, ownWorkspace({ principalId: 'local-development-owner' })); identitiesVerified = true;
    });
    if (phase === 'verify-restart') {
      for (const [name, id] of Object.entries(artifacts.membershipIds)) if (people[name]) people[name].membershipId = id;
      people.subjectB = { ...people.subject, membershipId: artifacts.subjectBMemberId };
      assert.equal(checkpoint.workspaceId, workspaceId);
      await check('Versions, immutable decisions, term states, files and personal receipts survive a new runtime', assertFinalState);
      await check('Returned lapsed-scope records and restricted historical snapshots survive the new runtime', assertReviewRegressions);
      await check('Exact D1 mandate/event/receipt bytes and authorized projections match the checkpoint', async () => { finalSnapshot = await snapshot(); assert.deepEqual(finalSnapshot, checkpoint.snapshot); });
    } else {
      artifacts.privateText = `PRIVATE MANDATE ${runId} · Доверенность № QA-020; условные реквизиты.`;
      artifacts.today = day(0); artifacts.end = day(90); artifacts.terminationReason = 'Синтетическое решение о прекращении № QA-020; внешнее уведомление не заявляется.';
      artifacts.reviewRecords = {};
      artifacts.membershipIds = {};
      let subjectMember, neighborMember, limitedMember, otherMember;
      await check('Legacy reads preserve the exact wire state and do not introduce mandate arrays', async () => {
        const first = await get(), before = await readStorageSnapshot(workspaceId); assert.equal(Object.hasOwn(first.state, 'mandates'), false); assert.equal(Object.hasOwn(first.state, 'mandateEvents'), false); assert.equal(Object.hasOwn(first.state, 'mandateReceipts'), false);
        const second = await get(), exported = await request('/api/export'); assert.equal(hash(first.state), hash(second.state)); assert.equal(hash(first.state), hash(exported.state)); assert.deepEqual(await readStorageSnapshot(workspaceId), before);
        const access = await request('/api/access'); assert.equal(access.members.length, 0); assert.equal(access.invitations.length, 0);
      });
      await check('Owner creates two organization scopes and four independent synthetic memberships', async () => {
        for (const [organizationId, entityIds] of [['org-manager', ['building-18', 'building-19']], ['org-lift', ['building-18', 'building-20']]]) await mutate({ action: 'organization.assign', version: 0, assignment: { organizationId, entityIds, modules, validFrom: '2020-01-01T00:00:00.000Z', validTo: null, source: 'Изолированная проверка v0.20; не рабочие полномочия.' } });
        for (const [name, nextGrant] of [['subject', grant(['building-18', 'building-19'])], ['neighbor', grant(['building-18'])], ['limited', grant(['building-18'])], ['otherManager', grant(['building-18', 'building-20'], 'org-lift')]]) {
          const invitation = await request('/api/access', { body: { action: 'invitation.create', invitation: { email: people[name].email, ...nextGrant } } });
          const accepted = await request('/api/invitations/accept', { person: people[name], body: { token: invitation.token } }); assert.equal(accepted.workspaceId, workspaceId);
          assert.equal(typeof accepted.membershipId, 'string'); assert.ok(accepted.membershipId);
          artifacts.membershipIds[name] = accepted.membershipId; people[name].membershipId = accepted.membershipId;
        }
        const rows = await members(); [subjectMember, neighborMember, limitedMember, otherMember] = ['subject', 'neighbor', 'limited', 'otherManager'].map(name => rows.find(item => item.id === artifacts.membershipIds[name]));
        for (const [name, id] of Object.entries(artifacts.membershipIds)) {
          const item = rows.find(item => item.id === id); assert.ok(item); assert.equal(item.email, people[name].email.toLowerCase());
          assert.equal(item.organizationId, name === 'otherManager' ? 'org-lift' : 'org-manager');
          assert.deepEqual(item.entityIds, name === 'subject' ? ['building-18', 'building-19'] : name === 'otherManager' ? ['building-18', 'building-20'] : ['building-18']);
          assert.deepEqual(item.modules, modules); assert.equal(item.role, 'manager');
        }
        assert.ok(subjectMember && neighborMember && limitedMember && otherMember); artifacts.subjectMemberId = subjectMember.id; artifacts.neighborMemberId = neighborMember.id;
        artifacts.originalMembers = grantsHash(rows);
      });
      await check('Three synthetic original files are stored in the isolated R2 with exact bytes', async () => {
        artifacts.documents = { shared: await uploadFile('building-18', 'house18'), second: await uploadFile('building-19', 'house19'), otherHouse: await uploadFile('building-20', 'house20') };
        await download(people.subject, artifacts.documents.shared); await download(people.subject, artifacts.documents.second); await download(people.subject, artifacts.documents.otherHouse, 404);
      });
      await check('Creation checks subject identity, organization, every house and original file scope', async () => {
        const before = await readStorageSnapshot(workspaceId);
        for (const input of [baseInput(neighborMember.id), baseInput(subjectMember.id, { organizationId: 'org-lift' }), baseInput(subjectMember.id, { houseIds: ['building-18', 'building-20'], multiHouseBasis: 'Неправомерное объединение.' }), baseInput(subjectMember.id, { documentIds: [artifacts.documents.otherHouse.id] })]) await mutate({ action: 'mandate.create', version: 0, clientSubmissionId: randomUUID(), input }, people.subject, 403, 'MANDATE_ACCESS');
        await mutate({ action: 'mandate.create', version: 0, clientSubmissionId: randomUUID(), input: { ...baseInput(subjectMember.id), reviewerPrincipalId: people.owner.principalId } }, people.subject, 422, 'MANDATE_VALIDATION');
        await mutate({ action: 'mandate.create', version: 0, clientSubmissionId: randomUUID(), input: baseInput(subjectMember.id, { basisDate: '2026-02-30' }) }, people.subject, 422, 'MANDATE_VALIDATION');
        await mutate({ action: 'mandate.create', version: 0, clientSubmissionId: randomUUID(), input: baseInput(subjectMember.id, { validTo: String(Number(artifacts.today.slice(0, 4)) + 4) + artifacts.today.slice(4) }) }, people.subject, 422, 'MANDATE_VALIDATION');
        await mutate({ action: 'mandate.create', version: 0, clientSubmissionId: randomUUID(), input: baseInput(subjectMember.id, { functionKind: 'acting_chair', basisKind: 'council_decision', validTo: day(200), actingReason: 'Заявлена невозможность исполнения более 15 календарных дней.', actingCouncilBasis: 'Заявлено членство в совете на основании отдельного протокола.' }) }, people.subject, 422, 'MANDATE_VALIDATION');
        assert.deepEqual(await readStorageSnapshot(workspaceId), before);
      });
      await check('Subject persists a private draft and identical create replay adds no record or revision', async () => {
        const input = baseInput(subjectMember.id, { basisDate: '', houseIds: ['building-18', 'building-19'], multiHouseBasis: 'Заявлено предусмотренное ст.49 объединение общими системами; документы требуют ручной проверки.' });
        const body = { action: 'mandate.create', version: 0, clientSubmissionId: randomUUID(), input }, first = await mutate(body, people.subject);
        const main = records(first).find(item => item.basisDetails === artifacts.privateText); assert.ok(main); artifacts.mainId = main.id; assert.equal(main.status, 'draft'); assert.equal(main.version, 1);
        const before = await readStorageSnapshot(workspaceId), replay = await mutate(body, people.subject); assert.equal(replay.state.revision, first.state.revision); assert.equal(records(replay).length, 1); assert.deepEqual(await readStorageSnapshot(workspaceId), before);
        await mutate({ ...body, input: { ...input, scope: 'Изменённый повтор.' } }, people.subject, 409, 'MANDATE_SUBMISSION_CONFLICT');
        assertNoServerFields(first);
      });
      await check('Same-house colleagues and another-organization staff cannot read basis, IDs, exports or backlinks', async () => {
        const own = await get(), document = own.state.documents.find(item => item.id === artifacts.documents.shared.id);
        await mutate({ action: 'document.links', id: document.id, version: document.version, linkedRecordIds: [artifacts.mainId], reason: 'Синтетическая обратная ссылка на приватное основание.' });
        for (const name of ['neighbor', 'limited', 'otherManager']) {
          const view = await get(people[name]); assert.ok(view.state.entities.some(item => item.id === 'building-18')); assertHidden(view, artifacts.mainId);
          assertHidden(await request('/api/export', { person: people[name] }), artifacts.mainId);
          const fileExport = await request('/api/records/' + artifacts.documents.shared.id, { person: people[name] }); assert.equal(JSON.stringify(fileExport).includes(artifacts.mainId), false); assert.equal(JSON.stringify(fileExport).includes(artifacts.privateText), false);
          await mutate({ action: 'mandate.submit', id: artifacts.mainId, version: 1 }, people[name], 404, 'MANDATE_NOT_FOUND');
        }
      });
      await check('Incomplete drafts cannot submit; complete submission notifies the owner and rejects repeats', async () => {
        await action(people.subject, artifacts.mainId, { action: 'mandate.submit' }, 422, 'MANDATE_VALIDATION');
        const draft = record(await get(people.subject), artifacts.mainId); await action(people.subject, draft.id, { action: 'mandate.update', input: inputOf(draft, { basisDate: artifacts.today }) });
        const submitted = record(await action(people.subject, artifacts.mainId, { action: 'mandate.submit' }), artifacts.mainId); assert.equal(submitted.status, 'submitted');
        const before = await readStorageSnapshot(workspaceId); await mutate({ action: 'mandate.submit', id: submitted.id, version: submitted.version }, people.subject, 409, 'CONFLICT'); await mutate({ action: 'mandate.submit', id: submitted.id, version: 1 }, people.subject, 409, 'CONFLICT'); assert.deepEqual(await readStorageSnapshot(workspaceId), before);
        notice(await get(), submitted.id, 'submitted'); assert.equal(meta(await get(people.subject)).inbox.items.some(item => item.mandateId === submitted.id && item.kind === 'submitted'), false);
      });
      await check('Independent review is owner-only and rejects forged reviewer fields and empty return reasons', async () => {
        await action(people.subject, artifacts.mainId, { action: 'mandate.review', decision: 'checked', reason: 'Самопроверка запрещена.' }, 403, 'MANDATE_ACCESS');
        await action(owner(), artifacts.mainId, { action: 'mandate.review', decision: 'checked', reason: 'Подмена проверяющего.', reviewerPrincipalId: people.subject.principalId }, 422, 'MANDATE_VALIDATION');
        await action(owner(), artifacts.mainId, { action: 'mandate.review', decision: 'returned', reason: '' }, 422, 'MANDATE_VALIDATION');
        await withMissingOriginal(workspaceId, artifacts.documents.shared.id, async () => {
          const before = await readStorageSnapshot(workspaceId);
          await action(owner(), artifacts.mainId, { action: 'mandate.review', decision: 'checked', reason: 'Отсутствующий оригинал нельзя проверить по одной метаданной.' }, 422, 'MANDATE_ORIGINAL_MISSING');
          assert.deepEqual(await readStorageSnapshot(workspaceId), before, 'Missing original must not save a decision.');
          const returned = record(await action(owner(), artifacts.mainId, { action: 'mandate.review', decision: 'returned', reason: 'Оригинал отсутствует: восстановите файл и уточните реквизиты основания объединения домов.' }), artifacts.mainId); assert.equal(returned.status, 'returned');
          artifacts.returnNoticeId = notice(await get(people.subject), returned.id, 'returned').id;
        });
        await download(people.subject, artifacts.documents.shared);
      });
      await check('Returned draft is corrected and stale updates preserve all prior submitted snapshots', async () => {
        const prior = record(await get(people.subject), artifacts.mainId), prefix = JSON.stringify(prior.history);
        const updated = record(await action(people.subject, prior.id, { action: 'mandate.update', input: inputOf(prior, { scope: 'Уточнённый объём: получение технических копий по двум указанным домам.' }) }), prior.id);
        assert.equal(updated.status, 'draft'); assert.equal(JSON.stringify(updated.history.slice(0, prior.history.length)), prefix);
        await mutate({ action: 'mandate.update', id: prior.id, version: prior.version, input: inputOf(prior, { scope: 'Устаревший текст.' }) }, people.subject, 409, 'CONFLICT');
        await action(people.subject, prior.id, { action: 'mandate.submit' });
      });
      await check('Concurrent reviews on one version allow exactly one durable decision', async () => {
        const current = record(await get(), artifacts.mainId), body = { action: 'mandate.review', id: current.id, version: current.version, decision: 'checked', reason: 'Материалы рассмотрены по указанному объёму; юридическая действительность автоматически не устанавливается.' };
        const result = await Promise.all([request('/api/workspace', { body, expected: [200, 409], raw: true }), request('/api/workspace', { body, expected: [200, 409], raw: true })]); assert.deepEqual(result.map(item => item.status).sort(), [200, 409]);
        const checked = record(await get(), current.id); assert.equal(checked.status, 'checked'); assert.equal(checked.version, current.version + 1); assert.equal(checked.history.filter(item => item.kind === 'checked').length, 1);
        assert.equal(meta(await get(people.subject)).termStates[current.id], 'current');
      });
      await check('Material edits invalidate checked status while preserving immutable previous decisions', async () => {
        const checked = record(await get(people.subject), artifacts.mainId), oldHistory = JSON.stringify(checked.history);
        const updated = record(await action(people.subject, checked.id, { action: 'mandate.update', input: inputOf(checked, { restrictions: 'Дополнено: без передоверия и изменения банковских реквизитов.' }) }), checked.id); assert.equal(updated.status, 'draft'); assert.equal(JSON.stringify(updated.history.slice(0, checked.history.length)), oldHistory);
        await action(owner(), checked.id, { action: 'mandate.review', decision: 'checked', reason: 'Нельзя проверить до новой подачи.' }, 409, 'CONFLICT');
        await action(people.subject, checked.id, { action: 'mandate.submit' }); await action(owner(), checked.id, { action: 'mandate.review', decision: 'checked', reason: 'Уточнённые материалы проверены в новом круге подачи.' });
      });
      await check('Personal read receipts are isolated, idempotent and do not change mandate review state', async () => {
        const subjectView = await get(people.subject), returned = notice(subjectView, artifacts.mainId, 'returned');
        await mutate({ action: 'mandate.inbox.read', id: returned.id, read: true }, people.limited, 404, 'MANDATE_NOTICE');
        const read = await mutate({ action: 'mandate.inbox.read', id: returned.id, read: true }, people.subject), repeat = await mutate({ action: 'mandate.inbox.read', id: returned.id, read: true }, people.subject); assert.equal(read.state.revision, repeat.state.revision); assert.equal(record(read, artifacts.mainId).status, 'checked');
        assert.ok(notice(read, artifacts.mainId, 'returned').readAt); await mutate({ action: 'mandate.inbox.read', id: returned.id, read: true }, owner(), 404, 'MANDATE_NOTICE');
        const submitted = notice(await get(), artifacts.mainId, 'submitted'); artifacts.ownerReadNoticeId = submitted.id; await mutate({ action: 'mandate.inbox.read', id: submitted.id, read: true });
        await mutate({ action: 'mandate.inbox.read', id: submitted.id, read: true }, people.subject, 404, 'MANDATE_NOTICE');
      });
      await check('Removing document permission redacts current and historical file IDs without rewriting storage', async () => {
        const before = await readStorageSnapshot(workspaceId); subjectMember = (await updateMember(subjectMember, grant(['building-18', 'building-19'], 'org-manager', { modules: modules.filter(item => item !== 'documents') }))).member;
        const limited = record(await get(people.subject), artifacts.mainId); assert.deepEqual(limited.documentIds, []); assert.equal(limited.documentsRestricted, true); assert.equal(JSON.stringify(limited).includes(artifacts.documents.shared.id), false); await download(people.subject, artifacts.documents.shared, 404);
        await action(owner(), artifacts.mainId, { action: 'mandate.update', input: inputOf(record(await get(), artifacts.mainId), { scope: 'Скрытый оригинал не может прикрепляться повторно.' }) }, 403, 'MANDATE_ACCESS');
        subjectMember = (await updateMember(subjectMember, grant(['building-18', 'building-19']))).member; await download(people.subject, artifacts.documents.shared); assert.deepEqual(await readStorageSnapshot(workspaceId), before);
      });
      await check('Owner materials remain submitted because no independent reviewer exists for the owner', async () => {
        const payload = await mutate({ action: 'mandate.create', version: 0, input: baseInput('owner', { basisDetails: `OWNER MATERIALS ${runId}` }), clientSubmissionId: randomUUID() }); artifacts.ownerId = records(payload).find(item => item.subjectId === 'owner').id;
        await action(owner(), artifacts.ownerId, { action: 'mandate.submit' }); assert.ok(meta(await get()).selfReviewBlockedIds.includes(artifacts.ownerId));
        await action(owner(), artifacts.ownerId, { action: 'mandate.review', decision: 'checked', reason: 'Владелец не вправе подтвердить собственные материалы.' }, 403, 'MANDATE_ACCESS');
      });
      await check('Separate independent records retain future and expired calendar states', async () => {
        for (const [name, from, to] of [['futureId', day(10), day(70)], ['expiredId', day(-90), day(-1)]]) { const payload = await mutate({ action: 'mandate.create', version: 0, input: baseInput(subjectMember.id, { basisDetails: `${name} ${runId}`, basisDate: from > artifacts.today ? artifacts.today : from, validFrom: from, validTo: to }), clientSubmissionId: randomUUID() }, people.subject); artifacts[name] = records(payload).find(item => item.basisDetails === `${name} ${runId}`).id; }
        const view = await get(people.subject); assert.equal(meta(view).termStates[artifacts.futureId], 'future'); assert.equal(meta(view).termStates[artifacts.expiredId], 'expired');
      });
      await check('Termination requires an explanation and preserves checked materials and prior history', async () => {
        await action(owner(), artifacts.mainId, { action: 'mandate.terminate', date: artifacts.today, reason: '', documentIds: [artifacts.documents.shared.id] }, 422, 'MANDATE_VALIDATION');
        const prior = record(await get(), artifacts.mainId), terminated = record(await action(owner(), prior.id, { action: 'mandate.terminate', date: artifacts.today, reason: artifacts.terminationReason, documentIds: [artifacts.documents.shared.id] }), prior.id);
        assert.equal(terminated.status, 'checked'); assert.equal(JSON.stringify(terminated.history.slice(0, prior.history.length)), JSON.stringify(prior.history)); assert.equal(meta(await get()).termStates[prior.id], 'terminated'); notice(await get(people.subject), prior.id, 'terminated');
      });
      await check('Mandate creation and checking confer no membership, organization or technical rights', async () => {
        assert.equal(grantsHash(await members()), artifacts.originalMembers, 'Restored original memberships must match their pre-mandate grant data except optimistic versions.');
      });
      await check('Organization transfer is rejected without changing A, workspace revision or stored mandates', async () => {
        const before = await readStorageSnapshot(workspaceId), revision = (await get()).state.revision, prior = await memberDetail(subjectMember.id);
        await updateMember(subjectMember, grant(['building-18'], 'org-lift'), 422, 'MEMBERSHIP_ORGANIZATION');
        assert.deepEqual(await memberDetail(subjectMember.id), prior); assert.equal((await get()).state.revision, revision);
        record(await get(people.subject), artifacts.mainId); assert.deepEqual(await readStorageSnapshot(workspaceId), before);
      });
      await check('A separate invitation creates B for the same account without revoking or changing A', async () => {
        const before = await readStorageSnapshot(workspaceId), priorA = await memberDetail(subjectMember.id);
        const invitation = await request('/api/access', { body: { action: 'invitation.create', invitation: { email: people.subject.email, ...grant(['building-18'], 'org-lift') } } });
        const accepted = await request('/api/invitations/accept', { person: people.subject, own: true, body: { token: invitation.token } });
        assert.equal(accepted.workspaceId, workspaceId); assert.ok(accepted.membershipId); assert.notEqual(accepted.membershipId, subjectMember.id);
        artifacts.subjectBMemberId = accepted.membershipId; artifacts.membershipIds.subjectB = accepted.membershipId;
        people.subjectB = { ...people.subject, membershipId: accepted.membershipId };
        const rows = await members(), b = rows.find(item => item.id === accepted.membershipId); assert.ok(b);
        assert.equal(b.email, people.subject.email.toLowerCase()); assert.equal(b.organizationId, 'org-lift'); assert.deepEqual(b.entityIds, ['building-18']); assert.deepEqual(b.modules, modules);
        assert.equal(b.revokedAt, null); assert.deepEqual(await memberDetail(subjectMember.id), priorA); assert.equal(priorA.revokedAt, null);
        assert.deepEqual(await readStorageSnapshot(workspaceId), before);
      });
      await check('Selected B hides A materials, notifications, permissions and backlinks while explicit A still works', async () => {
        const unselected = { ...people.subject, membershipId: undefined };
        await request('/api/workspace', { person: unselected, expected: 409, code: 'MEMBERSHIP_REQUIRED' });
        await request('/api/export', { person: unselected, expected: 409, code: 'MEMBERSHIP_REQUIRED' });
        for (const membership of ['unknown-membership', neighborMember.id]) await request('/api/workspace', { person: people.subject, membership, expected: 403, code: 'MEMBERSHIP_ACCESS' });
        const before = await readStorageSnapshot(workspaceId), view = await get(people.subjectB);
        assert.ok(view.state.entities.some(item => item.id === 'building-18')); assertHidden(view, artifacts.mainId); assertHidden(await request('/api/export', { person: people.subjectB }), artifacts.mainId);
        assert.equal(JSON.stringify(view).includes(artifacts.returnNoticeId), false);
        const fileExport = await request('/api/records/' + artifacts.documents.shared.id, { person: people.subjectB });
        assert.equal(JSON.stringify(fileExport).includes(artifacts.mainId), false); assert.equal(JSON.stringify(fileExport).includes(artifacts.privateText), false);
        await mutate({ action: 'mandate.inbox.read', id: artifacts.returnNoticeId, read: true }, people.subjectB, 404, 'MANDATE_NOTICE');
        await mutate({ action: 'mandate.submit', id: artifacts.mainId, version: record(await get(), artifacts.mainId).version }, people.subjectB, 404, 'MANDATE_NOT_FOUND');
        const a = await get(people.subject); record(a, artifacts.mainId); record(await request('/api/export', { person: people.subject }), artifacts.mainId); notice(a, artifacts.mainId, 'returned');
        record(await get(), artifacts.mainId); assert.deepEqual(await readStorageSnapshot(workspaceId), before);
        await download(people.subjectB, artifacts.documents.shared); await download(people.subjectB, artifacts.documents.second, 404);
      });
      await check('Owner prepares representation with independent house contracts and canonical document scope', async () => {
        artifacts.neutralHouseBasis = 'Самостоятельные договоры представительства: дом18 № QA-18 и дом19 № QA-19; объединение домов в ОСИ не заявлено.';
        const input = baseInput(subjectMember.id, { basisKind: 'other', basisDetails: `Договор представительства № QA-020-${runId}`, houseIds: ['building-18', 'building-19'], documentIds: [artifacts.documents.shared.id, artifacts.documents.second.id], multiHouseBasis: artifacts.neutralHouseBasis, scope: 'Получение сведений по двум отдельным объектам на основании договоров.' });
        const created = await mutate({ action: 'mandate.create', version: 0, clientSubmissionId: randomUUID(), input });
        artifacts.reviewRecords.neutralRepresentative = records(created).find(item => item.basisDetails === input.basisDetails).id;
        const id = artifacts.reviewRecords.neutralRepresentative;
        await action(owner(), id, { action: 'mandate.submit' }); await action(owner(), id, { action: 'mandate.review', decision: 'checked', reason: 'Проверены материалы договора в заявленном объёме по двум самостоятельным объектам.' });
        assert.equal(record(await get(people.subject), id).status, 'checked');
        const house18 = await request('/api/records/building-18?scope=subtree'), house19 = await request('/api/records/building-19?scope=subtree');
        assert.equal(house18.records.some(item => item.id === artifacts.documents.second.id), false, 'A multi-house mandate must not attribute house19 original to house18.');
        assert.equal(house19.records.some(item => item.id === artifacts.documents.shared.id), false, 'A multi-house mandate must not attribute house18 original to house19.');
        assert.ok(house18.records.some(item => item.id === artifacts.documents.shared.id)); assert.ok(house19.records.some(item => item.id === artifacts.documents.second.id));
      });
      await check('Owner can return submitted A materials after explicit A revocation while B remains independent', async () => {
        const input = baseInput(subjectMember.id, { basisDetails: `ORG CHANGE PENDING ${runId}` });
        const created = await mutate({ action: 'mandate.create', version: 0, clientSubmissionId: randomUUID(), input });
        const id = records(created).find(item => item.basisDetails === input.basisDetails).id; artifacts.reviewRecords.orgChanged = id;
        await action(people.subject, id, { action: 'mandate.submit' });
        const priorA = await memberDetail(subjectMember.id), priorB = await memberDetail(artifacts.subjectBMemberId), submitted = record(await get(), id), historyPrefix = JSON.stringify(submitted.history);
        const beforeTransfer = await readStorageSnapshot(workspaceId), revision = (await get()).state.revision;
        await updateMember(subjectMember, grant(['building-18'], 'org-lift'), 422, 'MEMBERSHIP_ORGANIZATION');
        assert.deepEqual(await memberDetail(subjectMember.id), priorA); assert.deepEqual(await readStorageSnapshot(workspaceId), beforeTransfer); assert.equal((await get()).state.revision, revision);
        await request('/api/access', { body: { action: 'member.revoke', id: subjectMember.id, expectedVersion: subjectMember.version } });
        const revokedA = await memberDetail(subjectMember.id); assert.ok(revokedA.revokedAt); assert.equal(revokedA.version, priorA.version + 1); assert.deepEqual(await memberDetail(artifacts.subjectBMemberId), priorB);
        artifacts.reactivationPriorA = priorA; artifacts.reactivationRevokedA = revokedA; artifacts.unchangedB = priorB;
        await request('/api/workspace', { person: people.subject, expected: 403, code: 'MEMBERSHIP_ACCESS' });
        await request('/api/export', { person: people.subject, expected: 403, code: 'MEMBERSHIP_ACCESS' }); await download(people.subject, artifacts.documents.shared, 403);
        const own = await get(); assert.equal(meta(own).permissions[id].checkMaterials, false); assert.equal(meta(own).permissions[id].returnMaterials, true);
        const before = await readStorageSnapshot(workspaceId); await action(owner(), id, { action: 'mandate.review', decision: 'checked', reason: 'Старая организация не даёт права проверить текущие материалы.' }, 403, 'MANDATE_ACCESS'); assert.deepEqual(await readStorageSnapshot(workspaceId), before);
        assertHidden(await get(people.subjectB), id, input.basisDetails);
        const returned = record(await action(owner(), id, { action: 'mandate.review', decision: 'returned', reason: 'Представительство А отозвано; уточните основание и подайте материалы в действующей области.' }), id); assert.equal(returned.status, 'returned');
        assert.equal(JSON.stringify(returned.history.slice(0, submitted.history.length)), historyPrefix);
        const b = await get(people.subjectB); assert.ok(b.state.entities.some(item => item.id === 'building-18')); assertHidden(b, id, input.basisDetails);
        const ownNotice = meta(b).inbox.items.some(item => item.mandateId === id); assert.equal(ownNotice, false); assertHidden(await request('/api/export', { person: people.subjectB }), id, input.basisDetails);
        notice(await get(), id, 'submitted');
      });
      await check('Only a new A invitation reactivates its stable ID and original author/date, leaving B unchanged', async () => {
        const before = await readStorageSnapshot(workspaceId), revision = (await get()).state.revision;
        await updateMember(artifacts.reactivationRevokedA, grant(['building-18', 'building-19']), 409, 'CONFLICT');
        assert.deepEqual(await memberDetail(subjectMember.id), artifacts.reactivationRevokedA); assert.equal((await get()).state.revision, revision); assert.deepEqual(await readStorageSnapshot(workspaceId), before);
        const invitation = await request('/api/access', { body: { action: 'invitation.create', invitation: { email: people.subject.email, ...grant(['building-18', 'building-19']) } } });
        const accepted = await request('/api/invitations/accept', { person: people.subject, own: true, body: { token: invitation.token } });
        assert.equal(accepted.workspaceId, workspaceId); assert.equal(accepted.membershipId, artifacts.subjectMemberId);
        const restored = await memberDetail(accepted.membershipId), prior = artifacts.reactivationPriorA;
        for (const key of ['id', 'organizationId', 'validFrom', 'createdBy', 'principalId', 'email']) assert.equal(restored[key], prior[key]);
        assert.equal(restored.revokedAt, null); assert.equal(restored.version, artifacts.reactivationRevokedA.version + 1);
        assert.deepEqual(await memberDetail(artifacts.subjectBMemberId), artifacts.unchangedB); assert.equal((await members()).length, 5);
        subjectMember = (await members()).find(item => item.id === restored.id);
        const a = await get(people.subject); assert.equal(record(a, artifacts.reviewRecords.orgChanged).status, 'returned');
        const returnedNotice = notice(a, artifacts.reviewRecords.orgChanged, 'returned'); artifacts.reactivatedNoticeId = returnedNotice.id;
        assert.equal(meta(await get(people.subjectB)).inbox.items.some(item => item.id === returnedNotice.id), false);
        assert.deepEqual(await readStorageSnapshot(workspaceId), before);
      });
      await check('Owner can return submitted materials after organization assignment revocation without checking them', async () => {
        const input = baseInput(otherMember.id, { organizationId: 'org-lift', houseIds: ['building-20'], documentIds: [artifacts.documents.otherHouse.id], basisDetails: `REVOKED ASSIGNMENT PENDING ${runId}` });
        const created = await mutate({ action: 'mandate.create', version: 0, clientSubmissionId: randomUUID(), input });
        const id = records(created).find(item => item.basisDetails === input.basisDetails).id; artifacts.reviewRecords.assignmentRevoked = id;
        await action(people.otherManager, id, { action: 'mandate.submit' });
        const assignment = (await get()).state.organizationAssignments.find(item => item.organizationId === 'org-lift'); assert.ok(assignment);
        const revoked = await mutate({ action: 'organization.revoke', id: assignment.id, version: assignment.version, reason: 'Изолированная проверка возврата после прекращения закрепления.' });
        const revokedAssignment = revoked.state.organizationAssignments.find(item => item.id === assignment.id);
        const own = await get(); assert.equal(meta(own).permissions[id].checkMaterials, false); assert.equal(meta(own).permissions[id].returnMaterials, true);
        const before = await readStorageSnapshot(workspaceId); await action(owner(), id, { action: 'mandate.review', decision: 'checked', reason: 'Закрепление отозвано.' }, 403, 'MANDATE_ACCESS'); assert.deepEqual(await readStorageSnapshot(workspaceId), before);
        assertHidden(await get(people.otherManager), id, input.basisDetails);
        const previous = record(own, id), returned = record(await action(owner(), id, { action: 'mandate.review', decision: 'returned', reason: 'Закрепление организации отозвано; проверка материалов не выполняется.' }), id); assert.equal(returned.status, 'returned');
        assert.equal(JSON.stringify(returned.history.slice(0, previous.history.length)), JSON.stringify(previous.history));
        await mutate({ action: 'organization.assign', version: revokedAssignment.version, assignment: Object.fromEntries(['organizationId', 'entityIds', 'modules', 'validFrom', 'validTo', 'source'].map(key => [key, assignment[key]])) });
        notice(await get(people.otherManager), id, 'returned');
      });
      await check('Historical materials and decision reasons outside current house scope are redacted while the owner keeps them', async () => {
        limitedMember = (await updateMember(limitedMember, grant(['building-18', 'building-19']))).member;
        artifacts.oldScopeSecret = `HISTORICAL HOUSE19 MATERIALS ${runId}`; artifacts.oldDecisionSecret = `HISTORICAL HOUSE19 DECISION ${runId}`;
        const input = baseInput(limitedMember.id, { houseIds: ['building-18', 'building-19'], documentIds: [artifacts.documents.shared.id, artifacts.documents.second.id],
          basisDetails: artifacts.oldScopeSecret, scope: artifacts.oldScopeSecret, restrictions: artifacts.oldScopeSecret, multiHouseBasis: artifacts.oldScopeSecret,
          delegationBasis: artifacts.oldScopeSecret, actingReason: artifacts.oldScopeSecret, actingCouncilBasis: artifacts.oldScopeSecret });
        const created = await mutate({ action: 'mandate.create', version: 0, clientSubmissionId: randomUUID(), input });
        const id = records(created).find(item => item.basisDetails === input.basisDetails).id; artifacts.reviewRecords.historical = id;
        await action(people.limited, id, { action: 'mandate.submit' }); await action(owner(), id, { action: 'mandate.review', decision: 'checked', reason: artifacts.oldDecisionSecret });
        await action(people.limited, id, { action: 'mandate.update', input: baseInput(limitedMember.id, { basisDetails: `Текущие материалы только дома18 ${runId}` }) });
        const before = await readStorageSnapshot(workspaceId), full = JSON.stringify(record(await get(), id).history);
        limitedMember = (await updateMember(limitedMember, grant(['building-18']))).member;
        const view = await get(people.limited), item = record(view, id); assert.equal(item.status, 'draft'); assert.equal(item.historyRestricted, true);
        assert.ok(item.history.some(entry => entry.historyRestricted));
        for (const secret of [artifacts.oldScopeSecret, artifacts.oldDecisionSecret, 'building-19', artifacts.documents.second.id]) assert.equal(JSON.stringify(item).includes(secret), false, 'Inaccessible historical field leaked: ' + secret);
        const exported = await request('/api/export', { person: people.limited });
        for (const secret of [artifacts.oldScopeSecret, artifacts.oldDecisionSecret, artifacts.documents.second.id]) assert.equal(JSON.stringify(exported).includes(secret), false);
        assert.equal(JSON.stringify(record(await get(), id).history), full); assert.deepEqual(await readStorageSnapshot(workspaceId), before, 'Projection redaction must not overwrite historic materials.');
        await download(people.limited, artifacts.documents.second, 404);
      });
      await check('Revoking another documented participant removes access without deleting registry history', async () => {
        const payload = await mutate({ action: 'mandate.create', version: 0, input: baseInput(neighborMember.id, { basisDetails: `REVOKED MATERIALS ${runId}` }), clientSubmissionId: randomUUID() }); artifacts.revokedId = records(payload).find(item => item.basisDetails === `REVOKED MATERIALS ${runId}`).id;
        await action(people.neighbor, artifacts.revokedId, { action: 'mandate.submit' }); const before = await readStorageSnapshot(workspaceId);
        await request('/api/access', { body: { action: 'member.revoke', id: neighborMember.id, expectedVersion: neighborMember.version } }); await get(people.neighbor, 403); await request('/api/export', { person: people.neighbor, expected: 403 }); record(await get(), artifacts.revokedId); assert.deepEqual(await readStorageSnapshot(workspaceId), before);
      });
      await check('Owner can return submitted materials after membership revocation, while check remains forbidden', async () => {
        const own = await get(), id = artifacts.revokedId; assert.equal(meta(own).permissions[id].checkMaterials, false); assert.equal(meta(own).permissions[id].returnMaterials, true);
        const before = await readStorageSnapshot(workspaceId); await action(owner(), id, { action: 'mandate.review', decision: 'checked', reason: 'Отозванный доступ не допускает проверки материалов.' }, 403, 'MANDATE_ACCESS'); assert.deepEqual(await readStorageSnapshot(workspaceId), before);
        const previous = record(own, id), returned = record(await action(owner(), id, { action: 'mandate.review', decision: 'returned', reason: 'Технический доступ субъекта отозван; материалы возвращены без проверки.' }), id);
        assert.equal(returned.status, 'returned'); assert.equal(JSON.stringify(returned.history.slice(0, previous.history.length)), JSON.stringify(previous.history));
        await mutate({ action: 'mandate.review', id, version: previous.version, decision: 'returned', reason: 'Повтор старой вкладки.' }, owner(), 409, 'CONFLICT');
        await get(people.neighbor, 403);
      });
      await check('Final records keep all versions and separate current date, review, technical access and receipts', assertFinalState);
      await check('Review regressions retain owner-only decisions and protected historical snapshots', assertReviewRegressions);
      await check('Authorized exports and exact D1 records form a persistent restart checkpoint', async () => { finalSnapshot = await snapshot(); });
      checkpoint = { format: FORMAT, completed: true, runId, workspaceId, workerArtifact, artifacts, snapshot: finalSnapshot, at: new Date().toISOString() }; await write(checkpointHandle, checkpoint);
    }
    outcome = { format: FORMAT, completed: true, phase, runId, workspaceId, workerArtifact, startedAt, finishedAt: new Date().toISOString(),
      environment: 'Unchanged compiled Worker, isolated persistent D1/R2, five synthetic principals and three synthetic original files. No human sign-in, legal validity, verified signature or external notification is asserted.',
      artifacts, snapshot: finalSnapshot, checks, httpRequests, passed: checks.filter(item => item.result === 'PASS').length, failed: 0 }; await write(proofHandle, outcome); console.log(JSON.stringify({ completed: true, phase, passed: outcome.passed, failed: 0, httpRequests, workspaceId }));
  } catch (error) {
    outcome = { format: FORMAT, completed: false, phase, runId, workspaceId, workerArtifact, startedAt, finishedAt: new Date().toISOString(), identitiesVerified, checks,
      httpRequests, passed: checks.filter(item => item.result === 'PASS').length, failed: Math.max(1, checks.filter(item => item.result === 'FAIL').length), error: error instanceof Error ? error.message : String(error) };
    if (proofHandle) await write(proofHandle, outcome); console.error(outcome.error);
  } finally { if (checkpointHandle) await checkpointHandle.close(); if (proofHandle) await proofHandle.close(); }
  return outcome;
}
