#!/usr/bin/env node
// Exact accepted v0.23 REVIEW1 Worker -> v0.24 Worker, new synthetic D1/R2.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Log, LogLevel, Miniflare } from 'miniflare';
import { decodeZip, sha256 } from '../scripts/package-local-project.mjs';
import { fingerprint } from './operations-test-runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const [mode, target] = process.argv.slice(2);
assert.ok(['prepare', 'run'].includes(mode));
assert.ok(target && path.isAbsolute(target));
const relative = path.relative(path.join(root, 'outputs'), target);
assert.ok(relative && /^v024-upgrade-/.test(relative) && !relative.startsWith('..') && !path.isAbsolute(relative));
const directory = path.resolve(target), oldSource = path.join(directory, 'old');
const checks = [], commands = [], artifacts = [], requests = [];
const startedAt = new Date().toISOString();
let runtime, outcome;
async function filesBelow(folder, prefix = '') {
  const files = [];
  for (const entry of await readdir(path.join(folder, prefix), { withFileTypes: true })) {
    const name = path.join(prefix, entry.name);
    assert.equal(entry.isSymbolicLink(), false);
    if (entry.isDirectory()) files.push(...await filesBelow(folder, name)); else if (entry.isFile()) files.push(name);
  }
  return files.sort();
}
async function command(label, args, cwd) {
  const commandStartedAt = new Date().toISOString();
  const child = spawn(process.execPath, args, { cwd, env: { ...process.env, CI: 'true', SITES_RUNTIME_ROOT: path.join(cwd, '.sites-runtime'), WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_CF_FETCH_ENABLED: 'false' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const chunks = []; for (const stream of [child.stdout, child.stderr]) stream.on('data', value => chunks.push(value));
  const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', resolve); });
  const bytes = Buffer.concat(chunks), log = path.join(directory, label + '.log');
  await writeFile(log, bytes, { flag: 'wx' });
  commands.push({ command: [process.execPath, ...args], cwd, exitCode: code, startedAt: commandStartedAt, finishedAt: new Date().toISOString(), log, sha256: sha256(bytes) });
  assert.equal(code, 0, `Inspect ${log}`);
}
async function check(name, execute) {
  try { await execute(); checks.push({ name, result: 'PASS' }); console.log('PASS ' + name); }
  catch (error) { checks.push({ name, result: 'FAIL', error: error.message }); throw error; }
}
async function createRuntime(source) {
  assert.equal(runtime, undefined);
  const server = path.join(source, 'dist/server'), manifest = JSON.parse(await readFile(path.join(server, 'wrangler.json'), 'utf8'));
  const names = (await filesBelow(server)).filter(name => /\.(?:m?js)$/u.test(name)); names.splice(names.indexOf('index.js'), 1); names.unshift('index.js');
  artifacts.push(await fingerprint(source));
  runtime = new Miniflare({ rootPath: source, name: 'qala-city-upgrade', modulesRoot: server, modules: names.map(name => ({ type: 'ESModule', path: path.join(server, name) })),
    compatibilityDate: manifest.compatibility_date, compatibilityFlags: manifest.compatibility_flags, cf: false, host: '127.0.0.1', port: 0, log: new Log(LogLevel.ERROR),
    d1Databases: { DB: 'city-upgrade-isolated' }, d1Persist: path.join(directory, 'state/d1'), r2Buckets: { BUCKET: 'city-upgrade-originals' }, r2Persist: path.join(directory, 'state/r2'),
    assets: { directory: path.resolve(server, manifest.assets.directory), binding: manifest.assets.binding, routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true } },
    outboundService: async () => new Response('External network disabled.', { status: 502 }) });
}
async function stop() { if (runtime) { await runtime.dispose(); runtime = undefined; } }
const runId = randomUUID(), base = 'https://city-upgrade.invalid';
const owner = { id: 'upgrade-owner-' + runId, email: 'upgrade-owner-' + runId + '@qala.test' };
const person = { id: 'upgrade-staff-' + runId, email: 'upgrade-staff-' + runId + '@qala.test' };
let workspace, membership;
async function request(route, { actor = owner, selected, body, form, binary = false, own = false } = {}) {
  const url = new URL(route, base); if (workspace && !own) url.searchParams.set('workspaceId', workspace); if (selected) url.searchParams.set('membershipId', selected);
  const posting = body !== undefined || form;
  const wire = new Request(url, { method: posting ? 'POST' : 'GET', headers: { 'oai-authenticated-user-id': actor.id, 'oai-authenticated-user-email': actor.email,
    ...(posting ? { Origin: base, ...(!form ? { 'Content-Type': 'application/json' } : {}) } : {}) }, ...(posting ? { body: form || JSON.stringify(body) } : {}) });
  const started = performance.now(), response = await runtime.dispatchFetch(url.href, { method: wire.method, headers: wire.headers, ...(wire.body ? { body: new Uint8Array(await wire.arrayBuffer()) } : {}) });
  requests.push({ method: wire.method, route: url.pathname, status: response.status, elapsedToHeadersMs: performance.now() - started });
  assert.equal(response.status, 200, `${route}: ${await response.clone().text()}`);
  return binary ? new Uint8Array(await response.arrayBuffer()) : response.json();
}
async function snapshot() {
  const db = await runtime.getD1Database('DB'), result = {};
  for (const table of ['workspaces', 'object_types', 'entities', 'relations', 'module_records', 'access_grants', 'workspace_members', 'workspace_invitations']) result[table] = (await db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).results;
  return result;
}
function stableProjection(payload) {
  // Runtime-generated meta timestamps are observations, not stored business values.
  const result = structuredClone(payload);
  function clean(value) { if (!value || typeof value !== 'object') return; delete value.generatedAt; for (const nested of Object.values(value)) clean(nested); }
  clean(result.meta);
  return result;
}
function assertLegacyProjection(payload, expected, expectedMembershipVersion) {
  const actual = stableProjection(payload);
  assert.equal(actual.meta.membershipVersion, expectedMembershipVersion);
  assert.deepEqual(actual, expected);
}

try {
  await mkdir(path.join(root, 'outputs'), { recursive: true });
  assert.equal(await realpath(path.dirname(directory)), path.resolve(path.dirname(directory)));
  if (mode === 'prepare') {
    await mkdir(directory);
    await check('Exact accepted v023 REVIEW1 source ZIP is extracted without runtime, secrets or user data', async () => {
      const bytes = await readFile(path.resolve(root, '../handoff-v024/BASELINE-v023-review1-source.zip'));
      assert.equal(sha256(bytes), '42f1255303bb07cba231b84c0d58a84165a772ac41e863e842f58585bcde1591');
      const entries = decodeZip(bytes), baseline = JSON.parse(await readFile(path.resolve(root, '../handoff-v024/BASELINE-v023-review1-manifest.json'), 'utf8'));
      for (const entry of baseline.files) {
        const content = entries.get('QALA_Atlas/' + entry.path) || entries.get(entry.path); assert.ok(content, entry.path); assert.equal(sha256(content), entry.sha256);
        const filename = path.join(oldSource, entry.path); await mkdir(path.dirname(filename), { recursive: true }); await writeFile(filename, content, { flag: 'wx' });
      }
      assert.equal(baseline.files.length, 865);
      await symlink(path.join(root, 'node_modules'), path.join(oldSource, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    });
    await check('Accepted v023 REVIEW1 sources build a separate real production Worker', async () => { await command('baseline-v023-build', ['scripts/run-framework.mjs', 'build'], oldSource); });
  } else {
    await writeFile(path.join(directory, 'run-reserved.json'), JSON.stringify({ startedAt, runId }), { flag: 'wx' });
    await check('Old v023 REVIEW1 Worker initializes a NEW isolated D1 using all unchanged migrations', async () => {
      await createRuntime(oldSource); const db = await runtime.getD1Database('DB');
      for (const name of (await readdir(path.join(oldSource, 'drizzle'))).filter(name => /^\d+.*\.sql$/u.test(name)).sort()) {
        const original = await readFile(path.join(oldSource, 'drizzle', name), 'utf8'); assert.equal(await readFile(path.join(root, 'drizzle', name), 'utf8'), original);
        await db.batch(original.split('--> statement-breakpoint').map(sql => sql.trim()).filter(Boolean).map(sql => db.prepare(sql)));
      }
      const payload = await request('/api/workspace', { own: true }); workspace = payload.meta.workspaceId;
    });
    let workId, documentId, originalBytes, previous, oldProjection, memberProjection, recurringPlanId, recurringWorkIds, oldMembershipVersion;
    await check('v023 saves real work, assignment, personal receipt and R2 original before upgrade', async () => {
      const modules = ['overview', 'technical', 'utilities', 'condition', 'facade', 'finance', 'works', 'documents', 'relations', 'history'];
      await request('/api/workspace', { body: { action: 'organization.assign', version: 0, assignment: { organizationId: 'org-manager', entityIds: ['building-18'], modules, validFrom: '2020-01-01T00:00:00.000Z', validTo: null, source: 'Synthetic upgrade evidence.' } } });
      const invitation = await request('/api/access', { body: { action: 'invitation.create', invitation: { email: person.email, organizationId: 'org-manager', entityIds: ['building-18'], modules, role: 'manager', validTo: null } } });
      membership = (await request('/api/invitations/accept', { actor: person, own: true, body: { token: invitation.token } })).membershipId;
      assert.ok(membership);
      const created = await request('/api/workspace', { body: { action: 'work.create', work: { entityId: 'building-18', title: 'Legacy work saved by accepted v023', description: 'Must retain ID, author, state and history.', status: 'planned', priority: 'normal', contractorId: null, dueDate: '2026-12-02', plannedAmount: null, actualAmount: 0, source: 'Synthetic v023 upgrade proof.' } } });
      const work = created.state.works.find(item => item.title === 'Legacy work saved by accepted v023'); assert.ok(work); workId = work.id;
      const assigned = await request('/api/workspace', { body: { action: 'work.assign', id: work.id, version: work.version, responsibility: { executorId: membership, reviewerId: 'owner', reviewerDeputyId: null, reviewDueDate: '2026-12-03' }, reason: 'Synthetic upgrade assignment.' } });
      assert.ok(assigned.state.works.find(item => item.id === workId).responsibility);
      const inbox = await request('/api/workspace', { actor: person, selected: membership });
      const notice = inbox.meta.workInbox.items.find(item => item.workId === workId && item.kind === 'assigned'); assert.ok(notice);
      await request('/api/workspace', { actor: person, selected: membership, body: { action: 'inbox.read', id: notice.id, read: true } });
      originalBytes = Buffer.from('Exact old v023 original\nӨ Ә\n' + runId);
      const form = new FormData(); form.set('file', new File([originalBytes], 'old-v023.txt', { type: 'text/plain' })); form.set('entityId', 'building-18'); form.set('title', 'v023 old original'); form.set('category', 'Synthetic preservation'); form.set('visibility', 'members'); form.set('dataClass', 'operational'); form.set('source', 'Synthetic upgrade proof.');
      const uploaded = await request('/api/documents', { form }); documentId = uploaded.state.documents.find(item => item.filename === 'old-v023.txt').id;
      assert.equal(sha256(await request('/api/documents/' + documentId, { binary: true })), sha256(originalBytes));
    });
    await check('Accepted v023 Worker creates a real recurring plan and occurrence work before upgrade', async () => {
      const current = await request('/api/workspace');
      await request('/api/house/schema', { body: { catalogVersion: '1.2.0', expectedRevision: current.state.revision } });
      const title = 'SYNTHETIC v023 recurring upgrade template ' + runId;
      const created = await request('/api/workspace', { body: { action: 'entity.create', entity: { typeId: 'hop_service_plan', name: title, parentId: 'building-18', description: 'Synthetic old-runtime recurring fixture.', address: '', status: 'active', visibility: 'staff', data: { serviceName: 'Synthetic recurring inspection' }, source: 'Synthetic upgrade fixture.' } } });
      const templateId = created.state.entities.find(entity => entity.name === title).id;
      const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Oral', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
      const input = { organizationId: 'org-manager', entityId: 'building-18', templateId, title: 'SYNTHETIC old v023 recurring plan', description: 'Old runtime preserved recurring definition.', frequency: 'daily', interval: 1, startDate: date, endDate: null, weekdays: [], monthDay: 1, executorId: membership, reviewerId: 'owner', reviewerDeputyId: null };
      const saved = await request('/api/calendar?from=' + date + '&to=' + date, { body: { action: 'save', revision: created.state.revision, version: 0, input } }); recurringPlanId = saved.savedPlanId; assert.ok(recurringPlanId);
      const plan = saved.plans.find(plan => plan.id === recurringPlanId);
      const active = await request('/api/calendar?from=' + date + '&to=' + date, { body: { action: 'status', id: recurringPlanId, version: plan.version, revision: saved.workspace.state.revision, status: 'active', reason: 'Synthetic activation in the accepted old runtime.' } });
      const generated = await request('/api/calendar?from=' + date + '&to=' + date, { body: { action: 'generate', id: recurringPlanId, version: active.plans.find(plan => plan.id === recurringPlanId).version, from: date, to: date } });
      recurringWorkIds = generated.result.created.map(item => item.workId); assert.equal(recurringWorkIds.length, 1);
      previous = await snapshot(); oldProjection = stableProjection(await request('/api/workspace')); memberProjection = stableProjection(await request('/api/workspace', { actor: person, selected: membership }));
      oldMembershipVersion = previous.workspace_members.find(member => member.id === membership).version;
    });
    await check('New v024 Worker opens the same stopped state without changing any old table row', async () => {
      await stop(); await createRuntime(root); assert.deepEqual(await snapshot(), previous);
      assertLegacyProjection(await request('/api/workspace'), oldProjection, 0);
      assertLegacyProjection(await request('/api/workspace', { actor: person, selected: membership }), memberProjection, oldMembershipVersion);
      assert.deepEqual(await snapshot(), previous);
      assert.equal(sha256(await request('/api/documents/' + documentId, { binary: true })), sha256(originalBytes));
    });
    await check('New city query and calendar read old objects and work without changing saved facts', async () => {
      const city = await request('/api/city?kind=objects&limit=20'); assert.equal(city.revision, oldProjection.state.revision); assert.ok(city.items.some(item => item.id));
      const payload = await request('/api/calendar?from=2026-12-01&to=2026-12-31');
      assert.ok(payload.calendar.items.some(item => item.kind === 'work' && item.sourceId === workId));
      assert.ok(payload.calendar.items.some(item => item.kind === 'acceptance' && item.sourceId === workId));
      assert.ok(payload.plans.some(plan => plan.id === recurringPlanId)); assert.ok(payload.occurrences.some(occurrence => recurringWorkIds.includes(occurrence.workId)));
      assert.equal(payload.calendar.revision, oldProjection.state.revision);
      assert.deepEqual(await snapshot(), previous);
    });
    await check('Another new v024 runtime preserves the old read receipt, member, history and exact original', async () => {
      await stop(); await createRuntime(root); assert.deepEqual(await snapshot(), previous);
      assertLegacyProjection(await request('/api/workspace', { actor: person, selected: membership }), memberProjection, oldMembershipVersion);
      assert.equal(sha256(await request('/api/documents/' + documentId, { binary: true })), sha256(originalBytes));
    });
    let newViewId, newBriefId;
    await check('Upgraded state saves new views and briefs; a legacy full-state write preserves every new module record', async () => {
      const queue = await request('/api/operations/queue', { actor: person, selected: membership });
      assert.ok(queue.items.some(row => row.sourceId === workId));
      const view = await request('/api/operations/views', { actor: person, selected: membership, body: { action: 'save', commandId: 'upgrade-view-' + runId, expectedRevision: queue.revision, name: 'Сохранённый после обновления', filters: { houseId: 'building-18' } } });newViewId = view.result.id;
      const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Oral', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
      const brief = await request('/api/operations/briefs', { actor: person, selected: membership, body: { action: 'draft', commandId: 'upgrade-brief-' + runId, expectedRevision: view.revision, title: 'Сводка после обновления', houseIds: ['building-18'], from: date, to: date } });newBriefId = brief.result.id;
      const db = await runtime.getD1Database('DB'), savedRows = (await db.prepare("SELECT collection,id,payload FROM module_records WHERE workspace_id=? AND collection IN ('operationsViews','operationsBriefs','operationsCommands') ORDER BY collection,id").bind(workspace).all()).results;
      assert.ok(savedRows.length >= 4);
      await request('/api/workspace', { body: { action: 'work.create', work: { entityId: 'building-18', title: 'Synthetic legacy write after upgrade', description: 'Verifies new narrow records survive legacy save.', status: 'planned', priority: 'normal', contractorId: null, dueDate: date, plannedAmount: null, actualAmount: 0, source: 'Synthetic upgrade preservation.' } } });
      assert.deepEqual((await db.prepare("SELECT collection,id,payload FROM module_records WHERE workspace_id=? AND collection IN ('operationsViews','operationsBriefs','operationsCommands') ORDER BY collection,id").bind(workspace).all()).results, savedRows);
      const current = await snapshot();
      for (const table of ['object_types', 'entities', 'relations', 'access_grants', 'workspace_members', 'workspace_invitations']) assert.deepEqual(current[table], previous[table]);
      for (const row of previous.module_records) assert.deepEqual(current.module_records.find(candidate => candidate.workspace_id === row.workspace_id && candidate.collection === row.collection && candidate.id === row.id), row);
    });
    await check('Another destroyed/new runtime preserves upgraded views, briefs, every old record and original hash', async () => {
      const before = await snapshot();await stop();await createRuntime(root);assert.deepEqual(await snapshot(), before);
      assert.ok((await request('/api/operations/views', { actor: person, selected: membership })).items.some(view => view.id === newViewId));
      const brief = await request('/api/operations/briefs?id=' + newBriefId, { actor: person, selected: membership });assert.equal(brief.item.id, newBriefId);
      assert.equal(sha256(await request('/api/documents/' + documentId, { binary: true })), sha256(originalBytes));assert.deepEqual(await snapshot(), before);
    });
    outcome = { oldRowsSha256: sha256(Buffer.from(JSON.stringify(previous))), oldRows: Object.fromEntries(Object.entries(previous).map(([table, rows]) => [table, rows.length])), originalSha256: sha256(originalBytes), workspace, workId, documentId, membership, recurringPlanId, recurringWorkIds, newViewId, newBriefId, legacyProjection: { ownerMembershipVersion: 0, memberMembershipVersion: oldMembershipVersion, everyLegacyProjectionFieldComparedExactly: true } };
  }
  outcome = { ...outcome, completed: true };
} catch (error) { outcome = { completed: false, error: error.stack || error.message }; console.error(outcome.error); process.exitCode = 1; }
finally {
  await stop();
  const report = { command: [process.execPath, ...process.argv.slice(1)], ...outcome, mode, directory, startedAt, finishedAt: new Date().toISOString(), commands, artifacts, passed: checks.filter(item => item.result === 'PASS').length, failed: checks.filter(item => item.result === 'FAIL').length, checks, httpRequests: requests.length, requests, browser: false, syntheticOnly: true, userDataOpened: false, projectionNormalization: 'Only runtime-observation meta.generatedAt timestamps are normalized; every accepted v0.23 projection field including membershipVersion is compared exactly. Old persisted rows and original bytes are compared before new saves; narrow operations records are also checked across a legacy full-state write and another destroyed/new runtime.' };
  await writeFile(path.join(directory, mode + '-summary.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ completed: outcome.completed, mode, directory, passed: report.passed, failed: report.failed }));
}
