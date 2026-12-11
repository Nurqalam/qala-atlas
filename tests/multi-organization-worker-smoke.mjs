#!/usr/bin/env node
// Real compiled application HTTP in a new isolated workerd/D1/R2 runtime. No outbound traffic.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Log, LogLevel, Miniflare } from 'miniflare';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = 'https://qala-multi-organization.invalid';
const hash = value => createHash('sha256').update(typeof value === 'string' || value instanceof Uint8Array ? value : JSON.stringify(value)).digest('hex');
const allModules = ['overview', 'technical', 'utilities', 'condition', 'facade', 'finance', 'works', 'documents', 'relations', 'history'];
const startedAt = new Date().toISOString(), runId = randomUUID();
const people = Object.fromEntries(['owner', 'x', 'staffA', 'staffB', 'resident'].map(name => [name, { principalId: `accounts-qa-${name}-${runId}`, email: `accounts-qa-${name}-${runId}@qala.test` }]));
const workspace = 'ws_' + hash(people.owner.principalId).slice(0, 32);
const checks = [], artifacts = {}, phases = { run: 0, restart: 0 };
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
async function request(route, { person = people.owner, membership, body, form, expected = 200, raw = false, binary = false, own = false, headers = {}, queryContext = false } = {}) {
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
  assert.match(response.headers.get('cache-control') || '', /no-store/u);
  const expectedStatuses = Array.isArray(expected) ? expected : [expected];
  if (binary && response.status === 200) { assert.ok(expectedStatuses.includes(200)); return new Uint8Array(await response.arrayBuffer()); }
  const payload = await response.json();
  assert.ok(expectedStatuses.includes(response.status), `${route}: HTTP ${response.status}, expected ${expectedStatuses}: ${payload.code || ''} ${payload.error || ''}`);
  return raw ? { status: response.status, payload } : payload;
}
const get = (person, membership, expected = 200) => request('/api/workspace', { person, membership, expected });
const mutate = (body, person = people.owner, membership, expected = 200) => request('/api/workspace', { body, person, membership, expected });
const grant = (organizationId, entityIds, modules = allModules, role = 'manager') => ({ organizationId, entityIds, modules: [...modules], role, validTo: null });
const grantA = () => grant('org-manager', ['building-18', 'building-19']);
const grantB = () => grant('org-lift', ['building-19', 'building-20'], ['overview', 'finance', 'documents', 'works', 'history']);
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
async function upload(entityId, label, person = people.owner, membership, extension = 'txt') {
  const bytes = extension === 'png' ? Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jz1kAAAAASUVORK5CYII=', 'base64') : new TextEncoder().encode(`QALA v021 isolated original\n${runId}\n${label}\n`), filename = `accounts-${label}-${runId}.${extension}`, form = new FormData();
  form.set('file', new File([bytes], filename, { type: extension === 'png' ? 'image/png' : 'text/plain' })); form.set('entityId', entityId); form.set('visibility', person === people.owner ? 'members' : 'staff');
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
  options = { rootPath: root, name: 'qala-accounts-v021-isolated', modulesRoot: server, modules: moduleFiles.map(filename => ({ type: 'ESModule', path: path.join(server, filename) })),
    compatibilityDate: manifest.compatibility_date, compatibilityFlags: manifest.compatibility_flags, host: '127.0.0.1', port: 0, cf: false, log: new Log(LogLevel.ERROR),
    d1Databases: { DB: 'qala-accounts-isolated-db' }, d1Persist: path.join(statePath, 'd1'), r2Buckets: { BUCKET: 'qala-accounts-isolated-files' }, r2Persist: path.join(statePath, 'r2'),
    assets: { directory: path.resolve(server, manifest.assets.directory), binding: manifest.assets.binding, routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true } },
    outboundService: async () => new Response('External traffic disabled.', { status: 502 }) };
  runtime = new Miniflare(options);
  const migrations = [];
  for (const name of (await readdir(path.join(root, 'drizzle'))).filter(name => /^\d+.*\.sql$/u.test(name)).sort()) migrations.push({ name, sql: await readFile(path.join(root, 'drizzle', name), 'utf8') });
  artifact.migrationsSha256 = hash(migrations);
  await check('Synthetic v020 database is initialized only in new isolated storage', async () => {
    assert.equal(migrations.length, 3); assert.equal(await applyMigrations(migrations.slice(0, 2)), 2);
    const distinct = new Set();
    for (const person of Object.values(people)) { const payload = await request('/api/workspace', { person, own: true }); assert.equal(payload.meta.isOwner, true); assert.equal(payload.meta.signedIn, true); distinct.add(payload.meta.workspaceId); }
    assert.equal(distinct.size, 5); assert.ok(distinct.has(workspace));
    artifacts.legacyDocument = await upload('building-18', 'legacy-v020');
    const db = await runtime.getD1Database('DB');
    artifacts.legacyId = 'member-legacy-' + runId;
    await db.prepare('INSERT INTO workspace_members (id,workspace_id,principal_id,email,organization_id,role,entity_ids,modules,valid_from,valid_to,revoked_at,version,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(artifacts.legacyId, workspace, people.x.principalId, people.x.email, 'org-manager', 'manager', '["building-18","building-19"]', JSON.stringify(allModules), '2024-02-29T01:02:03.456Z', null, null, 7, people.owner.principalId).run();
    await db.prepare('INSERT INTO module_records(workspace_id,collection,id,entity_id,payload) VALUES (?,?,?,?,?)').bind(workspace, 'legacyV020Proof', 'legacy-payload', 'building-18', '{ "id":"legacy-payload", "unicode":"Ө Ә", "subjectId":' + JSON.stringify(artifacts.legacyId) + ', "bytes":[0,1,255] }').run();
  });
  await check('Explicit v021 migration preserves every existing row, payload and original byte; normal rerun applies zero migrations', async () => {
    const before = await dbSnapshot(); assert.equal(await applyMigrations(migrations), 1); const after = await dbSnapshot(); assert.deepEqual(after, before);
    assert.equal(await applyMigrations(migrations), 0); assert.deepEqual(await dbSnapshot(), before);
    migrationProof = { before, after, repeatedApplied: 0, initialApplied: 1, unchanged: true };
  });
  await check('Two organization assignments and original stable v020 representation survive the upgrade', async () => {
    for (const [organizationId, entityIds] of [['org-manager', ['building-18', 'building-19']], ['org-lift', ['building-19', 'building-20']]]) await mutate({ action: 'organization.assign', version: 0, assignment: { organizationId, entityIds, modules: allModules, validFrom: '2020-01-01T00:00:00.000Z', validTo: null, source: 'Синтетические полномочия; не юридическая проверка.' } });
    const a = (await members()).find(member => member.id === artifacts.legacyId); assert.ok(a); assert.equal(a.version, 7); assert.equal(a.validFrom, '2024-02-29T01:02:03.456Z'); artifacts.a = a.id;
  });
  await check('Wrong email, revoked and expired invitation tokens fail without acceptance', async () => {
    const foreign = await invite(people.x, grantB()); await accept(people.resident, foreign, [403, 422]);
    const revoked = await invite(people.x, grantB()); await request('/api/access', { body: { action: 'invitation.revoke', id: revoked.invitation.id } }); await accept(people.x, revoked, [403, 404, 409, 410, 422]);
    const expired = await invite(people.x, grantB()); const db = await runtime.getD1Database('DB'); await db.prepare('UPDATE workspace_invitations SET expires_at=? WHERE id=?').bind('2000-01-01T00:00:00.000Z', expired.invitation.id).run(); await accept(people.x, expired, [403, 404, 409, 410, 422]);
    const row = await db.prepare('SELECT accepted_at FROM workspace_invitations WHERE id=?').bind(foreign.invitation.id).first(); assert.equal(row.accepted_at, null);
  });
  await check('Two concurrent invitations for one organization create one membership and leave losing token unused', async () => {
    const beforeA = (await members()).find(member => member.id === artifacts.a);
    const invites = await Promise.all([invite(people.x, grantB()), invite(people.x, grantB())]);
    const results = await Promise.all(invites.map(value => accept(people.x, value, [200, 409, 422]))); assert.deepEqual(results.map(value => value.status).sort(), [200, 409]);
    const rows = await members(), own = rows.filter(member => member.email === people.x.email); assert.equal(own.length, 2); artifacts.b = own.find(member => member.organizationId === 'org-lift').id; assert.notEqual(artifacts.a, artifacts.b);
    assert.deepEqual(rows.find(member => member.id === artifacts.a), beforeA);
    const db = await runtime.getD1Database('DB'); const acceptedRows = (await db.prepare('SELECT accepted_at FROM workspace_invitations WHERE id IN (?,?)').bind(...invites.map(value => value.invitation.id)).all()).results; assert.equal(acceptedRows.filter(row => row.accepted_at).length, 1);
    const used = invites[results.findIndex(value => value.status === 200)]; await accept(people.x, used, [403, 409, 410, 422]);
  });
  await check('Independent staff and personal resident memberships are accepted with distinct stable IDs', async () => {
    for (const [name, nextGrant] of [['staffA', grantA()], ['staffB', grantB()], ['resident', grant(null, ['building-19'], ['overview', 'works', 'documents', 'finance'], 'resident')]]) {
      const invitation = await invite(people[name], nextGrant);
      const results = name === 'resident' ? await Promise.all([accept(people[name], invitation, [200, 403, 409]), accept(people[name], invitation, [200, 403, 409])]) : [await accept(people[name], invitation)];
      if (name === 'resident') assert.equal(results.filter(result => result.status === 200).length, 1, 'One token cannot be accepted twice concurrently.');
      const result = results.find(result => result.status === 200); artifacts[name] = result.payload.membershipId; assert.ok(artifacts[name]);
    }
    const rows = await members(); assert.equal(rows.length, 5); assert.equal(new Set(rows.map(member => member.id)).size, 5);
    for (const row of rows) { assert.equal(row.principalId, undefined); assert.equal(row.createdBy, undefined); }
  });
  await check('Missing, unknown, foreign, wrong-workspace and conflicting selectors cannot choose another access', async () => {
    const missing = await get(people.x, undefined, 409); assert.equal(missing.code, 'MEMBERSHIP_REQUIRED');
    for (const id of ['unknown-membership', artifacts.staffA]) await get(people.x, id, [403, 404]);
    await request('/api/workspace', { person: people.x, membership: artifacts.a, own: true, headers: { 'x-qala-membership-id': artifacts.a }, expected: [403, 404] });
    await request('/api/workspace?membershipId=' + artifacts.b, { person: people.x, membership: artifacts.a, expected: [400, 422] });
    await request('/api/workspace?workspaceId=' + 'ws_' + hash(people.staffA.principalId).slice(0, 32), { person: people.x, membership: artifacts.a, expected: [400, 422] });
    await mutate({ action: 'request.submit', version: 0, input: {} }, people.x, undefined, 409);
  });
  await check('Context enumeration returns only own safe choices and a single membership remains compatible', async () => {
    const choices = await request('/api/workspaces', { person: people.x, own: true }); const shared = choices.workspaces.find(entry => entry.id === workspace); assert.ok(shared); assert.equal(shared.contexts.length, 2);
    assert.deepEqual(shared.contexts.map(entry => entry.membershipId).sort(), [artifacts.a, artifacts.b].sort());
    for (const choice of shared.contexts) { assert.equal(choice.principalId, undefined); assert.equal(choice.email, undefined); assert.equal(choice.token, undefined); }
    assert.equal(JSON.stringify(choices).includes(artifacts.staffA), false); assert.equal((await get(people.staffA)).meta.currentParticipantId, artifacts.staffA);
  });
  await check('Concurrent A/B reads share a revision but retain separate houses and section permissions', async () => {
    const [a, b] = await Promise.all([get(people.x, artifacts.a), get(people.x, artifacts.b)]); assert.equal(a.state.revision, b.state.revision);
    assert.equal(a.meta.currentParticipantId, artifacts.a); assert.equal(b.meta.currentParticipantId, artifacts.b);
    assert.ok(a.state.entities.some(entry => entry.id === 'building-18')); assert.equal(b.state.entities.some(entry => entry.id === 'building-18'), false);
    assert.ok(b.state.entities.some(entry => entry.id === 'building-20')); assert.equal(a.state.entities.some(entry => entry.id === 'building-20'), false);
    assert.ok(a.meta.permissions['building-19'].read.includes('technical')); assert.equal(b.meta.permissions['building-19'].read.includes('technical'), false);
  });
  await check('Organization is immutable for an existing representation; second invitation is required', async () => {
    const member = (await members()).find(entry => entry.id === artifacts.a); const before = await dbSnapshot();
    await request('/api/access', { body: { action: 'member.update', id: member.id, expectedVersion: member.version, grant: grantB() }, expected: [409, 422] }); assert.deepEqual(await dbSnapshot(), before);
  });
  await check('Context-bound upload, inline/download and exports never merge private house access', async () => {
    artifacts.docA = await upload('building-18', 'A', people.x, artifacts.a); artifacts.docB = await upload('building-20', 'B', people.x, artifacts.b); artifacts.docShared = await upload('building-19', 'shared');
    await download(people.x, artifacts.a, artifacts.docA); await download(people.x, artifacts.b, artifacts.docB); await download(people.x, artifacts.b, artifacts.docA, 404); await download(people.x, artifacts.a, artifacts.docB, 404);
    const a = await request('/api/export', { person: people.x, membership: artifacts.a, queryContext: true }), b = await request('/api/export', { person: people.x, membership: artifacts.b, queryContext: true }); hidden(a, [artifacts.docB.id]); hidden(b, [artifacts.docA.id]);
    await request('/api/records/' + artifacts.docA.id, { person: people.x, membership: artifacts.b, expected: [403, 404], queryContext: true });
    const exported = await request('/api/records/' + artifacts.docA.id, { person: people.x, membership: artifacts.a, queryContext: true });
    assert.equal(new URL(exported.root.data.downloadUrl, base).searchParams.get('membershipId'), artifacts.a);
    assert.equal(hash(await request(exported.root.data.downloadUrl, { person: people.x, own: true, binary: true })), artifacts.docA.sha256);
  });
  await check('Native image preview and CSV/report links carry query context without a mutable fetch header', async () => {
    artifacts.preview = await upload('building-18', 'preview-A', people.x, artifacts.a, 'png');
    const bytes = await request('/api/documents/' + artifacts.preview.id + '?inline=1', { person: people.x, membership: artifacts.a, binary: true, queryContext: true }); assert.equal(hash(bytes), artifacts.preview.sha256);
    await request('/api/documents/' + artifacts.preview.id + '?inline=1', { person: people.x, membership: artifacts.b, expected: 404, queryContext: true });
    const csv = 'date;description;reference;amount;balance\n2026-11-10;PRIVATE BANK A;QA-021;100.00;100.00\n', form = new FormData();
    form.set('file', new File([csv], 'synthetic-bank-A.csv', { type: 'text/csv' })); form.set('input', JSON.stringify({ entityId: 'building-18', fund: 'current', accountLabel: 'Синтетический счёт А', periodFrom: '2026-11-01', periodTo: '2026-11-30', openingBalanceMinor: 0, closingBalanceMinor: 10000, overlapReason: '' }));
    form.set('mapping', JSON.stringify({ date: 0, description: 1, reference: 2, amount: 3, balance: 4 })); form.set('delimiter', ';'); form.set('source', 'Синтетическая выписка без реальных данных.'); form.set('dataClass', 'operational');
    const imported = await request('/api/bank-statements', { person: people.x, membership: artifacts.a, form, queryContext: true }); artifacts.bank = imported.importedStatementId;
    const statement = imported.state.bankStatements.find(entry => entry.id === artifacts.bank); assert.ok(statement); artifacts.bankOriginal = statement.sourceDocumentId;
    const exported = await request('/api/records/' + artifacts.bank + '?format=csv', { person: people.x, membership: artifacts.a, binary: true, queryContext: true }); assert.ok(new TextDecoder().decode(exported).includes('PRIVATE BANK A'));
    await request('/api/records/' + artifacts.bank + '?format=csv', { person: people.x, membership: artifacts.b, expected: [403, 404], queryContext: true });
    await request('/api/documents/' + artifacts.bankOriginal, { person: people.x, membership: artifacts.b, expected: 404, queryContext: true });
    await request('/api/reports?rootId=building-18&from=2026-11-01&to=2026-11-30&format=csv', { person: people.x, membership: artifacts.a, binary: true, queryContext: true });
    await request('/api/house-financial-report?houseId=building-18&periodKind=month&period=2026-11&format=csv', { person: people.x, membership: artifacts.a, binary: true, queryContext: true });
    await request('/api/house-financial-report?houseId=building-18&periodKind=month&period=2026-11&format=csv', { person: people.x, membership: artifacts.b, expected: [403, 404], queryContext: true });
  });
  await check('Private request and idempotency keys belong to the exact applicant representation', async () => {
    artifacts.submission = randomUUID(); const input = { entityId: 'building-19', kind: 'protocol_copy', title: 'Запрос А', text: 'PRIVATE-A-' + runId, applicantRelation: 'owner', relationBasis: 'Синтетические сведения о связи с помещением.' };
    const body = { action: 'request.submit', version: 0, clientSubmissionId: artifacts.submission, input }, first = await mutate(body, people.x, artifacts.a);
    artifacts.requestA = first.state.requests.find(entry => entry.text === input.text).id; const repeated = await mutate(body, people.x, artifacts.a); assert.equal(repeated.state.revision, first.state.revision);
    hidden(await get(people.x, artifacts.b), [artifacts.requestA, input.text]);
    const other = await mutate(body, people.x, artifacts.b, [200, 409]); hidden(other, [artifacts.requestA]);
    hidden(await request('/api/export', { person: people.x, membership: artifacts.b, queryContext: true }), [artifacts.requestA]);
  });
  await check('Independent handler replies using exact applicant access; notifications and receipts stay in A', async () => {
    await action('requests', artifacts.requestA, { action: 'request.assign', assigneeId: artifacts.staffA, dueDate: new Date(Date.now() + 86400000 * 3).toISOString().slice(0, 10), deadlineBasis: 'Синтетический срок.', reason: 'Независимый обработчик А.' });
    await action('requests', artifacts.requestA, { action: 'request.basis.review', decision: 'confirmed', reason: 'Синтетическая проверка материалов.' }, people.staffA, artifacts.staffA);
    await action('requests', artifacts.requestA, { action: 'request.respond', text: 'Ответ А с доступным оригиналом.', documentIds: [artifacts.docShared.id] }, people.staffA, artifacts.staffA);
    const a = await get(people.x, artifacts.a), notice = a.meta.requests.inbox.items.find(entry => entry.requestId === artifacts.requestA && entry.kind === 'responded'); assert.ok(notice); artifacts.notice = notice.id;
    await mutate({ action: 'request.inbox.read', id: notice.id, read: true }, people.x, artifacts.b, 404);
    const read = await mutate({ action: 'request.inbox.read', id: notice.id, read: true }, people.x, artifacts.a); assert.ok(read.meta.requests.inbox.items.find(entry => entry.id === notice.id).readAt); hidden(await get(people.x, artifacts.b), [artifacts.requestA, notice.id]);
  });
  await check('One human cannot independently check their own request through another organization', async () => {
    await action('requests', artifacts.requestA, { action: 'request.reopen', text: 'Нужна повторная независимая проверка.' }, people.x, artifacts.a);
    const row = item(await get(), 'requests', artifacts.requestA);
    await mutate({ action: 'request.assign', id: row.id, version: row.version, assigneeId: artifacts.b, dueDate: new Date(Date.now() + 86400000 * 3).toISOString().slice(0, 10), deadlineBasis: 'Проверка независимости.', reason: 'Та же личность в Б.' });
    await action('requests', row.id, { action: 'request.basis.review', decision: 'confirmed', reason: 'Самопроверка через Б.' }, people.x, artifacts.b, 403);
    await action('requests', row.id, { action: 'request.assign', assigneeId: artifacts.staffA, dueDate: new Date(Date.now() + 86400000 * 3).toISOString().slice(0, 10), deadlineBasis: 'Независимый срок.', reason: 'Возврат независимому сотруднику А.' });
    await action('requests', row.id, { action: 'request.basis.review', decision: 'confirmed', reason: 'Независимая проверка после переназначения.' }, people.staffA, artifacts.staffA);
  });
  await check('Work team cannot assign one human as executor and independent reviewer through A and B', async () => {
    const today = new Date().toISOString().slice(0, 10), title = 'Независимость исполнителя ' + runId;
    const created = await mutate({ action: 'work.create', work: { entityId: 'building-19', serviceId: null, title, description: 'Синтетическая работа общего дома.', status: 'planned', priority: 'normal', contractorId: 'org-manager', dueDate: today, plannedAmount: null, actualAmount: 0, source: 'Проверка разных представительств одной личности.' } });
    artifacts.work = created.state.works.find(entry => entry.title === title).id;
    const roster = await request('/api/work-team?workId=' + artifacts.work, { queryContext: true });
    for (const id of [artifacts.a, artifacts.b, artifacts.staffA, artifacts.staffB]) assert.ok(roster.participants.some(entry => entry.id === id));
    const responsibility = { executorId: artifacts.a, reviewerId: artifacts.b, reviewerDeputyId: null, reviewDueDate: today };
    await action('works', artifacts.work, { action: 'work.assign', responsibility, reason: 'Попытка двух ролей одной личности.' }, people.owner, undefined, 422);
    const assigned = await action('works', artifacts.work, { action: 'work.assign', responsibility: { ...responsibility, executorId: artifacts.staffA, reviewerId: artifacts.staffB }, reason: 'Разные люди двух организаций.' });
    assert.equal(item(assigned, 'works', artifacts.work).responsibility.executorId, artifacts.staffA);
    const worker = await get(people.staffA, artifacts.staffA); assert.ok(worker.meta.workInbox.items.some(entry => entry.workId === artifacts.work && entry.kind === 'assigned'));
    assert.equal((await get(people.x, artifacts.b)).meta.workInbox.items.some(entry => entry.workId === artifacts.work && entry.kind === 'assigned'), false);
  });
  await check('Mandate subject, immutable history and private backlinks belong only to A', async () => {
    const today = new Date().toISOString().slice(0, 10), input = { subjectId: artifacts.a, organizationId: 'org-manager', houseIds: ['building-19'], functionKind: 'representative', basisKind: 'power_of_attorney', basisDetails: 'PRIVATE-MANDATE-A-' + runId, basisDate: today, validFrom: today, validTo: new Date(Date.now() + 86400000 * 60).toISOString().slice(0, 10), scope: 'Сведения по указанному дому.', restrictions: 'Без выдачи технического доступа.', documentIds: [artifacts.docShared.id], multiHouseBasis: '', delegationBasis: '', actingReason: '', actingCouncilBasis: '', parentPowerEndsOn: null };
    const created = await mutate({ action: 'mandate.create', version: 0, clientSubmissionId: randomUUID(), input }, people.x, artifacts.a); artifacts.mandateA = created.state.mandates.find(entry => entry.basisDetails === input.basisDetails).id;
    await action('mandates', artifacts.mandateA, { action: 'mandate.submit' }, people.x, artifacts.a);
    hidden(await get(people.x, artifacts.b), [artifacts.mandateA, input.basisDetails]);
    const current = item(await get(), 'mandates', artifacts.mandateA); await mutate({ action: 'mandate.review', id: current.id, version: current.version, decision: 'checked', reason: 'Самопроверка через Б.' }, people.x, artifacts.b, [403, 404]);
  });
  await check('Removing A document scope cannot borrow B when validating applicant originals or mandate subject', async () => {
    let a = (await members()).find(entry => entry.id === artifacts.a); a = await update(a, grant('org-manager', ['building-18', 'building-19'], allModules.filter(section => section !== 'documents')));
    await action('requests', artifacts.requestA, { action: 'request.respond', text: 'Нельзя выдать за счёт соседнего доступа.', documentIds: [artifacts.docShared.id] }, people.staffA, artifacts.staffA, [403, 422]);
    await action('mandates', artifacts.mandateA, { action: 'mandate.review', decision: 'checked', reason: 'Нельзя заменить субъекта записью Б.' }, people.owner, undefined, [403, 422]);
    await download(people.x, artifacts.a, artifacts.docShared, 404); await download(people.x, artifacts.b, artifacts.docShared);
    await update(a, grantA());
  });
  await check('House removal blocks old links and stale A operations while B stays operational', async () => {
    let a = (await members()).find(entry => entry.id === artifacts.a); const openForm = item(await get(people.x, artifacts.a), 'requests', artifacts.requestA);
    a = await update(a, grant('org-manager', ['building-18']));
    await download(people.x, artifacts.a, artifacts.docShared, 404); await download(people.x, artifacts.b, artifacts.docShared);
    await mutate({ action: 'request.supplement', id: openForm.id, version: openForm.version, text: 'Старая форма А.' }, people.x, artifacts.a, [403, 404]);
    hidden(await get(people.x, artifacts.a), [artifacts.requestA, artifacts.mandateA]); await update(a, grantA());
  });
  await check('Expiration affects A only and reactivation preserves its original ID and author/date', async () => {
    const db = await runtime.getD1Database('DB'), before = await db.prepare('SELECT * FROM workspace_members WHERE id=?').bind(artifacts.a).first();
    await db.prepare('UPDATE workspace_members SET valid_to=? WHERE id=?').bind('2000-01-01T00:00:00.000Z', artifacts.a).run(); await get(people.x, artifacts.a, [403, 404]); await get(people.x, artifacts.b);
    const invitations = await Promise.all([invite(people.x, grantA()), invite(people.x, grantA())]);
    const results = await Promise.all(invitations.map(invitation => accept(people.x, invitation, [200, 409]))); assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
    const acceptance = (await db.prepare('SELECT accepted_at FROM workspace_invitations WHERE id IN (?,?)').bind(...invitations.map(invitation => invitation.invitation.id)).all()).results; assert.equal(acceptance.filter(row => row.accepted_at).length, 1);
    const after = await db.prepare('SELECT * FROM workspace_members WHERE id=?').bind(artifacts.a).first();
    assert.equal(after.id, before.id); assert.equal(after.created_by, before.created_by); assert.equal(after.valid_from, before.valid_from); assert.ok(after.version > before.version);
  });
  await check('Revoked selected A never falls back to B; owner can return lapsed mandate without restoring A', async () => {
    const a = (await members()).find(entry => entry.id === artifacts.a); await request('/api/access', { body: { action: 'member.revoke', id: a.id, expectedVersion: a.version } });
    await get(people.x, artifacts.a, [403, 404]); await download(people.x, artifacts.a, artifacts.docA, [403, 404]); await get(people.x, artifacts.b);
    await action('mandates', artifacts.mandateA, { action: 'mandate.review', decision: 'checked', reason: 'Отозванный субъект не заменяется Б.' }, people.owner, undefined, [403, 422]);
    const returned = await action('mandates', artifacts.mandateA, { action: 'mandate.review', decision: 'returned', reason: 'Доступ субъекта А отозван; требуется уточнение материалов.' }); assert.equal(item(returned, 'mandates', artifacts.mandateA).status, 'returned');
    hidden(await get(people.x, artifacts.b), [artifacts.requestA, artifacts.mandateA, artifacts.notice]);
  });
  const snapshot = await dbSnapshot(), projections = await projectionSnapshot();
  await writeFile(prefix + '-checkpoint.json', JSON.stringify({ format: 'qala-accounts-checkpoint-v1', runId, workspace, artifacts, snapshot, projections, artifact }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  await runtime.dispose(); runtime = undefined; const stoppedAt = new Date().toISOString();
  const currentFingerprint = await fingerprint(); for (const [key, value] of Object.entries(currentFingerprint)) assert.equal(value, artifact[key]);
  runtime = new Miniflare(options); const restartedAt = new Date().toISOString(); phase = 'restart';
  await check('New runtime reapplies migration ledger without changing any previous value or original', async () => { assert.equal(await applyMigrations(migrations), 0); assert.deepEqual(await dbSnapshot(), snapshot); });
  await check('Membership IDs, exact history, receipts and authorized projections survive new runtime', async () => { assert.deepEqual(await projectionSnapshot(), projections); assert.deepEqual(await dbSnapshot(), snapshot); });
  await check('Revoked A remains denied while B query URLs and exact original bytes remain available', async () => { await get(people.x, artifacts.a, [403, 404]); await download(people.x, artifacts.b, artifacts.docB); await download(people.x, artifacts.b, artifacts.docShared); await download(people.owner, undefined, artifacts.legacyDocument); hidden(await get(people.x, artifacts.b), [artifacts.requestA, artifacts.mandateA]); });
  outcome = { format: 'qala-accounts-worker-integration-v1', completed: true, startedAt, finishedAt: new Date().toISOString(), node: process.version, platform: process.platform, environment: 'Unchanged compiled Worker HTTP in isolated Miniflare/workerd with five synthetic authenticated identities; persistent new D1/R2; no external network or main project data; no real hosted sign-in or browser claim.', statePath, artifact, migrationProof, phases, checks, restart: { stoppedAt, restartedAt, newRuntimeInstance: true }, snapshot, workspace };
} catch (error) {
  console.error(error.stack || error.message); process.exitCode = 1;
  outcome = { format: 'qala-accounts-worker-integration-v1', completed: false, startedAt, finishedAt: new Date().toISOString(), statePath, artifact, phases, checks, error: error.message };
} finally {
  if (runtime) await runtime.dispose();
  if (prefix) await writeFile(prefix + '-summary.json', JSON.stringify(outcome, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}
console.log(JSON.stringify({ completed: outcome.completed, phases, passed: checks.filter(entry => entry.result === 'PASS').length, failed: checks.filter(entry => entry.result === 'FAIL').length }));
