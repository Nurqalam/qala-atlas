// Shared real compiled Worker harness. Synthetic identities are supplied by the
// existing trusted local test surface; production authentication is unchanged.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Log, LogLevel, Miniflare } from 'miniflare';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const hash = value => createHash('sha256').update(typeof value === 'string' || value instanceof Uint8Array ? value : JSON.stringify(value)).digest('hex');
export const allModules = ['overview', 'technical', 'utilities', 'condition', 'facade', 'finance', 'works', 'documents', 'relations', 'history'];
export const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Oral', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
export const day = offset => new Date(Date.parse(today + 'T12:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
export async function filesBelow(directory, relative = '') {
  const result = [];
  for (const entry of await readdir(path.join(directory, relative), { withFileTypes: true })) {
    assert.equal(entry.isSymbolicLink(), false);
    const filename = path.join(relative, entry.name);
    if (entry.isDirectory()) result.push(...await filesBelow(directory, filename));
    else if (entry.isFile()) result.push(filename);
  }
  return result.sort();
}
export async function newOutput(directory) {
  assert.ok(directory && path.isAbsolute(directory), 'Use an absolute new outputs/archive-* directory.');
  const relative = path.relative(path.join(root, 'outputs'), directory);
  assert.ok(/^archive-[^\\/]+(?:[\\/].*)?$/u.test(relative) && !path.isAbsolute(relative) && !relative.split(/[\\/]/u).includes('..'));
  await mkdir(path.join(root, 'outputs'), { recursive: true });
  assert.equal(await realpath(path.join(root, 'outputs')), path.join(await realpath(root), 'outputs'));
  await mkdir(directory); // Existing output is a refusal, never a database reset.
  return path.resolve(directory);
}
export async function fingerprint(source = root) {
  const directory = path.join(source, 'dist/server'), digest = createHash('sha256'), files = await filesBelow(directory);
  for (const name of files) { digest.update(name.split(path.sep).join('/') + '\0'); digest.update(await readFile(path.join(directory, name))); digest.update('\0'); }
  return { source, entrySha256: hash(await readFile(path.join(directory, 'index.js'))), serverTreeSha256: digest.digest('hex'), serverFiles: files.length };
}
export class CityRuntime {
  constructor(directory, label = 'city') {
    this.directory = directory; this.label = label; this.runId = randomUUID(); this.base = `https://qala-${label}.invalid`; this.requests = [];
    this.people = Object.fromEntries(['owner', 'multi', 'executor', 'reviewer', 'other', 'resident', 'viewer'].map(name => [name, { id: `${label}-principal-${name}-${this.runId}`, email: `${label}-mail-${name}-${this.runId}@qala.test` }]));
  }
  async start(source = root) {
    assert.equal(this.runtime, undefined);
    const server = path.join(source, 'dist/server'), manifest = JSON.parse(await readFile(path.join(server, 'wrangler.json'), 'utf8'));
    const names = (await filesBelow(server)).filter(name => /\.(?:m?js)$/u.test(name)); names.splice(names.indexOf('index.js'), 1); names.unshift('index.js');
    this.artifact = await fingerprint(source);
    this.runtime = new Miniflare({ rootPath: source, name: `qala-${this.label}-isolated`, modulesRoot: server, modules: names.map(name => ({ type: 'ESModule', path: path.join(server, name) })),
      compatibilityDate: manifest.compatibility_date, compatibilityFlags: manifest.compatibility_flags, cf: false, host: '127.0.0.1', port: 0, log: new Log(LogLevel.ERROR),
      d1Databases: { DB: `qala-${this.label}-synthetic` }, d1Persist: path.join(this.directory, 'state/d1'), r2Buckets: { BUCKET: `qala-${this.label}-synthetic-originals` }, r2Persist: path.join(this.directory, 'state/r2'),
      assets: { directory: path.resolve(server, manifest.assets.directory), binding: manifest.assets.binding, routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true } },
      outboundService: async () => new Response('External network disabled.', { status: 502 }) });
  }
  async stop() { if (this.runtime) { await this.runtime.dispose(); this.runtime = undefined; } }
  async migrate(source = root) {
    const db = await this.runtime.getD1Database('DB'); let applied = 0;
    await db.prepare('CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)').run();
    for (const name of (await readdir(path.join(source, 'drizzle'))).filter(name => /^\d+.*\.sql$/u.test(name)).sort()) {
      if (await db.prepare('SELECT id FROM d1_migrations WHERE name=?').bind(name).first()) continue;
      const sql = await readFile(path.join(source, 'drizzle', name), 'utf8');
      await db.batch([...sql.split('--> statement-breakpoint').map(sql => sql.trim()).filter(Boolean).map(sql => db.prepare(sql)), db.prepare('INSERT INTO d1_migrations(name) VALUES (?)').bind(name)]); applied++;
    }
    return applied;
  }
  async request(route, { person = this.people.owner, membership, body, form, expected = 200, raw = false, binary = false, text = false, own = false, headers = {}, measured = false } = {}) {
    assert.ok(route.startsWith('/api/'));
    const url = new URL(route, this.base), posting = body !== undefined || form !== undefined;
    if (this.workspace && !own) url.searchParams.set('workspaceId', this.workspace);
    if (membership) url.searchParams.set('membershipId', membership);
    const wire = new Request(url, { method: posting ? 'POST' : 'GET', redirect: 'error', headers: { 'oai-authenticated-user-id': person.id, 'oai-authenticated-user-email': person.email,
      ...(posting ? { Origin: this.base, ...(!form ? { 'Content-Type': 'application/json' } : {}) } : {}), ...headers }, ...(posting ? { body: form || JSON.stringify(body) } : {}) });
    const started = performance.now();
    const response = await this.runtime.dispatchFetch(url.href, { method: wire.method, headers: wire.headers, redirect: 'error', ...(wire.body ? { body: new Uint8Array(await wire.arrayBuffer()) } : {}) });
    const bytes = new Uint8Array(await response.arrayBuffer()), elapsedMs = performance.now() - started;
    const reading = { method: wire.method, route: url.pathname + (url.search ? '?' + [...url.searchParams].filter(([key]) => !['workspaceId', 'membershipId'].includes(key)).map(([key, value]) => encodeURIComponent(key) + '=' + encodeURIComponent(value)).join('&') : ''), status: response.status, bytes: bytes.length, elapsedMs, measured };
    this.requests.push(reading);
    assert.match(response.headers.get('cache-control') || '', /no-store/u);
    const expectedStatuses = Array.isArray(expected) ? expected : [expected], string = binary ? '' : new TextDecoder().decode(bytes);
    assert.ok(expectedStatuses.includes(response.status), `${route}: HTTP ${response.status}, expected ${expectedStatuses}: ${string.slice(0, 3000)}`);
    const payload = binary ? bytes : text ? string : JSON.parse(string);
    return raw ? { status: response.status, payload, headers: Object.fromEntries(response.headers), reading } : payload;
  }
  async initialize() { const payload = await this.request('/api/workspace', { own: true }); this.workspace = payload.meta.workspaceId; return payload; }
  async get(person, membership) { return this.request('/api/workspace', { person, membership }); }
  async mutate(body, person, membership, expected) { return this.request('/api/workspace', { body, person, membership, expected }); }
  async invite(name, organizationId, entityIds, role = 'manager', modules = allModules, validTo = null) {
    const person = this.people[name], created = await this.request('/api/access', { body: { action: 'invitation.create', invitation: { email: person.email, organizationId, entityIds, modules, role, validTo } } });
    const accepted = await this.request('/api/invitations/accept', { person, own: true, body: { token: created.token } }); assert.ok(accepted.membershipId); return accepted.membershipId;
  }
  async assign(organizationId, entityIds) { return this.mutate({ action: 'organization.assign', version: 0, assignment: { organizationId, entityIds, modules: allModules, validFrom: '2020-01-01T00:00:00.000Z', validTo: null, source: 'Synthetic local v023 authorization fixture; no legal assertion.' } }); }
  async snapshot() {
    const db = await this.runtime.getD1Database('DB'), tables = {};
    for (const table of ['workspaces', 'object_types', 'entities', 'relations', 'module_records', 'access_grants', 'workspace_members', 'workspace_invitations']) {
      const rows = (await db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()).results; tables[table] = { rows: rows.length, sha256: hash(rows) };
    }
    const bucket = await this.runtime.getR2Bucket('BUCKET'), originals = [];
    for (const object of (await bucket.list()).objects) { const stored = await bucket.get(object.key), bytes = new Uint8Array(await stored.arrayBuffer()); originals.push({ key: object.key, bytes: bytes.length, sha256: hash(bytes) }); }
    return { tables, originals: originals.sort((a, b) => a.key.localeCompare(b.key)) };
  }
  async upload(entityId, label, { person, membership, workId } = {}) {
    const bytes = new TextEncoder().encode(`QALA v023 synthetic original\n${this.runId}\n${label}\n`), filename = `city-${label}-${this.runId}.txt`, form = new FormData();
    form.set('file', new File([bytes], filename, { type: 'text/plain' })); form.set('entityId', entityId); form.set('visibility', 'staff');
    if (workId) form.set('workId', workId);
    form.set('title', 'Synthetic original ' + label); form.set('category', 'Synthetic verification'); form.set('dataClass', 'operational'); form.set('source', 'Isolated v023 fixture.');
    const result = await this.request('/api/documents', { person, membership, form }), document = result.state.documents.find(entry => entry.filename === filename);
    assert.ok(document); assert.equal(document.demo, false); return { id: document.id, entityId, filename, bytes: bytes.length, sha256: hash(bytes) };
  }
  async download(document, person, membership, expected = 200) {
    const bytes = await this.request('/api/documents/' + document.id, { person, membership, expected, binary: expected === 200 });
    if (expected === 200) { assert.equal(bytes.length, document.bytes); assert.equal(hash(bytes), document.sha256); }
  }
}
export async function writeReport(directory, name, value) { await writeFile(path.join(directory, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' }); }
export function item(payload, collection, id) { const found = (payload.state[collection] || []).find(value => value.id === id); assert.ok(found, `${collection}/${id}`); return found; }
export function hidden(payload, ids) { const serialized = JSON.stringify(payload); for (const id of ids) assert.equal(serialized.includes(id), false, `Hidden identifier leaked: ${id}`); }
