import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../lib/api-error.ts';
import type { MemberGrantInput, WorkspaceMembership, WorkspaceSession } from '../lib/membership-contracts.ts';
import type { OrganizationAssignment, WorkspaceState } from '../lib/contracts.ts';
import { acceptInvitation, createInvitation, findMembership, getAccessSubject, listAccess, revokeAccess, updateMembership, validateInvitation, validateMemberGrant, type SqlDatabase } from '../lib/membership-store.ts';
import { createSeedState } from '../lib/seed.ts';
import { ALL_SECTIONS, authorizeMutation, authorizeUpload, canReadDocument, filterWorkspace, permitted } from '../lib/workspace-policy.ts';
import { workspaceWriteGuard } from '../lib/workspace-write-guard.ts';
import { SqliteD1 } from './sqlite-d1.ts';

const NOW = '2026-12-01T08:00:00.000Z';
const WORKSPACE = 'ws_' + 'a'.repeat(32);
const OTHER_WORKSPACE = 'ws_' + 'b'.repeat(32);
const OWNER = 'workspace-owner';
const PRINCIPAL = 'chairman-a';
const EMAIL = 'chairman-a@example.test';
const failure = (status: number, code?: string) => (error: unknown) => error instanceof ApiError && error.status === status && (!code || error.code === code);
const grant = (patch: Partial<MemberGrantInput> = {}): MemberGrantInput => ({ organizationId: 'org-manager', role: 'manager', entityIds: ['building-18'], modules: [...ALL_SECTIONS], validTo: null, ...patch });
const session = (member: WorkspaceMembership): WorkspaceSession => ({ principalId: member.principalId, email: member.email, actor: member.email, workspaceId: member.workspaceId, ownerId: OWNER, isOwner: false, membership: member });
const mandate = (patch: Partial<OrganizationAssignment> = {}): OrganizationAssignment => ({ id: 'assignment-a', organizationId: 'org-manager', entityIds: ['building-18', 'building-19'], modules: [...ALL_SECTIONS], validFrom: '2020-01-01T00:00:00.000Z', validTo: null, source: 'Test mandate', revokedAt: null, version: 1, updatedAt: NOW, createdBy: OWNER, updatedBy: OWNER, ...patch });

async function setup(context: TestContext) {
  const db = new SqliteD1(); context.after(() => db.close());
  const state = createSeedState();
  state.entities.push({ ...structuredClone(state.entities.find(entity => entity.id === 'roof-18')!), id: 'roof-20', parentId: 'building-20' });
  for (const [id, entityId] of [['chair-document-18', 'roof-18'], ['chair-document-19', 'building-19'], ['chair-document-20', 'roof-20']]) {
    state.documents.push({ id, entityId, title: id, category: 'Evidence', filename: id + '.txt', uploadedAt: NOW, validUntil: null, visibility: 'staff', source: 'Isolated test', fileKey: 'private/' + id, mime: 'text/plain', size: 3, version: 1 });
  }
  const insert = db.sqlite.prepare('INSERT INTO workspaces (id,owner_id,name,revision,initialized,created_at) VALUES (?,?,?,?,1,?)');
  insert.run(WORKSPACE, OWNER, 'Shared houses', state.revision, NOW);
  insert.run(OTHER_WORKSPACE, 'other-owner', 'Unrelated workspace', state.revision, NOW);
  const created = await createInvitation(db, WORKSPACE, OWNER, state, { email: EMAIL, ...grant() }, NOW);
  await acceptInvitation(db, created.token, PRINCIPAL, EMAIL, NOW);
  const member = (await findMembership(db, WORKSPACE, PRINCIPAL, NOW))!;
  return { db, state, member };
}

function update(db: SqlDatabase, state: WorkspaceState, member: WorkspaceMembership, value = grant(), now = NOW) {
  return updateMembership(db, WORKSPACE, OWNER, state, member.id, member.version, value, now);
}

/** Inject a competing change after validation and immediately before the UPDATE statement. */
function beforeUpdate(db: SqliteD1, change: () => void): SqlDatabase {
  return {
    prepare: sql => {
      if (sql.startsWith('UPDATE workspace_members SET organization_id=')) change();
      return db.prepare(sql);
    },
    batch: statements => db.batch(statements),
  };
}

