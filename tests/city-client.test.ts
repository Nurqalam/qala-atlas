import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import React from 'react';
import { CityClientError, cityDownload, cityRequest } from '../lib/city-client.ts';
import { cityQuery, type CityRoute } from '../lib/city-route.ts';
import { incidentPriorityLabels, incidentStatusLabels } from '../lib/city-incident-contracts.ts';
import { formatAktauRoute, parseAktauRoute } from '../lib/house-passport-route.ts';
import { createWorkspaceTransport } from '../lib/workspace-context.ts';

function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; }
const response = (value: unknown = { revision: 12 }, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', 'X-Qala-Revision': '12' } });
function harness() {
  let generation = 0, denied = false, handler: (path: string) => Promise<Response> = async () => response(), global = 0, scoped = 0;
  const epoch = generation, requests: string[] = [], effects: unknown[] = [];
  const current = () => generation === epoch && !denied;
  const transport = createWorkspaceTransport({ workspaceId: 'ws_' + 'a'.repeat(32), membershipId: 'member-A' }, (async path => { requests.push(String(path)); return handler(String(path)); }) as typeof fetch, () => { global++; });
  const options = { transport, current, onScopeDenied: () => { denied = true; scoped++; effects.push('cleared'); return () => generation === epoch; } };
  return { options, requests, effects, handler: (next: typeof handler) => { handler = next; }, change: (back = false) => { generation += back ? 2 : 1; }, counts: () => ({ global, scoped }) };
}
for (const action of ['objects', 'map', 'relations', 'incidents', 'register', 'create-work', 'close']) for (const back of [false, true]) {
  test(`city ${action} stale callback cannot fetch ${back ? 'A→B→A' : 'A→B'}`, async () => { const h = harness(); h.change(back); assert.equal(await cityRequest(h.options, '/api/city?kind=' + action), null); assert.deepEqual(h.requests, []); });
  test(`city ${action} delayed successful body is discarded ${back ? 'A→B→A' : 'A→B'}`, async () => { const h = harness(), body = deferred<unknown>(), started = deferred<void>(); h.handler(async () => ({ ok: true, json: () => { started.resolve(); return body.promise; } }) as Response); const done = cityRequest(h.options, '/api/city?kind=' + action); await started.promise; h.change(back); body.resolve({ id: 'old-secret' }); assert.equal(await done, null); assert.deepEqual(h.effects, []); });
}
for (const status of [403, 404]) for (const code of ['OBJECT_ACCESS', 'MEMBERSHIP_ACCESS']) test(`city real transport clears from ${status} headers before delayed ${code} body`, async () => {
  const h = harness(), body = deferred<void>(); let stream!: ReadableStreamDefaultController<Uint8Array>;
  const pending = new Response(new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } }), { status });
  h.handler(async () => pending);
  const done = cityRequest(h.options, '/api/city?kind=object');
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(h.counts().scoped, 1); assert.deepEqual(h.effects, ['cleared']);
  assert.equal(h.counts().global, 0);
  stream.enqueue(new TextEncoder().encode(JSON.stringify({ code, error: 'Access denied' }))); stream.close(); body.resolve();
  await assert.rejects(done, (error: unknown) => error instanceof CityClientError && error.status === status);
  assert.equal(h.counts().global, code === 'MEMBERSHIP_ACCESS' ? 1 : 0);
});
test('old denied body cannot globally revoke a newer A→B→A city context', async () => { const h = harness(); let stream!: ReadableStreamDefaultController<Uint8Array>; h.handler(async () => new Response(new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } }), { status: 403 })); const done = cityRequest(h.options, '/api/city'); await new Promise(resolve => setTimeout(resolve, 5)); h.change(true); stream.enqueue(new TextEncoder().encode('{"code":"MEMBERSHIP_ACCESS"}')); stream.close(); assert.equal(await done, null); assert.deepEqual(h.counts(), { scoped: 1, global: 0 }); });
for (const back of [false, true]) test(`city guarded Blob cannot start late download ${back ? 'A→B→A' : 'A→B'}`, async () => { const h = harness(), body = deferred<Blob>(), started = deferred<void>(); h.handler(async () => ({ ok: true, headers: new Headers({ 'X-Qala-Revision': '12' }), blob: () => { started.resolve(); return body.promise; } }) as Response); const done = cityDownload({ ...h.options, revision: () => 12, save: () => assert.fail('Old bytes must not download') }, '/api/city?format=csv', 'csv'); await started.promise; h.change(back); body.resolve(new Blob(['private bytes'])); assert.equal(await done, false); });
test('city export rejects a revision that advances while reading Blob', async () => { const h = harness(), body = deferred<Blob>(), started = deferred<void>(); let revision = 12; h.handler(async () => ({ ok: true, headers: new Headers({ 'X-Qala-Revision': '12' }), blob: () => { started.resolve(); return body.promise; } }) as Response); const done = cityDownload({ ...h.options, revision: () => revision, save: () => assert.fail('Stale snapshot') }, '/api/city?format=json', 'json'); await started.promise; revision = 13; body.resolve(new Blob(['old'])); await assert.rejects(done, /Сведения изменились/); });
test('city export requires explicit revision and delivers server-confirmed bytes', async () => { const h = harness(); h.handler(async () => new Response('a,b')); await assert.rejects(cityDownload({ ...h.options, revision: () => 0, save: () => assert.fail('Missing revision') }, '/api/city', 'csv')); let saved = ''; h.handler(async () => new Response('a,b', { headers: { 'X-Qala-Revision': '12' } })); assert.equal(await cityDownload({ ...h.options, revision: () => 12, save: (_blob, filename) => { saved = filename; } }, '/api/city', 'csv'), true); assert.equal(saved, 'qala-city-r12.csv'); });

