import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../lib/api-error.ts';
import { getAccessSubject, listAccess, listAccessPage, type SqlDatabase } from '../lib/membership-store.ts';
import type { AccessRegistryKind, AccessRegistryOptions } from '../lib/access-registry-contracts.ts';
import { SqliteD1 } from './sqlite-d1.ts';

const WORKSPACE = 'ws_' + 'a'.repeat(32);
const OTHER_WORKSPACE = 'ws_' + 'b'.repeat(32);
const NOW = '2026-11-26T14:00:00.000Z';
const LATER = '2026-11-27T14:00:00.000Z';

function database(context: TestContext): SqliteD1 {
  const db = new SqliteD1(); context.after(() => db.close());
  const insert = db.sqlite.prepare('INSERT INTO workspaces (id,owner_id,name,initialized,created_at) VALUES (?,?,?,1,?)');
  insert.run(WORKSPACE, 'owner-a', 'Workspace A', NOW);
  insert.run(OTHER_WORKSPACE, 'owner-b', 'Workspace B', NOW);
  return db;
}

interface FixtureRow { id: string; workspaceId?: string; email?: string; organizationId?: string | null; at?: string }

function add(db: SqliteD1, kind: AccessRegistryKind, row: FixtureRow): string {
  const workspaceId = row.workspaceId ?? WORKSPACE;
  const email = row.email ?? row.id + '@example.test';
  const organizationId = row.organizationId === undefined ? 'org-manager' : row.organizationId;
  const at = row.at ?? NOW;
  if (kind === 'members') {
    db.sqlite.prepare('INSERT INTO workspace_members (id,workspace_id,principal_id,email,organization_id,role,entity_ids,modules,valid_from,valid_to,version,created_by) VALUES (?,?,?,?,?,?,?,?,?,NULL,1,?)')
      .run(row.id, workspaceId, 'principal-' + row.id, email, organizationId, 'manager', '["building-18"]', '["overview","documents"]', at, 'owner');
  } else {
    db.sqlite.prepare('INSERT INTO workspace_invitations (id,workspace_id,email,organization_id,role,entity_ids,modules,valid_to,token_hash,expires_at,created_at,created_by,accepted_by,claim_token) VALUES (?,?,?,?,?,?,?,NULL,?,?,?,?,?,?)')
      .run(row.id, workspaceId, email, organizationId, 'manager', '["building-18"]', '["overview","documents"]', 'private-hash-' + row.id, '2026-12-03T14:00:00.000Z', at, 'owner', 'private-accepted-by', 'private-claim-' + row.id);
  }
  return row.id;
}

const isError = (status: number, code?: string) => (error: unknown) => error instanceof ApiError && error.status === status && (!code || error.code === code);

async function traverse(db: SqlDatabase, options: AccessRegistryOptions, workspaceId = WORKSPACE): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const page = await listAccessPage(db, workspaceId, { ...options, ...(cursor ? { cursor } : {}) });
    assert.equal(page.kind, options.kind);
    assert.ok(page.items.length <= (options.limit ?? 40));
    assert.equal(page.hasMore, page.nextCursor !== null);
    assert.ok(!page.hasMore || page.items.length === (options.limit ?? 40));
    ids.push(...page.items.map(item => item.id));
    cursor = page.nextCursor ?? undefined;
    assert.ok(++pages < 100, 'pagination must terminate');
  } while (cursor);
  return ids;
}

test('keyset pagination reaches every row beyond 200 with tied timestamps and no cross-workspace rows', async context => {
  const db = database(context);
  for (const kind of ['members', 'invitations'] as const) {
    const expected: string[] = [];
    for (let index = 0; index < 237; index++) {
      expected.push(add(db, kind, { id: kind + '-' + String(index).padStart(3, '0'), at: index < 100 ? NOW : LATER }));
    }
    add(db, kind, { id: kind + '-foreign', workspaceId: OTHER_WORKSPACE, at: LATER });
    const found = await traverse(db, { kind });
    assert.deepEqual(found, expected.reverse());
    assert.equal(new Set(found).size, 237);
    const legacy = await listAccess(db, WORKSPACE);
    assert.equal(legacy[kind].length, 200); assert.equal(legacy.hasMore[kind], true);
    const oldest = await getAccessSubject(db, WORKSPACE, kind === 'members' ? 'member' : 'invitation', found.at(-1)!);
    assert.equal(oldest.id, found.at(-1), 'exact lookup must not depend on the first 200 records');
    assert.deepEqual(await traverse(db, { kind, limit: 100 }), found);
  }
});

