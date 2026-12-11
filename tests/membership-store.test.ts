import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../lib/api-error.ts';
import { acceptInvitation, createInvitation, findMembership, hashInvitationToken, listAccess, normalizeEmail, revokeAccess, validateInvitation, type SqlDatabase } from '../lib/membership-store.ts';
import type { InviteInput } from '../lib/membership-contracts.ts';
import { createSeedState } from '../lib/seed.ts';
import { SqliteD1 } from './sqlite-d1.ts';

const NOW = '2026-11-26T14:00:00.000Z';
const LATER = '2026-11-26T15:00:00.000Z';
const WORKSPACE = 'ws_' + 'a'.repeat(32);
const OTHER_WORKSPACE = 'ws_' + 'b'.repeat(32);
const OWNER = 'owner-principal';
const MEMBER = 'member-principal';
const EMAIL = 'member@example.test';

function database(context: TestContext): SqliteD1 {
  const db = new SqliteD1(); context.after(() => db.close());
  const insert = db.sqlite.prepare('INSERT INTO workspaces (id,owner_id,name,initialized,created_at) VALUES (?,?,?,1,?)');
  insert.run(WORKSPACE, OWNER, 'Workspace A', NOW);
  insert.run(OTHER_WORKSPACE, 'other-owner', 'Workspace B', NOW);
  return db;
}

function input(patch: Partial<InviteInput> = {}): InviteInput {
  return { email: EMAIL, organizationId: 'org-manager', role: 'manager', entityIds: ['building-18'], modules: ['overview', 'technical', 'works', 'documents'], validTo: null, ...patch };
}

function invite(db: SqlDatabase, patch: Partial<InviteInput> = {}, now = NOW) {
  return createInvitation(db, WORKSPACE, OWNER, createSeedState(), input(patch), now);
}

function isApiError(status: number, code?: string): (error: unknown) => boolean {
  return error => error instanceof ApiError && error.status === status && (code === undefined || error.code === code);
}

function invitationRow(db: SqliteD1, id: string) {
  return db.sqlite.prepare('SELECT * FROM workspace_invitations WHERE id=?').get(id)!;
}

test('invitation validation normalizes a verified email and rejects malformed scope, role, fields and dates', () => {
  const state = createSeedState();
  assert.equal(normalizeEmail(' MEMBER@EXAMPLE.TEST '), EMAIL);
  assert.deepEqual(validateInvitation(state, input({ email: ' MEMBER@EXAMPLE.TEST ', validTo: '2026-12-01T00:00:00Z' }), NOW), input({ validTo: '2026-12-01T00:00:00.000Z' }));
  for (const email of ['', 'member', '@example.test', 'a@b@example.test', 'a b@example.test', 'member@', 'a'.repeat(255) + '@example.test']) {
    assert.throws(() => normalizeEmail(email), isApiError(422, 'EMAIL'), email);
  }
  const invalid: unknown[] = [
    null, [], { ...input(), unauthorized: true },
    input({ entityIds: [] }), input({ entityIds: ['missing'] }), input({ entityIds: ['building-18', 'building-18'] }),
    input({ modules: [] }), input({ modules: ['overview', 'overview'] }), input({ modules: ['technical'] }),
    input({ role: 'lift', modules: ['overview', 'finance'] }), input({ role: 'public', modules: ['overview', 'documents'] }),
    input({ organizationId: 'building-18' }), input({ organizationId: 'missing' }),
    { ...input(), role: '__proto__' }, { ...input(), role: 'toString' },
    ...['2026-11-26T14:00:00.000Z', '2026-01-01T00:00:00.000Z', '2099-02-30T12:00:00.000Z', '2099-01-01T24:00:00.000Z', '2099-01-01', '2099-01-01T00:00:00+05:00', 'not a date'].map(validTo => input({ validTo })),
  ];
  for (const candidate of invalid) assert.throws(() => validateInvitation(state, candidate as InviteInput, NOW), isApiError(422), JSON.stringify(candidate));
  assert.equal(validateInvitation(state, input({ organizationId: null }), NOW).organizationId, null);
  assert.deepEqual(validateInvitation(state, input({ role: 'lift', modules: ['overview', 'utilities', 'works'] }), NOW).modules, ['overview', 'utilities', 'works']);
});

