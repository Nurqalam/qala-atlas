#!/usr/bin/env node
// Read-only evidence that the accepted sibling sources and previous handoffs stay unchanged.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exclusionReason } from './package-local-project.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, 'outputs');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function evidenceTree(directory, prefix = '') {
  const files = [];
  for (const entry of await readdir(path.join(directory, prefix), { withFileTypes: true })) {
    assert.equal(entry.isSymbolicLink(), false, 'Do not follow a redirected evidence path.');
    const relative = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...await evidenceTree(directory, relative));
    else if (entry.isFile()) { const bytes = await readFile(path.join(directory, relative)); files.push({ path: relative, bytes: bytes.length, sha256: hash(bytes) }); }
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}
async function sourceTree(directory) {
  const files = [];
  async function walk(prefix = '') {
    for (const entry of await readdir(path.join(directory, prefix), { withFileTypes: true })) {
      const name = path.posix.join(prefix, entry.name);
      if (exclusionReason(name)) continue;
      assert.equal(entry.isSymbolicLink(), false);
      if (entry.isDirectory()) await walk(name);
      else if (entry.isFile()) { const bytes = await readFile(path.join(directory, name)); files.push({ path: name, bytes: bytes.length, sha256: hash(bytes) }); }
    }
  }
  await walk();
  // Raw HEAD/ref reads do not change Git trust or require an ownership exception.
  let gitDirectory = path.join(directory, '.git');
  try { const pointer = await readFile(gitDirectory, 'utf8'); const match = /^gitdir: (.+)\r?\n?$/u.exec(pointer); if (match) gitDirectory = path.resolve(directory, match[1].trim()); } catch (error) { if (!['EISDIR', 'EPERM'].includes(error.code)) throw error; }
  const head = (await readFile(path.join(gitDirectory, 'HEAD'), 'utf8')).trim();
  let ref = null;
  if (head.startsWith('ref: ')) {
    let common = gitDirectory;
    try { common = path.resolve(gitDirectory, (await readFile(path.join(gitDirectory, 'commondir'), 'utf8')).trim()); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    try { ref = (await readFile(path.join(common, head.slice(5)), 'utf8')).trim(); } catch (error) { if (error.code !== 'ENOENT') throw error; ref = (await readFile(path.join(common, 'packed-refs'), 'utf8')).split(/\r?\n/u).find(line => line.endsWith(' ' + head.slice(5))) || null; }
  }
  return { head, ref, gitStatus: 'Not requested: sibling Git ownership check rejected; no trust changes.', files: files.sort((a, b) => a.path.localeCompare(b.path)) };
}
const sources = {};
for (const relative of ['../accounts-v021', '../mandates-v020', '../../project']) sources[relative] = await sourceTree(path.resolve(root, relative));
const handoffs = {};
for (const relative of ['../handoff-v021']) handoffs[relative] = await evidenceTree(path.resolve(root, relative));
const value = { sources, handoffs };
await mkdir(output, { recursive: true });
const target = path.join(output, 'calendar-protection-before.json');
if (process.argv[2] === 'check') {
  const previous = JSON.parse(await readFile(target, 'utf8'));
  assert.deepEqual(value, previous.snapshot, 'A protected sibling source/evidence changed.');
  const report = { passed: true, checkedAt: new Date().toISOString(), protected: Object.keys(sources), evidence: Object.keys(handoffs), sourceFiles: Object.values(sources).map(item => item.files.length), evidenceFiles: Object.values(handoffs).map(item => item.length), snapshotSha256: hash(JSON.stringify(value)) };
  await writeFile(path.join(output, `calendar-protection-check-${Date.now()}.json`), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify(report));
} else {
  await writeFile(target, JSON.stringify({ capturedAt: new Date().toISOString(), snapshot: value }, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ captured: true, sourceFiles: Object.values(sources).map(item => item.files.length), evidenceFiles: Object.values(handoffs).map(item => item.length), snapshotSha256: hash(JSON.stringify(value)) }));
}
