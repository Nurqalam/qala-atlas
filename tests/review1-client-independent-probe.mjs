import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Adapted harness only: original expectations/assertions are preserved.
const root = process.env.QALA_CLIENT_REVIEW_SOURCE || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'package.json'));
const ts = require('typescript');
const { requestCalendar, downloadCalendar, CalendarClientError } = await import(pathToFileURL(path.join(root, 'lib/calendar-client.ts')));
const { createWorkspaceTransport } = await import(pathToFileURL(path.join(root, 'lib/workspace-context.ts')));
const { canApplyWorkspaceResponse } = await import(pathToFileURL(path.join(root, 'lib/workspace-client-projection.ts')));
const { formatWorkspaceRoute, parseWorkspaceRoute } = await import(pathToFileURL(path.join(root, 'lib/workspace-route.ts')));

const sources = Object.fromEntries(['components/CalendarPanel.tsx', 'components/CityApp.tsx'].map(file => [file, fs.readFileSync(path.join(root, file), 'utf8')]));
function actual(file, name, environment) {
  const ast = ts.createSourceFile(file, sources[file], ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let found;
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) {
      const initializer = node.initializer;
      found = initializer && ts.isCallExpression(initializer) && initializer.expression.getText(ast) === 'useCallback' ? initializer.arguments[0] : initializer;
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(found, `Actual source declaration: ${file}:${name}`);
  const scope = { ...environment };
  const program = ts.transpileModule(`globalThis.selected = (${found.getText(ast)});`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React } }).outputText;
  vm.runInNewContext(program, scope);
  return scope.selected;
}
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
const workspaceId = 'ws_' + 'a'.repeat(32), membershipId = 'member-A';
const workspace = revision => ({ state: { revision, works: [{ id: 'work-visible-before' }] }, meta: { workspaceId, membershipId } });
const payload = revision => ({ workspace: workspace(revision), calendar: { revision, items: [{ id: 'calendar-sensitive' }] }, plans: [{ id: 'plan-sensitive' }], result: { dates: ['2026-12-02'] } });
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
function harness() {
  const output = { snapshot: payload(12), snapshotQuery: '', editor: 'plan-sensitive', preview: { key: 'old' }, generation: { dates: ['2026-12-02'] }, state: workspace(12).state, meta: workspace(12).meta, error: '', busy: false, effects: [] };
  const contextEpoch = { current: 0 }, mutationEpoch = { current: 0 }, loadGeneration = { current: 0 }, projection = { current: workspace(12) }, loadedWorkspaceRef = { current: workspaceId };
  const current = () => contextEpoch.current === 0;
  const setterNames = ['State', 'Meta', 'Busy', 'Toast', 'Error', 'PendingRecordId', 'DocumentId', 'WorkCaseId', 'PublicationId', 'GovernanceId', 'RequestId', 'MandateId', 'RegulatoryId', 'DataReviewId', 'BankStatementId', 'Editor', 'HouseEditor', 'HouseOperation', 'Snapshot', 'SnapshotQuery', 'Loading', 'Nonce', 'Generation', 'Preview', 'ScopeDenied'];
  const setters = Object.fromEntries(setterNames.map(suffix => ['set' + suffix, value => { const key = suffix[0].toLowerCase() + suffix.slice(1); output[key] = typeof value === 'function' ? value(output[key] || 0) : value; output.effects.push({ name: 'set' + suffix, value: output[key] }); }]));
  const parentEnv = { isContextCurrent: current, contextEpoch, mutationEpoch, loadGeneration, projection, loadedWorkspaceRef, workspaceId, membershipId, canApplyWorkspaceResponse, ...setters };
  const commit = actual('components/CityApp.tsx', 'commitResponse', parentEnv);
  const deny = actual('components/CityApp.tsx', 'denyContext', parentEnv);
  let fetchHandler = async () => response(payload(12));
  const transport = createWorkspaceTransport({ workspaceId, membershipId }, (...args) => fetchHandler(...args), deny);
  const requests = { current: new Set() }, readEpoch = { current: 0 }, writeEpoch = { current: 0 }, latestRevision = { current: 12 };
  const env = { mounted: { current: true }, calendarBoundary: { current: { generation: 0, denied: false } }, calendarGeneration: 0, isContextCurrent: current, current, transport, onCommitted: commit, requestCalendar, downloadCalendar, CalendarClientError, saveCalendarDownload: () => output.effects.push({ name: 'download', value: true }), acceptedRevision: () => projection.current?.state.revision ?? -1, busy: false, requests, readEpoch, writeEpoch, latestRevision, query: 'from=2026-12-01&to=2026-12-07&planId=plan-sensitive', AbortController, JSON, Math, Error, ...setters };
  env.current = actual('components/CalendarPanel.tsx', 'current', env);
  env.denyCalendarScope = actual('components/CalendarPanel.tsx', 'denyCalendarScope', env);
  return { output, env, projection, contextEpoch, current, commit, requests, latestRevision, fetch: handler => { fetchHandler = handler; }, invoke: (name, ...args) => actual('components/CalendarPanel.tsx', name, env)(...args) };
}

