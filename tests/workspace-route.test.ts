import test from 'node:test';
import assert from 'node:assert/strict';
import { formatWorkspaceRoute, parseWorkspaceRoute, resolveOperationRecordTarget, workspacePages } from '../lib/workspace-route.ts';
import { createSeedState } from '../lib/seed.ts';
import { buildHouseFinancialReport } from '../lib/house-financial-report.ts';
import { filterWorkspace } from '../lib/workspace-policy.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';

const workspaceId = 'ws_' + 'a'.repeat(32);

test('workspace navigation restores the selected page, workspace and object', () => {
  for (const page of workspacePages) {
    const route = { page, workspaceId, objectId: 'asset/лифт-2' };
    assert.deepEqual(parseWorkspaceRoute(formatWorkspaceRoute(route)), route);
  }
  assert.deepEqual(parseWorkspaceRoute('#workspace/my-work'), { page: 'my-work' });
});

test('home previews keep the selected layout in the workspace link', () => {
  for (const homeLayout of ['map', 'summary', 'queue'] as const) {
    const route = { page: 'home-preview', workspaceId, homeLayout } as const;
    assert.deepEqual(parseWorkspaceRoute(formatWorkspaceRoute(route)), route);
  }
  assert.equal(parseWorkspaceRoute('#workspace/home-preview?layout=other'), null);
  assert.equal(parseWorkspaceRoute('#workspace/works?layout=map'), null);
});

test('organization context stays attached to access and organization pages only', () => {
  for (const page of ['organizations', 'access'] as const) {
    const route = { page, workspaceId, organizationId: 'org-b' };
    assert.deepEqual(parseWorkspaceRoute(formatWorkspaceRoute(route)), route);
  }
  assert.equal(formatWorkspaceRoute({ page: 'works', organizationId: 'org-b' }), '#workspace/works');
});

test('ambiguous, malformed and external navigation values never select a workspace', () => {
  for (const hash of ['#records?id=a', '#aktau/city', '#workspace/unknown', '#workspace/my-work?workspace=ws_bad', '#workspace/my-work?object=a&object=b', '#workspace/my-work?organization=a', '#workspace/access?organization=', '#workspace/works?redirect=https://example.org', '#workspace/access?organization=%3Cscript%3E', '#workspace/works?object=' + 'x'.repeat(257)]) {
    assert.equal(parseWorkspaceRoute(hash), null, hash);
  }
});

test('every ledger and tariff link emitted by a house report opens the exact operational record', () => {
  const state = createSeedState();
  const report = buildHouseFinancialReport(state, { houseId: 'building-18', workspaceId, periodKind: 'year', period: '2026', generatedAt: '2027-01-01T08:00:00Z', isOwner: true });
  assert.ok(report.entries.length > 0); assert.ok(report.tariffs.length > 0);
  for (const record of report.entries) assert.deepEqual(resolveOperationRecordTarget(state, record.id), { tab: 'ledger', entityId: record.entityId, recordId: record.id });
  for (const record of report.tariffs) assert.deepEqual(resolveOperationRecordTarget(state, record.id), { tab: 'tariffs', entityId: record.entityId, recordId: record.id });
  assert.equal(resolveOperationRecordTarget(state, 'missing'), null);
  assert.equal(resolveOperationRecordTarget(state, 'building-18'), null);
});

test('operation navigation never recovers records removed by the server access projection', () => {
  const state = createSeedState();
  const user: WorkspaceSession = { principalId: 'reader', email: 'reader@example.test', actor: 'reader', workspaceId, ownerId: 'owner', isOwner: false,
    membership: { id: 'm', workspaceId, principalId: 'reader', email: 'reader@example.test', organizationId: null, role: 'manager', entityIds: ['building-18'], modules: ['finance'], validFrom: '2020-01-01T00:00:00Z', validTo: null, revokedAt: null, version: 1, createdBy: 'owner' } };
  const projected = filterWorkspace(state, user);
  assert.ok(resolveOperationRecordTarget(projected, 'fin-1'));
  assert.equal(resolveOperationRecordTarget(projected, 'tariff-water'), null);
  const orphaned = { ...state, entities: state.entities.filter(entity => entity.id !== 'building-18') };
  assert.equal(resolveOperationRecordTarget(orphaned, 'fin-1'), null);
});