test('a chairman gains a second house and descendants without another invitation or a changed account', async context => {
  const { db, state, member } = await setup(context);
  const otherInvite = await createInvitation(db, WORKSPACE, OWNER, state, { email: 'chairman-b@example.test', ...grant({ organizationId: 'org-lift', entityIds: ['building-20'] }) }, NOW);
  await acceptInvitation(db, otherInvite.token, 'chairman-b', 'chairman-b@example.test', NOW);
  const otherMember = (await findMembership(db, WORKSPACE, 'chairman-b', NOW))!;
  const beforeState = JSON.stringify(state), beforeAccess = await listAccess(db, WORKSPACE);
  const expanded = await update(db, state, member, grant({ entityIds: ['building-18', 'building-19'] }));
  assert.equal(expanded.version, member.version + 1);
  for (const key of ['id', 'workspaceId', 'principalId', 'email', 'validFrom', 'createdBy', 'revokedAt'] as const) assert.equal(expanded[key], member[key], key);
  for (const id of ['building-18', 'building-19', 'roof-18', 'lift-18-2', 'lift-19-1']) assert.equal(permitted(state, session(expanded), id, 'technical', 'edit', NOW), true, id);
  for (const id of ['building-20', 'roof-20']) assert.equal(permitted(state, session(expanded), id, 'overview', 'read', NOW), false, id);
  assert.equal(permitted(state, session(otherMember), 'building-18', 'overview', 'read', NOW), false);
  assert.equal(permitted(state, session(otherMember), 'roof-20', 'documents', 'edit', NOW), true);
  const visible = filterWorkspace(state, session(expanded));
  assert.ok(visible.documents.some(document => document.id === 'chair-document-18' && document.fileKey === null));
  assert.ok(visible.documents.some(document => document.id === 'chair-document-19'));
  assert.ok(!visible.documents.some(document => document.id === 'chair-document-20'));
  const afterAccess = await listAccess(db, WORKSPACE);
  assert.equal(afterAccess.members.length, beforeAccess.members.length);
  assert.deepEqual(afterAccess.invitations, beforeAccess.invitations);
  assert.deepEqual(await findMembership(db, WORKSPACE, 'chairman-b', NOW), otherMember);
  assert.equal(JSON.stringify(state), beforeState);
  assert.deepEqual(await findMembership(db, WORKSPACE, PRINCIPAL, NOW), expanded);
});

test('removing a house blocks new changes, uploads, known document access and an in-flight old grant', async context => {
  const { db, state, member } = await setup(context);
  const expanded = await update(db, state, member, grant({ entityIds: ['building-18', 'building-19'] }));
  const oldSession = session(expanded), previousState = JSON.stringify(state);
  const narrowed = await update(db, state, expanded, grant({ entityIds: ['building-19'] }));
  const current = session(narrowed), document = state.documents.find(item => item.id === 'chair-document-18')!;
  assert.equal(canReadDocument(state, current, document, NOW), false);
  assert.throws(() => authorizeUpload(state, current, 'roof-18', 'staff'), failure(403));
  assert.throws(() => authorizeMutation(state, current, { action: 'entity.update', id: 'roof-18', version: 1, patch: { description: 'Unauthorized' } }), failure(403));
  assert.doesNotThrow(() => authorizeUpload(state, current, 'building-19', 'staff'));
  assert.ok(!filterWorkspace(state, current).entities.some(entity => entity.id === 'building-18'));
  assert.ok(!filterWorkspace(state, current).documents.some(item => item.id === document.id));
  const stale = workspaceWriteGuard(state, WORKSPACE, oldSession, NOW);
  const sql = 'UPDATE workspaces SET revision=revision+1 WHERE id=? AND owner_id=? AND revision=?';
  assert.equal(db.sqlite.prepare(sql + stale.sql).run(WORKSPACE, OWNER, state.revision, ...stale.values as Array<string | number | null>).changes, 0);
  assert.equal(JSON.stringify(state), previousState, 'scope changes retain existing records and originals');
  const restored = await update(db, state, narrowed, grant({ entityIds: ['building-18', 'building-19'] }));
  assert.equal(canReadDocument(state, session(restored), document, NOW), true);
  assert.equal(restored.id, member.id);
});

