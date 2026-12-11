import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createWorkspaceTransport } from '../lib/workspace-context.ts';
import { operationsCriteria, operationsQuery, parseOperationsRoute, type OperationsRoute } from '../lib/operations-route.ts';
import { formatWorkspaceRoute, parseWorkspaceRoute } from '../lib/workspace-route.ts';
import { OperationsClientError, downloadOperations, operationsPending, requestOperations, sendOperationsPending } from '../lib/operations-client.ts';
import { requestStatusLabels } from '../lib/request-contracts.ts';
import { workStatusLabels } from '../lib/work-list.ts';
import { mandateStatusLabels, mandateTermLabels } from '../lib/mandate-contracts.ts';
import { dataReviewFreshnessLabels } from '../lib/data-review-contracts.ts';
import { elements, hookComponent, textOf, declaration, valueOf } from './city-review1-component-harness.ts';

const source = readFileSync(new URL('../components/OperationsWorkspacePanel.tsx', import.meta.url), 'utf8');
const WS = 'ws_' + 'c'.repeat(32), MID = 'operations-member-a';
const event = { preventDefault() {} }, noop = () => {};
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
function button(tree: unknown, label: string) { const found = elements(tree).find(node => node.type === 'button' && textOf(node).includes(label)); assert.ok(found, 'Actual button: ' + label); return found; }
async function click(tree: unknown, label: string) { const node = button(tree, label); assert.equal(!!node.props.disabled, false); await (node.props.onClick as () => unknown)(); }
function formHarness() {
  return hookComponent('OperationsCommandForm', source, '{submit,compare,current,base,pending,name,setName,setHouseIds,from,to,setFrom,setTo,uncertain,busy,error,conflict,comparison}', {
    OperationsClientError, operationsPending, sendOperationsPending, HouseSelection: () => null,
  });
}
function formFixture(fetcher: typeof fetch, overrides: Record<string, unknown> = {}) {
  const transport = createWorkspaceTransport({ workspaceId: WS, membershipId: MID }, fetcher), h = formHarness();
  const saved: unknown[] = [], locks: boolean[] = []; let comparisons = 0;
  const props = { client: { transport, current: () => true, onScopeDenied: noop }, path: '/api/operations/views', payload: { action: 'save', expectedRevision: 12, id: 'view-a', version: 2, filters: { houseId: 'building-18' } }, initialName: 'Исходный вид', current: () => true, onLock: (v: boolean) => locks.push(v), onCompare: async () => { comparisons++; return { revision: 20, version: 3 }; }, onSaved: (value: unknown) => saved.push(value), ...overrides };
  const render = () => h.render(props); render();
  return { h, props, saved, locks, render, comparisons: () => comparisons };
}

for (const failure of ['network', 408, 500, 503] as const) test('0.24 actual view form retains original command across uncertain ' + failure, async () => {
  const sent: string[] = []; let attempt = 0;
  const f = formFixture(async (_path, init) => { sent.push(String(init?.body)); if (++attempt === 1) { if (failure === 'network') throw new Error('Synthetic lost response'); return json({ error: 'Synthetic unknown result' }, failure); } return json({ revision: 13, result: { id: 'view-a', version: 3 } }); });
  f.h.call('setName', 'Первый ввод'); f.render(); await f.h.call('submit', event); f.render();
  assert.equal(f.h.capture.uncertain, true); assert.equal(f.saved.length, 0); assert.equal(f.locks.at(-1), true);
  f.h.call('setName', 'Поздний изменённый ввод'); f.props.payload = { ...f.props.payload, expectedRevision: 99, version: 9 }; f.render();
  await f.h.call('compare'); assert.equal(f.comparisons(), 0, 'Unknown command cannot be rebased');
  await f.h.call('submit', event); f.render();
  assert.equal(sent.length, 2); assert.equal(sent[0], sent[1]);
  const body = JSON.parse(sent[1]); assert.equal(body.expectedRevision, 12); assert.equal(body.version, 2); assert.equal(body.name, 'Первый ввод'); assert.match(body.commandId, /^[0-9a-f-]{36}$/); assert.equal(f.saved.length, 1);
});