const operationsSource = await readFile(new URL('../components/CityOperationsPanel.tsx', import.meta.url), 'utf8');
const incidentsSource = await readFile(new URL('../components/CityIncidentsPanel.tsx', import.meta.url), 'utf8');
function exact(name: string, source: string, env: Record<string, unknown>) {
  const file = ts.createSourceFile('ActualCityComponent.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX); let found: ts.Node | undefined;
  const visit = (node: ts.Node) => { if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node; if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) { const value = node.initializer; found = value && ts.isCallExpression(value) && value.expression.getText(file) === 'useCallback' ? value.arguments[0] : value; } ts.forEachChild(node, visit); }; visit(file); assert.ok(found, 'Actual callback ' + name);
  const context = { ...env }; vm.runInNewContext(ts.transpileModule('globalThis.exact=(' + found.getText(file) + ');', { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React } }).outputText, context); return (context as typeof context & { exact: (...args: unknown[]) => Promise<unknown> }).exact;
}
for (const callback of ['run', 'exportList']) for (const back of [false, true]) test(`actual city ${callback} old callback cannot fetch ${back ? 'A→B→A' : 'A→B'}`, async () => {
  const h = harness(), effects: string[] = []; h.change(back);
  const env = { valid: h.options.current, current: h.options.current, busy: false, ...Object.fromEntries(['setBusy', 'setError'].map(name => [name, () => effects.push(name)])) };
  await exact(callback, callback === 'run' ? incidentsSource : operationsSource, env)('csv'); assert.deepEqual(effects, []); assert.deepEqual(h.requests, []);
});
for (const back of [false, true]) test(`actual city incident form late save cannot close or navigate ${back ? 'A→B→A' : 'A→B'}`, async () => {
  const h = harness(), pending = deferred<unknown>(), effects: string[] = [], setters = Object.fromEntries(['setPending', 'setBusy', 'setError', 'setUncertain', 'setBase', 'onSaved', 'onReload'].map(name => [name, () => effects.push(name)]));
  const done = exact('submit', incidentsSource, { current: h.options.current, busy: false, stale: false, pending: null, build: () => ({ action: 'register', key: 'same-key' }), run: () => pending.promise, ...setters, CityClientError, crypto, Error })({ preventDefault() {} });
  h.change(back); effects.length = 0; pending.resolve({ result: { incidentId: 'old' } }); await done; assert.deepEqual(effects, []);
});
test('actual incident form retains the same command after an uncertain response', async () => {
  const command = { action: 'register', key: 'durable-key', revision: 12, input: { title: 'Unsaved draft' } }, sent: unknown[] = [], errors: string[] = []; let uncertain = false;
  await exact('submit', incidentsSource, { current: () => true, busy: false, stale: false, pending: command, build: () => assert.fail('Retry must use saved command'), run: async (value: unknown) => { sent.push(value); throw new Error('Network lost'); }, setPending: () => {}, setBusy: () => {}, setError: (value: string) => errors.push(value), setUncertain: (value: boolean) => { uncertain = value; }, setBase: () => assert.fail('Network loss must preserve key'), onSaved: () => assert.fail('No confirmed save'), CityClientError, Error })({ preventDefault() {} });
  assert.equal(sent[0], command); assert.equal(uncertain, true); assert.equal(errors.at(-1), 'Network lost'); assert.equal(command.input.title, 'Unsaved draft');
});
test('actual city scope invalidation clears all data and layer before a late body', async () => {
  const h = harness(), effects: string[] = [], boundary = { current: { generation: 0, denied: false } }, requests = { current: new Set<AbortController>([new AbortController()]) };
  const guard = await exact('denyScope', operationsSource, { current: () => true, boundary, readEpoch: { current: 0 }, detailEpoch: { current: 0 }, mapEpoch: { current: 0 }, controllers: requests, mounted: { current: true }, scopeRef: { current: 'scope' }, scope: 'scope', generation: 0, isContextCurrent: h.options.current, onMapItems: (items: unknown[]) => { assert.equal(items.length, 0); effects.push('map'); }, ...Object.fromEntries(['setStored', 'setDetail', 'setDenied', 'setBusy', 'setLoading', 'setError'].map(name => [name, () => effects.push(name)])) })();
  assert.equal(boundary.current.denied, true); assert.equal(requests.current.size, 0); assert.ok(effects.includes('map')); assert.ok(effects.includes('setStored')); assert.ok(effects.includes('setDetail')); assert.equal((guard as () => boolean)(), true); h.change(true); assert.equal((guard as () => boolean)(), false);
});
test('city direct link restores exact operational selection, filters, map layer and representation', () => {
  const city: CityRoute = { tab: 'incidents', objectId: 'asset-A', incidentId: 'incident-B', q: 'Насос', typeId: 'equipment', status: 'attention', organizationId: 'org-A', hasWork: true, hasIncident: true, incidentDue: 'overdue', priority: 'high', incidentStatus: 'in_progress', geo: 'missing', mapLayer: 'incidents', workStatus: 'acceptance', needsReview: true, incidentSearch: 'Течь' };
  const route = { view: 'city' as const, featureId: null, location: { nodeId: 'passport' }, workspaceId: 'ws_' + 'a'.repeat(32), membershipId: 'member-A', city };
  const parsed = parseAktauRoute(formatAktauRoute(route)); assert.deepEqual(parsed?.city, city); assert.equal(parsed?.featureId, null); assert.equal(parsed?.workspaceId, route.workspaceId); assert.equal(parsed?.membershipId, route.membershipId);
  const query = cityQuery(city, 'summary'); assert.equal(query.get('incidentDue'), 'overdue'); assert.equal(query.get('workStatus'), 'acceptance'); assert.equal(query.has('objectId'), false, 'Selected card is independent of registry filters'); assert.equal(query.has('membershipId'), false, 'Transport carries selected representation');
});

