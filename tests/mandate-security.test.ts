import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import type { WorkspaceState, SectionKey, WorkspaceMeta } from '../lib/contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';
import type { MandateInput, MandateMutation } from '../lib/mandate-contracts.ts';
import { applyMandateMutation, mandateMeta } from '../lib/mandates.ts';
import { filterWorkspace } from '../lib/workspace-policy.ts';
import { applyMediaMutation } from '../lib/publications.ts';
import { documentBacklinks, mediaRecordReferences } from '../lib/document-links.ts';
import { buildRecordExport, recordExportCsv } from '../lib/record-export.ts';
import { personalInbox } from '../lib/personal-inbox.ts';
import { assertMandateOriginals } from '../lib/mandate-server.ts';

const NOW = '2026-12-02T10:00:00.000Z', SPACE = 'ws_' + 'd'.repeat(32);
const FILE = 'mandate-private-file', SECRET = 'private-mandate-basis-unique-sentinel';
const OWNER: WorkspaceSession = { principalId: 'mandate-owner', ownerId: 'mandate-owner', email: 'owner@example.test', actor: 'Владелец', workspaceId: SPACE, isOwner: true, membership: null };
function member(name: string): WorkspaceSession {
  const membership = { id: `mandate-member-${name}`, workspaceId: SPACE, principalId: `mandate-principal-${name}`, email: `${name}@example.test`, organizationId: 'org-manager', role: 'manager' as const, entityIds: ['building-18'], modules: ['overview', 'works', 'documents'] as SectionKey[], validFrom: '2020-01-01T00:00:00Z', validTo: null, revokedAt: null, version: 1, createdBy: OWNER.principalId };
  return { ...OWNER, isOwner: false, principalId: membership.principalId, email: membership.email, actor: membership.email, membership };
}
const SUBJECT = member('subject'), COLLEAGUE = member('colleague');
const input = (): MandateInput => ({ subjectId: SUBJECT.membership!.id, organizationId: 'org-manager', houseIds: ['building-18'], functionKind: 'chair', basisKind: 'meeting', basisDetails: SECRET, basisDate: '2026-12-01', validFrom: '2026-12-01', validTo: '2029-12-01', scope: 'Представление интересов в объёме решения', restrictions: 'По условиям решения', documentIds: [FILE], multiHouseBasis: '', delegationBasis: '', actingReason: '', actingCouncilBasis: '', parentPowerEndsOn: null });
function fixture() {
  let state = createSeedState();
  state.organizationAssignments = [{ id: 'mandate-assignment', organizationId: 'org-manager', entityIds: ['building-18'], modules: ['overview', 'works', 'documents'], validFrom: '2020-01-01T00:00:00Z', validTo: null, source: 'Синтетическое закрепление', revokedAt: null, version: 1, updatedAt: NOW, createdBy: 'Владелец', updatedBy: 'Владелец' }];
  state.documents.push({ id: FILE, entityId: 'building-18', title: 'Оригинал решения', category: 'Протокол', filename: 'mandate.txt', uploadedAt: NOW, validUntil: null, visibility: 'staff', source: 'Синтетический файл', fileKey: 'test/mandate-original', mime: 'text/plain', size: 10, version: 1, demo: false });
  state = applyMandateMutation(state, SUBJECT, { action: 'mandate.create', version: 0, input: input(), clientSubmissionId: 'ba51e0c7-2d82-419d-9314-94ebc473e4fc' }, SUBJECT.membership, NOW).state;
  return { state, id: state.mandates![0].id };
}

test('private mandate cannot be discovered through same-house document links, backlinks, export, audit or notices', () => {
  const { state: initial, id } = fixture();
  const state = applyMediaMutation(initial, OWNER, { action: 'document.links', id: FILE, version: 1, linkedRecordIds: [id], reason: 'Связь исходного документа с делом' }, NOW);
  for (const session of [OWNER, SUBJECT]) {
    const visible = filterWorkspace(state, session);
    assert.ok(visible.mandates?.some(item => item.id === id));
    assert.ok(documentBacklinks(visible, FILE).some(item => item.id === id));
    assert.equal(JSON.stringify(visible.mandates).includes(SUBJECT.principalId), false);
  }
  const visible = filterWorkspace(state, COLLEAGUE);
  assert.ok(visible.documents.some(item => item.id === FILE), 'The colleague independently has file access.');
  assert.deepEqual(visible.documents.find(item => item.id === FILE)?.linkedRecordIds, []);
  assert.equal(mediaRecordReferences(visible).some(item => item.id === id), false);
  assert.equal(documentBacklinks(visible, FILE).some(item => item.kind === 'mandate'), false);
  const exported = buildRecordExport(visible, FILE, { workspaceId: SPACE, exportedAt: NOW });
  for (const output of [JSON.stringify(visible), JSON.stringify(exported), recordExportCsv(exported), JSON.stringify(mandateMeta(state, COLLEAGUE, NOW))]) {
    for (const hidden of [id, SECRET, SUBJECT.principalId, SUBJECT.membership!.id]) assert.equal(output.includes(hidden), false, hidden);
  }
});

