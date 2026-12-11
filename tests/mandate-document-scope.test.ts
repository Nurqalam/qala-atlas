import test from 'node:test';
import assert from 'node:assert/strict';
import type { WorkspaceState, SectionKey } from '../lib/contracts.ts';
import type { MandateInput, MandateMutation } from '../lib/mandate-contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';
import { createSeedState } from '../lib/seed.ts';
import { applyMandateMutation, assertMandatesAppendOnly, validateStoredMandates } from '../lib/mandates.ts';
import { applyMediaMutation } from '../lib/publications.ts';
import { filterWorkspace } from '../lib/workspace-policy.ts';
import { createDocumentAssociationIndex, documentsForRecord } from '../lib/document-links.ts';

const NOW = '2026-12-02T10:00:00Z', SPACE = 'ws_' + 'b'.repeat(32);
const OWNER: WorkspaceSession = { workspaceId: SPACE, principalId: 'review1-owner', ownerId: 'review1-owner', actor: 'Владелец', email: 'owner@example.test', isOwner: true, membership: null };
const SUBJECT: WorkspaceSession = { ...OWNER, principalId: 'review1-subject', actor: 'Участник', email: 'subject@example.test', isOwner: false, membership: { id: 'review1-member', workspaceId: SPACE, principalId: 'review1-subject', email: 'subject@example.test', organizationId: 'org-manager', role: 'manager', entityIds: ['building-18', 'building-19'], modules: ['overview', 'documents', 'works'] as SectionKey[], validFrom: '2020-01-01T00:00:00Z', validTo: null, revokedAt: null, version: 1, createdBy: OWNER.principalId } };
function fixture(): WorkspaceState {
  const state = createSeedState();
  state.documents = [];
  state.organizationAssignments = [{ id: 'review1-assignment', organizationId: 'org-manager', entityIds: ['building-18', 'building-19'], modules: ['overview', 'documents', 'works'], validFrom: '2020-01-01T00:00:00Z', validTo: null, source: 'Два самостоятельных договора', revokedAt: null, version: 1, updatedAt: NOW, createdBy: 'Владелец', updatedBy: 'Владелец' }];
  state.entities.push({ ...state.entities.find(item => item.id === 'roof-18')!, id: 'review1-roof-19', parentId: 'building-19' });
  for (const [id, entityId] of [['current-18', 'building-18'], ['current-19', 'building-19'], ['history-19', 'review1-roof-19'], ['termination-19', 'building-19'], ['explicit-19', 'building-19']]) {
    state.documents.push({ id, entityId, title: id, filename: id + '.txt', category: 'Основание', visibility: 'staff', uploadedAt: NOW, validUntil: null, mime: 'text/plain', size: 10, fileKey: 'review1/' + id, source: 'Синтетический оригинал', demo: false, version: 1 });
  }
  return state;
}
function input(): MandateInput { return { subjectId: SUBJECT.membership!.id, organizationId: 'org-manager', houseIds: ['building-18', 'building-19'], functionKind: 'representative', basisKind: 'other', basisDetails: 'Самостоятельные договоры №18 и №19', basisDate: '2026-12-01', validFrom: '2026-12-01', validTo: '2027-12-01', scope: 'Представление УК отдельно по каждому договору', restrictions: 'В пределах каждого договора', documentIds: ['current-18', 'current-19', 'history-19'], multiHouseBasis: 'Договор №18 по дому18 и отдельный договор №19 по дому19', delegationBasis: '', actingReason: '', actingCouncilBasis: '', parentPowerEndsOn: null }; }
function mutate(state: WorkspaceState, mutation: MandateMutation): WorkspaceState {
  const next = applyMandateMutation(state, OWNER, mutation, SUBJECT.membership, NOW).state;
  validateStoredMandates(next); assertMandatesAppendOnly(state, next); return next;
}

test('multi-house mandate keeps direct current historical termination and explicit file links without moving another house evidence', () => {
  const initial = fixture(), before = documentsForRecord(filterWorkspace(initial, OWNER), 'building-18', true).map(item => item.id);
  assert.deepEqual(before, ['current-18']);
  let state = mutate(initial, { action: 'mandate.create', version: 0, input: input(), clientSubmissionId: crypto.randomUUID() });
  const id = state.mandates![0].id;
  state = mutate(state, { action: 'mandate.update', id, version: 1, input: { ...input(), documentIds: ['current-18', 'current-19'] } });
  state = mutate(state, { action: 'mandate.terminate', id, version: 2, date: '2026-12-02', reason: 'Завершение двух самостоятельных договоров', documentIds: ['termination-19'] });
  state = applyMediaMutation(state, OWNER, { action: 'document.links', id: 'explicit-19', version: 1, linkedRecordIds: [id], reason: 'Дополнительное основание по дому19' }, NOW);
  for (const session of [OWNER, SUBJECT]) {
    const visible = filterWorkspace(state, session), original = structuredClone(visible), index = createDocumentAssociationIndex(visible);
    assert.deepEqual(index.documents('building-18', true).map(item => item.id), before);
    assert.deepEqual(index.documents('building-19', true).map(item => item.id), ['current-19', 'history-19', 'termination-19', 'explicit-19']);
    assert.deepEqual(index.documents(id).map(item => item.id), ['current-18', 'current-19', 'history-19', 'termination-19', 'explicit-19']);
    assert.deepEqual(index.documents(id, true).map(item => item.id), index.documents(id).map(item => item.id));
    for (const document of visible.documents) {
      const links = index.backlinks(document.id).filter(link => link.id === id);
      assert.ok(links.length, document.id);
      assert.ok(links.every(link => link.kind === 'mandate' && link.entityId === document.entityId), document.id);
    }
    assert.ok(index.backlinks('history-19').some(link => link.id === id && link.relationship === 'История материалов полномочий'));
    assert.ok(index.backlinks('termination-19').some(link => link.id === id && link.relationship === 'Основание прекращения полномочий'));
    assert.ok(index.backlinks('explicit-19').some(link => link.id === id && link.relationship === 'Связанный материал'));
    assert.deepEqual(visible, original, 'The association index does not mutate the projection.');
  }
});

test('owner retains an older two-house snapshot after current scope narrows without contaminating the first house package', () => {
  let state = mutate(fixture(), { action: 'mandate.create', version: 0, input: input(), clientSubmissionId: crypto.randomUUID() });
  const id = state.mandates![0].id;
  state = mutate(state, { action: 'mandate.update', id, version: 1, input: { ...input(), houseIds: ['building-18'], documentIds: ['current-18'], multiHouseBasis: '' } });
  const visible = filterWorkspace(state, OWNER);
  assert.deepEqual(documentsForRecord(visible, 'building-18', true).map(item => item.id), ['current-18']);
  assert.deepEqual(documentsForRecord(visible, id).map(item => item.id), ['current-18', 'current-19', 'history-19']);
  assert.ok(visible.mandates![0].history[0].snapshot?.houseIds.includes('building-19'));
});
