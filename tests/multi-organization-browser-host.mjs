#!/usr/bin/env node
// Isolated loopback browser QA adapter. Trusted synthetic identity is injected only by this test host.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Log, LogLevel, Miniflare } from 'miniflare';

const root = fileURLToPath(new URL('../', import.meta.url));
const runId = randomUUID(), startedAt = new Date().toISOString();
const runDirectory = path.join(root, 'outputs', `browser-v021-${Date.now()}-${runId}`);
const people = Object.fromEntries(['owner', 'x'].map(name => [name, { principalId: `browser-v021-${name}-${runId}`, email: `browser-v021-${name}-${runId}@qala.test` }]));
const modules = ['overview', 'technical', 'utilities', 'condition', 'facade', 'finance', 'works', 'documents', 'relations', 'history'];
let runtime, server, origin, stopping = false;

async function filesBelow(directory, relative = '') {
  const result = [];
  for (const entry of await readdir(path.join(directory, relative), { withFileTypes: true })) {
    assert.equal(entry.isSymbolicLink(), false, 'No redirected compiled modules.');
    const name = path.join(relative, entry.name);
    if (entry.isDirectory()) result.push(...await filesBelow(directory, name));
    else if (entry.isFile()) result.push(name);
  }
  return result.sort();
}

async function api(route, person, { body, form, workspaceId, membershipId } = {}) {
  const url = new URL(route, origin), posting = body !== undefined || form !== undefined;
  const wire = new Request(url, { method: posting ? 'POST' : 'GET', headers: {
    'oai-authenticated-user-id': person.principalId, 'oai-authenticated-user-email': person.email,
    ...(workspaceId ? { 'x-qala-workspace': workspaceId } : {}), ...(membershipId ? { 'x-qala-membership-id': membershipId } : {}),
    ...(posting ? { Origin: origin, ...(!form ? { 'Content-Type': 'application/json' } : {}) } : {}),
  }, ...(posting ? { body: form || JSON.stringify(body) } : {}) });
  const response = await runtime.dispatchFetch(url.href, { method: wire.method, headers: wire.headers, ...(wire.body ? { body: new Uint8Array(await wire.arrayBuffer()) } : {}) });
  const payload = await response.json();
  assert.equal(response.status, 200, `${route}: ${payload.code || ''} ${payload.error || ''}`);
  return payload;
}

async function stop() {
  if (stopping) return;
  stopping = true;
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  if (runtime) await runtime.dispose();
  console.log('Stopped isolated v021 browser host.');
}

