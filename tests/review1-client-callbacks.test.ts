import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import type { WorkspaceMeta, WorkspaceResponse, WorkspaceState } from '../lib/contracts.ts';
import { createSeedState } from '../lib/seed.ts';
import * as context from '../lib/workspace-context.ts';
import * as routes from '../lib/workspace-route.ts';
import * as records from '../lib/record-tree.ts';
import * as houses from '../lib/house-passport-route.ts';
import * as projectionPolicy from '../lib/workspace-client-projection.ts';
import { WorkspaceNavigationTrail } from '../lib/workspace-navigation-trail.ts';

// These tests execute the real AST-extracted application callbacks. They are
// neither browser acceptance nor a React lifecycle/renderer simulation.
const source = readFileSync(new URL('../components/CityApp.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('CityApp.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
type SourceCallback = (...args: unknown[]) => unknown;
type Effect = { name: string; args: unknown[] };
type FetchResult = { ok: boolean; status: number; json(): Promise<WorkspaceResponse & { code?: string; error?: string }> };
const SPACE = 'ws_' + '1'.repeat(32), OTHER = 'ws_' + '2'.repeat(32), A = 'member-A', B = 'member-B';

function callbackExpression(name: string): ts.Node {
  let result: ts.Node | undefined;
  function visit(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) result = node;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) {
      const expression = node.initializer;
      result = expression && ts.isCallExpression(expression) && expression.expression.getText(ast) === 'useCallback' ? expression.arguments[0] : expression;
    }
    ts.forEachChild(node, visit);
  }
  visit(ast); assert.ok(result, 'Expected source callback ' + name); return result;
}
function evaluate(expression: ts.Node, environment: Record<string, unknown>): unknown {
  const code = ts.transpileModule('globalThis.extracted=(' + expression.getText(ast) + ');', { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  vm.runInNewContext(code, environment); return environment.extracted;
}
function exact(name: string, environment: Record<string, unknown>): SourceCallback { return evaluate(callbackExpression(name), environment) as SourceCallback; }
function bindProductionHelpers(environment: Record<string, unknown>) {
  for (const name of ['isContextCurrent', 'commitResponse', 'denyContext', 'load', 'syncMapRequest']) environment[name] = exact(name, environment);
}
function navigationEffect(environment: Record<string, unknown>): SourceCallback {
  let result: ts.Node | undefined;
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.getText(ast) === 'useEffect' && node.arguments[0] && ts.isArrowFunction(node.arguments[0])) {
      let hasSync = false;
      function scan(child: ts.Node) { if (ts.isVariableDeclaration(child) && child.name.getText(ast) === 'sync') hasSync = true; ts.forEachChild(child, scan); }
      scan(node.arguments[0]); if (hasSync) result = node.arguments[0];
    }
    ts.forEachChild(node, visit);
  }
  visit(ast); assert.ok(result, 'Expected actual navigation effect'); return evaluate(result, environment) as SourceCallback;
}
function initializer(name: string, environment: Record<string, unknown>): unknown {
  let result: ts.Expression | undefined;
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && ts.isArrayBindingPattern(node.name) && node.name.elements[0]?.getText(ast) === name && node.initializer && ts.isCallExpression(node.initializer)) result = node.initializer.arguments[0];
    ts.forEachChild(node, visit);
  }
  visit(ast); assert.ok(result, 'Expected real useState initializer ' + name);
  const value = evaluate(result, environment); return typeof value === 'function' ? value() : value;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((settle, fail) => { resolve = settle; reject = fail; }); return { promise, resolve, reject };
}
function harness(membershipId = A, workspaceId = SPACE) {
  const calls: Effect[] = [], requests: Array<{ url: string; method: string }> = [], storage = new Map<string, string>();
  const initial: WorkspaceResponse = { state: { ...createSeedState(), revision: 10 }, meta: { workspaceId, membershipId: membershipId || null, canWrite: true, isOwner: !membershipId, storage: 'cloud', signedIn: true, userLabel: 'Synthetic', role: membershipId ? 'member' : 'owner', demonstration: true } };
  const current: { state: WorkspaceState | null; meta: WorkspaceMeta | null; busy: boolean } = { ...initial, busy: false };
  const selectedWorkspaceRef = { current: workspaceId }, selectedMembershipRef = { current: membershipId }, contextEpoch = { current: 0 }, mutationEpoch = { current: 0 }, loadGeneration = { current: 0 }, projection = { current: initial as WorkspaceResponse | null };
  let fetchHandler: (...args: unknown[]) => Promise<FetchResult> = async () => ({ ok: true, status: 200, json: async () => response(11) });
  const tracked = (name: string) => (...args: unknown[]) => {
    calls.push({ name, args });
    if (name === 'setState') current.state = args[0] as WorkspaceState | null;
    if (name === 'setMeta') current.meta = args[0] as WorkspaceMeta | null;
    if (name === 'setBusy') current.busy = Boolean(args[0]);
  };
  const setters = Object.fromEntries([...new Set(source.match(/\bset[A-Z]\w+/gu))].map(name => [name, tracked(name)]));
  const window = { location: { hash: routes.formatWorkspaceRoute({ page: 'documents', workspaceId, membershipId }) }, history: { state: {},
    pushState: (_state: unknown, _title: string, url: string) => { calls.push({ name: 'pushState', args: [url] }); window.location.hash = url; },
    replaceState: (_state: unknown, _title: string, url: string) => { calls.push({ name: 'replaceState', args: [url] }); window.location.hash = url; },
  }, sessionStorage: { setItem: (key: string, value: string) => storage.set(key, value), getItem: (key: string) => storage.get(key) || null } };
  const env: Record<string, unknown> = { ...context, ...routes, ...records, ...houses, ...projectionPolicy, ...setters, File, FormData, Error, URLSearchParams,
    workspaceId, membershipId, activeWorkspaceId: workspaceId, workspaceRequest: 0, state: initial.state, meta: initial.meta,
    selectedWorkspaceRef, selectedMembershipRef, contextEpoch, mutationEpoch, loadGeneration, projection,
    loadedWorkspaceRef: { current: workspaceId }, pendingWorkspaceEntry: { current: null }, mapRequestNonce: { current: 0 },
    routeSync:{current:null}, currentVisit:{current:null}, restoredVisit:{current:null}, synchronizedVisit:{current:null},
    navigation:new WorkspaceNavigationTrail(),liveNavigation:{current:{routeScope:workspaceId}},
    aktauRouteRef: { current: { view: 'city', featureId: null, location: { nodeId: 'passport' }, workspaceId, membershipId } },
    maySendRequestMutation: () => true, maySendMandateMutation: () => true, load: async () => undefined,
    window, fetch: (...args: unknown[]) => { const options = args[1] as RequestInit | undefined; requests.push({ url: String(args[0]), method: options?.method || 'GET' }); return fetchHandler(...args); },
  };
  // Bind production helper callbacks into the same VM lexical environment.
  // Their implementation remains the source extracted from CityApp, not a test double.
  bindProductionHelpers(env);
  function response(revision = 11, member = membershipId, space = workspaceId): WorkspaceResponse { return { state: { ...initial.state, revision }, meta: { ...initial.meta, membershipId: member || null, workspaceId: space } }; }
  function change(member: string, space = workspaceId) { selectedMembershipRef.current = member; selectedWorkspaceRef.current = space; contextEpoch.current++; mutationEpoch.current++; loadGeneration.current++; window.location.hash = routes.formatWorkspaceRoute({ page: 'documents', workspaceId: space, membershipId: member }); }
  const upload = () => { const form = new FormData(); form.set('file', new File(['Synthetic'], 'qa.txt', { type: 'text/plain' })); return form; };
  return { env, calls, requests, current, projection, selectedWorkspaceRef, selectedMembershipRef, contextEpoch, mutationEpoch, loadGeneration, window, response, change, upload, setFetch: (handler: typeof fetchHandler) => { fetchHandler = handler; }, exact: (name: string) => exact(name, env) };
}
const mutation = { action: 'inbox.read', id: 'synthetic-notice', read: true };