test('role, modules and expiry can change while identity and the beginning of access stay fixed', async context => {
  const { db, state, member } = await setup(context);
  const changed = await update(db, state, member, grant({ role: 'resident', modules: ['overview', 'documents'], validTo: '2027-01-01T00:00:00Z' }));
  assert.equal(changed.validTo, '2027-01-01T00:00:00.000Z');
  assert.equal(changed.validFrom, member.validFrom);
  assert.equal(changed.email, member.email);
  assert.equal(permitted(state, session(changed), 'building-18', 'overview', 'read', NOW), true);
  assert.equal(permitted(state, session(changed), 'building-18', 'overview', 'edit', NOW), false);
  assert.equal(permitted(state, session(changed), 'building-18', 'technical', 'read', NOW), false);
  assert.throws(() => authorizeUpload(state, session(changed), 'building-18', 'staff'), failure(403));
});

test('only the actual workspace owner can update a member and another owner cannot address it by ID', async context => {
  const { db, state, member } = await setup(context);
  for (const ownerId of [PRINCIPAL, 'other-owner', 'unknown-owner']) await assert.rejects(updateMembership(db, WORKSPACE, ownerId, state, member.id, member.version, grant(), NOW), failure(403, 'OWNER_REQUIRED'));
  await assert.rejects(updateMembership(db, OTHER_WORKSPACE, OWNER, state, member.id, member.version, grant(), NOW), failure(403));
  await assert.rejects(updateMembership(db, OTHER_WORKSPACE, 'other-owner', state, member.id, member.version, grant(), NOW), failure(404, 'NOT_FOUND'));
  assert.deepEqual(await getAccessSubject(db, WORKSPACE, 'member', member.id), member);
});

test('editing never revives revoked, expired or future memberships', async context => {
  for (const [column, value] of [['revoked_at', NOW], ['valid_to', NOW], ['valid_from', '2099-01-01T00:00:00.000Z']]) {
    const { db, state, member } = await setup(context);
    db.sqlite.prepare(`UPDATE workspace_members SET ${column}=? WHERE id=?`).run(value, member.id);
    const previous = await getAccessSubject(db, WORKSPACE, 'member', member.id);
    await assert.rejects(update(db, state, member), failure(409, 'CONFLICT'));
    assert.deepEqual(await getAccessSubject(db, WORKSPACE, 'member', member.id), previous);
  }
});

test('a changed organization requires a separate invitation, even after the original assignment ends', async context => {
  const { db, state, member } = await setup(context);
  state.organizationAssignments = [mandate({ revokedAt: NOW })];
  assert.equal(permitted(state, session(member), 'building-18', 'overview', 'read', NOW), false);
  await assert.rejects(update(db, state, member, grant({ organizationId: 'org-lift' })), failure(422, 'MEMBERSHIP_ORGANIZATION'));
  assert.deepEqual(await getAccessSubject(db, WORKSPACE, 'member', member.id), member);
  const created=await createInvitation(db,WORKSPACE,OWNER,state,{email:EMAIL,...grant({organizationId:'org-lift'})},NOW);
  const accepted=await acceptInvitation(db,created.token,PRINCIPAL,EMAIL,NOW);
  const corrected=await getAccessSubject(db,WORKSPACE,'member',accepted.membershipId);
  assert.notEqual(corrected.id,member.id);
  assert.equal(corrected.organizationId,'org-lift');
  assert.equal(permitted(state,session(corrected),'building-18','overview','read',NOW),true);
  assert.deepEqual(await getAccessSubject(db,WORKSPACE,'member',member.id),member);
});