try {
  const compiled = path.join(root, 'dist', 'server'), manifest = JSON.parse(await readFile(path.join(compiled, 'wrangler.json'), 'utf8'));
  assert.equal(manifest.main, 'index.js');
  await mkdir(path.join(root, 'outputs'), { recursive: true });
  assert.equal(await realpath(path.join(root, 'outputs')), path.join(await realpath(root), 'outputs'));
  await mkdir(runDirectory); // A new path is mandatory; no previous D1/R2 is copied or reused.
  const stateDirectory = path.join(runDirectory, 'state'); await mkdir(stateDirectory);
  const moduleFiles = (await filesBelow(compiled)).filter(name => /\.(m?js)$/u.test(name));
  moduleFiles.splice(moduleFiles.indexOf('index.js'), 1); moduleFiles.unshift('index.js');
  runtime = new Miniflare({ rootPath: root, name: 'qala-v021-browser-isolated', modulesRoot: compiled,
    modules: moduleFiles.map(name => ({ type: 'ESModule', path: path.join(compiled, name) })),
    compatibilityDate: manifest.compatibility_date, compatibilityFlags: manifest.compatibility_flags,
    host: '127.0.0.1', port: 0, cf: false, log: new Log(LogLevel.ERROR),
    d1Databases: { DB: 'qala-v021-browser-only-db' }, d1Persist: path.join(stateDirectory, 'd1'),
    r2Buckets: { BUCKET: 'qala-v021-browser-only-r2' }, r2Persist: path.join(stateDirectory, 'r2'),
    assets: { directory: path.resolve(compiled, manifest.assets.directory), binding: manifest.assets.binding, routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true } },
    outboundService: async () => new Response('External traffic disabled in synthetic browser QA.', { status: 502 }),
  });
  server = createServer(async (incoming, outgoing) => {
    try {
      const headers = new Headers();
      for (const [key, value] of Object.entries(incoming.headers)) if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(', ') : value);
      for (const key of ['host', 'connection', 'transfer-encoding', 'content-length']) headers.delete(key);
      headers.set('accept-encoding', 'identity');
      headers.set('oai-authenticated-user-id', people.x.principalId);
      headers.set('oai-authenticated-user-email', people.x.email);
      headers.delete('oai-authenticated-user-full-name'); headers.delete('oai-authenticated-user-full-name-encoding');
      const chunks = []; for await (const chunk of incoming) chunks.push(chunk);
      const bytes = Buffer.concat(chunks), method = incoming.method || 'GET';
      const response = await runtime.dispatchFetch(new URL(incoming.url || '/', origin).href, { method, headers, redirect: 'manual', ...(!['GET', 'HEAD'].includes(method) ? { body: bytes } : {}) });
      outgoing.statusCode = response.status;
      for (const [key, value] of response.headers) if (!['content-length', 'transfer-encoding', 'connection'].includes(key)) outgoing.setHeader(key, value);
      outgoing.end(method === 'HEAD' ? undefined : Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      outgoing.statusCode = 500; outgoing.setHeader('Content-Type', 'text/plain; charset=utf-8'); outgoing.end('Isolated browser proxy failed.');
      console.error(error.message);
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${server.address().port}`;
  const db = await runtime.getD1Database('DB');
  for (const name of (await readdir(path.join(root, 'drizzle'))).filter(name => /^\d+.*\.sql$/u.test(name)).sort()) {
    const sql = await readFile(path.join(root, 'drizzle', name), 'utf8');
    await db.batch(sql.split('--> statement-breakpoint').map(part => part.trim()).filter(Boolean).map(part => db.prepare(part)));
  }
  const owner = await api('/api/workspace', people.owner), workspaceId = owner.meta.workspaceId;
  await api('/api/workspace', people.x);
  const representations = [];
  for (const [label, organizationId, entityIds, selectedModules] of [
    ['А', 'org-manager', ['building-18', 'building-19'], modules],
    ['Б', 'org-lift', ['building-19', 'building-20'], modules.filter(section => !['technical', 'utilities', 'condition', 'facade'].includes(section))],
  ]) {
    await api('/api/workspace', people.owner, { workspaceId, body: { action: 'organization.assign', version: 0, assignment: { organizationId, entityIds, modules, validFrom: '2020-01-01T00:00:00.000Z', validTo: null, source: 'Синтетическое закрепление для браузерной проверки.' } } });
    const invitation = await api('/api/access', people.owner, { workspaceId, body: { action: 'invitation.create', invitation: { email: people.x.email, organizationId, entityIds, modules: selectedModules, role: 'manager', validTo: null } } });
    const accepted = await api('/api/invitations/accept', people.x, { body: { token: invitation.token } });
    const membershipId = accepted.membershipId;
    await api('/api/workspace', people.x, { workspaceId, membershipId, body: { action: 'request.submit', version: 0, clientSubmissionId: randomUUID(), input: { entityId: 'building-19', kind: 'general', title: `Браузерная проверка ${label}`, text: `Приватный вопрос представительства ${label}.`, applicantRelation: 'representative', relationBasis: 'Исключительно синтетический сценарий.' } } });
    const form = new FormData();
    form.set('file', new File([`QALA isolated browser original ${label}`], `browser-${label === 'А' ? 'a' : 'b'}.txt`, { type: 'text/plain' }));
    form.set('entityId', entityIds[0] === 'building-18' ? 'building-18' : 'building-20'); form.set('title', `Браузерный оригинал ${label}`); form.set('category', 'Проверка'); form.set('visibility', 'staff'); form.set('source', 'Синтетический сценарий'); form.set('dataClass', 'operational');
    await api('/api/documents', people.x, { workspaceId, membershipId, form });
    const organizationName = owner.state.entities.find(entity => entity.id === organizationId).name;
    const params = new URLSearchParams({ workspace: workspaceId, membershipId, organization: organizationId });
    representations.push({ label, organizationId, organizationName, membershipId, url: origin + '/#workspace/organizations?' + params });
  }
  const metadata = { format: 'qala-v021-isolated-browser-host-v1', startedAt, origin, runDirectory, stateDirectory, workspaceId, representations,
    compiledEntrySha256: createHash('sha256').update(await readFile(path.join(compiled, 'index.js'))).digest('hex'),
    identity: 'Synthetic person X is fixed server-side for browser requests. Application authentication/configuration is unchanged.',
    limitations: 'Local compiled application UI only; no hosted sign-in, email/SMS, real data or main project storage.' };
  await writeFile(path.join(runDirectory, 'host.json'), JSON.stringify(metadata, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ ready: true, metadata: path.join(runDirectory, 'host.json'), origin, representations }, null, 2));
  process.once('SIGINT', () => { void stop().then(() => process.exit(0)); });
  process.once('SIGTERM', () => { void stop().then(() => process.exit(0)); });
} catch (error) {
  console.error(error.stack || error.message); await stop(); process.exitCode = 1;
}
