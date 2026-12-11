// Read-only preservation of rejected delivery, independent inputs and accepted releases.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url)), review = path.resolve(root, '../handoff-v025/review1');
const json = async name => JSON.parse((await fs.readFile(name, 'utf8')).replace(/^\uFEFF/u, ''));
const sha = b => createHash('sha256').update(b).digest('hex');
const pin = await json(path.join(root, 'outputs/archive-review1-initial-01/baseline-and-inputs.json'));
async function verify(directory, files) { for (const f of files) { const bytes = await fs.readFile(path.join(directory, f.path)); assert.equal(bytes.length, f.bytes, f.path); assert.equal(sha(bytes), f.sha256, f.path); } }
async function names(directory, prefix = '', excludeReview = false) {
  const result = [];
  for (const e of await fs.readdir(path.join(directory, prefix), { withFileTypes: true })) {
    if (excludeReview && !prefix && e.name === 'review1') continue;
    assert.equal(e.isSymbolicLink(), false);
    const name = prefix ? prefix + '/' + e.name : e.name;
    if (e.isDirectory()) result.push(...await names(directory, name)); else if (e.isFile()) result.push(name); else assert.fail('Special protected file');
  }
  return result.sort();
}
for (const p of pin.inputs) { const directory = path.join(review, p.directory); await verify(directory, p.files); assert.deepEqual(await names(directory), p.files.map(f => f.path).sort()); }
const task = await fs.readFile(path.join(review, 'TASK.md')); assert.equal(task.length, pin.task.bytes); assert.equal(sha(task), pin.task.sha256);
const old = await json(path.join(review, 'inputs/ORIGINAL_HANDOFF_MANIFEST.json'));
await verify(old.root, old.files); assert.deepEqual(await names(old.root, '', true), old.files.map(f => f.path).sort());
const digest = createHash('sha256'); for (const f of [...old.files].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) digest.update(f.path + '\0' + f.sha256 + '\0' + f.bytes + '\n');
assert.equal(digest.digest('hex'), old.treeSha256);
const protectedState = await json(path.join(review, 'inputs/PROVIDED_PROTECTED_BASELINES.json')), checks = [];
for (const r of protectedState.roots) {
  await verify(r.path, r.files);
  const head = execFileSync('git', ['-C', r.path, 'rev-parse', 'HEAD'], { encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim();
  assert.equal(head, r.head ?? pin.head); checks.push({ label: r.label, files: r.files.length, head, status: 'PASS' });
}
for (const f of protectedState.artifacts) { const bytes = await fs.readFile(f.path); assert.equal(bytes.length, f.bytes); assert.equal(sha(bytes), f.sha256); }
const main = protectedState.roots.find(r => r.label === 'main-v019');
assert.equal(JSON.parse(await fs.readFile(path.join(main.path, 'package.json'), 'utf8')).version, '0.19.0');
assert.equal(execFileSync('git', ['-C', main.path, 'status', '--porcelain=v1', '--untracked-files=all'], { encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }), '');
const result = { status: 'PASS', at: new Date().toISOString(), originalHandoffFiles: old.files.length, originalHandoffTreeSha256: old.treeSha256, reviewInputs: pin.inputs.map(p => ({ directory: p.directory, files: p.files.length })), taskUnchanged: true, checks, protectedSourceFiles: checks.reduce((n, r) => n + r.files, 0), protectedArtifacts: protectedState.artifacts.length, mainClean: true, mainVersion: '0.19.0' };
const output = path.resolve(process.argv[2]); assert.ok(output.startsWith(path.join(root, 'outputs/archive-review1-')) && output.endsWith('.json'));
await fs.writeFile(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' }); console.log(JSON.stringify(result));
