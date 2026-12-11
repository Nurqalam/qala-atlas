import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AsyncLocalStorage } from 'node:async_hooks';
import net from 'node:net';
import { openNodeStorage, assertSafeDirectory } from './standalone-storage.mjs';
import { createLocalOperationLock } from './local-operation-lock.mjs';
import { createStandaloneAuth } from '../lib/standalone-auth.mjs';
import { startProdServer } from 'vinext/server/prod-server';

export async function startStandalone(options) {
  if (process.versions.node !== '24.22.3') throw new Error('Standalone profile requires Node 24.22.3');
  const { dataRoot, baseUrl, transport, outDir, host = '127.0.0.1', port = 3000 } = options;
  if (!['127.0.0.1', '::1'].includes(host) && !(host === '0.0.0.0' && process.env.QALA_CONTAINER === '1')) throw new Error('Listener must use loopback (container publishes only host loopback)');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Explicit valid port required');
  if (globalThis.__qalaStandalone) throw new Error('Only one standalone runtime per process');
  assertSafeDirectory(dataRoot);
  await new Promise((resolve,reject)=>{const probe=net.createServer();probe.once('error',()=>reject(new Error('Listener port is unavailable; existing processes are left untouched')));probe.listen(port,host,()=>probe.close(resolve));});
  const disk=fs.statfsSync(dataRoot);if(disk.bavail*disk.bsize<64*1024*1024) throw new Error('At least 64 MiB of available data space is required');
  const lock = createLocalOperationLock({ root: dataRoot, command: 'standalone-server', lockDirectory: dataRoot, lockName: 'runtime.lock' }); lock.acquire();
  let storage, server;
  try {
    storage = openNodeStorage(dataRoot);
    const { db, bucket } = storage;
    const installation = db.raw.prepare('SELECT * FROM qala_installation WHERE id=1').get();
    if (!installation || !db.raw.prepare('SELECT 1 FROM workspaces WHERE id=? AND owner_id=? AND initialized=1').get(installation.workspace_id, installation.owner_id)) throw new Error('Run standalone-bootstrap first; installation is not ready');
    const auth = createStandaloneAuth({ db, baseUrl, transport, ...(options.sessionTtlSeconds ? { sessionTtlSeconds: options.sessionTtlSeconds } : {}) });
    const requests = new AsyncLocalStorage();
    const runtime = { db, bucket, auth, installation: { ...installation, ownerPrincipalId: installation.owner_id, workspaceId: installation.workspace_id },
      currentIdentity: () => requests.getStore()?.identity ?? null,
      isRequest: () => !!requests.getStore(),
      bindings: { DB: db, BUCKET: bucket, ASSETS: { async fetch(request) {
        const url = new URL(typeof request === 'string' ? request : request.url);
        const relative = decodeURIComponent(url.pathname).replace(/^\//u, '');
        if (relative.includes('\\') || relative.split('/').some(part => part === '..' || part === '.')) return new Response(null, { status: 404 });
        const target = path.resolve(outDir, 'client', relative);
        if (!target.startsWith(path.resolve(outDir, 'client') + path.sep)) return new Response(null, { status: 404 });
        try { const info = fs.lstatSync(target); if (!info.isFile() || info.isSymbolicLink()) return new Response(null, { status: 404 }); return new Response(fs.readFileSync(target)); }
        catch (error) { if (error.code === 'ENOENT') return new Response(null, { status: 404 }); throw error; }
      } } },
      async handleRequest(incoming, context, handler) {
        try {
          // The operator's URL is authoritative. Request/proxy headers cannot
          // choose transport, redirects, identity provider or admin mode.
          const url = new URL(incoming.url);
          const request = new Request(new URL(url.pathname + url.search, baseUrl), incoming);
          auth.checkRequest(request);
          const identity = auth.identity(request.headers);
          const pathname = new URL(request.url).pathname;
          if (pathname === '/api/health/live') return Response.json({ live: true }, { headers: { 'Cache-Control': 'no-store' } });
          if (pathname === '/api/health/ready') {
            const ready = !!db.raw.prepare("SELECT 1 FROM auth_accounts WHERE admin=1 AND status='active' AND password_hash IS NOT NULL").get() && db.raw.prepare('PRAGMA quick_check').get().quick_check === 'ok';
            await bucket.list({ limit: 1 });
            return Response.json({ ready, database: true, originals: true, auth: ready, profile: 'standalone-node', mode: installation.mode }, { status: ready ? 200 : 503, headers: { 'Cache-Control': 'no-store' } });
          }
          // No automatic email-based claim of imported identities/invitations.
          if (pathname === '/api/invitations/accept') return Response.json({ code: 'EXPLICIT_PRINCIPAL_LINK_REQUIRED', error: 'Связь с прежней личностью задаёт оператор.' }, { status: 403 });
          const publicPage = ['/login', '/admin/login', '/activate'].includes(pathname);
          const publicLoginLogo = pathname === '/brand/QALA_Atlas_approved_logo.png'
            && (request.method === 'GET' || request.method === 'HEAD');
          if (!identity && !publicPage && !publicLoginLogo && !pathname.startsWith('/api/auth/')) {
            if (pathname.startsWith('/api/')) return Response.json({ code: 'AUTH_REQUIRED', error: 'Войдите в аккаунт.' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
            return Response.redirect(new URL('/login', baseUrl), 303);
          }
          if (identity && pathname.startsWith('/admin') && pathname !== '/admin/login' && !identity.admin) return new Response('Требуется администратор', { status: 403 });
          return await requests.run({ identity, request }, async () => {
            const response = typeof handler === 'function' ? await handler(request, context) : await handler.fetch(request, runtime.bindings, context);
            if (identity && !pathname.startsWith('/api/auth/')) auth.assertSession(identity);
            response.headers.set('Cache-Control', 'no-store'); response.headers.set('X-Content-Type-Options', 'nosniff');
            return response;
          });
        } catch (error) {
          const status = Number.isInteger(error.status) ? error.status : 500;
          if (status === 500) console.error('Standalone request failed');
          return Response.json({ code: error.code ?? 'SERVER_ERROR', error: status < 500 ? error.message : 'Сервис временно недоступен.' }, { status, headers: { 'Cache-Control': 'no-store' } });
        }
      },
    };
    db.setGuard(() => {
      const request = requests.getStore();
      if (request) auth.assertSession(request.identity);
    });
    globalThis.__qalaStandalone = runtime;
    const started = await startProdServer({ outDir, rscEntryPath: path.join(outDir, 'server/standalone-entry.mjs'), host, port, silent: true });
    server = started.server;
    // Vinext serves build assets before invoking the RSC entry. Ordinary public
    // files go through the RSC entry and its static-file signal. Enforce the
    // request boundary at the listener for both paths.
    const listeners = server.listeners('request'); server.removeAllListeners('request');
    server.on('request', (req, res) => {
      try {
        if (!req.url?.startsWith('/') || req.url.startsWith('//')) throw new Error('Bad request path');
        const probe = new Request(new URL(req.url, baseUrl), { method: req.method, headers: req.headers });
        auth.checkRequest(probe);
        for (const listener of listeners) listener.call(server, req, res);
      } catch (error) { res.writeHead(error.status ?? 400, { 'Cache-Control': 'no-store' }); res.end('Request rejected'); }
    });
    return { server, port: started.port, runtime, async close() { await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); storage.close(); delete globalThis.__qalaStandalone; lock.release(); } };
  } catch (error) { if (server) await new Promise(resolve => server.close(resolve)); storage?.close(); delete globalThis.__qalaStandalone; lock.release(); throw error; }
}
async function main() {
  const config = process.env.QALA_CONFIG ? JSON.parse(fs.readFileSync(process.env.QALA_CONFIG, 'utf8')) : {};
  const root = fileURLToPath(new URL('../', import.meta.url));
  let outDir = process.env.QALA_DIST_DIR ?? config.outDir;
  if (!outDir) {
    if (fs.existsSync(path.join(root, 'dist-node/server/standalone-entry.mjs'))) outDir = path.join(root, 'dist-node');
    else outDir = JSON.parse(fs.readFileSync(path.join(root, 'outputs/latest-build-node.json'), 'utf8')).artifact.root;
  }
  const instance = await startStandalone({ dataRoot: process.env.QALA_DATA_DIR ?? config.dataRoot, baseUrl: process.env.QALA_BASE_URL ?? config.baseUrl, transport: process.env.QALA_TRANSPORT ?? config.transport, host: process.env.QALA_LISTEN_HOST ?? config.host ?? '127.0.0.1', port: Number(process.env.QALA_PORT ?? config.port ?? 3000), outDir: path.resolve(outDir),sessionTtlSeconds:config.sessionTtlSeconds });
  console.log(JSON.stringify({ ready: true, profile: 'standalone-node', mode: instance.runtime.installation.mode, url: process.env.QALA_BASE_URL ?? config.baseUrl, port: instance.port, pid: process.pid }));
  let closing = false;
  const close = async () => { if (closing) return; closing = true; try { await instance.close(); process.exitCode = 0; } catch { process.exitCode = 1; } };
  process.on('SIGINT', close); process.on('SIGTERM', close); process.on('message', message => { if (message === 'shutdown') void close().then(() => process.disconnect?.()); });
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