test('0.24 actual definite validation failure allows edited new command with a new key', async () => {
  const sent: Array<Record<string, unknown>> = [];
  const f = formFixture(async (_path, init) => { sent.push(JSON.parse(String(init?.body))); return sent.length === 1 ? json({ error: 'Название не подходит' }, 422) : json({ revision: 13, result: { id: 'view-a' } }); });
  await f.h.call('submit', event); f.render(); assert.equal(f.h.capture.uncertain, false); assert.equal(f.locks.at(-1), false);
  f.h.call('setName', 'Исправленный вид'); f.render(); await f.h.call('submit', event);
  assert.notEqual(sent[0].commandId, sent[1].commandId); assert.equal(sent[1].name, 'Исправленный вид'); assert.equal(f.saved.length, 1);
});

test('0.24 actual 409 retains draft and requires explicit compare and new expected version', async () => {
  const sent: Array<Record<string, unknown>> = [];
  const f = formFixture(async (_path, init) => { sent.push(JSON.parse(String(init?.body))); return sent.length === 1 ? json({ error: 'Версия изменилась' }, 409) : json({ revision: 21, result: { id: 'view-a' } }); });
  f.h.call('setName', 'Сохранённый черновик'); f.render(); await f.h.call('submit', event); let tree = f.render();
  assert.equal(f.h.capture.conflict, true); await f.h.call('submit', event); assert.equal(sent.length, 1);
  await click(tree, 'Сверить текущую версию'); tree = f.render(); assert.equal(f.h.capture.name, 'Сохранённый черновик'); assert.equal(f.h.capture.conflict, true);
  await click(tree, 'Явно использовать сверенную версию'); f.render(); await f.h.call('submit', event);
  assert.equal(sent[1].expectedRevision, 20); assert.equal(sent[1].version, 3); assert.notEqual(sent[0].commandId, sent[1].commandId); assert.equal(sent[1].name, 'Сохранённый черновик');
});

test('0.24 actual closed form callback cannot close or change a new form', async () => {
  const response = deferred<Response>();
  const first = formFixture(async () => response.promise), operation = first.h.call('submit', event); const updates = first.h.updates.length;
  first.h.unmount();
  const second = formFixture(async () => json({ revision: 14 })); second.h.call('setName', 'Новая форма'); second.render();
  response.resolve(json({ revision: 13, result: { id: 'view-a' } })); await operation;
  assert.equal(first.saved.length, 0); assert.equal(first.h.updates.length, updates); assert.equal(second.h.capture.name, 'Новая форма'); assert.equal(second.saved.length, 0);
});

test('0.24 actual stale comparison cannot rebase an unmounted form or its replacement', async () => {
  const comparison = deferred<{ revision: number; version: number }>();
  const first = formFixture(async () => json({ error: 'Conflict' }, 409), { onCompare: () => comparison.promise });
  await first.h.call('submit', event); first.render(); const pending = first.h.call('compare'); const updates = first.h.updates.length; first.h.unmount();
  const second = formFixture(async () => json({ revision: 15 })); second.h.call('setName', 'Форма Б'); second.render();
  comparison.resolve({ revision: 50, version: 7 }); await pending;
  assert.equal(first.h.updates.length, updates); assert.equal(second.h.capture.name, 'Форма Б'); assert.equal((second.h.capture.base as { expectedRevision: number }).expectedRevision, 12);
});

