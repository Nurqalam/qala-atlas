import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { actualCallback, declaration, elements, hookComponent, textOf, valueOf } from './city-review1-component-harness.ts';
import { createWorkspaceTransport } from '../lib/workspace-context.ts';
import { formatWorkspaceRoute, parseWorkspaceRoute } from '../lib/workspace-route.ts';
import { operationsCriteria, operationsQuery, type OperationsRoute } from '../lib/operations-route.ts';
import { OperationsClientError, downloadOperations, requestOperations } from '../lib/operations-client.ts';
import { requestStatusLabels } from '../lib/request-contracts.ts';
import { workStatusLabels } from '../lib/work-list.ts';
import { mandateStatusLabels, mandateTermLabels } from '../lib/mandate-contracts.ts';
import { dataReviewFreshnessLabels } from '../lib/data-review-contracts.ts';

const panelSource = readFileSync(new URL('../components/OperationsWorkspacePanel.tsx', import.meta.url), 'utf8');
const appSource = readFileSync(new URL('../components/CityApp.tsx', import.meta.url), 'utf8');
const portalSource = readFileSync(new URL('../components/OrganizationPortal.tsx', import.meta.url), 'utf8');
const WS = 'ws_' + 'd'.repeat(32), MID = 'review1-exact-membership', noop = () => {};
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }

/** Execute the exact JSX attribute that transports canonical parent state. */
function jsxValue(tag: string, attribute: string, source: string, environment: Record<string, unknown>): unknown {
  const file = ts.createSourceFile('ActualProps.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let expression: ts.Expression | undefined;
  function visit(node: ts.Node) {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(file) === tag) {
      for (const property of node.attributes.properties) if (ts.isJsxAttribute(property) && property.name.getText(file) === attribute && property.initializer && ts.isJsxExpression(property.initializer)) expression = property.initializer.expression;
    }
    ts.forEachChild(node, visit);
  }
  visit(file); assert.ok(expression, tag + '.' + attribute);
  return valueOf(expression.getText(file), environment);
}

function appHarness(route: OperationsRoute = {}, organizationId = 'org-a') {
  const state = { route, organizationId, active: true, canLeave: true, urls: [] as string[], changes: 0, mapRequest: { featureId: 'prior-map-object', nonce: 1 } as unknown };
  const window = { location: { hash: formatWorkspaceRoute({ page: 'organizations', workspaceId: WS, membershipId: MID, organizationId, operations: route }) }, history: { state: null, pushState(_state: unknown, _title: string, hash: string) { state.urls.push(hash); window.location.hash = hash; } } };
  function render() {
    const environment: Record<string, unknown> = Object.fromEntries(['setPage', 'setPendingRecordId', 'setDocumentId', 'setPublicationId', 'setGovernanceId', 'setRequestId', 'setMandateId', 'setRegulatoryId', 'setDataReviewId', 'setBankStatementId', 'setWorkCaseId', 'setEditor', 'setHouseEditor', 'setHouseOperation', 'setMobileNav', 'setError', 'setCalendarTarget', 'setOperationsRecordId', 'setOperationsNonce', 'setAccessOrganizationId'].map(name => [name, noop]));
    environment.canNavigate = () => state.canLeave;
    environment.writeInternalHash = (hash: string) => {
      if (window.location.hash !== hash) window.history.pushState(null, '', hash);
    };
    environment.setEngineeringReport = noop;
    environment.setAktauMapRequest = (value: unknown) => { state.mapRequest = value; };
    Object.assign(environment, { isContextCurrent: () => state.active, workspaceId: WS, activeWorkspaceId: WS, membershipId: MID, meta: { workspaceId: WS, membershipId: MID, isOwner: true }, portalOrganizationId: state.organizationId, portalOperationsRoute: state.route, accessOrganizationId: '', selectedId: '', page: 'organizations', calendarTarget: '', formatWorkspaceRoute, window, setPortalOperationsRoute: (next: OperationsRoute) => { state.route = next; state.changes++; }, setPortalOrganizationId: (next: string) => { state.organizationId = next; } });
    const change = actualCallback('changePortalOperationsRoute', appSource, environment), navigate = actualCallback('navigatePage', appSource, environment);
    environment.changePortalOperationsRoute = change;
    const fromCity = jsxValue('OrganizationPortal', 'operationsRoute', appSource, environment);
    const selectedOrganization = jsxValue('OrganizationPortal', 'initialOrganizationId', appSource, environment);
    const portalEnvironment = { operationsRoute: fromCity, localOperationsRoute: {}, organizationId: selectedOrganization };
    const nextRoute = jsxValue('OperationsWorkspacePanel', 'route', portalSource, portalEnvironment) as OperationsRoute;
    const nextOrganization = jsxValue('OperationsWorkspacePanel', 'organizationId', portalSource, portalEnvironment) as string;
    const href = valueOf(declaration('separateCabinetHref', appSource), environment) as string;
    return { change, navigate, route: nextRoute, organizationId: nextOrganization, href, onRouteChange: jsxValue('OrganizationPortal', 'onOperationsRouteChange', appSource, environment) as (route: OperationsRoute) => void };
  }
  return { state, render, window };
}

