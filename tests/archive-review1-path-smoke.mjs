// Real copied CLI: prohibited path choices must leave the entire trusted tree unchanged.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { inventory } from '../scripts/operations-verify.mjs';
import { decodeZip, encodeZip, sha256 } from '../scripts/package-local-project.mjs';
import { archiveStagePath } from '../scripts/local-archive.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const [requested, providedArchive] = process.argv.slice(2);
assert.ok(requested && path.isAbsolute(requested));
assert.match(path.relative(path.join(root, 'outputs'), requested), /^archive-review1-[^\\/]+$/u);
const directory = path.resolve(requested), tool = path.join(directory, 't');
await fs.mkdir(directory); await fs.mkdir(tool);
const source = await inventory(root);
for (const f of source.files) { const name = path.join(tool, f.path); await fs.mkdir(path.dirname(name), { recursive: true }); await fs.copyFile(path.join(root, f.path), name, fs.constants.COPYFILE_EXCL); assert.equal(sha256(await fs.readFile(name)), f.sha256); }
await fs.symlink(path.join(root, 'node_modules'), path.join(tool, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
const archive = path.join(directory, 'a.zip');
await fs.copyFile(providedArchive || path.resolve(root, '../handoff-v025/review1/independent-review/evidence/archive-safety/specimens/valid-base.zip'), archive, fs.constants.COPYFILE_EXCL);
const archiveBytes = await fs.readFile(archive), checks = [], commands = [], startedAt = new Date().toISOString();
let failure;
const exists = file => fs.lstat(file).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
async function tree(folder, relative = '') {
  const result = [];
  for (const e of (await fs.readdir(path.join(folder, relative), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const name = relative ? relative + '/' + e.name : e.name, file = path.join(folder, name);
    if (e.isSymbolicLink()) result.push({ path: name, kind: 'link', target: await fs.readlink(file) });
    else if (e.isDirectory()) { result.push({ path: name, kind: 'directory' }); result.push(...await tree(folder, name)); }
    else { assert.ok(e.isFile()); const b = await fs.readFile(file); result.push({ path: name, kind: 'file', bytes: b.length, sha256: sha256(b) }); }
  }
  return result;
}
async function invoke(label, args, commandTool = tool) {
  const began = new Date().toISOString(), command = [path.join(commandTool, 'scripts/local-archive.mjs'), ...args];
  const child = spawn(process.execPath, command, { cwd: commandTool, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CLOUDFLARE_CF_FETCH_ENABLED: 'false', WRANGLER_SEND_METRICS: 'false' } });
  let stdout = '', stderr = ''; child.stdout.on('data', b => stdout += b); child.stderr.on('data', b => stderr += b);
  const exitCode = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  const result = { label, command: [process.execPath, ...command], cwd: commandTool, startedAt: began, finishedAt: new Date().toISOString(), exitCode, stdout, stderr };
  commands.push(result); return result;
}
async function saveCommand(result) { await fs.writeFile(path.join(directory, result.label + '.log'), result.stdout + '\n' + result.stderr, { flag: 'wx' }); }
async function denied(label, target, extra = [], pattern = /доверенного дерева приложения/u, inputArchive = archive) {
  const before = await tree(directory), result = await invoke(label, ['restore', '--archive', inputArchive, '--target', target, '--operation-id', label, ...extra]);
  assert.equal(result.exitCode, 1, result.stderr); assert.match(result.stderr, pattern);
  assert.deepEqual(await tree(directory), before, 'Denied path changed a file, directory or link before its refusal');
  await saveCommand(result);
}
async function check(name, action) { try { await action(); checks.push({ name, status: 'PASS' }); console.log('PASS ' + name); } catch (error) { checks.push({ name, status: 'FAIL', error: error.message }); throw error; } }
try {
  await check('Equality and ancestor of trusted root are refused before journal, lock, registry and staging', async () => {
    await denied('equal', tool); await denied('ancestor', directory);
  });
  await check('Descendant targets in app, scripts, public and excluded outputs leave the complete code tree unchanged', async () => {
    await denied('inside-app', path.join(tool, 'app/r'));
    await denied('inside-scripts', path.join(tool, 'scripts/r'));
    await denied('inside-public', path.join(tool, 'public/r'));
    await denied('inside-outputs', path.join(tool, 'outputs/r'));
  });
  await check('A disjoint target is refused when its computed staging is the trusted tool root itself', async () => {
    const target = path.join(directory, 'stage-equality-r'), id = 'stage-equality';
    const stageTool = archiveStagePath('restore', target, id); await fs.mkdir(stageTool);
    for (const f of source.files) { const filename = path.join(stageTool, f.path); await fs.mkdir(path.dirname(filename), { recursive: true }); const bytes = await fs.readFile(path.join(tool, f.path)); assert.equal(sha256(bytes), f.sha256); await fs.writeFile(filename, bytes, { flag: 'wx' }); }
    const before = await tree(directory), result = await invoke(id, ['restore', '--archive', archive, '--target', target, '--operation-id', id], stageTool);
    assert.equal(result.exitCode, 1); assert.match(result.stderr, /доверенного дерева приложения/u); assert.deepEqual(await tree(directory), before); await saveCommand(result);
  });
  await check('Default journal and explicit journal inside trusted code are refused without creating either', async () => {
    await denied('default-journal', path.join(tool, 'app/default'));
    await denied('explicit-journal', path.join(directory, 'r-log'), ['--log', path.join(tool, 'scripts/private-log.json')]);
  });
  await check('Redirected parent cannot disguise a target inside code', async () => {
    await fs.symlink(path.join(tool, 'app'), path.join(directory, 'j'), process.platform === 'win32' ? 'junction' : 'dir');
    await denied('redirected', path.join(directory, 'j/r'), [], /Переадресованные|ссылки/u);
  });
  await check('Original source equality, ancestor and descendant are refused before any mutation', async () => {
    const original = path.join(directory, 's/n'); await fs.mkdir(original, { recursive: true }); await fs.writeFile(path.join(original, 'source-sentinel'), 'Synthetic source bytes');
    const entries = decodeZip(archiveBytes), manifest = JSON.parse(entries.get('manifest.json').toString('utf8')); manifest.sourceInstanceRoot = original;
    entries.set('manifest.json', Buffer.from(JSON.stringify(manifest) + '\n')); const sourceArchive = path.join(directory, 'source.zip'); await fs.writeFile(sourceArchive, encodeZip([...entries].map(([name, bytes]) => ({ name, bytes }))), { flag: 'wx' });
    for (const [label, target] of [['source-equal', original], ['source-ancestor', path.dirname(original)], ['source-descendant', path.join(original, 'r')]]) await denied(label, target, [], /исходный экземпляр/u, sourceArchive);
  });
  await check('A disjoint sibling is restored and a repeat requires matching receipt and actual bytes', async () => {
    const target = path.join(directory, 'r'), id = randomUUID();
    const first = await invoke('sibling', ['restore', '--archive', archive, '--target', target, '--operation-id', id, '--log', path.join(directory, 'sibling.json')]); await saveCommand(first); assert.equal(first.exitCode, 0, first.stderr);
    const before = await tree(target), second = await invoke('sibling-repeat', ['restore', '--archive', archive, '--target', target, '--operation-id', id, '--log', path.join(directory, 'repeat.json')]); await saveCommand(second); assert.equal(second.exitCode, 0, second.stderr); assert.equal(JSON.parse(second.stdout.trim().split(/\r?\n/u).at(-1)).noOp, true); assert.deepEqual(await tree(target), before);
  });
  await check('Existing empty and nonempty sibling targets are unchanged after refusal', async () => {
    for (const name of ['empty', 'nonempty']) { const target = path.join(directory, name); await fs.mkdir(target); if (name === 'nonempty') await fs.writeFile(path.join(target, 'sentinel'), 'Existing synthetic target'); const before = await tree(target); const result = await invoke(name, ['restore', '--archive', archive, '--target', target, '--operation-id', name, '--log', path.join(directory, name + '.json')]); await saveCommand(result); assert.equal(result.exitCode, 1); assert.match(result.stderr, /уже существует/u); assert.deepEqual(await tree(target), before); }
  });
  await check('A live tool lock still excludes a legitimate sibling restore without altering lock or target', async () => {
    const lock = path.join(tool, '.sites-runtime/local-operation.lock'); assert.equal(await exists(lock), false); await fs.writeFile(lock, JSON.stringify({ pid: process.pid, token: 'review1-path-lock', command: 'synthetic-live' }), { flag: 'wx' });
    const before = await tree(tool), target = path.join(directory, 'blocked'); const result = await invoke('live-lock', ['restore', '--archive', archive, '--target', target, '--operation-id', 'live-lock', '--log', path.join(directory, 'live-lock.json')]); await saveCommand(result); assert.equal(result.exitCode, 1); assert.match(result.stderr, /PID/u); assert.deepEqual(await tree(tool), before); assert.equal(await exists(target), false);
  });
  for (const f of source.files) assert.equal(sha256(await fs.readFile(path.join(tool, f.path))), f.sha256, f.path);
  assert.equal(sha256(await fs.readFile(archive)), sha256(archiveBytes));
} catch (error) { failure = error; }
const report = { status: failure ? 'FAIL' : 'PASS', startedAt, finishedAt: new Date().toISOString(), sourceTreeSha256: source.sourceTreeSha256, copiedSourceFiles: source.sourceFiles, archiveSha256: sha256(archiveBytes), directory, tool, pass: checks.filter(c => c.status === 'PASS').length, fail: checks.filter(c => c.status === 'FAIL').length, checks, commands, browser: false, ...(failure ? { error: failure.stack || failure.message } : {}) };
await fs.writeFile(path.join(directory, 'summary.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' }); console.log(JSON.stringify({ status: report.status, pass: report.pass, fail: report.fail, commands: commands.length, directory })); if (failure) { console.error(failure); process.exitCode = 1; }