test('tokens are random secrets returned once; SQLite and access lists contain only hashed tokens or metadata', async context => {
  const db = database(context); const first = await invite(db); const second = await invite(db);
  assert.match(first.token, /^[a-f0-9]{64}$/); assert.notEqual(first.token, second.token);
  const row = invitationRow(db, first.invitation.id);
  assert.equal(row.token_hash, await hashInvitationToken(first.token));
  assert.notEqual(row.token_hash, first.token);
  assert.equal(JSON.stringify(row).includes(first.token), false);
  assert.equal(first.invitation.expiresAt, '2026-12-03T14:00:00.000Z');
  const access = await listAccess(db, WORKSPACE);
  assert.equal(access.invitations.length, 2);
  assert.deepEqual(access.members, []);
  assert.equal(JSON.stringify(access).includes(first.token), false);
  assert.equal(JSON.stringify(access).includes(String(row.token_hash)), false);
  assert.equal(JSON.stringify(access).includes('claim_token'), false);
  assert.equal((await listAccess(db, OTHER_WORKSPACE)).invitations.length, 0);
});

test('acceptance binds to authenticated email and principal, consumes the invitation once and rejects replay', async context => {
  const db = database(context); const created = await invite(db);
  await assert.rejects(acceptInvitation(db, created.token, 'attacker', 'attacker@example.test', NOW), isApiError(403, 'INVITATION'));
  assert.equal(invitationRow(db, created.invitation.id).accepted_at, null);
  assert.equal(await findMembership(db, WORKSPACE, 'attacker', NOW), null);
  const accepted = await acceptInvitation(db, created.token, MEMBER, ' MEMBER@EXAMPLE.TEST ', NOW);
  assert.equal(accepted.workspaceId, WORKSPACE);
  const membership = await findMembership(db, WORKSPACE, MEMBER, NOW);
  assert.ok(membership);
  assert.equal(accepted.membershipId, membership.id);
  assert.equal(membership.principalId, MEMBER); assert.equal(membership.email, EMAIL);
  assert.equal(membership.workspaceId, WORKSPACE); assert.equal(membership.role, 'manager');
  assert.deepEqual(membership.entityIds, ['building-18']); assert.deepEqual(membership.modules, input().modules);
  assert.equal(membership.organizationId, 'org-manager'); assert.equal(membership.version, 1);
  assert.equal(membership.createdBy, OWNER);
  assert.equal(await findMembership(db, OTHER_WORKSPACE, MEMBER, NOW), null);
  assert.equal(await findMembership(db, WORKSPACE, 'another-principal', NOW), null);
  const row = invitationRow(db, created.invitation.id);
  assert.equal(row.accepted_at, NOW); assert.equal(row.accepted_by, MEMBER); assert.ok(row.claim_token);
  await assert.rejects(acceptInvitation(db, created.token, MEMBER, EMAIL, LATER), isApiError(403, 'INVITATION'));
  await assert.rejects(acceptInvitation(db, created.token, 'another-principal', EMAIL, LATER), isApiError(403, 'INVITATION'));
  assert.equal((await listAccess(db, WORKSPACE)).members.length, 1);
  assert.equal((await listAccess(db, WORKSPACE)).invitations[0].acceptedAt, NOW);
});

