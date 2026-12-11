import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalOperationLock, processIsAlive } from '../scripts/local-operation-lock.mjs';
import { absoluteLocalPath, fingerprintTree, unredirectedPath } from '../scripts/local-archive.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, 'outputs', 'archive-launcher-tests-' + randomUUID());
await fs.mkdir(output, { recursive: true });
async function directory(label: string) { const value = path.join(output, label); await fs.mkdir(value); return value; }
async function deadPid() { const child = spawn(process.execPath, ['-e', ''], { windowsHide: true }); const pid = child.pid!; await new Promise(resolve => child.once('exit', resolve)); return pid; }
async function stop(child: ReturnType<typeof spawn>) { if (child.exitCode !== null || child.signalCode !== null) return; const exited = new Promise(resolve => child.once('exit', resolve)); child.kill('SIGTERM'); await exited; }
async function holder(instance: string) {
  const child = spawn(process.execPath, [path.join(instance, 'scripts/local-project.mjs'), 'update-lock'], { cwd: instance, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_CF_FETCH_ENABLED: 'false' } });
  let text = '';
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGTERM'); reject(Error('update-lock did not become ready')); }, 15000);
    child.stdout!.on('data', bytes => { text += bytes; if (text.includes('Блокировка ручного обновления удерживается')) { clearTimeout(timer); resolve(); } });
    child.stderr!.on('data', bytes => { text += bytes; });
    child.once('exit', code => { clearTimeout(timer); reject(Error('update-lock exited: ' + code + '\n' + text)); });
    child.once('error', reject);
  });
  return child;
}
async function launcherFixture(label: string) {
  const instance = await directory(label);
  await fs.mkdir(path.join(instance, 'scripts')); await fs.mkdir(path.join(instance, '.openai'));
  for (const name of ['local-project.mjs', 'local-operation-lock.mjs', 'execution-profile.mjs', 'tool-environment.mjs']) await fs.copyFile(path.join(root, 'scripts', name), path.join(instance, 'scripts', name));
  for (const name of ['package.json', 'package-lock.json', 'vite.config.ts', 'scripts/wrangler.local.jsonc', '.openai/hosting.json']) { await fs.copyFile(path.join(root, name), path.join(instance, name)); }
  return instance;
}
async function archiveGuardFixture(label: string) {
  const instance = await directory(label);
  await fs.mkdir(path.join(instance, 'scripts'));
  for (const name of ['local-archive.mjs', 'local-operation-lock.mjs', 'package-local-project.mjs']) await fs.copyFile(path.join(root, 'scripts', name), path.join(instance, 'scripts', name));
  return instance;
}