test('keyset continuation is independent of the anchor row and excludes later inserts above it', async context => {
  const db = database(context);
  for (const kind of ['members', 'invitations'] as const) {
    for (const id of ['a', 'b', 'c', 'd']) add(db, kind, { id: kind + '-' + id });
    const first = await listAccessPage(db, WORKSPACE, { kind, limit: 2 });
    assert.deepEqual(first.items.map(item => item.id), [kind + '-d', kind + '-c']);
    assert.ok(first.nextCursor);
    add(db, kind, { id: kind + '-new', at: LATER });
    const table = kind === 'members' ? 'workspace_members' : 'workspace_invitations';
    db.sqlite.prepare(`DELETE FROM ${table} WHERE id=?`).run(kind + '-c');
    const rest = await listAccessPage(db, WORKSPACE, { kind, limit: 100, cursor: first.nextCursor });
    assert.deepEqual(rest.items.map(item => item.id), [kind + '-b', kind + '-a']);
    assert.equal(rest.nextCursor, null); assert.equal(rest.hasMore, false);
  }
});

test('organization and normalized email filters apply before pagination including personal access', async context => {
  const db = database(context);
  for (const kind of ['members', 'invitations'] as const) {
    for (let index = 0; index < 210; index++) add(db, kind, { id: kind + '-recent-' + index, organizationId: 'org-lift', at: LATER });
    const target = add(db, kind, { id: kind + '-target', email: 'team.lead@example.test' });
    add(db, kind, { id: kind + '-other-search', email: 'other@example.test' });
    const personal = add(db, kind, { id: kind + '-personal', organizationId: null });
    add(db, kind, { id: kind + '-foreign-filter', workspaceId: OTHER_WORKSPACE, email: 'team.lead@example.test' });
    const page = await listAccessPage(db, WORKSPACE, { kind, organizationId: 'org-manager', search: '  TEAM.LEAD@EXAMPLE  ', limit: 1 });
    assert.deepEqual(page.items.map(item => item.id), [target]);
    assert.equal(page.nextCursor, null); assert.equal(page.hasMore, false);
    const none = await listAccessPage(db, WORKSPACE, { kind, organizationId: 'none' });
    assert.deepEqual(none.items.map(item => item.id), [personal]);
    assert.deepEqual((await listAccessPage(db, WORKSPACE, { kind, organizationId: 'missing' })).items, []);
  }
});

test('email search treats percent, underscore and backslash as literals and never searches other columns', async context => {
  const db = database(context);
  for (const kind of ['members', 'invitations'] as const) {
    const fixtures = [
      ['percent', 'staff%tag@example.test'], ['underscore', 'staff_tag@example.test'],
      ['backslash', 'staff\\tag@example.test'], ['ordinary', 'staffXtag@example.test'],
      ['unicode', 'сотрудник@example.test'],
    ];
    for (const [id, email] of fixtures) add(db, kind, { id: kind + '-' + id, email });
    for (const [query, expected] of [['%', 'percent'], ['_', 'underscore'], ['\\', 'backslash'], [' СОТРУДНИК ', 'unicode']]) {
      const page = await listAccessPage(db, WORKSPACE, { kind, search: query });
      assert.deepEqual(page.items.map(item => item.id), [kind + '-' + expected], query);
    }
    assert.deepEqual((await listAccessPage(db, WORKSPACE, { kind, search: 'org-manager' })).items, []);
    assert.deepEqual((await listAccessPage(db, WORKSPACE, { kind, search: "' OR 1=1 --" })).items, []);
  }
});

test('cursor binds workspace, kind, organization and normalized search while page size may change', async context => {
  const db = database(context);
  for (const id of ['a', 'b', 'c']) add(db, 'members', { id, email: id + '.team@example.test' });
  const first = await listAccessPage(db, WORKSPACE, { kind: 'members', organizationId: 'org-manager', search: ' TEAM ', limit: 1 });
  assert.ok(first.nextCursor);
  const options: AccessRegistryOptions = { kind: 'members', organizationId: 'org-manager', search: 'team', cursor: first.nextCursor, limit: 2 };
  assert.deepEqual((await listAccessPage(db, WORKSPACE, options)).items.map(item => item.id), ['b', 'a']);
  await assert.rejects(listAccessPage(db, OTHER_WORKSPACE, options), isError(422));
  for (const patch of [{ kind: 'invitations' as const }, { organizationId: 'org-lift' }, { organizationId: 'none' }, { organizationId: undefined }, { search: 'different' }, { search: undefined }]) {
    await assert.rejects(listAccessPage(db, WORKSPACE, { ...options, ...patch }), isError(422), JSON.stringify(patch));
  }
});