test('membership replacement rejects extra identity fields, malformed grants and archived targets without changing the row', async context => {
  const { db, state, member } = await setup(context);
  state.entities.find(entity => entity.id === 'building-20')!.status = 'archived';
  state.entities.find(entity => entity.id === 'org-lift')!.status = 'archived';
  const invalid: unknown[] = [null, [], undefined, {},
    ...['email', 'principalId', 'id', 'workspaceId', 'validFrom', 'createdBy', 'revokedAt', 'version'].map(key => ({ ...grant(), [key]: 'forged' })),
    grant({ entityIds: [] }), grant({ entityIds: ['building-18', 'building-18'] }), grant({ entityIds: ['missing'] }), grant({ entityIds: ['building-20'] }),
    grant({ modules: [] }), grant({ modules: ['technical'] }), grant({ modules: ['overview', 'overview'] }), grant({ role: 'lift', modules: ['overview', 'finance'] }),
    ...['__proto__', 'toString', ['manager'], { toString: null, valueOf: null }, null].map(role => ({ ...grant(), role })), grant({ organizationId: 'org-lift' }), grant({ organizationId: 'building-18' }),
    ...[NOW, '2026-01-01T00:00:00.000Z', '2027-02-30T12:00:00.000Z', '2027-01-01', '2027-01-01T24:00:00.000Z', 'invalid'].map(validTo => grant({ validTo })),
  ];
  for (const value of invalid) await assert.rejects(updateMembership(db, WORKSPACE, OWNER, state, member.id, member.version, value as MemberGrantInput, NOW), failure(422), JSON.stringify(value));
  assert.deepEqual(await getAccessSubject(db, WORKSPACE, 'member', member.id), member);
});

test('new invitations and grant edits share active object checks and exact organization expiry limits', async context => {
  const { db, state, member } = await setup(context);
  state.organizationAssignments = [mandate({ validTo: '2027-01-01T08:45:00+05:00' })];
  const limit = '2027-01-01T03:45:00.000Z';
  assert.equal(validateInvitation(state, { email: EMAIL, ...grant() }, NOW).validTo, limit);
  const changed = await update(db, state, member, grant());
  assert.equal(changed.validTo, limit, 'an omitted personal deadline follows the exact mandate deadline');
  assert.equal(validateMemberGrant(state, grant({ validTo: limit }), NOW).validTo, limit);
  assert.throws(() => validateMemberGrant(state, grant({ validTo: '2027-01-01T03:45:00.001Z' }), NOW), failure(422, 'ORGANIZATION_PERIOD'));
  assert.throws(() => validateInvitation(state, { email: EMAIL, ...grant({ validTo: '2027-01-02T00:00:00.000Z' }) }, NOW), failure(422, 'ORGANIZATION_PERIOD'));
  state.entities.find(entity => entity.id === 'org-manager')!.status = 'archived';
  assert.throws(() => validateInvitation(state, { email: EMAIL, ...grant() }, NOW), failure(422, 'ORGANIZATION'));
  state.entities.find(entity => entity.id === 'org-manager')!.status = 'active';
  state.entities.find(entity => entity.id === 'building-18')!.status = 'archived';
  assert.throws(() => validateInvitation(state, { email: EMAIL, ...grant() }, NOW), failure(422, 'SCOPE'));
});

test('organization scope, modules and active dates constrain edited grants, while legacy missing assignments remain compatible', async context => {
  const { db, state, member } = await setup(context);
  state.organizationAssignments = [mandate({ entityIds: ['building-18'], modules: ['overview', 'documents'] })];
  await assert.rejects(update(db, state, member, grant({ entityIds: ['building-19'], modules: ['overview', 'documents'] })), failure(422, 'ORGANIZATION_SCOPE'));
  await assert.rejects(update(db, state, member, grant({ modules: ['overview', 'finance'] })), failure(422, 'ORGANIZATION_SCOPE'));
  for (const patch of [{ revokedAt: NOW }, { validFrom: '2099-01-01T00:00:00.000Z' }, { validTo: NOW }]) {
    state.organizationAssignments = [mandate(patch)];
    await assert.rejects(update(db, state, member), failure(422, 'ORGANIZATION_SCOPE'));
  }
  state.organizationAssignments = [];
  const legacy = await update(db, state, member, grant({ entityIds: ['building-18', 'building-19'] }));
  assert.deepEqual(legacy.entityIds, ['building-18', 'building-19']);
  await assert.rejects(update(db, state, legacy, grant({ organizationId: null })), failure(422, 'MEMBERSHIP_ORGANIZATION'));
  assert.deepEqual(await getAccessSubject(db,WORKSPACE,'member',member.id),legacy);
});