test('shared local lock validates real PID and refuses invalid PID values', () => {
  assert.equal(processIsAlive(process.pid), true);
  for (const pid of [0, -1, NaN, 1.5, undefined, '100']) assert.throws(() => processIsAlive(pid), /PID/u);
});
test('shared lock refuses another live owner without changing its bytes', async () => {
  const instance = await directory('live-owner'), first = createLocalOperationLock({ root: instance, command: 'backup', registerExit: false }), second = createLocalOperationLock({ root: instance, command: 'restore', registerExit: false });
  first.acquire(); const before = await fs.readFile(first.filename);
  try { assert.throws(() => second.acquire(), /PID/u); assert.deepEqual(await fs.readFile(first.filename), before); } finally { first.release(); }
  await assert.rejects(fs.stat(first.filename), { code: 'ENOENT' });
});
test('dead owner with a live child still excludes every new operation', async () => {
  const instance = await directory('live-child'); await fs.mkdir(path.join(instance, '.sites-runtime'));
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { windowsHide: true });
  const filename = path.join(instance, '.sites-runtime/local-operation.lock');
  await fs.writeFile(filename, JSON.stringify({ pid: await deadPid(), childPid: child.pid, command: 'start', token: 'fixture' })); const before = await fs.readFile(filename);
  try { assert.throws(() => createLocalOperationLock({ root: instance, command: 'backup', registerExit: false }).acquire(), /PID/u); assert.deepEqual(await fs.readFile(filename), before); } finally { await stop(child); }
});
test('stale owner is recovered exclusively and leaves no recovery marker', async () => {
  const instance = await directory('dead-owner'); await fs.mkdir(path.join(instance, '.sites-runtime'));
  await fs.writeFile(path.join(instance, '.sites-runtime/local-operation.lock'), JSON.stringify({ pid: await deadPid(), command: 'start', token: 'old' }));
  const lock = createLocalOperationLock({ root: instance, command: 'backup', registerExit: false }); lock.acquire();
  const live = JSON.parse(await fs.readFile(lock.filename, 'utf8')); assert.equal(live.token, lock.token); assert.equal(live.command, 'backup');
  await assert.rejects(fs.stat(path.join(instance, '.sites-runtime/local-operation-recovery.lock')), { code: 'ENOENT' }); lock.release();
});
test('corrupt lock is preserved rather than treated as a stale process', async () => {
  const instance = await directory('corrupt'); await fs.mkdir(path.join(instance, '.sites-runtime'));
  const filename = path.join(instance, '.sites-runtime/local-operation.lock'), bytes = Buffer.from('{"pid":"wrong"}'); await fs.writeFile(filename, bytes);
  assert.throws(() => createLocalOperationLock({ root: instance, command: 'backup', registerExit: false }).acquire(), /PID/u); assert.deepEqual(await fs.readFile(filename), bytes);
});
test('release cannot erase a replacement token or a still-running tracked child', async () => {
  const instance = await directory('release-child'), lock = createLocalOperationLock({ root: instance, command: 'start', registerExit: false }); lock.acquire();
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { windowsHide: true }); lock.trackChild(child); lock.release(); assert.equal(JSON.parse(await fs.readFile(lock.filename, 'utf8')).childPid, child.pid);
  await stop(child); lock.untrackChild(child); lock.release(); await assert.rejects(fs.stat(lock.filename), { code: 'ENOENT' });
  const replaced = createLocalOperationLock({ root: instance, command: 'backup', registerExit: false }); replaced.acquire(); await fs.writeFile(replaced.filename, JSON.stringify({ pid: process.pid, token: 'replacement' })); replaced.release(); assert.equal(JSON.parse(await fs.readFile(replaced.filename, 'utf8')).token, 'replacement');
});
test('real update guard holds before dependencies and blocks actual start/prepare/check/archive entrypoints', async () => {
  const instance = await launcherFixture('update'); const child = await holder(instance);
  try {
    const before = await fs.readFile(path.join(instance, '.sites-runtime/local-operation.lock'));
    for (const command of ['start', 'prepare', 'check', 'update-lock']) {
      const result = spawnSync(process.execPath, [path.join(instance, 'scripts/local-project.mjs'), command], { cwd: instance, encoding: 'utf8', windowsHide: true, timeout: 10000 });
      assert.equal(result.status, 1); assert.match(result.stderr, /PID/u); assert.deepEqual(await fs.readFile(path.join(instance, '.sites-runtime/local-operation.lock')), before);
    }
    const archive = spawnSync(process.execPath, [path.join(root, 'scripts/local-archive.mjs'), 'backup', '--source', instance, '--output', path.join(output, 'locked.zip'), '--operation-id', randomUUID()], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 10000 });
    assert.equal(archive.status, 1); assert.match(archive.stderr, /PID/u);
    await assert.rejects(fs.stat(path.join(instance, 'node_modules')), { code: 'ENOENT' }); await assert.rejects(fs.stat(path.join(instance, '.wrangler')), { code: 'ENOENT' });
  } finally { await stop(child); }
});
test('a killed real update guard permits a later guard only after PID death is confirmed', async () => {
  const instance = await launcherFixture('interrupted-update'), first = await holder(instance); const oldPid = first.pid; await stop(first); assert.equal(processIsAlive(oldPid), false);
  const second = await holder(instance); try { const lock = JSON.parse(await fs.readFile(path.join(instance, '.sites-runtime/local-operation.lock'), 'utf8')); assert.equal(lock.pid, second.pid); assert.notEqual(lock.pid, oldPid); } finally { await stop(second); }
});
test('operator paths reject relative, root, UNC and ADS inputs before any file operation', () => {
  for (const value of ['relative.zip', '', path.parse(root).root, '\\\\server\\share\\file.zip', path.join(output, 'file.zip:secret')]) assert.throws(() => absoluteLocalPath(value, 'Проверка'));
  assert.equal(absoluteLocalPath(path.join(output, 'new.zip'), 'Проверка'), path.join(output, 'new.zip'));
});
test('result fingerprint excludes only its exact internal receipt and detects any data change', async () => {
  const instance = await directory('fingerprint'); await fs.mkdir(path.join(instance, '.sites-runtime')); await fs.writeFile(path.join(instance, 'data'), 'original');
  const before = await fingerprintTree(instance, { omitRestoreReceipt: true }); await fs.writeFile(path.join(instance, '.sites-runtime/local-restore-receipt.json'), 'receipt'); assert.deepEqual(await fingerprintTree(instance, { omitRestoreReceipt: true }), before);
  await fs.writeFile(path.join(instance, 'other-receipt.json'), 'other'); assert.notEqual((await fingerprintTree(instance, { omitRestoreReceipt: true })).sha256, before.sha256);
  assert.equal(await unredirectedPath(path.join(instance, 'absent'), false), path.join(instance, 'absent'));
});
test('real CLI rejects duplicate options without starting a state operation', () => {
  const result = spawnSync(process.execPath, [path.join(root, 'scripts/local-archive.mjs'), 'restore', '--target', path.join(output, 'a'), '--target', path.join(output, 'b')], { cwd: root, encoding: 'utf8', windowsHide: true }); assert.equal(result.status, 1); assert.match(result.stderr, /повторный/u);
});
test('backup refuses a log placed inside the source before touching its state', async () => {
  const instance = await directory('log-source'); await fs.mkdir(path.join(instance, '.wrangler')); await fs.writeFile(path.join(instance, '.wrangler/sentinel'), 'untouched'); const before = await fingerprintTree(instance);
  const result = spawnSync(process.execPath, [path.join(root, 'scripts/local-archive.mjs'), 'backup', '--source', instance, '--output', path.join(output, 'log-source.zip'), '--log', path.join(instance, '.wrangler/log.json')], { cwd: root, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 1); assert.match(result.stderr, /Журнал должен находиться вне/u); assert.deepEqual(await fingerprintTree(instance), before);
});
for (const command of ['validate', 'restore']) test(`real ${command} refuses a log inside an existing target without modifying that target`, async () => {
  const instance = await directory('log-target-' + command), archive = path.join(output, 'log-target-' + command + '.zip'); await fs.writeFile(path.join(instance, 'sentinel'), 'untouched'); await fs.writeFile(archive, 'not examined before log denial'); const before = await fingerprintTree(instance);
  const tool = command === 'restore' ? await archiveGuardFixture('log-target-restore-tool') : root;
  const result = spawnSync(process.execPath, [path.join(tool, 'scripts/local-archive.mjs'), command, '--archive', archive, '--target', instance, '--log', path.join(instance, 'new.json')], { cwd: tool, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 1); assert.match(result.stderr, /Журнал должен находиться вне конечной/u); assert.deepEqual(await fingerprintTree(instance), before);
});
test('Windows archive launcher executes the real CLI and propagates live-lock refusal', { skip: process.platform !== 'win32' }, async () => {
  const instance = await launcherFixture('windows-launcher'), child = await holder(instance);
  try {
    const command = `""${path.join(root, 'BACKUP_QALA.cmd')}" --source "${instance}" --output "${path.join(output, 'windows-locked.zip')}" --operation-id windows-lock-test"`;
    const result = spawnSync('cmd.exe', ['/d', '/s', '/c', command], { cwd: root, encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true, timeout: 15000 });
    assert.equal(result.status, 1, result.stdout + result.stderr); assert.match(result.stderr, /PID/u);
  } finally { await stop(child); }
});