test('malformed, unissued and expired invitation tokens cannot create a membership', async context => {
  const db = database(context);
  for (const token of ['', 'a'.repeat(63), 'A'.repeat(64), 'g'.repeat(64)]) await assert.rejects(acceptInvitation(db, token, MEMBER, EMAIL, NOW), isApiError(404, 'INVITATION'));
  await assert.rejects(acceptInvitation(db, 'a'.repeat(64), MEMBER, EMAIL, NOW), isApiError(403, 'INVITATION'));
  const created = await invite(db);
  await assert.rejects(acceptInvitation(db, created.token, MEMBER, EMAIL, created.invitation.expiresAt), isApiError(403, 'INVITATION'));
  assert.equal(invitationRow(db, created.invitation.id).accepted_at, null);
  assert.equal((await listAccess(db, WORKSPACE)).members.length, 0);
});

test('membership expiry caps invitation lifetime and validity boundaries are exclusive at the end', async context => {
  const db = database(context); const validTo = '2026-11-27T00:00:00.000Z';
  const created = await invite(db, { validTo });
  assert.equal(created.invitation.expiresAt, validTo);
  await acceptInvitation(db, created.token, MEMBER, EMAIL, NOW);
  assert.ok(await findMembership(db, WORKSPACE, MEMBER, '2026-11-26T23:59:59.999Z'));
  assert.equal(await findMembership(db, WORKSPACE, MEMBER, validTo), null);
  assert.equal(await findMembership(db, WORKSPACE, MEMBER, '2026-11-25T00:00:00.000Z'), null);
  const unaccepted = await invite(db, { email: 'second@example.test', validTo });
  await assert.rejects(acceptInvitation(db, unaccepted.token, 'second-principal', 'second@example.test', validTo), isApiError(403, 'INVITATION'));
});

test('only the actual workspace owner can create or revoke access, including across another owned workspace', async context => {
  const db = database(context);
  await assert.rejects(createInvitation(db, WORKSPACE, 'other-owner', createSeedState(), input(), NOW), isApiError(403));
  await assert.rejects(createInvitation(db, OTHER_WORKSPACE, OWNER, createSeedState(), input(), NOW), isApiError(403));
  assert.equal((await listAccess(db, WORKSPACE)).invitations.length, 0);
  const created = await invite(db);
  await assert.rejects(revokeAccess(db, WORKSPACE, 'other-owner', 'invitation', created.invitation.id, LATER), isApiError(409));
  await assert.rejects(revokeAccess(db, OTHER_WORKSPACE, 'other-owner', 'invitation', created.invitation.id, LATER), isApiError(409));
  assert.equal(invitationRow(db, created.invitation.id).revoked_at, null);
  await acceptInvitation(db, created.token, MEMBER, EMAIL, NOW);
  const membership = (await findMembership(db, WORKSPACE, MEMBER, NOW))!;
  await assert.rejects(revokeAccess(db, WORKSPACE, 'other-owner', 'member', membership.id, LATER, membership.version), isApiError(409));
  await assert.rejects(revokeAccess(db, OTHER_WORKSPACE, 'other-owner', 'member', membership.id, LATER, membership.version), isApiError(409));
  assert.ok(await findMembership(db, WORKSPACE, MEMBER, LATER));
});

test('a revoked invitation is unusable and an accepted invitation cannot be revoked instead of its membership', async context => {
  const db = database(context); const revoked = await invite(db);
  await revokeAccess(db, WORKSPACE, OWNER, 'invitation', revoked.invitation.id, LATER);
  assert.equal(invitationRow(db, revoked.invitation.id).revoked_at, LATER);
  await assert.rejects(acceptInvitation(db, revoked.token, MEMBER, EMAIL, LATER), isApiError(403, 'INVITATION'));
  await assert.rejects(revokeAccess(db, WORKSPACE, OWNER, 'invitation', revoked.invitation.id, LATER), isApiError(409));
  const accepted = await invite(db); await acceptInvitation(db, accepted.token, MEMBER, EMAIL, NOW);
  await assert.rejects(revokeAccess(db, WORKSPACE, OWNER, 'invitation', accepted.invitation.id, LATER), isApiError(409));
  assert.ok(await findMembership(db, WORKSPACE, MEMBER, LATER));
});

