import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CalendarClientError, requestCalendar, downloadCalendar } from '../lib/calendar-client.ts';
import { canApplyWorkspaceResponse } from '../lib/workspace-client-projection.ts';
import { createWorkspaceTransport, navigationContextError } from '../lib/workspace-context.ts';
import { formatWorkspaceRoute, parseWorkspaceRoute } from '../lib/workspace-route.ts';
import type { WorkspaceResponse } from '../lib/contracts.ts';

// Execute the actual product helpers and extracted component callbacks with
// controlled promises. These are continuation/URL regressions, not browser tests.
function deferred<T>() { let resolve!: (value: T) => void, reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
const workspace = (revision = 12): WorkspaceResponse => ({ state: { revision }, meta: { workspaceId: 'ws_' + 'a'.repeat(32), membershipId: 'member-A' } } as WorkspaceResponse);
const body = (revision = 12) => ({ workspace: workspace(revision), calendar: { items: [], revision }, plans: [], occurrences: [], options: {} });
const response = (value: unknown = body(), status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
function harness() {
  let generation = 0, accepted: WorkspaceResponse | null = null;
  const epoch = generation, effects: unknown[] = [], requests: string[] = [];
  let handler: (path: string) => Promise<Response> = async () => response();
  const current = () => generation === epoch;
  const options = { current, transport: { fetch: (path: string) => { requests.push(path); return handler(path); } }, onWorkspace: (value: WorkspaceResponse) => { if (!canApplyWorkspaceResponse(accepted, value, { workspaceId: workspace().meta.workspaceId, membershipId: 'member-A' })) return false; accepted = value; effects.push(value); return true; } };
  return { options, effects, requests, change: (back = false) => { generation++; if (back) generation++; }, handler: (value: typeof handler) => { handler = value; }, accept: (value: WorkspaceResponse) => { accepted = value; } };
}
for (const action of ['GET', 'preview', 'save', 'generate']) {
  for (const back of [false, true]) {
    const label = action + (back ? ' A→Б→A' : ' A→Б');
    test(label + ': stale callback cannot begin fetch', async () => { const h = harness(); h.change(back); assert.equal(await requestCalendar(h.options, '/api/calendar'), null); assert.equal(h.requests.length, 0); });
    test(label + ': late response cannot read body or commit', async () => { const h = harness(), pending = deferred<Response>(); let reads = 0; h.handler(() => pending.promise); const result = requestCalendar(h.options, '/api/calendar', action === 'GET' ? undefined : { method: 'POST', body: JSON.stringify({ action }) }); h.change(back); pending.resolve({ ok: true, json: async () => { reads++; return body(); } } as Response); assert.equal(await result, null); assert.equal(reads, 0); assert.deepEqual(h.effects, []); });
    test(label + ': delayed JSON cannot commit', async () => { const h = harness(), pending = deferred<unknown>(), started = deferred<void>(); h.handler(async () => ({ ok: true, json: () => { started.resolve(); return pending.promise; } } as Response)); const result = requestCalendar(h.options, '/api/calendar'); await started.promise; h.change(back); pending.resolve(body()); assert.equal(await result, null); assert.deepEqual(h.effects, []); });
  }
}
test('calendar GET cannot roll accepted revision 13 back to 12', async () => { const h = harness(); h.accept(workspace(13)); assert.equal(await requestCalendar(h.options, '/api/calendar'), null); assert.deepEqual(h.effects, []); });
test('preview/save/generation use the same monotonically accepted projection', async () => { const h = harness(); for (const revision of [14, 13, 15, 12]) { h.handler(async () => response(body(revision))); const result = await requestCalendar(h.options, '/api/calendar', { method: 'POST' }); assert.equal(!!result, revision === 14 || revision === 15); } assert.deepEqual(h.effects.map(value => (value as WorkspaceResponse).state.revision), [14, 15]); });
test('rejected parent commit suppresses every result continuation', async () => { const h = harness(); h.options.onWorkspace = () => false; assert.equal(await requestCalendar(h.options, '/api/calendar'), null); });
test('parent commit invalidating context suppresses result continuation', async () => { const h = harness(); h.options.onWorkspace = () => { h.change(true); return true; }; assert.equal(await requestCalendar(h.options, '/api/calendar'), null); });
test('calendar server validation message is preserved', async () => { const h = harness(); h.handler(async () => response({ error: 'Некорректная дата начала' }, 422)); await assert.rejects(requestCalendar(h.options, '/api/calendar'), /Некорректная дата начала/); });
test('calendar HTTP context contains exact workspace and membership', async () => { const requests: string[] = []; const transport = createWorkspaceTransport({ workspaceId: workspace().meta.workspaceId, membershipId: 'member-A' }, (async url => { requests.push(String(url)); return response(); }) as typeof fetch); await transport.fetch('/api/calendar?from=2026-12-01&to=2026-12-07'); const url = new URL(requests[0], 'http://localhost'); assert.equal(url.searchParams.get('workspaceId'), workspace().meta.workspaceId); assert.equal(url.searchParams.get('membershipId'), 'member-A'); });

for (const back of [false, true]) {
  test('export stale fetch cannot start ' + (back ? 'A→Б→A' : 'A→Б'), async () => { const h = harness(); h.change(back); assert.equal(await downloadCalendar({ ...h.options, revision: () => 12, save: () => assert.fail('Stale download') }, '/api/calendar/export', 'csv'), false); assert.equal(h.requests.length, 0); });
  test('export delayed bytes cannot initiate download ' + (back ? 'A→Б→A' : 'A→Б'), async () => { const h = harness(), pending = deferred<Blob>(), started = deferred<void>(); h.handler(async () => ({ ok: true, headers: new Headers({ 'X-Qala-Revision': '12' }), blob: () => { started.resolve(); return pending.promise; } } as Response)); const done = downloadCalendar({ ...h.options, revision: () => 12, save: () => assert.fail('Stale download') }, '/api/calendar/export', 'csv'); await started.promise; h.change(back); pending.resolve(new Blob(['test'])); assert.equal(await done, false); });
}
test('export refuses revision that became stale while reading bytes', async () => { const h = harness(), pending = deferred<Blob>(), started = deferred<void>(); let revision = 12; h.handler(async () => ({ ok: true, headers: new Headers({ 'X-Qala-Revision': '12' }), blob: () => { started.resolve(); return pending.promise; } } as Response)); const done = downloadCalendar({ ...h.options, revision: () => revision, save: () => assert.fail('Stale download') }, '/api/calendar/export', 'json'); await started.promise; revision = 13; pending.resolve(new Blob(['test'])); await assert.rejects(done, /Сведения изменились/); });
test('export requires revision metadata even for initial revision zero', async () => { const h = harness(); await assert.rejects(downloadCalendar({ ...h.options, revision: () => 0, save: () => assert.fail('Unversioned download') }, '/api/calendar/export', 'csv'), /Сведения изменились/); });
test('export downloads server-confirmed bytes and revision filename', async () => { const h = harness(); h.handler(async () => new Response('a,b\n1,2', { headers: { 'X-Qala-Revision': '14' } })); let saved: { blob: Blob; filename: string } | undefined; assert.equal(await downloadCalendar({ ...h.options, revision: () => 12, save: (blob, filename) => { saved = { blob, filename }; } }, '/api/calendar/export', 'csv'), true); assert.equal(saved?.filename, 'qala-calendar-r14.csv'); assert.equal(await saved?.blob.text(), 'a,b\n1,2'); });

const source = await readFile(new URL('../components/CalendarPanel.tsx', import.meta.url), 'utf8');
function exact(name: string, env: Record<string, unknown>, actualSource = source): (...args: unknown[]) => Promise<unknown> {
  const file = ts.createSourceFile('ActualComponent.tsx', actualSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX); let found: ts.Node | undefined;
  const visit = (node: ts.Node) => { if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node; if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) { const value = node.initializer; found = value && ts.isCallExpression(value) && value.expression.getText(file) === 'useCallback' ? value.arguments[0] : value; } ts.forEachChild(node, visit); }; visit(file); assert.ok(found, 'Actual callback ' + name + ' exists');
  const context = { ...env }; vm.runInNewContext(ts.transpileModule('globalThis.exact=(' + found.getText(file) + ');', { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, context); return (context as typeof context & { exact: (...args: unknown[]) => Promise<unknown> }).exact;
}
function componentHarness() {
  const h = harness(), effects: Array<{ name: string; value: unknown }> = [], requests = { current: new Set<AbortController>() }, readEpoch = { current: 0 }, writeEpoch = { current: 0 };
  const env: Record<string, unknown> = { mounted: { current: true }, calendarBoundary: { current: { generation: 0, denied: false } }, calendarGeneration: 0, isContextCurrent: h.options.current, current: h.options.current, transport: h.options.transport, onCommitted: h.options.onWorkspace, requestCalendar, downloadCalendar, CalendarClientError, saveCalendarDownload: () => effects.push({ name: 'download', value: true }), acceptedRevision: () => 12, busy: false, requests, readEpoch, writeEpoch, latestRevision: { current: 12 }, query: 'from=2026-12-01&to=2026-12-07', AbortController, JSON, Math, Error,
    ...Object.fromEntries(['setBusy', 'setError', 'setSnapshot', 'setSnapshotQuery', 'setLoading', 'setNonce', 'setEditor', 'setGeneration', 'setPreview', 'setScopeDenied'].map(name => [name, (value: unknown) => effects.push({ name, value })])) };
  env.setCalendarGeneration = (value: number) => { env.calendarGeneration = value; };
  function render() { env.current = exact('current', env); env.denyCalendarScope = exact('denyCalendarScope', env); env.retryCalendar = exact('retryCalendar', env); }
  render();
  return { ...h, effects, env, controllers: requests, readEpoch, writeEpoch, render };
}
for (const callback of ['reload', 'run', 'exportRange']) {
  for (const back of [false, true]) {
    test('actual ' + callback + ' callback cannot begin after ' + (back ? 'A→Б→A' : 'A→Б'), async () => { const h = componentHarness(); h.change(back); await exact(callback, h.env)(callback === 'run' ? { action: 'generate' } : 'csv'); assert.deepEqual(h.effects, []); assert.equal(h.controllers.current.size, 0); assert.equal(h.requests.length, 0); });
    test('actual ' + callback + ' late result changes no data/error/busy after ' + (back ? 'A→Б→A' : 'A→Б'), async () => { const h = componentHarness(), pending = deferred<Response>(); h.handler(() => pending.promise); const done = exact(callback, h.env)(callback === 'run' ? { action: 'save' } : 'csv'); h.change(back); h.effects.length = 0; pending.resolve(response()); await done; assert.deepEqual(h.effects, []); assert.equal(h.controllers.current.size, 0); });
  }
}
test('actual plan save preserves partially entered dates and text on server error', async () => {
  const input = { startDate: '2026-1', endDate: '2027-', title: 'Мой несохранённый ввод' }, errors: string[] = [];
  await exact('submit', { current: () => true, blocked: false, stale: false, canEdit: true, input, snapshot: { workspace: workspace() }, plan: undefined, version: 0, run: async () => { throw new Error('Проверьте дату начала'); }, onClose: () => assert.fail('Editor must stay open'), setError: (value: string) => errors.push(value), Error })({ preventDefault() {} });
  assert.deepEqual(input, { startDate: '2026-1', endDate: '2027-', title: 'Мой несохранённый ввод' }); assert.equal(errors.at(-1), 'Проверьте дату начала');
});
test('actual confirmed creation opens the exact saved plan, clearing previous house through navigation', async () => { const opened: string[] = []; await exact('submit', { current: () => true, blocked: false, stale: false, canEdit: true, input: {}, snapshot: { workspace: workspace() }, plan: undefined, version: 0, run: async () => ({ savedPlanId: 'plan-confirmed' }), onSaved: (id: string) => opened.push(id), onClose: () => assert.fail('Use exact saved plan navigation'), setError: () => {}, Error })({ preventDefault() {} }); assert.deepEqual(opened, ['plan-confirmed']); });
test('actual confirmed edit closes only its current editor', async () => { let closed = 0; await exact('submit', { current: () => true, blocked: false, stale: false, canEdit: true, input: {}, snapshot: { workspace: workspace() }, plan: { id: 'plan-existing' }, version: 3, run: async () => ({ savedPlanId: 'plan-existing' }), onSaved: () => assert.fail('Keep current selected plan'), onClose: () => { closed++; }, setError: () => {}, Error })({ preventDefault() {} }); assert.equal(closed, 1); });
test('actual plan field change retains incomplete date strings in other fields', async () => { let input = { startDate: '2026-1', endDate: '2027-', title: 'До' }; const change = exact('change', { setInput: (update: (before: typeof input) => typeof input) => { input = update(input); } }); await change('title', 'После'); assert.deepEqual(JSON.parse(JSON.stringify(input)), { startDate: '2026-1', endDate: '2027-', title: 'После' }); });
test('actual exportRange pins the accepted revision in the server URL', async () => { const h = componentHarness(); h.env.acceptedRevision = () => 14; h.handler(async () => new Response('data', { headers: { 'X-Qala-Revision': '14' } })); await exact('exportRange', h.env)('csv'); const url = new URL(h.requests[0], 'http://localhost'); assert.equal(url.searchParams.get('expectedRevision'), '14'); assert.equal(url.searchParams.get('format'), 'csv'); assert.equal(h.effects.some(item => item.name === 'download'), true); });
test('actual unsaved preview identity includes the selected calculation range', () => { const env = { JSON, input: { startDate: '2026-12-01' }, from: '2026-12-01', to: '2026-12-07' }; const first = exact('key', env) as unknown as string, second = exact('key', { ...env, to: '2026-12-14' }) as unknown as string; assert.notEqual(first, second); assert.deepEqual(JSON.parse(first), [env.input, env.from, env.to]); });
test('actual calendar fetch clears data and editor on source scope denial', async () => { const h = componentHarness(); h.handler(async () => response({ code: 'PLAN_ACCESS', error: 'План недоступен' }, 404)); await exact('reload', h.env)(); assert.ok(h.effects.some(item => item.name === 'setSnapshot' && item.value === null)); assert.ok(h.effects.some(item => item.name === 'setEditor' && item.value === null)); assert.ok(h.effects.some(item => item.name === 'setPreview' && item.value === null)); });
for (const callback of ['previewDates', 'previewPlan', 'generate', 'changeStatus', 'submit']) {
  for (const back of [false, true]) {
    test('actual ' + callback + ' stale stage cannot start ' + (back ? 'A→Б→A' : 'A→Б'), async () => { const h = harness(), effects: string[] = []; h.change(back); const env = { current: h.options.current, run: () => { effects.push('request'); }, blocked: false, busy: false, stale: false, canEdit: true, selectedPlan: { id: 'plan', version: 1 }, setError: () => effects.push('error') }; await exact(callback, env)(callback === 'submit' ? { preventDefault() {} } : 'active'); assert.deepEqual(effects, []); });
    test('actual ' + callback + ' late continuation cannot update or close editor ' + (back ? 'A→Б→A' : 'A→Б'), async () => { const h = harness(), pending = deferred<unknown>(), effects: string[] = []; const selectedPlan = { id: 'plan', version: 1, status: 'active' }, env = { current: h.options.current, run: () => pending.promise, blocked: false, busy: false, stale: false, canEdit: true, selectedPlan, snapshot: { workspace: workspace() }, plan: undefined, version: 0, input: {}, range: { from: '2026-12-01', to: '2026-12-07' }, from: '2026-12-01', to: '2026-12-07', reason: 'Причина', planInput: () => ({}), planKey: 'key', key: 'key', preview: { key: 'key' },
      ...Object.fromEntries(['setError', 'setPreview', 'setGeneration', 'setReason', 'onClose'].map(name => [name, () => effects.push(name)])), Error };
      const done = exact(callback, env)(callback === 'submit' ? { preventDefault() {} } : 'active'); h.change(back); effects.length = 0; pending.resolve({ result: {} }); await done; assert.deepEqual(effects, []);
    });
  }
}
for (const target of ['building-18', 'plan-123']) {
  test('calendar URL retains exact workspace/membership and target ' + target, () => { const route = { page: 'calendar' as const, workspaceId: workspace().meta.workspaceId, membershipId: 'member-A', objectId: target }; const hash = formatWorkspaceRoute(route); assert.deepEqual(parseWorkspaceRoute(hash), route); assert.equal(navigationContextError(hash), null); });
}
for (const hash of ['#workspace/calendar?membershipId=member-A', '#workspace/calendar?workspace=&membershipId=member-A', '#workspace/calendar?workspace=ws_' + 'a'.repeat(32) + '&workspace=ws_' + 'b'.repeat(32) + '&membershipId=member-A']) test('calendar rejects incomplete/ambiguous selector ' + hash, () => { assert.ok(navigationContextError(hash)); });

// REVIEW1 C22-1: execute the shared invalidation and actual operation callbacks,
// rather than assigning a different current() function after a denial.
function participants(h: ReturnType<typeof componentHarness>) {
  const current = h.env.current as () => boolean, controller = new AbortController(), teams: unknown[] = [];
  const load = exact('loadParticipants', { requestCalendar, transport: h.options.transport, valid: () => current() && !controller.signal.aborted,
    onCommitted: h.env.onCommitted, onScopeDenied: h.env.denyCalendarScope, controller, query: 'entityId=house&templateId=service&organizationId=org', teamKey: 'house-service', setTeam: (value: unknown) => teams.push(value), Error });
  return { load, teams };
}
function invoke(h: ReturnType<typeof componentHarness>, name: string, ...args: unknown[]) { return exact(name, h.env)(...args); }
function cleared(h: ReturnType<typeof componentHarness>) {
  for (const name of ['setSnapshot', 'setEditor', 'setGeneration', 'setPreview']) assert.ok(h.effects.some(effect => effect.name === name && effect.value == null), name + ' is cleared synchronously');
  assert.equal((h.env.current as () => boolean)(), false);
  assert.equal(h.options.current(), true, 'Scoped denial does not revoke the whole membership context.');
  assert.ok(h.effects.some(effect => effect.name === 'setScopeDenied' && effect.value === true), 'Denied view hides stale parent object labels as well as the snapshot.');
}
for (const stage of ['fetch', 'json']) test(`REVIEW1 scoped GET denial invalidates earlier preview at ${stage} stage`, async () => {
  const h = componentHarness(), pending = deferred<unknown>(), started = deferred<void>(); let fetches = 0;
  h.handler(async () => {
    if (++fetches > 1) return response({ code: 'PLAN_ACCESS', error: 'Source scope denied' }, 404);
    if (stage === 'fetch') return pending.promise as Promise<Response>;
    return { ok: true, json: () => { started.resolve(); return pending.promise; } } as Response;
  });
  const earlier = invoke(h, 'run', { action: 'preview' }); if (stage === 'json') await started.promise;
  await invoke(h, 'reload'); cleared(h); const effects = h.effects.length;
  pending.resolve(stage === 'fetch' ? response() : body());
  assert.equal(await earlier, null); assert.equal(h.effects.length, effects); assert.equal(h.controllers.current.size, 0);
});
for (const action of ['preview', 'save', 'status', 'generate']) test(`REVIEW1 scoped POST ${action} denial immediately clears every calendar presentation`, async () => {
  const h = componentHarness(); h.handler(async () => response({ code: 'PLAN_SCOPE', error: 'House or template no longer available' }, 403));
  await assert.rejects(invoke(h, 'run', { action }), /House or template no longer available/); cleared(h);
  assert.equal(h.effects.some(item => item.name === 'setNonce'), false, 'Denied scope waits for a new explicitly retried generation.');
});
for (const denying of ['reload', 'run', 'participants']) test(`REVIEW1 ${denying} scoped denial blocks late export Blob`, async () => {
  const h = componentHarness(), blob = deferred<Blob>(), started = deferred<void>(); let fetches = 0;
  h.handler(async () => ++fetches === 1 ? ({ ok: true, headers: new Headers({ 'X-Qala-Revision': '12' }), blob: () => { started.resolve(); return blob.promise; } } as Response)
    : response({ code: 'PLAN_ACCESS', error: 'Source no longer readable' }, 404));
  const exporting = invoke(h, 'exportRange', 'csv'); await started.promise;
  if (denying === 'run') await assert.rejects(invoke(h, 'run', { action: 'preview' }));
  else if (denying === 'participants') await participants(h).load(); else await invoke(h, 'reload');
  cleared(h); const effects = h.effects.length;
  blob.resolve(new Blob(['Old private calendar bytes'])); await exporting;
  assert.equal(h.effects.some(item => item.name === 'download'), false); assert.equal(h.effects.length, effects);
});
test('REVIEW1 export scope denial invalidates an older GET and participant request', async () => {
  const h = componentHarness(), pending = deferred<Response>(); let fetches = 0;
  h.handler(async () => ++fetches <= 2 ? pending.promise : response({ code: 'PLAN_SCOPE', error: 'Export source denied' }, 403));
  const earlierGet = invoke(h, 'reload'), team = participants(h), earlierTeam = team.load();
  await invoke(h, 'exportRange', 'json'); cleared(h); const effects = h.effects.length;
  pending.resolve(response({ ...body(99), options: { participants: [{ id: 'old-private-member' }] } })); await Promise.all([earlierGet, earlierTeam]);
  assert.deepEqual(team.teams, []); assert.equal(h.effects.length, effects);
});
test('REVIEW1 participant scope denial clears editor and invalidates an earlier write', async () => {
  const h = componentHarness(), pending = deferred<Response>(); let fetches = 0;
  h.handler(async () => ++fetches === 1 ? pending.promise : response({ code: 'PLAN_SCOPE', error: 'Participant house denied' }, 403));
  const earlier = invoke(h, 'run', { action: 'preview' }), team = participants(h); await team.load(); cleared(h);
  assert.deepEqual(team.teams, []); const effects = h.effects.length;
  pending.resolve(response(body(99))); assert.equal(await earlier, null); assert.equal(h.effects.length, effects);
});
test('REVIEW1 explicit permitted retry uses a new generation and old promises/callbacks stay invalid', async () => {
  const h = componentHarness(), pending = deferred<Response>(); let fetches = 0;
  h.handler(async () => ++fetches === 1 ? pending.promise : response({ code: 'PLAN_ACCESS', error: 'Selected plan denied' }, 404));
  const oldRead = exact('reload', h.env), oldWrite = exact('run', h.env), oldExport = exact('exportRange', h.env), oldRetry = exact('retryCalendar', h.env), earlier = oldWrite({ action: 'preview' });
  await oldRead(); cleared(h); await invoke(h, 'retryCalendar'); h.render();
  assert.equal((h.env.current as () => boolean)(), true);
  h.handler(async () => response(body(14))); await invoke(h, 'reload');
  assert.ok(h.effects.some(item => item.name === 'setSnapshot' && (item.value as ReturnType<typeof body>)?.workspace?.state.revision === 14));
  const effects = h.effects.length, requestCount = h.requests.length;
  pending.resolve(response(body(99))); assert.equal(await earlier, null); await oldRead(); await oldWrite({ action: 'save' }); await oldExport('csv'); await oldRetry();
  assert.equal(h.effects.length, effects); assert.equal(h.requests.length, requestCount);
});
test('REVIEW1 late participant result cannot commit after denial and a successful new generation', async () => {
  const h = componentHarness(), pending = deferred<Response>(); let fetches = 0;
  h.handler(async () => ++fetches === 1 ? pending.promise : response({ code: 'PLAN_ACCESS', error: 'Scope denied' }, 404));
  const team = participants(h), earlier = team.load(); await invoke(h, 'reload'); await invoke(h, 'retryCalendar'); h.render();
  h.handler(async () => response(body(14))); await invoke(h, 'reload'); const effects = h.effects.length;
  pending.resolve(response({ ...body(99), options: { participants: [{ id: 'private-old-assignment' }] } })); await earlier;
  assert.deepEqual(team.teams, []); assert.equal(h.effects.length, effects);
});
test('REVIEW1 ordinary 422 preserves typed form input and does not invalidate scope or editor', async () => {
  const h = componentHarness(), input = { title: 'Typed title', startDate: '2026-1', endDate: '2027-' }, errors: string[] = [];
  h.handler(async () => response({ code: 'DATE', error: 'Finish the calendar date' }, 422));
  await exact('submit', { current: h.env.current, blocked: false, stale: false, canEdit: true, input, snapshot: { workspace: workspace() }, plan: undefined, version: 0,
    run: (command: unknown) => invoke(h, 'run', command), onClose: () => assert.fail('Validation must keep typed editor'), setError: (error: string) => errors.push(error), Error })({ preventDefault() {} });
  assert.deepEqual(input, { title: 'Typed title', startDate: '2026-1', endDate: '2027-' }); assert.equal(errors.at(-1), 'Finish the calendar date');
  assert.equal((h.env.current as () => boolean)(), true); assert.equal(h.effects.some(item => item.name === 'setSnapshot' && item.value === null), false);
  assert.equal(h.effects.some(item => item.name === 'setEditor'), false);
});
test('REVIEW1 participant 422 displays error without closing typed editor or invalidating the generation', async () => {
  const h = componentHarness(); h.handler(async () => response({ code: 'PERIOD', error: 'Check range' }, 422)); const team = participants(h); await team.load();
  assert.equal((h.env.current as () => boolean)(), true); assert.equal(team.teams.length, 1); assert.equal(h.effects.some(item => item.name === 'setEditor'), false);
});
for (const denying of ['reload', 'run', 'exportRange', 'participants']) test(`REVIEW1 ${denying} invalidates from denied headers before a delayed JSON body`, async () => {
  const h = componentHarness(), oldResponse = deferred<Response>(), denialBody = deferred<unknown>(), bodyStarted = deferred<void>(); let fetches = 0;
  h.handler(async () => ++fetches === 1 ? oldResponse.promise : ({ ok: false, status: 403, json: () => { bodyStarted.resolve(); return denialBody.promise; } } as Response));
  const earlier = invoke(h, 'run', { action: 'preview' });
  const denyingResult = (denying === 'participants' ? participants(h).load() : invoke(h, denying, denying === 'run' ? { action: 'preview' } : 'csv')).catch(() => null);
  await bodyStarted.promise; cleared(h); const effects = h.effects.length;
  oldResponse.resolve(response(body(99))); assert.equal(await earlier, null); assert.equal(h.effects.length, effects);
  denialBody.resolve({ code: 'PLAN_SCOPE', error: 'Late denial detail' }); await denyingResult; assert.equal(h.effects.length, effects);
});
test('REVIEW1 denied header blocks a late export Blob while the denial JSON body is still pending', async () => {
  const h = componentHarness(), blob = deferred<Blob>(), blobStarted = deferred<void>(), denialBody = deferred<unknown>(), bodyStarted = deferred<void>(); let fetches = 0;
  h.handler(async () => ++fetches === 1 ? ({ ok: true, headers: new Headers({ 'X-Qala-Revision': '12' }), blob: () => { blobStarted.resolve(); return blob.promise; } } as Response)
    : ({ ok: false, status: 404, json: () => { bodyStarted.resolve(); return denialBody.promise; } } as Response));
  const exporting = invoke(h, 'exportRange', 'csv'); await blobStarted.promise; const denying = invoke(h, 'reload'); await bodyStarted.promise; cleared(h);
  blob.resolve(new Blob(['Private old bytes'])); await exporting; assert.equal(h.effects.some(item => item.name === 'download'), false);
  denialBody.resolve({ code: 'PLAN_ACCESS', error: 'Denied' }); await denying;
});
test('REVIEW1 actual denied render exposes no stale parent house labels, plans, counters or editors', () => {
  const file = ts.createSourceFile('CalendarPanel.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX); let branch: ts.IfStatement | undefined;
  function visit(node: ts.Node) { if (ts.isIfStatement(node) && node.expression.getText(file) === 'scopeDenied') branch = node; ts.forEachChild(node, visit); } visit(file); assert.ok(branch);
  const env = { React, scopeDenied: true, error: 'Source access denied', busy: false, loading: true, retryCalendar: () => {}, RefreshCw: () => null,
    state: { entities: [{ name: 'PRIVATE-HOUSE' }] }, storedSnapshot: { plans: [{ title: 'PRIVATE-PLAN' }] } };
  const program = ts.transpileModule('globalThis.actualView=(()=>{' + branch.getText(file) + ';return null;})();', { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React } }).outputText;
  vm.runInNewContext(program, env); const html = renderToStaticMarkup((env as typeof env & { actualView: React.ReactNode }).actualView);
  assert.ok(html.includes('Source access denied')); assert.ok(html.includes('Повторить загрузку')); assert.ok(html.includes('Проверяем доступ'));
  for (const privateMarker of ['PRIVATE-HOUSE', 'PRIVATE-PLAN', '<select', '<form', 'calendar-counts', 'calendar-generation']) assert.equal(html.includes(privateMarker), false);
});
for (const callback of ['previewDates', 'previewPlan', 'generate', 'changeStatus', 'submit']) test(`REVIEW1 actual ${callback} internal continuation stays invalid after scoped denial and retry`, async () => {
  const h = componentHarness(), pending = deferred<unknown>(), effects: string[] = [], selectedPlan = { id: 'plan', version: 1, status: 'active' };
  const env = { current: h.env.current, run: () => pending.promise, blocked: false, busy: false, stale: false, canEdit: true, selectedPlan, snapshot: { workspace: workspace() }, plan: undefined, version: 0, input: {}, range: { from: '2026-12-01', to: '2026-12-07' }, from: '2026-12-01', to: '2026-12-07', reason: 'Reason', planInput: () => ({}), planKey: 'key', key: 'key', preview: { key: 'key' },
    ...Object.fromEntries(['setError', 'setPreview', 'setGeneration', 'setReason', 'onSaved', 'onClose'].map(name => [name, () => effects.push(name)])), Error };
  const earlier = exact(callback, env)(callback === 'submit' ? { preventDefault() {} } : 'active');
  await (h.env.denyCalendarScope as (error: CalendarClientError) => void)(new CalendarClientError('Scope denied', 403)); await invoke(h, 'retryCalendar'); h.render();
  effects.length = 0; pending.resolve({ result: {}, savedPlanId: 'old-plan' }); await earlier; assert.deepEqual(effects, []);
});
for (const callback of ['openRecord', 'selectPlan']) test(`REVIEW1 old ${callback} callback cannot navigate after scope denial or a new generation`, async () => {
  const h = componentHarness(), opened: string[] = []; h.env.onOpenRecord = (id: string) => opened.push(id); h.env.onSelectPlan = (id: string) => opened.push(id);
  const old = exact(callback, h.env); await (h.env.denyCalendarScope as (error: CalendarClientError) => void)(new CalendarClientError('Scope denied', 403)); await old('private-old-target');
  await invoke(h, 'retryCalendar'); h.render(); await old('private-old-target'); assert.deepEqual(opened, []);
  await exact(callback, h.env)('fresh-target'); assert.deepEqual(opened, ['fresh-target']);
});

const citySource = await readFile(new URL('../components/CityApp.tsx', import.meta.url), 'utf8');
for (const calendarTarget of ['plan-sensitive', 'building-22', '']) test(`REVIEW1 separate window preserves actual calendar target ${calendarTarget || 'empty'}`, () => {
  const env = { page: 'calendar', formatWorkspaceRoute, activeWorkspaceId: workspace().meta.workspaceId, membershipId: 'member-A', meta: {}, selectedId: 'building-18', calendarTarget, portalOrganizationId: '' };
  const href = exact('separateCabinetHref', env, citySource) as unknown as string, parsed = parseWorkspaceRoute(href.slice(1));
  assert.ok(parsed);
  assert.equal(parsed.objectId || '', calendarTarget); assert.equal(parsed.membershipId, 'member-A'); assert.equal(parsed.workspaceId, workspace().meta.workspaceId);
});
test('REVIEW1 noncalendar separate window retains previous selected-object routing', () => {
  const href = exact('separateCabinetHref', { page: 'works', formatWorkspaceRoute, activeWorkspaceId: workspace().meta.workspaceId, membershipId: 'member-A', meta: {}, selectedId: 'building-18', calendarTarget: 'plan-sensitive', portalOrganizationId: '' }, citySource) as unknown as string;
  const parsed = parseWorkspaceRoute(href.slice(1)); assert.ok(parsed); assert.equal(parsed.objectId, 'building-18');
});
for (const target of ['plan-sensitive', 'building-22', '']) test(`REVIEW1 actual navigation and separate window agree on calendar ${target || 'empty'} target`, async () => {
  let mapRequest: unknown = { featureId: 'prior-map-object', nonce: 1 };
  let canLeave = false;
  let hash = '', calendarTarget = ''; const env: Record<string, unknown> = {
    canNavigate: () => canLeave,
    writeInternalHash: (next: string) => { hash = next; },
    setEngineeringReport: () => {},
    isContextCurrent: () => true, portalOrganizationId: '', accessOrganizationId: '', workspaceId: workspace().meta.workspaceId, activeWorkspaceId: workspace().meta.workspaceId, membershipId: 'member-A', meta: {}, selectedId: 'building-18', formatWorkspaceRoute,
    window: { location: { hash: '' }, history: { state: {}, pushState: (state: unknown, title: string, next: string) => { hash = next; } } }, setCalendarTarget: (value: string) => { calendarTarget = value; },
    setAktauMapRequest: (value: unknown) => { mapRequest = value; },
    ...Object.fromEntries(['setPage', 'setPendingRecordId', 'setDocumentId', 'setPublicationId', 'setGovernanceId', 'setRequestId', 'setMandateId', 'setRegulatoryId', 'setDataReviewId', 'setBankStatementId', 'setWorkCaseId', 'setEditor', 'setHouseEditor', 'setHouseOperation', 'setMobileNav', 'setError'].map(name => [name, () => {}])) };
  const navigate = exact('navigatePage', env, citySource);
  await navigate('calendar', target ? { objectId: target } : undefined);
  assert.equal(hash, '');
  assert.equal(calendarTarget, '');
  assert.deepEqual(mapRequest, { featureId: 'prior-map-object', nonce: 1 });
  canLeave = true;
  await navigate('calendar', target ? { objectId: target } : undefined);
  assert.equal(mapRequest, null);
  const separate = exact('separateCabinetHref', { ...env, page: 'calendar', calendarTarget }, citySource) as unknown as string;
  const parsed = parseWorkspaceRoute(hash); assert.ok(parsed); assert.equal(parsed.objectId || '', target); assert.equal(separate.slice(1), hash);
});
