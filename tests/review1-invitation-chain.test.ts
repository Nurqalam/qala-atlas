import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

// Execute the exact invitation callback, JSON reader and cleanup ASTs. This is
// deterministic code regression coverage, not browser or React renderer acceptance.
const source = readFileSync(new URL('../components/WorkspaceAccessPanel.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('WorkspaceAccessPanel.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function extract(name: string): string {
  let found: ts.Node | undefined;
  function visit(node: ts.Node) {
    if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name?.text === name) found = node;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) found = node.initializer;
    ts.forEachChild(node, visit);
  }
  visit(ast); assert.ok(found, 'Real source declaration must exist: ' + name); return found.getText(ast);
}
function compile(code: string, environment: Record<string, unknown>) {
  vm.runInNewContext(ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, environment);
}
function actualCleanup(environment: Record<string, unknown>): () => void {
  let found: ts.Node | undefined;
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.getText(ast) === 'useEffect' && node.arguments[0]?.getText(ast).includes('accessMounted.current')) found = node.arguments[0];
    ts.forEachChild(node, visit);
  }
  visit(ast); assert.ok(found, 'The component cleanup must be exercised');
  compile('globalThis.cleanup=(' + found.getText(ast) + ')();', environment); return environment.cleanup as () => void;
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject };
}
type Wire = { ok: boolean; status: number; json(): Promise<unknown> };
const response = (status = 200): Wire => ({ ok: status === 200, status, json: async () => status === 200 ? { workspaceId: 'ws-invited', membershipId: 'member-invited' } : { error: 'Синтетический отказ' } });
function harness() {
  const effects: Array<{ name: string; args: unknown[] }> = [], requests: Array<{ url: string; signal: AbortSignal }> = [];
  const accessMounted = { current: true }, acceptRequest: { current: AbortController | null } = { current: null };
  let generation = 0, membership = 'A', fetcher: () => Promise<Wire> = async () => response();
  const capturedGeneration = generation;
  const track = (name: string) => (...args: unknown[]) => { effects.push({ name, args }); };
  const environment: Record<string, unknown> = {
    AbortController, Error, Event, JSON, token: 'synthetic-token-not-a-real-invitation', accessMounted, acceptRequest,
    isContextCurrent: () => generation === capturedGeneration && membership === 'A',
    fetch: (url: string, options: { signal: AbortSignal }) => { requests.push({ url, signal: options.signal }); return fetcher(); },
    window: { dispatchEvent: track('dispatch') }, accessUpdated: track('accessUpdated'),
    onWorkspaceChange: track('changeWorkspace'), onRefresh: track('refresh'),
    ...Object.fromEntries(['setBusy', 'setError', 'setAccepting', 'setToken'].map(name => [name, track(name)])),
  };
  compile(extract('AccessRequestError') + '\n' + extract('responseJson') + '\nglobalThis.accept=(' + extract('accept') + ');', environment);
  return { environment, effects, requests, mounted: accessMounted, activeRequest: acceptRequest,
    accept: environment.accept as (event: { preventDefault(): void }) => Promise<void>,
    event: { preventDefault: track('preventDefault') },
    switchContext: (back = false) => { generation++; membership = 'B'; if (back) { generation++; membership = 'A'; } effects.length = 0; },
    fetch: (handler: typeof fetcher) => { fetcher = handler; },
  };
}

for (const back of [false, true]) {
  const label = back ? 'A→Б→A' : 'A→Б';
  test('C2/C3 old invitation callback cannot start a request or change busy after ' + label, async () => {
    const h = harness(); h.switchContext(back); await h.accept(h.event);
    assert.equal(h.requests.length, 0); assert.deepEqual(h.effects, []); assert.equal(h.activeRequest.current, null);
  });
  test('C3 late invitation acceptance cannot switch the active workspace after ' + label, async () => {
    const h = harness(), pending = deferred<Wire>(); h.fetch(() => pending.promise);
    const done = h.accept(h.event); assert.equal(h.requests.length, 1); h.switchContext(back);
    pending.resolve(response()); await done;
    assert.deepEqual(h.effects, []); assert.equal(h.activeRequest.current, null);
  });
}

test('C3 delayed acceptance JSON cannot trigger workspace navigation or global refresh after invalidation', async () => {
  const h = harness(), body = deferred<unknown>(), reading = deferred<void>();
  h.fetch(async () => ({ ok: true, status: 200, json: () => { reading.resolve(); return body.promise; } }));
  const done = h.accept(h.event); await reading.promise; h.switchContext(true);
  body.resolve({ workspaceId: 'ws-invited', membershipId: 'member-invited' }); await done;
  assert.deepEqual(h.effects, []);
});

test('C3 exact access panel cleanup aborts its request and suppresses every late side effect', async () => {
  const h = harness(), pending = deferred<Wire>(); h.fetch(() => pending.promise);
  const unmount = actualCleanup(h.environment), done = h.accept(h.event);
  const signal = h.requests[0].signal; unmount(); h.effects.length = 0;
  pending.resolve(response()); await done;
  assert.equal(signal.aborted, true); assert.equal(h.mounted.current, false); assert.deepEqual(h.effects, []);
});

test('current invitation acceptance keeps exact new representation and releases busy without exposing the token', async () => {
  const h = harness(); await h.accept(h.event);
  assert.equal(h.requests[0].url, '/api/invitations/accept'); assert.equal(h.requests[0].signal.aborted, false);
  assert.deepEqual(h.effects.find(effect => effect.name === 'changeWorkspace')?.args, ['ws-invited', 'member-invited']);
  assert.deepEqual(h.effects.filter(effect => effect.name === 'setBusy').map(effect => effect.args[0]), [true, false]);
  assert.equal(JSON.stringify(h.effects).includes('synthetic-token'), false);
});

test('current acceptance failure leaves a retry possible while an invalidated failure touches nothing', async () => {
  const current = harness(); current.fetch(async () => response(403)); await current.accept(current.event);
  assert.equal(current.effects.some(effect => effect.name === 'changeWorkspace'), false);
  assert.equal(current.effects.find(effect => effect.name === 'setError' && effect.args[0])?.args[0], 'Синтетический отказ');
  assert.equal(current.activeRequest.current, null);
  const stale = harness(), pending = deferred<Wire>(); stale.fetch(() => pending.promise);
  const done = stale.accept(stale.event); stale.switchContext(); pending.reject(new Error('late failure')); await done;
  assert.deepEqual(stale.effects, []);
});