test('revoked membership is immediately inactive; rejoining preserves its ID and advances its version', async context => {
  const db = database(context); const original = await invite(db);
  await acceptInvitation(db, original.token, MEMBER, EMAIL, NOW);
  const first = (await findMembership(db, WORKSPACE, MEMBER, NOW))!;
  await revokeAccess(db, WORKSPACE, OWNER, 'member', first.id, LATER, first.version);
  assert.equal(await findMembership(db, WORKSPACE, MEMBER, LATER), null);
  const revoked = (await listAccess(db, WORKSPACE)).members[0];
  assert.equal(revoked.revokedAt, LATER); assert.equal(revoked.version, 2);
  await assert.rejects(revokeAccess(db, WORKSPACE, OWNER, 'member', first.id, LATER, first.version), isApiError(409));
  const replacement = await invite(db, { role: 'resident', modules: ['overview', 'documents'], entityIds: ['building-19'] }, LATER);
  await acceptInvitation(db, replacement.token, MEMBER, EMAIL, LATER);
  const rejoined = (await findMembership(db, WORKSPACE, MEMBER, LATER))!;
  assert.equal(rejoined.id, first.id); assert.equal(rejoined.version, 3); assert.equal(rejoined.revokedAt, null);
  assert.equal(rejoined.role, 'resident'); assert.deepEqual(rejoined.entityIds, ['building-19']);
  assert.deepEqual(rejoined.modules, ['overview', 'documents']); assert.equal(rejoined.organizationId, first.organizationId);
  assert.equal((await listAccess(db, WORKSPACE)).members.length, 1);
});

test('a stale revoke cannot remove a reissued membership with the same ID and different scope', async context => {
  const db = database(context); const original = await invite(db);
  await acceptInvitation(db, original.token, MEMBER, EMAIL, NOW);
  const stale = (await findMembership(db, WORKSPACE, MEMBER, NOW))!;
  await revokeAccess(db, WORKSPACE, OWNER, 'member', stale.id, LATER, stale.version);
  const replacement = await invite(db, { role: 'resident', modules: ['overview', 'documents'], entityIds: ['building-19'] }, LATER);
  await acceptInvitation(db, replacement.token, MEMBER, EMAIL, LATER);
  const current = (await findMembership(db, WORKSPACE, MEMBER, LATER))!;
  assert.equal(current.id, stale.id); assert.equal(current.version, 3);
  assert.equal(current.role, 'resident'); assert.deepEqual(current.entityIds, ['building-19']);
  await assert.rejects(revokeAccess(db, WORKSPACE, OWNER, 'member', stale.id, LATER, stale.version), isApiError(409, 'CONFLICT'));
  assert.deepEqual(await findMembership(db, WORKSPACE, MEMBER, LATER), current);
  assert.deepEqual((await listAccess(db, WORKSPACE)).members, [current]);
  await revokeAccess(db, WORKSPACE, OWNER, 'member', current.id, LATER, current.version);
  assert.equal(await findMembership(db, WORKSPACE, MEMBER, LATER), null);
  const revoked = (await listAccess(db, WORKSPACE)).members[0];
  assert.equal(revoked.version, 4); assert.equal(revoked.revokedAt, LATER);
});