test('0.24 actual brief draft sends explicit houses and period, retaining them on uncertain retry', async () => {
  const sent: Array<Record<string, unknown>> = [];
  const f = formFixture(async (_path, init) => { sent.push(JSON.parse(String(init?.body))); return sent.length === 1 ? json({ error: 'Synthetic lost reply' }, 503) : json({ revision: 13, result: { id: 'brief-a' } }); }, { path: '/api/operations/briefs', payload: { action: 'draft', expectedRevision: 12 }, initialName: 'Сводка двух домов', initialHouseId: 'building-18', brief: true });
  f.h.call('setHouseIds', ['building-18', 'building-19']); f.h.call('setFrom', '2026-12-01'); f.h.call('setTo', '2026-12-03'); f.render();
  await f.h.call('submit', event); f.render(); assert.equal(f.h.capture.uncertain, true);
  f.h.call('setHouseIds', ['foreign-house']); f.h.call('setTo', '2027-01-01'); f.render(); await f.h.call('submit', event);
  assert.deepEqual(sent[0], sent[1]); assert.deepEqual(sent[1].houseIds, ['building-18', 'building-19']); assert.equal(sent[1].from, '2026-12-01'); assert.equal(sent[1].to, '2026-12-03'); assert.equal(sent[1].title, 'Сводка двух домов');
});

for (const action of ['default', 'delete', 'publish']) test('0.24 actual ' + action + ' callback retains exact ID/version and key after unknown result', async () => {
  const sent: Array<Record<string, unknown>> = [];
  const f = formFixture(async (_path, init) => { sent.push(JSON.parse(String(init?.body))); return sent.length === 1 ? json({ error: 'Synthetic timeout' }, 408) : json({ revision: 13, result: { id: 'stable-a' } }); }, { path: action === 'publish' ? '/api/operations/briefs' : '/api/operations/views', payload: { action, expectedRevision: 12, id: 'stable-a', version: 4 }, initialName: undefined });
  await f.h.call('submit', event); f.render(); await f.h.call('submit', event);
  assert.deepEqual(sent[0], sent[1]); assert.equal(sent[1].action, action); assert.equal(sent[1].id, 'stable-a'); assert.equal(sent[1].version, 4); assert.equal(f.saved.length, 1);
});

function panelHarness(transport: ReturnType<typeof createWorkspaceTransport>) {
  const icons = Object.fromEntries(['Building2', 'ChevronLeft', 'ChevronRight', 'Download', 'FileText', 'ListChecks', 'RefreshCw', 'Save', 'SlidersHorizontal'].map(name => [name, () => null]));
  const constants = Object.fromEntries(['kindLabels', 'attentionLabels', 'responsibilityLabels', 'sectionTitles', 'emptyRoute'].map(name => [name, valueOf(declaration(name, source), {})]));
  const sourceStatusLabels = valueOf(declaration('sourceStatusLabels', source), { requestStatusLabels, mandateStatusLabels, dataReviewFreshnessLabels, workStatusLabels });
  const sourceStatusLabel = valueOf(declaration('sourceStatusLabel', source), { sourceStatusLabels, mandateTermLabels });
  return hookComponent('OperationsWorkspacePanel', source, '{reload,current,change,applyView,refresh,begin,compare,committed,download,openLink,snapshot,portfolio,queue,viewList,briefList,stored,views,editor,denied,error,notice,cursor,previous,latestRevision,lifecycle}', {
    useWorkspaceTransport: () => transport, useMemo: (callback: () => unknown) => callback(), operationsCriteria, operationsQuery, requestOperations, OperationsClientError, downloadOperations, saveCalendarDownload: noop, URL, URLSearchParams, AbortController,
    window: { setTimeout: () => 0, clearTimeout: noop, location: { hash: '', href: 'http://synthetic.invalid/' } },
    Modal: () => null, OperationsCommandForm: () => null, BriefDetails: () => null, sourceStatusLabel, ...icons, ...constants,
  }, 'section');
}
const portfolioResponse = (revision = 12) => ({ revision, items: [{ id: 'building-18', name: 'Синтетический дом', address: 'Тестовый адрес', organizationId: 'org-a', organizationName: 'ОСИ А', sections: ['overview', 'works'], counts: { actions: 1, overdue: 0, acceptance: 0, newEvents: 1, noDate: 1, colleague: 0 }, unknownSources: ['mandate'], url: '#records?id=building-18' }], total: 1, nextCursor: null, selectedHouseId: null, today: '2026-12-03' });
function panelProps(overrides: Record<string, unknown> = {}) { return { state: { revision: 12 }, meta: { workspaceId: WS, membershipId: MID, membershipVersion: 1, organizationId: 'org-a', permissions: { 'building-18': { read: ['overview', 'works'] } } }, organizationId: 'org-a', route: { tab: 'portfolio' }, onRouteChange: noop, isContextCurrent: () => true, onOpenEntity: noop, ...overrides }; }

