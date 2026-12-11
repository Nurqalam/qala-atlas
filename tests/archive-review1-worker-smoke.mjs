#!/usr/bin/env node
// Actual accepted 0.24 Worker -> stopped archive CLI -> restored 0.25 Worker.
// Synthetic identities use the existing trusted test harness; no auth bypass is added.
import assert from 'node:assert/strict';
import { createReviewTool } from './archive-review1-tool.mjs';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Log, LogLevel, Miniflare } from 'miniflare';
import { decodeZip, sha256 } from '../scripts/package-local-project.mjs';
import { CityRuntime, today, day, filesBelow, fingerprint, item, hidden } from './operations-test-runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const [mode, requested] = process.argv.slice(2);
assert.ok(['prepare', 'run'].includes(mode), 'Use prepare|run ABSOLUTE_NEW_OUTPUT');
assert.ok(requested && path.isAbsolute(requested));
const relative = path.relative(path.join(root, 'outputs'), requested);
assert.match(relative, /^archive-[^\\/]+$/u);
const directory = path.resolve(requested), oldSource = path.join(directory, 'accepted-v024');
const checks = [], commands = [], raw = [], artifacts = [], startedAt = new Date().toISOString();
const restored = path.join(directory, 'restored-v025'), archive = path.join(directory, 'full-instance.qala.zip'), tool = path.join(directory, 't');
let failure, phase = mode, activeCheck = 'setup', serial = 0;
const ids = {}, key = () => 'archive_' + h.runId + '_' + (++serial);