test('member revoke requires a positive safe version and concurrent requests cannot revoke twice', async context => {
  const db = database(context); const created = await invite(db);
  await acceptInvitation(db, created.token, MEMBER, EMAIL, NOW);
  const current = (await findMembership(db, WORKSPACE, MEMBER, NOW))!;
  for (const version of [undefined, null, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN, '1', true]) {
    await assert.rejects(revokeAccess(db, WORKSPACE, OWNER, 'member', current.id, LATER, version as number | undefined), isApiError(422, 'VERSION'));
  }
  assert.deepEqual(await findMembership(db, WORKSPACE, MEMBER, LATER), current);
  await assert.rejects(revokeAccess(db, WORKSPACE, OWNER, 'member', current.id, LATER, 2), isApiError(409, 'CONFLICT'));
  assert.deepEqual(await findMembership(db, WORKSPACE, MEMBER, LATER), current);
  const outcomes = await Promise.allSettled([
    revokeAccess(db, WORKSPACE, OWNER, 'member', current.id, LATER, current.version),
    revokeAccess(db, WORKSPACE, OWNER, 'member', current.id, LATER, current.version),
  ]);
  assert.equal(outcomes.filter(outcome => outcome.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(outcome => outcome.status === 'rejected' && isApiError(409, 'CONFLICT')(outcome.reason)).length, 1);
  assert.equal((await listAccess(db, WORKSPACE)).members[0].version, current.version + 1);
});

test('an expired membership can rejoin without bypassing the version history', async context => {
  const db = database(context); const firstInvite = await invite(db, { validTo: LATER });
  await acceptInvitation(db, firstInvite.token, MEMBER, EMAIL, NOW);
  const first = (await findMembership(db, WORKSPACE, MEMBER, NOW))!;
  assert.equal(await findMembership(db, WORKSPACE, MEMBER, LATER), null);
  const replacement = await invite(db, { role: 'operator' }, LATER);
  await acceptInvitation(db, replacement.token, MEMBER, EMAIL, LATER);
  const active = (await findMembership(db, WORKSPACE, MEMBER, LATER))!;
  assert.equal(active.id, first.id); assert.equal(active.version, 2); assert.equal(active.validTo, null);
});

test('an active principal cannot use another invitation to replace or escalate its membership', async context => {
  const db = database(context); const first = await invite(db, { role: 'resident' });
  await acceptInvitation(db, first.token, MEMBER, EMAIL, NOW);
  const existing = await findMembership(db, WORKSPACE, MEMBER, NOW);
  const higher = await invite(db, { role: 'operator', modules: ['overview', 'finance'], entityIds: ['city-1'] });
  await assert.rejects(acceptInvitation(db, higher.token, MEMBER, EMAIL, LATER), isApiError(409, 'INVITATION_USED'));
  assert.deepEqual(await findMembership(db, WORKSPACE, MEMBER, LATER), existing);
  assert.equal(invitationRow(db, higher.invitation.id).accepted_at, null);
  assert.equal(invitationRow(db, higher.invitation.id).claim_token, null);
  assert.equal((await listAccess(db, WORKSPACE)).members.length, 1);
});

test('the workspace owner cannot redeem its own invitation into a redundant membership', async context => {
  const db = database(context); const created = await invite(db, { email: 'owner@example.test' });
  await assert.rejects(acceptInvitation(db, created.token, OWNER, 'owner@example.test', NOW), isApiError(403, 'INVITATION'));
  assert.equal(invitationRow(db, created.invitation.id).accepted_at, null);
  assert.equal((await listAccess(db, WORKSPACE)).members.length, 0);
});

test('simultaneous claims of one invitation produce exactly one member and one successful claim', async context => {
  const db = database(context); const created = await invite(db);
  const outcomes = await Promise.allSettled([
    acceptInvitation(db, created.token, MEMBER, EMAIL, NOW),
    acceptInvitation(db, created.token, 'competing-principal', EMAIL, NOW),
  ]);
  assert.equal(outcomes.filter(outcome => outcome.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(outcome => outcome.status === 'rejected').length, 1);
  const access = await listAccess(db, WORKSPACE);
  assert.equal(access.members.length, 1); assert.equal(access.members[0].version, 1);
  assert.equal(invitationRow(db, created.invitation.id).accepted_by, access.members[0].principalId);
});

test('simultaneous invitations for the same principal cannot overwrite the first active membership', async context => {
  const db = database(context); const first = await invite(db, { role: 'resident' }); const second = await invite(db, { role: 'operator' });
  const outcomes = await Promise.allSettled([
    acceptInvitation(db, first.token, MEMBER, EMAIL, NOW),
    acceptInvitation(db, second.token, MEMBER, EMAIL, NOW),
  ]);
  assert.equal(outcomes.filter(outcome => outcome.status === 'fulfilled').length, 1);
  const access = await listAccess(db, WORKSPACE);
  assert.equal(access.members.length, 1); assert.equal(access.members[0].version, 1);
  const consumed = access.invitations.filter(item => item.acceptedAt !== null);
  assert.equal(consumed.length, 1); assert.equal(access.members[0].role, consumed[0].role);
  assert.equal(access.invitations.filter(item => item.acceptedAt === null).length, 1);
});

test('a failed membership insert rolls the invitation claim back atomically and permits a clean retry', async context => {
  const db = database(context); const created = await invite(db);
  db.sqlite.exec("CREATE TRIGGER reject_member BEFORE INSERT ON workspace_members BEGIN SELECT RAISE(ABORT, 'injected membership write failure'); END;");
  await assert.rejects(acceptInvitation(db, created.token, MEMBER, EMAIL, NOW), /injected membership write failure/);
  const rolledBack = invitationRow(db, created.invitation.id);
  assert.equal(rolledBack.accepted_at, null); assert.equal(rolledBack.accepted_by, null); assert.equal(rolledBack.claim_token, null);
  assert.equal((await listAccess(db, WORKSPACE)).members.length, 0);
  db.sqlite.exec('DROP TRIGGER reject_member');
  await acceptInvitation(db, created.token, MEMBER, EMAIL, LATER);
  assert.ok(await findMembership(db, WORKSPACE, MEMBER, LATER));
  assert.equal(invitationRow(db, created.invitation.id).accepted_at, LATER);
});

test('revocation between the preliminary read and the transactional claim is enforced by SQL', async context => {
  const db = database(context); const created = await invite(db);
  const racingDatabase: SqlDatabase = {
    prepare: sql => db.prepare(sql),
    batch: statements => {
      db.sqlite.prepare('UPDATE workspace_invitations SET revoked_at=? WHERE id=?').run(LATER, created.invitation.id);
      return db.batch(statements);
    },
  };
  await assert.rejects(acceptInvitation(racingDatabase, created.token, MEMBER, EMAIL, NOW), isApiError(409, 'INVITATION_USED'));
  assert.equal(invitationRow(db, created.invitation.id).accepted_at, null);
  assert.equal(invitationRow(db, created.invitation.id).revoked_at, LATER);
  assert.equal((await listAccess(db, WORKSPACE)).members.length, 0);
});

test('bounded access lists distinguish a complete 200-row list from additional hidden rows', async context => {
  const db = database(context);
  const seed = await invite(db);
  const copy = db.sqlite.prepare('INSERT INTO workspace_invitations (id,workspace_id,email,organization_id,role,entity_ids,modules,valid_to,token_hash,expires_at,created_at,created_by) SELECT ?,workspace_id,email,organization_id,role,entity_ids,modules,valid_to,?,expires_at,created_at,created_by FROM workspace_invitations WHERE id=?');
  for (let index = 1; index < 200; index++) copy.run(`bounded-${String(index).padStart(3,'0')}`, `synthetic-token-hash-${index}`, seed.invitation.id);
  const complete = await listAccess(db, WORKSPACE);
  assert.equal(complete.invitations.length, 200);
  assert.deepEqual(complete.hasMore, { members: false, invitations: false });
  copy.run('bounded-201', 'synthetic-token-hash-201', seed.invitation.id);
  const bounded = await listAccess(db, WORKSPACE);
  assert.equal(bounded.invitations.length, 200);
  assert.equal(bounded.hasMore.invitations, true);
  assert.equal(new Set(bounded.invitations.map(item => item.id)).size, 200);
  assert.deepEqual(await listAccess(db, OTHER_WORKSPACE), { members: [], invitations: [], hasMore: { members: false, invitations: false } });
});
