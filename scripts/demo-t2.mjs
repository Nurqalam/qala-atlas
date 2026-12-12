import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { freePort } from './caspian-http-client.mjs';
import { buildDistrict } from './district-build.mjs';
import { createLocalOperationLock } from './local-operation-lock.mjs';
import { inventory } from './operations-verify.mjs';

const script = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(script), '..');
const runtime = path.join(root, '.sites-runtime', 't2');
const pinnedNode = '24.22.3';
const npm = process.env.npm_execpath;

async function runNode(args, { cwd = root, lock, extraEnv } = {}) {
  const env = { ...process.env, ...extraEnv };
  const pathKeys = Object.keys(env).filter(key => key.toLowerCase() === 'path');
  for (const key of pathKeys.length ? pathKeys : ['PATH']) {
    env[key] = [path.dirname(process.execPath), env[key]].filter(Boolean).join(path.delimiter);
  }
  const child = spawn(process.execPath, args, { cwd, env, stdio: 'inherit', windowsHide: true });
  const exited = once(child, 'exit');
  let interrupted = false;
  const stopChild = () => { interrupted = true; child.kill('SIGINT'); };
  process.on('SIGINT', stopChild);
  process.on('SIGTERM', stopChild);
  try {
    lock?.trackChild(child);
    const [code, signal] = await exited;
    if (interrupted || code === 130 || signal === 'SIGINT') throw new DOMException('Запуск остановлен', 'AbortError');
    if (code !== 0) throw new Error(path.basename(args[0]) + ' завершился с кодом ' + (code ?? signal));
  } finally {
    process.off('SIGINT', stopChild);
    process.off('SIGTERM', stopChild);
    lock?.untrackChild(child.pid);
  }
}

