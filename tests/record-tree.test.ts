import test from 'node:test';
import assert from 'node:assert/strict';
import type { Entity, WorkspaceMeta } from '../lib/contracts.ts';
import { canCreateRecord, canEditRecord, formatRecordRoute, parseRecordRoute, recordAncestors, visibleRecordRows } from '../lib/record-tree.ts';

const make = (id: string, parentId: string | null): Entity => ({ id, parentId, name: id, typeId: 'hop_record_group', data: {}, address: '', description: '', source: '', status: 'active', visibility: 'staff', verified: false, updatedAt: '2026-11-30', version: 1 });
const member: WorkspaceMeta = { canWrite: true, storage: 'cloud', signedIn: true, userLabel: 'Оператор', role: 'member', demonstration: true, organizationId: 'org-a', permissions: { record: { read: ['overview'], edit: ['overview'], accept: false } }, createPermissions: { house: ['hop_record_group'] } };

test('stable record links keep identity and workspace after encoding and reject ambiguous input', () => {
  for (const id of ['entity_123', 'overture:abc-123', 'asset/path.2']) assert.deepEqual(parseRecordRoute(formatRecordRoute(id, 'ws_abc')), { id, workspaceId: 'ws_abc' });
  assert.deepEqual(parseRecordRoute(formatRecordRoute('record')), { id: 'record' });
  for (const hash of ['#records', '#records?id=', '#records?id=a&id=b', '#records?id=a&workspace=', '#records?id=a&workspace=x&workspace=y', '#records?id=%3Cscript%3E', '#records?id=' + 'x'.repeat(257), '#aktau?id=a']) assert.equal(parseRecordRoute(hash), null, hash);
});

test('ancestors and visible rows handle 4000 nested objects without truncation or recursive overflow', () => {
  const entities = Array.from({ length: 4000 }, (_, index) => make(`r${index}`, index ? `r${index - 1}` : null));
  const path = recordAncestors({ entities }, 'r3999');
  assert.equal(path.length, 4000); assert.equal(path[0].id, 'r0'); assert.equal(path.at(-1)!.id, 'r3999');
  const rows = visibleRecordRows({ entities }, new Set(entities.map(entity => entity.id)));
  assert.equal(rows.length, 4000); assert.equal(rows.at(-1)!.depth, 3999);
  assert.deepEqual(visibleRecordRows({ entities }, new Set(['r0'])).map(row => row.entity.id), ['r0', 'r1']);
});

test('inaccessible parents stay outside navigation and corrupt ancestry cannot loop', () => {
  const entities = [make('record', 'hidden'), make('nested', 'record'), make('other', null)];
  assert.deepEqual(recordAncestors({ entities }, 'nested').map(entity => entity.id), ['record', 'nested']);
  assert.deepEqual(visibleRecordRows({ entities }, new Set(['record'])).map(row => [row.entity.id, row.depth]), [['record', 0], ['nested', 1], ['other', 0]]);
  assert.equal(recordAncestors({ entities: [make('a', 'b'), make('b', 'a')] }, 'a').length, 2);
});

test('creation and editing controls respect read-only mode, scope and organization attribution', () => {
  assert.equal(canCreateRecord(member, 'house', 'hop_record_group'), true);
  assert.equal(canCreateRecord(member, 'other', 'hop_record_group'), false);
  assert.equal(canCreateRecord({ ...member, canWrite: false }, 'house', 'hop_record_group'), false);
  assert.equal(canEditRecord(member, { ...make('record', 'house'), createdByOrganizationId: 'org-a' }), true);
  assert.equal(canEditRecord(member, { ...make('record', 'house'), createdByOrganizationId: 'org-b' }), false);
  assert.equal(canEditRecord({ ...member, canWrite: false }, make('record', 'house')), false);
});
