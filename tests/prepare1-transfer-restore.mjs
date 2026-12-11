#!/usr/bin/env node
// Synthetic-only rehearsal of the documented stopped-state backup/update/restore workflow.
// Never starts or opens the real project, old QA state, browser or external network.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { cp, mkdir, readFile, readdir, realpath, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Log, LogLevel, Miniflare } from 'miniflare';

const root = fileURLToPath(new URL('../', import.meta.url));
const baseCommit = 'e9c89288fa020070cd2dd3b3669ba2b7e310da94';
const databaseId = '00000000-0000-4000-8000-000000000000'; // Same stock local binding, isolated persist directories.
const runId = randomUUID(), startedAt = new Date().toISOString(), base = 'https://qala-prepare1-rehearsal.invalid';
const hash = value => createHash('sha256').update(typeof value === 'string' || value instanceof Uint8Array ? value : JSON.stringify(value)).digest('hex');
const modules = ['overview', 'technical', 'utilities', 'condition', 'facade', 'finance', 'works', 'documents', 'relations', 'history'];
const people = Object.fromEntries(['owner', 'x'].map(name => [name, { principalId: `prepare1-${name}-${runId}`, email: `prepare1-${name}-${runId}@qala.test` }]));
const workspaceId = 'ws_' + hash(people.owner.principalId).slice(0, 32);
const artifacts = {}, checks = [], commands = [], backups = [];
let runtime, directory, oldSource, upgradedSource, outcome, phase = 'initialization';

