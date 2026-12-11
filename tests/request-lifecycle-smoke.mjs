// Synthetic integration scenario. Only the isolated compiled-Worker adapter may invoke it.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { open, readFile } from 'node:fs/promises';

const FORMAT = 'qala-request-worker-smoke-v1';
const BASE = 'https://qala-request-worker.invalid';
const managerModules = ['overview', 'technical', 'utilities', 'condition', 'facade', 'finance', 'works', 'documents', 'relations', 'history'];
const residentModules = ['overview', 'documents', 'works', 'finance'];

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
const hash = value => createHash('sha256').update(typeof value === 'string' || value instanceof Uint8Array ? value : JSON.stringify(canonical(value))).digest('hex');

export async function runRequestLifecycleSmoke({ phase, checkpointPath, outPath, transport, readStorageSnapshot, workerArtifact }) {
  assert.ok(['run', 'verify-restart'].includes(phase), 'Explicit run/verify-restart phase required.');
  assert.ok(typeof transport === 'function' && transport !== globalThis.fetch, 'An isolated compiled-Worker transport is required.');
  assert.equal(typeof readStorageSnapshot, 'function');
  assert.match(workerArtifact?.serverTreeSha256 || '', /^[a-f0-9]{64}$/);
  let proofHandle, checkpointHandle, checkpoint, workspaceId = '', identitiesVerified = false;
  let runId = randomUUID(), artifacts = {}, finalSnapshot, httpRequests = 0;
  const checks = [], startedAt = new Date().toISOString();
  let people, outcome;
  const identity = name => ({ principalId: `request-qa-${name}-${runId}`, email: `request-qa-${name}-${runId}@qala.test` });
  const ownWorkspace = person => 'ws_' + hash(person.principalId).slice(0, 32);
  const owner = () => people.owner;
  async function write(handle, value) { await handle.writeFile(JSON.stringify(value, null, 2) + '\n'); await handle.sync(); }
  async function check(name, execute) {
    try { await execute(); checks.push({ name, result: 'PASS' }); console.log('PASS ' + name); }
    catch (error) { checks.push({ name, result: 'FAIL' }); throw error; }
  }
  async function request(route, { person = owner(), body, form, binary = false, expected = 200, own = false, code } = {}) {
    assert.ok(/^\/api\/[A-Za-z0-9_/?=&%.-]+$/.test(route), 'Only explicit application API routes are accepted.');
    const posting = body !== undefined || form !== undefined;
    if (posting) {
      assert.equal(phase, 'run', 'Restart verification must not mutate data.');
      assert.equal(identitiesVerified, true, 'Verify five independent synthetic principals before mutations.');
      assert.equal(workspaceId, ownWorkspace(owner()));
      assert.ok(['/api/workspace', '/api/access', '/api/invitations/accept', '/api/documents'].includes(route), 'Unexpected mutation route.');
    }
    httpRequests += 1;
    const response = await transport(BASE + route, {
      method: posting ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: {
        'oai-authenticated-user-id': person.principalId, 'oai-authenticated-user-email': person.email,
        ...(!own && workspaceId ? { 'X-Qala-Workspace': workspaceId } : {}),
        ...(posting ? { Origin: BASE, ...(!form ? { 'Content-Type': 'application/json' } : {}) } : {}),
      }, ...(posting ? { body: form || JSON.stringify(body) } : {}),
    });
    assert.match(response.headers.get('cache-control') || '', /\bno-store\b/, 'Private responses must not be cached.');
    if (binary && expected === 200) {
      assert.equal(response.status, expected, `Unexpected binary response from ${route}.`);
      return new Uint8Array(await response.arrayBuffer());
    }
    let payload;
    try { payload = await response.json(); } catch { throw new Error(`${route}: non-JSON HTTP ${response.status}`); }
    assert.equal(response.status, expected, `${route}: HTTP ${response.status}, expected ${expected}; ${payload?.code || 'NO_ERROR_CODE'}`);
    if (code) assert.equal(payload.code, code);
    return payload;
  }
  const get = (person = owner(), expected = 200) => request('/api/workspace', { person, expected });
  const mutate = (body, person = owner(), expected = 200, code) => request('/api/workspace', { person, body, expected, code });
  const requests = payload => payload.state.requests || [];
  const record = (payload, id) => { const found = requests(payload).find(item => item.id === id); assert.ok(found, 'Expected visible request ' + id); return found; };
  const meta = payload => { assert.ok(payload.meta.requests, 'Compiled application does not expose request metadata.'); return payload.meta.requests; };
  const notice = (payload, requestId, kind) => { const found = meta(payload).inbox.items.find(item => item.requestId === requestId && item.kind === kind); assert.ok(found, 'Expected request notification ' + kind); return found; };
  const grant = (role, entityIds, organizationId = null) => ({ role, entityIds, organizationId, modules: [...(role === 'resident' ? residentModules : managerModules)], validTo: null });
  const updateMember = (member, nextGrant) => request('/api/access', { body: { action: 'member.update', id: member.id, expectedVersion: member.version, grant: nextGrant } });
  const team = (entityId, person = owner(), expected = 200) => request('/api/requests/team?entityId=' + encodeURIComponent(entityId), { person, expected });
  async function uploadFile(entityId, label, visibility) {
    const bytes = new TextEncoder().encode(`QALA request integration original\n${runId}\n${label}\nСинтетический исходный файл без персональных данных.\n`);
    const filename = `request-${label}-${runId}.txt`, form = new FormData();
    form.set('file', new File([bytes], filename, { type: 'text/plain' }));
    form.set('entityId', entityId); form.set('title', 'Проверочный оригинал ' + label); form.set('category', 'Синтетическая проверка');
    form.set('visibility', visibility); form.set('dataClass', 'operational'); form.set('source', 'Изолированный сценарий v0.19; реальных персональных сведений нет.');
    const payload = await request('/api/documents', { form });
    const document = payload.state.documents.find(item => item.filename === filename && item.entityId === entityId);
    assert.ok(document); assert.equal(document.demo, false); assert.equal(document.size, bytes.byteLength);
    return { id: document.id, entityId, filename, size: bytes.byteLength, sha256: hash(bytes) };
  }
  async function download(person, document, expected = 200) {
    const value = await request('/api/documents/' + encodeURIComponent(document.id), { person, binary: true, expected });
    if (expected === 200) { assert.equal(value.byteLength, document.size); assert.equal(hash(value), document.sha256); }
  }
  function assertNoServerFields(payload) {
    assert.equal(payload.state.requestEvents, undefined); assert.equal(payload.state.requestReceipts, undefined);
    for (const item of requests(payload)) {
      assert.equal(item.applicantPrincipalId, undefined); assert.equal(item.assigneePrincipalId, undefined);
      for (const event of item.history) { assert.equal(event.actorPrincipalId, undefined); assert.equal(event.actorParticipantId, undefined); }
    }
  }
  function assertHidden(payload, id, privateText) {
    assert.equal(requests(payload).some(item => item.id === id), false);
    if (payload.meta) {
      assert.equal(Object.hasOwn(meta(payload).permissions, id), false);
      assert.equal(meta(payload).inbox.items.some(item => item.requestId === id), false);
    }
    assert.equal(JSON.stringify(payload).includes(privateText), false, 'Private request text leaked outside its projection.');
    assertNoServerFields(payload);
  }
  async function members() {
    const result = await request('/api/access?kind=members&limit=40');
    assert.equal(result.kind, 'members'); assert.equal(result.hasMore, false); assert.equal(result.items.length, 4);
    for (const row of result.items) {
      assert.equal(Object.hasOwn(row, 'principalId'), false); assert.equal(Object.hasOwn(row, 'createdBy'), false);
    }
    return result.items;
  }
  async function action(person, id, value, expected = 200, code) {
    const current = record(await get(person), id);
    return mutate({ id, version: current.version, ...value }, person, expected, code);
  }
  async function assign(id, assigneeId, reason, expected = 200) {
    return action(owner(), id, {
      action: 'request.assign', assigneeId, dueDate: artifacts.dueDate,
      deadlineBasis: 'Синтетическая контрольная дата подтверждена для проверки; автоматический юридический расчёт не выполнялся.', reason,
    }, expected, expected === 422 ? 'REQUEST_VALIDATION' : undefined);
  }
  async function snapshot() {
    const own = await get(), projections = {};
    assertNoServerFields(own);
    for (const name of ['owner', 'applicant', 'unrelated', 'otherManager']) {
      const response = name === 'owner' ? own : await get(people[name]);
      assertNoServerFields(response);
      const exported = await request('/api/export', { person: people[name] });
      assertNoServerFields(exported);
      assert.equal(hash(exported.state), hash(response.state), 'Export and workspace projection must agree.');
      const requestMeta = meta(response);
      projections[name] = {
        stateSha256: hash(response.state), requestsSha256: hash(requests(response)),
        permissionsSha256: hash(requestMeta.permissions), inboxSha256: hash(requestMeta.inbox.items),
        unreadCount: requestMeta.inbox.unreadCount,
      };
    }
    await get(people.manager, 403); await request('/api/export', { person: people.manager, expected: 403 });
    const stored = await readStorageSnapshot(workspaceId);
    assert.equal(stored.collections.requests.rows, 2);
    assert.ok(stored.collections.requestEvents.rows >= 15);
    assert.equal(stored.collections.requestReceipts.rows, 2);
    return { revision: own.state.revision, projections, membersSha256: hash(await members()), storage: stored };
  }
  async function assertFinalState() {
    const own = await get(), main = record(own, artifacts.mainId), financial = record(own, artifacts.financialId), rows = await members();
    assert.deepEqual(rows.map(item => item.id).sort(), Object.values(artifacts.membershipIds).sort());
    assert.equal(main.status, 'in_progress'); assert.equal(main.basisDecision, 'pending');
    assert.equal(main.assigneeId, artifacts.managerMemberId); assert.equal(main.text, artifacts.privateText);
    assert.deepEqual(main.ruleSnapshot, artifacts.mainRuleSnapshot);
    assert.equal(main.history.length, main.version); assert.equal(financial.history.length, financial.version);
    assert.equal(financial.status, 'closed'); assert.equal(financial.basisDecision, 'confirmed');
    assert.equal(main.history.some(item => item.kind === 'info_requested'), true);
    assert.equal(main.history.some(item => item.kind === 'supplemented'), true);
    assert.equal(main.history.some(item => item.kind === 'closed'), true);
    assert.equal(main.history.some(item => item.kind === 'reopened'), true);
    const manager = rows.find(item => item.id === artifacts.managerMemberId);
    const applicant = rows.find(item => item.id === artifacts.applicantMemberId);
    assert.ok(manager?.revokedAt); assert.deepEqual(applicant?.entityIds, ['building-19']);
    for (const name of ['applicant', 'unrelated', 'otherManager']) {
      const view = await get(people[name]);
      assertHidden(view, main.id, main.text); assertHidden(view, financial.id, financial.text);
    }
    await get(people.manager, 403);
    const savedNotice = meta(own).inbox.items.find(item => item.id === artifacts.responseNoticeId);
    assert.ok(savedNotice?.readAt, 'Owner read receipt must survive later workflow changes.');
    const response = main.history.find(item => item.kind === 'responded');
    assert.deepEqual(response.documentIds, [artifacts.documents.shared.id]);
    for (const document of Object.values(artifacts.documents)) await download(owner(), document);
    await download(people.applicant, artifacts.documents.shared, 404);
    await download(people.manager, artifacts.documents.shared, 403);
    await download(people.otherManager, artifacts.documents.otherHouse);
  }

  try {
    proofHandle = await open(outPath, 'wx', 0o600);
    if (phase === 'run') checkpointHandle = await open(checkpointPath, 'wx', 0o600);
    else {
      checkpoint = JSON.parse(await readFile(checkpointPath, 'utf8'));
      assert.equal(checkpoint.format, FORMAT); assert.equal(checkpoint.completed, true);
      assert.deepEqual(checkpoint.workerArtifact, workerArtifact);
      assert.match(checkpoint.runId || '', /^[a-f0-9-]{36}$/); runId = checkpoint.runId; artifacts = checkpoint.artifacts;
    }
    people = Object.fromEntries(['owner', 'applicant', 'unrelated', 'manager', 'otherManager'].map(name => [name, identity(name)]));
    await check('Five synthetic principals resolve to distinct owner workspaces before any mutation', async () => {
      const found = new Set();
      for (const person of Object.values(people)) {
        const payload = await request('/api/workspace', { person, own: true });
        assert.equal(payload.meta.workspaceId, ownWorkspace(person)); assert.equal(payload.meta.isOwner, true); assert.equal(payload.meta.signedIn, true);
        assert.equal(found.has(payload.meta.workspaceId), false); found.add(payload.meta.workspaceId);
      }
      workspaceId = ownWorkspace(owner());
      assert.notEqual(workspaceId, 'ws_' + hash('local-development-owner').slice(0, 32)); identitiesVerified = true;
    });
    if (phase === 'verify-restart') {
      assert.equal(checkpoint.workspaceId, workspaceId);
      await check('Request history, legal snapshots, restricted projections and receipts survive a new runtime instance', assertFinalState);
      await check('Exact D1 request/event/receipt bytes and all permitted projections match the persistence checkpoint', async () => {
        finalSnapshot = await snapshot(); assert.deepEqual(finalSnapshot, checkpoint.snapshot);
      });
    } else {
      artifacts.privateText = 'PRIVATE REQUEST · ' + runId + ' · Синтетический запрос копии протокола.';
      artifacts.financialText = 'PRIVATE FINANCIAL REQUEST · ' + runId + ' · Проверка независимости решения.';
      artifacts.dueDate = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
      let applicantMember, unrelatedMember, managerMember, otherManagerMember;
      const acceptedMemberships = new Map();
      await check('Fresh isolated workspace contains known houses and no existing correspondence or accepted participants', async () => {
        const payload = await get();
        for (const id of ['building-18', 'building-19', 'building-20', 'org-manager', 'org-lift']) assert.ok(payload.state.entities.some(item => item.id === id));
        assert.equal(requests(payload).length, 0); assert.ok(meta(payload));
        const access = await request('/api/access'); assert.equal(access.members.length, 0); assert.equal(access.invitations.length, 0);
      });
      await check('Owner creates two organization scopes and four email-bound memberships without changing authentication', async () => {
        for (const [organizationId, entityIds] of [['org-manager', ['building-18', 'building-19']], ['org-lift', ['building-20']]]) {
          await mutate({ action: 'organization.assign', version: 0, assignment: { organizationId, entityIds, modules: managerModules, validFrom: '2020-01-01T00:00:00.000Z', validTo: null, source: 'Синтетическая проверка приватных обращений v0.19; не рабочее закрепление.' } });
        }
        for (const [name, nextGrant] of [
          ['applicant', grant('resident', ['building-18'])], ['unrelated', grant('resident', ['building-18'])],
          ['manager', grant('manager', ['building-18', 'building-19'], 'org-manager')], ['otherManager', grant('manager', ['building-20'], 'org-lift')],
        ]) {
          const invitation = await request('/api/access', { body: { action: 'invitation.create', invitation: { email: people[name].email, ...nextGrant } } });
          const accepted = await request('/api/invitations/accept', { person: people[name], body: { token: invitation.token } });
          assert.equal(accepted.workspaceId, workspaceId);
          assert.equal(typeof accepted.membershipId, 'string'); assert.ok(accepted.membershipId);
          acceptedMemberships.set(name, { id: accepted.membershipId, grant: nextGrant });
        }
        const rows = await members();
        [applicantMember, unrelatedMember, managerMember, otherManagerMember] = ['applicant', 'unrelated', 'manager', 'otherManager'].map(name => rows.find(item => item.id === acceptedMemberships.get(name).id));
        for (const [name, accepted] of acceptedMemberships) {
          const row = rows.find(item => item.id === accepted.id); assert.ok(row);
          assert.equal(row.email, people[name].email.toLowerCase());
          assert.equal(row.organizationId, accepted.grant.organizationId); assert.equal(row.role, accepted.grant.role);
          assert.deepEqual(row.entityIds, accepted.grant.entityIds); assert.deepEqual(row.modules, accepted.grant.modules);
          assert.equal(Object.hasOwn(row, 'principalId'), false); assert.equal(Object.hasOwn(row, 'createdBy'), false);
        }
        artifacts.membershipIds = Object.fromEntries([...acceptedMemberships].map(([name, accepted]) => [name, accepted.id]));
        assert.ok(applicantMember && unrelatedMember && managerMember && otherManagerMember);
        artifacts.applicantMemberId = applicantMember.id; artifacts.managerMemberId = managerMember.id;
      });
      await check('Handler roster is owner-only and excludes residents and another-house manager', async () => {
        const roster = await team('building-18');
        assert.deepEqual(roster.participants.map(item => item.id).sort(), ['owner', managerMember.id].sort());
        await team('building-18', people.applicant, 403); await team('building-18', people.manager, 403);
      });
      await check('Submission rejects another house and forged applicant identity without changing stored state', async () => {
        const before = hash((await get()).state);
        const input = { entityId: 'building-20', kind: 'protocol_copy', title: 'Недопустимый дом', text: artifacts.privateText, applicantRelation: 'owner', relationBasis: 'Синтетическое заявление; реальное право не проверялось.' };
        await mutate({ action: 'request.submit', version: 0, input }, people.applicant, 403, 'REQUEST_ACCESS');
        await mutate({ action: 'request.submit', version: 0, input: { ...input, entityId: 'building-18', applicantPrincipalId: people.manager.principalId } }, people.applicant, 422, 'REQUEST_VALIDATION');
        assert.equal(hash((await get()).state), before);
      });
      await check('Resident submits a persistent private protocol request with a manual legal-rule snapshot', async () => {
        const payload = await mutate({ action: 'request.submit', version: 0, input: { entityId: 'building-18', kind: 'protocol_copy', title: 'Копия протокола · синтетическая проверка', text: artifacts.privateText, applicantRelation: 'owner', relationBasis: 'Синтетическое заявление о связи с помещением; не подтверждение реального права.' } }, people.applicant);
        const item = requests(payload).find(value => value.text === artifacts.privateText); assert.ok(item); artifacts.mainId = item.id;
        assert.equal(item.status, 'submitted'); assert.equal(item.assigneeId, null); assert.equal(item.basisDecision, 'pending'); assert.equal(item.version, 1);
        assert.equal(item.ruleSnapshot.calculation, 'manual'); assert.match(item.ruleSnapshot.article, /42.*17/u); assert.match(item.ruleSnapshot.period, /пяти|Пять|пять/u);
        artifacts.mainRuleSnapshot = item.ruleSnapshot; notice(await get(), item.id, 'submitted'); assertNoServerFields(payload);
      });
      await check('Same-house neighbors and unassigned managers cannot read private content, events, exports or known request actions', async () => {
        record(await get(people.applicant), artifacts.mainId); record(await get(), artifacts.mainId);
        for (const name of ['unrelated', 'manager', 'otherManager']) {
          assertHidden(await get(people[name]), artifacts.mainId, artifacts.privateText);
          assertHidden(await request('/api/export', { person: people[name] }), artifacts.mainId, artifacts.privateText);
          await mutate({ action: 'request.respond', id: artifacts.mainId, version: 1, text: 'Запрещённый ответ.' }, people[name], 404, 'REQUEST_NOT_FOUND');
        }
        await action(people.applicant, artifacts.mainId, { action: 'request.assign', assigneeId: 'owner', dueDate: artifacts.dueDate, deadlineBasis: 'Нет полномочий.', reason: 'Запрещённое самоназначение.' }, 403, 'REQUEST_ACCESS');
      });
      await check('Owner assignment enforces house/role eligibility and stale versions return a conflict', async () => {
        await assign(artifacts.mainId, otherManagerMember.id, 'Недопустимое назначение на чужой дом.', 422);
        await assign(artifacts.mainId, unrelatedMember.id, 'Житель не является обработчиком.', 422);
        const before = record(await get(), artifacts.mainId);
        const assigned = record(await assign(artifacts.mainId, managerMember.id, 'Действующий обработчик по дому 18.'), artifacts.mainId);
        assert.equal(assigned.status, 'in_progress'); assert.equal(assigned.assigneeId, managerMember.id); assert.equal(assigned.version, before.version + 1);
        await mutate({ action: 'request.assign', id: artifacts.mainId, version: before.version, assigneeId: 'owner', dueDate: artifacts.dueDate, deadlineBasis: 'Устаревший срок.', reason: 'Устаревшая вкладка.' }, owner(), 409, 'CONFLICT');
        notice(await get(people.manager), artifacts.mainId, 'assigned');
      });
      await check('Document reply requires the named independent handler to record the applicant-basis review', async () => {
        await action(people.manager, artifacts.mainId, { action: 'request.respond', text: 'Ответ без проверки запрещён.' }, 403, 'REQUEST_ACCESS');
        await action(people.applicant, artifacts.mainId, { action: 'request.basis.review', decision: 'confirmed', reason: 'Самопроверка запрещена.' }, 403, 'REQUEST_ACCESS');
        await action(owner(), artifacts.mainId, { action: 'request.basis.review', decision: 'confirmed', reason: 'Владелец не назначен обработчиком.' }, 403, 'REQUEST_ACCESS');
        const value = record(await action(people.manager, artifacts.mainId, { action: 'request.basis.review', decision: 'confirmed', reason: 'В тестовом сценарии материалы проверены отдельно; реальное право не устанавливается.' }), artifacts.mainId);
        assert.equal(value.basisDecision, 'confirmed');
      });
      await check('Information request and applicant supplement invalidate earlier document authorization and preserve history', async () => {
        let value = record(await action(people.manager, artifacts.mainId, { action: 'request.info', text: 'Уточните дату и номер требуемого протокола.' }), artifacts.mainId);
        assert.equal(value.status, 'needs_info'); assert.equal(value.basisDecision, 'pending'); notice(await get(people.applicant), artifacts.mainId, 'info_requested');
        value = record(await action(people.applicant, artifacts.mainId, { action: 'request.supplement', text: 'Дополнение тестового заявителя: протокол проверки № QA-019.' }), artifacts.mainId);
        assert.equal(value.status, 'in_progress'); assert.equal(value.basisDecision, 'pending'); assert.equal(value.history.at(-1).kind, 'supplemented');
        await action(people.manager, artifacts.mainId, { action: 'request.respond', text: 'Повторная проверка ещё не выполнена.' }, 403, 'REQUEST_ACCESS');
        await action(people.manager, artifacts.mainId, { action: 'request.basis.review', decision: 'confirmed', reason: 'Уточнённый предмет запроса проверен в синтетическом сценарии.' });
      });
      await check('Reply attachments require original same-house files readable by both handler and applicant', async () => {
        artifacts.documents = {
          shared: await uploadFile('building-18', 'shared-house18', 'members'),
          staff: await uploadFile('building-18', 'staff-house18', 'staff'),
          otherHouse: await uploadFile('building-20', 'shared-house20', 'members'),
        };
        await download(people.applicant, artifacts.documents.shared);
        await download(people.applicant, artifacts.documents.staff, 404);
        await download(people.applicant, artifacts.documents.otherHouse, 404);
        const before = await readStorageSnapshot(workspaceId);
        await action(people.manager, artifacts.mainId, { action: 'request.respond', text: 'Закрытый файл не выдаётся ссылкой в ответе.', documentIds: [artifacts.documents.staff.id] }, 403, 'REQUEST_ACCESS');
        await action(people.manager, artifacts.mainId, { action: 'request.respond', text: 'Файл другого дома не прикладывается.', documentIds: [artifacts.documents.otherHouse.id] }, 403, 'REQUEST_ACCESS');
        assert.deepEqual(await readStorageSnapshot(workspaceId), before, 'Rejected attachments must not create a reply or notification.');
      });
      await check('Reply notification and per-person read receipts persist without automatically closing the request', async () => {
        const answered = record(await action(people.manager, artifacts.mainId, { action: 'request.respond', text: 'Сохранён тестовый ответ со ссылкой на доступный исходный файл. Юридическое вручение не подтверждено.', documentIds: [artifacts.documents.shared.id] }), artifacts.mainId);
        assert.equal(answered.status, 'answered'); assert.deepEqual(answered.history.at(-1).documentIds, [artifacts.documents.shared.id]);
        const applicantView = await get(people.applicant), responseNotice = notice(applicantView, artifacts.mainId, 'responded'); artifacts.responseNoticeId = responseNotice.id;
        assert.equal(responseNotice.readAt, null); assert.equal(notice(await get(), artifacts.mainId, 'responded').readAt, null);
        await mutate({ action: 'request.inbox.read', id: responseNotice.id, read: true }, people.unrelated, 404, 'REQUEST_NOTICE');
        const read = await mutate({ action: 'request.inbox.read', id: responseNotice.id, read: true }, people.applicant);
        assert.equal(record(read, artifacts.mainId).status, 'answered'); assert.ok(notice(read, artifacts.mainId, 'responded').readAt);
        const repeat = await mutate({ action: 'request.inbox.read', id: responseNotice.id, read: true }, people.applicant);
        assert.equal(repeat.state.revision, read.state.revision, 'Repeated read must not generate a new workspace revision.');
        assert.equal(notice(await get(), artifacts.mainId, 'responded').readAt, null, 'Applicant read must not mark the owner receipt.');
        await mutate({ action: 'request.inbox.read', id: responseNotice.id, read: true });
        assert.equal(record(await get(), artifacts.mainId).status, 'answered');
      });
      await check('Removing only document access redacts reply file IDs and blocks downloads without deleting the original response', async () => {
        const before = await readStorageSnapshot(workspaceId);
        applicantMember = (await updateMember(applicantMember, { ...grant('resident', ['building-18']), modules: ['overview', 'works', 'finance'] })).member;
        const limited = record(await get(people.applicant), artifacts.mainId), response = limited.history.find(item => item.kind === 'responded');
        assert.deepEqual(response.documentIds, []); assert.equal(response.documentsRestricted, true); assert.equal(limited.documentsRestricted, true);
        await download(people.applicant, artifacts.documents.shared, 404);
        applicantMember = (await updateMember(applicantMember, grant('resident', ['building-18']))).member;
        assert.deepEqual(record(await get(people.applicant), artifacts.mainId).history.find(item => item.kind === 'responded').documentIds, [artifacts.documents.shared.id]);
        await download(people.applicant, artifacts.documents.shared);
        assert.deepEqual(await readStorageSnapshot(workspaceId), before, 'Projection changes must not rewrite stored response links.');
      });
      await check('Only the applicant closes the answer and may reopen it with a new pending basis check', async () => {
        await action(people.manager, artifacts.mainId, { action: 'request.close', text: 'Обработчик не может закрыть за заявителя.' }, 403, 'REQUEST_ACCESS');
        const closed = record(await action(people.applicant, artifacts.mainId, { action: 'request.close', text: 'Ответ прочитан, тестовое обращение завершено.' }), artifacts.mainId);
        assert.equal(closed.status, 'closed');
        const reopened = record(await action(people.applicant, artifacts.mainId, { action: 'request.reopen', text: 'Нужно уточнить состав запрошенного протокола.' }), artifacts.mainId);
        assert.equal(reopened.status, 'in_progress'); assert.equal(reopened.basisDecision, 'pending');
        await mutate({ action: 'request.close', id: artifacts.mainId, version: closed.version, text: 'Старая вкладка не должна закрывать вновь открытое обращение.' }, people.applicant, 409, 'CONFLICT');
      });
      await check('A manager who is also the applicant cannot review their own financial-document request', async () => {
        const submitted = await mutate({ action: 'request.submit', version: 0, input: { entityId: 'building-18', kind: 'financial_documents', title: 'Финансовые копии · самопроверка', text: artifacts.financialText, applicantRelation: 'representative', relationBasis: 'Синтетическое представительство; не реальная доверенность.' } }, people.manager);
        const item = requests(submitted).find(value => value.text === artifacts.financialText); assert.ok(item); artifacts.financialId = item.id;
        assert.equal(item.ruleSnapshot.calculation, 'manual'); assert.match(item.ruleSnapshot.article, /51-1/u); assert.match(item.ruleSnapshot.period, /месяц/u);
        await assign(item.id, managerMember.id, 'Проверка запрета проверки собственного основания.');
        const self = await get(people.manager); assert.equal(meta(self).permissions[item.id].reviewBasis, false); assert.equal(meta(self).permissions[item.id].respond, false);
        await action(people.manager, item.id, { action: 'request.basis.review', decision: 'confirmed', reason: 'Недопустимое совмещение заявителя и проверяющего.' }, 403, 'REQUEST_ACCESS');
        await action(people.manager, item.id, { action: 'request.respond', text: 'Самостоятельное подтверждение не даёт права ответить.' }, 403, 'REQUEST_ACCESS');
      });
      await check('Reassignment to an independent owner allows financial-basis review, reply and applicant closure', async () => {
        await assign(artifacts.financialId, 'owner', 'Независимый обработчик тестового запроса.');
        await action(owner(), artifacts.financialId, { action: 'request.basis.review', decision: 'confirmed', reason: 'Основание отдельно рассмотрено; проверка не устанавливает реальное право.' });
        await action(owner(), artifacts.financialId, { action: 'request.respond', text: 'Финансовый вопрос рассмотрен в тестовом сценарии. Передача файлов не заявляется.' });
        const final = record(await action(people.manager, artifacts.financialId, { action: 'request.close', text: 'Заявитель завершил синтетический финансовый запрос.' }), artifacts.financialId);
        assert.equal(final.status, 'closed');
      });
      await check('Reassignment immediately hides former-handler correspondence and old notifications despite remaining house access', async () => {
        const oldView = await get(people.manager), oldNotice = notice(oldView, artifacts.mainId, 'assigned');
        await assign(artifacts.mainId, 'owner', 'Передано владельцу для отдельной проверки.');
        const former = await get(people.manager); assert.ok(former.state.entities.some(item => item.id === 'building-18'));
        assertHidden(former, artifacts.mainId, artifacts.privateText); record(former, artifacts.financialId);
        assertHidden(await request('/api/export', { person: people.manager }), artifacts.mainId, artifacts.privateText);
        await mutate({ action: 'request.respond', id: artifacts.mainId, version: record(await get(), artifacts.mainId).version, text: 'Прежний обработчик не отвечает.' }, people.manager, 404, 'REQUEST_NOT_FOUND');
        await mutate({ action: 'request.inbox.read', id: oldNotice.id, read: true }, people.manager, 404, 'REQUEST_NOTICE');
      });
      await check('Narrowed handler scope removes known requests and notifications while retaining their stored history', async () => {
        await assign(artifacts.mainId, managerMember.id, 'Возврат тому же действующему обработчику.');
        const before = await readStorageSnapshot(workspaceId);
        managerMember = (await updateMember(managerMember, grant('manager', ['building-19'], 'org-manager'))).member;
        const scoped = await get(people.manager); assertHidden(scoped, artifacts.mainId, artifacts.privateText); assertHidden(scoped, artifacts.financialId, artifacts.financialText);
        await mutate({ action: 'request.respond', id: artifacts.mainId, version: record(await get(), artifacts.mainId).version, text: 'Дом исключён из области доступа.' }, people.manager, 404, 'REQUEST_NOT_FOUND');
        assert.deepEqual(await readStorageSnapshot(workspaceId), before, 'Membership reduction must not rewrite correspondence storage.');
        managerMember = (await updateMember(managerMember, grant('manager', ['building-18', 'building-19'], 'org-manager'))).member;
        record(await get(people.manager), artifacts.mainId); record(await get(people.manager), artifacts.financialId);
      });
      await check('Revocation blocks an assigned handler, and applicant house removal hides their former private request', async () => {
        const before = await readStorageSnapshot(workspaceId);
        await request('/api/access', { body: { action: 'member.revoke', id: managerMember.id, expectedVersion: managerMember.version } });
        await get(people.manager, 403); await request('/api/export', { person: people.manager, expected: 403 });
        applicantMember = (await updateMember(applicantMember, grant('resident', ['building-19']))).member;
        assertHidden(await get(people.applicant), artifacts.mainId, artifacts.privateText);
        await mutate({ action: 'request.inbox.read', id: artifacts.responseNoticeId, read: true }, people.applicant, 404, 'REQUEST_NOTICE');
        assert.deepEqual(await readStorageSnapshot(workspaceId), before, 'Scope/revoke operations must preserve request/event/receipt bytes.');
      });
      await check('Final private records retain all versions, legal snapshots and separate persisted read receipts', assertFinalState);
      await check('Owner/participant exports and exact D1 request/event/receipt bytes form a restart checkpoint', async () => { finalSnapshot = await snapshot(); });
      checkpoint = { format: FORMAT, completed: true, runId, workspaceId, workerArtifact, artifacts, snapshot: finalSnapshot, at: new Date().toISOString() };
      await write(checkpointHandle, checkpoint);
    }
    outcome = {
      format: FORMAT, completed: true, phase, runId, workspaceId, workerArtifact, startedAt, finishedAt: new Date().toISOString(),
      environment: 'Unchanged compiled Worker, isolated persistent D1/R2, five synthetic request principals and three synthetic original files. No hosted human sign-in, external delivery, ownership registry or verified signature is asserted.',
      artifacts, snapshot: finalSnapshot, checks, httpRequests, passed: checks.filter(item => item.result === 'PASS').length, failed: 0,
    };
    await write(proofHandle, outcome);
    console.log(JSON.stringify({ completed: true, phase, passed: outcome.passed, failed: 0, workspaceId }));
  } catch (error) {
    outcome = { format: FORMAT, completed: false, phase, runId, workspaceId, workerArtifact, startedAt, finishedAt: new Date().toISOString(), identitiesVerified, checks, httpRequests,
      passed: checks.filter(item => item.result === 'PASS').length, failed: Math.max(1, checks.filter(item => item.result === 'FAIL').length), error: error instanceof Error ? error.message : String(error) };
    if (proofHandle) await write(proofHandle, outcome);
    console.error(outcome.error);
  } finally {
    if (checkpointHandle) await checkpointHandle.close();
    if (proofHandle) await proofHandle.close();
  }
  return outcome;
}
