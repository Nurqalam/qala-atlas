#!/usr/bin/env node
// Compare every v021 changed/new executable source against the accepted v020 bytes.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { ESLint } from 'eslint';

const checkpointBytes = await readFile(new URL('../../handoff-v021/BASELINE-v020.json.gz', import.meta.url));
const checkpoint = JSON.parse(gunzipSync(checkpointBytes));
const accepted = new Map(checkpoint.files.map(file => [file.path, Buffer.from(file.base64, 'base64')]));
const filenames = [...new Set(execFileSync('git', ['ls-files', '-m', '-o', '--exclude-standard', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean))].filter(name => /\.(?:[cm]?js|tsx?)$/u.test(name)).sort();
const eslint = new ESLint(), files = [], totals = { baseline: { errors: 0, warnings: 0 }, current: { errors: 0, warnings: 0 }, introduced: 0 };
const diagnostics = result => result.messages.map(message => ({ ruleId: message.ruleId, severity: message.severity, message: message.message }));
// React Compiler embeds absolute source locations/code frames in its message.
// Compare the diagnostic text before that frame; keep full raw messages below for independent review.
const diagnosticKey = message => JSON.stringify({ ...message, message: message.message.split(/\n\n(?=[A-Za-z]:[\\/])/u)[0] });
const counts = messages => { const result = new Map(); for (const message of messages) { const key = diagnosticKey(message); result.set(key, (result.get(key) || 0) + 1); } return result; };
for (const filename of filenames) {
  const currentBytes = await readFile(filename);
  let previous = accepted.get(filename);
  if (!previous) { try { previous = execFileSync('git', ['show', checkpoint.baseCommit + ':' + filename], { stdio: ['ignore', 'pipe', 'ignore'] }); } catch { /* A new file has no old diagnostics. */ } }
  if (previous?.equals(currentBytes)) continue;
  const current = (await eslint.lintText(currentBytes.toString('utf8'), { filePath: filename }))[0];
  const baseline = previous ? (await eslint.lintText(previous.toString('utf8'), { filePath: filename }))[0] : { errorCount: 0, warningCount: 0, messages: [] };
  const before = counts(diagnostics(baseline)), introduced = diagnostics(current).filter(message => { const key = diagnosticKey(message), available = before.get(key) || 0; if (available) { before.set(key, available - 1); return false; } return true; });
  totals.baseline.errors += baseline.errorCount; totals.baseline.warnings += baseline.warningCount;
  totals.current.errors += current.errorCount; totals.current.warnings += current.warningCount; totals.introduced += introduced.length;
  files.push({ filename, baseline: { errors: baseline.errorCount, warnings: baseline.warningCount, messages: diagnostics(baseline) }, current: { errors: current.errorCount, warnings: current.warningCount, messages: diagnostics(current) }, introduced });
}
assert.ok(files.length > 0);
await writeFile('outputs/v021-lint-final.json', JSON.stringify({ command: 'node tests/multi-organization-lint.mjs', acceptedCheckpointSha256: createHash('sha256').update(checkpointBytes).digest('hex'), filesChecked: files.length, totals, files }, null, 2) + '\n');
console.log(JSON.stringify({ filesChecked: files.length, ...totals }));
assert.equal(totals.introduced, 0, 'New ESLint diagnostics must be fixed; historical baseline is reported separately.');