function safeTrace(value) {
  if (Array.isArray(value)) return value.map(safeTrace);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, nested]) => [name, /token/i.test(name) ? '<synthetic token redacted>' : safeTrace(nested)]));
  return value;
}
class ArchiveRuntime extends CityRuntime {
  async start(source = root, instance = oldSource) {
    assert.equal(this.runtime, undefined);
    this.instance = instance;
    const server = path.join(source, 'dist/server'), config = JSON.parse(await readFile(path.join(server, 'wrangler.json'), 'utf8'));
    const names = (await filesBelow(server)).filter(name => /\.(?:m?js)$/u.test(name));
    names.splice(names.indexOf('index.js'), 1); names.unshift('index.js');
    this.artifact = await fingerprint(source); artifacts.push(this.artifact);
    this.runtime = new Miniflare({ rootPath: source, name: 'qala-archive-synthetic', modulesRoot: server,
      modules: names.map(name => ({ type: 'ESModule', path: path.join(server, name) })),
      compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
      cf: false, host: '127.0.0.1', port: 0, log: new Log(LogLevel.ERROR),
      d1Databases: { DB: '00000000-0000-4000-8000-000000000000' }, d1Persist: path.join(instance, '.wrangler/state/v3/d1'),
      r2Buckets: { BUCKET: 'site-creator-r2' }, r2Persist: path.join(instance, '.wrangler/state/v3/r2'),
      assets: { directory: path.resolve(server, config.assets.directory), binding: config.assets.binding, routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true } },
      outboundService: async () => new Response('External network disabled.', { status: 502 }) });
  }
  async request(route, options = {}) {
    const result = await super.request(route, { ...options, raw: true });
    raw.push({ phase, check: activeCheck, route, request: { person: Object.keys(this.people).find(name => this.people[name] === (options.person || this.people.owner)), membership: options.membership || null, body: safeTrace(options.body ?? null), multipart: !!options.form, own: !!options.own }, response: options.binary ? { status: result.status, bytes: result.payload.byteLength, sha256: sha256(result.payload) } : safeTrace(result) });
    return options.raw ? result : result.payload;
  }
}
const h = new ArchiveRuntime(directory, 'archive');
const personal = () => ({ person: h.people.multi, membership: ids.a });
const alternate = () => ({ person: h.people.multi, membership: ids.b });
async function check(name, execute) {
  activeCheck = name;
  try { await execute(); checks.push({ phase, name, result: 'PASS' }); console.log('PASS ' + name); }
  catch (error) { checks.push({ phase, name, result: 'FAIL', error: error.message }); throw error; }
}
async function command(label, args, cwd = root, expected = 0) {
  const at = new Date().toISOString(), started = performance.now();
  const child = spawn(process.execPath, args, { cwd, windowsHide: true, env: { ...process.env, PATH: path.dirname(process.execPath) + path.delimiter + process.env.PATH, CI: 'true', SITES_RUNTIME_ROOT: path.join(cwd, '.sites-runtime'), WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_CF_FETCH_ENABLED: 'false' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const chunks = []; for (const stream of [child.stdout, child.stderr]) stream.on('data', value => chunks.push(value));
  const exitCode = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  const bytes = Buffer.concat(chunks), log = path.join(directory, label + '.log'); await writeFile(log, bytes, { flag: 'wx' });
  const result = { label, command: [process.execPath, ...args], cwd, startedAt: at, finishedAt: new Date().toISOString(), elapsedMs: performance.now() - started, exitCode, log, bytes: bytes.length, sha256: sha256(bytes) }; commands.push(result);
  assert.equal(exitCode, expected, `Inspect ${log}: ${bytes.toString('utf8').slice(-2000)}`);
  return result;
}
async function cli(label, args) { return command(label, ['scripts/local-archive.mjs', ...args, '--log', path.join(directory, label + '-receipt.json')], tool); }
async function exists(filename) { try { await stat(filename); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } }
async function tree(folder) {
  const names = await filesBelow(folder), rows = [];
  for (const name of names) { const bytes = await readFile(path.join(folder, name)); rows.push({ path: name.split(path.sep).join('/'), bytes: bytes.length, sha256: sha256(bytes) }); }
  return { files: rows.length, sha256: sha256(JSON.stringify(rows)), rows };
}
async function snapshot() {
  const db = await h.runtime.getD1Database('DB'), tables = {};
  for (const table of ['workspaces', 'object_types', 'entities', 'relations', 'module_records', 'access_grants', 'workspace_members', 'workspace_invitations', 'd1_migrations']) {
    tables[table] = (await db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).results;
  }
  const bucket = await h.runtime.getR2Bucket('BUCKET'), originals = []; let cursor;
  do { const page = await bucket.list({ limit: 100, ...(cursor ? { cursor } : {}) }); for (const object of page.objects) { const saved = await bucket.get(object.key), bytes = new Uint8Array(await saved.arrayBuffer()); originals.push({ key: object.key, bytes: bytes.length, sha256: sha256(bytes), httpMetadata: saved.httpMetadata, customMetadata: saved.customMetadata }); } cursor = page.truncated ? page.cursor : undefined; } while (cursor);
  return { tables, originals: originals.sort((a, b) => a.key.localeCompare(b.key)) };
}
function stableProjection(payload) {
  const copy = structuredClone(payload);
  function clean(value) { if (!value || typeof value !== 'object') return; delete value.generatedAt; for (const nested of Object.values(value)) clean(nested); }
  clean(copy.meta); return copy;
}
async function withWorkspace(workspace, execute) { const previous = h.workspace; h.workspace = workspace; try { return await execute(); } finally { h.workspace = previous; } }
async function preservedModuleRows() { const db = await h.runtime.getD1Database('DB'); return (await db.prepare("SELECT * FROM module_records WHERE collection IN ('operationsViews','operationsBriefs','operationsCommands') ORDER BY workspace_id,collection,id").all()).results; }
async function downloadAll() {
  await h.download(ids.original, h.people.multi, ids.a); await h.download(ids.bankOriginal, h.people.multi, ids.a);
  await withWorkspace(ids.otherWorkspace, () => h.download(ids.otherOriginal, h.people.other));
}
async function verifyPersonalAndRights() {
  assert.deepEqual(stableProjection(await h.get(h.people.multi, ids.a)), ids.projections.a);
  assert.deepEqual(stableProjection(await h.get(h.people.multi, ids.b)), ids.projections.b);
  const firstViews = await h.request('/api/operations/views', personal());
  assert.deepEqual(firstViews.items, ids.views); hidden(firstViews, [ids.bView]);
  const secondViews = await h.request('/api/operations/views', alternate());
  assert.deepEqual(secondViews.items, ids.bViews); hidden(secondViews, [ids.view, ids.brief]);
  const brief = await h.request('/api/operations/briefs?id=' + ids.brief, personal()); assert.deepEqual(brief.item, ids.fixed);
  assert.equal(brief.item.scopeChanged, false); assert.ok(brief.item.rows.some(row => row.sourceId === ids.plan));
  await h.request('/api/operations/briefs?id=' + ids.brief, { ...alternate(), expected: 404 });
  await h.request('/api/operations/views', { person: h.people.other, membership: ids.a, expected: [403, 404] });
  const foreign = await h.get(h.people.multi, ids.b); hidden(foreign, [ids.work, ids.original.id, ids.bankOriginal.id, ids.statement]);
  await h.download(ids.bankOriginal, h.people.multi, ids.b, [403, 404]);
  await withWorkspace(ids.otherWorkspace, async () => { await h.request('/api/workspace', { ...personal(), expected: [403, 404] }); });
}

try {
  if (mode === 'prepare') {
    await mkdir(path.join(root, 'outputs'), { recursive: true });
    assert.equal(await realpath(path.dirname(directory)), path.resolve(path.dirname(directory))); await mkdir(directory);
    await check('Exact 908-file accepted v024 REVIEW1 source is extracted into a fresh private test copy', async () => {
      const zip = await readFile(path.resolve(root, '../handoff-v025/BASELINE-v024-review1-source.zip'));
      assert.equal(zip.length, 19519398); assert.equal(sha256(zip), 'f56e41fbb0e05b01111096e61722348669ad9e17be04613db471402ec89e304a');
      const baseline = JSON.parse(await readFile(path.resolve(root, '../handoff-v025/BASELINE-v024-review1-manifest.json'), 'utf8')), entries = decodeZip(zip);
      assert.equal(baseline.files.length, 908); assert.equal(baseline.sourceTreeSha256, '6911c2f18ca3ddb6d596ce6da5f9aaa4f13705cc3639a8e368a1f4bc75761a00');
      for (const file of baseline.files) { const bytes = entries.get('QALA_Atlas/' + file.path); assert.ok(bytes, file.path); assert.equal(sha256(bytes), file.sha256); const filename = path.join(oldSource, file.path); await mkdir(path.dirname(filename), { recursive: true }); await writeFile(filename, bytes, { flag: 'wx' }); }
      await symlink(path.join(root, 'node_modules'), path.join(oldSource, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    });
    await check('Exact accepted old source builds a separate real production Worker without changing protected operations-v024', async () => {
      await command('baseline-v024-build', ['scripts/run-framework.mjs', 'build'], oldSource);
      const baseline = JSON.parse(await readFile(path.resolve(root, '../handoff-v025/BASELINE-v024-review1-manifest.json'), 'utf8'));
      for (const file of baseline.files) assert.equal(sha256(await readFile(path.join(oldSource, file.path))), file.sha256, file.path);
    });
  } else {
    await writeFile(path.join(directory, 'run-reserved.json'), JSON.stringify({ startedAt, runId: h.runId }), { flag: 'wx' });
    ids.toolSource = await createReviewTool(tool);
    await check('Accepted 0.24 initializes fresh pinned local-format D1/R2 with multiple separate principal workspaces', async () => {
      await h.start(oldSource, oldSource); await h.migrate(oldSource); await h.initialize(); ids.workspace = h.workspace;
      ids.workspaces = {};
      for (const [name, person] of Object.entries(h.people)) ids.workspaces[name] = (await h.request('/api/workspace', { person, own: true })).meta.workspaceId;
      assert.ok(new Set(Object.values(ids.workspaces)).size >= 7);
      const migrations = {};
      for (const name of (await readdir(path.join(oldSource, 'drizzle'))).filter(name => /^\d+.*\.sql$/u.test(name)).sort()) migrations[name] = sha256(await readFile(path.join(oldSource, 'drizzle', name)));
      await mkdir(path.join(oldSource, '.sites-runtime'), { recursive: true });
      await writeFile(path.join(oldSource, '.sites-runtime/local-migrations.json'), JSON.stringify({ files: migrations, checkedAt: new Date().toISOString() }), { flag: 'wx' });
      await h.assign('org-manager', ['building-18', 'building-19']); await h.assign('org-lift', ['building-19', 'building-20']);
      ids.a = await h.invite('multi', 'org-manager', ['building-18', 'building-19']); ids.b = await h.invite('multi', 'org-lift', ['building-19', 'building-20'], 'manager', ['overview', 'technical']);
      ids.executor = await h.invite('executor', 'org-manager', ['building-18', 'building-19']); ids.reviewer = await h.invite('reviewer', 'org-manager', ['building-18', 'building-19']);
      ids.resident = await h.invite('resident', null, ['building-18'], 'resident', ['overview', 'works', 'documents']);
      ids.otherWorkspace = ids.workspaces.other;
    });
    await check('Real work, independent acceptance, history and event receipt are stored by the old Worker', async () => {
      let p = await h.get(); await h.request('/api/house/schema', { body: { catalogVersion: '1.2.0', expectedRevision: p.state.revision } });
      const serviceName = 'Archive accepted work service ' + h.runId;
      p = await h.mutate({ action: 'entity.create', entity: { typeId: 'hop_service_plan', name: serviceName, parentId: 'building-18', description: 'Synthetic work report service.', address: '', status: 'active', visibility: 'staff', data: { serviceName: 'Synthetic accepted inspection' }, source: 'Synthetic archive work fixture.' } });
      ids.workService = p.state.entities.find(row => row.name === serviceName).id;
      p = await h.mutate({ action: 'work.create', work: { entityId: 'building-18', serviceId: ids.workService, title: 'Archive accepted work ' + h.runId, description: 'Synthetic archive preservation.', status: 'planned', priority: 'normal', contractorId: null, dueDate: today, plannedAmount: null, actualAmount: 0, source: 'Synthetic archive HTTP.' } });
      let w = p.state.works.at(-1); ids.work = w.id;
      await h.mutate({ action: 'work.assign', id: w.id, version: w.version, responsibility: { executorId: ids.executor, reviewerId: ids.reviewer, reviewerDeputyId: null, reviewDueDate: day(2) }, reason: 'Independent synthetic reviewer.' });
      p = await h.get(h.people.executor, ids.executor); const notice = p.meta.workInbox.items.find(row => row.workId === w.id && row.kind === 'assigned'); assert.ok(notice); ids.notice = notice.id;
      await h.mutate({ action: 'inbox.read', id: notice.id, read: true }, h.people.executor, ids.executor);
      w = item(await h.get(h.people.executor, ids.executor), 'works', w.id);
      p = await h.mutate({ action: 'work.update', id: w.id, version: w.version, status: 'in_progress' }, h.people.executor, ids.executor); w = item(p, 'works', w.id);
      p = await h.mutate({ action: 'work-report.save', workId: w.id, workVersion: w.version, version: 0, report: { periodFrom: today, periodTo: today, performedAt: today, summary: 'Synthetic performed work.', result: 'Verified before archive.', quantity: null, unit: '', documentIds: [] } }, h.people.executor, ids.executor); w = item(p, 'works', w.id); let report = p.state.workReports.find(row => row.workId === w.id);
      p = await h.mutate({ action: 'work-report.submit', id: report.id, version: report.version, workVersion: w.version }, h.people.executor, ids.executor); w = item(p, 'works', w.id); report = item(p, 'workReports', report.id);
      p = await h.mutate({ action: 'work-report.review', id: report.id, version: report.version, workVersion: w.version, decision: 'accept', comment: 'Independent synthetic acceptance.' }, h.people.reviewer, ids.reviewer);
      assert.equal(item(p, 'works', w.id).status, 'completed'); ids.report = report.id;
      ids.original = await h.upload('building-18', 'archive-original');
    });
    await check('Bank original, ledger and immutable reconciliation history are real API records', async () => {
      const csv = Buffer.from('date;description;reference;amount;balance\r\n' + today + ';Synthetic income;' + h.runId + ';+123,45;123,45\r\n');
      const form = new FormData(); form.set('file', new File([csv], 'archive-bank.csv', { type: 'text/csv' }));
      form.set('input', JSON.stringify({ entityId: 'building-18', fund: 'current', accountLabel: 'Synthetic archive account', periodFrom: today, periodTo: today, openingBalanceMinor: 0, closingBalanceMinor: 12345, overlapReason: '' }));
      form.set('mapping', JSON.stringify({ date: 0, description: 1, reference: 2, amount: 3, balance: 4 })); form.set('delimiter', ';'); form.set('source', 'Synthetic local archive original.'); form.set('dataClass', 'operational');
      let p = await h.request('/api/bank-statements', { form }); let statement = p.state.bankStatements.find(row => row.id === p.importedStatementId); assert.ok(statement); ids.statement = statement.id;
      const document = item(p, 'documents', statement.sourceDocumentId); ids.bankOriginal = { id: document.id, bytes: csv.length, sha256: sha256(csv) };
      p = await h.mutate({ action: 'bank-statement.create-entry', id: statement.id, version: statement.version, lineId: statement.lines[0].id, entry: { entityId: 'building-18', fund: 'current', kind: 'income', amount: 123.45, date: today, title: 'Synthetic archive ledger income', workId: null, commitmentId: null, source: 'Synthetic matching archive evidence.' }, reason: 'Synthetic exact matching.' });
      statement = item(p, 'bankStatements', statement.id);
      p = await h.mutate({ action: 'bank-statement.close', id: statement.id, version: statement.version, workspaceRevision: p.state.revision, acceptDifferences: false, reason: 'Synthetic reconciliation before backup.' });
      assert.equal(item(p, 'bankStatements', statement.id).status, 'closed'); assert.ok(p.state.bankReconciliationEvents.some(event => event.statementId === statement.id && event.snapshot));
    });
    await check('Recurring source, incident and correspondence support a personal fixed historical brief', async () => {
      let p = await h.get(); await h.request('/api/house/schema', { body: { catalogVersion: '1.2.0', expectedRevision: p.state.revision } });
      const label = 'Archive recurring template ' + h.runId;
      p = await h.mutate({ action: 'entity.create', entity: { typeId: 'hop_service_plan', name: label, parentId: 'building-19', description: 'Synthetic archive source.', address: '', status: 'active', visibility: 'staff', data: { serviceName: 'Synthetic recurring inspection' }, source: 'Synthetic archive HTTP.' } }); ids.template = p.state.entities.find(row => row.name === label).id;
      const planInput = { organizationId: 'org-manager', entityId: 'building-19', templateId: ids.template, title: 'Archive historical recurring plan ' + h.runId, description: 'Snapshot survives paused current action.', frequency: 'daily', interval: 1, startDate: today, endDate: day(4), weekdays: [], monthDay: 1, executorId: ids.executor, reviewerId: ids.reviewer, reviewerDeputyId: null };
      let calendar = await h.request('/api/calendar?from=' + today + '&to=' + day(10), { body: { action: 'save', revision: p.state.revision, version: 0, input: planInput } }); ids.plan = calendar.savedPlanId;
      let plan = calendar.plans.find(row => row.id === ids.plan); calendar = await h.request('/api/calendar?from=' + today + '&to=' + day(10), { body: { action: 'status', id: plan.id, version: plan.version, revision: calendar.workspace.state.revision, status: 'active', reason: 'Synthetic plan activation.' } });
      const generated = await h.request('/api/calendar?from=' + today + '&to=' + day(10), { body: { action: 'generate', id: plan.id, version: calendar.plans.find(row => row.id === plan.id).version, from: today, to: today } }); ids.generatedWork = generated.result.created[0].workId;
      p = await h.mutate({ action: 'request.submit', version: 0, clientSubmissionId: randomUUID(), input: { entityId: 'building-18', kind: 'general', title: 'Archive unresolved correspondence ' + h.runId, text: 'Synthetic private request remains unresolved.', applicantRelation: 'other', relationBasis: 'Synthetic local test participation.' } }, h.people.resident, ids.resident); ids.request = p.state.requests.at(-1).id;
      const incident = await h.request('/api/city/incidents', { ...personal(), body: { action: 'register', key: key(), revision: (await h.get(h.people.multi, ids.a)).state.revision, input: { organizationId: 'org-manager', entityId: 'building-18', affectedEntityIds: ['building-19'], category: 'Synthetic archive', priority: 'normal', title: 'Archive incident ' + h.runId, description: 'Synthetic multi-house preserved links.', discoveredAt: new Date().toISOString(), dueDate: day(2), source: 'Isolated archive fixture.', documentIds: [ids.original.id] } } }); ids.incident = incident.result.incidentId;
      const alternateViews = await h.request('/api/operations/views', alternate());
      const alternateSaved = await h.request('/api/operations/views', { ...alternate(), body: { action: 'save', commandId: key(), expectedRevision: alternateViews.revision, name: 'Личный вид другого представительства', filters: { houseId: 'building-20' } } });
      ids.bView = alternateSaved.result.id; ids.bViews = alternateSaved.items;
      const currentViews = await h.request('/api/operations/views', personal());
      const view = await h.request('/api/operations/views', { ...personal(), body: { action: 'save', commandId: key(), expectedRevision: currentViews.revision, name: 'Архивируемый личный вид', filters: { houseId: 'building-19', kind: 'calendar' } } }); ids.view = view.result.id;
      const current = await h.request('/api/operations/briefs', personal()); let saved = await h.request('/api/operations/briefs', { ...personal(), body: { action: 'draft', commandId: key(), expectedRevision: current.revision, title: 'Зафиксированная сводка архива ' + h.runId, houseIds: ['building-18', 'building-19'], from: day(-2), to: day(10) } }); ids.brief = saved.item.id;
      assert.ok(saved.item.rows.some(row => row.sourceId === ids.plan));
      saved = await h.request('/api/operations/briefs', { ...personal(), body: { action: 'publish', commandId: key(), expectedRevision: saved.revision, id: saved.item.id, version: saved.item.version } }); assert.equal(saved.item.status, 'fixed');
      calendar = await h.request('/api/calendar?from=' + today + '&to=' + day(10)); plan = calendar.plans.find(row => row.id === ids.plan);
      await h.request('/api/calendar?from=' + today + '&to=' + day(10), { body: { action: 'status', id: plan.id, version: plan.version, revision: calendar.workspace.state.revision, status: 'paused', reason: 'Ordinary lifecycle before archive; historical source remains authorized.' } });
      ids.fixed = (await h.request('/api/operations/briefs?id=' + ids.brief, personal())).item; assert.equal(ids.fixed.scopeChanged, false); assert.ok(ids.fixed.rows.some(row => row.sourceId === ids.plan));
      ids.views = (await h.request('/api/operations/views', personal())).items;
    });
    await check('A second workspace has its own actual original and finance; extra R2 metadata is retained explicitly', async () => {
      await withWorkspace(ids.otherWorkspace, async () => {
        ids.otherOriginal = await h.upload('building-20', 'archive-other-workspace', { person: h.people.other });
        await h.mutate({ action: 'ledger.create', entry: { entityId: 'building-20', fund: 'current', kind: 'income', amount: 12.5, date: today, title: 'Independent workspace archive income', workId: null, commitmentId: null, source: 'Synthetic independent workspace archive.' } }, h.people.other);
      });
      const bucket = await h.runtime.getR2Bucket('BUCKET'); await bucket.put('unreferenced/retained-extra-original', Buffer.from('Synthetic extra object ' + h.runId), { httpMetadata: { contentType: 'application/octet-stream', cacheControl: 'private' }, customMetadata: { purpose: 'explicit unreferenced preservation', label: 'Ө Ә' } });
      await downloadAll(); ids.projections = { a: stableProjection(await h.get(h.people.multi, ids.a)), b: stableProjection(await h.get(h.people.multi, ids.b)) }; await verifyPersonalAndRights();
      for (let n = 0; n < 102; n++) {
        const bytes = n === 0 ? Buffer.alloc(0) : Buffer.from('Synthetic checksum object ' + n + ' Ө Ә ' + h.runId);
        const saved = await bucket.put('review1/checksums/Ө-Ә/opaque:key-' + n, bytes, { sha256: Buffer.from(sha256(bytes), 'hex'), httpMetadata: { contentType: 'application/octet-stream', cacheControl: 'private' }, customMetadata: { ordinal: String(n), purpose: 'Explicit SHA256 and automatic MD5' } });
        assert.ok(saved.checksums.md5); assert.ok(saved.checksums.sha256);
      }
      ids.before = await snapshot(); assert.equal(ids.before.originals.length, 106); ids.originalCount = 106; ids.personalRows = await preservedModuleRows(); assert.ok(ids.before.tables.workspaces.length >= 7); assert.ok(ids.before.originals.length >= 4);
      await writeFile(path.join(directory, 'synthetic-before.json'), JSON.stringify(ids.before, null, 2) + '\n', { flag: 'wx' });
      await h.stop(); ids.sourceBytes = await tree(path.join(oldSource, '.wrangler/state'));
    });
    await check('The actual backup command archives the stopped exact 0.24 instance without changing one source-state byte', async () => {
      phase = 'archive'; ids.backupOperation = randomUUID(); await cli('backup', ['backup', '--source', oldSource, '--output', archive, '--operation-id', ids.backupOperation]);
      assert.deepEqual(await tree(path.join(oldSource, '.wrangler/state')), ids.sourceBytes); ids.archiveBytes = (await stat(archive)).size; ids.archiveSha256 = sha256(await readFile(archive));
      const unpacked = decodeZip(await readFile(archive)); ids.archiveManifest = JSON.parse(unpacked.get('manifest.json').toString('utf8')); assert.equal(ids.archiveManifest.objects.length, 106); assert.equal(ids.archiveManifest.objects.filter(o => o.metadata.checksums.md5 && o.metadata.checksums.sha256).length, 102);
    });
    await check('Actual validate is read-only and does not create the explicitly proposed restore target', async () => {
      assert.equal(await exists(restored), false); await cli('validate', ['validate', '--archive', archive, '--target', restored]); assert.equal(await exists(restored), false); assert.deepEqual(await tree(path.join(oldSource, '.wrangler/state')), ids.sourceBytes);
    });
    await check('Actual restore finalizes a new separate instance; exact repeat validates the receipt and unchanged result', async () => {
      ids.restoreOperation = randomUUID(); await cli('restore', ['restore', '--archive', archive, '--target', restored, '--operation-id', ids.restoreOperation]);
      assert.equal(await exists(restored), true);
      const provenance = JSON.parse(await readFile(path.join(restored, '.sites-runtime/archive-r2-provenance.json'), 'utf8'));
      assert.deepEqual(provenance.originals, ids.archiveManifest.objects.map(({ key, metadata, sha256 }) => ({ key, metadata, sha256 }))); assert.equal(JSON.parse(await readFile(path.join(restored, 'package.json'), 'utf8')).version, '0.25.0'); const beforeRepeat = await tree(path.join(restored, '.wrangler/state'));
      await cli('restore-repeat', ['restore', '--archive', archive, '--target', restored, '--operation-id', ids.restoreOperation]); assert.deepEqual(await tree(path.join(restored, '.wrangler/state')), beforeRepeat); assert.deepEqual(await tree(path.join(oldSource, '.wrangler/state')), ids.sourceBytes);
    });
    await check('A newly created 0.25 Worker reads every old table/ID/version/history/receipt and every R2 original after restore', async () => {
      phase = 'restored'; await h.start(root, restored); assert.deepEqual(await snapshot(), ids.before); await downloadAll(); await verifyPersonalAndRights(); assert.deepEqual(await snapshot(), ids.before);
      await h.stop(); await h.start(root, restored); assert.deepEqual(await snapshot(), ids.before); await downloadAll(); await verifyPersonalAndRights();
    });
    await check('A real new write uses the restored revision, preserves personal narrow records and survives another destroyed/new runtime', async () => {
      const title = 'New 0.25 work after restored archive ' + h.runId;
      const saved = await h.mutate({ action: 'work.create', work: { entityId: 'building-18', title, description: 'Synthetic independent post-restore write.', status: 'planned', priority: 'normal', contractorId: null, dueDate: today, plannedAmount: null, actualAmount: 0, source: 'Actual restored HTTP write.' } }); ids.newWork = saved.state.works.find(row => row.title === title).id;
      assert.deepEqual(await preservedModuleRows(), ids.personalRows); const changed = await snapshot();
      for (const row of ids.before.tables.module_records) assert.deepEqual(changed.tables.module_records.find(candidate => candidate.workspace_id === row.workspace_id && candidate.collection === row.collection && candidate.id === row.id), row);
      for (const table of ['object_types', 'entities', 'relations', 'access_grants', 'workspace_members', 'workspace_invitations', 'd1_migrations']) assert.deepEqual(changed.tables[table], ids.before.tables[table]); assert.deepEqual(changed.originals, ids.before.originals);
      await h.stop(); await h.start(root, restored); assert.deepEqual(await snapshot(), changed); assert.equal(item(await h.get(), 'works', ids.newWork).title, title); await downloadAll(); assert.deepEqual(await preservedModuleRows(), ids.personalRows); assert.equal((await h.request('/api/operations/briefs?id=' + ids.brief, personal())).item.status, 'fixed');
      await h.stop(); assert.deepEqual(await tree(path.join(oldSource, '.wrangler/state')), ids.sourceBytes); ids.after = changed;
    });
  }
} catch (error) { failure = error.stack || error.message; console.error(failure); process.exitCode = 1; }
finally {
  await h.stop();
  const report = { completed: !failure, failure, mode, command: [process.execPath, ...process.argv.slice(1)], directory, startedAt, finishedAt: new Date().toISOString(), passed: checks.filter(row => row.result === 'PASS').length, failed: checks.filter(row => row.result === 'FAIL').length, checks, commands, artifacts, httpRequests: h.requests.length, requests: h.requests, ids: safeTrace(ids), browser: false, syntheticOnly: true, outboundDisabled: true, sourceVersion: '0.24.0 REVIEW1', restoredVersion: '0.25.0', sourceStateBytePreservation: !failure && mode === 'run' };
  await writeFile(path.join(directory, mode + '-summary.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  if (mode === 'run') await writeFile(path.join(directory, 'raw-requests-responses.json'), JSON.stringify(raw, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ completed: report.completed, mode, passed: report.passed, failed: report.failed, httpRequests: report.httpRequests, directory }));
}