const results = [];
async function check(name, run) {
  try { const details = await run(); results.push({ name, result: 'PASS', details: details ?? null }); }
  catch (error) { results.push({ name, result: 'FAIL', message: error.message, actual: error.actual, expected: error.expected, stack: error.stack }); }
}

await check('Actual reload cannot roll back a newer POST snapshot', async () => {
  const h = harness(), pending = deferred(); let bodyReads = 0;
  h.fetch((url, init) => init?.method === 'POST' ? Promise.resolve(response(payload(13))) : pending.promise);
  const loading = h.invoke('reload');
  await h.invoke('run', { action: 'preview' });
  pending.resolve({ ok: true, json: async () => { bodyReads++; return payload(12); } });
  await loading;
  assert.equal(h.output.snapshot.workspace.state.revision, 13);
  assert.equal(h.projection.current.state.revision, 13);
  assert.equal(bodyReads, 0);
});

await check('Actual run rejects a late response older than live-sync accepted projection', async () => {
  const h = harness(), pending = deferred();
  h.fetch(() => pending.promise);
  const saving = h.invoke('run', { action: 'save' });
  assert.equal(h.commit(workspace(14)), true);
  pending.resolve(response(payload(13)));
  assert.equal(await saving, null);
  assert.equal(h.projection.current.state.revision, 14);
  assert.equal(h.output.state.revision, 14);
  assert.equal(h.output.busy, false);
});

for (const denyingMethod of ['reload', 'run', 'exportRange']) await check(`Actual ${denyingMethod} transport denial clears parent and rejects late success`, async () => {
  const h = harness(), pending = deferred(); let count = 0;
  h.fetch(() => ++count === 1 ? pending.promise : Promise.resolve(response({ code: 'MEMBERSHIP_ACCESS', error: 'Representation revoked' }, 403)));
  const earlier = h.invoke('run', { action: 'preview' });
  await h.invoke(denyingMethod, denyingMethod === 'run' ? { action: 'generate' } : 'csv');
  assert.equal(h.current(), false);
  assert.equal(h.projection.current, null);
  assert.equal(h.output.state, null);
  const effectsBefore = h.output.effects.length;
  pending.resolve(response(payload(99)));
  assert.equal(await earlier, null);
  assert.equal(h.output.effects.length, effectsBefore);
});

await check('Scoped PLAN_ACCESS denial cannot be undone by an earlier in-flight preview', async () => {
  const h = harness(), pending = deferred();
  h.fetch((url, init) => init?.method === 'POST' ? pending.promise : Promise.resolve(response({ code: 'PLAN_ACCESS', error: 'Selected plan no longer readable' }, 404)));
  const earlier = h.invoke('run', { action: 'preview', id: 'plan-sensitive' });
  await h.invoke('reload');
  assert.equal(h.output.snapshot, null, 'The newer denial initially clears the local plan');
  pending.resolve(response(payload(12)));
  await earlier;
  assert.equal(h.output.snapshot, null, 'An old preview response must not restore the plan after its access was denied');
});

