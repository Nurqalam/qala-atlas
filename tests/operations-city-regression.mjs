#!/usr/bin/env node
// REVIEW1: complete real Worker process plus corrective regressions. Original runner is preserved.
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { CityRuntime, newOutput, root, today, day, writeReport, item, hidden } from './operations-test-runtime.mjs';
import { addReviewPeople, runReview1Cases } from './city-review1-http-cases.mjs';
import { HOUSE_OPERATIONS_CATALOG_VERSION } from '../lib/house-operations-catalog.ts';

const directory = await newOutput(process.argv[2]), startedAt = new Date().toISOString(), checks = [], artifacts = {}, harness = new CityRuntime(directory, 'city-review1-smoke');
addReviewPeople(harness);
let failure, phase = 'run';
async function check(name, execute) { try { await execute(); checks.push({ phase, name, result: 'PASS' }); console.log('PASS ' + name); } catch (error) { checks.push({ phase, name, result: 'FAIL', error: error.message }); throw error; } }
const city = (query = 'kind=objects&limit=50', person, membership, expected = 200, extra = {}) => harness.request('/api/city?' + query, { person, membership, expected, ...extra });
const a = () => artifacts.a, b = () => artifacts.b;
const multi = () => harness.people.multi;
async function workAction(body, person, membership, expected = 200) { return harness.mutate(body, person, membership, expected); }
const incidents = (query = '', person = multi(), membership = a(), expected = 200) => harness.request('/api/city/incidents' + (query ? '?' + query : ''), { person, membership, expected });
const incidentPost = (body, person = multi(), membership = a(), expected = 200) => harness.request('/api/city/incidents', { body, person, membership, expected });
let commandNumber = 0;
async function incidentAction(action, fields = {}, person = multi(), membership = a(), expected = 200) {
  const current = await incidents('id=' + artifacts.incident, person, membership), record = current.selected; assert.ok(record);
  return incidentPost({ action, id: record.id, version: record.version, revision: current.revision, key: `city-http-${harness.runId}-${++commandNumber}`, ...fields }, person, membership, expected);
}
function incidentInput(overrides = {}) { return { organizationId: 'org-manager', entityId: 'building-18', affectedEntityIds: ['building-19'], category: 'Synthetic HTTP exercise', priority: 'high', title: 'SYNTHETIC incident ' + harness.runId, description: 'Generated local scenario, not a real Aktau event.', discoveredAt: new Date().toISOString(), dueDate: day(2), source: 'Synthetic local v023 acceptance fixture.', documentIds: [], ...overrides }; }
try {
  await harness.start(); await harness.migrate(); await harness.initialize();
  for (const person of Object.values(harness.people)) await harness.request('/api/workspace', { person, own: true });
  artifacts.artifact = harness.artifact;
  await check('Real synthetic memberships keep A/B of one principal separate from independent executor/reviewer and resident', async () => {
    await harness.assign('org-manager', ['building-18', 'building-19']); await harness.assign('org-lift', ['building-19', 'building-20']);
    artifacts.a = await harness.invite('multi', 'org-manager', ['building-18', 'building-19']); artifacts.b = await harness.invite('multi', 'org-lift', ['building-19', 'building-20']);
    artifacts.executor = await harness.invite('executor', 'org-manager', ['building-18', 'building-19']); artifacts.reviewer = await harness.invite('reviewer', 'org-manager', ['building-18', 'building-19']);
    artifacts.resident = await harness.invite('resident', null, ['building-19'], 'resident', ['overview', 'works']);
    artifacts.viewer = await harness.invite('viewer', null, ['building-18'], 'public', ['overview']);
    assert.notEqual(a(), b());
    const selected = await city('kind=objects', multi(), a()); hidden(selected, ['building-20']);
    await city('kind=objects', harness.people.other, a(), [403, 404]);
    await city('kind=objects', multi(), artifacts.executor, [403, 404]);
    await harness.request('/api/city?kind=objects&membershipId=' + a() + '&membershipId=' + b(), { person: multi(), expected: [400, 403, 422] });
  });
  await check('Membership-version-only update is visible in workspace metadata and invalidates a cursor without a workspace revision change', async () => {
    const before = await harness.get(multi(), a()), beforeB = await harness.get(multi(), b()), firstPage = await city('kind=objects&limit=2', multi(), a()); assert.ok(firstPage.nextCursor);
    const members = await harness.request('/api/access?kind=members&limit=40'), member = members.items.find(member => member.id === a()); assert.ok(member); assert.equal(before.meta.membershipVersion, member.version);
    const grant = Object.fromEntries(['organizationId', 'role', 'entityIds', 'modules', 'validTo'].map(key => [key, member[key]]));
    const updated = await harness.request('/api/access', { body: { action: 'member.update', id: member.id, expectedVersion: member.version, grant } });
    const after = await harness.get(multi(), a()); assert.equal(after.meta.membershipId, a()); assert.equal(after.meta.membershipVersion, updated.member.version); assert.equal(after.meta.membershipVersion, before.meta.membershipVersion + 1);
    assert.equal(after.state.revision, before.state.revision); assert.deepEqual(after.state, before.state); assert.equal((await harness.get(multi(), b())).meta.membershipVersion, beforeB.meta.membershipVersion);
    await city('kind=objects&limit=2&cursor=' + encodeURIComponent(firstPage.nextCursor), multi(), a(), 409);
    await harness.request('/api/workspace', { person: multi(), membership: artifacts.executor, expected: [403, 404] }); assert.equal((await harness.get()).meta.membershipVersion, 0);
    artifacts.membershipVersionChange = { before: before.meta.membershipVersion, after: after.meta.membershipVersion, workspaceRevision: after.state.revision, oldCursorRejected: true, otherMembershipUnchanged: true };
  });
  await check('Public geographic asset remains available while the operational passport stays hidden', async () => {
    const catalog = JSON.parse(await readFile(path.join(root, 'public/data/aktau/passport-catalog.json'), 'utf8')), feature = catalog.buildings[0], before = await harness.get();
    const created = await harness.request('/api/geo/passports', { body: { featureId: feature.id, expectedRevision: before.state.revision }, expected: 201 }); artifacts.passport = created.passportId; artifacts.featureId = feature.id;
    const publicAsset = await harness.runtime.dispatchFetch(harness.base + '/data/aktau/manifest.json'); assert.equal(publicAsset.status, 200); assert.ok((await publicAsset.text()).includes('Overture'));
    const owner = await city('kind=object&objectId=' + artifacts.passport); assert.equal(owner.item.id, artifacts.passport); assert.deepEqual(owner.item.coordinates, feature.coordinates);
    const scoped = await city('kind=objects', multi(), a()); hidden(scoped, [artifacts.passport, feature.id]);
    const direct = await city('kind=object&objectId=' + artifacts.passport, multi(), a(), [403, 404]); hidden(direct, [artifacts.passport, feature.id]);
  });
  await check('Missing WGS84 stays unknown; conditional layer, filters and summary use authorized records', async () => {
    const selected = await city('kind=object&objectId=building-18', multi(), a()); assert.equal(selected.item.coordinates, null); assert.equal(selected.item.geoSource, null);
    const map = await city('kind=map&geo=located', multi(), a()); assert.equal(map.items.some(value => value.id === 'building-18'), false); hidden(map, ['building-20', artifacts.passport]);
    const missing = await city('kind=objects&geo=missing', multi(), a()); assert.ok(missing.items.some(value => value.id === 'building-18')); assert.ok(missing.items.every(value => value.coordinates === null));
    const summary = await city('kind=summary', multi(), a()); assert.equal(summary.timeZone, 'Asia/Oral'); assert.equal(summary.today, today); assert.ok(summary.scope); assert.ok(Number.isSafeInteger(summary.revision));
    await city('kind=map&bbox=0,0,0', multi(), a(), [400, 422]); await city('kind=objects&limit=100000', multi(), a(), [400, 422]);
    const empty = await city('kind=objects&q=ABSENT-SYNTHETIC-QUERY-' + harness.runId, multi(), a()); assert.deepEqual(empty.items, []); assert.equal(empty.nextCursor, null);
  });
  await check('Stable cursors bind exact membership, filters and revision; no mixed pages are accepted', async () => {
    const first = await city('kind=objects&limit=2', multi(), a()); assert.equal(first.items.length, 2); assert.ok(first.nextCursor);
    const next = await city('kind=objects&limit=2&cursor=' + encodeURIComponent(first.nextCursor), multi(), a()); assert.equal(new Set([...first.items, ...next.items].map(value => value.id)).size, first.items.length + next.items.length);
    await city('kind=objects&limit=2&cursor=' + encodeURIComponent(first.nextCursor), multi(), b(), [400, 409, 422]);
    await city('kind=objects&limit=2&q=changed&cursor=' + encodeURIComponent(first.nextCursor), multi(), a(), [400, 409, 422]);
    await city('kind=objects&cursor=invalid-base64', multi(), a(), [400, 409, 422]);
    const state = await harness.get(), building = item(state, 'entities', 'building-18');
    await harness.mutate({ action: 'entity.update', id: building.id, version: building.version, patch: { description: building.description + ' Synthetic cursor invalidation.' } });
    await city('kind=objects&limit=2&cursor=' + encodeURIComponent(first.nextCursor), multi(), a(), 409);
  });
  await check('Registered relation hides an inaccessible endpoint in graph, history and exports', async () => {
    const privateLabel = 'PRIVATE-ENDPOINT-' + harness.runId, firstSave = await harness.mutate({ action: 'relation.create', relation: { fromId: 'building-18', toId: 'building-20', type: 'adjacent', label: privateLabel, source: 'Synthetic registered adjacency; no network inference.', validFrom: today } });
    let relation = firstSave.state.relations.find(relation => relation.label === privateLabel); assert.ok(relation);
    const owner = await city('kind=relations&objectId=building-18'); assert.ok(owner.relations.some(value => value.toId === 'building-20'));
    const scoped = await city('kind=relations&objectId=building-18', multi(), a()); hidden(scoped, ['building-20', 'PRIVATE-ENDPOINT-' + harness.runId]);
    const json = await city('kind=objects&format=json', multi(), a()); hidden(json, ['building-20', artifacts.passport, 'fileKey', 'recipientIds', harness.people.multi.id]);
    const csv = await city('kind=objects&format=csv', multi(), a(), 200, { text: true }); assert.match(csv, /revision/iu); assert.equal(csv.includes('building-20'), false);
    const revised = { fromId: 'building-18', toId: 'building-19', type: 'serves', label: 'Public current relation ' + harness.runId, source: 'Explicit revised registered link; no geographic inference.', validFrom: today };
    const ownerSaved = await harness.request('/api/city/relations', { body: { action: 'relation.update', id: relation.id, version: relation.version || 1, relation: revised, reason: 'Owner explicitly changes the registered endpoint.' } }); relation = ownerSaved.relation; assert.ok(relation.history.some(entry => entry.toId === 'building-20'));
    const memberSaved = await harness.request('/api/city/relations', { person: multi(), membership: a(), body: { action: 'relation.update', id: relation.id, version: relation.version, relation: { ...revised, label: revised.label + ' clarified' }, reason: 'Scoped editor clarifies the now accessible relation.' } });
    hidden(memberSaved, ['building-20', privateLabel]); assert.equal(Object.hasOwn(memberSaved.relation, 'history'), false);
    hidden(await city('kind=relations&objectId=building-18', multi(), a()), ['building-20', privateLabel]);
  });

  await check('Incident object/document/input/Origin rejections are atomic and do not join memberships', async () => {
    artifacts.hiddenDocument = await harness.upload('building-20', 'hidden-original');
    let current = await incidents(), before = await harness.snapshot();
    await incidentPost({ action: 'register', key: 'bad-scope-' + harness.runId, revision: current.revision, input: incidentInput({ affectedEntityIds: ['building-20'] }) }, multi(), a(), [403, 404]);
    await incidentPost({ action: 'register', key: 'bad-doc-' + harness.runId, revision: current.revision, input: incidentInput({ documentIds: [artifacts.hiddenDocument.id] }) }, multi(), a(), [403, 404]);
    await incidentPost({ action: 'register', key: 'bad-limit-' + harness.runId, revision: current.revision, input: incidentInput({ affectedEntityIds: Array.from({ length: 51 }, (_, index) => 'absent-' + index) }) }, multi(), a(), 422);
    await incidentPost({ action: 'register', key: 'bad-priority-' + harness.runId, revision: current.revision, input: incidentInput({ priority: 'invalid' }) }, multi(), a(), 422);
    await incidentPost({ action: 'register', key: 'resident-write-' + harness.runId, revision: current.revision, input: incidentInput() }, harness.people.resident, artifacts.resident, [403, 404]);
    await incidentPost({ action: 'register', key: 'viewer-write-' + harness.runId, revision: current.revision, input: incidentInput() }, harness.people.viewer, artifacts.viewer, [403, 404]);
    await harness.request('/api/city/incidents', { person: multi(), membership: a(), body: { action: 'register', key: 'bad-origin-' + harness.runId, revision: current.revision, input: incidentInput() }, headers: { Origin: 'https://other.invalid' }, expected: 403 });
    await harness.request('/api/city/incidents', { person: multi(), membership: a(), body: { action: 'register', key: 'bad-size-' + harness.runId, revision: current.revision, input: incidentInput({ description: 'x'.repeat(100000) }) }, expected: [413, 422] });
    assert.deepEqual(await harness.snapshot(), before);
  });
  await check('Concurrent registration and lost-response retry return the authoritative single case and exact saved IDs', async () => {
    const current = await incidents(), command = { action: 'register', key: 'register-' + harness.runId, revision: current.revision, input: incidentInput() };
    const results = await Promise.all([incidentPost(command), incidentPost(command)]); artifacts.incident = results[0].result.incidentId;
    assert.equal(results[1].result.incidentId, artifacts.incident); assert.equal(results.filter(result => result.result.replayed === false).length, 1);
    const before = await harness.snapshot(), replayed = await incidentPost(command); assert.equal(replayed.result.incidentId, artifacts.incident); assert.equal(replayed.result.replayed, true); assert.deepEqual(await harness.snapshot(), before);
    await incidentPost({ ...command, input: { ...command.input, title: 'Changed payload of same durable key' } }, multi(), a(), 409); assert.deepEqual(await harness.snapshot(), before);
    const stored = await incidents('id=' + artifacts.incident); assert.equal(stored.selected.version, 1); assert.equal(stored.selected.history.length, 1); assert.equal(stored.page.total, 1);
    hidden(await incidents('', multi(), b()), [artifacts.incident, command.input.title]);
    hidden(await incidents('', harness.people.resident, artifacts.resident), [artifacts.incident, command.input.title]);
    hidden(await incidents('', harness.people.viewer, artifacts.viewer), [artifacts.incident, command.input.title]);
    hidden(await incidents('id=' + artifacts.incident, multi(), b(), [403, 404]), [artifacts.incident]);
    assert.equal((await city('kind=summary', multi(), a())).summary.activeIncidents, 1);
    assert.equal((await city('kind=summary', multi(), b())).summary.activeIncidents, 0);
    assert.equal((await city('kind=object&objectId=building-19', multi(), b())).item.activeIncidentCount, 0);
    artifacts.registration = { commandCount: 3, incidentId: artifacts.incident, concurrentResults: results.map(result => result.result), retry: replayed.result };
  });
  await check('Exact assignment, independent reviewer, real template and stale-version conflict preserve drafts and history', async () => {
    await incidentAction('assign', { responsibleId: artifacts.executor, reviewerId: artifacts.executor, reason: 'Synthetic forbidden self review.' }, multi(), a(), [403, 422]);
    const current = await incidents('id=' + artifacts.incident), stale = { action: 'update', id: artifacts.incident, version: current.selected.version, revision: current.revision, key: 'stale-update-' + harness.runId, input: { ...incidentInput(), title: 'STALE draft retained by caller' } };
    const assigned = await incidentAction('assign', { responsibleId: artifacts.executor, reviewerId: artifacts.reviewer, reason: 'Synthetic independent responsible and reviewer.' }); assert.equal(assigned.selected.status, 'assigned');
    await incidentPost(stale, multi(), a(), 409); assert.equal((await incidents('id=' + artifacts.incident)).selected.title, current.selected.title);
    const workspace = await harness.get(); await harness.request('/api/house/schema', { body: { catalogVersion: HOUSE_OPERATIONS_CATALOG_VERSION, expectedRevision: workspace.state.revision } });
    const created = await harness.mutate({ action: 'entity.create', entity: { typeId: 'hop_service_plan', name: 'SYNTHETIC incident work template ' + harness.runId, parentId: 'building-18', description: 'Existing current-process service template.', address: '', status: 'active', visibility: 'staff', data: { serviceName: 'Synthetic inspection' }, source: 'Synthetic HTTP fixture.' } }, multi(), a());
    artifacts.template = created.state.entities.find(value => value.name === 'SYNTHETIC incident work template ' + harness.runId).id;
    await incidentAction('start', { reason: 'Wrong responsible attempted start.' }, multi(), a(), 403);
    const started = await incidentAction('start', { reason: 'Responsible starts synthetic incident.' }, harness.people.executor, artifacts.executor); assert.equal(started.selected.status, 'in_progress');
  });
  await check('Idempotent concurrent command creates one real assigned work and one personal assignment event', async () => {
    const current = await incidents('id=' + artifacts.incident), command = { action: 'create-work', id: artifacts.incident, version: current.selected.version, revision: current.revision, key: 'create-work-' + harness.runId,
      templateId: artifacts.template, title: 'SYNTHETIC incident repair ' + harness.runId, description: 'Existing real work report process.', dueDate: day(2), executorId: artifacts.executor, reviewerId: artifacts.reviewer, required: true, reason: 'Explicit command to create a synthetic required work.' };
    const results = await Promise.all([incidentPost(command), incidentPost(command)]); artifacts.work = results[0].result.workId; assert.ok(artifacts.work); assert.equal(results[1].result.workId, artifacts.work); assert.equal(results.filter(result => result.result.replayed === false).length, 1);
    const before = await harness.snapshot(), replayed = await incidentPost(command); assert.equal(replayed.result.workId, artifacts.work); assert.deepEqual(await harness.snapshot(), before);
    await incidentPost({ ...command, title: 'Other payload with same work command key' }, multi(), a(), 409); assert.deepEqual(await harness.snapshot(), before);
    const db = await harness.runtime.getD1Database('DB'), rows = (await db.prepare("SELECT collection,id,payload FROM module_records WHERE workspace_id=? AND collection IN ('works','workEvents','cityIncidentEvents','cityIncidentCommands')").bind(harness.workspace).all()).results;
    assert.equal(rows.filter(row => row.collection === 'works' && row.id === artifacts.work).length, 1);
    assert.equal(rows.filter(row => row.collection === 'workEvents' && JSON.parse(row.payload).workId === artifacts.work && JSON.parse(row.payload).kind === 'assigned').length, 1);
    const executor = await harness.get(harness.people.executor, artifacts.executor); assert.ok(executor.state.works.some(work => work.id === artifacts.work)); assert.ok(executor.meta.workInbox.items.some(notice => notice.workId === artifacts.work && notice.kind === 'assigned'));
    const calendar = await harness.request('/api/calendar?from=' + day(-1) + '&to=' + day(3), { person: harness.people.executor, membership: artifacts.executor }); assert.ok(calendar.calendar.items.some(event => event.sourceId === artifacts.work));
    artifacts.workCommand = { results: results.map(result => result.result), retry: replayed.result, persistedWorkCount: 1, persistedAssignedEventCount: 1 };
  });
  await check('Closing with unfinished required work is rejected without state change; review can return to execution', async () => {
    await incidentAction('review', { reason: 'Synthetic review before work complete.' }, harness.people.executor, artifacts.executor);
    const before = await harness.snapshot(); await incidentAction('close', { reason: 'Cannot close with unfinished work.', confirmation: 'No acceptance has happened.', documentIds: [] }, harness.people.reviewer, artifacts.reviewer, [403, 422]); assert.deepEqual(await harness.snapshot(), before);
    const returned = await incidentAction('return', { reason: 'Finish the existing required assignment first.' }, harness.people.reviewer, artifacts.reviewer); assert.equal(returned.selected.status, 'in_progress');
  });
  await check('Real executor persists report and original, independent reviewer returns, executor corrects and reviewer accepts', async () => {
    let view = await harness.get(harness.people.executor, artifacts.executor), work = item(view, 'works', artifacts.work);
    view = await workAction({ action: 'work.update', id: work.id, version: work.version, status: 'in_progress' }, harness.people.executor, artifacts.executor); work = item(view, 'works', work.id); assert.ok(work.planSnapshot);
    artifacts.workDocument = await harness.upload('building-18', 'incident-report', { person: harness.people.executor, membership: artifacts.executor, workId: work.id });
    work = item(await harness.get(harness.people.executor, artifacts.executor), 'works', work.id);
    artifacts.reportInput = { periodFrom: today, periodTo: today, performedAt: today, summary: 'Synthetic inspection performed.', result: 'First submitted result.', quantity: null, unit: '', documentIds: [artifacts.workDocument.id] };
    view = await workAction({ action: 'work-report.save', workId: work.id, workVersion: work.version, version: 0, report: artifacts.reportInput }, harness.people.executor, artifacts.executor); work = item(view, 'works', work.id); let report = view.state.workReports.find(report => report.workId === work.id); artifacts.report = report.id;
    view = await workAction({ action: 'work-report.submit', id: report.id, version: report.version, workVersion: work.version }, harness.people.executor, artifacts.executor); work = item(view, 'works', work.id); report = item(view, 'workReports', report.id);
    await workAction({ action: 'work-report.review', id: report.id, version: report.version, workVersion: work.version, decision: 'accept', comment: 'Forbidden executor self review.' }, harness.people.executor, artifacts.executor, 403);
    view = await workAction({ action: 'work-report.review', id: report.id, version: report.version, workVersion: work.version, decision: 'return', comment: 'Please correct the synthetic result.' }, harness.people.reviewer, artifacts.reviewer); work = item(view, 'works', work.id); report = item(view, 'workReports', report.id); assert.equal(report.status, 'returned');
    view = await workAction({ action: 'work-report.save', workId: work.id, workVersion: work.version, id: report.id, version: report.version, report: { ...artifacts.reportInput, result: 'Corrected synthetic result.' } }, harness.people.executor, artifacts.executor); work = item(view, 'works', work.id); report = item(view, 'workReports', report.id);
    view = await workAction({ action: 'work-report.submit', id: report.id, version: report.version, workVersion: work.version }, harness.people.executor, artifacts.executor); work = item(view, 'works', work.id); report = item(view, 'workReports', report.id);
    view = await workAction({ action: 'work-report.review', id: report.id, version: report.version, workVersion: work.version, decision: 'accept', comment: 'Independent synthetic acceptance.' }, harness.people.reviewer, artifacts.reviewer); work = item(view, 'works', work.id); report = item(view, 'workReports', report.id);
    assert.equal(work.status, 'completed'); assert.deepEqual(report.rounds.map(round => round.decision), ['return', 'accept']); const ownerFacts = await harness.get(); artifacts.acceptedReport = item(ownerFacts, 'workReports', report.id); artifacts.acceptedWork = item(ownerFacts, 'works', work.id);
    assert.equal((await incidents('id=' + artifacts.incident)).selected.status, 'in_progress'); await harness.download(artifacts.workDocument, harness.people.reviewer, artifacts.reviewer);
  });
  await check('Separate incident review/closure/reopen preserve immutable acceptance and round history', async () => {
    await incidentAction('review', { reason: 'Required work has accepted independent report.' }, harness.people.executor, artifacts.executor);
    let closed = await incidentAction('close', { reason: 'All synthetic required works accepted.', confirmation: 'Reviewer verified the recorded result.', documentIds: [artifacts.workDocument.id] }, harness.people.reviewer, artifacts.reviewer); assert.equal(closed.selected.status, 'closed'); assert.equal(closed.selected.closures.length, 1); assert.equal(closed.selected.closures[0].works[0].workId, artifacts.work);
    const snapshot = structuredClone(closed.selected.closures[0]);
    await incidentAction('reopen', { reason: '' }, multi(), a(), 422);
    const reopened = await incidentAction('reopen', { reason: 'New synthetic observation requires another review.' }); assert.equal(reopened.selected.status, 'assigned'); assert.deepEqual(reopened.selected.closures[0], snapshot);
    const workspace = await harness.get(); assert.deepEqual(item(workspace, 'workReports', artifacts.report), artifacts.acceptedReport); assert.deepEqual(item(workspace, 'works', artifacts.work), artifacts.acceptedWork);
    assert.ok(reopened.selected.history.some(entry => entry.action === 'close')); assert.equal(reopened.selected.history.at(-1).action, 'reopen');
    artifacts.incidentSnapshot = reopened.selected;
    const inbox = await incidents('', harness.people.executor, artifacts.executor), notice = inbox.inbox.items.find(notice => notice.incidentId === artifacts.incident); assert.ok(notice);
    await incidentPost({ action: 'read', id: notice.id, read: true }, harness.people.executor, artifacts.executor);
    const afterRead = await harness.snapshot(); await incidentPost({ action: 'read', id: notice.id, read: true }, harness.people.executor, artifacts.executor); assert.deepEqual(await harness.snapshot(), afterRead); artifacts.readNotice = notice.id;
  });
  await check('Artificial oversized incident response and retry are serialized before CAS with no partial case, history, work or notification', async () => {
    const current = await incidents('id=' + artifacts.incident), beforeFixture = await harness.snapshot(), db = await harness.runtime.getD1Database('DB'), fixturePrefix = 'v023-boundary-' + harness.runId + '-';
    const original = await db.prepare("SELECT payload FROM module_records WHERE workspace_id=? AND collection='cityIncidents' AND id=?").bind(harness.workspace, artifacts.incident).first(); assert.ok(original);
    const inflated = JSON.parse(original.payload); inflated.number = '\u0416'.repeat(30000);
    const count = 200, statements = Array.from({ length: count }, (_, index) => {
      const id = fixturePrefix + index, event = { id, entityId: 'building-18', incidentId: artifacts.incident, version: 1, kind: 'register', recipientIds: [a()], at: new Date().toISOString() };
      return db.prepare('INSERT INTO module_records(workspace_id,collection,id,entity_id,payload) VALUES(?,?,?,?,?)').bind(harness.workspace, 'cityIncidentEvents', id, 'building-18', JSON.stringify(event));
    });
    try {
      // Deliberate persisted-display overflow, not a business-size throughput
      // fixture: the incoming registration command remains completely valid.
      await db.prepare("UPDATE module_records SET payload=? WHERE workspace_id=? AND collection='cityIncidents' AND id=?").bind(JSON.stringify(inflated), harness.workspace, artifacts.incident).run();
      for (let index = 0; index < statements.length; index += 100) await db.batch(statements.slice(index, index + 100));
      const oversized = await harness.snapshot(), command = { action: 'register', key: 'response-boundary-' + harness.runId, revision: current.revision, input: incidentInput({ title: 'Must never be persisted after response overflow' }) };
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await incidentPost(command, multi(), a(), 422); assert.equal(response.code, 'INCIDENT_RESPONSE_LIMIT'); assert.deepEqual(await harness.snapshot(), oversized);
      }
      artifacts.responseBoundary = { artificialPersonalEvents: count, artificiallyInflatedStoredNumberUtf8Bytes: 60000, ordinaryBusinessWorkload: false, repeatedRequests: 2, expectedCode: 'INCIDENT_RESPONSE_LIMIT', revisionUnchanged: true, tablesAndR2Unchanged: true };
    } finally {
      // Remove only exact rows generated by this test, never reset a database.
      await db.prepare("DELETE FROM module_records WHERE workspace_id=? AND collection='cityIncidentEvents' AND substr(id,1,?)=?").bind(harness.workspace, fixturePrefix.length, fixturePrefix).run();
      await db.prepare("UPDATE module_records SET payload=? WHERE workspace_id=? AND collection='cityIncidents' AND id=?").bind(original.payload, harness.workspace, artifacts.incident).run();
    }
    assert.deepEqual(await harness.snapshot(), beforeFixture);
  });
  await check('Workspace relation edit also bounds its actual response before CAS and rejects stale reviewed deletion', async () => {
    const workspace = await harness.get(), relation = workspace.state.relations.find(relation => relation.label === 'Public current relation ' + harness.runId + ' clarified'); assert.ok(relation);
    const db = await harness.runtime.getD1Database('DB'), originals = (await db.prepare('SELECT id,payload FROM entities WHERE workspace_id=? ORDER BY id LIMIT 18').bind(harness.workspace).all()).results; assert.equal(originals.length, 18);
    const beforeFixture = await harness.snapshot();
    const fields = Object.fromEntries(['fromId', 'toId', 'type', 'label', 'source', 'validFrom', 'validTo'].filter(key => Object.hasOwn(relation, key)).map(key => [key, relation[key]]));
    const command = { action: 'relation.update', id: relation.id, version: relation.version, relation: { ...fields, label: fields.label + ' overflow must not persist' }, reason: 'Valid relation command, artificial oversized workspace presentation.' };
    try {
      // D1 refuses a single 16 MB row. Eighteen separately bounded artificial
      // rows exercise the aggregate presentation limit without bypassing D1.
      for (const original of originals) { const inflated = JSON.parse(original.payload); inflated.source = 'x'.repeat(900_000); await db.prepare('UPDATE entities SET payload=? WHERE workspace_id=? AND id=?').bind(JSON.stringify(inflated), harness.workspace, original.id).run(); }
      const oversized = await harness.snapshot();
      for (let attempt = 0; attempt < 2; attempt++) { const rejected = await harness.mutate(command, undefined, undefined, 422); assert.equal(rejected.code, 'RESPONSE_LIMIT'); assert.deepEqual(await harness.snapshot(), oversized); }
      artifacts.workspaceResponseBoundary = { artificialRows: originals.length, artificialStoredSourceBytesPerRow: 900_000, artificialStoredSourceBytes: 16_200_000, ordinaryBusinessWorkload: false, repeatedRequests: 2, expectedCode: 'RESPONSE_LIMIT', revisionHistoryRelationsAndR2Unchanged: true };
    } finally { for (const original of originals) await db.prepare('UPDATE entities SET payload=? WHERE workspace_id=? AND id=?').bind(original.payload, harness.workspace, original.id).run(); }
    assert.deepEqual(await harness.snapshot(), beforeFixture);
    await harness.mutate({ action: 'relation.delete', id: relation.id, version: relation.version - 1 }, undefined, undefined, 409); assert.deepEqual(await harness.snapshot(), beforeFixture);
  });
  await check('Different commands on one revision leave one CAS winner with no partial losing incident or notice', async () => {
    const current = await incidents(), input1 = incidentInput({ title: 'CAS ONE ' + harness.runId }), input2 = incidentInput({ title: 'CAS TWO ' + harness.runId });
    const results = await Promise.all([harness.request('/api/city/incidents', { person: multi(), membership: a(), body: { action: 'register', key: 'cas-one-' + harness.runId, revision: current.revision, input: input1 }, expected: [200, 409], raw: true }), harness.request('/api/city/incidents', { person: multi(), membership: a(), body: { action: 'register', key: 'cas-two-' + harness.runId, revision: current.revision, input: input2 }, expected: [200, 409], raw: true })]);
    assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
    const after = await incidents(), candidates = after.items.filter(record => [input1.title, input2.title].includes(record.title)); assert.equal(candidates.length, 1); assert.equal(after.revision, current.revision + 1); assert.equal(results.find(result => result.status === 200).payload.result.incidentId, candidates[0].id);
    artifacts.cas = { statuses: results.map(result => result.status), winnerId: candidates[0].id, revisionBefore: current.revision, revisionAfter: after.revision };
  });
  await check('Explicit private-request linkage shares no applicant, correspondence or attachment by association', async () => {
    const privateText = 'PRIVATE-CORRESPONDENCE-' + harness.runId;
    const submitted = await harness.mutate({ action: 'request.submit', version: 0, clientSubmissionId: harness.runId, input: { entityId: 'building-18', kind: 'maintenance', title: 'Private applicant report', text: privateText, applicantRelation: 'other', relationBasis: 'Synthetic local correspondence fixture.' } }, multi(), a());
    const source = submitted.state.requests.find(request => request.text === privateText); assert.ok(source);
    const current = await incidents('', harness.people.owner, null), command = { action: 'register', key: 'source-request-' + harness.runId, revision: current.revision, sourceRequestId: source.id, input: incidentInput({ title: 'Explicit synthetic linked case', affectedEntityIds: [] }) };
    const created = await incidentPost(command, harness.people.owner, null), record = created.selected; assert.ok(record); assert.equal(record.sourceRequestId, source.id);
    const executor = await incidents('id=' + record.id, harness.people.executor, artifacts.executor); assert.equal(executor.selected.id, record.id); hidden(executor, [source.id, privateText, 'applicantPrincipalId', harness.people.multi.id]);
    const cancelled = await incidentPost({ action: 'cancel', key: 'cancel-empty-' + harness.runId, revision: executor.revision, id: record.id, version: record.version, reason: 'Synthetic mistaken registration is cancelled with history.' });
    assert.equal(cancelled.selected.status, 'cancelled'); assert.equal(cancelled.selected.history.at(-1).action, 'cancel');
  });
  await check('Valid growing incident history reaches the stored-row boundary before D1 rejects a value; retry changes nothing', async () => {
    const current = await incidents(), description = '\u0416'.repeat(4994), source = '\u0416'.repeat(1500), input = incidentInput({ affectedEntityIds: [], title: 'Valid growing history storage fixture ' + harness.runId, description: description + '000000', source });
    let result = await incidentPost({ action: 'register', key: 'storage-register-' + harness.runId, revision: current.revision, input }), rejected = false, acceptedEdits = 0;
    const id = result.result.incidentId;
    for (let index = 1; index <= 98; index++) {
      const command = { action: 'update', id, version: result.selected.version, revision: result.revision, key: 'storage-edit-' + harness.runId + '-' + index, input: { ...input, description: description + String(index).padStart(6, '0') } };
      const before = await harness.snapshot(), response = await harness.request('/api/city/incidents', { person: multi(), membership: a(), body: command, expected: [200, 422], raw: true });
      if (response.status === 422) {
        assert.equal(response.payload.code, 'INCIDENT_STORAGE_LIMIT'); assert.deepEqual(await harness.snapshot(), before);
        const repeated = await incidentPost(command, multi(), a(), 422); assert.equal(repeated.code, 'INCIDENT_STORAGE_LIMIT'); assert.deepEqual(await harness.snapshot(), before);
        assert.ok(result.selected.version < 100); artifacts.incidentStorageBoundary = { id, acceptedEdits, lastSavedVersion: result.selected.version, rejectedCommandKey: command.key, expectedCode: 'INCIDENT_STORAGE_LIMIT', rejectedAttempts: 2, allTablesAndOriginalsUnchanged: true }; rejected = true; break;
      }
      result = response.payload; acceptedEdits++;
    }
    assert.equal(rejected, true, 'The stored-row cap must reject before the 100-history cap.');
  });
  await runReview1Cases({ harness, artifacts, check, incidentInput });
  await check('Revoked exact membership is refused by all new reads and writes while B remains a separate context', async () => {
    artifacts.expired = await harness.invite('other', 'org-manager', ['building-18', 'building-19']);
    assert.equal((await incidents('id=' + artifacts.incident, harness.people.other, artifacts.expired)).selected.id, artifacts.incident);
    const db = await harness.runtime.getD1Database('DB');
    await db.prepare('UPDATE workspace_members SET valid_from=?,valid_to=?,version=version+1 WHERE workspace_id=? AND id=?').bind('2020-01-01T00:00:00.000Z', '2021-01-01T00:00:00.000Z', harness.workspace, artifacts.expired).run();
    await city('kind=objects', harness.people.other, artifacts.expired, [403, 404]); await incidents('', harness.people.other, artifacts.expired, [403, 404]);
    await incidentPost({ action: 'register', key: 'expired-' + harness.runId, revision: 0, input: incidentInput() }, harness.people.other, artifacts.expired, [403, 404]);
    await harness.download(artifacts.workDocument, harness.people.other, artifacts.expired, [403, 404]);
    // Registration alone does not address a personal notice to its author.
    // Explicitly assign this synthetic case to A before testing its revocation.
    const beforeNoticeFixture = await incidents('', harness.people.owner, null);
    const noticeFixture = await incidentPost({ action: 'register', key: 'notice-revocation-register-' + harness.runId, revision: beforeNoticeFixture.revision, input: incidentInput({ title: 'SYNTHETIC REVIEW1 notice before revocation ' + harness.runId }) }, harness.people.owner, null);
    await incidentPost({ action: 'assign', key: 'notice-revocation-assign-' + harness.runId, revision: noticeFixture.revision, id: noticeFixture.selected.id, version: noticeFixture.selected.version, responsibleId: a(), reviewerId: artifacts.reviewer, reason: 'Synthetic explicit assignment addresses the selected membership before its revocation.' }, harness.people.owner, null);
    const formerInbox = await incidents('', multi(), a()), formerNotice = formerInbox.inbox.items[0]; assert.ok(formerNotice);
    const members = await harness.request('/api/access?kind=members&limit=40'), record = members.items.find(member => member.id === a()); assert.ok(record);
    await harness.request('/api/access', { body: { action: 'member.revoke', id: record.id, expectedVersion: record.version } });
    await city('kind=objects', multi(), a(), [403, 404]); await city('kind=summary', multi(), a(), [403, 404]); await city('kind=objects&format=csv', multi(), a(), [403, 404]);
    await incidents('', multi(), a(), [403, 404]); await incidentPost({ action: 'register', key: 'revoked-' + harness.runId, revision: 0, input: incidentInput() }, multi(), a(), [403, 404]);
    const beforeNotice = await harness.snapshot(); await incidentPost({ action: 'read', id: formerNotice.id, read: true }, multi(), a(), [403, 404]); assert.deepEqual(await harness.snapshot(), beforeNotice);
    hidden(await incidents('', multi(), b()), [artifacts.incident]); hidden(await city('kind=objects', multi(), b()), ['building-18', artifacts.passport]);
  });
  const beforeRestart = await harness.snapshot(), projections = { owner: await city('kind=summary'), b: await city('kind=objects', multi(), b()), incident: (await incidents('id=' + artifacts.incident, harness.people.executor, artifacts.executor)).selected };
  await writeReport(directory, 'checkpoint.json', { artifacts, beforeRestart, projections, fingerprint: harness.artifact });
  await harness.stop(); const stoppedAt = new Date().toISOString(); await harness.start(); phase = 'restart'; artifacts.restart = { stoppedAt, restartedAt: new Date().toISOString() };
  await check('New runtime uses same D1/R2 and preserves authorized city rows, IDs and original bytes', async () => {
    assert.equal(await harness.migrate(), 0); assert.deepEqual(await harness.snapshot(), beforeRestart);
    assert.deepEqual(await city('kind=summary'), projections.owner); await city('kind=objects', multi(), a(), [403, 404]); assert.deepEqual(await city('kind=objects', multi(), b()), projections.b);
    const incident = await incidents('id=' + artifacts.incident, harness.people.executor, artifacts.executor); assert.deepEqual(incident.selected, projections.incident); assert.ok(incident.inbox.items.find(notice => notice.id === artifacts.readNotice)?.readAt);
    assert.deepEqual(item(await harness.get(), 'workReports', artifacts.report), artifacts.acceptedReport); await harness.download(artifacts.workDocument, harness.people.reviewer, artifacts.reviewer);
  });
} catch (error) { failure = error.stack || error.message; console.error(failure); process.exitCode = 1; }
finally { await harness.stop(); }
const report = { command: [process.execPath, ...process.argv.slice(1)], format: 'qala-city-review1-worker-integration-v1', completed: !failure, startedAt, finishedAt: new Date().toISOString(), directory, failure, node: process.version, artifacts, checks, passed: checks.filter(check => check.result === 'PASS').length, failed: checks.filter(check => check.result === 'FAIL').length,
  requests: harness.requests, requestCount: harness.requests.length, environment: 'Real unchanged compiled Worker HTTP in new isolated synthetic persistent D1/R2, selected exact memberships, no outbound traffic or browser.' };
await writeReport(directory, 'summary.json', report); console.log(JSON.stringify({ completed: report.completed, passed: report.passed, failed: report.failed, requestCount: report.requestCount, directory }));