for (const kind of ['mutate', 'upload']) {
  test(`C1 ${kind} revision 13 advances the actual reference before child revision 12 arrives`, async () => {
    const h = harness(), accept = h.exact('acceptResponse'), action = h.exact(kind);
    h.setFetch(async () => ({ ok: true, status: 200, json: async () => h.response(13) }));
    assert.equal(await action(kind === 'mutate' ? mutation : h.upload()), true);
    assert.equal(h.current.state?.revision, 13); assert.equal(h.projection.current?.state.revision, 13);
    accept(h.response(12)); assert.equal(h.current.state?.revision, 13); assert.equal(h.projection.current?.state.revision, 13);
  });
  test(`C1 child revision 13 cannot be replaced by an already-started ${kind} revision 12`, async () => {
    const h = harness(), pending = deferred<FetchResult>(), action = h.exact(kind), accept = h.exact('acceptResponse');
    h.setFetch(() => pending.promise); const started = action(kind === 'mutate' ? mutation : h.upload());
    assert.equal(h.requests.length, 1); accept(h.response(13)); pending.resolve({ ok: true, status: 200, json: async () => h.response(12) }); await started;
    assert.equal(h.current.state?.revision, 13); assert.equal(h.projection.current?.state.revision, 13);
    assert.equal(h.current.busy, false, 'A newer child projection must not strand the original root busy state.');
  });
}

