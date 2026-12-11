import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { aktauDossierIdForFeature } from '../lib/aktau-evidence.ts';

// Run exact component callback ASTs with deferred responses and setter/navigation
// spies. This exercises source functions, not a browser or a React lifecycle renderer.
const explorerSource = await readFile(new URL('../components/AktauExplorer.tsx', import.meta.url), 'utf8');
const portalSource = await readFile(new URL('../components/OrganizationPortal.tsx', import.meta.url), 'utf8');
const ast = (source: string) => ts.createSourceFile('component.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function extract(source: string, name: string): string {
  const file = ast(source); let found: ts.Node | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) {
      const initializer = node.initializer;
      found = initializer && ts.isCallExpression(initializer) && initializer.expression.getText(file) === 'useCallback' ? initializer.arguments[0] : initializer;
    }
    ts.forEachChild(node, visit);
  };
  visit(file); assert.ok(found, 'Real source callback must exist: ' + name);
  return found.getText(file);
}
function exact(source: string, name: string, env: Record<string, unknown>): (...args: unknown[]) => Promise<void> {
  const code = ts.transpileModule('globalThis.extracted=(' + extract(source, name) + ');', { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const context = { ...env }; vm.runInNewContext(code, context);
  return (context as typeof context & { extracted: (...args: unknown[]) => Promise<void> }).extracted;
}
function cleanup(source: string, marker: string, env: Record<string, unknown>): () => void {
  const file = ast(source); let found: ts.Node | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(file) === 'useEffect' && node.arguments[0]?.getText(file).includes(marker)) found = node.arguments[0];
    ts.forEachChild(node, visit);
  };
  visit(file); assert.ok(found, 'Real cleanup effect must exist');
  const code = ts.transpileModule('globalThis.cleanup=(' + found.getText(file) + ')();', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const context = { ...env }; vm.runInNewContext(code, context);
  return (context as typeof context & { cleanup: () => void }).cleanup;
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
type WireResponse = { ok: boolean; status: number; json: () => Promise<unknown> };
const payload = { state: { revision: 12, entities: [], types: [], works: [], documents: [], relations: [], tariffs: [], ledger: [], audit: [] }, meta: { workspaceId: 'ws_A', membershipId: null, canWrite: true }, passportId: 'synthetic-passport' };
const response = (body: unknown = payload, status = 200): WireResponse => ({ ok: status === 200, status, json: async () => body });
function harness() {
  const effects: Array<{ name: string; value?: unknown }> = [], requests: Array<{ url: string; signal?: AbortSignal }> = [];
  let generation = 0, currentMembership = 'member-A', handler: (url: string) => Promise<WireResponse> = async () => response();
  const capturedGeneration = generation;
  const track = (name: string) => (value?: unknown) => effects.push({ name, value });
  const mounted = { current: true }, controllers = { current: new Set<AbortController>() };
  const env: Record<string, unknown> = {
    AbortController, Error, JSON, aktauDossierIdForFeature, workspaceId: 'ws_A', effectiveWorkspaceId: 'ws_A', isOwner: true, creating: null,
    workspace: payload.state, meta: payload.meta, state: payload.state,
    explorerMounted: mounted, explorerRequests: controllers, portalMounted: mounted, portalRequests: controllers,
    preparingModule: { current: false }, houseBuilding: { id: 'synthetic-feature' },
    isContextCurrent: () => generation === capturedGeneration && currentMembership === 'member-A',
    isHouseOperationsSchemaComplete: () => false, HOUSE_OPERATIONS_CATALOG_VERSION: 'test', isWorkspaceResponse: () => true,
    onCommitted: (value: unknown) => { effects.push({ name: 'committed', value }); return true; },
    onOpenPassport: track('navigation'), onOpenModule: track('module-navigation'),
    onSubmit: async (value: unknown) => { effects.push({ name: 'submit', value }); return true; },
    transport: { fetch: (url: string, options?: { signal?: AbortSignal }) => { requests.push({ url, signal: options?.signal }); return handler(url); } },
    ...Object.fromEntries(['setCreating', 'setSaveError', 'setSubmitting', 'setLocalError', 'setEditingAssignment', 'setRevoking'].map(name => [name, track(name)])),
  };
  return { env, effects, requests, mounted, controllers,
    change: (back = false) => { generation++; currentMembership = 'member-B'; if (back) { generation++; currentMembership = 'member-A'; } effects.length = 0; },
    fetch: (value: typeof handler) => { handler = value; },
  };
}

for (const back of [false, true]) {
  const label = back ? 'A→Б→A' : 'A→Б';
  test('C3 late map success discards the entire completion after ' + label, async () => {
    const h = harness(), pending = deferred<WireResponse>(); h.fetch(() => pending.promise);
    const save = exact(explorerSource, 'createPassport', h.env), done = save('synthetic-feature');
    assert.equal(h.requests.length, 1); h.change(back); pending.resolve(response()); await done;
    assert.deepEqual(h.effects, []); assert.equal(h.controllers.current.size, 0);
  });
  test('C3 old map callback cannot begin a new request after ' + label, async () => {
    const h = harness(), save = exact(explorerSource, 'createPassport', h.env); h.change(back); await save('synthetic-feature');
    assert.equal(h.requests.length, 0); assert.deepEqual(h.effects, []);
  });
  test('C2 schema continuation cannot call onSubmit or setters after ' + label, async () => {
    const h = harness(), pending = deferred<WireResponse>(); h.fetch(() => pending.promise);
    const save = exact(portalSource, 'saveAssignment', h.env), done = save({ action: 'organization.assign' });
    assert.equal(h.requests.length, 1); h.change(back); pending.resolve(response()); await done;
    assert.deepEqual(h.effects, []); assert.equal(h.requests.length, 1);
  });
  test('C2 stale assignment callback cannot start even its schema request after ' + label, async () => {
    const h = harness(), save = exact(portalSource, 'saveAssignment', h.env); h.change(back); await save({ action: 'organization.assign' });
    assert.equal(h.requests.length, 0); assert.deepEqual(h.effects, []);
  });
}

test('C3 map response body delayed across a context change cannot commit or navigate', async () => {
  const h = harness(), body = deferred<unknown>(), read = deferred<void>();
  h.fetch(async () => ({ ok: true, status: 200, json: () => { read.resolve(); return body.promise; } }));
  const done = exact(explorerSource, 'createPassport', h.env)('synthetic-feature'); await read.promise;
  h.change(); body.resolve(payload); await done; assert.deepEqual(h.effects, []);
});
test('C3 stale conflict response does not begin a refresh request', async () => {
  const h = harness(), pending = deferred<WireResponse>(); h.fetch(() => pending.promise);
  const done = exact(explorerSource, 'createPassport', h.env)('synthetic-feature'); h.change(); pending.resolve(response({ error: 'conflict' }, 409)); await done;
  assert.equal(h.requests.length, 1); assert.deepEqual(h.effects, []);
});
test('C3 map refresh that settles after context invalidation produces no completion side effects', async () => {
  const h = harness(), refresh = deferred<WireResponse>(), started = deferred<void>();
  h.fetch(async url => { if (url === '/api/workspace') { started.resolve(); return refresh.promise; } return response({ error: 'conflict' }, 409); });
  const done = exact(explorerSource, 'createPassport', h.env)('synthetic-feature'); await started.promise;
  h.change(true); refresh.resolve(response()); await done; assert.deepEqual(h.effects, []); assert.equal(h.requests.length, 2);
});
test('C3 actual explorer cleanup aborts an outstanding operation and suppresses later success/error/finally', async () => {
  const h = harness(), pending = deferred<WireResponse>(); h.fetch(() => pending.promise);
  const unmount = cleanup(explorerSource, 'explorerMounted.current', h.env);
  const done = exact(explorerSource, 'createPassport', h.env)('synthetic-feature'); const signal = h.requests[0].signal;
  unmount(); h.effects.length = 0; pending.reject(new Error('late failure')); await done;
  assert.equal(signal?.aborted, true); assert.equal(h.mounted.current, false); assert.deepEqual(h.effects, []);
});
test('C3 rejected parent projection suppresses passport navigation; accepted completion remains usable', async () => {
  const rejected = harness(); rejected.env.onCommitted = () => false;
  await exact(explorerSource, 'createPassport', rejected.env)('synthetic-feature'); assert.equal(rejected.effects.some(entry => entry.name === 'navigation'), false);
  const accepted = harness(); await exact(explorerSource, 'createPassport', accepted.env)('synthetic-feature');
  assert.deepEqual(accepted.effects.filter(entry => ['committed', 'navigation'].includes(entry.name)).map(entry => entry.name), ['committed', 'navigation']);
  assert.equal(accepted.effects.at(-1)?.name, 'setCreating'); assert.equal(accepted.effects.at(-1)?.value, null);
});
test('C3 module preparation has a cancellation signal and never navigates after context change', async () => {
  const h = harness(), prepared = deferred<{ houseId: string }>(); let options!: { signal: AbortSignal; onCommitted: (body: unknown) => void };
  h.env.prepareHouseRecordWorkspace = (input: typeof options) => { options = input; return prepared.promise; };
  const done = exact(explorerSource, 'openHouseModule', h.env)('finance', ''); assert.ok(options.signal);
  h.change(true); options.onCommitted(payload); prepared.resolve({ houseId: 'synthetic-passport' }); await done;
  assert.equal(options.signal.aborted, true); assert.deepEqual(h.effects, []);
});
test('C3 module entity fast path also rejects a stale callback before navigation', async () => {
  const h = harness(), open = exact(explorerSource, 'openHouseModule', h.env); h.change(true); await open('finance', 'known-house');
  assert.deepEqual(h.effects, []);
});
test('C2 body of schema response cannot launch second stage after a switch', async () => {
  const h = harness(), body = deferred<unknown>(), read = deferred<void>();
  h.fetch(async () => ({ ok: true, status: 200, json: () => { read.resolve(); return body.promise; } }));
  const done = exact(portalSource, 'saveAssignment', h.env)({ action: 'organization.assign' }); await read.promise;
  h.change(); body.resolve(payload); await done; assert.deepEqual(h.effects, []);
});
test('C2 actual portal cleanup aborts schema request and suppresses all late stages', async () => {
  const h = harness(), pending = deferred<WireResponse>(); h.fetch(() => pending.promise);
  const unmount = cleanup(portalSource, 'portalMounted.current', h.env);
  const done = exact(portalSource, 'saveAssignment', h.env)({ action: 'organization.assign' }); const signal = h.requests[0].signal;
  unmount(); h.effects.length = 0; pending.resolve(response()); await done;
  assert.equal(signal?.aborted, true); assert.deepEqual(h.effects, []);
});
test('C2 rejected schema projection never launches assignment; accepted current sequence is unchanged', async () => {
  const rejected = harness(); rejected.env.onCommitted = () => false;
  await exact(portalSource, 'saveAssignment', rejected.env)({ action: 'organization.assign' }); assert.equal(rejected.effects.some(entry => entry.name === 'submit'), false);
  const accepted = harness(); await exact(portalSource, 'saveAssignment', accepted.env)({ action: 'organization.assign' });
  assert.deepEqual(accepted.effects.filter(entry => ['committed', 'submit', 'setEditingAssignment'].includes(entry.name)).map(entry => entry.name), ['committed', 'submit', 'setEditingAssignment']);
});
test('C2 late result from already started assignment does not close a newer form or change its errors', async () => {
  const h = harness(), sent = deferred<boolean>(); h.env.isHouseOperationsSchemaComplete = () => true;
  h.env.onSubmit = () => sent.promise;
  const done = exact(portalSource, 'saveAssignment', h.env)({ action: 'organization.assign' }); h.change(true); sent.resolve(true); await done;
  assert.deepEqual(h.effects, []); assert.equal(h.requests.length, 0);
});