function panelHarness(transport: ReturnType<typeof createWorkspaceTransport>) {
  const icons = Object.fromEntries(['Building2', 'ChevronLeft', 'ChevronRight', 'Download', 'FileText', 'ListChecks', 'RefreshCw', 'Save', 'SlidersHorizontal'].map(name => [name, noop]));
  const constants = Object.fromEntries(['kindLabels', 'attentionLabels', 'responsibilityLabels', 'sectionTitles', 'emptyRoute'].map(name => [name, valueOf(declaration(name, panelSource), {})]));
  const sourceStatusLabels = valueOf(declaration('sourceStatusLabels', panelSource), { requestStatusLabels, mandateStatusLabels, dataReviewFreshnessLabels, workStatusLabels });
  const sourceStatusLabel = valueOf(declaration('sourceStatusLabel', panelSource), { sourceStatusLabels, mandateTermLabels });
  return hookComponent('OperationsWorkspacePanel', panelSource, '{reload,current,change,applyView,begin,editor,stored,periodDraft,periodError,periodChanged}', {
    useWorkspaceTransport: () => transport, useMemo: (callback: () => unknown) => callback(), operationsCriteria, operationsQuery, requestOperations, OperationsClientError, downloadOperations,
    saveCalendarDownload: noop, URL, URLSearchParams, AbortController, window: { setTimeout: () => 0, clearTimeout: noop, location: { hash: '', href: 'http://synthetic.invalid/' } }, Modal: noop, OperationsCommandForm: noop, BriefDetails: noop, sourceStatusLabel, ...icons, ...constants,
  }, 'section');
}
function panelProps(parent: ReturnType<ReturnType<typeof appHarness>['render']>) {
  return { state: { revision: 12 }, meta: { workspaceId: WS, membershipId: MID, membershipVersion: 1, isOwner: true, permissions: {} }, organizationId: parent.organizationId, route: parent.route, onRouteChange: parent.onRouteChange, isContextCurrent: () => true, onOpenEntity: noop };
}
function transportFixture(read?: (path: string) => Promise<Response>) {
  const sent: string[] = [];
  const transport = createWorkspaceTransport({ workspaceId: WS, membershipId: MID }, async path => {
    const request = String(path); sent.push(request);
    if (request.includes('/views')) return json({ revision: 12, items: [], defaultViewId: null });
    return read ? read(request) : json({ revision: 12, items: [], total: 0, nextCursor: null });
  });
  return { sent, transport };
}
function click(tree: unknown, label: string) {
  const button = elements(tree).find(node => node.type === 'button' && textOf(node) === label); assert.ok(button, label);
  if (!button.props.disabled) (button.props.onClick as () => void)();
  return button;
}
function dates(tree: unknown) { const found = elements(tree).filter(node => node.type === 'input' && node.props.type === 'date'); assert.equal(found.length, 2); return found; }
function editDate(tree: unknown, boundary: number, value: string) { (dates(tree)[boundary].props.onChange as (event: unknown) => void)({ target: { value } }); }
function canonical(parent: ReturnType<typeof appHarness>) {
  const rendered = parent.render();
  assert.deepEqual(parseWorkspaceRoute(rendered.href.slice(1))?.operations || {}, plain(parent.state.route));
  const url = parent.state.urls.at(-1) || parent.window.location.hash;
  assert.deepEqual(parseWorkspaceRoute(url)?.operations || {}, plain(parent.state.route));
  return rendered;
}

