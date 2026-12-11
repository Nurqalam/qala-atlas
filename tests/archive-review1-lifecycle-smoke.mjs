// Real CLI processes, abrupt interruption and publication collisions. No test hooks in product code.
import assert from 'node:assert/strict';
import { createReviewTool } from './archive-review1-tool.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { archiveStagePath, fingerprintTree } from '../scripts/local-archive.mjs';
import { serializeArchive, validateArchive } from '../scripts/local-archive-format.mjs';

const root = fileURLToPath(new URL('../', import.meta.url)), args = process.argv.slice(2), options = {};
for (let i = 0; i < args.length; i += 2) { assert.ok(['--archive', '--source', '--output'].includes(args[i])); assert.ok(args[i + 1]); options[args[i].slice(2)] = args[i + 1]; }
assert.ok(options.archive && options.source, '--archive and --source are required');
const archive = path.resolve(options.archive), inputSource = path.resolve(options.source), output = path.resolve(options.output || path.join(root, 'outputs/archive-lifecycle-' + randomUUID()));
assert.ok(output.startsWith(path.join(root, 'outputs/archive-'))); await fs.mkdir(output); const tool = path.join(output, 't'); await createReviewTool(tool);
const raw = [], checks = [], startedAt = new Date().toISOString(), active = new Set();
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const exists = async name => { try { await fs.stat(name); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } };
const save = async () => { await fs.writeFile(path.join(output, 'raw-commands.json'), JSON.stringify(raw, null, 2) + '\n'); };
function start(label, argv) {
  const began = new Date().toISOString(), child = spawn(process.execPath, [path.join(tool, 'scripts/local-archive.mjs'), ...argv], { cwd: tool, windowsHide: true, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_CF_FETCH_ENABLED: 'false' }, stdio: ['ignore', 'pipe', 'pipe'] });
  active.add(child); let stdout = '', stderr = '';
  child.stdout.on('data', bytes => { stdout += bytes; }); child.stderr.on('data', bytes => { stderr += bytes; });
  const done = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code, signal) => { active.delete(child); const result = { label, command: [process.execPath, path.join(tool, 'scripts/local-archive.mjs'), ...argv], pid: child.pid, startedAt: began, finishedAt: new Date().toISOString(), exitCode: code, signal, stdout, stderr }; raw.push(result); resolve(result); }); });
  return { child, done };
}
async function run(label, argv, expected = 0) { const result = await start(label, argv).done; await save(); assert.equal(result.exitCode, expected, label + '\n' + result.stderr); return result; }
async function waitFor(name, handle) {
  const until = Date.now() + 90000;
  while (Date.now() < until) { if (await exists(name)) return; if (handle.child.exitCode !== null || handle.child.signalCode !== null) throw Error('Process ended before barrier: ' + name); await new Promise(resolve => setTimeout(resolve, 2)); }
  throw Error('Timed out waiting for filesystem barrier: ' + name);
}
async function interrupt(handle) {
  if (handle.child.exitCode !== null || handle.child.signalCode !== null) return;
  if (process.platform === 'win32') {
    const killed = spawnSync('taskkill.exe', ['/PID', String(handle.child.pid), '/T', '/F'], { windowsHide: true, encoding: 'utf8' });
    raw.push({ label: 'Interrupt only our CLI process tree', command: ['taskkill.exe', '/PID', String(handle.child.pid), '/T', '/F'], exitCode: killed.status, stdout: killed.stdout, stderr: killed.stderr });
    assert.equal(killed.status, 0);
  } else handle.child.kill('SIGKILL');
  await handle.done; await save();
}
async function check(label, action) { try { await action(); checks.push({ label, status: 'PASS' }); console.log('PASS ' + label); } catch (error) { checks.push({ label, status: 'FAIL', error: error.message }); throw error; } }
async function receipt(name) { return JSON.parse(await fs.readFile(name, 'utf8')); }
const source = path.join(output, 'src'); await fs.mkdir(source);
for (const name of ['package.json', 'drizzle', '.wrangler']) await fs.cp(path.join(inputSource, name), path.join(source, name), { recursive: true, dereference: false, errorOnExist: true });
const sourceBefore = await fingerprintTree(path.join(source, '.wrangler')), originalArchiveHash = hash(await fs.readFile(archive));
let failure;
try {
  await check('Abrupt backup interruption leaves no ready archive or successful receipt; same-operation repeat preserves incomplete attempt', async () => {
    const id = randomUUID(), file = path.join(output, 'cut.zip'), stage = archiveStagePath('backup', file, id);
    const handle = start('backup interrupted', ['backup', '--source', source, '--output', file, '--operation-id', id]);
    await waitFor(file + '.operation-' + id + '.json', handle); await interrupt(handle);
    assert.equal(await exists(file), false); assert.equal((await receipt(file + '.operation-' + id + '.json')).status, 'incomplete');
    const stageBefore = await fingerprintTree(stage); await run('backup interrupted retry', ['backup', '--source', source, '--output', file, '--operation-id', id], 1); assert.deepEqual(await fingerprintTree(stage), stageBefore);
    assert.deepEqual(await fingerprintTree(path.join(source, '.wrangler')), sourceBefore);
  });
  await check('Archive output appearing during real snapshot blocks exclusive publication without changing existing bytes or source', async () => {
    const id = randomUUID(), file = path.join(output, 'busy.zip'), stage = archiveStagePath('backup', file, id), sentinel = Buffer.from('existing user file\n');
    const handle = start('backup publication collision', ['backup', '--source', source, '--output', file, '--operation-id', id]);
    await waitFor(stage, handle); await fs.writeFile(file, sentinel, { flag: 'wx' }); const result = await handle.done; await save(); assert.equal(result.exitCode, 1, result.stderr);
    assert.deepEqual(await fs.readFile(file), sentinel); assert.equal((await receipt(file + '.operation-' + id + '.json')).status, 'prepared');
    await run('backup conflicting publication retry', ['backup', '--source', source, '--output', file, '--operation-id', id], 1); assert.deepEqual(await fs.readFile(file), sentinel); assert.deepEqual(await fingerprintTree(path.join(source, '.wrangler')), sourceBefore);
  });
  await check('Abrupt restore interruption preserves staging without target, success receipt or a second copy on retry', async () => {
    const id = randomUUID(), target = path.join(output, 'cut'), stage = archiveStagePath('restore', target, id);
    const handle = start('restore interrupted', ['restore', '--archive', archive, '--target', target, '--operation-id', id]);
    await waitFor(stage, handle); await interrupt(handle);
    assert.equal(await exists(target), false); assert.equal((await receipt(path.join(output, '.cut.restore-' + id + '.json'))).status, 'incomplete'); assert.equal(await exists(path.join(stage, '.sites-runtime/local-restore-receipt.json')), false);
    const stageBefore = await fingerprintTree(stage); await run('restore interrupted retry', ['restore', '--archive', archive, '--target', target, '--operation-id', id], 1); assert.deepEqual(await fingerprintTree(stage), stageBefore); assert.equal(await exists(target), false);
  });
  await check('Target created during real restore blocks final rename after read-back verification and stays byte-identical', async () => {
    const id = randomUUID(), target = path.join(output, 'busy'), stage = archiveStagePath('restore', target, id);
    const handle = start('restore finalization collision', ['restore', '--archive', archive, '--target', target, '--operation-id', id]);
    await waitFor(stage, handle); await fs.mkdir(target); await fs.writeFile(path.join(target, 'sentinel'), 'existing target must remain\n'); const targetBefore = await fingerprintTree(target);
    const result = await handle.done; await save(); assert.equal(result.exitCode, 1, result.stderr); assert.match(result.stderr, /появилась во время/u); assert.deepEqual(await fingerprintTree(target), targetBefore);
    assert.equal((await receipt(path.join(output, '.busy.restore-' + id + '.json'))).status, 'verified'); assert.equal((await receipt(path.join(stage, '.sites-runtime/local-restore-receipt.json'))).status, 'completed');
    await run('restore collision retry', ['restore', '--archive', archive, '--target', target, '--operation-id', id], 1); assert.deepEqual(await fingerprintTree(target), targetBefore);
  });
  await check('Successful restore retries require completed receipt and exact actual result; changed target/archive/target path conflict', async () => {
    const id = randomUUID(), target = path.join(output, 'ok'); await run('restore completed', ['restore', '--archive', archive, '--target', target, '--operation-id', id]);
    const repeated = await run('restore no-op', ['restore', '--archive', archive, '--target', target, '--operation-id', id]); const result = JSON.parse(repeated.stdout.trim().split(/\r?\n/u).at(-1)); assert.equal(result.noOp, true);
    const changedArchive = await validateArchive(archive); changedArchive.manifest.archiveId = randomUUID(); const changedArchivePath = path.join(output, 'changed.zip'); await fs.writeFile(changedArchivePath, serializeArchive(changedArchive));
    const conflict = await run('restore changed valid archive same operation', ['restore', '--archive', changedArchivePath, '--target', target, '--operation-id', id], 1); assert.match(conflict.stderr, /Конфликт operation-id/u);
    const before = await fingerprintTree(target); await run('restore changed target path same operation', ['restore', '--archive', archive, '--target', path.join(output, 'wrong'), '--operation-id', id], 1); assert.equal(await exists(path.join(output, 'wrong')), false); assert.deepEqual(await fingerprintTree(target), before);
    await fs.writeFile(path.join(target, 'new-user-data.txt'), 'new file after successful restore'); const changed = await fingerprintTree(target); await run('restore changed actual result', ['restore', '--archive', archive, '--target', target, '--operation-id', id], 1); assert.deepEqual(await fingerprintTree(target), changed);
  });
  assert.deepEqual(await fingerprintTree(path.join(source, '.wrangler')), sourceBefore); assert.equal(hash(await fs.readFile(archive)), originalArchiveHash);
} catch (error) { failure = error; }
finally {
  for (const child of active) { await interrupt({ child, done: new Promise(resolve => child.once('close', resolve)) }).catch(() => {}); }
  await save();
  const summary = { status: failure ? 'FAIL' : 'PASS', startedAt, finishedAt: new Date().toISOString(), source, archive, sourceBefore, archiveSha256: originalArchiveHash, checks, pass: checks.filter(c => c.status === 'PASS').length, fail: checks.filter(c => c.status === 'FAIL').length, commands: raw.length, browser: false, ...(failure ? { error: failure.message } : {}) };
  await fs.writeFile(path.join(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n'); console.log(JSON.stringify(summary));
}
if (failure) { console.error(failure); process.exitCode = 1; }