for (const kind of ['mutate', 'upload', 'load']) for (const mode of ['A→B', 'A→B→A']) {
  test(`C2 stale ${kind} invocation after ${mode} does not start work or affect the current window`, async () => {
    const h = harness(), action = h.exact(kind); h.change(B); if (mode === 'A→B→A') h.change(A);
    h.calls.length = 0; const counters = [h.contextEpoch.current, h.mutationEpoch.current, h.loadGeneration.current];
    await action(kind === 'mutate' ? mutation : kind === 'upload' ? h.upload() : undefined);
    assert.equal(h.requests.length, 0); assert.deepEqual(h.calls, []);
    assert.deepEqual([h.contextEpoch.current, h.mutationEpoch.current, h.loadGeneration.current], counters);
  });
  test(`C2 in-flight ${kind} completion after ${mode} cannot set data errors busy or navigation`, async () => {
    const h = harness(), pending = deferred<FetchResult>(), action = h.exact(kind); h.setFetch(() => pending.promise);
    const started = action(kind === 'mutate' ? mutation : kind === 'upload' ? h.upload() : undefined); assert.equal(h.requests.length, 1);
    h.change(B); if (mode === 'A→B→A') h.change(A); h.calls.length = 0;
    pending.resolve({ ok: true, status: 200, json: async () => h.response(12) }); await started; assert.deepEqual(h.calls, []);
  });
  test(`C2 in-flight ${kind} failure after ${mode} cannot clear busy or report errors in the new window`, async () => {
    const h = harness(), pending = deferred<FetchResult>(), action = h.exact(kind); h.setFetch(() => pending.promise);
    const started = action(kind === 'mutate' ? mutation : kind === 'upload' ? h.upload() : undefined); assert.equal(h.requests.length, 1);
    h.change(B); if (mode === 'A→B→A') h.change(A); h.calls.length = 0;
    pending.reject(new Error('Synthetic old network failure')); await started; assert.deepEqual(h.calls, []);
  });
}

for (const mode of ['A→B', 'A→B→A', 'different workspace']) {
  test(`C3 a parent navigation callback captured before ${mode} cannot open the old passport`, () => {
    const h = harness(), open = h.exact('openWorkspaceRecord'); h.change(B, mode === 'different workspace' ? OTHER : SPACE); if (mode === 'A→B→A') h.change(A);
    h.calls.length = 0; const beforeHash = h.window.location.hash; open('synthetic-passport'); assert.deepEqual(h.calls, []); assert.equal(h.window.location.hash, beforeHash);
  });
}

for (const route of ['#workspace/documents?membershipId=member-B', '#records?id=building-18&membershipId=member-B', '#aktau/house?membershipId=member-B']) for (const suffix of ['', '&workspace=', '&workspace=unknown']) {
  const hash = route + suffix;
  test(`C4 incomplete explicit representation route blocks initial and later navigation: ${hash}`, () => {
    const h = harness(); h.window.location.hash = hash;
    h.window.sessionStorage.setItem('qala-representation:' + SPACE, A);
    const initialWorkspace = initializer('workspaceId', h.env), initialMembership = initializer('membershipId', h.env);
    assert.ok(initialMembership !== B || initialWorkspace, 'An incomplete initial address must not become an active unscoped selector.');
    assert.ok(initializer('error', h.env), 'The actual initial error state explains the rejected incomplete address.');
    assert.equal(initializer('pendingRecordId', h.env), null, 'Initial navigation cannot retain a record from an incomplete address.');
    const sync = h.exact('sync'); sync();
    assert.equal(h.current.state, null, 'The old A projection is cleared before opening any incomplete B address.');
    assert.equal(h.calls.some(call => call.name === 'setPendingRecordId' && call.args[0] === 'building-18'), false);
    assert.equal(h.calls.some(call => call.name === 'setPage' && ['documents', 'aktau'].includes(String(call.args[0]))), false);
    assert.equal(h.calls.some(call => call.name === 'pushState'), false);
  });
}

test('C1 context denial invalidates the actual reference and rejects later results from the same captured context', async () => {
  const h = harness(), accept = h.exact('acceptResponse'), deny = h.exact('denyContext'); deny('Selected membership was revoked');
  h.calls.length = 0; assert.equal(h.current.state, null); accept(h.response(13)); assert.deepEqual(h.calls, []); assert.equal(h.current.state, null);
});

test('C3 stale parent navigation, object selection, form open and close callbacks have no effects', () => {
  const callbacks: Array<[string, unknown[]]> = [['openDocument', ['doc-A']], ['openWorkCase', ['work-A']], ['selectAndOpen', ['building-18']], ['navigateAktau', ['house']], ['openAktauMap', ['map-A']], ['changeHouseLocation', [{ nodeId: 'passport' }, 'map-A']], ['uploadForObject', ['building-18']], ['createWork', []], ['openOperations', ['ledger', 'building-18']], ['closeEditor', []]];
  for (const again of [false, true]) for (const [name, args] of callbacks) {
    const h = harness(), callback = h.exact(name); h.change(B); if (again) h.change(A); h.calls.length = 0;
    const hash = h.window.location.hash; callback(...args); assert.deepEqual(h.calls, [], name); assert.equal(h.window.location.hash, hash, name);
  }
});