test('REVIEW1 C24-CLIENT-1 actual organization A→B→A clears saved filters/view/brief in parent, props, URL and wire', async () => {
  const route: OperationsRoute = { tab: 'briefs', houseId: 'house-a', viewId: 'view-a', briefId: 'brief-a', kind: 'incident', search: 'Прежний поиск А', from: '2026-12-01', to: '2026-12-03' };
  const app = appHarness(route), old = app.render(), pending = deferred<Response>(), wire = transportFixture(() => pending.promise), oldPanel = panelHarness(wire.transport);
  oldPanel.render(panelProps(old)); const oldRead = oldPanel.call('reload'); old.navigate('organizations', { organizationId: 'org-b' }); oldPanel.unmount();
  assert.equal(app.state.mapRequest, null);
  let next = canonical(app); assert.equal(next.organizationId, 'org-b'); assert.deepEqual(plain(next.route), {});
  const bWire = transportFixture(), bPanel = panelHarness(bWire.transport); bPanel.render(panelProps(next)); await bPanel.call('reload');
  const bRequest = new URL(bWire.sent.find(path => path.includes('/portfolio'))!, 'https://synthetic.invalid');
  assert.equal(bRequest.searchParams.get('organizationId'), 'org-b'); assert.equal(bRequest.searchParams.get('membershipId'), MID); assert.equal(bRequest.searchParams.get('workspaceId'), WS);
  for (const key of ['houseId', 'id', 'from', 'to', 'kind', 'search']) assert.equal(bRequest.searchParams.has(key), false, key);
  next.navigate('organizations', { organizationId: 'org-a' }); bPanel.unmount(); next = canonical(app); assert.equal(next.organizationId, 'org-a'); assert.deepEqual(plain(next.route), {});
  pending.resolve(json({ revision: 99, items: [], total: 0, nextCursor: null })); await oldRead;
  oldPanel.call('change', { houseId: 'late-house-a', briefId: 'late-brief' }); assert.deepEqual(plain(app.state.route), {});
  const direct = parseWorkspaceRoute(next.href.slice(1)); assert.equal(direct?.workspaceId, WS); assert.equal(direct?.membershipId, MID); assert.equal(direct?.organizationId, 'org-a'); assert.equal(direct?.operations, undefined);
});

test('REVIEW1 C24-CLIENT-1 same-organization navigation keeps explicit view and normal empty transition stays consistent', () => {
  const app = appHarness({ tab: 'queue', houseId: 'house-a', viewId: 'view-a', from: '2026-12-01', to: '2026-12-03' });
  app.render().navigate('organizations', { organizationId: 'org-a' }); assert.equal(canonical(app).route.viewId, 'view-a');
  const fresh = appHarness(); fresh.render().navigate('organizations', { organizationId: 'org-b' }); assert.deepEqual(plain(canonical(fresh).route), {});
  fresh.state.canLeave = false;
  const priorChanges = fresh.state.changes, priorUrl = fresh.window.location.hash;
  fresh.render().navigate('organizations', { organizationId: 'org-a' });
  fresh.render().change({ tab: 'queue', search: 'blocked' });
  assert.equal(fresh.state.organizationId, 'org-b');
  assert.equal(fresh.state.changes, priorChanges);
  assert.equal(fresh.window.location.hash, priorUrl);
  fresh.state.canLeave = true;
  fresh.state.active = false; const before = fresh.state.changes; fresh.render().navigate('organizations', { organizationId: 'org-a' }); assert.equal(fresh.state.organizationId, 'org-b'); assert.equal(fresh.state.changes, before);
});

test('REVIEW1 C24-CLIENT-1 explicit direct URL roundtrip and separate link keep exact restored source scope', () => {
  const route = { tab: 'briefs', houseId: 'house-b', viewId: 'view-b', briefId: 'brief-b', from: '2026-12-01', to: '2026-12-03' } as const;
  const url = formatWorkspaceRoute({ page: 'organizations', workspaceId: WS, membershipId: MID, organizationId: 'org-b', operations: route }), parsed = parseWorkspaceRoute(url); assert.ok(parsed);
  const app = appHarness(parsed.operations, parsed.organizationId); assert.equal(app.render().href, '/' + url); assert.deepEqual(plain(canonical(app).route), route);
});

