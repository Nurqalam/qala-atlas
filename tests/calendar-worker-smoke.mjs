#!/usr/bin/env node
// Real compiled application HTTP in a new isolated workerd/D1/R2 runtime. No outbound traffic.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Log, LogLevel, Miniflare } from 'miniflare';
import { HOUSE_OPERATIONS_CATALOG_VERSION } from '../lib/house-operations-catalog.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = 'https://qala-calendar.invalid';
const hash = value => createHash('sha256').update(typeof value === 'string' || value instanceof Uint8Array ? value : JSON.stringify(value)).digest('hex');
const allModules = ['overview', 'technical', 'utilities', 'condition', 'facade', 'finance', 'works', 'documents', 'relations', 'history'];
const startedAt = new Date().toISOString(), runId = randomUUID();
const people = Object.fromEntries(['owner', 'x', 'staffA', 'staffB', 'resident'].map(name => [name, { principalId: `calendar-principal-${name}-${runId}`, email: `calendar-mail-${name}-${runId}@qala.test` }]));
const workspace = 'ws_' + hash(people.owner.principalId).slice(0, 32);
const checks = [], artifacts = {}, phases = { run: 0, restart: 0 };
const httpRequests = [];
let runtime, options, statePath, prefix, artifact, phase = 'run', migrationProof, outcome;

