import test from 'node:test';
import assert from 'node:assert/strict';
import type { Mutation, WorkspaceMeta, WorkspaceState, WorkInboxItem } from '../lib/contracts.ts';
import type { GovernanceInstruction, GovernanceNotice } from '../lib/governance-contracts.ts';
import type { HouseRequest, RequestNotice, RequestPermissions } from '../lib/request-contracts.ts';
import { createSeedState } from '../lib/seed.ts';
import { maySendRequestMutation, personalInbox } from '../lib/personal-inbox.ts';

const NOW = '2026-12-01T12:00:00.000Z';
const permission: RequestPermissions = { assign: false, reviewBasis: false, requestInfo: false, supplement: true, respond: false, close: true, reopen: true };
function fixture() {
  const state: WorkspaceState = createSeedState();
  const workId = state.works[0].id;
  state.governanceInstructions = [{ id: 'instruction-one' } as GovernanceInstruction];
  state.requests = [{ id: 'request-one' } as HouseRequest];
  const shared = { id: 'notice-same-id', entityId: 'building-18', title: 'Доступная запись', detail: 'Действие в кабинете', at: NOW, readAt: null, severity: 'info' as const };
  const work: WorkInboxItem = { ...shared, workId, kind: 'assigned', actionable: true };
  const governance: GovernanceNotice = { ...shared, instructionId: 'instruction-one', dueDate: null };
  const request: RequestNotice = { ...shared, requestId: 'request-one', kind: 'info_requested', actionable: true };
  const meta: WorkspaceMeta = {
    canWrite: false, storage: 'cloud', signedIn: true, userLabel: 'Участник', role: 'viewer', demonstration: true,
    workInbox: { items: [work], unreadCount: 1, generatedAt: NOW },
    governance: { createEntityIds: [], instructions: {}, meetings: {}, inbox: { items: [governance], unreadCount: 1, generatedAt: NOW } },
    requests: { createEntityIds: ['building-18'], permissions: { 'request-one': permission }, generatedAt: NOW, inbox: { items: [request], unreadCount: 1, generatedAt: NOW } },
  };
  return { state, meta, work, governance, request };
}

test('mixed notice IDs retain distinct keys and their exact read-action route', () => {
  const { state, meta } = fixture();
  const items = personalInbox(state, meta);
  assert.equal(items.length, 3);
  assert.equal(new Set(items.map(item => item.key)).size, 3);
  const routes = Object.fromEntries(items.map(item => [item.category, { action: item.readAction, id: item.id, recordId: item.recordId }]));
  assert.deepEqual(routes, {
    work: { action: 'inbox.read', id: 'notice-same-id', recordId: state.works[0].id },
    governance: { action: 'governance.inbox.read', id: 'notice-same-id', recordId: 'instruction-one' },
    request: { action: 'request.inbox.read', id: 'notice-same-id', recordId: 'request-one' },
  });
});

test('notices for records removed from current authorized projection disappear in all categories', () => {
  const { state, meta } = fixture();
  state.works = []; state.governanceInstructions = []; state.requests = [];
  assert.deepEqual(personalInbox(state, meta), []);
});

test('unread and severity order stays stable without changing server read receipts', () => {
  const { state, meta } = fixture();
  meta.workInbox!.items[0].severity = 'danger';
  meta.workInbox!.items[0].readAt = NOW;
  meta.requests!.inbox.items[0].severity = 'warning';
  const before = structuredClone(meta);
  const items = personalInbox(state, meta);
  assert.deepEqual(items.map(item => item.category), ['request', 'governance', 'work']);
  assert.deepEqual(meta, before);
  assert.equal(items.filter(item => !item.readAt).length, 2);
});

test('legacy workspaces without optional request or governance metadata remain usable', () => {
  const { state, meta } = fixture();
  delete state.requests; delete state.governanceInstructions; delete meta.requests; delete meta.governance;
  assert.equal(personalInbox(state, meta).length, 1);
  delete meta.workInbox;
  assert.deepEqual(personalInbox(state, meta), []);
});

test('a resident can submit only to server-listed houses and mark only their projected request notices', () => {
  const { meta } = fixture();
  const submit: Extract<Mutation, { action: 'request.submit' }> = { action: 'request.submit', version: 0, input: { entityId: 'building-18', kind: 'general', title: 'Вопрос', text: 'Описание', applicantRelation: 'other', relationBasis: 'Основание' } };
  assert.equal(meta.canWrite, false);
  assert.equal(maySendRequestMutation(meta, submit), true);
  assert.equal(maySendRequestMutation(meta, { ...submit, input: { ...submit.input, entityId: 'building-19' } }), false);
  assert.equal(maySendRequestMutation(meta, { action: 'request.inbox.read', id: 'notice-same-id', read: true }), true);
  assert.equal(maySendRequestMutation(meta, { action: 'request.inbox.read', id: 'another-person-notice', read: true }), false);
});

test('request capability exceptions never grant reviewer or unrelated workspace mutations', () => {
  const { meta } = fixture();
  assert.equal(maySendRequestMutation(meta, { action: 'request.supplement', id: 'request-one', version: 2, text: 'Уточнение' }), true);
  assert.equal(maySendRequestMutation(meta, { action: 'request.close', id: 'request-one', version: 2, text: 'Получено' }), true);
  assert.equal(maySendRequestMutation(meta, { action: 'request.respond', id: 'request-one', version: 2, text: 'Чужой ответ' }), false);
  assert.equal(maySendRequestMutation(meta, { action: 'request.basis.review', id: 'request-one', version: 2, decision: 'confirmed', reason: 'Самопроверка' }), false);
  assert.equal(maySendRequestMutation(meta, { action: 'request.supplement', id: 'request-hidden', version: 2, text: 'Уточнение' }), false);
  assert.equal(maySendRequestMutation(meta, { action: 'entity.update', id: 'building-18', version: 2, patch: { name: 'Изменение дома' } }), false);
  delete meta.requests;
  assert.equal(maySendRequestMutation(meta, { action: 'request.supplement', id: 'request-one', version: 2, text: 'Уточнение' }), false);
});