test('document permission loss projects every historical attachment away without deleting the stored original or history', () => {
  const { state: draft, id } = fixture();
  const state = applyMandateMutation(draft, SUBJECT, { action: 'mandate.submit', id, version: 1 }, SUBJECT.membership, NOW).state;
  const before = structuredClone(state);
  const session = { ...SUBJECT, membership: { ...SUBJECT.membership!, modules: ['overview'] as SectionKey[] } };
  const visible = filterWorkspace(state, session);
  assert.ok(visible.mandates?.some(item => item.id === id));
  assert.equal(JSON.stringify(visible.mandates).includes(FILE), false);
  assert.deepEqual(documentBacklinks(visible, FILE), []);
  assert.deepEqual(state, before);
  assert.equal(state.mandates![0].documentIds[0], FILE);
});

test('organization change removes private record, permissions, receipts and inbox while owner retains history', () => {
  const { state: draft, id } = fixture();
  const state = applyMandateMutation(draft, SUBJECT, { action: 'mandate.submit', id, version: 1 }, SUBJECT.membership, NOW).state;
  const changed = { ...SUBJECT, membership: { ...SUBJECT.membership!, organizationId: 'org-other', version: 2 } };
  const meta = mandateMeta(state, changed, NOW);
  assert.equal(filterWorkspace(state, changed).mandates?.length || 0, 0);
  assert.equal(meta.permissions[id], undefined);
  assert.equal(meta.inbox.items.some(item => item.mandateId === id), false);
  assert.ok(filterWorkspace(state, OWNER).mandates?.some(item => item.id === id));
  const ownerMeta = mandateMeta(state, OWNER, NOW, [changed.membership]);
  assert.deepEqual(ownerMeta.effectiveHouseIds[id], []);
  assert.equal(ownerMeta.technicalAccess[id].state, 'unavailable');
});

test('personal inbox includes only authorized mandate notices and uses the dedicated personal receipt action', () => {
  const { state: draft, id } = fixture();
  const state = applyMandateMutation(draft, SUBJECT, { action: 'mandate.submit', id, version: 1 }, SUBJECT.membership, NOW).state;
  const meta = { canWrite: true, storage: 'cloud', signedIn: true, userLabel: 'Владелец', role: 'owner', demonstration: true, mandates: mandateMeta(state, OWNER, NOW) } as WorkspaceMeta;
  const notice = personalInbox(filterWorkspace(state, OWNER), meta).find(item => item.recordId === id);
  assert.ok(notice); assert.equal(notice.category, 'mandate'); assert.equal(notice.readAction, 'mandate.inbox.read');
  assert.equal(personalInbox(filterWorkspace(state, COLLEAGUE), meta).some(item => item.recordId === id), false);
});

test('original attachment verification checks actual object existence and never examines R2 for an inbox read', async () => {
  const { state, id } = fixture();
  const mutation: MandateMutation = { action: 'mandate.submit', id, version: 1 };
  const calls: string[] = [];
  await assertMandateOriginals(state, mutation, { async head(key) { calls.push(key); return { key }; } });
  assert.deepEqual(calls, ['test/mandate-original']);
  await assert.rejects(assertMandateOriginals(state, mutation, { async head() { return null; } }), { status: 422, code: 'MANDATE_ORIGINAL_MISSING' });
  await assert.rejects(assertMandateOriginals(state, mutation, undefined), { status: 503 });
  await assertMandateOriginals(state, { action: 'mandate.inbox.read', id: 'notice', read: true }, { async head() { throw new Error('Must not read files'); } });
  await assertMandateOriginals(state, { action: 'mandate.review', id, version: 1, decision: 'returned', reason: 'Нужно восстановить отсутствующий оригинал.' }, { async head() { throw new Error('A missing original must not prevent returning materials'); } });
});

test('reading a legacy v0.19 state does not inject mandate collections or change its serialized data', () => {
  const state: WorkspaceState = createSeedState(), bytes = JSON.stringify(state);
  for (const session of [OWNER, SUBJECT, COLLEAGUE]) {
    const projected = filterWorkspace(state, session);
    for (const key of ['mandates', 'mandateEvents', 'mandateReceipts']) assert.equal(Object.hasOwn(projected, key), false);
    mandateMeta(state, session, NOW);
  }
  assert.equal(JSON.stringify(state), bytes);
});
