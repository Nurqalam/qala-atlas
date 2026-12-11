#!/usr/bin/env node
// Compare every v0.22 changed executable with the exact accepted v0.21 ZIP bytes.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { decodeZip, sha256 } from '../scripts/package-local-project.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const review1 = process.argv.includes('--review1');
const review2 = process.argv.includes('--review2');
const baselinePath = path.resolve(root, review2 ? '../handoff-v022/review1/QALA-Atlas-0.22.0-source.zip' : review1 ? '../handoff-v022/QALA-Atlas-0.22.0-source.zip' : '../handoff-v022/BASELINE-v021-source.zip');
const baselineBytes = await readFile(baselinePath);
assert.equal(sha256(baselineBytes), review2 ? 'fd7bd6c8aee3e7c70002b2fa0936d1fd983042450068de3368fbddaf6b9e02e4' : review1 ? 'af6a39a6c7ee86537b1df845296f2d17254d8619f8084a60d3b91c40d9eac126' : 'a40e2bab6d8d13c01da447a9845063e8356d618daf9ed0db4466f5d103e52d4c');
const original = decodeZip(baselineBytes);
const candidates = [...new Set(execFileSync('git', ['ls-files', '-m', '-o', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean))].filter(name => /\.(?:[cm]?js|tsx?)$/u.test(name)).sort();
const eslint = new ESLint({ cwd: root });
const files = [], totals = { baseline: { errors: 0, warnings: 0 }, current: { errors: 0, warnings: 0 }, introduced: 0 };
const diagnostics = result => result.messages.map(({ ruleId, severity, message }) => ({ ruleId, severity, message }));
const key = message => JSON.stringify({ ...message, message: message.message.split(/\n\n(?=[A-Za-z]:[\\/])/u)[0] });
for (const filename of candidates) {
  const bytes = await readFile(path.join(root, filename));
  const baseline = original.get('QALA_Atlas/' + filename) || original.get(filename);
  if (baseline?.equals(bytes)) continue;
  const currentResult = (await eslint.lintText(bytes.toString('utf8'), { filePath: filename }))[0];
  const baselineResult = baseline ? (await eslint.lintText(baseline.toString('utf8'), { filePath: filename }))[0] : { errorCount: 0, warningCount: 0, messages: [] };
  const available = new Map();
  for (const message of diagnostics(baselineResult)) available.set(key(message), (available.get(key(message)) || 0) + 1);
  const introduced = diagnostics(currentResult).filter(message => { const remaining = available.get(key(message)) || 0; if (!remaining) return true; available.set(key(message), remaining - 1); return false; });
  totals.baseline.errors += baselineResult.errorCount; totals.baseline.warnings += baselineResult.warningCount;
  totals.current.errors += currentResult.errorCount; totals.current.warnings += currentResult.warningCount; totals.introduced += introduced.length;
  files.push({ filename, sha256: sha256(bytes), baseline: { errors: baselineResult.errorCount, warnings: baselineResult.warningCount, messages: diagnostics(baselineResult) },
    current: { errors: currentResult.errorCount, warnings: currentResult.warningCount, messages: diagnostics(currentResult) }, introduced });
}
assert.ok(files.length > 0);
await mkdir(path.join(root, 'outputs'), { recursive: true });
const output = path.join(root, 'outputs', `${review2 ? 'review2-' : review1 ? 'review1-' : ''}calendar-lint-${Date.now()}.json`);
await writeFile(output, JSON.stringify({ command: 'node tests/calendar-release-lint.mjs' + (review2 ? ' --review2' : review1 ? ' --review1' : ''), baselinePath, baselineSha256: sha256(baselineBytes), filesChecked: files.length, totals, files }, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ output, filesChecked: files.length, ...totals }));
assert.equal(totals.introduced, 0, 'Fix new diagnostics; preserve and report historical lint debt.');