test('malformed registry options fail before a database read', async () => {
  const noRead: SqlDatabase = { prepare() { throw new Error('Unexpected database read'); }, async batch() { throw new Error('Unexpected database batch'); } };
  const invalid: unknown[] = [
    null, [], {}, { kind: 'member' }, { kind: 'members', extra: true },
    ...[null, '', 'with space', 'a'.repeat(101), '\u0000bad', 5].map(organizationId => ({ kind: 'members', organizationId })),
    ...[null, 8, 'a'.repeat(255), 'İ'.repeat(128), 'a\u0000b', 'a\nb'].map(search => ({ kind: 'members', search })),
    ...[null, 0, -1, 1.5, 101, Infinity, NaN, '40'].map(limit => ({ kind: 'members', limit })),
    ...[null, 8, '', 'a'.repeat(4097), 'bad+cursor', 'bad/cursor', '{}', 'e30', 'W10'].map(cursor => ({ kind: 'members', cursor })),
  ];
  for (const options of invalid) await assert.rejects(listAccessPage(noRead, WORKSPACE, options as AccessRegistryOptions), isError(422), JSON.stringify(options));
  await assert.rejects(listAccessPage(noRead, 'not-a-workspace', { kind: 'members' }), isError(422));
});

test('cursor payload validation rejects impossible dates, unsafe IDs, missing or extra fields and invalid UTF-8', async context => {
  const db = database(context);
  add(db, 'members', { id: 'a' }); add(db, 'members', { id: 'b' });
  const first = await listAccessPage(db, WORKSPACE, { kind: 'members', limit: 1 });
  assert.ok(first.nextCursor);
  const original = JSON.parse(Buffer.from(first.nextCursor, 'base64url').toString('utf8')) as Record<string, unknown>;
  const variants = [
    { ...original, version: 2 }, { ...original, at: '2026-02-30T14:00:00.000Z' },
    { ...original, at: '2026-11-26T24:00:00.000Z' },
    { ...original, at: '2026-11-26' }, { ...original, at: 7 },
    { ...original, id: 'a'.repeat(101) }, { ...original, id: '' }, { ...original, id: 'a\nb' },
    { ...original, extra: true }, { ...original, organizationId: undefined },
  ];
  for (const variant of variants) {
    const cursor = Buffer.from(JSON.stringify(variant)).toString('base64url');
    await assert.rejects(listAccessPage(db, WORKSPACE, { kind: 'members', cursor }), isError(422), JSON.stringify(variant));
  }
  const invalidUtf8 = Buffer.from([0xff, 0xfe]).toString('base64url');
  await assert.rejects(listAccessPage(db, WORKSPACE, { kind: 'members', cursor: invalidUtf8 }), isError(422));
});

test('exact subject lookup is bounded, workspace-scoped and excludes all invitation secrets', async context => {
  const db = database(context);
  add(db, 'members', { id: 'member-a' }); add(db, 'invitations', { id: 'invite-a' });
  add(db, 'members', { id: 'member-b', workspaceId: OTHER_WORKSPACE });
  add(db, 'invitations', { id: 'invite-b', workspaceId: OTHER_WORKSPACE });
  const member = await getAccessSubject(db, WORKSPACE, 'member', 'member-a');
  assert.equal(member.id, 'member-a'); assert.equal(member.version, 1);
  const invitation = await getAccessSubject(db, WORKSPACE, 'invitation', 'invite-a');
  assert.equal(invitation.id, 'invite-a');
  assert.deepEqual(Object.keys(invitation).sort(), ['acceptedAt', 'createdAt', 'email', 'entityIds', 'expiresAt', 'id', 'modules', 'organizationId', 'revokedAt', 'role', 'validTo', 'workspaceId'].sort());
  const page = await listAccessPage(db, WORKSPACE, { kind: 'invitations' });
  assert.equal(JSON.stringify({ invitation, page }).includes('private-'), false);
  for (const [kind, id] of [['member', 'member-b'], ['invitation', 'invite-b'], ['member', 'missing'], ['invitation', 'missing'], ['member', 'invite-a'], ['invitation', 'member-a']] as const) {
    await assert.rejects(getAccessSubject(db, WORKSPACE, kind, id), isError(404, 'NOT_FOUND'));
  }
  for (const id of ['', 'a'.repeat(101), 'bad id', '\u0000bad']) await assert.rejects(getAccessSubject(db, WORKSPACE, 'member', id), isError(422));
  await assert.rejects(getAccessSubject(db, WORKSPACE, 'unexpected' as 'member', 'member-a'), isError(422));
});