await check('Scoped PLAN_ACCESS denial cancels an export whose bytes arrive afterwards', async () => {
  const h = harness(), bytes = deferred(), started = deferred();
  h.fetch(url => String(url).includes('/export?') ? Promise.resolve({ ok: true, headers: new Headers({ 'X-Qala-Revision': '12' }), blob: () => { started.resolve(); return bytes.promise; } }) : Promise.resolve(response({ code: 'PLAN_ACCESS', error: 'Selected plan no longer readable' }, 404)));
  const download = h.invoke('exportRange', 'csv');
  await started.promise;
  await h.invoke('reload');
  assert.equal(h.output.snapshot, null);
  bytes.resolve(new Blob(['previously authorized private calendar']));
  await download;
  assert.equal(h.output.effects.some(effect => effect.name === 'download'), false, 'A successful download must not start after the same scope was denied');
});

await check('Scoped POST PLAN_SCOPE denial immediately clears the plan presentation', async () => {
  const h = harness();
  h.fetch(() => Promise.resolve(response({ code: 'PLAN_SCOPE', error: 'House or template scope no longer available' }, 403)));
  await assert.rejects(h.invoke('run', { action: 'preview' }), /House or template scope no longer available/);
  assert.equal(h.output.snapshot, null, 'Keep rejected typed input separately, but remove denied source data immediately');
});

for (const callback of ['reload', 'run', 'exportRange']) await check(`Actual unmounted ${callback} continuation cannot change state or download`, async () => {
  const h = harness(), pending = deferred(); let mounted = true;
  h.env.current = () => mounted && h.current();
  h.fetch(() => pending.promise);
  const running = h.invoke(callback, callback === 'run' ? { action: 'generate' } : 'json');
  mounted = false;
  h.output.effects.length = 0;
  pending.resolve(response(payload(15)));
  await running;
  assert.deepEqual(h.output.effects, []);
  assert.equal(h.requests.current.size, 0);
});

for (const calendarTarget of ['plan-sensitive', 'building-22', '']) await check(`Actual separate-window URL preserves calendar target ${calendarTarget || '(unfiltered)'}`, () => {
  const href = actual('components/CityApp.tsx', 'separateCabinetHref', { page: 'calendar', formatWorkspaceRoute, activeWorkspaceId: workspaceId, membershipId, meta: { membershipId }, selectedId: 'building-18', calendarTarget, portalOrganizationId: '' });
  const parsed = parseWorkspaceRoute(href.slice(1));
  assert.equal(parsed.workspaceId, workspaceId);
  assert.equal(parsed.membershipId, membershipId);
  assert.equal(parsed.objectId || '', calendarTarget, 'A separate cabinet should reopen the calendar plan or house currently shown');
});

const files = [...Object.keys(sources), 'lib/calendar-client.ts', 'lib/workspace-context.ts', 'lib/workspace-client-projection.ts', 'lib/workspace-route.ts'];
const summary = { sourceRoot: root, methodology: 'Executed actual TypeScript helpers and AST-extracted product callbacks in Node with controlled promises; no browser, DOM, or visual claim.', verifiedAt: new Date().toISOString(), sourceFiles: files.map(file => ({ path: file, sha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex') })), passed: results.filter(x => x.result === 'PASS').length, failed: results.filter(x => x.result === 'FAIL').length, results };
const outputDirectory = process.env.QALA_CLIENT_REVIEW_OUTPUT || path.join(root, 'outputs', 'review1-client-independent-final-' + Date.now());
fs.mkdirSync(outputDirectory, { recursive: true });
fs.writeFileSync(path.join(outputDirectory, 'probe-results.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
if (summary.failed) process.exitCode = 1;
