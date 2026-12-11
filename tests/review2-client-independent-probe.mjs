import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = process.env.QALA_CLIENT_REVIEW_SOURCE || fileURLToPath(new URL('../', import.meta.url));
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
  const output = { snapshot: payload(12), snapshotQuery: '', editor: 'plan-sensitive', preview: { key: 'old' }, generation: { dates: ['2026-12-02'] }, state: workspace(12).state, meta: workspace(12).meta, error: '', busy: false, effects: [], calendarGeneration: 0, scopeDenied: false };
  const contextEpoch = { current: 0 }, mutationEpoch = { current: 0 }, loadGeneration = { current: 0 }, projection = { current: workspace(12) }, loadedWorkspaceRef = { current: workspaceId };
  const current = () => contextEpoch.current === 0;
  const setterNames = ['State', 'Meta', 'Busy', 'Toast', 'Error', 'PendingRecordId', 'DocumentId', 'WorkCaseId', 'PublicationId', 'GovernanceId', 'RequestId', 'MandateId', 'RegulatoryId', 'DataReviewId', 'BankStatementId', 'Editor', 'HouseEditor', 'HouseOperation', 'Snapshot', 'SnapshotQuery', 'Loading', 'Nonce', 'Generation', 'Preview', 'ScopeDenied', 'CalendarGeneration'];
  const setters = Object.fromEntries(setterNames.map(suffix => ['set' + suffix, value => { const key = suffix[0].toLowerCase() + suffix.slice(1); output[key] = typeof value === 'function' ? value(output[key] || 0) : value; output.effects.push({ name: 'set' + suffix, value: output[key] }); }]));
  const parentEnv = { isContextCurrent: current, contextEpoch, mutationEpoch, loadGeneration, projection, loadedWorkspaceRef, workspaceId, membershipId, canApplyWorkspaceResponse, ...setters };
  const commit = actual('components/CityApp.tsx', 'commitResponse', parentEnv);
  const deny = actual('components/CityApp.tsx', 'denyContext', parentEnv);
  let fetchHandler = async () => response(payload(12));
  const transport = createWorkspaceTransport({ workspaceId, membershipId }, (...args) => fetchHandler(...args), deny);
  const requests = { current: new Set() }, readEpoch = { current: 0 }, writeEpoch = { current: 0 }, latestRevision = { current: 12 };
  const mounted = { current: true }, calendarBoundary = { current: { generation: 0, denied: false } };
  const env = { current, isContextCurrent: current, mounted, calendarBoundary, calendarGeneration: 0, transport, onCommitted: commit, requestCalendar, downloadCalendar, CalendarClientError, saveCalendarDownload: () => output.effects.push({ name: 'download', value: true }), acceptedRevision: () => projection.current?.state.revision ?? -1, busy: false, requests, readEpoch, writeEpoch, latestRevision, query: 'from=2026-12-01&to=2026-12-07&planId=plan-sensitive', AbortController, JSON, Math, Error, ...setters };
  function render() {
    env.calendarGeneration = output.calendarGeneration;
    env.current = actual('components/CalendarPanel.tsx', 'current', env);
    env.denyCalendarScope = actual('components/CalendarPanel.tsx', 'denyCalendarScope', env);
    env.retryCalendar = actual('components/CalendarPanel.tsx', 'retryCalendar', env);
  }
  render();
  return { output, env, projection, contextEpoch, current, commit, requests, latestRevision, mounted, calendarBoundary, render, fetch: handler => { fetchHandler = handler; }, invoke: (name, ...args) => actual('components/CalendarPanel.tsx', name, env)(...args) };
}
function participants(h) {
  const controller = new AbortController(), capturedCurrent = h.env.current, teams = [];
  const load = actual('components/CalendarPanel.tsx', 'loadParticipants', { valid: () => capturedCurrent() && !controller.signal.aborted, transport: h.env.transport, requestCalendar, onCommitted: h.commit, onScopeDenied: h.env.denyCalendarScope, controller, query: 'from=2026-12-01&to=2026-12-07&entityId=house&templateId=service&organizationId=org', teamKey: 'house-service', setTeam: value => teams.push(value), Error });
  return { load, teams };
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

for (const denying of ['run', 'participants', 'exportRange']) await check(`Unified ${denying} scoped denial blocks an earlier successful preview`, async () => {
  const h = harness(), pending = deferred(); let count = 0;
  h.fetch(() => ++count === 1 ? pending.promise : Promise.resolve(response({ code: 'PLAN_SCOPE', error: 'Scope removed' }, 403)));
  const oldPreview = h.invoke('run', { action: 'preview' });
  const denied = denying === 'participants' ? participants(h).load() : h.invoke(denying, denying === 'run' ? { action: 'save' } : 'csv');
  await denied.catch(() => null);
  assert.equal(h.output.snapshot, null); assert.equal(h.output.scopeDenied, true);
  pending.resolve(response(payload(99)));
  assert.equal(await oldPreview, null);
  assert.equal(h.output.snapshot, null);
  assert.equal(h.projection.current.state.revision, 12);
});

await check('Explicit retry opens a fresh calendar generation without reviving prior callbacks', async () => {
  const h = harness(), pending = deferred(); let count = 0;
  h.fetch(() => ++count === 1 ? pending.promise : Promise.resolve(response({ code: 'PLAN_ACCESS', error: 'Plan access removed' }, 404)));
  const oldRead = actual('components/CalendarPanel.tsx', 'reload', h.env), oldWrite = actual('components/CalendarPanel.tsx', 'run', h.env), oldExport = actual('components/CalendarPanel.tsx', 'exportRange', h.env), oldRetry = actual('components/CalendarPanel.tsx', 'retryCalendar', h.env);
  const oldResponse = oldWrite({ action: 'preview' });
  await oldRead();
  assert.equal(h.env.current(), false);
  await h.invoke('retryCalendar');
  assert.equal(h.env.current(), false, 'Old rendered callbacks stay stale before the new render');
  h.render();
  h.fetch(async () => { count++; return response(payload(13)); });
  await h.invoke('reload');
  assert.equal(h.output.scopeDenied, false);
  const before = count, effects = h.output.effects.length;
  await oldRead(); await oldWrite({ action: 'generate' }); await oldExport('csv'); await oldRetry();
  assert.equal(count, before); assert.equal(h.output.effects.length, effects);
  pending.resolve(response(payload(99))); assert.equal(await oldResponse, null);
  assert.equal(h.output.snapshot.workspace.state.revision, 13); assert.equal(h.projection.current.state.revision, 13);
});

await check('Late participants remain rejected after denied scope and a successful retry', async () => {
  const h = harness(), pending = deferred(); let count = 0;
  h.fetch(() => ++count === 1 ? pending.promise : Promise.resolve(response({ code: 'PLAN_ACCESS', error: 'Denied' }, 404)));
  const team = participants(h), earlier = team.load();
  await h.invoke('reload'); await h.invoke('retryCalendar'); h.render();
  h.fetch(async () => response(payload(13))); await h.invoke('reload');
  pending.resolve(response({ ...payload(99), options: { participants: [{ id: 'private-previous-person' }] } })); await earlier;
  assert.deepEqual(team.teams, []); assert.equal(h.projection.current.state.revision, 13);
});

await check('Ordinary 422 preserves typed editor and does not deny the calendar', async () => {
  const h = harness(), input = { startDate: '2026-', title: 'Retained user text' };
  h.fetch(async () => response({ code: 'DATE', error: 'Incomplete date' }, 422));
  const errors = [], submit = actual('components/CalendarPanel.tsx', 'submit', { current: h.env.current, blocked: false, stale: false, canEdit: true, input, snapshot: h.output.snapshot, plan: undefined, version: 0, run: command => h.invoke('run', command), onClose: () => assert.fail('Editor closed'), onSaved: () => assert.fail('Save accepted'), setError: text => errors.push(text), Error });
  await submit({ preventDefault() {} });
  assert.equal(h.output.scopeDenied, false); assert.equal(h.env.current(), true); assert.equal(h.output.editor, 'plan-sensitive');
  assert.deepEqual(input, { startDate: '2026-', title: 'Retained user text' }); assert.equal(errors.at(-1), 'Incomplete date');
});

await check('Participant 422 keeps scope and editor active while displaying the error', async () => {
  const h = harness(); h.fetch(async () => response({ code: 'PERIOD', error: 'Check range' }, 422));
  const team = participants(h); await team.load();
  assert.equal(h.env.current(), true); assert.equal(h.output.editor, 'plan-sensitive');
  assert.equal(team.teams.length, 1); assert.equal(team.teams[0].error, 'Check range');
});

function slowDenial(status = 404) {
  const cloneStarted = deferred(); let controller;
  const stream = new ReadableStream({ start(value) { controller = value; } });
  const res = new Response(stream, { status, headers: { 'Content-Type': 'application/json' } });
  // REVIEW2 transport consumes the original bounded reader instead of a JSON
  // clone. Observe the same real body-read start; ordering/assertions stay exact.
  const originalBody = res.body, getReader = originalBody.getReader.bind(originalBody);
  originalBody.getReader = (...args) => { cloneStarted.resolve(); return getReader(...args); };
  const clone = res.clone.bind(res);
  res.clone = () => { const copy = clone(), json = copy.json.bind(copy); copy.json = () => { cloneStarted.resolve(); return json(); }; return copy; };
  return { res, cloneStarted, finish() { controller.enqueue(new TextEncoder().encode(JSON.stringify({ code: 'PLAN_ACCESS', error: 'Delayed scoped denial detail' }))); controller.close(); } };
}

await check('Real workspace transport exposes scoped denial before delayed error JSON can allow an old preview', async () => {
  const h = harness(), pending = deferred(), denied = slowDenial(); let count = 0;
  h.fetch(() => ++count === 1 ? pending.promise : Promise.resolve(denied.res));
  const old = h.invoke('run', { action: 'preview' }), rejectingRead = h.invoke('reload');
  await denied.cloneStarted.promise;
  pending.resolve(response(payload(99))); await old;
  const revisionWhileErrorBodyPending = h.projection.current.state.revision;
  denied.finish(); await rejectingRead;
  assert.equal(revisionWhileErrorBodyPending, 12, '403/404 headers already received by actual transport must invalidate older calendar continuations before body JSON finishes');
});

await check('Real workspace transport exposes scoped denial before delayed error JSON can allow a Blob download', async () => {
  const h = harness(), bytes = deferred(), started = deferred(), denied = slowDenial();
  h.fetch(url => String(url).includes('/export?') ? Promise.resolve({ ok: true, headers: new Headers({ 'X-Qala-Revision': '12' }), blob: () => { started.resolve(); return bytes.promise; } }) : Promise.resolve(denied.res));
  const exporting = h.invoke('exportRange', 'csv'); await started.promise;
  const rejectingRead = h.invoke('reload'); await denied.cloneStarted.promise;
  bytes.resolve(new Blob(['private bytes that should be suppressed'])); await exporting;
  const downloadedWhileErrorBodyPending = h.output.effects.some(effect => effect.name === 'download');
  denied.finish(); await rejectingRead;
  assert.equal(downloadedWhileErrorBodyPending, false, 'The real transport must not delay the calendar denial boundary behind clone().json()');
});

const files = [...Object.keys(sources), 'lib/calendar-client.ts', 'lib/workspace-context.ts', 'lib/workspace-client-projection.ts', 'lib/workspace-route.ts'];
const independentOriginal = path.resolve(root, '../handoff-v022/root-review/review2-input/client-review1-final/probe.mjs');
function assertionCalls(code) {
  const parsed = ts.createSourceFile('probe.mjs', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS), calls = [];
  function visit(node) { if (ts.isCallExpression(node) && node.expression.getText(parsed).startsWith('assert.')) calls.push(node.getText(parsed)); ts.forEachChild(node, visit); }
  visit(parsed); return calls;
}
const originalBytes = fs.readFileSync(independentOriginal), adaptedBytes = fs.readFileSync(fileURLToPath(import.meta.url));
const originalCalls = assertionCalls(originalBytes.toString('utf8')), adaptedCalls = assertionCalls(adaptedBytes.toString('utf8'));
if (JSON.stringify(originalCalls) !== JSON.stringify(adaptedCalls)) throw new Error('Independent assertion calls changed; only harness/path adaptations are allowed.');
const summary = { sourceRoot: root, methodology: 'Executed actual TypeScript helpers and AST-extracted product callbacks in Node with controlled promises; no browser, DOM, or visual claim.', verifiedAt: new Date().toISOString(), independentOriginal, originalProbeSha256: crypto.createHash('sha256').update(originalBytes).digest('hex'), adaptedProbeSha256: crypto.createHash('sha256').update(adaptedBytes).digest('hex'), originalAssertionCalls: originalCalls.length, allOriginalAssertionCallsExactlyPreserved: true, sourceFiles: files.map(file => ({ path: file, sha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex') })), passed: results.filter(x => x.result === 'PASS').length, failed: results.filter(x => x.result === 'FAIL').length, results };
const outputDirectory = process.env.QALA_CLIENT_REVIEW_OUTPUT || path.join(root, 'outputs', 'review2-client-independent-' + Date.now());
fs.mkdirSync(outputDirectory, { recursive: true });
fs.writeFileSync(path.join(outputDirectory, 'probe-results.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
if (summary.failed) process.exitCode = 1;
