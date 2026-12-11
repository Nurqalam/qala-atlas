import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspaceTransport, navigationMembershipId, rememberWorkspaceContext, restoreWorkspaceContext, workspaceApiUrl, workspaceContextKey } from '../lib/workspace-context.ts';
import { formatWorkspaceRoute, parseWorkspaceRoute, workspaceLandingRoute } from '../lib/workspace-route.ts';
import { formatAktauRoute, parseAktauRoute } from '../lib/house-passport-route.ts';
import { formatRecordRoute, parseRecordRoute } from '../lib/record-tree.ts';
import { acceptsWorkspaceRefresh } from '../lib/workspace-refresh.ts';

const workspaceId = 'ws_' + 'a'.repeat(32);
const a = { workspaceId, membershipId: 'member-a' }, b = { workspaceId, membershipId: 'member-b' };

test('record, cabinet, map and separate-window links retain one explicit representation', () => {
  const links = [formatWorkspaceRoute({ ...a, page: 'requests' }), formatRecordRoute('request-1', workspaceId, a.membershipId),
    formatAktauRoute({ ...a, view: 'house', featureId: 'building-9', location: { nodeId: 'passport' } })];
  for (const link of links) assert.equal(navigationMembershipId(link), a.membershipId);
  assert.equal(parseWorkspaceRoute(links[0])?.membershipId, a.membershipId);
  assert.equal(parseRecordRoute(links[1])?.membershipId, a.membershipId);
  assert.equal(parseAktauRoute(links[2])?.membershipId, a.membershipId);
  assert.equal(workspaceLandingRoute({ ...a, role: 'member', organizationId: 'organization-a' }).membershipId, a.membershipId);
});

test('ambiguous or malformed representation links do not resolve to a different context', () => {
  for (const suffix of ['membershipId=a&membershipId=b', 'membershipId=', 'membershipId=%3Cscript%3E']) {
    assert.equal(parseWorkspaceRoute('#workspace/requests?' + suffix), null);
    assert.equal(parseRecordRoute('#records?id=request-1&' + suffix), null);
    assert.equal(parseAktauRoute('#aktau/city?' + suffix), null);
    assert.equal(navigationMembershipId('#workspace/requests?' + suffix), '!invalid-membership-selector');
  }
});

test('an explicit conflicting native URL is rejected instead of being rewritten under another representation', () => {
  assert.throws(() => workspaceApiUrl('/api/documents/file-1?membershipId=member-b', a));
  assert.throws(() => workspaceApiUrl('/api/workspace?membershipId=member-a&membershipId=member-a', a));
});

test('native URLs cannot silently replace an explicit different or repeated workspace selector', () => {
  assert.throws(() => workspaceApiUrl('/api/documents/file-1?workspaceId=ws_' + 'b'.repeat(32), a));
  assert.throws(() => workspaceApiUrl('/api/documents/file-1?workspaceId=' + workspaceId + '&workspaceId=' + workspaceId, a));
  const matched = new URL(workspaceApiUrl('/api/documents/file-1?workspaceId=' + workspaceId, a), 'http://qala.test');
  assert.equal(matched.searchParams.get('workspaceId'), workspaceId);
  assert.equal(matched.searchParams.get('membershipId'), a.membershipId);
});

test('native document/image/PDF/export URLs carry context while preserving existing selectors', () => {
  for (const path of ['/api/documents/file-1?inline=1', '/api/export?format=json', '/api/reports?from=2026-01-01&to=2026-12-31', '/api/house-financial-report?period=2026&format=csv', '/api/records/entry-1?scope=subtree']) {
    const url = new URL(workspaceApiUrl(path, a), 'https://qala.example');
    assert.equal(url.searchParams.get('membershipId'), a.membershipId);
    assert.equal(url.searchParams.get('workspaceId'), workspaceId);
    for (const [key, value] of new URL(path, url.origin).searchParams) assert.equal(url.searchParams.get(key), value);
  }
});

test('two tab stores remember independent representations and never use global localStorage', () => {
  const tab = () => { const values = new Map<string, string>(); return { getItem: (key: string) => values.get(key) || null, setItem: (key: string, value: string) => { values.set(key, value); } }; };
  const first = tab(), second = tab();
  rememberWorkspaceContext(first, a); rememberWorkspaceContext(second, b);
  assert.equal(restoreWorkspaceContext(first, workspaceId), a.membershipId);
  assert.equal(restoreWorkspaceContext(second, workspaceId), b.membershipId);
  assert.notEqual(workspaceContextKey(a), workspaceContextKey(b));
});

test('captured upload/form transport keeps its original context across a later selection', async () => {
  const paths: string[] = []; const pending: Array<(response: Response) => void> = [];
  const fetcher = ((path: string | URL | Request) => { paths.push(String(path)); return new Promise<Response>(resolve => pending.push(resolve)); }) as typeof fetch;
  const selection = { ...a }, first = createWorkspaceTransport(selection, fetcher);
  const upload = first.fetch('/api/documents', { method: 'POST', body: new FormData() });
  selection.membershipId = b.membershipId;
  const second = createWorkspaceTransport(selection, fetcher), refresh = second.fetch('/api/workspace');
  pending[1](new Response('B')); pending[0](new Response('A'));
  assert.equal(await (await refresh).text(), 'B'); assert.equal(await (await upload).text(), 'A');
  assert.equal(new URL(paths[0], 'http://localhost').searchParams.get('membershipId'), a.membershipId);
  assert.equal(new URL(paths[1], 'http://localhost').searchParams.get('membershipId'), b.membershipId);
});

test('polling and late mutation projections cannot cross representations at equal revision', () => {
  const start = { ...a, revision: 7, generation: 2, mutationEpoch: 1, busy: false };
  assert.equal(acceptsWorkspaceRefresh(start, start, { ...a, revision: 7 }), true);
  assert.equal(acceptsWorkspaceRefresh(start, { ...start, ...b }, { ...a, revision: 7 }), false);
  assert.equal(acceptsWorkspaceRefresh(start, start, { ...b, revision: 7 }), false);
  assert.equal(acceptsWorkspaceRefresh(start, { ...start, generation: 4 }, { ...a, revision: 7 }), false);
});

test('revoked context clears a bound projection immediately while an ordinary forbidden action keeps it', async () => {
  const denied: string[] = [];
  const fetcher = (async (path: string | URL | Request) => new Response(JSON.stringify({ code: new URL(String(path), 'http://qala.test').pathname === '/api/workspace' ? 'MEMBERSHIP_ACCESS' : 'SCOPE', error: 'Выберите действующий доступ' }), { status: 403 })) as typeof fetch;
  const transport = createWorkspaceTransport(a, fetcher, message => denied.push(message));
  const action = await transport.fetch('/api/documents'); assert.equal(action.status, 403); assert.deepEqual(denied, []);
  const context = await transport.fetch('/api/workspace'); assert.equal(context.status, 403); assert.deepEqual(denied, ['Выберите действующий доступ']);
  assert.deepEqual(await context.json(), { code: 'MEMBERSHIP_ACCESS', error: 'Выберите действующий доступ' }, 'The caller can still read its original response');
});