test('0.24 actual panel rejects late A→B→A response despite identical final IDs', async () => {
  const response = deferred<Response>(), transport = createWorkspaceTransport({ workspaceId: WS, membershipId: MID }, async path => String(path).includes('/views') ? json({ revision: 12, items: [], defaultViewId: null }) : response.promise);
  const h = panelHarness(transport), a = panelProps(); h.render(a); const operation = h.call('reload');
  h.render(panelProps({ meta: { ...a.meta, membershipId: 'member-b', membershipVersion: 1 } })); h.render(a);
  response.resolve(json(portfolioResponse())); await operation; h.render(a);
  assert.equal(h.capture.snapshot, null); assert.equal(h.capture.stored, null);
});

test('0.24 actual panel invalidates unchanged-revision response after membership version change', async () => {
  const response = deferred<Response>(), transport = createWorkspaceTransport({ workspaceId: WS, membershipId: MID }, async path => String(path).includes('/views') ? json({ revision: 12, items: [], defaultViewId: null }) : response.promise);
  const h = panelHarness(transport), props = panelProps(); h.render(props); const operation = h.call('reload');
  const changed = panelProps({ meta: { ...props.meta, membershipVersion: 2 } }); h.render(changed);
  response.resolve(json(portfolioResponse())); await operation; h.render(changed); assert.equal(h.capture.snapshot, null);
});

test('0.24 actual server membership version change triggers parent refresh before accepting new projection', async () => {
  let refreshed = 0;
  const transport = createWorkspaceTransport({ workspaceId: WS, membershipId: MID }, async path => String(path).includes('/views') ? json({ revision: 12, items: [], defaultViewId: null }) : json({ ...portfolioResponse(), workspaceId: WS, membershipId: MID, membershipVersion: 2 }));
  const h = panelHarness(transport), props = panelProps({ onRefresh: () => { refreshed++; } }); h.render(props); await h.call('reload'); const tree = h.render(props);
  assert.equal(h.capture.snapshot, null); assert.equal(refreshed, 1); assert.doesNotMatch(textOf(tree), /Синтетический дом/); assert.match(textOf(tree), /Представительство изменилось/);
});

test('0.24 actual panel unmount cancels late read and navigation', async () => {
  const response = deferred<Response>(), opened: string[] = [], transport = createWorkspaceTransport({ workspaceId: WS, membershipId: MID }, async path => String(path).includes('/views') ? json({ revision: 12, items: [], defaultViewId: null }) : response.promise);
  const h = panelHarness(transport); h.render(panelProps({ onOpenLink: (url: string) => opened.push(url) })); const navigate = h.capture.openLink as (url: string) => void, read = h.call('reload'), updates = h.updates.length; h.unmount(); response.resolve(json(portfolioResponse())); await read; navigate('#records?id=building-18'); assert.equal(h.updates.length, updates); assert.deepEqual(opened, []);
});