for (const boundary of ['from', 'to'] as const) test('REVIEW1 C24-CLIENT-2 actual date ' + boundary + ' handler retains reversed intermediate draft, canonical URL/query/view and corrects both dates', async () => {
  const initial: OperationsRoute = { tab: 'queue', houseId: 'house-a', viewId: 'view-a', from: '2026-12-01', to: '2026-12-03' }, app = appHarness(initial), fixture = transportFixture(), panel = panelHarness(fixture.transport);
  let props = panelProps(app.render()), tree = panel.render(props);
  assert.doesNotThrow(() => editDate(tree, boundary === 'from' ? 0 : 1, boundary === 'from' ? '2026-12-04' : '2026-11-30'));
  tree = panel.render(props); assert.match(textOf(tree), /Начало периода позже окончания/); assert.equal(click(tree, 'Применить период').props.disabled, true);
  assert.deepEqual(plain(app.state.route), initial); canonical(app); await panel.call('reload');
  const wire = new URL(fixture.sent.find(path => path.includes('/queue'))!, 'https://synthetic.invalid'); assert.equal(wire.searchParams.get('from'), initial.from); assert.equal(wire.searchParams.get('to'), initial.to);
  click(tree, 'Сохранить вид'); tree = panel.render(props); const payload = (panel.capture.editor as { payload: { filters: { from: string; to: string } } }).payload;
  assert.equal(payload.filters.from, initial.from); assert.equal(payload.filters.to, initial.to);
  editDate(tree, boundary === 'from' ? 1 : 0, boundary === 'from' ? '2026-12-06' : '2026-11-29'); tree = panel.render(props); assert.equal(panel.capture.periodError, '');
  assert.doesNotThrow(() => click(tree, 'Применить период'));
  const next = canonical(app); assert.equal(next.route.from, boundary === 'from' ? '2026-12-04' : '2026-11-29'); assert.equal(next.route.to, boundary === 'from' ? '2026-12-06' : '2026-11-30');
  props = panelProps(next); panel.render(props); await panel.call('reload');
  const applied = new URL(fixture.sent.filter(path => path.includes('/queue')).at(-1)!, 'https://synthetic.invalid'); assert.equal(applied.searchParams.get('from'), next.route.from); assert.equal(applied.searchParams.get('to'), next.route.to);
  panel.unmount();
});

for (const boundary of ['from', 'to'] as const) test('REVIEW1 C24-CLIENT-2 clearing and reentering ' + boundary + ' stays local until valid application; invalid direct route cannot poison parent', () => {
  const app = appHarness({ tab: 'briefs', briefId: 'brief-a', from: '2026-12-01', to: '2026-12-03' }), panel = panelHarness(transportFixture().transport);
  let props = panelProps(app.render()), tree = panel.render(props);
  const field = boundary === 'from' ? 0 : 1, before = app.state.route[boundary], corrected = boundary === 'from' ? '2026-12-02' : '2026-12-04';
  editDate(tree, field, ''); tree = panel.render(props); assert.equal(app.state.route[boundary], before); canonical(app);
  click(tree, 'Применить период'); assert.equal(app.state.route[boundary], undefined); props = panelProps(canonical(app)); tree = panel.render(props); tree = panel.render(props);
  editDate(tree, field, '2026-02-30'); tree = panel.render(props); assert.match(textOf(tree), /существующие календарные даты/); assert.equal(click(tree, 'Применить период').props.disabled, true); assert.equal(app.state.route[boundary], undefined); canonical(app);
  editDate(tree, field, corrected); tree = panel.render(props); click(tree, 'Применить период'); assert.equal(canonical(app).route[boundary], corrected);
  const validRoute = plain(app.state.route), previousUrls = app.state.urls.length;
  assert.throws(() => app.render().change({ ...app.state.route, from: '2026-12-04', to: '2026-12-03' }), /Некорректный адрес/);
  assert.deepEqual(plain(app.state.route), validRoute); assert.equal(app.state.urls.length, previousUrls); canonical(app);
  const reversed = '#workspace/organizations?workspace=' + WS + '&membershipId=' + MID + '&organization=org-a&opsFrom=2026-12-04&opsTo=2026-12-03'; assert.equal(parseWorkspaceRoute(reversed), null);
  panel.unmount();
});

test('REVIEW1 C24-CLIENT-2 pending period cannot be applied by an unmounted form or after scope replacement', () => {
  const app = appHarness({ tab: 'queue', from: '2026-12-01', to: '2026-12-03' }), panel = panelHarness(transportFixture().transport), props = panelProps(app.render());
  let tree = panel.render(props); editDate(tree, 0, '2026-12-02'); tree = panel.render(props);
  const apply = elements(tree).find(node => node.type === 'button' && textOf(node) === 'Применить период')!.props.onClick as () => void;
  panel.unmount(); apply(); assert.equal(app.state.route.from, '2026-12-01'); canonical(app);
});
