// Read-only verification of all accepted source roots, named artifacts, and task inputs.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const handoff = path.resolve(root, '../handoff-v025');
const json = async name => JSON.parse((await fs.readFile(name, 'utf8')).replace(/^\uFEFF/u, ''));
const hash = b => createHash('sha256').update(b).digest('hex');
const pin = await json(path.join(root, 'outputs/archive-initial-20261204-01/baseline-verification.json'));
const protectedState = await json(path.join(handoff, 'PROTECTED_BASELINES.json'));
const checks = [];
for (const r of protectedState.roots) {
  for (const f of r.files) { const b = await fs.readFile(path.join(r.path, f.path)); assert.equal(b.length, f.bytes, f.path); assert.equal(hash(b), f.sha256, r.label + '/' + f.path); }
  const head = execFileSync('git', ['-C', r.path, 'rev-parse', 'HEAD'], { encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim();
  assert.equal(head, r.head ?? pin.head);
  checks.push({ label: r.label, sourceFiles: r.files.length, head, status: 'PASS' });
}
for (const f of protectedState.artifacts) { const b = await fs.readFile(f.path); assert.equal(b.length, f.bytes); assert.equal(hash(b), f.sha256, f.path); }
for (const f of pin.inputs) { const b = await fs.readFile(path.join(handoff, f.path)); assert.equal(b.length, f.bytes); assert.equal(hash(b), f.sha256, f.path); }
const main = protectedState.roots.find(r => r.label === 'main-v019');
assert.equal(JSON.parse(await fs.readFile(path.join(main.path, 'package.json'), 'utf8')).version, '0.19.0');
assert.equal(execFileSync('git', ['-C', main.path, 'status', '--porcelain=v1', '--untracked-files=all'], { encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }), '');
const output = path.resolve(process.argv[2] || '');
assert.ok(output.startsWith(path.join(root, 'outputs/archive-')) && output.endsWith('.json'));
const report = { status: 'PASS', at: new Date().toISOString(), checks, protectedArtifacts: protectedState.artifacts.length, inputs: pin.inputs.length, mainClean: true, mainVersion: '0.19.0' };
await fs.writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify(report));
