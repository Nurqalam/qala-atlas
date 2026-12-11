// Local visible verification. Every invocation reserves a new receipt and raw log.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { inventory } from './operations-verify.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const npm = path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
const [label, ...extra] = process.argv.slice(2);
const commands = {
  tests: [npm, 'test'], types: [npm, 'run', 'typecheck'], build: [npm, 'run', 'build'],
  lint: ['tests/archive-review1-release-lint.mjs'],
  http: ['tests/archive-review1-worker-smoke.mjs', ...extra],
  'http-prepare': ['tests/archive-review1-worker-smoke.mjs', ...extra],
  negatives: ['tests/archive-review1-data-negatives.mjs', ...extra],
  lifecycle: ['tests/archive-review1-lifecycle-smoke.mjs', ...extra],
  load: ['tests/archive-review1-load.mjs', ...extra],
  path: ['tests/archive-review1-path-smoke.mjs', ...extra],
  r2: ['tests/archive-review1-r2-worker.mjs', ...extra],
  domain: ['tests/archive-review1-domain-cli.mjs', ...extra],
  operations: ['tests/archive-legacy-operations-http.mjs', ...extra],
  review1: ['tests/archive-legacy-review1-http.mjs', ...extra],
  transport: ['tests/review2-client-independent-probe.mjs', ...extra],
};
if (!Object.hasOwn(commands, label)) throw Error('Unknown archive verification command');
const directory = path.join(root, 'outputs/archive-review1-verification');
await fs.mkdir(directory, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const prefix = path.join(directory, label + '-' + stamp);
const startedAt = new Date().toISOString();
const sourceBefore = await inventory();
const temporary = path.join(directory, label + '-temp-' + stamp);
await fs.mkdir(temporary);
let commandCwd = root, testCopy;
if (label === 'tests') {
  // Historical harnesses deliberately refuse checkpoints inside their own source
  // root. Keep those guards intact: test an exact source copy with sibling TEMP,
  // while every file remains under this workspace's outputs/archive-*.
  commandCwd = path.join(root, 'outputs/archive-review1-test-source-' + stamp);
  execFileSync('git', ['clone', '--quiet', '--no-hardlinks', '--no-checkout', '--', root, commandCwd], { cwd: root, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  for (const f of sourceBefore.files) {
    const target = path.join(commandCwd, f.path);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(path.join(root, f.path), target, fs.constants.COPYFILE_EXCL);
  }
  await fs.symlink(path.join(root, 'node_modules'), path.join(commandCwd, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const copied = await inventory(commandCwd);
  if (copied.sourceTreeSha256 !== sourceBefore.sourceTreeSha256) throw Error('Test source copy differs from actual source.');
  testCopy = { directory: commandCwd, sourceFiles: copied.sourceFiles, sourceTreeSha256: copied.sourceTreeSha256, temporary };
}
const child = spawn(process.execPath, commands[label], {
  cwd: commandCwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PATH: path.dirname(process.execPath) + path.delimiter + process.env.PATH,
    GIT_OPTIONAL_LOCKS: '0', CI: 'true', WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_CF_FETCH_ENABLED: 'false',
    TMPDIR: temporary, TEMP: temporary, TMP: temporary, QALA_TEST_OUTPUT_PREFIX: 'archive-review1-unit',
    ...(label === 'transport' ? { QALA_CLIENT_REVIEW_OUTPUT: temporary } : {}) },
});
const chunks = [];
for (const stream of [child.stdout, child.stderr]) stream.on('data', b => chunks.push(b));
const exitCode = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
const bytes = Buffer.concat(chunks);
await fs.writeFile(prefix + '.log', bytes, { flag: 'wx' });
const sourceAfter = await inventory();
const trim = ({ sourceFiles, sourceTreeSha256 }) => ({ sourceFiles, sourceTreeSha256 });
const receipt = { label, command: [process.execPath, ...commands[label]], cwd: commandCwd, workspace: root, startedAt,
  finishedAt: new Date().toISOString(), exitCode, log: prefix + '.log', bytes: bytes.length,
  sha256: createHash('sha256').update(bytes).digest('hex'), sourceBefore: trim(sourceBefore), sourceAfter: trim(sourceAfter),
  sourceStable: sourceBefore.sourceTreeSha256 === sourceAfter.sourceTreeSha256, ...(testCopy ? { testCopy, commandCwd } : {}) };
await fs.writeFile(prefix + '.json', JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify(receipt));
console.log(bytes.toString('utf8').split(/\r?\n/u).slice(-24).join('\n'));
process.exitCode = Number.isInteger(exitCode) ? exitCode : 1;