async function filesBelow(directory, relative = '') {
  const result = [];
  for (const entry of await readdir(path.join(directory, relative), { withFileTypes: true })) {
    assert.equal(entry.isSymbolicLink(), false);
    const filename = path.join(relative, entry.name);
    if (entry.isDirectory()) result.push(...await filesBelow(directory, filename));
    else if (entry.isFile()) result.push(filename);
  }
  return result.sort();
}
async function safeOutput(value) {
  const allowed = path.join(root, 'outputs');
  assert.ok(value && path.isAbsolute(value), 'Use an explicit absolute output path.');
  const relative = path.relative(allowed, path.resolve(value));
  assert.ok(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative), 'Outputs must be strictly inside this worktree outputs/.');
  await mkdir(allowed, { recursive: true });
  assert.equal(await realpath(allowed), path.join(await realpath(root), 'outputs'));
  await mkdir(path.dirname(value), { recursive: true });
  assert.equal(await realpath(path.dirname(value)), path.resolve(path.dirname(value)), 'Output parents may not be redirects.');
  return path.resolve(value);
}
async function fingerprint() {
  const directory = path.join(root, 'dist/server'), digest = createHash('sha256');
  const files = await filesBelow(directory);
  for (const name of files) { digest.update(name.split(path.sep).join('/') + '\0'); digest.update(await readFile(path.join(directory, name))); digest.update('\0'); }
  return { entrySha256: hash(await readFile(path.join(directory, 'index.js'))), serverTreeSha256: digest.digest('hex'), serverFiles: files.length };
}
async function check(name, execute) {
  try { await execute(); checks.push({ phase, name, result: 'PASS' }); phases[phase]++; console.log('PASS ' + name); }
  catch (error) { checks.push({ phase, name, result: 'FAIL' }); throw error; }
}
async function request(route, { person = people.owner, membership, body, form, expected = 200, raw = false, binary = false, text = false, own = false, headers = {}, queryContext = false } = {}) {
  assert.ok(route.startsWith('/api/'));
  const url = new URL(route, base), posting = body !== undefined || form !== undefined;
  if (posting) assert.equal(phase, 'run', 'Restart phase is read-only.');
  if (queryContext && !own) { url.searchParams.set('workspaceId', workspace); if (membership) url.searchParams.set('membershipId', membership); }
  const init = { method: posting ? 'POST' : 'GET', redirect: 'error', headers: {
    'oai-authenticated-user-id': person.principalId, 'oai-authenticated-user-email': person.email,
    ...(!own && !queryContext ? { 'x-qala-workspace': workspace, ...(membership ? { 'x-qala-membership-id': membership } : {}) } : {}),
    ...(posting ? { Origin: base, ...(!form ? { 'Content-Type': 'application/json' } : {}) } : {}), ...headers,
  }, ...(posting ? { body: form || JSON.stringify(body) } : {}) };
  const wire = new Request(url, init);
  const response = await runtime.dispatchFetch(url.href, { method: wire.method, headers: wire.headers, redirect: 'error', ...(wire.body ? { body: new Uint8Array(await wire.arrayBuffer()) } : {}) });
  httpRequests.push({ phase, method: wire.method, route: url.pathname, status: response.status });
  assert.match(response.headers.get('cache-control') || '', /no-store/u);
  const expectedStatuses = Array.isArray(expected) ? expected : [expected];
  if (binary && response.status === 200) { assert.ok(expectedStatuses.includes(200)); return new Uint8Array(await response.arrayBuffer()); }
  if (text && response.status === 200) { assert.ok(expectedStatuses.includes(200)); return { text: await response.text(), headers: Object.fromEntries(response.headers), status: response.status }; }
  const payload = await response.json();
  assert.ok(expectedStatuses.includes(response.status), `${route}: HTTP ${response.status}, expected ${expectedStatuses}: ${payload.code || ''} ${payload.error || ''}`);
  return raw ? { status: response.status, payload } : payload;
}
const get = (person, membership, expected = 200) => request('/api/workspace', { person, membership, expected });
const mutate = (body, person = people.owner, membership, expected = 200) => request('/api/workspace', { body, person, membership, expected });
const grant = (organizationId, entityIds, modules = allModules, role = 'manager') => ({ organizationId, entityIds, modules: [...modules], role, validTo: null });
const grantA = () => grant('org-manager', ['building-18', 'building-19']);
const grantB = () => grant('org-lift', ['building-19', 'building-20'], ['overview', 'utilities', 'finance', 'documents', 'works', 'history']);
const invite = (person, nextGrant) => request('/api/access', { body: { action: 'invitation.create', invitation: { email: person.email, ...nextGrant } } });
const accept = (person, invitation, expected = 200) => request('/api/invitations/accept', { person, body: { token: invitation.token }, expected, raw: true, own: true });
const members = async () => (await request('/api/access?kind=members&limit=40')).items;
async function update(member, nextGrant) { return (await request('/api/access', { body: { action: 'member.update', id: member.id, expectedVersion: member.version, grant: nextGrant } })).member; }
function item(payload, collection, id) { const found = (payload.state[collection] || []).find(entry => entry.id === id); assert.ok(found, `Missing ${collection}/${id}`); return found; }
function hidden(payload, ids) { for (const id of ids) assert.equal(JSON.stringify(payload).includes(id), false, `Private identifier leaked: ${id}`); }
async function action(collection, id, body, person = people.owner, membership, expected = 200) {
  const current = item(await get(person, membership), collection, id);
  return mutate({ id, version: current.version, ...body }, person, membership, expected);
}
async function upload(entityId, label, person = people.owner, membership, extension = 'txt', workId) {
  const bytes = extension === 'png' ? Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jz1kAAAAASUVORK5CYII=', 'base64') : new TextEncoder().encode(`QALA v021 isolated original\n${runId}\n${label}\n`), filename = `accounts-${label}-${runId}.${extension}`, form = new FormData();
  form.set('file', new File([bytes], filename, { type: extension === 'png' ? 'image/png' : 'text/plain' })); form.set('entityId', entityId); form.set('visibility', person === people.owner ? 'members' : 'staff');
  if (workId) form.set('workId', workId);
  form.set('title', 'Синтетический оригинал ' + label); form.set('category', 'Проверка'); form.set('dataClass', 'operational'); form.set('source', 'Изолированная проверка v0.21.');
  const result = await request('/api/documents', { form, person, membership, queryContext: true }), document = result.state.documents.find(entry => entry.filename === filename);
  assert.ok(document); assert.equal(document.demo, false);
  return { id: document.id, entityId, filename, size: bytes.length, sha256: hash(bytes) };
}
async function download(person, membership, document, expected = 200) {
  const bytes = await request('/api/documents/' + encodeURIComponent(document.id), { person, membership, expected, binary: true, queryContext: true });
  if (expected === 200) { assert.equal(bytes.length, document.size); assert.equal(hash(bytes), document.sha256); }
}
async function dbSnapshot() {
  const db = await runtime.getD1Database('DB'), tables = {};
  for (const table of ['workspaces', 'object_types', 'entities', 'relations', 'module_records', 'access_grants', 'workspace_members', 'workspace_invitations']) {
    const rows = (await db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()).results;
    tables[table] = { rows: rows.length, sha256: hash(rows) };
  }
  const bucket = await runtime.getR2Bucket('BUCKET'), files = [];
  for (const object of (await bucket.list()).objects) { const stored = await bucket.get(object.key), bytes = new Uint8Array(await stored.arrayBuffer()); files.push({ key: object.key, size: bytes.length, sha256: hash(bytes) }); }
  return { tables, files: files.sort((a, b) => a.key.localeCompare(b.key)) };
}
async function projectionSnapshot() {
  const projections = {};
  for (const [name, person, membership] of [['owner', people.owner], ['xB', people.x, artifacts.b], ['staffA', people.staffA, artifacts.staffA], ['staffB', people.staffB, artifacts.staffB], ['resident', people.resident, artifacts.resident]]) {
    const payload = await get(person, membership), exported = await request('/api/export', { person, membership, queryContext: true });
    assert.deepEqual(exported.state, payload.state);
    projections[name] = { state: hash(payload.state), requests: hash({ permissions: payload.meta.requests.permissions, items: payload.meta.requests.inbox.items }), inbox: hash(payload.meta.workInbox.items), mandateItems: hash(payload.state.mandates || []) };
  }
  return projections;
}
async function applyMigrations(migrations) {
  const db = await runtime.getD1Database('DB');
  await db.prepare('CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)').run();
  let applied = 0;
  for (const migration of migrations) {
    if (await db.prepare('SELECT id FROM d1_migrations WHERE name=?').bind(migration.name).first()) continue;
    await db.batch([...migration.sql.split('--> statement-breakpoint').map(sql => sql.trim()).filter(Boolean).map(sql => db.prepare(sql)), db.prepare('INSERT INTO d1_migrations(name) VALUES (?)').bind(migration.name)]); applied++;
  }
  return applied;
}

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Aqtau', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const day = offset => new Date(Date.parse(today + 'T12:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
const range = (from = day(-30), to = day(60), more = {}) => new URLSearchParams({ from, to, ...more }).toString();
const calendar = (person = people.x, membership, query = range(), expected = 200) => request('/api/calendar?' + query, { person, membership: membership === undefined && person === people.x ? artifacts.a : membership, expected, queryContext: true });
const command = (body, person = people.x, membership = artifacts.a, expected = 200) => request('/api/calendar', { body, person, membership, expected, queryContext: true });
const plan = payload => payload.plans.find(value => value.id === artifacts.plan);
const currentPlan = async () => { const payload = await calendar(people.x, artifacts.a, range(day(-30), day(60), { planId: artifacts.plan })); const found = plan(payload); assert.ok(found); return { payload, found }; };
async function savePlan(input, { id, version = 0, expected = 200, person = people.x, membership = artifacts.a, revision } = {}) {
  const payload = await calendar(person, membership);
  return command({ action: 'save', revision: revision ?? payload.workspace.state.revision, ...(id ? { id } : {}), version, input }, person, membership, expected);
}
async function statusPlan(status, reason = 'Синтетическая проверка жизненного цикла.') {
  const { payload, found } = await currentPlan();
  return command({ action: 'status', id: found.id, version: found.version, revision: payload.workspace.state.revision, status, reason });
}
function planInput(overrides = {}) {
  return { organizationId: 'org-manager', entityId: 'building-19', templateId: artifacts.template, title: 'PRIVATE-PLAN-A-' + runId,
    description: 'Повторяемый пользовательский план для синтетической приёмки.', frequency: 'daily', interval: 1, startDate: today, endDate: day(30), weekdays: [], monthDay: 31,
    executorId: artifacts.staffA, reviewerId: artifacts.staffB, reviewerDeputyId: null, ...overrides };
}
async function noticeSnapshot() {
  const payload = await get(people.staffA, artifacts.staffA);
  return payload.meta.workInbox.items.filter(value => artifacts.generated.includes(value.workId));
}
async function workSqlSnapshot() {
  const db = await runtime.getD1Database('DB');
  const rows = (await db.prepare('SELECT collection,id,payload FROM module_records WHERE workspace_id=? ORDER BY collection,id').bind(workspace).all()).results;
  return rows.filter(row => ['works', 'workEvents', 'inboxReceipts'].includes(row.collection));
}

