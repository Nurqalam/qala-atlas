import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../lib/api-error.ts';
import { inspectWorkspaceAccess } from '../lib/access-inspection-service.ts';
import { acceptInvitation, createInvitation, findMembership, revokeAccess } from '../lib/membership-store.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';
import { createSeedState } from '../lib/seed.ts';
import { SqliteD1 } from './sqlite-d1.ts';

const NOW = '2026-12-01T08:00:00.000Z';
const WORKSPACE = 'ws_' + 'a'.repeat(32);
const OTHER = 'ws_' + 'b'.repeat(32);
const owner: WorkspaceSession = { principalId: 'owner-a', email: 'owner@qala.test', actor: 'Owner', workspaceId: WORKSPACE, ownerId: 'owner-a', isOwner: true, membership: null };
const failure = (status: number) => (error: unknown) => error instanceof ApiError && error.status === status;

function setup(context: TestContext) {
  const db = new SqliteD1(); context.after(() => db.close());
  const insert = db.sqlite.prepare('INSERT INTO workspaces (id,owner_id,name,initialized,created_at) VALUES (?,?,?,1,?)');
  insert.run(WORKSPACE, owner.ownerId, 'A', NOW);
  insert.run(OTHER, 'owner-b', 'B', NOW);
  return { db, state: createSeedState() };
}
const grant = { role: 'manager' as const, organizationId: 'org-manager', entityIds: ['building-18'], modules: ['overview', 'finance', 'works', 'documents'] as const, validTo: null };
const section = (result: Awaited<ReturnType<typeof inspectWorkspaceAccess>>, id: string) => result.selected!.sections.find(item => item.section === id)!;

test('owner inspection follows SQLite membership acceptance, organizational narrowing and revocation without modifying records', async context => {
  const { db, state } = setup(context);
  const created = await createInvitation(db, WORKSPACE, owner.ownerId, state, { ...grant, email: 'staff@qala.test', modules: [...grant.modules] }, NOW);
  await acceptInvitation(db, created.token, 'staff-principal', 'staff@qala.test', NOW);
  const member = (await findMembership(db, WORKSPACE, 'staff-principal', NOW))!;
  const request = { subject: { kind: 'member', id: member.id }, entityId: 'building-18' };
  const before = db.sqlite.prepare('SELECT * FROM workspace_members WHERE id=?').get(member.id);
  const originalState = JSON.stringify(state);
  const first = await inspectWorkspaceAccess(db, state, owner, request, NOW);
  assert.equal(first.subject.version, 1);
  assert.equal(section(first, 'finance').read.allowed, true);
  assert.deepEqual(db.sqlite.prepare('SELECT * FROM workspace_members WHERE id=?').get(member.id), before);
  assert.equal(JSON.stringify(state), originalState);

  state.organizationAssignments = [{ id: 'assignment-a', organizationId: 'org-manager', entityIds: ['building-18'], modules: ['overview', 'works', 'documents'], validFrom: '2026-01-01T00:00:00.000Z', validTo: null, source: 'Integration fixture', revokedAt: null, version: 2, updatedAt: NOW, createdBy: 'Owner', updatedBy: 'Owner' }];
  state.revision += 1;
  const narrowed = await inspectWorkspaceAccess(db, state, owner, request, NOW);
  assert.equal(section(narrowed, 'finance').read.allowed, false);
  assert.match(section(narrowed, 'finance').read.reasons.join(' '), /закреплен/);
  assert.equal(section(narrowed, 'works').read.allowed, true);
  assert.equal(narrowed.configured.modules.includes('finance'), true);
  assert.equal(narrowed.effective.modules.includes('finance'), false);
  assert.equal(narrowed.assignment?.version, 2);
  assert.equal(narrowed.workspaceRevision, state.revision);
  assert.deepEqual(db.sqlite.prepare('SELECT * FROM workspace_members WHERE id=?').get(member.id), before);

  await revokeAccess(db, WORKSPACE, owner.ownerId, 'member', member.id, NOW, member.version);
  const revoked = await inspectWorkspaceAccess(db, state, owner, request, NOW);
  assert.equal(revoked.subject.version, 2);
  assert.equal(revoked.effective.readableEntityCount, 0);
  assert.equal(revoked.subject.status, 'inactive');
});