test('C4 the actual effect blocks incomplete selection on initial navigation, hashchange and popstate', () => {
  for (const timing of ['initial', 'hashchange', 'popstate']) {
    const h = harness(), listeners = new Map<string, () => void>();
    Object.assign(h.window, { addEventListener: (name: string, listener: () => void) => listeners.set(name, listener), removeEventListener: (name: string) => listeners.delete(name) });
    if (timing === 'initial') h.window.location.hash = '#records?id=building-18&membershipId=' + B;
    const cleanup = navigationEffect(h.env)() as () => void;
    assert.ok(listeners.has('hashchange')); assert.ok(listeners.has('popstate'));
    if (timing !== 'initial') { h.calls.length = 0; h.window.location.hash = '#records?id=building-18&membershipId=' + B; listeners.get(timing)!(); }
    assert.equal(h.current.state, null, timing); assert.equal(h.projection.current, null, timing);
    assert.equal(h.calls.some(call => call.name === 'setPendingRecordId' && call.args[0] === 'building-18'), false, timing);
    cleanup(); assert.equal(listeners.size, 0);
  }
});

test('C4 a syntactically valid unknown workspace must be checked by GET without old-context fallback', async () => {
  const h = harness(), unknownWorkspace = 'ws_' + 'f'.repeat(32);
  h.window.location.hash = '#records?id=building-18&workspace=' + unknownWorkspace + '&membershipId=' + B;
  h.exact('sync')(); assert.equal(h.current.state, null); assert.equal(h.projection.current, null);
  assert.equal(h.selectedWorkspaceRef.current, unknownWorkspace); assert.equal(h.selectedMembershipRef.current, B);
  const render = { ...h.env, workspaceId: unknownWorkspace, membershipId: B, workspaceRequest: h.contextEpoch.current };
  bindProductionHelpers(render);
  h.setFetch(async () => ({ ok: false, status: 404, json: async () => ({ ...h.response(11, B, unknownWorkspace), code: 'WORKSPACE', error: 'Unknown synthetic workspace' }) }));
  await exact('load', render)(); assert.equal(h.requests.length, 1);
  const request = new URL(h.requests[0].url, 'http://qala.test'); assert.equal(request.searchParams.get('workspaceId'), unknownWorkspace); assert.equal(request.searchParams.get('membershipId'), B);
  assert.equal(h.current.state, null); assert.equal(h.projection.current, null);
  assert.ok(h.calls.some(call => call.name === 'setError' && call.args[0] === 'Unknown synthetic workspace'));
});

test('C1 denial followed by an explicit retry opens a fresh generation without reviving old callbacks', async () => {
  const h = harness(), oldAccept = h.exact('acceptResponse'), oldMutate = h.exact('mutate'), oldUpload = h.exact('upload'), oldDeny = h.exact('denyContext');
  const currentRevision = () => h.current.state?.revision;
  oldDeny('Revoked selected access'); assert.equal(h.current.state, null);
  h.exact('retryLoad')();
  const render = { ...h.env, workspaceRequest: h.contextEpoch.current }; bindProductionHelpers(render);
  h.setFetch(async () => ({ ok: true, status: 200, json: async () => h.response(15) }));
  await exact('load', render)(); assert.equal(currentRevision(), 15); assert.equal(h.requests.length, 1);
  h.calls.length = 0; oldAccept(h.response(30)); await oldMutate(mutation); await oldUpload(h.upload()); oldDeny('Late revoked response');
  assert.deepEqual(h.calls, []); assert.equal(h.requests.length, 1); assert.equal(currentRevision(), 15); assert.equal(h.projection.current?.state.revision, 15);
});

test('C1 GET and refresh use the same monotonic production projection reference as child commits', async () => {
  const h = harness(), pending = deferred<FetchResult>(), load = h.exact('load'), accept = h.exact('acceptResponse');
  h.setFetch(() => pending.promise); const started = load(); assert.equal(h.requests.length, 1); accept(h.response(13));
  pending.resolve({ ok: true, status: 200, json: async () => h.response(12) }); await started;
  assert.equal(h.current.state?.revision, 13); assert.equal(h.projection.current?.state.revision, 13);
  const refresh = h.exact('refreshResponse'); refresh(h.response(12)); assert.equal(h.current.state?.revision, 13);
  refresh(h.response(14)); assert.equal(h.current.state?.revision, 14); assert.equal(h.projection.current?.state.revision, 14);
});
