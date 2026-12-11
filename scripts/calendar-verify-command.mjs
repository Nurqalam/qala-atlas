#!/usr/bin/env node
// Records an actual local verification command without replacing its exit status.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const [label, ...args] = process.argv.slice(2);
if (!/^[a-z0-9-]+$/u.test(label || '') || !args.length) throw new Error('Use LABEL followed by Node arguments.');
const directory = path.join(root, 'outputs', label.startsWith('review2-') ? 'review2-verification' : label.startsWith('review1-') ? 'review1-verification' : 'v022-verification');
await mkdir(directory, { recursive: true });
const prefix = path.join(directory, `${new Date().toISOString().replace(/[:.]/gu, '-')}-${label}`);
const startedAt = new Date().toISOString();
const child = spawn(process.execPath, args, { cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
const chunks = [];
for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => chunks.push(Buffer.from(bytes)));
const result = await new Promise(resolve => {
  child.on('error', error => resolve({ exitCode: null, error: error.message }));
  child.on('exit', (code, signal) => resolve({ exitCode: code, signal }));
});
const bytes = Buffer.concat(chunks);
await writeFile(prefix + '.log', bytes, { flag: 'wx' });
const log = await readFile(prefix + '.log', 'utf8');
const count = name => { const match = new RegExp('(?:^|\\n)[#ℹ] ' + name + ' (\\d+)').exec(log); return match ? Number(match[1]) : null; };
const summary = { label, command: [process.execPath, ...args], cwd: root, startedAt, finishedAt: new Date().toISOString(), ...result,
  log: prefix + '.log', logSha256: createHash('sha256').update(bytes).digest('hex'),
  ...(count('tests') !== null ? { tests: { total: count('tests'), pass: count('pass'), fail: count('fail'), skipped: count('skipped'), cancelled: count('cancelled') } } : {}) };
await writeFile(prefix + '.json', JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify(summary));
if (result.exitCode !== 0) console.log(log.slice(-12000));
process.exitCode = result.exitCode ?? 1;