test('inspection service enforces owner authority before inspecting a supplied subject', async context => {
  const { db, state } = setup(context);
  const caller = { ...owner, isOwner: false, principalId: 'staff-principal', membership: null };
  await assert.rejects(inspectWorkspaceAccess(db, state, caller, { subject: { kind: 'member', id: 'missing' }, entityId: 'building-18' }, NOW), failure(403));
  await assert.rejects(inspectWorkspaceAccess(db, state, caller, { subject: { kind: 'draft', grant: { ...grant, modules: [...grant.modules] } }, entityId: 'building-18' }, NOW), failure(403));
});

test('owner of another workspace cannot inspect an invitation or membership by known ID', async context => {
  const { db, state } = setup(context);
  const created = await createInvitation(db, WORKSPACE, owner.ownerId, state, { ...grant, email: 'staff@qala.test', modules: [...grant.modules] }, NOW);
  const otherOwner = { ...owner, principalId: 'owner-b', ownerId: 'owner-b', workspaceId: OTHER };
  await assert.rejects(inspectWorkspaceAccess(db, state, otherOwner, { subject: { kind: 'invitation', id: created.invitation.id }, entityId: 'building-18' }, NOW), failure(404));
  await acceptInvitation(db, created.token, 'staff-principal', 'staff@qala.test', NOW);
  const member = (await findMembership(db, WORKSPACE, 'staff-principal', NOW))!;
  await assert.rejects(inspectWorkspaceAccess(db, state, otherOwner, { subject: { kind: 'member', id: member.id }, entityId: 'building-18' }, NOW), failure(404));
});

test('pending invitation forecast stops after acceptance and inspection DTO excludes credentials, principal IDs and file keys', async context => {
  const { db, state } = setup(context);
  state.documents[0].fileKey = 'private-file-key-sentinel';
  const created = await createInvitation(db, WORKSPACE, owner.ownerId, state, { ...grant, email: 'staff@qala.test', modules: [...grant.modules] }, NOW);
  const request = { subject: { kind: 'invitation', id: created.invitation.id }, entityId: 'building-18' };
  const pending = await inspectWorkspaceAccess(db, state, owner, request, NOW);
  assert.ok(pending.effective.readableEntityCount > 0);
  await acceptInvitation(db, created.token, 'private-principal-sentinel', 'staff@qala.test', NOW);
  const accepted = await inspectWorkspaceAccess(db, state, owner, request, NOW);
  assert.equal(accepted.effective.readableEntityCount, 0);
  assert.match(accepted.subject.notes.join(' '), /уже принято/);
  const member = (await findMembership(db, WORKSPACE, 'private-principal-sentinel', NOW))!;
  const active = await inspectWorkspaceAccess(db, state, owner, { subject: { kind: 'member', id: member.id }, entityId: 'building-18' }, NOW);
  const serialized = JSON.stringify([pending, accepted, active]);
  for (const secret of [created.token, 'private-principal-sentinel', 'private-file-key-sentinel', 'token_hash', 'claim_token', 'fileKey', 'principalId']) assert.equal(serialized.includes(secret), false, secret);
});

test('draft inspection makes no invitation, membership or workspace write and rejects posted membership replacement', async context => {
  const { db, state } = setup(context);
  const original = JSON.stringify(state);
  const result = await inspectWorkspaceAccess(db, state, owner, { subject: { kind: 'draft', grant: { ...grant, modules: [...grant.modules] } }, entityId: 'building-18' }, NOW);
  assert.equal(result.subject.kind, 'draft');
  assert.equal(result.subject.version, null);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM workspace_members').get()!.n, 0);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM workspace_invitations').get()!.n, 0);
  assert.equal(JSON.stringify(state), original);
  await assert.rejects(inspectWorkspaceAccess(db, state, owner, { subject: { kind: 'member', id: 'some-member', grant }, entityId: 'building-18' }, NOW), failure(422));
});