test('stale edits and stale revocation cannot overwrite newly assigned houses', async context => {
  const { db, state, member } = await setup(context);
  const expanded = await update(db, state, member, grant({ entityIds: ['building-18', 'building-19'] }));
  await assert.rejects(update(db, state, member), failure(409, 'CONFLICT'));
  await assert.rejects(revokeAccess(db, WORKSPACE, OWNER, 'member', member.id, NOW, member.version), failure(409, 'CONFLICT'));
  assert.deepEqual(await findMembership(db, WORKSPACE, PRINCIPAL, NOW), expanded);
});

test('concurrent edits of one version allow only one complete replacement grant', async context => {
  const { db, state, member } = await setup(context);
  const results = await Promise.allSettled([
    update(db, state, member, grant({ entityIds: ['building-18', 'building-19'] })),
    update(db, state, member, grant({ entityIds: ['building-19'], modules: ['overview', 'documents'] })),
  ]);
  const success = results.filter(result => result.status === 'fulfilled');
  const failed = results.filter(result => result.status === 'rejected');
  assert.equal(success.length, 1); assert.equal(failed.length, 1);
  assert.equal(failure(409, 'CONFLICT')(failed[0].reason), true);
  const current = await findMembership(db, WORKSPACE, PRINCIPAL, NOW);
  assert.deepEqual(current, success[0].value);
  assert.equal(current!.version, 2);
});

test('a stale workspace revision cannot validate a new grant against outdated houses or mandates', async context => {
  const { db, state, member } = await setup(context);
  db.sqlite.prepare('UPDATE workspaces SET revision=revision+1 WHERE id=?').run(WORKSPACE);
  await assert.rejects(update(db, state, member), failure(409, 'CONFLICT'));
  assert.deepEqual(await getAccessSubject(db, WORKSPACE, 'member', member.id), member);
});

test('the SQL compare-and-swap rechecks workspace changes after validation', async context => {
  const { db, state, member } = await setup(context);
  const racing = beforeUpdate(db, () => db.sqlite.prepare('UPDATE workspaces SET revision=revision+1 WHERE id=?').run(WORKSPACE));
  await assert.rejects(update(racing, state, member, grant({ entityIds: ['building-18', 'building-19'] })), failure(409, 'CONFLICT'));
  assert.deepEqual(await getAccessSubject(db, WORKSPACE, 'member', member.id), member);
});

test('the SQL compare-and-swap rechecks revoke, expiry and newer membership versions after validation', async context => {
  for (const sql of [
    'UPDATE workspace_members SET version=version+1',
    "UPDATE workspace_members SET revoked_at='2026-12-01T08:00:00.000Z'",
    "UPDATE workspace_members SET valid_to='2026-12-01T08:00:00.000Z'",
    "UPDATE workspace_members SET valid_from='2099-01-01T00:00:00.000Z'",
    "UPDATE workspace_members SET version=version+2, entity_ids='[\"building-20\"]', organization_id='org-lift'",
  ]) {
    const { db, state, member } = await setup(context);
    const racing = beforeUpdate(db, () => { db.sqlite.exec(sql); });
    await assert.rejects(update(racing, state, member, grant({ entityIds: ['building-18', 'building-19'] })), failure(409, 'CONFLICT'));
    const raced = await getAccessSubject(db, WORKSPACE, 'member', member.id);
    assert.notDeepEqual(raced, member);
    assert.notDeepEqual(raced.entityIds, ['building-18', 'building-19']);
    assert.equal(raced.principalId, member.principalId);
  }
});

test('grant update requires a bounded identifier and positive safe version', async context => {
  const { db, state, member } = await setup(context);
  for (const version of [undefined, null, 0, -1, 1.5, '1', Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1]) await assert.rejects(updateMembership(db, WORKSPACE, OWNER, state, member.id, version as number, grant(), NOW), failure(422, 'VERSION'));
  for (const id of ['', 'x'.repeat(101), 'with space', 'bad\u0000id']) await assert.rejects(updateMembership(db, WORKSPACE, OWNER, state, id, member.version, grant(), NOW), failure(422, 'VALIDATION'));
  await assert.rejects(updateMembership(db, WORKSPACE, OWNER, state, 'not-a-member', member.version, grant(), NOW), failure(404, 'NOT_FOUND'));
  assert.deepEqual(await getAccessSubject(db, WORKSPACE, 'member', member.id), member);
});
