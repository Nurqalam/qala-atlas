// REVIEW2 QA only: exact source copies, accepted compiled Worker and isolated evidence.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { inventory } from './operations-verify.mjs';
import { decodeZip, sha256 } from './package-local-project.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const inputs = path.resolve(root, '../handoff-v025/review2/inputs');
const node = path.resolve(root, '../archive-v025/.sites-runtime/node/node.exe');
const npm = path.join(path.dirname(node), 'node_modules/npm/bin/npm-cli.js');
const dependencies = path.resolve(root, '../archive-v025/node_modules');
const [label, runLabel = label] = process.argv.slice(2);
assert.ok(['request', 'mandate', 'chairman', 'multi', 'tests', 'lint'].includes(label), 'Unknown REVIEW2 QA gate.');
assert.match(runLabel, /^[a-z0-9-]{1,24}$/u);
const directory = path.join(root, 'outputs', `qa-r2-${runLabel}-${Date.now().toString(36)}-${randomUUID().slice(0, 4)}`);
await fs.mkdir(directory, { recursive: true });
const tool = path.join(directory, 'tool'), temporary = path.join(directory, 'temp');
await fs.mkdir(temporary);
const startedAt = new Date().toISOString();
const json = async p => JSON.parse((await fs.readFile(p, 'utf8')).replace(/^\uFEFF/u, ''));
const write = async (name, value) => fs.writeFile(path.join(directory, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
const trim = ({ sourceFiles, sourceTreeSha256 }) => ({ sourceFiles, sourceTreeSha256 });
const environment = {
  ...process.env, PATH: path.dirname(node) + path.delimiter + process.env.PATH,
  CI: 'true', GIT_OPTIONAL_LOCKS: '0', WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_CF_FETCH_ENABLED: 'false',
  TMPDIR: temporary, TEMP: temporary, TMP: temporary, QALA_TEST_OUTPUT_PREFIX: 'archive-review1-unit',
};
const children = [];
async function run(command, cwd, name) {
  const began = new Date().toISOString(), stdout = [], stderr = [], combined = [];
  const child = spawn(command[0], command.slice(1), { cwd, env: environment, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', b => { stdout.push(b); combined.push(b); });
  child.stderr.on('data', b => { stderr.push(b); combined.push(b); });
  let error;
  child.once('error', value => { error = value.message; });
  const [exitCode, signal] = await new Promise(resolve => child.once('close', (...args) => resolve(args)));
  const raw = Buffer.concat(combined), out = Buffer.concat(stdout), err = Buffer.concat(stderr);
  for (const [suffix, bytes] of [['stdout.log', out], ['stderr.log', err], ['raw.log', raw]]) await fs.writeFile(path.join(directory, `${name}-${suffix}`), bytes, { flag: 'wx' });
  const result = {
    command, cwd, startedAt: began, finishedAt: new Date().toISOString(), exitCode, signal,
    stdout: { path: path.join(directory, `${name}-stdout.log`), bytes: out.length, sha256: sha256(out) },
    stderr: { path: path.join(directory, `${name}-stderr.log`), bytes: err.length, sha256: sha256(err) },
    log: path.join(directory, `${name}-raw.log`), bytes: raw.length, sha256: sha256(raw), ...(error ? { error } : {}),
  };
  children.push(result);
  return { ...result, stdoutText: out.toString('utf8'), stderrText: err.toString('utf8') };
}
async function pathsBelow(directory, prefix = '') {
  const names = [];
  for (const entry of await fs.readdir(path.join(directory, prefix), { withFileTypes: true })) {
    assert.equal(entry.isSymbolicLink(), false, 'No links in copied dist.');
    const name = prefix ? prefix + '/' + entry.name : entry.name;
    if (entry.isDirectory()) names.push(...await pathsBelow(directory, name));
    else { assert.ok(entry.isFile()); names.push(name); }
  }
  return names.sort();
}
async function runtimeIdentity(base) {
  const server = path.join(base, 'dist/server'), client = path.join(base, 'dist/client');
  async function tree(directory) {
    const names = await pathsBelow(directory), digest = createHash('sha256');
    for (const name of names) { digest.update(name + '\0'); digest.update(await fs.readFile(path.join(directory, name))); digest.update('\0'); }
    return { files: names.length, treeSha256: digest.digest('hex') };
  }
  const result = { server: await tree(server), client: await tree(client), entrySha256: sha256(await fs.readFile(path.join(server, 'index.js'))) };
  assert.equal(result.server.files, 97); assert.equal(result.server.treeSha256, '4f24e87c12d1a286784d77ce92d11fdf094f27c01b6f0c17bc80305b935eea47');
  assert.equal(result.entrySha256, '4564396c6e70b6c4b23c28a891f082dd1c9d193388a2dda04c6c91eb8e3887cd');
  assert.equal(result.client.files, 306); assert.equal(result.client.treeSha256, '6223a5fcd66ecb2b363a5ce45b740469f0a846d81e72c327c168cf43885ba48e');
  return result;
}
async function prepare(source) {
  execFileSync('git', ['clone', '--quiet', '--no-hardlinks', '--no-checkout', '--', root, tool], { cwd: root, windowsHide: true, env: environment });
  for (const file of source.files) {
    const bytes = await fs.readFile(path.join(root, file.path));
    assert.equal(sha256(bytes), file.sha256, file.path);
    const target = path.join(tool, file.path);
    await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, bytes, { flag: 'wx' });
  }
  await fs.symlink(dependencies, path.join(tool, 'node_modules'), 'junction');
  assert.deepEqual(await inventory(tool), source);
  const accepted = await json(path.join(inputs, 'ACCEPTED_DIST_MANIFEST.json'));
  assert.deepEqual(await pathsBelow(path.join(root, 'dist')), accepted.files.map(f => f.path).sort());
  for (const file of accepted.files) {
    const bytes = await fs.readFile(path.join(root, 'dist', file.path));
    assert.equal(bytes.length, file.bytes, file.path); assert.equal(sha256(bytes), file.sha256, file.path);
    const target = path.join(tool, 'dist', file.path);
    await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, bytes, { flag: 'wx' });
  }
  const artifact = await runtimeIdentity(tool);
  await write('tool-source-manifest.json', { ...source, sourceRoot: root, toolRoot: tool, dependencyTarget: dependencies, dependencyReadOnlyByTask: true, artifact, newBuild: false });
  return artifact;
}
async function lint(source) {
  const prior = await json(path.join(inputs, 'BASELINE_REVIEW1_SOURCE_MANIFEST.json'));
  const priorFiles = new Map(prior.files.map(f => [f.path, f]));
  const files = source.files.filter(f => /\.(?:[cm]?js|tsx?)$/u.test(f.path) && priorFiles.get(f.path)?.sha256 !== f.sha256).map(f => f.path);
  const oldFiles = files.filter(name => priorFiles.has(name));
  const baseline = path.join(directory, 'baseline'); await fs.mkdir(baseline);
  const zip = await fs.readFile(path.join(inputs, 'BASELINE_REVIEW1_SOURCE.zip'));
  assert.equal(sha256(zip), '7b101ae41e85b4bd7d836cb15137a6616b0a24c6ba26d0944b7c64cf35c203a7');
  const entries = decodeZip(zip);
  for (const file of prior.files) {
    const bytes = entries.get('QALA_Atlas/' + file.path);
    assert.equal(sha256(bytes), file.sha256, file.path);
    const target = path.join(baseline, file.path);
    await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, bytes, { flag: 'wx' });
  }
  await fs.symlink(dependencies, path.join(baseline, 'node_modules'), 'junction');
  const executable = path.join(dependencies, 'eslint/bin/eslint.js');
  const before = oldFiles.length ? await run([node, executable, '--format', 'json', ...oldFiles], baseline, 'baseline-eslint') : { exitCode: 0, stdoutText: '[]' };
  const after = files.length ? await run([node, executable, '--format', 'json', ...files], tool, 'current-eslint') : { exitCode: 0, stdoutText: '[]' };
  assert.ok([0, 1].includes(before.exitCode)); assert.ok([0, 1].includes(after.exitCode));
  const beforeResults = JSON.parse(before.stdoutText), afterResults = JSON.parse(after.stdoutText);
  function keys(results, base) {
    const map = new Map();
    for (const file of results) for (const message of file.messages) {
      const key = [path.relative(base, file.filePath).split(path.sep).join('/'), message.ruleId, message.severity, message.messageId ?? '', message.message.split('\n\n')[0]].join('\0');
      map.set(key, (map.get(key) || 0) + 1);
    }
    return map;
  }
  const old = keys(beforeResults, baseline), current = keys(afterResults, tool);
  const introduced = [...current].filter(([key, count]) => count > (old.get(key) || 0)).map(([diagnostic, count]) => ({ diagnostic, count: count - (old.get(diagnostic) || 0) }));
  const report = { completed: introduced.length === 0, files, baselineFiles: oldFiles, baselineMessages: beforeResults.reduce((n, f) => n + f.messages.length, 0), currentMessages: afterResults.reduce((n, f) => n + f.messages.length, 0), introduced };
  await write('lint-summary.json', report); return report;
}
let receipt;
try {
  const sourceBefore = await inventory(root);
  const artifact = await prepare(sourceBefore);
  let result, summary, proofPaths, groups, httpRequests = null, httpCountQualification, tests;
  if (label === 'lint') {
    summary = await lint(sourceBefore); result = { exitCode: summary.completed ? 0 : 1 };
  } else {
    let args;
    if (label === 'tests') args = [npm, 'test'];
    else {
      const names = { request: 'request-worker-smoke.mjs', mandate: 'mandate-worker-smoke.mjs', chairman: 'chairman-worker-smoke.mjs', multi: 'multi-organization-worker-smoke.mjs' };
      const parent = ['request', 'chairman'].includes(label) ? directory : path.join(tool, 'outputs');
      const prefix = path.join(parent, label);
      args = ['--experimental-strip-types', path.join(tool, 'tests', names[label]), '--state', path.join(parent, label + '-state'), '--output-prefix', prefix];
      proofPaths = { summary: prefix + '-summary.json', checkpoint: prefix + '-checkpoint.json', run: prefix + '-run.json', restart: prefix + '-verify-restart.json' };
    }
    result = await run([node, ...args], tool, label);
    if (label === 'tests') {
      const count = name => Number(new RegExp('(?:ℹ|#)\\s*' + name + '\\s+(\\d+)', 'u').exec(result.stdoutText + result.stderrText)?.[1] ?? NaN);
      tests = Object.fromEntries(['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'].map(name => [name, count(name)]));
      if (result.exitCode === 0) {
        assert.ok(Number.isInteger(tests.tests) && tests.tests >= 1437, 'All previous tests must be retained.');
        assert.equal(tests.pass, tests.tests);
        for (const name of ['fail', 'cancelled', 'skipped', 'todo']) assert.equal(tests[name], 0, name);
      }
    } else {
      summary = await json(proofPaths.summary);
      const phases = summary.phases;
      groups = Array.isArray(phases) ? { passed: phases.reduce((n, p) => n + p.passed, 0), failed: phases.reduce((n, p) => n + p.failed, 0) } : { passed: summary.checks.filter(c => c.result === 'PASS').length, failed: summary.checks.filter(c => c.result === 'FAIL').length };
      if (label !== 'multi') {
        const phaseCounts = [];
        for (const name of ['run', 'restart']) {
          try { const proof = await json(proofPaths[name]); phaseCounts.push(proof.httpRequests); }
          catch (error) { if (error.code !== 'ENOENT') throw error; }
        }
        if (phaseCounts.length === 2 && phaseCounts.every(Number.isInteger)) httpRequests = phaseCounts.reduce((n, v) => n + v, 0);
      }
      if (httpRequests === null) httpCountQualification = 'This unchanged wrapper/suite does not emit a total HTTP counter; no inferred total is claimed.';
    }
  }
  const sourceAfter = await inventory(root), toolAfter = await inventory(tool);
  assert.deepEqual(await runtimeIdentity(tool), artifact);
  const processQuery = "$p=@(Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(node|workerd)(\\.exe)?$' -and $_.CommandLine -like '*" + directory.replaceAll("'", "''") + "*' } | Select-Object ProcessId,ParentProcessId,Name,CommandLine); ConvertTo-Json -InputObject $p -Depth 4";
  const remaining = JSON.parse(execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-Command', processQuery], { encoding: 'utf8', windowsHide: true }));
  const completed = result.exitCode === 0 && (!summary || summary.completed === true) && sourceAfter.sourceTreeSha256 === sourceBefore.sourceTreeSha256 && toolAfter.sourceTreeSha256 === sourceBefore.sourceTreeSha256 && remaining.length === 0;
  receipt = {
    format: 'qala-review2-qa-command-v1', label, completed, workspace: root, directory, startedAt, finishedAt: new Date().toISOString(),
    exitCode: result.exitCode, children, sourceBefore: trim(sourceBefore), sourceAfter: trim(sourceAfter), sourceStable: sourceAfter.sourceTreeSha256 === sourceBefore.sourceTreeSha256,
    toolSource: trim(toolAfter), sourceCopyExact: toolAfter.sourceTreeSha256 === sourceBefore.sourceTreeSha256, artifact, newBuild: false, dependencyReadOnlyByTask: true,
    ...(proofPaths ? { proofPaths } : {}), ...(groups ? { groups } : {}), ...(tests ? { tests } : {}), httpRequests, ...(httpCountQualification ? { httpCountQualification } : {}),
    ...(summary ? { summary } : {}), restartVerified: summary?.restart?.newRuntimeInstance === true,
    cleanup: { ownRuntimeProcesses: remaining, count: remaining.length, foreignProcessesUntouched: true, scope: directory }, browserAccepted: false,
  };
  await write('receipt.json', receipt);
  console.log(JSON.stringify({ ...receipt, summary: summary ? { completed: summary.completed, restart: summary.restart } : undefined }));
  if (result.stdoutText) console.log(result.stdoutText.split(/\r?\n/u).slice(-12).join('\n'));
  if (result.stderrText) console.error(result.stderrText.split(/\r?\n/u).slice(-8).join('\n'));
  if (!completed) process.exitCode = 1;
} catch (error) {
  await write('failure.json', { completed: false, label, startedAt, finishedAt: new Date().toISOString(), directory, children, error: error.stack || error.message });
  console.error(error.stack || error.message); process.exitCode = 1;
}
