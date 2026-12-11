import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import { applyRequestMutation } from '../lib/requests.ts';
import { applyMediaMutation } from '../lib/publications.ts';
import { createDocumentAssociationIndex, mediaRecordReferences } from '../lib/document-links.ts';
import { filterWorkspace } from '../lib/workspace-policy.ts';
import { buildRecordExport, recordExportCsv } from '../lib/record-export.ts';
import type { SectionKey, WorkspaceState } from '../lib/contracts.ts';
import type { RequestMutation } from '../lib/request-contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';

const NOW = '2026-12-01T10:00:00.000Z', SPACE = 'ws_' + 'c'.repeat(32), DOCUMENT = 'request-link-original';
const OWNER: WorkspaceSession = { principalId: 'link-owner', ownerId: 'link-owner', email: 'owner@example.test', actor: 'Владелец', workspaceId: SPACE, isOwner: true, membership: null };
function member(name: string, manager = false): WorkspaceSession {
  const membership = { id: `link-member-${name}`, workspaceId: SPACE, principalId: `link-principal-${name}`, email: `${name}@example.test`, organizationId: manager ? 'org-manager' : null, role: manager ? 'manager' as const : 'resident' as const, entityIds: ['building-18'], modules: ['overview', 'works', 'documents'] as SectionKey[], validFrom: '2020-01-01T00:00:00Z', validTo: null, revokedAt: null, version: 1, createdBy: OWNER.principalId };
  return { ...OWNER, isOwner: false, principalId: membership.principalId, email: membership.email, actor: membership.email, membership };
}
const APPLICANT = member('applicant'), NEIGHBOR = member('neighbor'), HANDLER = member('handler', true);
function fixture(): { state: WorkspaceState; requestId: string } {
  let state = createSeedState();
  state.organizationAssignments = [{ id: 'link-organization-assignment', organizationId: 'org-manager', entityIds: ['building-18'], modules: ['overview', 'works', 'documents'], validFrom: '2020-01-01T00:00:00Z', validTo: null, source: 'Проверочное основание', revokedAt: null, version: 1, updatedAt: NOW, createdBy: 'Владелец', updatedBy: 'Владелец' }];
  state.documents.push({ id: DOCUMENT, entityId: 'building-18', title: 'Доступная копия протокола', category: 'Протокол', filename: 'copy.txt', uploadedAt: NOW, validUntil: null, visibility: 'members', source: 'Подготовленный файл', fileKey: 'test/request-link-original', mime: 'text/plain', size: 10, version: 1 });
  function mutate(mutation: RequestMutation, session: WorkspaceSession) { state = applyRequestMutation(state, session, mutation, [HANDLER.membership!], NOW, APPLICANT.membership).state; }
  mutate({ action: 'request.submit', version: 0, input: { entityId: 'building-18', kind: 'protocol_copy', title: 'Приватный запрос заявителя на протокол', text: 'Прошу разрешённую копию протокола.', applicantRelation: 'owner', relationBasis: 'Заявленные сведения проверяются отдельно.' } }, APPLICANT);
  const requestId = state.requests![0].id;
  mutate({ action: 'request.assign', id: requestId, version: 1, assigneeId: HANDLER.membership!.id, dueDate: '2026-12-08', deadlineBasis: 'Календарь и основание проверены ответственным.', reason: 'Назначение ответственного' }, OWNER);
  mutate({ action: 'request.basis.review', id: requestId, version: 2, decision: 'confirmed', reason: 'Проверены заявитель, требование и разрешённый состав копии.' }, HANDLER);
  mutate({ action: 'request.respond', id: requestId, version: 3, text: 'Подготовленный файл доступен по ссылке.', documentIds: [DOCUMENT] }, HANDLER);
  return { state, requestId };
}

test('owner applicant and current handler have both document-to-request and request-to-document associations', () => {
  const { state, requestId } = fixture();
  for (const session of [OWNER, APPLICANT, HANDLER]) {
    const projected = filterWorkspace(state, session), index = createDocumentAssociationIndex(projected);
    assert.ok(mediaRecordReferences(projected).some(item => item.id === requestId && item.kind === 'request'));
    assert.deepEqual(index.backlinks(DOCUMENT).filter(item => item.id === requestId).map(item => ({ id: item.id, kind: item.kind, relationship: item.relationship })), [{ id: requestId, kind: 'request', relationship: 'Документ ответа на обращение' }]);
    assert.deepEqual(index.documents(requestId).map(item => item.id), [DOCUMENT]);
  }
});

test('same-house neighbor may read the document without learning a private request through direct links or exports', () => {
  const { state: initial, requestId } = fixture();
  const state = applyMediaMutation(initial, OWNER, { action: 'document.links', id: DOCUMENT, version: 1, linkedRecordIds: [requestId], reason: 'Связать доступный документ с приватным обращением' }, NOW);
  for (const session of [OWNER, APPLICANT]) assert.deepEqual(filterWorkspace(state, session).documents.find(item => item.id === DOCUMENT)?.linkedRecordIds, [requestId]);
  const projection = filterWorkspace(state, NEIGHBOR), document = projection.documents.find(item => item.id === DOCUMENT)!;
  assert.ok(document); assert.deepEqual(document.linkedRecordIds, []);
  assert.equal(mediaRecordReferences(projection).some(item => item.id === requestId), false);
  assert.equal(createDocumentAssociationIndex(projection).backlinks(DOCUMENT).some(item => item.kind === 'request'), false);
  const exported = buildRecordExport(projection, DOCUMENT, { workspaceId: SPACE, exportedAt: NOW });
  for (const output of [JSON.stringify(document), JSON.stringify(exported), recordExportCsv(exported)]) {
    assert.equal(output.includes(requestId), false); assert.equal(output.includes('Приватный запрос заявителя на протокол'), false);
  }
});

test('losing document access keeps authorized correspondence but removes file associations and old file IDs', () => {
  const { state, requestId } = fixture();
  const narrowed = { ...APPLICANT, membership: { ...APPLICANT.membership!, modules: ['overview', 'works'] as SectionKey[] } };
  const projection = filterWorkspace(state, narrowed), index = createDocumentAssociationIndex(projection);
  assert.ok(projection.requests?.some(item => item.id === requestId)); assert.equal(projection.documents.some(item => item.id === DOCUMENT), false);
  assert.deepEqual(index.backlinks(DOCUMENT), []); assert.deepEqual(index.documents(requestId), []);
  assert.equal(JSON.stringify(projection.requests).includes(DOCUMENT), false);
  assert.throws(() => buildRecordExport(projection, DOCUMENT, { workspaceId: SPACE, exportedAt: NOW }), { code: 'NOT_FOUND' });
});
