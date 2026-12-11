import test from 'node:test';
import assert from 'node:assert/strict';
import { formatAktauRoute, normalizeHousePassportLocation } from '../lib/house-passport-route.ts';
import { formatRecordRoute } from '../lib/record-tree.ts';
import { formatWorkspaceRoute, navigationWorkspaceId, parseWorkspaceRoute, workspaceLandingRoute } from '../lib/workspace-route.ts';

const shared = 'ws_' + 'b'.repeat(32);

test('a chairman enters the assigned organization in the shared workspace', () => {
  const route = workspaceLandingRoute({ workspaceId: shared, organizationId: 'org-tsj', isOwner: false, role: 'member' });
  assert.deepEqual(route, { page: 'organizations', workspaceId: shared, organizationId: 'org-tsj' });
  assert.deepEqual(parseWorkspaceRoute(formatWorkspaceRoute(route)), route);
  assert.equal(navigationWorkspaceId(formatWorkspaceRoute(route)), shared);
});

test('viewers and individuals get a usable landing without requiring work assignments', () => {
  assert.equal(workspaceLandingRoute({ workspaceId: shared, organizationId: 'org-tsj', role: 'viewer' }).page, 'organizations');
  assert.deepEqual(workspaceLandingRoute({ workspaceId: shared, organizationId: null, role: 'member' }), { page: 'registry', workspaceId: shared });
  assert.deepEqual(workspaceLandingRoute({ workspaceId: shared, organizationId: 'org-tsj', isOwner: true, role: 'owner' }), { page: 'my-work', workspaceId: shared });
});

test('all explicit navigation links recover their own workspace without global account memory', () => {
  const other = 'ws_' + 'c'.repeat(32);
  const links = [
    formatWorkspaceRoute({ page: 'documents', workspaceId: shared, objectId: 'house-22' }),
    formatRecordRoute('document-22', shared),
    formatAktauRoute({ view: 'house', featureId: 'house-22', workspaceId: other, location: { nodeId: 'networks.water', recordId: 'pipe-22', recordTab: 'documents' } }),
    formatAktauRoute({ view: 'city', featureId: 'house-22', workspaceId: shared, location: normalizeHousePassportLocation() }),
  ];
  assert.deepEqual(links.map(navigationWorkspaceId), [shared, shared, other, shared]);
  assert.equal(parseWorkspaceRoute(links[0])?.page, 'documents');
  assert.equal(navigationWorkspaceId(''), '');
  assert.equal(navigationWorkspaceId('#invite=' + 'a'.repeat(64)), '');
  assert.equal(navigationWorkspaceId('#workspace/documents?workspace=invalid'), '');
  assert.equal(navigationWorkspaceId('#aktau/city?workspace=invalid'), '');
});