for (const code of ['OPERATIONS_ACCESS', 'MEMBERSHIP_ACCESS']) test('0.24 actual observed transport clears panel on denial ' + code, async () => {
  let deny = false, globalDenials = 0;
  const transport = createWorkspaceTransport({ workspaceId: WS, membershipId: MID }, async path => String(path).includes('/views') ? json({ revision: 12, items: [], defaultViewId: null }) : deny ? json({ error: 'Доступ снят', code }, 403) : json(portfolioResponse()), () => { globalDenials++; });
  const h = panelHarness(transport), props = panelProps(); h.render(props); await h.call('reload'); let tree = h.render(props); assert.match(textOf(tree), /Синтетический дом/);
  deny = true; await h.call('reload'); tree = h.render(props); assert.equal(h.capture.snapshot, null); assert.equal(h.capture.editor, null); assert.equal(globalDenials, code === 'MEMBERSHIP_ACCESS' ? 1 : 0); assert.doesNotMatch(textOf(tree), /Синтетический дом/); assert.match(textOf(tree), /Доступ изменился/);
});

test('0.24 actual queue opens exact authorized source and revoked callbacks cannot navigate', async () => {
  let context = true; const opened: string[] = [];
  const target = '#workspace/calendar?workspace=' + WS + '&membershipId=' + MID + '&object=plan-exact';
  const transport = createWorkspaceTransport({ workspaceId: WS, membershipId: MID }, async path => String(path).includes('/views') ? json({ revision: 12, items: [], defaultViewId: null }) : json({ revision: 12, items: [{ id: 'calendar:plan-exact', sourceId: 'plan-exact', sourceVersion: 3, kind: 'calendar', houseIds: ['building-18'], title: 'Точное задание', reason: 'Наступила дата', action: 'Открыть календарный пункт', sourceStatus: 'active', attention: 'no-date', responsibility: 'mine', url: target }], total: 1, nextCursor: null }));
  const h = panelHarness(transport), props = panelProps({ route: { tab: 'queue' }, isContextCurrent: () => context, onOpenLink: (url: string) => opened.push(url) }); h.render(props); await h.call('reload'); const tree = h.render(props); await click(tree, 'Открыть календарный пункт'); assert.deepEqual(opened, [target]); context = false; await click(tree, 'Открыть календарный пункт'); assert.deepEqual(opened, [target]);
});

test('0.24 actual saved view does not silently apply removed house or another organization', async () => {
  const routes: unknown[] = [], transport = createWorkspaceTransport({ workspaceId: WS, membershipId: MID }, async () => json({ revision: 12, items: [], defaultViewId: null }));
  const h = panelHarness(transport), props = panelProps({ onRouteChange: (route: unknown) => routes.push(route) }); h.render(props);
  await h.call('applyView', { id: 'removed-view', filters: {}, applyBlocked: true }); assert.equal(routes.length, 0);
  await h.call('applyView', { id: 'other-org', filters: { organizationId: 'org-b' }, applyBlocked: false }); assert.equal(routes.length, 0);
  await h.call('applyView', { id: 'restored-view', filters: { houseId: 'building-18' }, applyBlocked: false }); assert.deepEqual(JSON.parse(JSON.stringify(routes)), [{ houseId: 'building-18', tab: 'queue', viewId: 'restored-view' }]);
});

test('0.24 actual initial preference applies default once and preserves explicit direct scope', async () => {
  const view = { id: 'start-view', filters: { houseId: 'building-18', responsibility: 'mine' }, applyBlocked: false };
  for (const direct of [false, true]) {
    const routes: unknown[] = [], transport = createWorkspaceTransport({ workspaceId: WS, membershipId: MID }, async path => String(path).includes('/views') ? json({ revision: 12, items: [view], defaultViewId: view.id }) : json(portfolioResponse()));
    const h = panelHarness(transport), props = panelProps({ route: direct ? { houseId: 'building-19' } : {}, onRouteChange: (route: unknown) => routes.push(route) }); h.render(props); await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(routes.length, direct ? 0 : 1); if (!direct) assert.equal((routes[0] as OperationsRoute).houseId, 'building-18'); h.unmount();
  }
});

