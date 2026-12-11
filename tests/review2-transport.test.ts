import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { requestCalendar, downloadCalendar, CalendarClientError } from '../lib/calendar-client.ts';
import { createWorkspaceTransport, WORKSPACE_ERROR_BODY_TIMEOUT_MS } from '../lib/workspace-context.ts';
import { canApplyWorkspaceResponse } from '../lib/workspace-client-projection.ts';
import type { WorkspaceResponse } from '../lib/contracts.ts';

// Real transport -> real calendar helpers -> actual TS-AST callbacks. Only the
// network wire is controlled; all responses and delayed bodies are native streams.
const panel = readFileSync(new URL('../components/CalendarPanel.tsx', import.meta.url), 'utf8');
const city = readFileSync(new URL('../components/CityApp.tsx', import.meta.url), 'utf8');
const WS = 'ws_' + 'a'.repeat(32), MEMBER = 'member-A';
const workspace = (revision = 12) => ({ state: { revision, works: [] }, meta: { workspaceId: WS, membershipId: MEMBER } } as unknown as WorkspaceResponse);
const payload = (revision = 12) => ({ workspace: workspace(revision), calendar: { revision, items: [] }, plans: [{ id: 'private-plan' }], options: { participants: [] }, result: { dates: [] } });
const response = (value: unknown = payload(), status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
type Callback = (...args: unknown[]) => unknown;
function actual(name: string, env: Record<string, unknown>, source = panel): Callback {
  const ast = ts.createSourceFile('Actual.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX); let found: ts.Node | undefined;
  function visit(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) { const value = node.initializer; found = value && ts.isCallExpression(value) && value.expression.getText(ast) === 'useCallback' ? value.arguments[0] : value; }
    ts.forEachChild(node, visit);
  }
  visit(ast); assert.ok(found, name);
  const context = { ...env } as Record<string, unknown>;
  vm.runInNewContext(ts.transpileModule('globalThis.callback=(' + found.getText(ast) + ');', { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, context);
  return context.callback as Callback;
}
function harness() {
  const output: Record<string, unknown> = { snapshot: payload(), editor: 'private-plan', busy: false, scopeDenied: false, calendarGeneration: 0 }, effects: Array<{ name: string; value: unknown }> = [];
  const contextEpoch = { current: 0 }, projection: { current: WorkspaceResponse | null } = { current: workspace() };
  const rootCurrent = () => contextEpoch.current === 0;
  const setters = Object.fromEntries(['State','Meta','Busy','Toast','Error','PendingRecordId','DocumentId','WorkCaseId','PublicationId','GovernanceId','RequestId','MandateId','RegulatoryId','DataReviewId','BankStatementId','Editor','HouseEditor','HouseOperation','Snapshot','SnapshotQuery','Loading','Nonce','Generation','Preview','ScopeDenied','CalendarGeneration'].map(suffix => ['set' + suffix, (value: unknown) => { const key = suffix[0].toLowerCase() + suffix.slice(1); output[key] = typeof value === 'function' ? (value as (before: unknown) => unknown)(output[key] || 0) : value; effects.push({ name: 'set' + suffix, value: output[key] }); }]));
  const parent = { isContextCurrent: rootCurrent, contextEpoch, mutationEpoch: { current: 0 }, loadGeneration: { current: 0 }, projection, loadedWorkspaceRef: { current: WS }, workspaceId: WS, membershipId: MEMBER, canApplyWorkspaceResponse, ...setters };
  const commit = actual('commitResponse', parent, city), deny = actual('denyContext', parent, city);
  let wire: typeof fetch = async () => response();
  const urls: string[] = [];
  const transport = createWorkspaceTransport({ workspaceId: WS, membershipId: MEMBER }, ((url, init) => { urls.push(String(url)); return wire(url, init); }) as typeof fetch, message => { deny(message); });
  const env: Record<string, unknown> = { mounted: { current: true }, calendarBoundary: { current: { generation: 0, denied: false } }, calendarGeneration: 0, isContextCurrent: rootCurrent, transport, onCommitted: commit, requestCalendar, downloadCalendar, CalendarClientError,
    saveCalendarDownload: () => effects.push({ name: 'download', value: true }), acceptedRevision: () => projection.current?.state.revision ?? -1, busy: false, requests: { current: new Set<AbortController>() }, readEpoch: { current: 0 }, writeEpoch: { current: 0 }, latestRevision: { current: 12 }, query: 'from=2026-12-01&to=2026-12-07&planId=private-plan', AbortController, JSON, Math, Error, ...setters };
  function render() { env.calendarGeneration = output.calendarGeneration; env.current = actual('current', env); env.denyCalendarScope = actual('denyCalendarScope', env); env.retryCalendar = actual('retryCalendar', env); }
  render();
  const invoke = (name: string, ...args: unknown[]) => Promise.resolve(actual(name, env)(...args));
  function participants() {
    const current = env.current as () => boolean, controller = new AbortController(), teams: unknown[] = [];
    const load = actual('loadParticipants', { valid: () => current() && !controller.signal.aborted, transport, requestCalendar, onCommitted: commit, onScopeDenied: env.denyCalendarScope, controller,
      query: 'from=2026-12-01&to=2026-12-07&entityId=house&templateId=service&organizationId=org', teamKey: 'house-template', setTeam: (value: unknown) => teams.push(value), Error });
    return { load: () => Promise.resolve(load()), teams };
  }
  return { output, effects, env, projection, contextEpoch, urls, render, invoke, participants, wire: (next: typeof fetch) => { wire = next; } };
}
function slowResponse(status = 404, signal?: AbortSignal | null) {
  const started = deferred<void>(); let controller!: ReadableStreamDefaultController<Uint8Array>, cancelled = false;
  const stream = new ReadableStream<Uint8Array>({ start(value) { controller = value; }, cancel() { cancelled = true; } });
  const result = new Response(stream, { status, headers: { 'Content-Type': 'application/json' } });
  const getReader = stream.getReader.bind(stream);
  Object.defineProperty(stream, 'getReader', { value: (...args: unknown[]) => { started.resolve(); return Reflect.apply(getReader, stream, args); } });
  signal?.addEventListener('abort', () => { if (!cancelled) { try { controller.error(new DOMException('Wire body aborted', 'AbortError')); } catch { /* Already closed. */ } } }, { once: true });
  return { response: result, started: started.promise, finish: (value: unknown) => { controller.enqueue(new TextEncoder().encode(JSON.stringify(value))); controller.close(); }, cancelled: () => cancelled };
}
function operation(h: ReturnType<typeof harness>, method: string): Promise<unknown> {
  const result = method === 'participants' ? h.participants().load() : h.invoke(method, method === 'run' ? { action: 'preview' } : 'csv');
  return result.catch(error => error);
}
function cleared(h: ReturnType<typeof harness>) { assert.equal(h.output.snapshot, null); assert.equal(h.output.editor, null); assert.equal(h.output.scopeDenied, true); assert.equal(h.output.busy, false); }

for (const status of [403, 404]) test(`REVIEW2 full chain ${status} headers block an old preview before denial JSON`, async () => {
  const h = harness(), pending = deferred<Response>(), denied = slowResponse(status); let count = 0;
  h.wire(async () => ++count === 1 ? pending.promise : denied.response);
  const earlier = h.invoke('run', { action: 'preview' }), rejecting = operation(h, 'reload'); await denied.started; cleared(h);
  pending.resolve(response(payload(99))); assert.equal(await earlier, null); assert.equal(h.projection.current?.state.revision, 12);
  denied.finish({ code: 'PLAN_ACCESS', error: 'Scoped body completed' }); await rejecting; assert.equal(h.projection.current?.state.revision, 12);
});
for (const status of [403, 404]) test(`REVIEW2 full chain ${status} headers block a late real Blob`, async () => {
  const h = harness(), denied = slowResponse(status), blobStarted = deferred<void>(); let blobController!: ReadableStreamDefaultController<Uint8Array>, count = 0;
  const download = new Response(new ReadableStream<Uint8Array>({ start(value) { blobController = value; } }), { headers: { 'X-Qala-Revision': '12' } });
  const blob = download.blob.bind(download); download.blob = () => { blobStarted.resolve(); return blob(); };
  h.wire(async () => ++count === 1 ? download : denied.response);
  const exporting = operation(h, 'exportRange'); await blobStarted.promise; const rejecting = operation(h, 'reload'); await denied.started; cleared(h);
  blobController.enqueue(new TextEncoder().encode('Private old calendar')); blobController.close(); await exporting;
  assert.equal(h.effects.some(item => item.name === 'download'), false); denied.finish({ code: 'PLAN_ACCESS' }); await rejecting;
});

for (const method of ['reload', 'run', 'exportRange', 'participants']) {
  for (const kind of ['malformed', 'errored', 'never']) test(`REVIEW2 real chain ${method} scoped ${kind} error body settles safely`, async () => {
    const h = harness();
    const value = kind === 'malformed' ? new Response('{invalid', { status: 403 }) : kind === 'errored' ? new Response(new ReadableStream({ start(controller) { controller.error(new Error('Wire failed')); } }), { status: 404 }) : slowResponse(403).response;
    h.wire(async () => value);
    const result = operation(h, method);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { await Promise.race([result, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Denied operation did not settle')), WORKSPACE_ERROR_BODY_TIMEOUT_MS + 2000); })]); }
    finally { if (timer !== undefined) clearTimeout(timer); }
    cleared(h); assert.equal(h.projection.current?.state.revision, 12); assert.equal(h.effects.some(item => item.name === 'download'), false);
  });
  for (const code of ['MEMBERSHIP_ACCESS', 'WORKSPACE_ACCESS']) test(`REVIEW2 real chain ${method} preserves full ${code} denial after its own early abort`, async () => {
    const h = harness(); let denied: ReturnType<typeof slowResponse> | undefined, nativeSignal: AbortSignal | null | undefined;
    h.wire(async (_url, init) => { nativeSignal = init?.signal; denied = slowResponse(403, nativeSignal); return denied.response; });
    const done = operation(h, method); while (!denied) await Promise.resolve(); await denied.started; cleared(h);
    assert.equal(nativeSignal?.aborted, false, 'Calendar abort must not kill the already received denial body.');
    denied.finish({ code, error: 'Exact representation revoked' }); await done;
    assert.equal(h.projection.current, null); assert.equal(h.output.state, null);
  });
}
test('REVIEW2 delayed membership body after explicit retry cannot deny its new generation', async () => {
  const h = harness(), denied = slowResponse(403); h.wire(async () => denied.response);
  const old = operation(h, 'reload'); await denied.started; cleared(h); await h.invoke('retryCalendar'); h.render();
  h.wire(async () => response(payload(14))); await h.invoke('reload'); const effects = h.effects.length;
  denied.finish({ code: 'MEMBERSHIP_ACCESS', error: 'Old body' }); await old;
  assert.equal(h.projection.current?.state.revision, 14); assert.equal(h.output.scopeDenied, false); assert.equal(h.effects.length, effects);
});
test('REVIEW2 delayed membership body after A→B→A cannot deny the new parent projection', async () => {
  const h = harness(), denied = slowResponse(403); h.wire(async () => denied.response);
  const old = operation(h, 'reload'); await denied.started; h.contextEpoch.current += 2; h.projection.current = workspace(15); const effects = h.effects.length;
  denied.finish({ code: 'WORKSPACE_ACCESS', error: 'Old context' }); await old;
  assert.equal(h.projection.current?.state.revision, 15); assert.equal(h.effects.length, effects);
});
test('REVIEW2 stale denied headers arriving after retry cannot start another denial parser', async () => {
  const h = harness(), pending = deferred<Response>(); let count = 0;
  h.wire(async () => ++count === 1 ? pending.promise : response({ code: 'PLAN_ACCESS', error: 'Scoped' }, 404));
  const old = operation(h, 'run'); await operation(h, 'reload'); await h.invoke('retryCalendar'); h.render();
  h.wire(async () => response(payload(14))); await h.invoke('reload'); const effects = h.effects.length;
  pending.resolve(slowResponse(403).response); await old; assert.equal(h.projection.current?.state.revision, 14); assert.equal(h.effects.length, effects);
});
test('REVIEW2 real transport ordinary422 keeps typed dates, editor and scope', async () => {
  const h = harness(), input = { title: 'Typed title', startDate: '2026-1', endDate: '2027-' }, errors: unknown[] = [];
  h.wire(async () => response({ code: 'DATE', error: 'Complete the date' }, 422));
  await actual('submit', { current: h.env.current, blocked: false, stale: false, canEdit: true, input, snapshot: { workspace: workspace() }, plan: undefined, version: 0,
    run: (command: unknown) => h.invoke('run', command), onClose: () => assert.fail('Keep editor'), setError: (value: unknown) => errors.push(value), Error })({ preventDefault() {} });
  assert.deepEqual(input, { title: 'Typed title', startDate: '2026-1', endDate: '2027-' }); assert.equal(errors.at(-1), 'Complete the date');
  assert.equal(h.output.editor, 'private-plan'); assert.equal(h.output.scopeDenied, false); assert.equal((h.env.current as () => boolean)(), true);
});
test('REVIEW2 real transport success preserves selectors and accepted monotonic revision', async () => {
  const h = harness(); h.wire(async () => response(payload(14))); await h.invoke('reload');
  h.wire(async () => response(payload(13))); assert.equal(await h.invoke('run', { action: 'preview' }), null);
  assert.equal(h.projection.current?.state.revision, 14);
  for (const value of h.urls) { const url = new URL(value, 'https://qala.test'); assert.equal(url.searchParams.get('workspaceId'), WS); assert.equal(url.searchParams.get('membershipId'), MEMBER); }
});
test('REVIEW2 oversized denial body is bounded and cannot restore data or download', async () => {
  const h = harness(); h.wire(async () => new Response('x'.repeat(70_000), { status: 404 }));
  await operation(h, 'reload'); cleared(h); assert.equal(h.effects.some(item => item.name === 'download'), false);
});
test('REVIEW2 a never-ending body with rejected cancellation settles without an unhandled rejection', async () => {
  const h = harness(); h.wire(async () => new Response(new ReadableStream({ cancel: () => Promise.reject(new Error('Hostile wire cancellation')) }), { status: 403 }));
  await operation(h, 'reload'); await new Promise<void>(resolve => setImmediate(resolve)); cleared(h);
});
