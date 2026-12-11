import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { execFileSync, fork } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
export const root = fileURLToPath(new URL('../', import.meta.url));
export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export async function freePort() {
  return new Promise((resolve, reject) => { const probe = net.createServer(); probe.once('error', reject); probe.listen(0, '127.0.0.1', () => { const port = probe.address().port; probe.close(() => resolve(port)); }); });
}
function windowsCreationTime(pid) {
  if (process.platform !== 'win32') return null;
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  const command = `$owned=Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if($owned){$owned.StartTime.ToUniversalTime().ToString("o")}; exit 0`;
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', windowsHide: true }).trim() || null;
}
export async function createCaspianClient({ dataRoot, outDir, output, port, workspaceId, accounts, trackProcessIdentity = false }) {
  port ??= await freePort();
  const base = 'http://127.0.0.1:' + port, requests = [], processes = [], cookies = {}, logs = [];
  const config = path.join(output, 'runtime-config.json');
  await fs.mkdir(output, { recursive: true });
  await fs.writeFile(config, JSON.stringify({ dataRoot, outDir, baseUrl: base, transport: 'loopback', host: '127.0.0.1', port }));
  let child;
  function event(name) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); reject(Error('Production runtime timeout: ' + name)); }, 60000);
      const message = value => { if (value.event === name) { cleanup(); resolve(value); } };
      const exit = () => { cleanup(); reject(Error('Production runtime exited before ' + name)); };
      function cleanup() { clearTimeout(timer); child.off('message', message); child.off('exit', exit); }
      child.on('message', message); child.once('exit', exit);
    });
  }
  async function start() {
    assert.ok(!child); const startedAt = new Date().toISOString();
    child = fork(path.join(root, 'scripts/caspian-runtime-host.mjs'), [config], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    for (const stream of ['stdout', 'stderr']) child[stream].on('data', bytes => logs.push({ stream, text: bytes.toString('utf8'), at: new Date().toISOString() }));
    const ready = await event('ready');
    const processReceipt = { pid: ready.pid, startedAt, readyAt: new Date().toISOString(), stoppedAt: null };
    processes.push(processReceipt);
    if (trackProcessIdentity && process.platform === 'win32') {
      processReceipt.windowsCreationTimeUtc = windowsCreationTime(ready.pid);
      assert.ok(processReceipt.windowsCreationTimeUtc, 'The ready process has no Windows creation time');
    }
  }
  async function stop() {
    if (!child) return;
    if (child.exitCode !== null) { child = null; throw Error('Production runtime exited unexpectedly'); }
    const closed = event('closed'), current = child, exited = new Promise(resolve => current.once('exit', resolve));
    current.send('shutdown'); await closed;
    const exitCode = await exited;
    child = null;
    const processReceipt = processes.at(-1);
    if (processReceipt?.pid === current.pid) {
      processReceipt.stoppedAt = new Date().toISOString();
      if (trackProcessIdentity) {
        processReceipt.exitCode = exitCode;
        assert.equal(exitCode, 0, 'Local production host did not exit cleanly');
        if (process.platform === 'win32') {
          processReceipt.windowsCreationTimeAfterStopUtc = windowsCreationTime(current.pid);
          processReceipt.originalProcessGone = processReceipt.windowsCreationTimeAfterStopUtc !== processReceipt.windowsCreationTimeUtc;
          assert.ok(processReceipt.originalProcessGone, 'Original Windows process remains active');
        }
      }
    }
  }
  async function call(route, { person = 'admin', body, form, status = 200, binary = false, selector = true, method, headers = {} } = {}) {
    const url = new URL(route, base);
    if (selector && route.startsWith('/api/') && !/^\/api\/(auth|admin|health)/u.test(route)) url.searchParams.set('workspaceId', workspaceId);
    const posting = body !== undefined || form !== undefined;
    const response = await fetch(url, { method: method ?? (posting ? 'POST' : 'GET'), redirect: 'manual', headers: { ...(cookies[person] ? { cookie: cookies[person] } : {}), ...(posting ? { Origin: base, ...(!form ? { 'Content-Type': 'application/json' } : {}) } : {}), ...headers }, ...(posting ? { body: form ?? JSON.stringify(body) } : {}), signal: AbortSignal.timeout(60000) });
    const bytes = new Uint8Array(await response.arrayBuffer()), type = response.headers.get('content-type') ?? '';
    const payload = binary ? bytes : type.includes('json') ? JSON.parse(new TextDecoder().decode(bytes)) : new TextDecoder().decode(bytes);
    requests.push({ at: new Date().toISOString(), method: posting ? 'POST' : 'GET', path: url.pathname + url.search, actor: person, status: response.status, expected: status, bytes: bytes.length, ...(payload?.code ? { code: payload.code } : {}), ...(body && !/^\/api\/(auth|admin)/u.test(route) ? { command: body } : {}) });
    assert.ok((Array.isArray(status) ? status : [status]).includes(response.status), `${person} ${route}: ${response.status} ${payload?.code ?? ''} ${payload?.error ?? ''}; expected ${status}`);
    return { payload, response };
  }
  async function login(person, status = 200) { const result = await call('/api/auth/' + (person === 'admin' ? 'admin-login' : 'login'), { person: 'anonymous', selector: false, body: accounts[person], status }); if(result.response.status===200) cookies[person] = result.response.headers.get('set-cookie').split(';')[0]; return result.payload.account; }
  const get = async (person = 'admin', options = {}) => (await call('/api/workspace', { person, ...options })).payload;
  const mutate = async (body, person = 'admin', status = 200) => (await call('/api/workspace', { body, person, status })).payload;
  async function upload({ entityId, filename, bytes, title, category = 'Учебный документ', person = 'admin', visibility = 'staff', workId, revisionOf, links, source = 'Учебный набор Каспий 0.28. Все сведения вымышлены.' }) {
    const form = new FormData();
    form.set('file', new File([bytes], filename)); form.set('clientSubmissionId', randomUUID());
    if (revisionOf) {
      for (const [key, value] of Object.entries({ revisionOf: revisionOf.id, expectedHeadId: revisionOf.id, expectedVersion: revisionOf.version, reason: 'Уточнение учебного оригинала с сохранением предыдущей редакции' })) form.set(key, String(value));
    } else for (const [key, value] of Object.entries({ entityId, title: title ?? filename, category, visibility, dataClass: 'operational', source, ...(workId ? { workId } : {}) })) form.set(key, value);
    let result = (await call('/api/documents', { person, form })).payload;
    let document = result.state.documents.find(item => item.id === result.documentId); assert.ok(document);
    assert.equal(document.sha256, sha(bytes)); assert.equal(document.size, bytes.length); assert.equal(sha((await call('/api/documents/' + document.id, { person, binary: true })).payload), sha(bytes)); assert.equal(document.demo, false);
    if (links?.length) { result = await mutate({ action: 'document.links', id: document.id, version: document.version, linkedRecordIds: links, reason: 'Связь оригинала с учебным кейсом' }, person); document = result.state.documents.find(item => item.id === document.id); }
    return document;
  }
  async function flush() { await fs.writeFile(path.join(output, 'http.json'), JSON.stringify({ requests, processes, logs, ownedProcessesStopped: !child, secretsLogged: false }, null, 2)); }
  return { start, stop, call, login, get, mutate, upload, requests, processes, cookies, flush, base };
}