test('0.24 actual confirmed older command closes only its form and preserves latest revision', async () => {
  const transport = createWorkspaceTransport({ workspaceId: WS, membershipId: MID }, async () => json({ revision: 12, items: [], defaultViewId: null }));
  const h = panelHarness(transport), props = panelProps(); h.render(props); await h.call('begin', 'Вид', '/api/operations/views', { action: 'save' }, 'Имя'); h.render(props);
  const editor = h.capture.editor as { token: number }; (h.capture.latestRevision as { current: number }).current = 15;
  await h.call('committed', { revision: 13, result: { id: 'view-a' } }, editor.token); h.render(props);
  assert.equal(h.capture.editor, null); assert.equal((h.capture.latestRevision as { current: number }).current, 15);
});

test('0.24 actual paged queue409 clears old cursor and does not mix snapshots', async () => {
  const transport = createWorkspaceTransport({ workspaceId: WS, membershipId: MID }, async path => {
    const params = new URL(String(path), 'http://test.invalid').searchParams;
    if (String(path).includes('/views')) return json({ revision: 12, items: [], defaultViewId: null });
    return params.has('cursor') ? json({ error: 'Ревизия изменилась', code: 'OPERATIONS_CURSOR' }, 409) : json({ revision: 12, items: [], total: 30, nextCursor: 'opaque-next' });
  });
  const h = panelHarness(transport), props = panelProps({ route: { tab: 'queue' } }); h.render(props); await h.call('reload'); let tree = h.render(props); await click(tree, 'Следующая страница'); h.render(props); await h.call('reload'); tree = h.render(props);
  assert.equal(h.capture.cursor, ''); assert.equal((h.capture.previous as unknown[]).length, 0); assert.equal(h.capture.snapshot, null); assert.match(textOf(tree), /Страницы сброшены/);
});

test('0.24 actual brief export and compare bind confirmed revision and explicit administrative organization', async () => {
  const paths: string[] = [];
  const transport = createWorkspaceTransport({ workspaceId: WS, membershipId: MID }, async path => {
    paths.push(String(path)); const params = new URL(String(path), 'http://test.invalid').searchParams;
    if (params.has('format')) return new Response('safe csv', { headers: { 'X-Qala-Revision': '12', 'Content-Type': 'text/csv' } });
    if (String(path).includes('/views')) return json({ revision: 12, items: [], defaultViewId: null });
    return json({ revision: 12, item: { id: 'brief-stable', version: 4 }, items: [], page: { limit: 25, total: 0, nextCursor: null } });
  });
  const h = panelHarness(transport), props = panelProps({ route: { tab: 'briefs', briefId: 'brief-stable' } }); h.render(props);
  await h.call('download', 'csv'); const exported = new URL(paths.find(path => path.includes('format=csv'))!, 'http://test.invalid');
  assert.equal(exported.searchParams.get('expectedRevision'), '12'); assert.equal(exported.searchParams.get('organizationId'), 'org-a'); assert.equal(exported.searchParams.get('membershipId'), MID); assert.equal(exported.searchParams.get('workspaceId'), WS);
  await h.call('begin', 'Зафиксировать', '/api/operations/briefs', { action: 'publish', id: 'brief-stable', version: 4 }, undefined, true); h.render(props); await h.call('compare');
  const compared = new URL(paths.at(-1)!, 'http://test.invalid'); assert.equal(compared.searchParams.get('id'), 'brief-stable'); assert.equal(compared.searchParams.get('organizationId'), 'org-a'); assert.equal(compared.searchParams.getAll('id').length, 1);
});

