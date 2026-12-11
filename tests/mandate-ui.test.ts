import test from 'node:test';
import assert from 'node:assert/strict';
import type { Mutation, WorkspaceMeta } from '../lib/contracts.ts';
import type { MandateInput } from '../lib/mandate-contracts.ts';
import { mandateReviewDecisions, maySendMandateMutation } from '../lib/mandate-ui.ts';
import { formatWorkspaceRoute, navigationWorkspaceId, parseWorkspaceRoute } from '../lib/workspace-route.ts';
import { formatRecordRoute, parseRecordRoute } from '../lib/record-tree.ts';

const workspaceId = 'ws_' + 'a'.repeat(32);
const input: MandateInput = { subjectId: 'member-one', organizationId: 'org-one', houseIds: ['house-one'], functionKind: 'chair', basisKind: 'meeting', basisDetails: '', basisDate: '', validFrom: '', validTo: null, scope: '', restrictions: '', documentIds: [], multiHouseBasis: '', delegationBasis: '', actingReason: '', actingCouncilBasis: '', parentPowerEndsOn: null };
function fixture(): WorkspaceMeta {
  return {
    canWrite: false, storage: 'cloud', signedIn: true, userLabel: 'Участник', role: 'member', demonstration: true,
    workspaceId, currentParticipantId: 'member-one', organizationId: 'org-one',
    mandates: {
      createHouseIds: ['house-one', 'house-two'], generatedAt: '2026-12-02T12:00:00Z',
      permissions: { 'mandate-own': { edit: true, submit: true, review: false, terminate: false } },
      effectiveHouseIds: {}, termStates: {}, selfReviewBlockedIds: [], technicalAccess: {}, warnings: {},
      inbox: { generatedAt: '2026-12-02T12:00:00Z', unreadCount: 1, items: [{ id: 'own-notice', mandateId: 'mandate-own', entityId: 'house-one', kind: 'returned', title: 'Возврат', detail: 'Уточните реквизиты', at: '2026-12-02T12:00:00Z', readAt: null, actionable: true, severity: 'warning' }] },
    },
  };
}

test('participant without general write access can save and submit only server-authorized own materials', () => {
  const meta = fixture(), before = structuredClone(meta);
  assert.equal(meta.canWrite, false);
  assert.equal(maySendMandateMutation(meta, { action: 'mandate.update', id: 'mandate-own', version: 3, input }), true);
  assert.equal(maySendMandateMutation(meta, { action: 'mandate.submit', id: 'mandate-own', version: 3 }), true);
  assert.equal(maySendMandateMutation(meta, { action: 'mandate.submit', id: 'mandate-foreign', version: 3 }), false);
  assert.equal(maySendMandateMutation(meta, { action: 'mandate.update', id: 'mandate-foreign', version: 3, input }), false);
  assert.deepEqual(meta, before);
});

test('client exception does not authorize self review, termination or unrelated workspace changes', () => {
  const meta = fixture();
  assert.equal(maySendMandateMutation(meta, { action: 'mandate.review', id: 'mandate-own', version: 3, decision: 'checked', reason: 'Самопроверка' }), false);
  assert.equal(maySendMandateMutation(meta, { action: 'mandate.terminate', id: 'mandate-own', version: 3, date: '2026-12-02', reason: 'Решение', documentIds: [] }), false);
  assert.equal(maySendMandateMutation(meta, { action: 'entity.update', id: 'house-one', version: 3, patch: { name: 'Дом' } }), false);
  delete meta.mandates;
  assert.equal(maySendMandateMutation(meta, { action: 'mandate.submit', id: 'mandate-own', version: 3 }), false);
});

test('new draft affordance checks every selected house and the current subject organization', () => {
  const meta = fixture();
  const create = (value: MandateInput): Mutation => ({ action: 'mandate.create', version: 0, clientSubmissionId: '4a527700-7a28-4be0-858e-de9fb77b689e', input: value });
  assert.equal(maySendMandateMutation(meta, create(input)), true);
  assert.equal(maySendMandateMutation(meta, create({ ...input, houseIds: ['house-one', 'house-hidden'] })), false);
  assert.equal(maySendMandateMutation(meta, create({ ...input, houseIds: [] })), false);
  assert.equal(maySendMandateMutation(meta, create({ ...input, subjectId: 'member-two' })), false);
  assert.equal(maySendMandateMutation(meta, create({ ...input, organizationId: 'org-old' })), false);
  meta.isOwner = true;
  assert.equal(maySendMandateMutation(meta, create({ ...input, subjectId: 'member-two' })), true);
});

test('read receipt affordance is limited to the notices in the current personal projection', () => {
  const meta = fixture();
  assert.equal(maySendMandateMutation(meta, { action: 'mandate.inbox.read', id: 'own-notice', read: true }), true);
  assert.equal(maySendMandateMutation(meta, { action: 'mandate.inbox.read', id: 'foreign-notice', read: true }), false);
  meta.mandates!.inbox.items = [];
  assert.equal(maySendMandateMutation(meta, { action: 'mandate.inbox.read', id: 'own-notice', read: false }), false);
});

test('a permitted return never becomes a positive material check after the subject loses access', () => {
  const meta = fixture();
  meta.mandates!.permissions['mandate-own'] = { edit: false, submit: false, review: true, terminate: true, checkMaterials: false, returnMaterials: true };
  const review = { action: 'mandate.review' as const, id: 'mandate-own', version: 3, reason: 'Доступ субъекта отозван' };
  assert.deepEqual(mandateReviewDecisions(meta.mandates!.permissions['mandate-own']), ['returned']);
  assert.equal(maySendMandateMutation(meta, { ...review, decision: 'returned' }), true);
  assert.equal(maySendMandateMutation(meta, { ...review, decision: 'checked' }), false);
  meta.mandates!.permissions['mandate-own'].checkMaterials = true;
  assert.equal(maySendMandateMutation(meta, { ...review, decision: 'checked' }), true);
  meta.mandates!.permissions['mandate-own'].returnMaterials = false;
  assert.deepEqual(mandateReviewDecisions(meta.mandates!.permissions['mandate-own']), ['checked']);
  assert.equal(maySendMandateMutation(meta, { ...review, decision: 'returned' }), false);
  delete meta.mandates!.permissions['mandate-own'].checkMaterials;
  delete meta.mandates!.permissions['mandate-own'].returnMaterials;
  assert.deepEqual(mandateReviewDecisions(meta.mandates!.permissions['mandate-own']), []);
});

test('mandate workspace navigation and exact record links retain workspace identity after reload', () => {
  const route = { page: 'mandates' as const, workspaceId, objectId: 'house-one' };
  const hash = formatWorkspaceRoute(route);
  assert.deepEqual(parseWorkspaceRoute(hash), route);
  assert.equal(navigationWorkspaceId(hash), workspaceId);
  const recordHash = formatRecordRoute('mandate-one', workspaceId);
  assert.deepEqual(parseRecordRoute(recordHash), { id: 'mandate-one', workspaceId });
  assert.equal(navigationWorkspaceId(recordHash), workspaceId);
  assert.equal(parseWorkspaceRoute(hash + '&object=house-hidden'), null);
});