try {
  const args = process.argv.slice(2); assert.equal(args.length, 4); assert.equal(args[0], '--state'); assert.equal(args[2], '--output-prefix');
  statePath = await safeOutput(args[1]); prefix = await safeOutput(args[3]);
  assert.ok(!prefix.startsWith(statePath + path.sep));
  await mkdir(statePath); // Refuses previous state; never resets an existing database.
  await writeFile(prefix + '-reserved.json', JSON.stringify({ startedAt, runId }), { flag: 'wx', mode: 0o600 });
  const server = path.join(root, 'dist/server'), manifest = JSON.parse(await readFile(path.join(server, 'wrangler.json'), 'utf8'));
  assert.equal(manifest.main, 'index.js'); artifact = await fingerprint();
  const moduleFiles = (await filesBelow(server)).filter(filename => /\.(m?js)$/u.test(filename));
  moduleFiles.splice(moduleFiles.indexOf('index.js'), 1); moduleFiles.unshift('index.js');
  options = { rootPath: root, name: 'qala-calendar-v022-isolated', modulesRoot: server, modules: moduleFiles.map(filename => ({ type: 'ESModule', path: path.join(server, filename) })),
    compatibilityDate: manifest.compatibility_date, compatibilityFlags: manifest.compatibility_flags, host: '127.0.0.1', port: 0, cf: false, log: new Log(LogLevel.ERROR),
    d1Databases: { DB: 'qala-calendar-isolated-db' }, d1Persist: path.join(statePath, 'd1'), r2Buckets: { BUCKET: 'qala-calendar-isolated-files' }, r2Persist: path.join(statePath, 'r2'),
    assets: { directory: path.resolve(server, manifest.assets.directory), binding: manifest.assets.binding, routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true } },
    outboundService: async () => new Response('External traffic disabled.', { status: 502 }) };
  runtime = new Miniflare(options);
  const migrations = [];
  for (const name of (await readdir(path.join(root, 'drizzle'))).filter(name => /^\d+.*\.sql$/u.test(name)).sort()) migrations.push({ name, sql: await readFile(path.join(root, 'drizzle', name), 'utf8') });
  artifact.migrationsSha256 = hash(migrations);
  await check('New isolated D1/R2 applies current migrations once and refuses duplicate application', async () => {
    assert.equal(await applyMigrations(migrations), migrations.length); assert.equal(await applyMigrations(migrations), 0);
    const distinct = new Set();
    for (const person of Object.values(people)) { const payload = await request('/api/workspace', { person, own: true }); assert.equal(payload.meta.isOwner, true); distinct.add(payload.meta.workspaceId); }
    assert.equal(distinct.size, 5); assert.ok(distinct.has(workspace));
    artifacts.legacyDocument = await upload('building-18', 'legacy-v021');
    artifacts.legacyWork = item(await get(), 'works', 'work-roof-18');
    const db = await runtime.getD1Database('DB');
    await db.prepare('INSERT INTO module_records(workspace_id,collection,id,entity_id,payload) VALUES (?,?,?,?,?)').bind(workspace, 'legacyV021Proof', 'legacy-payload', 'building-18', '{ "id":"legacy-payload", "unicode":"Ө Ә", "bytes":[0,1,255] }').run();
    migrationProof = { applied: migrations.length, repeatedApplied: 0, schemaChangedByV022: false };
  });
  await check('Synthetic memberships include A/B for one principal and independent executor/reviewer', async () => {
    for (const [organizationId, entityIds] of [['org-manager', ['building-18', 'building-19']], ['org-lift', ['building-19', 'building-20']]]) await mutate({ action: 'organization.assign', version: 0, assignment: { organizationId, entityIds, modules: allModules, validFrom: '2020-01-01T00:00:00.000Z', validTo: null, source: 'Синтетические полномочия; юридический вывод не заявляется.' } });
    for (const [name, nextGrant, key] of [['x', grantA(), 'a'], ['x', grantB(), 'b'], ['staffA', grantA(), 'staffA'], ['staffA', grantB(), 'staffAOther'], ['staffB', grantB(), 'staffB'], ['resident', grant(null, ['building-19'], ['overview', 'works'], 'resident'), 'resident']]) {
      const invitation = await invite(people[name], nextGrant), accepted = await accept(people[name], invitation); artifacts[key] = accepted.payload.membershipId; assert.ok(artifacts[key]);
    }
    assert.notEqual(artifacts.a, artifacts.b); assert.equal((await members()).length, 6);
    const owner = await get(); await request('/api/house/schema', { body: { catalogVersion: HOUSE_OPERATIONS_CATALOG_VERSION, expectedRevision: owner.state.revision } });
    const created = await mutate({ action: 'entity.create', entity: { typeId: 'hop_service_plan', name: 'Повторяемый шаблон ' + runId, parentId: 'building-19', description: 'Действующий шаблон синтетической работы.', address: '', status: 'active', visibility: 'staff', data: { serviceName: 'Синтетический осмотр' }, source: 'Изолированная приёмка v0.22.' } }, people.x, artifacts.a);
    artifacts.template = created.state.entities.find(value => value.name === 'Повторяемый шаблон ' + runId).id;
  });
  await check('Missing, conflicting and foreign selectors cannot read calendar or export through another membership', async () => {
    const missing = await request('/api/calendar?' + range(), { person: people.x, expected: 409 }); assert.equal(missing.code, 'MEMBERSHIP_REQUIRED');
    await calendar(people.x, artifacts.staffA, range(), [403, 404]);
    await request('/api/calendar?' + range() + '&workspaceId=' + workspace + '&membershipId=' + artifacts.a, { person: people.x, membership: artifacts.b, expected: [400, 403, 422] });
    await request('/api/calendar/export?' + range() + '&format=json', { person: people.x, membership: 'unknown-membership', expected: [403, 404], queryContext: true });
  });
  await check('Real source records provide work, acceptance, request, review, regulatory and mandate dates', async () => {
    const created = await mutate({ action: 'work.create', work: { entityId: 'building-18', serviceId: null, title: 'HIDDEN-HOUSE-WORK-' + runId, description: 'Дата только из источника.', status: 'planned', priority: 'normal', contractorId: 'org-manager', dueDate: today, plannedAmount: null, actualAmount: 0, source: 'Изолированная приёмка.' } });
    artifacts.hiddenWork = created.state.works.find(value => value.title === 'HIDDEN-HOUSE-WORK-' + runId).id;
    await action('works', artifacts.hiddenWork, { action: 'work.assign', responsibility: { executorId: artifacts.staffA, reviewerId: 'owner', reviewerDeputyId: null, reviewDueDate: day(2) }, reason: 'Проверка отдельного срока приёмки.' });
    artifacts.privateText = 'PRIVATE-REQUEST-A-' + runId;
    const submitted = await mutate({ action: 'request.submit', version: 0, clientSubmissionId: randomUUID(), input: { entityId: 'building-19', kind: 'protocol_copy', title: artifacts.privateText, text: artifacts.privateText, applicantRelation: 'owner', relationBasis: 'Синтетическое основание.' } }, people.x, artifacts.a);
    artifacts.requestA = submitted.state.requests.find(value => value.title === artifacts.privateText).id;
    const undated = await mutate({ action: 'request.submit', version: 0, clientSubmissionId: randomUUID(), input: { entityId: 'building-19', kind: 'general', title: 'Без срока ' + runId, text: 'Синтетическое обращение без назначенной контрольной даты.', applicantRelation: 'other', relationBasis: 'Синтетическое основание обращения.' } }, people.x, artifacts.a);
    artifacts.undatedRequest = undated.state.requests.find(value => value.title === 'Без срока ' + runId).id;
    await action('requests', artifacts.requestA, { action: 'request.assign', assigneeId: artifacts.staffA, dueDate: day(3), deadlineBasis: 'Существующая контрольная дата из обращения.', reason: 'Синтетическая обработка.' });
    const a = await get(people.x, artifacts.a), entity = item(a, 'entities', 'building-19');
    const reviewed = await mutate({ action: 'data-review.create', entityVersion: entity.version, input: { entityId: entity.id, section: 'technical', status: 'confirmed', source: 'Синтетическая сверка.', checkedOn: today, nextReviewOn: day(4), note: 'HIDDEN-TECHNICAL-' + runId, documentIds: [] } }, people.x, artifacts.a);
    artifacts.dataReview = reviewed.state.dataReviews.at(-1).id;
    const regulated = await mutate({ action: 'regulatory.create', input: { entityId: 'building-19', ruleId: 'meter-verification', period: '', triggerDate: today, dueDate: day(5), deadlineBasis: 'Документированная дата синтетического прибора.', internalDueDate: day(2), applicabilityBasis: 'Синтетическая проверка без юридического вывода.', details: 'HIDDEN-REGULATORY-' + runId, responsibleOrganizationId: 'org-manager', instructionId: null, workId: null, meetingId: null, remindDays: 3 } }, people.x, artifacts.a);
    artifacts.regulatory = regulated.state.regulatoryCases.at(-1).id;
    const mandateInput = { subjectId: artifacts.a, organizationId: 'org-manager', houseIds: ['building-19'], functionKind: 'representative', basisKind: 'power_of_attorney', basisDetails: 'PRIVATE-MANDATE-A-' + runId, basisDate: today, validFrom: today, validTo: day(12), scope: 'Синтетические сведения.', restrictions: 'Не выдаёт технический доступ.', documentIds: [], multiHouseBasis: '', delegationBasis: '', actingReason: '', actingCouncilBasis: '', parentPowerEndsOn: null };
    const mandated = await mutate({ action: 'mandate.create', version: 0, clientSubmissionId: randomUUID(), input: mandateInput }, people.x, artifacts.a); artifacts.mandateA = mandated.state.mandates.at(-1).id;
    const result = await calendar();
    assert.equal(result.calendar.items.some(value => value.sourceId === artifacts.undatedRequest), false, 'A creation timestamp must never become an invented deadline.');
    for (const kind of ['work', 'acceptance', 'request', 'data-review', 'regulatory', 'mandate']) assert.ok(result.calendar.items.some(value => value.kind === kind), 'Calendar lacks source kind ' + kind);
    for (const row of result.calendar.items) { assert.ok(row.origin); assert.ok(row.date); assert.match(row.url, /workspace/); assert.match(row.url, /membershipId/); }
    const regulatoryRows = result.calendar.items.filter(value => value.sourceId === artifacts.regulatory); assert.ok(regulatoryRows.some(value => value.dateKind === 'normative')); assert.ok(regulatoryRows.some(value => value.dateKind === 'user-plan'));
    await action('requests', artifacts.requestA, { action: 'request.basis.review', decision: 'confirmed', reason: 'Независимая синтетическая проверка.' }, people.staffA, artifacts.staffA);
    await action('requests', artifacts.requestA, { action: 'request.respond', text: 'Синтетический ответ без приложений.', documentIds: [] }, people.staffA, artifacts.staffA);
    const answered = (await calendar()).calendar.items.find(value => value.sourceId === artifacts.requestA); assert.equal(answered.status, 'completed'); assert.equal(answered.date, day(3));
  });
  await check('Range, house, kind, status and search filters apply after scope without hidden counters or exports', async () => {
    const b = await calendar(people.x, artifacts.b), forbidden = [artifacts.hiddenWork, artifacts.requestA, artifacts.dataReview, artifacts.regulatory, artifacts.mandateA, artifacts.privateText];
    hidden(b, forbidden); const searched = await calendar(people.x, artifacts.b, range(day(-30), day(60), { search: artifacts.privateText })); hidden(searched, forbidden); assert.equal(searched.calendar.counts.total, 0); assert.deepEqual(searched.calendar.items, []);
    for (const format of ['json', 'csv']) {
      const exported = await request('/api/calendar/export?' + range() + '&format=' + format, { person: people.x, membership: artifacts.b, queryContext: true, ...(format === 'csv' ? { text: true } : {}) }); hidden(exported, forbidden);
    }
    const filtered = await calendar(people.x, artifacts.a, range(today, today, { entityId: 'building-18', kind: 'work', status: 'today' }));
    assert.ok(filtered.calendar.items.some(value => value.sourceId === artifacts.hiddenWork));
    for (const row of filtered.calendar.items) { assert.equal(row.date, today); assert.equal(row.kind, 'work'); assert.equal(row.status, 'today'); assert.equal(row.houseId, 'building-18'); }
    assert.equal(filtered.calendar.counts.total, filtered.calendar.items.length);
    assert.equal(Object.entries(filtered.calendar.counts).filter(([key]) => key !== 'total').reduce((total, [, count]) => total + count, 0), filtered.calendar.counts.total);
    await calendar(people.x, artifacts.a, range('2020-01-01', '2030-01-01'), [400, 422]);
  });
  await check('Unsaved deterministic previews cover month-end, leap day, week anchors and bounded errors without writes', async () => {
    const before = await dbSnapshot();
    const monthly = await command({ action: 'preview', input: planInput({ frequency: 'monthly', startDate: '2028-01-31', endDate: '2028-04-30' }), from: '2028-01-31', to: '2028-04-30' });
    assert.deepEqual(monthly.result.dates, ['2028-01-31', '2028-02-29', '2028-03-31', '2028-04-30']);
    const nonLeap = await command({ action: 'preview', input: planInput({ frequency: 'monthly', startDate: '2027-01-31', endDate: '2027-03-31' }), from: '2027-01-31', to: '2027-03-31' });
    assert.deepEqual(nonLeap.result.dates, ['2027-01-31', '2027-02-28', '2027-03-31']);
    const weekly = await command({ action: 'preview', input: planInput({ frequency: 'weekly', startDate: '2028-02-28', endDate: '2028-03-06', weekdays: [1, 3] }), from: '2028-02-28', to: '2028-03-06' });
    assert.deepEqual(weekly.result.dates, ['2028-02-28', '2028-03-01', '2028-03-06']);
    await command({ action: 'preview', input: planInput({ startDate: '2026-02-' }), from: today, to: day(4) }, people.x, artifacts.a, [400, 422]);
    assert.deepEqual(await dbSnapshot(), before);
  });
  await check('Plan creation saves a draft, rejects stale revision and same-principal independent participants', async () => {
    await savePlan(planInput({ executorId: artifacts.a, reviewerId: artifacts.b }), { expected: 422 });
    const saved = await savePlan(planInput()); artifacts.plan = saved.plans.find(value => value.title === planInput().title).id;
    assert.equal(saved.savedPlanId, artifacts.plan);
    assert.equal(plan(saved).status, 'draft'); assert.equal(plan(saved).version, 1); assert.equal(plan(saved).history.length, 1);
    await command({ action: 'generate', id: artifacts.plan, version: plan(saved).version, from: today, to: day(2) }, people.x, artifacts.a, [409, 422]);
    await savePlan(planInput({ description: 'Stale revision' }), { id: artifacts.plan, version: 1, revision: saved.workspace.state.revision - 1, expected: 409 });
    hidden(await calendar(people.x, artifacts.b), [artifacts.plan, planInput().title]);
    await command({ action: 'generate', id: artifacts.plan, version: 1, from: today, to: day(2) }, people.x, artifacts.b, [403, 404]);
  });
  await check('True concurrent HTTP generation commits each plan/date, work, event and personal assignment once', async () => {
    const active = await statusPlan('active'); artifacts.activeVersion = plan(active).version;
    await command({ action: 'generate', id: artifacts.plan, version: artifacts.activeVersion, from: today, to: day(94) }, people.x, artifacts.a, [400, 422]);
    const body = { action: 'generate', id: artifacts.plan, version: artifacts.activeVersion, from: today, to: day(2) };
    const responses = await Promise.all([command(body), command(body)]);
    assert.equal(responses.reduce((total, value) => total + value.result.created.length, 0), 3);
    assert.equal(responses.reduce((total, value) => total + value.result.existing.length, 0), 3);
    const current = await calendar(); artifacts.generated = current.occurrences.filter(value => value.planId === artifacts.plan).map(value => value.workId);
    assert.equal(artifacts.generated.length, 3); assert.equal(new Set(artifacts.generated).size, 3);
    const sql = await workSqlSnapshot();
    for (const workId of artifacts.generated) {
      assert.equal(sql.filter(row => row.collection === 'works' && row.id === workId).length, 1);
      assert.equal(sql.filter(row => row.collection === 'workEvents' && JSON.parse(row.payload).workId === workId && JSON.parse(row.payload).kind === 'assigned').length, 1);
    }
    const notices = await noticeSnapshot();
    for (const workId of artifacts.generated) assert.equal(notices.filter(value => value.workId === workId && value.kind === 'assigned').length, 1);
    const before = await dbSnapshot(), repeated = await command(body); assert.equal(repeated.result.created.length, 0); assert.equal(repeated.result.existing.length, 3); assert.deepEqual(await dbSnapshot(), before);
    assert.deepEqual(await noticeSnapshot(), notices);
    artifacts.concurrent = { requests: 2, period: { from: today, to: day(2) }, created: 3, existing: 3, workIds: [...artifacts.generated],
      responses: responses.map(value => ({ created: value.result.created.length, existing: value.result.existing.length })),
      persistedWorkCount: sql.filter(row => row.collection === 'works' && artifacts.generated.includes(row.id)).length,
      persistedAssignedEventCount: sql.filter(row => row.collection === 'workEvents' && artifacts.generated.includes(JSON.parse(row.payload).workId) && JSON.parse(row.payload).kind === 'assigned').length,
      assignedNoticeCount: notices.filter(value => value.kind === 'assigned').length, repeatedCreated: repeated.result.created.length, repeatedExisting: repeated.result.existing.length, repeatedRowsUnchanged: true };
  });
  await check('Generated links and immutable version snapshots survive plan edits; stale edits conflict', async () => {
    const before = await currentPlan(), originals = (await get()).state.works.filter(value => artifacts.generated.includes(value.id));
    const saved = await savePlan(planInput({ description: 'Изменение будущего формирования.', interval: 2 }), { id: artifacts.plan, version: before.found.version });
    assert.ok(plan(saved).version > before.found.version); assert.ok(plan(saved).history.length >= 3);
    await savePlan(planInput({ title: 'Stale edit' }), { id: artifacts.plan, version: before.found.version, expected: 409 });
    assert.deepEqual((await get()).state.works.filter(value => artifacts.generated.includes(value.id)), originals);
    assert.ok(saved.occurrences.filter(value => artifacts.generated.includes(value.workId)).every(value => value.planVersion === artifacts.activeVersion));
    const b = await calendar(people.x, artifacts.b); hidden(b, [artifacts.plan]);
    assert.equal(b.plans.some(value => value.id === artifacts.plan), false);
    assert.equal(b.occurrences.some(value => value.planId === artifacts.plan), false);
    const result = await command({ action: 'generate', id: artifacts.plan, version: plan(saved).version, from: day(3), to: day(6) });
    assert.deepEqual(result.result.dates, [day(4), day(6)]); assert.equal(result.result.created.length, 2);
    assert.ok(result.result.created.every(value => value.planVersion === plan(saved).version));
    const db = await runtime.getD1Database('DB'), stored = (await db.prepare("SELECT payload FROM module_records WHERE workspace_id=? AND collection='planOccurrences'").bind(workspace).all()).results.map(row => JSON.parse(row.payload)).filter(value => value.planId === artifacts.plan);
    assert.equal(stored.length, 5);
    for (const occurrence of stored) {
      const original = artifacts.generated.includes(occurrence.workId);
      assert.equal(occurrence.planVersion, original ? artifacts.activeVersion : plan(saved).version);
      assert.equal(occurrence.snapshot.interval, original ? 1 : 2);
      assert.equal(occurrence.snapshot.description, original ? planInput().description : 'Изменение будущего формирования.');
    }
    artifacts.generated.push(...result.result.created.map(value => value.workId));
  });
  await check('Paused plans stop generation while preserving all existing works and history', async () => {
    const paused = await statusPlan('paused'), before = await dbSnapshot(); assert.equal(plan(paused).status, 'paused');
    await command({ action: 'generate', id: artifacts.plan, version: plan(paused).version, from: day(7), to: day(8) }, people.x, artifacts.a, [409, 422]);
    assert.deepEqual(await dbSnapshot(), before); assert.equal((await get()).state.works.filter(value => artifacts.generated.includes(value.id)).length, 5);
    await statusPlan('active');
  });
  await check('Existing workflow starts generated work, persists original and submits report to independent reviewer', async () => {
    artifacts.work = artifacts.generated[0];
    let result = await action('works', artifacts.work, { action: 'work.update', status: 'in_progress' }, people.staffA, artifacts.staffA);
    let work = item(result, 'works', artifacts.work); assert.ok(work.planSnapshot);
    artifacts.workDocument = await upload(work.entityId, 'generated-report', people.staffA, artifacts.staffA, 'txt', work.id);
    work = item(await get(people.staffA, artifacts.staffA), 'works', work.id);
    artifacts.reportInput = { periodFrom: today, periodTo: today, performedAt: today, summary: 'Проведён синтетический осмотр.', result: 'Материалы готовы для проверки.', quantity: null, unit: '', documentIds: [artifacts.workDocument.id] };
    result = await mutate({ action: 'work-report.save', workId: work.id, workVersion: work.version, version: 0, report: artifacts.reportInput }, people.staffA, artifacts.staffA);
    work = item(result, 'works', work.id); const report = result.state.workReports.find(value => value.workId === work.id); artifacts.report = report.id;
    result = await mutate({ action: 'work-report.submit', id: report.id, version: report.version, workVersion: work.version }, people.staffA, artifacts.staffA);
    assert.equal(item(result, 'works', work.id).status, 'acceptance');
    const reviewer = await get(people.staffB, artifacts.staffB); assert.ok(reviewer.meta.workInbox.items.some(value => value.workId === work.id && value.kind === 'submitted' && value.actionable));
    await download(people.staffB, artifacts.staffB, artifacts.workDocument);
  });
  await check('Return, correction and acceptance preserve both report rounds and update actual calendar source', async () => {
    let view = await get(people.staffB, artifacts.staffB), work = item(view, 'works', artifacts.work), report = item(view, 'workReports', artifacts.report);
    await mutate({ action: 'work-report.review', id: report.id, version: report.version, workVersion: work.version, decision: 'accept', comment: 'Самопроверка исполнителя.' }, people.staffA, artifacts.staffA, 403);
    let result = await mutate({ action: 'work-report.review', id: report.id, version: report.version, workVersion: work.version, decision: 'return', comment: 'Уточните синтетический результат.' }, people.staffB, artifacts.staffB);
    assert.equal(item(result, 'workReports', report.id).status, 'returned');
    view = await get(people.staffA, artifacts.staffA); assert.ok(view.meta.workInbox.items.some(value => value.workId === work.id && value.kind === 'returned'));
    work = item(view, 'works', work.id); report = item(view, 'workReports', report.id);
    result = await mutate({ action: 'work-report.save', workId: work.id, workVersion: work.version, id: report.id, version: report.version, report: { ...artifacts.reportInput, result: 'Синтетический результат уточнён.' } }, people.staffA, artifacts.staffA);
    work = item(result, 'works', work.id); report = item(result, 'workReports', report.id);
    result = await mutate({ action: 'work-report.submit', id: report.id, version: report.version, workVersion: work.version }, people.staffA, artifacts.staffA);
    work = item(result, 'works', work.id); report = item(result, 'workReports', report.id);
    result = await mutate({ action: 'work-report.review', id: report.id, version: report.version, workVersion: work.version, decision: 'accept', comment: 'Независимая синтетическая приёмка.' }, people.staffB, artifacts.staffB);
    assert.equal(item(result, 'works', work.id).status, 'completed'); report = item(result, 'workReports', report.id);
    assert.equal(report.rounds.length, 2); assert.deepEqual(report.rounds.map(value => value.decision), ['return', 'accept']);
    const current = await calendar(); assert.ok(current.calendar.items.some(value => value.sourceId === work.id && value.status === 'completed'));
    assert.equal(plan(current).status, 'active'); assert.equal(current.occurrences.filter(value => value.planId === artifacts.plan).length, 5);
    artifacts.acceptedReport = item(await get(), 'workReports', report.id);
  });
  await check('Personal inbox receipts persist exactly for recipient and cannot be read via neighboring A/B access', async () => {
    const view = await get(people.staffA, artifacts.staffA), notice = view.meta.workInbox.items.find(value => value.workId === artifacts.work && value.kind === 'accepted'); assert.ok(notice); artifacts.acceptedNotice = notice.id;
    await mutate({ action: 'inbox.read', id: notice.id, read: true }, people.x, artifacts.b, 404);
    const result = await mutate({ action: 'inbox.read', id: notice.id, read: true }, people.staffA, artifacts.staffA); assert.ok(result.meta.workInbox.items.find(value => value.id === notice.id).readAt);
    const before = await workSqlSnapshot(); await mutate({ action: 'inbox.read', id: notice.id, read: true }, people.staffA, artifacts.staffA); assert.deepEqual(await workSqlSnapshot(), before);
    hidden(await get(people.x, artifacts.b), [notice.id]);
  });
  await check('Technical access period remains separate from mandate and normative dates; expired exact participant blocks future generation', async () => {
    const a = (await members()).find(value => value.id === artifacts.a); await update(a, { ...grantA(), validTo: day(10) + 'T23:59:59.000Z' });
    const current = await calendar(); assert.ok(current.calendar.items.some(value => value.kind === 'access' && value.dateKind === 'technical-access'));
    const db = await runtime.getD1Database('DB');
    const before = await db.prepare('SELECT * FROM workspace_members WHERE id=?').bind(artifacts.staffA).first();
    await db.prepare('UPDATE workspace_members SET valid_to=? WHERE id=?').bind('2000-01-01T00:00:00.000Z', artifacts.staffA).run();
    await calendar(people.staffA, artifacts.staffAOther);
    const record = plan(await calendar()), snapshot = await workSqlSnapshot();
    await command({ action: 'generate', id: record.id, version: record.version, from: day(7), to: day(8) }, people.x, artifacts.a, [403, 409, 422]);
    assert.deepEqual(await workSqlSnapshot(), snapshot);
    await db.prepare('UPDATE workspace_members SET valid_to=? WHERE id=?').bind(before.valid_to, artifacts.staffA).run();
  });
  await check('Archived plans stop generation without erasing completed, started or planned works', async () => {
    const archived = await statusPlan('archived'), record = plan(archived), before = await dbSnapshot();
    assert.equal(record.status, 'archived'); await command({ action: 'generate', id: record.id, version: record.version, from: day(7), to: day(8) }, people.x, artifacts.a, [409, 422]);
    assert.deepEqual(await dbSnapshot(), before); assert.equal(item(await get(), 'works', artifacts.work).status, 'completed');
    assert.equal(archived.occurrences.filter(value => value.planId === record.id).length, 5);
    await command({ action: 'status', id: record.id, version: record.version, revision: archived.workspace.state.revision, status: 'active', reason: 'Архив не переоткрывается.' }, people.x, artifacts.a, [409, 422]);
  });
  await check('Real saved plans page by 25 with scoped totals, filters and history only for explicitly selected plan', async () => {
    let current = await calendar(); artifacts.pagingPlans = [];
    for (let index = 0; index < 27; index++) {
      const input = planInput({ title: `PAGING-${index}-${runId}`, executorId: null, reviewerId: null });
      current = await command({ action: 'save', revision: current.workspace.state.revision, version: 0, input });
      const created = current.plans.find(value => value.title === input.title); assert.ok(created); artifacts.pagingPlans.push(created.id);
      assert.equal(current.savedPlanId, created.id);
      assert.equal(created.status, 'draft'); assert.equal(created.history.length, 1);
    }
    const first = await calendar(); assert.deepEqual(first.planPage, { offset: 0, limit: 25, total: 28, nextOffset: 25 }); assert.equal(first.plans.length, 25);
    assert.ok(first.plans.every(value => value.history.length === 0 && value.historyTotal >= 1));
    const second = await calendar(people.x, artifacts.a, range(day(-30), day(60), { plansOffset: '25' }));
    assert.deepEqual(second.planPage, { offset: 25, limit: 25, total: 28, nextOffset: null }); assert.equal(second.plans.length, 3);
    assert.equal(new Set([...first.plans, ...second.plans].map(value => value.id)).size, 28); assert.ok(second.plans.every(value => value.history.length === 0));
    const drafts = await calendar(people.x, artifacts.a, range(day(-30), day(60), { planStatus: 'draft' })); assert.equal(drafts.planPage.total, 27); assert.ok(drafts.plans.every(value => value.status === 'draft'));
    const archived = await calendar(people.x, artifacts.a, range(day(-30), day(60), { planStatus: 'archived' })); assert.equal(archived.planPage.total, 1); assert.equal(archived.plans[0].id, artifacts.plan); assert.equal(archived.plans[0].history.length, 0);
    const selected = await currentPlan(); assert.equal(selected.found.history.length, selected.found.historyTotal); assert.ok(selected.found.history.length >= 6);
    assert.ok(selected.payload.plans.filter(value => value.id !== artifacts.plan).every(value => value.history.length === 0));
    const otherHouse = await calendar(people.x, artifacts.a, range(day(-30), day(60), { entityId: 'building-18' })); assert.equal(otherHouse.planPage.total, 0); assert.deepEqual(otherHouse.plans, []);
    const otherOrganization = await calendar(people.x, artifacts.a, range(day(-30), day(60), { organizationId: 'org-lift' })); assert.equal(otherOrganization.planPage.total, 0);
    const b = await calendar(people.x, artifacts.b); assert.equal(b.planPage.total, 0); assert.deepEqual(b.plans, []); hidden(b, [artifacts.plan, ...artifacts.pagingPlans]);
    await calendar(people.x, artifacts.b, range(day(-30), day(60), { planId: artifacts.plan }), [403, 404]);
    await calendar(people.x, artifacts.a, range(day(-30), day(60), { plansOffset: '-1' }), [400, 422]);
    artifacts.paging = { savedDrafts: 27, total: first.planPage.total, pageLimit: first.planPage.limit, first: first.plans.length, second: second.plans.length, selectedHistory: selected.found.history.length, otherMembershipTotal: b.planPage.total };
  });
  await check('Server JSON/CSV export fixes actual authorized period and revision without private storage, recipients or principal IDs', async () => {
    const current = await calendar();
    await request('/api/calendar/export?' + range(today, day(30), { expectedRevision: String(current.workspace.state.revision - 1) }) + '&format=json', { person: people.x, membership: artifacts.a, queryContext: true, expected: 409 });
    const json = await request('/api/calendar/export?' + range(today, day(30)) + '&format=json', { person: people.x, membership: artifacts.a, queryContext: true });
    const serialized = JSON.stringify(json); assert.ok(serialized.includes(today)); assert.ok(serialized.includes(day(30))); assert.match(serialized, /revision/);
    for (const secret of [people.x.principalId, people.staffA.principalId, 'recipientIds', 'fileKey', 'inboxReceipts']) assert.equal(serialized.includes(secret), false, secret);
    const csv = await request('/api/calendar/export?' + range(today, day(30)) + '&format=csv', { person: people.x, membership: artifacts.a, queryContext: true, text: true });
    assert.match(csv.headers['content-type'], /csv/); assert.ok(csv.text.includes(today)); assert.ok(csv.text.includes(day(30))); assert.match(csv.text, /revision/i);
    hidden(await request('/api/calendar/export?' + range() + '&format=json', { person: people.x, membership: artifacts.b, queryContext: true }), [artifacts.plan, artifacts.requestA, artifacts.mandateA]);
  });
  await check('Revoked initiating A is denied for fetch, preview, save, generation and exports; B never substitutes', async () => {
    const a = (await members()).find(value => value.id === artifacts.a), { payload: current } = await currentPlan();
    await request('/api/access', { body: { action: 'member.revoke', id: a.id, expectedVersion: a.version } });
    await calendar(people.x, artifacts.a, range(), [403, 404]);
    for (const body of [{ action: 'preview', input: planInput(), from: today, to: day(2) }, { action: 'save', revision: current.workspace.state.revision, id: artifacts.plan, version: plan(current).version, input: planInput() }, { action: 'generate', id: artifacts.plan, version: plan(current).version, from: day(7), to: day(8) }]) await command(body, people.x, artifacts.a, [403, 404]);
    for (const format of ['json', 'csv']) await request('/api/calendar/export?' + range() + '&format=' + format, { person: people.x, membership: artifacts.a, queryContext: true, expected: [403, 404] });
    hidden(await calendar(people.x, artifacts.b), [artifacts.plan, artifacts.requestA, artifacts.mandateA]);
    assert.deepEqual(item(await get(), 'works', 'work-roof-18'), artifacts.legacyWork); await download(people.owner, undefined, artifacts.legacyDocument);
  });
  const snapshot = await dbSnapshot(), projections = await projectionSnapshot(), ownerCalendar = await calendar(people.owner, undefined), bCalendar = await calendar(people.x, artifacts.b), inbox = await noticeSnapshot();
  await writeFile(prefix + '-checkpoint.json', JSON.stringify({ format: 'qala-calendar-checkpoint-v1', runId, workspace, artifacts, snapshot, projections, ownerCalendar: hash(ownerCalendar), bCalendar: hash(bCalendar), inbox: hash(inbox), artifact }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  await runtime.dispose(); runtime = undefined; const stoppedAt = new Date().toISOString();
  const currentFingerprint = await fingerprint(); for (const [key, value] of Object.entries(currentFingerprint)) assert.equal(value, artifact[key]);
  runtime = new Miniflare(options); const restartedAt = new Date().toISOString(); phase = 'restart';
  await check('New runtime preserves exact D1 rows and R2 originals; migration ledger reapplies zero changes', async () => { assert.equal(await applyMigrations(migrations), 0); assert.deepEqual(await dbSnapshot(), snapshot); });
  await check('New runtime preserves authorized workspace projections, plan snapshots, report rounds and read receipts', async () => {
    assert.deepEqual(await projectionSnapshot(), projections); assert.deepEqual(await noticeSnapshot(), inbox);
    assert.deepEqual(item(await get(), 'workReports', artifacts.report), artifacts.acceptedReport);
    assert.deepEqual(item(await get(), 'works', 'work-roof-18'), artifacts.legacyWork);
    const current = await calendar(people.owner, undefined); assert.deepEqual(current.plans, ownerCalendar.plans); assert.deepEqual(current.occurrences, ownerCalendar.occurrences); assert.deepEqual(current.calendar.items, ownerCalendar.calendar.items);
  });
  await check('New runtime retains exact denial of revoked A, safe B scope and old/new downloadable bytes', async () => {
    await calendar(people.x, artifacts.a, range(), [403, 404]); const current = await calendar(people.x, artifacts.b); hidden(current, [artifacts.plan, artifacts.requestA, artifacts.mandateA]); assert.deepEqual(current.calendar.items, bCalendar.calendar.items);
    await download(people.owner, undefined, artifacts.legacyDocument); await download(people.staffB, artifacts.staffB, artifacts.workDocument); assert.deepEqual(await dbSnapshot(), snapshot);
  });
  outcome = { format: 'qala-calendar-worker-integration-v1', completed: true, startedAt, finishedAt: new Date().toISOString(), node: process.version, platform: process.platform,
    environment: 'Unchanged compiled Worker HTTP in isolated Miniflare/workerd with five synthetic authenticated identities and multiple memberships; persistent new D1/R2; no outbound traffic, browser, real hosted sign-in or main project data.',
    statePath, artifact, migrationProof, phases, checks, httpRequests, httpRequestCount: httpRequests.length, concurrency: artifacts.concurrent, paging: artifacts.paging, restart: { stoppedAt, restartedAt, newRuntimeInstance: true }, snapshot, workspace };
} catch (error) {
  console.error(error.stack || error.message); process.exitCode = 1;
  outcome = { format: 'qala-calendar-worker-integration-v1', completed: false, startedAt, finishedAt: new Date().toISOString(), statePath, artifact, phases, checks, httpRequests, httpRequestCount: httpRequests.length, error: error.message };
} finally {
  if (runtime) await runtime.dispose();
  if (prefix) await writeFile(prefix + '-summary.json', JSON.stringify(outcome, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}
console.log(JSON.stringify({ completed: outcome.completed, phases, passed: checks.filter(entry => entry.result === 'PASS').length, failed: checks.filter(entry => entry.result === 'FAIL').length }));

