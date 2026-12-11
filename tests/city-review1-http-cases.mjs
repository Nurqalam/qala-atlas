// Corrective REVIEW1 examples invoked by the real Worker runner. These use only
// its newly seeded synthetic workspace and normal application commands.
import assert from 'node:assert/strict';
import { hidden } from './city-test-runtime.mjs';
import { incidentFormHarness } from './city-review1-component-harness.ts';
import { cityRequest } from '../lib/city-client.ts';
import { createWorkspaceTransport } from '../lib/workspace-context.ts';

export function addReviewPeople(harness) {
  for (const name of ['replacementExecutor', 'replacementReviewer', 'residentSame', 'partialReplacement', 'geoReader']) {
    harness.people[name] = { id: `review1-principal-${name}-${harness.runId}`, email: `review1-mail-${name}-${harness.runId}@qala.test` };
  }
}

export async function runReview1Cases({ harness, artifacts, check, incidentInput }) {
  const owner = harness.people.owner, manager = harness.people.multi;
  const get = (query = '', person = owner, membership) => harness.request('/api/city/incidents' + (query ? '?' + query : ''), { person, membership });
  const post = (body, person = owner, membership, expected = 200) => harness.request('/api/city/incidents', { person, membership, body, expected });
  let number = 0;
  const key = label => `review1-http-${harness.runId}-${label}-${++number}`;
  async function command(id, action, fields = {}, person = owner, membership, expected = 200) {
    const before = await get('id=' + id, person, membership);
    return post({ action, id, revision: before.revision, version: before.selected.version, key: key(action), ...fields }, person, membership, expected);
  }
  async function create(title) {
    const before = await get();
    const result = await post({ action: 'register', key: key('register'), revision: before.revision, input: incidentInput({ title: `SYNTHETIC REVIEW1 ${title} ${harness.runId}` }) });
    return result.selected.id;
  }
  async function toReview(id) {
    await command(id, 'assign', { responsibleId: artifacts.executor, reviewerId: artifacts.reviewer, reason: 'Synthetic REVIEW1 assignment for the two selected houses.' });
    await command(id, 'start', { reason: 'Synthetic responsible starts the recorded case.' }, harness.people.executor, artifacts.executor);
    return command(id, 'review', { reason: 'Synthetic responsible submits the case for review.' }, harness.people.executor, artifacts.executor);
  }
  const accessMember = async id => (await harness.request('/api/access?kind=members&limit=100')).items.find(member => member.id === id);
  async function changeGrant(id, overrides = {}) {
    const member = await accessMember(id); assert.ok(member);
    const grant = Object.fromEntries(['organizationId', 'role', 'entityIds', 'modules', 'validTo'].map(name => [name, member[name]]));
    return harness.request('/api/access', { body: { action: 'member.update', id, expectedVersion: member.version, grant: { ...grant, ...overrides } } });
  }
  async function restore(name, id, mode) {
    if (mode === 'scope') return changeGrant(id, { entityIds: ['building-18', 'building-19'] });
    const actual = await harness.invite(name, 'org-manager', ['building-18', 'building-19']); assert.equal(actual, id, 'Reactivation retains this synthetic membership ID.');
  }

  await check('REVIEW1 setup includes eligible replacement people and a resident with works read but no history', async () => {
    artifacts.review1ReplacementExecutor = await harness.invite('replacementExecutor', 'org-manager', ['building-18', 'building-19']);
    artifacts.review1ReplacementReviewer = await harness.invite('replacementReviewer', 'org-manager', ['building-18', 'building-19']);
    artifacts.review1Partial = await harness.invite('partialReplacement', 'org-manager', ['building-18']);
    artifacts.review1Resident = await harness.invite('residentSame', 'org-manager', ['building-18', 'building-19'], 'resident', ['overview', 'works']);
    artifacts.review1GeoReader = await harness.invite('geoReader', 'org-manager', ['building-18'], 'manager', ['overview', 'technical']);
  });

  await check('C23-1 ordinary owner-created synthetic geo fields respect their actual finance and document schema in every HTTP projection', async () => {
    const proofs = [], geo = { geo_longitude: 51.123456, geo_latitude: 43.654321, geo_source_url: 'https://synthetic.invalid/review1-private-geo-source', geo_source_id: 'SYNTHETIC-REVIEW1-PRIVATE-GEO-SOURCE' };
    for (const section of ['finance', 'documents', 'technical']) {
      const typeId = 'review1_geo_' + section, name = `SYNTHETIC REVIEW1 permitted custom type ${section} ${harness.runId}`;
      const fields = Object.entries(geo).map(([key, value]) => ({ key, label: 'Synthetic fixture ' + key, type: typeof value === 'number' ? 'number' : 'text', section }));
      await harness.mutate({ action: 'type.create', definition: { id: typeId, label: 'Synthetic REVIEW1 geo object', plural: 'Synthetic REVIEW1 geo objects', icon: 'Box', color: '#123456', fields } });
      const created = await harness.mutate({ action: 'entity.create', entity: { typeId, name, parentId: 'building-18', description: 'Ordinary local owner-created permission regression, not a real city location.', address: '', status: 'active', visibility: 'staff', source: 'Synthetic fixture existence source.', data: geo } });
      const id = created.state.entities.find(entity => entity.name === name)?.id; assert.ok(id);
      const memberGet = query => harness.request('/api/city?' + query, { person: harness.people.geoReader, membership: artifacts.review1GeoReader });
      const direct = await memberGet('kind=object&objectId=' + id), projected = (await harness.get(harness.people.geoReader, artifacts.review1GeoReader)).state.entities.find(entity => entity.id === id);
      const ownerDirect = await harness.request('/api/city?kind=object&objectId=' + id); assert.deepEqual(ownerDirect.item.coordinates, [geo.geo_longitude, geo.geo_latitude]);
      if (section === 'technical') {
        assert.deepEqual(direct.item.coordinates, [geo.geo_longitude, geo.geo_latitude]); assert.equal(direct.item.geoSource, geo.geo_source_url);
        assert.equal((await memberGet('kind=map&typeId=' + typeId)).items.length, 1);
      } else {
        assert.deepEqual(projected.data, {}); assert.equal(direct.item.coordinates, null); assert.equal(direct.item.geoSource, null);
        const map = await memberGet('kind=map&typeId=' + typeId), located = await memberGet('kind=objects&typeId=' + typeId + '&geo=located'), summary = await memberGet('kind=summary&typeId=' + typeId + '&geo=located');
        assert.equal(map.items.length, 0); assert.equal(located.items.length, 0); assert.equal(summary.summary.visibleObjects, 0); assert.equal(summary.summary.locatedObjects, 0);
        assert.equal((await memberGet('kind=objects&typeId=' + typeId + '&geo=missing')).items[0].id, id);
        const csv = await harness.request('/api/city?kind=objects&typeId=' + typeId + '&format=csv', { person: harness.people.geoReader, membership: artifacts.review1GeoReader, text: true });
        for (const response of [direct, map, located, summary, csv]) hidden(response, Object.values(geo).map(String));
      }
      proofs.push({ section, id, ownerSeesAuthorizedSource: true, technicalReaderLocated: section === 'technical', closedFieldProjectionsEmpty: section !== 'technical' });
    }
    artifacts.review1Geography = proofs;
  });

  await check('C23-2 owner and manager recover review after responsible or reviewer revocation, expiry and scope loss', async () => {
    const proofs = [];
    for (const actor of ['owner', 'manager']) for (const lost of ['responsible', 'reviewer']) for (const mode of ['revoke', 'expire', 'scope']) {
      const id = await create(`recovery ${actor} ${lost} ${mode}`), initial = await toReview(id), oldFacts = structuredClone(initial.selected);
      const targetId = lost === 'responsible' ? artifacts.executor : artifacts.reviewer;
      const targetName = lost === 'responsible' ? 'executor' : 'reviewer';
      if (mode === 'revoke') {
        const member = await accessMember(targetId);
        await harness.request('/api/access', { body: { action: 'member.revoke', id: targetId, expectedVersion: member.version } });
      } else if (mode === 'expire') {
        // Controlled clock fixture on our synthetic row, below the application.
        // No foreign account or concurrent authorization investigation is used.
        const db = await harness.runtime.getD1Database('DB');
        await db.prepare('UPDATE workspace_members SET valid_from=?,valid_to=?,version=version+1 WHERE workspace_id=? AND id=?').bind('2020-01-01T00:00:00.000Z', '2021-01-01T00:00:00.000Z', harness.workspace, targetId).run();
      } else await changeGrant(targetId, { entityIds: ['building-18'] });
      const person = actor === 'owner' ? owner : manager, membership = actor === 'owner' ? undefined : artifacts.a;
      const replacement = { responsibleId: lost === 'responsible' ? artifacts.review1ReplacementExecutor : artifacts.executor, reviewerId: lost === 'reviewer' ? artifacts.review1ReplacementReviewer : artifacts.reviewer, reason: 'Recover review after recorded synthetic participant access loss.' };
      const before = await harness.snapshot();
      await command(id, 'assign', { ...replacement, [lost === 'responsible' ? 'responsibleId' : 'reviewerId']: artifacts.review1Partial }, person, membership, 422);
      assert.deepEqual(await harness.snapshot(), before);
      await command(id, 'assign', { ...replacement, reviewerId: replacement.responsibleId }, person, membership, 422);
      assert.deepEqual(await harness.snapshot(), before);
      const recovered = await command(id, 'assign', replacement, person, membership);
      assert.equal(recovered.selected.status, 'review');
      assert.deepEqual(recovered.selected.history.slice(0, oldFacts.history.length), oldFacts.history);
      assert.deepEqual(recovered.selected.closures, oldFacts.closures); assert.deepEqual(recovered.selected.works, oldFacts.works);
      assert.equal(recovered.selected.responsibleId, replacement.responsibleId); assert.equal(recovered.selected.reviewerId, replacement.reviewerId);
      assert.equal(recovered.selected.history.at(-1).reason, replacement.reason);
      await restore(targetName, targetId, mode);
      proofs.push({ actor, lost, mode, id, status: recovered.selected.status, previousFactsRetained: true, invalidReplacementsRejected: true });
    }
    artifacts.review1Recovery = proofs;
  });

  await check('C23-3 resident GET and full JSON redact every nested closure identity while authorized originals remain intact', async () => {
    const id = await create('closure privacy'), reviewed = await toReview(id);
    const closed = await command(id, 'close', { reason: 'Synthetic review established that no repair work is necessary.', confirmation: 'Independent reviewer verified the recorded synthetic observation.', documentIds: [] }, harness.people.reviewer, artifacts.reviewer);
    const privateLabel = closed.selected.closures[0].actorLabel; assert.equal(privateLabel, harness.people.reviewer.email);
    const before = await harness.snapshot(), resident = await get('id=' + id, harness.people.residentSame, artifacts.review1Resident);
    hidden(resident, [privateLabel, owner.email, harness.people.executor.email]);
    assert.equal(resident.selected.closures[0].actorLabel, 'Участник рабочего пространства');
    assert.equal(resident.selected.history.find(entry => entry.action === 'close').closure.actorLabel, 'Участник рабочего пространства');
    const exported = await harness.request('/api/city/incidents?id=' + id + '&format=json', { person: harness.people.residentSame, membership: artifacts.review1Resident });
    hidden(exported, [privateLabel, owner.email, harness.people.executor.email]);
    assert.equal((await get('id=' + id)).selected.closures[0].actorLabel, privateLabel);
    assert.equal((await get('id=' + id, manager, artifacts.a)).selected.closures[0].actorLabel, privateLabel);
    assert.equal(reviewed.selected.status, 'review'); assert.deepEqual(await harness.snapshot(), before);
    artifacts.review1Privacy = { id, fullResponseScanned: true, ownerAndManagerRetainAuthorizedLabel: true, sourceUnchanged: true };
  });

  await check('C23-5 missing null empty whitespace and wrong-type reasons reject all confirmed transitions before persistence', async () => {
    const reviewId = await create('return reasons'); await toReview(reviewId);
    const closedId = await create('reopen reasons'); await toReview(closedId);
    await command(closedId, 'close', { reason: 'No repair was needed after synthetic independent review.', confirmation: 'The synthetic inspection result was checked independently.', documentIds: [] }, harness.people.reviewer, artifacts.reviewer);
    const cancelId = await create('cancel reasons'), values = [undefined, null, '', '   ', 0, false, {}, []], proofs = [];
    for (const [id, action] of [[reviewId, 'return'], [closedId, 'reopen'], [cancelId, 'cancel']]) {
      const current = await get('id=' + id), before = await harness.snapshot();
      for (const reason of values) {
        const body = { action, id, version: current.selected.version, revision: current.revision, key: key('invalid-reason'), ...(reason === undefined ? {} : { reason }) };
        const result = await post(body, owner, undefined, 422); assert.equal(result.code, 'INCIDENT_VALIDATION'); assert.deepEqual(await harness.snapshot(), before);
      }
      proofs.push({ id, action, rejectedInputs: values.length, tablesRevisionEventsOriginalsUnchanged: true });
    }
    assert.equal((await command(reviewId, 'return', { reason: 'Synthetic review requires further documented inspection.' })).selected.status, 'in_progress');
    assert.equal((await command(closedId, 'reopen', { reason: 'Synthetic new observation requires a separate review.' })).selected.status, 'assigned');
    assert.equal((await command(cancelId, 'cancel', { reason: 'Synthetic mistaken registration is explicitly cancelled.' })).selected.status, 'cancelled');
    artifacts.review1Reasons = proofs;
  });

  await check('C23-6 actual form and transport retain the committed command across a synthetic gateway 503 and explicit comparison', async () => {
    const proofs = []; let registered;
    for (const action of ['register', 'update']) {
      let snapshot = await get(registered ? 'id=' + registered : ''), record = action === 'update' ? snapshot.selected : null;
      const workspace = await harness.get(), calls = [], saved = [];
      let injected = false, committed;
      const transport = createWorkspaceTransport({ workspaceId: harness.workspace }, async (route, init) => {
        const body = JSON.parse(init.body); calls.push(structuredClone(body));
        const response = await harness.request(route, { body, raw: true, expected: [200, 409, 422] });
        if (!injected && response.status === 200) {
          injected = true; committed = response.payload;
          // The real Worker has committed. Only the response delivered to this
          // component is replaced, modelling an ambiguous local gateway reply.
          return new Response(JSON.stringify({ error: 'Synthetic gateway response after a committed command.', code: 'SYNTHETIC_GATEWAY' }), { status: 503, headers: { 'content-type': 'application/json' } });
        }
        return new Response(JSON.stringify(response.payload), { status: response.status, headers: response.headers });
      });
      const form = incidentFormHarness(), props = {
        action, record, snapshot, workspace: workspace.state, meta: workspace.meta, current: () => true,
        run: body => cityRequest({ transport, current: () => true, onScopeDenied() { throw new Error('Unexpected scope denial in our synthetic form.'); } }, '/api/city/incidents', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
        onReload() { throw new Error('An uncertain 503 must retain its command, without a definitive rejection reload.'); },
        onSaved: result => saved.push(result), onClose() {},
      };
      form.render(props);
      form.call('setInput', incidentInput({ title: `SYNTHETIC REVIEW1 component ${action} ${harness.runId}` })); form.render(props);
      await form.call('submit', { preventDefault() {} }); form.render(props);
      assert.equal(form.capture.uncertain, true); assert.equal(saved.length, 0); assert.ok(committed?.result.incidentId);
      const pending = structuredClone(form.capture.pending), committedSnapshot = await harness.snapshot();
      registered = committed.result.incidentId; snapshot = await get('id=' + registered); props.snapshot = snapshot;
      assert.equal(snapshot.revision, pending.revision + 1);
      const staleFreshKey = await post({ ...pending, key: key('ambiguous-cas-control') }, owner, undefined, 409); assert.equal(staleFreshKey.code, 'CONFLICT');
      assert.deepEqual(await harness.snapshot(), committedSnapshot);
      form.render(props); form.call('compare'); form.render(props);
      assert.deepEqual(form.capture.pending, pending); assert.equal(form.capture.base.key, pending.key);
      // A disabled input cannot change the detached payload even if a stale
      // callback from that input attempts to set local state.
      form.call('setInput', { ...pending.input, title: 'Synthetic unsaved callback text must never change the pending command.' }); form.render(props);
      await form.call('submit', { preventDefault() {} }); form.render(props);
      assert.equal(saved.length, 1); assert.equal(saved[0].result.incidentId, registered); assert.deepEqual(calls[1], calls[0]);
      assert.deepEqual(await harness.snapshot(), committedSnapshot);
      assert.equal(saved[0].revision, committed.revision); assert.equal(saved[0].selected.history.length, committed.selected.history.length);
      proofs.push({ action, firstDeliveredStatus: 503, realCommitRevision: committed.revision, retriedOriginalKey: pending.key, retainedIncidentId: registered, unchangedStoredRevisionHistoryAndEvents: true });
      form.unmount();
    }
    artifacts.review1AmbiguousResponse = proofs;
  });

  await check('C23-S1 ordinary concurrent updates of our own synthetic case produce coherent selected HTTP snapshots', async () => {
    const id = await create('snapshot consistency'), observations = [];
    for (let attempt = 0; attempt < 8; attempt++) {
      const before = await get('id=' + id), input = incidentInput({ title: `SYNTHETIC REVIEW1 snapshot revision ${attempt} ${harness.runId}` });
      const [reading, changed] = await Promise.all([
        get('id=' + id),
        post({ action: 'update', id, revision: before.revision, version: before.selected.version, key: key('snapshot-update'), input }),
      ]);
      assert.equal(reading.inbox.revision, reading.revision);
      assert.equal(reading.selected.history.at(-1).version, reading.selected.version);
      assert.equal(reading.selected.history.at(-1).input.title, reading.selected.title);
      assert.ok([before.revision, changed.revision].includes(reading.revision));
      assert.equal(reading.selected.version, reading.revision === before.revision ? before.selected.version : changed.selected.version);
      const after = await get('id=' + id); assert.equal(after.revision, changed.revision); assert.equal(after.selected.version, changed.selected.version);
      observations.push({ priorRevision: before.revision, savedRevision: changed.revision, observedRevision: reading.revision, observedVersion: reading.selected.version });
    }
    artifacts.review1Snapshot = { id, observations, coherentAcrossOrdinaryOwnUpdates: true, deterministicStorageInterleavingCoveredSeparately: true };
  });

  await check('C23-4 authorized notification pages reach the entire 201-plus queue and direct ID read is independent of the first page', async () => {
    let result = await get(); const incidentIds = [];
    for (let n = 0; n < 201; n++) {
      result = await post({ action: 'register', key: key('queue-register'), revision: result.revision, input: incidentInput({ title: `SYNTHETIC REVIEW1 queue ${String(n).padStart(3, '0')} ${harness.runId}` }) });
      incidentIds.push(result.result.incidentId);
    }
    const first = await get('inboxLimit=50&inboxRead=all'); assert.ok(first.inbox.totalAll > 200); assert.equal(first.inbox.items.length, 50); assert.ok(first.inbox.nextCursor);
    const stableRevision = first.revision, notices = [...first.inbox.items], pageCursors = [first.inbox.nextCursor]; let cursor = first.inbox.nextCursor;
    while (cursor) {
      const page = await get('inboxLimit=50&inboxRead=all&inboxCursor=' + encodeURIComponent(cursor)); assert.equal(page.revision, stableRevision);
      notices.push(...page.inbox.items); cursor = page.inbox.nextCursor; if (cursor) pageCursors.push(cursor);
    }
    assert.equal(notices.length, first.inbox.totalAll); assert.equal(new Set(notices.map(notice => notice.id)).size, notices.length);
    const hiddenFromFirst = notices.at(-1); assert.equal(first.inbox.items.some(notice => notice.id === hiddenFromFirst.id), false);
    const beforeDirect = await harness.snapshot(); await post({ action: 'read', id: hiddenFromFirst.id, read: true });
    const afterDirect = await harness.snapshot(); assert.notDeepEqual(afterDirect, beforeDirect);
    await post({ action: 'read', id: hiddenFromFirst.id, read: true }); assert.deepEqual(await harness.snapshot(), afterDirect);
    await harness.request('/api/city/incidents?inboxLimit=50&inboxRead=all&inboxCursor=' + encodeURIComponent(first.inbox.nextCursor), { expected: 409 });
    for (const notice of notices) await post({ action: 'read', id: notice.id, read: true });
    const allRead = await get('inboxLimit=50&inboxRead=unread'); assert.equal(allRead.inbox.items.length, 0); assert.equal(allRead.inbox.unreadCount, 0);
    await post({ action: 'read', id: hiddenFromFirst.id, read: false }); const unread = await get('inboxLimit=50&inboxRead=unread'); assert.equal(unread.inbox.unreadCount, 1); assert.equal(unread.inbox.items[0].id, hiddenFromFirst.id);
    const unchanged = await harness.snapshot(); await post({ action: 'read', id: hiddenFromFirst.id, read: false }); assert.deepEqual(await harness.snapshot(), unchanged);
    await post({ action: 'read', id: hiddenFromFirst.id, read: true }); assert.equal((await get('inboxRead=unread')).inbox.unreadCount, 0);
    const beforeForeign = await harness.snapshot(); await post({ action: 'read', id: hiddenFromFirst.id, read: true }, harness.people.viewer, artifacts.viewer, 404); assert.deepEqual(await harness.snapshot(), beforeForeign);
    artifacts.review1Inbox = { registeredCases: incidentIds.length, totalAuthorizedNotices: notices.length, pages: pageCursors.length + 1, allNoticeIds: notices.map(notice => notice.id), oldestDirectRead: hiddenFromFirst.id, unreadAfterAllPages: 0, staleCursorRejected: true, foreignEventRejected: true };
  });
}