async function readState(filename) {
  try {
    return JSON.parse(await fs.readFile(filename, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

async function writeState(filename, value) {
  const temporary = filename + '.' + randomBytes(8).toString('hex') + '.tmp';
  await fs.writeFile(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
  await fs.rename(temporary, filename);
}

async function ensureDependencies(lock) {
  const lockfile = await fs.readFile(path.join(root, 'package-lock.json'));
  const lockHash = createHash('sha256').update(lockfile).digest('hex');
  const platform = [process.platform, process.arch, process.versions.node].join('/');
  const filename = path.join(runtime, 'install.json');
  const installed = await readState(filename);
  if (installed?.lockHash === lockHash && installed.platform === platform &&
      ['vite/bin/vite.js', 'vinext/dist/cli.js'].every(file => existsSync(path.join(root, 'node_modules', file)))) return;
  console.log('Устанавливаю зависимости QALA Atlas');
  await runNode([npm, 'run', 'install:ci'], { lock });
  await writeState(filename, { lockHash, platform });
}

async function prepareDemo(lock) {
  const sourceArchive = !existsSync(path.join(root, '.git'));
  const { sourceTreeSha256 } = await inventory(root, { sourceArchive });
  const filename = path.join(runtime, 'prepared.json');
  const cached = await readState(filename);
  if (cached?.sourceTreeSha256 === sourceTreeSha256 && /^run-[A-Za-z0-9]{6}$/.test(cached.run)) {
    const directory = path.join(runtime, cached.run, 'build');
    const receipt = path.join(directory, 'build.json');
    const previous = await readState(receipt);
    const stage = path.join(directory, 's');
    const profile = path.join(stage, '.selfhost-test-v029-caspian');
    if (previous?.stage === stage && ['CASPIAN_PROFILE.json', 'LOCAL_TEST_CREDENTIALS.json']
      .every(file => existsSync(path.join(profile, file)))) {
      return { stage, receipt };
    }
  }
  const run = await fs.mkdtemp(path.join(runtime, 'run-'));
  const output = path.join(run, 'build');
  console.log('Собираю локальное приложение');
  const build = await buildDistrict('node', { output, sourceArchive });
  if (build.exitCode !== 0) throw new Error('Сборка завершилась с ошибкой. Журнал находится в ' + output);

  console.log('Создаю учебный профиль и готовлю сценарий Т-2');
  await runNode([path.join(build.stage, 'scripts/prepare-caspian-029.mjs'), 'fresh-install', '--build', build.receipt, '--publish'],
    { cwd: build.stage, lock });
  await runNode([path.join(build.stage, 'scripts/prepare-t2-water-demo.mjs'), '--build', build.receipt],
    { cwd: build.stage, lock });

  await writeState(filename, { sourceTreeSha256: build.source.treeSha256, run: path.basename(run) });
  return build;
}

function openBrowser(url, onError) {
  const command = process.platform === 'win32' ? 'rundll32.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
  const child = spawn(command, args, { stdio: 'ignore', detached: true, windowsHide: true });
  child.once('error', onError);
  child.once('exit', code => { if (code) onError(); });
  child.unref();
}

// Transfer a normal session cookie to the browser on the same loopback host.
// The short-lived URL is used once and never contains the account password.
async function openDemoSession(baseUrl, target, account, onError) {
  const tokenPath = '/' + randomBytes(32).toString('hex');
  let used = false;
  const bridge = createServer(async (req, res) => {
    const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
    if (used || req.method !== 'GET' || req.url !== tokenPath || req.headers.host !== '127.0.0.1:' + bridge.address()?.port) {
      res.writeHead(404, headers).end();
      return;
    }
    used = true;
    try {
      const login = await fetch(baseUrl + '/api/auth/admin-login', {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10_000),
        headers: { Origin: baseUrl, 'Content-Type': 'application/json' },
        body: JSON.stringify(account),
      });
      const cookie = login.headers.get('set-cookie');
      await login.body?.cancel();
      if (!login.ok || !cookie) throw new Error('Учебный вход недоступен');
      res.writeHead(303, { ...headers, 'Set-Cookie': cookie, Location: target }).end();
    } catch {
      res.writeHead(303, { ...headers, Location: baseUrl + '/admin/login' }).end();
      onError();
    } finally {
      close();
    }
  });
  const close = () => { clearTimeout(expiration); bridge.close(); };
  const expiration = setTimeout(() => { close(); if (!used) onError(); }, 60_000);
  expiration.unref();
  bridge.listen(0, '127.0.0.1');
  try {
    await once(bridge, 'listening');
    openBrowser('http://127.0.0.1:' + bridge.address().port + tokenPath, () => { close(); onError(); });
    return close;
  } catch (error) {
    close();
    throw error;
  }
}

async function showDemo({ stage, receipt }, noOpen) {
  const importStageScript = name => import(pathToFileURL(path.join(stage, 'scripts', name)).href);
  const { startCaspian029 } = await importStageScript('start-caspian-029.mjs');
  const { caspian029DataRoot, loadCaspianAccounts } = await importStageScript('caspian-029-profile.mjs');
  const credentialFile = path.join(caspian029DataRoot, 'LOCAL_TEST_CREDENTIALS.json');
  const { admin } = await loadCaspianAccounts(credentialFile);
  const { instance, baseUrl, marker } = await startCaspian029({ receipt, port: await freePort() });
  const query = new URLSearchParams({ building: 'synthetic:caspian-v028:CS28-H2', workspace: marker.workspaceId });
  const target = baseUrl + '/#aktau/city?' + query;
  const manualLogin = () => {
    console.log('Вход вручную ' + baseUrl + '/admin/login');
    console.log('Учебная учётная запись admin указана в ' + credentialFile);
  };
  let closeBridge;
  let stop;
  const stopped = new Promise(resolve => { stop = resolve; });
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const health = await fetch(baseUrl + '/api/health/ready', { signal: AbortSignal.timeout(10_000) });
    if (!health.ok) throw new Error('Учебный сервер не подтвердил готовность');
    await health.body?.cancel();
    console.log('Демо Т-2 ' + target);
    console.log('Для остановки нажмите Ctrl+C в терминале.');
    if (noOpen) manualLogin();
    else {
      try { closeBridge = await openDemoSession(baseUrl, target, admin, manualLogin); }
      catch { manualLogin(); }
    }
    await stopped;
  } finally {
    closeBridge?.();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    await instance.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== '--no-open')) throw new Error('Используйте npm run demo:t2');
  if (!npm) throw new Error('Запустите npm run demo:t2 из распакованной папки проекта');
  if (process.versions.node !== pinnedNode) {
    if (process.env.QALA_T2_RUNTIME_SELECTED) throw new Error('npm не смог запустить Node.js ' + pinnedNode);
    console.log('Подключаю Node.js ' + pinnedNode + ' для учебного профиля');
    await runNode([npm, 'exec', '--yes', '--package=node@' + pinnedNode, '--', 'node', script, ...args],
      { extraEnv: { QALA_T2_RUNTIME_SELECTED: '1' } });
    return;
  }
  const { assertSafeDirectory } = await import('./standalone-storage.mjs');
  assertSafeDirectory(runtime, { create: true });
  const lock = createLocalOperationLock({ root, command: 'демо Т-2', lockDirectory: runtime, lockName: 'demo.lock' });
  lock.acquire();
  try {
    await ensureDependencies(lock);
    const prepared = await prepareDemo(lock);
    await showDemo(prepared, args.includes('--no-open'));
  } finally {
    lock.release();
  }
}

try {
  await main();
} catch (error) {
  if (error.name === 'AbortError') process.exitCode = 130;
  else {
    console.error(error.message);
    process.exitCode = 1;
  }
}