type SummaryElement = { type?: string; props: { disabled?: boolean; onClick?: () => void; children?: unknown } };
function buttons(tree: unknown): SummaryElement[] {
  if (Array.isArray(tree)) return tree.flatMap(buttons);
  if (!tree || typeof tree !== 'object' || !('props' in tree)) return [];
  const node = tree as SummaryElement;
  return [...(node.type === 'button' ? [node] : []), ...buttons(node.props.children)];
}
const summaryFixture = { visibleObjects: 1, missingObjects: 1, activeIncidents: 1, overdueIncidents: 1, soonIncidents: 0, inProgressWorks: 0, awaitingReview: 0, objectsWithIncidents: 1, needsReview: 0, byStatus: { registered: 1 }, byPriority: { high: 1 } };
test('actual city summary links preserve the filters used by displayed counts', async () => {
  const route: CityRoute = { tab: 'summary', q: 'Насос', geo: 'missing', incidentStatus: 'registered', incidentDue: 'overdue', priority: 'high', organizationId: 'org-a', workStatus: 'completed' }, navigated: CityRoute[] = [];
  const tree = await exact('CitySummaryView', operationsSource, { React, ChevronRight: () => null, incidentStatusLabels, incidentPriorityLabels })({ snapshot: { summary: summaryFixture }, route, onFilter: (next: Partial<CityRoute>) => navigated.push({ ...route, ...next }) });
  const rows = buttons(tree);
  // Tiles: active, overdue, soon, in progress, acceptance, objects with incidents, visible, without location, review.
  rows[6].props.onClick!(); assert.deepEqual(navigated.at(-1), { ...route, tab: 'objects' });
  rows[0].props.onClick!(); assert.deepEqual(navigated.at(-1), { ...route, tab: 'incidents', hasIncident: true });
  rows[1].props.onClick!(); assert.deepEqual(navigated.at(-1), { ...route, tab: 'incidents', hasIncident: true });
  assert.equal(rows[2].props.disabled, true, 'Soon cannot replace an existing overdue criterion');
  assert.equal(rows[3].props.disabled, true, 'In-progress cannot replace an explicit completed criterion');
  assert.equal(rows[4].props.disabled, true, 'Acceptance cannot replace an explicit completed criterion');
  rows[9].props.onClick!(); assert.deepEqual(navigated.at(-1), { ...route, tab: 'incidents', hasIncident: true });
  rows[10].props.onClick!(); assert.deepEqual(navigated.at(-1), { ...route, tab: 'incidents', hasIncident: true });
});
test('actual city summary names incident statuses and priorities in Russian, not as raw codes', async () => {
  const tree = await exact('CitySummaryView', operationsSource, { React, ChevronRight: () => null, incidentStatusLabels, incidentPriorityLabels })({ snapshot: { summary: { ...summaryFixture, byStatus: { in_progress: 1 }, byPriority: { high: 1 } } }, route: { tab: 'summary' }, onFilter: () => {} });
  const text = JSON.stringify(tree);
  assert.match(text, /Выполнение/); assert.match(text, /Высокий/);
  assert.doesNotMatch(text, /"children":"(in_progress|high)"/, 'Row labels are not raw codes (React keys may stay codes)');
});
test('actual city summary disables contradictory location drilldown', async () => {
  const tree = await exact('CitySummaryView', operationsSource, { React, ChevronRight: () => null, incidentStatusLabels, incidentPriorityLabels })({ snapshot: { summary: summaryFixture }, route: { tab: 'summary', geo: 'located' }, onFilter: () => assert.fail('Disabled contradictory criterion') });
  assert.equal(buttons(tree)[7].props.disabled, true, 'The «without location» tile');
});
test('actual city denial retry clears inaccessible selections while preserving registry filters and map layer', async () => {
  const route: CityRoute = { tab: 'incidents', objectId: 'hidden-object', incidentId: 'hidden-case', sourceRequestId: 'private-request', q: 'Насос', priority: 'high', incidentDue: 'overdue', mapLayer: 'incidents' };
  const boundary = { current: { generation: 3, denied: true } }, effects: string[] = []; let navigated: CityRoute | undefined;
  await exact('retry', operationsSource, { mounted: { current: true }, isContextCurrent: () => true, scopeRef: { current: 'scope' }, scope: 'scope', generation: 3, boundary, setGeneration: (value: number) => { assert.equal(value, 4); }, setDenied: (value: boolean) => { assert.equal(value, false); }, setCursor: (value: string) => { assert.equal(value, ''); effects.push('cursor'); }, setPreviousCursors: () => effects.push('pages'), setNonce: () => effects.push('retry'), onRouteChange: (value: CityRoute) => { navigated = value; }, route })();
  assert.equal(boundary.current.generation, 4); assert.equal(boundary.current.denied, false);
  assert.deepEqual(JSON.parse(JSON.stringify(navigated)), { tab: 'incidents', q: 'Насос', priority: 'high', incidentDue: 'overdue', mapLayer: 'incidents' });
  assert.deepEqual(effects, ['cursor', 'pages', 'retry']);
});
