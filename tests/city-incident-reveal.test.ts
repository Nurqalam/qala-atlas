import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import { applyIncidentCommand, incidentFingerprint, incidentInbox, incidentPermissions, projectIncident } from '../lib/city-incidents.ts';
import { createWorkspaceTransport } from '../lib/workspace-context.ts';
import { cityQuery, type CityRoute } from '../lib/city-route.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';
import type { IncidentInput } from '../lib/city-incident-contracts.ts';
import { actualCallback, declaration, elements, hookComponent, incidentSource, valueOf } from './city-review1-component-harness.ts';

const NOW = '2026-12-03T08:00:00.000Z', WS = 'ws_' + 'f'.repeat(32);
const OWNER: WorkspaceSession = { workspaceId: WS, principalId: 'reveal-owner', ownerId: 'reveal-owner', isOwner: true, membership: null, email: 'reveal-owner@test.invalid', actor: 'Synthetic owner' };
const INPUT: IncidentInput = { organizationId: 'org-manager', entityId: 'building-18', affectedEntityIds: ['building-19'], category: 'Synthetic', priority: 'normal', title: 'Synthetic leak', description: 'Synthetic incident for the reveal test.', discoveredAt: NOW, dueDate: null, source: 'Synthetic source', documentIds: [] } as unknown as IncidentInput;
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });

async function fixture() {
  let state = createSeedState();
  const command = { action: 'register' as const, key: crypto.randomUUID(), revision: state.revision, input: INPUT };
  state = applyIncidentCommand(state, OWNER, command, await incidentFingerprint(command), [], NOW).state;
  const record = state.cityIncidents![0];
  const transport = createWorkspaceTransport({ workspaceId: WS }, async path => {
    const query = new URL(String(path), 'http://local.invalid').searchParams, selected = query.get('id') === record.id ? projectIncident(state, OWNER, record, NOW) : null;
    return json({ revision: state.revision, date: '2026-12-03', generatedAt: NOW, scope: 'Synthetic scope', items: [projectIncident(state, OWNER, record, NOW)], selected,
      page: { limit: 25, total: 1, nextCursor: null }, permissions: { [record.id]: incidentPermissions(state, OWNER, record, NOW) },
      options: { entityIds: [], organizationIds: [], participants: [], templates: [] }, inbox: incidentInbox(state, OWNER, NOW, {}) });
  });
  const icons = Object.fromEntries(['AlertTriangle', 'Check', 'ChevronLeft', 'ChevronRight', 'ExternalLink', 'Download', 'History', 'Plus', 'RefreshCw'].map(name => [name, () => null]));
  const scrolled: string[] = [];
  const panel = hookComponent('CityIncidentsPanel', incidentSource, '{reload,selected}', {
    cityQuery, URLSearchParams, AbortController, Set, window: { setTimeout: () => 0, clearTimeout: () => {}, innerHeight: 1000 }, ...icons,
    actionLabels: valueOf(declaration('actionLabels', incidentSource), {}), at: actualCallback('at', incidentSource, { Date, Intl }), workLabel: {}, Modal: () => null, IncidentForm: () => null,
  }, 'div');
  let route: CityRoute = { tab: 'incidents', incidentId: record.id };
  const props = () => ({ workspace: state, meta: { isOwner: true, role: 'owner' }, route, onRouteChange: (next: CityRoute) => { route = next; },
    client: { transport, current: () => true, onScopeDenied: () => assert.fail('No access error expected') }, current: () => true,
    onOpenRecord: () => {}, onOpenWork: () => {}, onOpenDocument: () => {}, onChanged: () => {} });
  async function load() { panel.render(props()); await panel.call('reload'); return panel.render(props()); }
  /** Attach a fake DOM node to the actual card's ref, as React does on commit. */
  function attach(tree: unknown, top: number) {
    const card = elements(tree).find(element => element.type === 'article' && element.props.className === 'city-incident-detail');
    assert.ok(card, 'The incident card is rendered');
    const ref = card.props.ref as { current: unknown };
    ref.current = { getBoundingClientRect: () => ({ top }), scrollIntoView: () => scrolled.push(String(top)) };
    return ref;
  }
  return { load, attach, scrolled, recordId: record.id, setRoute: (next: CityRoute) => { route = next; } };
}

test('an incident opened below the map scrolls its card into view once', async () => {
  const h = await fixture();
  h.attach(await h.load(), 2055);
  await h.load();
  assert.deepEqual(h.scrolled, ['2055'], 'The card far below the viewport is brought into view');
  await h.load();
  assert.deepEqual(h.scrolled, ['2055'], 'A later refresh of the same incident does not pull the page back');
});

test('a card already in view is not scrolled, and reopening an incident reveals it again', async () => {
  const h = await fixture();
  const ref = h.attach(await h.load(), 120);
  await h.load();
  assert.deepEqual(h.scrolled, [], 'A visible card stays where it is');
  h.setRoute({ tab: 'incidents' });
  await h.load();
  ref.current = null; // React clears the ref when the closed card unmounts.
  h.setRoute({ tab: 'incidents', incidentId: h.recordId });
  h.attach(await h.load(), 1800);
  await h.load();
  assert.deepEqual(h.scrolled, ['1800']);
});
