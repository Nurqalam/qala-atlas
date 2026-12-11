import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { workspaceWriteGuard } from '../lib/workspace-write-guard.ts';
import { createSeedState } from '../lib/seed.ts';
import type { OrganizationAssignment } from '../lib/contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';

const NOW = '2026-11-30T07:00:00.000Z';
const WORKSPACE = 'ws_' + 'a'.repeat(32);
const session: WorkspaceSession = { principalId: 'person', email: 'person@example.test', actor: 'Staff', workspaceId: WORKSPACE, ownerId: 'owner', isOwner: false, membership: { id: 'member', workspaceId: WORKSPACE, principalId: 'person', email: 'person@example.test', organizationId: 'org-manager', role: 'manager', entityIds: ['building-18'], modules: ['overview', 'utilities'], validFrom: '2020-01-01T00:00:00.000Z', validTo: null, revokedAt: null, version: 3, createdBy: 'owner' } };
const assignment: OrganizationAssignment = { id: 'assignment', organizationId: 'org-manager', entityIds: ['building-18'], modules: ['overview', 'utilities'], validFrom: '2026-11-29T12:00:00+05:00', validTo: '2026-12-01T12:00:00+05:00', source: 'Approved mandate', revokedAt: null, version: 2, updatedAt: NOW, createdBy: 'owner', updatedBy: 'owner' };

function setup(scope: OrganizationAssignment | null = assignment) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE workspaces(id TEXT PRIMARY KEY, owner_id TEXT, revision INTEGER); CREATE TABLE workspace_members(id TEXT, workspace_id TEXT, principal_id TEXT, version INTEGER, revoked_at TEXT, valid_from TEXT, valid_to TEXT); CREATE TABLE module_records(workspace_id TEXT, collection TEXT, id TEXT, payload TEXT);');
  db.prepare('INSERT INTO workspaces VALUES (?,?,?)').run(WORKSPACE, 'owner', 9);
  db.prepare('INSERT INTO workspace_members VALUES (?,?,?,?,?,?,?)').run('member', WORKSPACE, 'person', 3, null, '2020-01-01T00:00:00.000Z', null);
  if (scope) db.prepare('INSERT INTO module_records VALUES (?,?,?,?)').run(WORKSPACE, 'organizationAssignments', scope.id, JSON.stringify(scope));
  const state = createSeedState();
  if (scope) state.organizationAssignments = [structuredClone(scope)];
  function update(now = NOW, user = session) {
    const guard = workspaceWriteGuard(state, WORKSPACE, user, now);
    return Number(db.prepare('UPDATE workspaces SET revision=10 WHERE id=? AND owner_id=? AND revision=9' + guard.sql).run(WORKSPACE, 'owner', ...guard.values as Array<string | number | null>).changes);
  }
  return { db, state, update };
}

test('production SQL authorizes an active membership and exact organization assignment once', () => {
  const { db, update } = setup();
  try {
    assert.equal(update(), 1);
    assert.equal(update(), 0, 'workspace CAS must reject a repeated stale write');
    assert.equal(db.prepare('SELECT revision FROM workspaces').get()?.revision, 10);
  } finally { db.close(); }
});

test('production SQL rechecks assignment revocation, version and organization binding', () => {
  for (const patch of [{ revokedAt: NOW }, { version: 3 }, { organizationId: 'another-organization' }]) {
    const { db, update } = setup();
    try {
      db.prepare('UPDATE module_records SET payload=?').run(JSON.stringify({ ...assignment, ...patch }));
      assert.equal(update(), 0, JSON.stringify(patch));
      assert.equal(db.prepare('SELECT revision FROM workspaces').get()?.revision, 9);
    } finally { db.close(); }
  }
});

test('production SQL respects offset dates and excludes the exact assignment expiration instant', () => {
  for (const [now, expected] of [['2026-11-29T06:59:59.999Z', 0], ['2026-11-29T07:00:00.000Z', 1], ['2026-12-01T06:59:59.999Z', 1], ['2026-12-01T07:00:00.000Z', 0]] as const) {
    const { db, update } = setup();
    try { assert.equal(update(now), expected, now); } finally { db.close(); }
  }
});

test('production SQL rejects changed membership independently of an unchanged organization assignment', () => {
  for (const sql of ["UPDATE workspace_members SET version=4", "UPDATE workspace_members SET revoked_at='2026-11-30T07:00:00.000Z'", "UPDATE workspace_members SET principal_id='other'", "UPDATE workspace_members SET valid_to='2026-11-30T07:00:00.000Z'"]) {
    const { db, update } = setup();
    try { db.exec(sql); assert.equal(update(), 0); } finally { db.close(); }
  }
});

test('legacy members retain their membership guard and owner writes do not depend on a membership', () => {
  const legacy = setup(null);
  try { assert.equal(legacy.update(), 1); } finally { legacy.db.close(); }
  const owned = setup();
  try {
    owned.db.exec('DELETE FROM workspace_members');
    assert.equal(owned.update(NOW, { ...session, principalId: 'owner', isOwner: true, membership: null }), 1);
  } finally { owned.db.close(); }
});