test('0.24 pure direct route and separate-window roundtrip preserves workspace, membership, house and brief', () => {
  const operations: OperationsRoute = { tab: 'briefs', houseId: 'building-18', kind: 'work', responsibility: 'mine', attention: 'no-date', from: '2026-12-01', to: '2026-12-03', search: 'Работа', briefId: 'brief-stable' };
  const route = { page: 'organizations' as const, workspaceId: WS, membershipId: MID, organizationId: 'org-a', operations };
  assert.deepEqual(parseWorkspaceRoute(formatWorkspaceRoute(route)), route);
  assert.equal(parseWorkspaceRoute(formatWorkspaceRoute(route) + '&opsHouse=foreign'), null);
  assert.equal(parseOperationsRoute(new URLSearchParams('opsHouse=../bad?')), null);
  assert.equal(parseOperationsRoute(new URLSearchParams('opsFrom=2026-02-30')), null);
  assert.equal(parseOperationsRoute(new URLSearchParams('opsFrom=2026-12-03&opsTo=2026-12-01')), null);
  assert.deepEqual(operationsCriteria(operations), { houseId: 'building-18', kind: 'work', responsibility: 'mine', attention: 'no-date', from: '2026-12-01', to: '2026-12-03', search: 'Работа' });
  assert.equal(new URLSearchParams(operationsQuery(operations)).get('houseId'), 'building-18');
});

test('0.24 guarded export cannot save after context changes while reading bytes', async () => {
  let context = true, saves = 0; const bytes = deferred<Blob>();
  const response = { ok: true, status: 200, headers: new Headers({ 'X-Qala-Revision': '12' }), blob: () => bytes.promise } as Response;
  const client = { transport: { fetch: async () => response }, current: () => context, onScopeDenied: noop, revision: () => 12, save: () => { saves++; } };
  const result = downloadOperations(client, '/api/operations/briefs?id=brief-stable&format=json', 'json'); await Promise.resolve(); context = false; bytes.resolve(new Blob(['{}'])); assert.equal(await result, false); assert.equal(saves, 0);
});

test('0.24 actual companion view revision hides an older displayed portfolio before reloading', async () => {
  const preference = deferred<Response>(); let revision = 12;
  const transport = createWorkspaceTransport({ workspaceId: WS, membershipId: MID }, async path => String(path).includes('/views') ? preference.promise : json(portfolioResponse(revision)));
  const h = panelHarness(transport), props = panelProps(); h.render(props); await h.call('reload'); h.render(props);
  const snapshotRevision = () => { const value = h.capture.snapshot; assert.ok(value && typeof value === 'object' && 'revision' in value); return value.revision; };
  assert.equal(snapshotRevision(), 12);
  revision = 13; preference.resolve(json({ revision: 13, items: [], defaultViewId: null })); await new Promise(resolve => setTimeout(resolve, 5)); h.render(props);
  assert.equal(h.capture.snapshot, null, 'A confirmed newer workspace revision must hide the old portfolio');
  await h.call('reload'); h.render(props); assert.equal(snapshotRevision(), 13); h.unmount();
});

test('0.24 actual late startup view cannot replace a manually selected house', async () => {
  const preference = deferred<Response>(), routes: OperationsRoute[] = [];
  const transport = createWorkspaceTransport({ workspaceId: WS, membershipId: MID }, async path => String(path).includes('/views') ? preference.promise : json(portfolioResponse()));
  const h = panelHarness(transport), initial = panelProps({ route: {}, onRouteChange: (route: OperationsRoute) => routes.push(route) }); h.render(initial);
  await h.call('change', { houseId: 'building-19', tab: 'queue' }); h.render(panelProps({ route: { houseId: 'building-19', tab: 'queue' }, onRouteChange: initial.onRouteChange }));
  preference.resolve(json({ revision: 12, items: [{ id: 'start-old', filters: { houseId: 'building-18' }, applyBlocked: false }], defaultViewId: 'start-old' })); await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(routes.length, 1); assert.equal(routes[0].houseId, 'building-19'); h.unmount();
});