async function below(folder, prefix = '') {
  const result = [];
  for (const entry of await readdir(path.join(folder, prefix), { withFileTypes: true })) {
    assert.equal(entry.isSymbolicLink(), false, 'State/source enumeration must not follow redirects: ' + entry.name);
    const name = path.join(prefix, entry.name);
    if (entry.isDirectory()) result.push(...await below(folder, name)); else if (entry.isFile()) result.push(name);
  }
  return result.sort();
}
async function newDirectory(value) {
  assert.ok(path.isAbsolute(value));
  const allowed = path.join(root, 'outputs'), relative = path.relative(allowed, value);
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
  await mkdir(allowed, { recursive: true }); assert.equal(await realpath(allowed), path.join(await realpath(root), 'outputs'));
  let ancestor = path.dirname(value);
  while (true) {
    try { const actual = await realpath(ancestor), resolved = path.resolve(actual, path.relative(ancestor, value)); assert.ok(resolved.startsWith((await realpath(allowed)) + path.sep), 'Output parent may not redirect outside outputs.'); break; }
    catch (error) { if (error.code !== 'ENOENT') throw error; ancestor = path.dirname(ancestor); }
  }
  if (process.platform === 'win32') assert.ok(path.join(value, 'restore021', '.wrangler', 'state', 'v3', 'd1', 'miniflare-D1DatabaseObject', '0'.repeat(64) + '.sqlite-wal').length < 260, 'Use a shorter fresh output path; workerd SQLite requires room for its WAL filename.');
  await mkdir(value); // No recursive overwrite/reuse of existing state or proof directory.
  assert.ok((await realpath(value)).startsWith((await realpath(allowed)) + path.sep));
  return value;
}
async function record(name, execute) {
  try { await execute(); checks.push({ phase, name, result: 'PASS' }); console.log('PASS ' + name); }
  catch (error) { checks.push({ phase, name, result: 'FAIL' }); throw error; }
}
async function command(label, executable, args, cwd = root) {
  const start = new Date().toISOString();
  const env = { ...process.env, CI: 'true', GIT_OPTIONAL_LOCKS: '0', CLOUDFLARE_CF_FETCH_ENABLED: 'false', WRANGLER_SEND_METRICS: 'false', WRANGLER_WRITE_LOGS: 'false',
    SITES_RUNTIME_ROOT: path.join(cwd, '.sites-runtime'), WRANGLER_LOG_PATH: path.join(cwd, '.sites-runtime', 'wrangler', 'logs'),
    WRANGLER_REGISTRY_PATH: path.join(cwd, '.sites-runtime', 'wrangler', 'dev-registry'), MINIFLARE_REGISTRY_PATH: path.join(cwd, '.sites-runtime', 'wrangler', 'registry') };
  const child = spawn(executable, args, { cwd, shell: false, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = ''; child.stdout.on('data', chunk => { output += chunk.toString(); }); child.stderr.on('data', chunk => { output += chunk.toString(); });
  const exitCode = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', code => resolve(code)); });
  const log = path.join(directory, label + '.log'); await writeFile(log, output, { flag: 'wx' });
  commands.push({ label, executable, args, cwd, startedAt: start, finishedAt: new Date().toISOString(), exitCode, log });
  assert.equal(exitCode, 0, label + ' failed; inspect the separate synthetic log.');
  return output;
}
async function sourceFingerprint(source) {
  const server = path.join(source, 'dist', 'server'), names = await below(server), digest = createHash('sha256');
  for (const name of names) { const normalized = name.split(path.sep).join('/'); digest.update(normalized + '\0'); digest.update(await readFile(path.join(server, name))); digest.update('\0'); }
  return { entrySha256: hash(await readFile(path.join(server, 'index.js'))), serverTreeSha256: digest.digest('hex'), serverFiles: names.length };
}
async function createRuntime(source, project) {
  assert.equal(runtime, undefined, 'Stop one runtime before creating another.');
  const server = path.join(source, 'dist/server'), manifest = JSON.parse(await readFile(path.join(server, 'wrangler.json'), 'utf8'));
  const names = (await below(server)).filter(name => /\.(?:m?js)$/u.test(name)); names.splice(names.indexOf('index.js'), 1); names.unshift('index.js');
  runtime = new Miniflare({ rootPath: source, name: 'qala-prepare1-synthetic', modulesRoot: server, modules: names.map(name => ({ type: 'ESModule', path: path.join(server, name) })),
    compatibilityDate: manifest.compatibility_date, compatibilityFlags: manifest.compatibility_flags,
    host: '127.0.0.1', port: 0, cf: false, log: new Log(LogLevel.ERROR),
    d1Databases: { DB: databaseId }, d1Persist: path.join(project, '.wrangler', 'state', 'v3', 'd1'),
    r2Buckets: { BUCKET: 'site-creator-r2' }, r2Persist: path.join(project, '.wrangler', 'state', 'v3', 'r2'),
    assets: { directory: path.resolve(server, manifest.assets.directory), binding: manifest.assets.binding, routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true } },
    outboundService: async () => new Response('Outbound requests disabled in synthetic prepare1 rehearsal.', { status: 502 }) });
  const db = await runtime.getD1Database('DB');
  assert.ok(await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='workspaces'").first(), 'Runtime must use the database prepared by the stock launcher.');
}
async function stopRuntime() { if (runtime) { await runtime.dispose(); runtime = undefined; } }
async function request(route, { person = people.owner, membership, body, form, own = false, expected = 200, binary = false } = {}) {
  assert.ok(route.startsWith('/api/'));
  const url = new URL(route, base), posting = body !== undefined || form !== undefined;
  if (!own) { url.searchParams.set('workspaceId', workspaceId); if (membership) url.searchParams.set('membershipId', membership); }
  const wire = new Request(url, { method: posting ? 'POST' : 'GET', headers: {
    'oai-authenticated-user-id': person.principalId, 'oai-authenticated-user-email': person.email,
    ...(posting ? { Origin: base, ...(!form ? { 'Content-Type': 'application/json' } : {}) } : {}),
  }, ...(posting ? { body: form || JSON.stringify(body) } : {}) });
  const response = await runtime.dispatchFetch(url.href, { method: wire.method, headers: wire.headers, redirect: 'error', ...(wire.body ? { body: new Uint8Array(await wire.arrayBuffer()) } : {}) });
  assert.match(response.headers.get('cache-control') || '', /no-store/u);
  if (binary && response.status === 200) { assert.equal(expected, 200); return new Uint8Array(await response.arrayBuffer()); }
  const payload = await response.json(); assert.ok((Array.isArray(expected) ? expected : [expected]).includes(response.status), `${route}: ${response.status}; ${payload.code || ''}; ${payload.error || ''}`); return payload;
}
const get = (person = people.owner, membership) => request('/api/workspace', { person, membership });
const mutate = (body, person = people.owner, membership, expected = 200) => request('/api/workspace', { body, person, membership, expected });
const item = (payload, collection, id) => { const value = (payload.state[collection] || []).find(record => record.id === id); assert.ok(value, collection + '/' + id); return value; };
async function action(collection, id, value, person = people.owner, membership, expected = 200) { const current = item(await get(person, membership), collection, id); return mutate({ id, version: current.version, ...value }, person, membership, expected); }
const grant = (organizationId, entityIds) => ({ organizationId, entityIds, role: 'manager', modules: [...modules], validTo: null });
async function inviteAndAccept(nextGrant) {
  const invitation = await request('/api/access', { body: { action: 'invitation.create', invitation: { email: people.x.email, ...nextGrant } } });
  const accepted = await request('/api/invitations/accept', { person: people.x, own: true, body: { token: invitation.token } });
  const members = (await request('/api/access?kind=members&limit=40')).items;
  return { accepted, member: members.find(member => member.email === people.x.email && member.organizationId === nextGrant.organizationId) };
}
async function upload(entityId, label, person = people.owner, membership) {
  const bytes = new TextEncoder().encode(`PREPARE1 SYNTHETIC ORIGINAL\n${runId}\n${label}\n`), filename = `prepare1-${label}.txt`, form = new FormData();
  form.set('file', new File([bytes], filename, { type: 'text/plain' })); form.set('entityId', entityId); form.set('title', 'Синтетический оригинал ' + label);
  form.set('category', 'Проверка сохранности'); form.set('visibility', person === people.owner ? 'members' : 'staff'); form.set('dataClass', 'operational'); form.set('source', 'Изолированная репетиция prepare1 без реальных данных.');
  const payload = await request('/api/documents', { person, membership, form }), document = payload.state.documents.find(record => record.filename === filename);
  assert.ok(document); return { id: document.id, filename, entityId, size: bytes.length, sha256: hash(bytes) };
}
async function download(document, person = people.owner, membership) { const bytes = await request('/api/documents/' + document.id, { person, membership, binary: true }); assert.equal(bytes.length, document.size); assert.equal(hash(bytes), document.sha256); }
async function logicalSnapshot() {
  const db = await runtime.getD1Database('DB'), tables = {}, digests = {};
  for (const table of ['workspaces', 'object_types', 'entities', 'relations', 'module_records', 'access_grants', 'workspace_members', 'workspace_invitations']) {
    const rows = (await db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).results; tables[table] = rows; digests[table] = { rows: rows.length, sha256: hash(rows) };
  }
  const bucket = await runtime.getR2Bucket('BUCKET'), originals = [];
  for (const object of (await bucket.list()).objects) { const stored = await bucket.get(object.key); originals.push({ key: object.key, size: object.size, sha256: hash(new Uint8Array(await stored.arrayBuffer())) }); }
  originals.sort((a, b) => a.key.localeCompare(b.key));
  const ledger = (await db.prepare('SELECT name FROM d1_migrations ORDER BY id').all()).results.map(row => row.name);
  return { tables, digests, allRowsSha256: hash(tables), originals, ledger };
}
const proofSnapshot = snapshot => ({ tables: snapshot.digests, allRowsSha256: snapshot.allRowsSha256, originals: snapshot.originals, ledger: snapshot.ledger });
async function stoppedFiles(project) {
  assert.equal(runtime, undefined, 'Only stopped state may be backed up.');
  const files = [];
  for (const name of await below(path.join(project, '.wrangler', 'state'))) { const bytes = await readFile(path.join(project, '.wrangler', 'state', name)); files.push({ path: '.wrangler/state/' + name.split(path.sep).join('/'), bytes: bytes.length, sha256: hash(bytes) }); }
  const marker = await readFile(path.join(project, '.sites-runtime', 'local-migrations.json')); files.push({ path: '.sites-runtime/local-migrations.json', bytes: marker.length, sha256: hash(marker) });
  return files.sort((a, b) => a.path.localeCompare(b.path));
}
async function copyStoppedData(source, destination) {
  assert.equal(runtime, undefined);
  for (const target of [source, destination]) assert.ok(path.resolve(target).startsWith(path.resolve(directory) + path.sep));
  await mkdir(path.join(destination, '.wrangler'), { recursive: true }); await mkdir(path.join(destination, '.sites-runtime'), { recursive: true });
  await cp(path.join(source, '.wrangler', 'state'), path.join(destination, '.wrangler', 'state'), { recursive: true, errorOnExist: true, force: false });
  await cp(path.join(source, '.sites-runtime', 'local-migrations.json'), path.join(destination, '.sites-runtime', 'local-migrations.json'), { errorOnExist: true, force: false });
  assert.deepEqual(await stoppedFiles(destination), await stoppedFiles(source), 'Every stopped data/marker byte must match the source copy.');
}
async function backup(project, label, artifact) {
  const target = path.join(directory, label); await mkdir(target);
  const files = await stoppedFiles(project); await copyStoppedData(project, target);
  const manifest = { format: 'qala-stopped-local-data-backup-v1', syntheticOnly: true, createdAt: new Date().toISOString(), sourceProject: project, sourceArtifact: artifact, recipe: ['.wrangler/state/**', '.sites-runtime/local-migrations.json'], files, filesSha256: hash(files) };
  await writeFile(path.join(target, 'BACKUP_MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' }); backups.push({ path: target, files: files.length, filesSha256: manifest.filesSha256, sourceArtifact: artifact }); return target;
}
async function prepareDependencies(project) {
  await mkdir(path.join(project, '.sites-runtime'), { recursive: true });
  await symlink(path.join(root, 'node_modules'), path.join(project, 'node_modules'), 'junction');
  await writeFile(path.join(project, '.sites-runtime', 'local-install.json'), JSON.stringify({ lockSha256: hash(await readFile(path.join(project, 'package-lock.json'))), platform: process.platform, arch: process.arch, nodeMajor: Number(process.versions.node.split('.')[0]), node: process.versions.node, childNodeRuntimePinned: true, installedAt: new Date().toISOString(), syntheticRehearsal: true }) + '\n', { flag: 'wx' });
}
async function stockPrepare(project, label) { return command(label, process.execPath, [path.join(project, 'scripts', 'local-project.mjs'), 'prepare'], project); }
async function marker(project) { return JSON.parse(await readFile(path.join(project, '.sites-runtime', 'local-migrations.json'), 'utf8')); }

try {
  const requested = process.argv[2]; assert.ok(!requested || process.argv.length === 3, 'Usage: node tests/prepare1-transfer-restore.mjs [ABSOLUTE_NEW_OUTPUT_DIRECTORY]');
  directory = await newDirectory(requested || path.join(root, 'outputs', 'prepare1-transfer-' + Date.now() + '-' + runId.slice(0, 8)));
  oldSource = path.join(directory, 'v019'); upgradedSource = path.join(directory, 'v021');
  await mkdir(oldSource); await mkdir(upgradedSource);
  const oldZip = path.join(directory, 'synthetic-old-v019-source.zip');
  phase = 'prepare-real-v019';
  await record('Real v019 Git HEAD source is isolated and built without changing the main project', async () => {
    await command('01-old-source-archive', 'git', ['archive', '--format=zip', '--output=' + oldZip, baseCommit]);
    const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    await command('02-old-source-extract', tar, ['-xf', oldZip, '-C', oldSource]);
    const names = execFileSync('git', ['ls-files', '-c', '-o', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).split('\0').filter(Boolean);
    for (const name of new Set(names)) { const target = path.join(upgradedSource, name); assert.ok(path.resolve(target).startsWith(path.resolve(upgradedSource) + path.sep)); await mkdir(path.dirname(target), { recursive: true }); await cp(path.join(root, name), target, { errorOnExist: true, force: false }); }
    const oldPackage = JSON.parse(await readFile(path.join(oldSource, 'package.json'), 'utf8')), currentPackage = JSON.parse(await readFile(path.join(upgradedSource, 'package.json'), 'utf8'));
    assert.equal(oldPackage.version, '0.19.0'); assert.equal(currentPackage.version, '0.21.0'); assert.deepEqual(oldPackage.dependencies, currentPackage.dependencies); assert.deepEqual(oldPackage.devDependencies, currentPackage.devDependencies);
    await prepareDependencies(oldSource); await prepareDependencies(upgradedSource);
    await command('03-old-real-production-build', process.execPath, [path.join(oldSource, 'scripts', 'run-framework.mjs'), 'build'], oldSource);
    artifacts.oldSourceZipSha256 = hash(await readFile(oldZip)); artifacts.oldWorker = await sourceFingerprint(oldSource); artifacts.currentWorker = await sourceFingerprint(root);
  });
  await record('Unmodified stock launcher prepares only the two original migrations in new v019 state', async () => {
    await stockPrepare(oldSource, '04-old-stock-prepare'); assert.equal(Object.keys((await marker(oldSource)).files).length, 2);
    await createRuntime(oldSource, oldSource); const snapshot = await logicalSnapshot(); assert.deepEqual(snapshot.ledger, ['0000_absurd_ted_forrester.sql', '0001_oval_warhawk.sql']);
  });
  phase = 'seed-v019-http';
  await record('Real v019 Worker HTTP saves original IDs, author links, work/request history and personal receipts', async () => {
    for (const person of Object.values(people)) { const own = await request('/api/workspace', { person, own: true }); assert.equal(own.meta.isOwner, true); assert.equal(own.meta.signedIn, true); }
    for (const [organizationId, entityIds] of [['org-manager', ['building-18', 'building-19']], ['org-lift', ['building-19', 'building-20']]]) await mutate({ action: 'organization.assign', version: 0, assignment: { organizationId, entityIds, modules, validFrom: '2020-01-01T00:00:00.000Z', validTo: null, source: 'Только синтетическое закрепление prepare1.' } });
    const accepted = await inviteAndAccept(grant('org-manager', ['building-18', 'building-19'])); assert.ok(accepted.member); artifacts.a = accepted.member.id;
    artifacts.oldDocument = await upload('building-18', 'legacy-original', people.x); artifacts.sharedDocument = await upload('building-19', 'legacy-shared');
    const title = 'Синтетическая работа до обновления ' + runId;
    const work = await mutate({ action: 'work.create', work: { entityId: 'building-19', serviceId: null, title, description: 'Сохранить автора и назначения.', status: 'planned', priority: 'normal', contractorId: 'org-manager', dueDate: new Date().toISOString().slice(0, 10), plannedAmount: null, actualAmount: 0, source: 'Изолированная репетиция старой версии.' } }, people.x);
    artifacts.work = work.state.works.find(record => record.title === title).id;
    const assigned = await action('works', artifacts.work, { action: 'work.assign', responsibility: { executorId: artifacts.a, reviewerId: 'owner', reviewerDeputyId: null, reviewDueDate: new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10) }, reason: 'Синтетическое независимое назначение.' });
    assert.equal(item(assigned, 'works', artifacts.work).responsibility.executorId, artifacts.a);
    const workNotice = (await get(people.x)).meta.workInbox.items.find(record => record.workId === artifacts.work && record.kind === 'assigned'); assert.ok(workNotice); await mutate({ action: 'inbox.read', id: workNotice.id, read: true }, people.x);
    const document = item(await get(), 'documents', artifacts.sharedDocument.id); await mutate({ action: 'document.links', id: document.id, version: document.version, linkedRecordIds: [artifacts.work], reason: 'Сохранить связь старого оригинала с работой.' });
    const requestTitle = 'Синтетическое обращение до обновления ' + runId;
    const submitted = await mutate({ action: 'request.submit', version: 0, clientSubmissionId: randomUUID(), input: { entityId: 'building-19', kind: 'general', title: requestTitle, text: 'Сохранить историю и точного заявителя.', applicantRelation: 'owner', relationBasis: 'Исключительно синтетическое заявление.' } }, people.x);
    artifacts.requestA = submitted.state.requests.find(record => record.title === requestTitle).id;
    await action('requests', artifacts.requestA, { action: 'request.assign', assigneeId: 'owner', dueDate: new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10), deadlineBasis: 'Проверочный рабочий срок.', reason: 'Сохранить назначение до обновления.' });
    await action('requests', artifacts.requestA, { action: 'request.info', text: 'Синтетическое уточнение старой версии.' });
    const requestNotice = (await get(people.x)).meta.requests.inbox.items.find(record => record.requestId === artifacts.requestA && record.kind === 'info_requested'); assert.ok(requestNotice); artifacts.oldReceiptNotice = requestNotice.id;
    await mutate({ action: 'request.inbox.read', id: requestNotice.id, read: true }, people.x);
    await download(artifacts.oldDocument, people.x); await download(artifacts.sharedDocument);
  });
  const legacy = await logicalSnapshot();
  await stopRuntime(); phase = 'backup-v019';
  const oldBackup = await backup(oldSource, 'backup019', artifacts.oldWorker);
  await record('Stopped v019 .wrangler/state and migration marker are backed up and copied byte for byte', async () => {
    assert.ok((await stoppedFiles(oldSource)).some(file => file.path.startsWith('.wrangler/state/v3/r2/')));
    await copyStoppedData(oldBackup, upgradedSource); assert.deepEqual(await stoppedFiles(oldSource), await stoppedFiles(upgradedSource));
  });
  await record('Independent old-source plus old-data restoration works without discarding the pending upgrade copy', async () => {
    const restore = path.join(directory, 'restore019'); await mkdir(restore); await copyStoppedData(oldBackup, restore);
    await createRuntime(oldSource, restore); assert.deepEqual(proofSnapshot(await logicalSnapshot()), proofSnapshot(legacy)); await download(artifacts.oldDocument, people.x); await download(artifacts.sharedDocument); await stopRuntime(); artifacts.oldRestore = restore;
  });
  phase = 'upgrade-v021';
  await record('Stock prepare checks old migration hashes, applies only 0002 and preserves every legacy row and R2 original', async () => {
    const beforeMarker = await marker(upgradedSource); assert.equal(Object.keys(beforeMarker.files).length, 2);
    await stockPrepare(upgradedSource, '05-upgrade-stock-prepare'); const afterMarker = await marker(upgradedSource); assert.equal(Object.keys(afterMarker.files).length, 3);
    for (const [name, digest] of Object.entries(beforeMarker.files)) assert.equal(afterMarker.files[name], digest);
    await createRuntime(root, upgradedSource); const after = await logicalSnapshot(); assert.deepEqual(after.tables, legacy.tables); assert.deepEqual(after.originals, legacy.originals); assert.equal(after.ledger.length, 3); await stopRuntime();
  });
  await record('Repeated unmodified launcher prepare reports no migrations and keeps all legacy values', async () => {
    const output = await stockPrepare(upgradedSource, '06-repeat-stock-prepare'); assert.match(output, /No migrations to apply/iu);
    await createRuntime(root, upgradedSource); const after = await logicalSnapshot(); assert.deepEqual(after.tables, legacy.tables); assert.deepEqual(after.originals, legacy.originals);
  });
  phase = 'new-v020-v021-http';
  await record('v021 HTTP retains old participant/author/history while adding a separate representation for the same person', async () => {
    const accepted = await inviteAndAccept(grant('org-lift', ['building-19', 'building-20'])); assert.ok(accepted.member); artifacts.b = accepted.member.id; assert.equal(accepted.accepted.membershipId, artifacts.b); assert.notEqual(artifacts.a, artifacts.b);
    const rows = (await request('/api/access?kind=members&limit=40')).items; assert.equal(rows.filter(record => record.email === people.x.email).length, 2); assert.ok(rows.some(record => record.id === artifacts.a));
    await request('/api/workspace', { person: people.x, expected: 409 });
    const a = await get(people.x, artifacts.a), b = await get(people.x, artifacts.b); assert.equal(a.meta.currentParticipantId, artifacts.a); assert.equal(b.meta.currentParticipantId, artifacts.b);
    assert.ok(a.meta.requests.inbox.items.find(record => record.id === artifacts.oldReceiptNotice).readAt); assert.equal(JSON.stringify(b).includes(artifacts.requestA), false);
    const db = await runtime.getD1Database('DB'); const raw = JSON.parse(await db.prepare("SELECT payload FROM module_records WHERE workspace_id=? AND collection='works' AND id=?").bind(workspaceId, artifacts.work).first('payload'));
    assert.equal(raw.createdByPrincipalId, people.x.principalId); assert.equal(raw.createdByOrganizationId, 'org-manager'); assert.equal(raw.responsibility.executorId, artifacts.a);
    await download(artifacts.oldDocument, people.x, artifacts.a); await request('/api/documents/' + artifacts.oldDocument.id, { person: people.x, membership: artifacts.b, expected: 404 });
  });
  await record('v020 mandate modules, immutable history and representation-specific receipts survive normal HTTP writes', async () => {
    const today = new Date().toISOString().slice(0, 10), basisDetails = 'Синтетическое основание prepare1 ' + runId;
    const input = { subjectId: artifacts.a, organizationId: 'org-manager', houseIds: ['building-19'], functionKind: 'representative', basisKind: 'power_of_attorney', basisDetails, basisDate: today, validFrom: today, validTo: new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10), scope: 'Получение эксплуатационных сведений.', restrictions: 'Без изменения технических прав.', documentIds: [artifacts.sharedDocument.id], multiHouseBasis: '', delegationBasis: '', actingReason: '', actingCouncilBasis: '', parentPowerEndsOn: null };
    const created = await mutate({ action: 'mandate.create', version: 0, clientSubmissionId: randomUUID(), input }, people.x, artifacts.a); artifacts.mandate = created.state.mandates.find(record => record.basisDetails === basisDetails).id;
    await action('mandates', artifacts.mandate, { action: 'mandate.submit' }, people.x, artifacts.a);
    await action('mandates', artifacts.mandate, { action: 'mandate.review', decision: 'returned', reason: 'Синтетическое уточнение материалов.' });
    const notice = (await get(people.x, artifacts.a)).meta.mandates.inbox.items.find(record => record.mandateId === artifacts.mandate && record.kind === 'returned'); assert.ok(notice); artifacts.mandateNotice = notice.id;
    await mutate({ action: 'mandate.inbox.read', id: notice.id, read: true }, people.x, artifacts.a);
    assert.equal(JSON.stringify(await get(people.x, artifacts.b)).includes(artifacts.mandate), false);
    artifacts.newDocument = await upload('building-20', 'new-organization-B', people.x, artifacts.b); await download(artifacts.newDocument, people.x, artifacts.b);
  });
  const upgraded = await logicalSnapshot();
  await stopRuntime(); phase = 'backup-restore-v021';
  const newBackup = await backup(upgradedSource, 'backup021', artifacts.currentWorker);
  await record('A new stopped v021 backup includes both representations, mandates/history/receipts and all old/new originals', async () => {
    assert.equal(upgraded.tables.workspace_members.filter(record => record.workspace_id === workspaceId && record.principal_id === people.x.principalId).length, 2);
    for (const collection of ['requests', 'requestEvents', 'requestReceipts', 'mandates', 'mandateEvents', 'mandateReceipts', 'workEvents', 'inboxReceipts']) assert.ok(upgraded.tables.module_records.some(record => record.collection === collection));
    assert.equal(upgraded.originals.length, 3); assert.deepEqual(await stoppedFiles(newBackup), await stoppedFiles(upgradedSource));
  });
  await record('Restoring v021 to a fresh data copy plus a new runtime preserves exact payloads and original hashes', async () => {
    const restore = path.join(directory, 'restore021'); await mkdir(restore); await copyStoppedData(newBackup, restore); artifacts.newRestore = restore;
    await createRuntime(root, restore); assert.deepEqual(proofSnapshot(await logicalSnapshot()), proofSnapshot(upgraded));
    await download(artifacts.oldDocument, people.x, artifacts.a); await download(artifacts.sharedDocument); await download(artifacts.newDocument, people.x, artifacts.b);
    const a = await get(people.x, artifacts.a), b = await get(people.x, artifacts.b); assert.equal(item(a, 'mandates', artifacts.mandate).status, 'returned'); assert.ok(a.meta.mandates.inbox.items.find(record => record.id === artifacts.mandateNotice).readAt); assert.equal(JSON.stringify(b).includes(artifacts.mandate), false);
    await stopRuntime();
  });
  await record('The untouched upgraded copy still retains post-update writes; restoration never replaced or deleted it', async () => {
    await createRuntime(root, upgradedSource); assert.deepEqual(proofSnapshot(await logicalSnapshot()), proofSnapshot(upgraded)); await stopRuntime();
    assert.deepEqual(await sourceFingerprint(root), artifacts.currentWorker); assert.deepEqual(await sourceFingerprint(oldSource), artifacts.oldWorker);
  });
  outcome = { format: 'qala-prepare1-transfer-restore-v1', status: 'passed', completed: true, startedAt, finishedAt: new Date().toISOString(), node: process.version, platform: process.platform, runId, directory, sourceVersions: { old: '0.19.0', new: '0.21.0', oldHead: baseCommit }, checks, commands, backups, artifacts,
    legacySnapshot: proofSnapshot(legacy), upgradedSnapshot: proofSnapshot(upgraded), storageRecipe: '.wrangler/state whole + .sites-runtime/local-migrations.json, copied only while Miniflare is stopped; every backup/restore file SHA-256 compared',
    limits: ['Synthetic identities/data only; no main/v020 project storage or process accessed.', 'Real old Git HEAD compiled Worker and accepted v021 compiled Worker; existing dependencies reused through isolated junctions without installation.', 'Stock local-project.mjs prepare and actual Wrangler migrations invoked in isolated source roots.', 'Backup/restore follows the existing documented stopped-state copy workflow; no product backup command exists.', 'Rollback restored old code plus old data only to a separate fresh directory; post-update writes remain in the untouched upgraded copy.', 'No browser, hosted sign-in, main update, commit, push, merge, publish, real email or network calls.'] };
} catch (error) {
  console.error(error.stack || error.message); process.exitCode = 1;
  outcome = { format: 'qala-prepare1-transfer-restore-v1', status: 'failed', completed: false, startedAt, finishedAt: new Date().toISOString(), node: process.version, directory, phase, checks, commands, backups, artifacts, error: error.message };
} finally {
  await stopRuntime();
  if (directory) await writeFile(path.join(directory, 'summary.json'), JSON.stringify(outcome, null, 2) + '\n', { flag: 'wx' });
}
console.log(JSON.stringify({ status: outcome.status, checks: checks.filter(check => check.result === 'PASS').length, failed: checks.filter(check => check.result === 'FAIL').length, directory, summary: directory && path.join(directory, 'summary.json') }));
