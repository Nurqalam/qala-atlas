import test from 'node:test';
import assert from 'node:assert/strict';
import type { WorkResponsibility, WorkspaceState } from '../lib/contracts.ts';
import { labelAssignedOrganizations } from '../lib/participant-labels.ts';
import { loadParticipantOrganizations, type SqlDatabase } from '../lib/membership-store.ts';

const responsibility = (overrides: Partial<WorkResponsibility> = {}): WorkResponsibility => ({
  executorId: 'member-ksk', executorLabel: 'ksk@synthetic.invalid',
  reviewerId: 'owner', reviewerLabel: 'Владелец пространства',
  reviewerDeputyId: 'member-lift', reviewerDeputyLabel: 'lift@synthetic.invalid',
  reviewDueDate: '2026-12-24', updatedAt: '2026-12-11T00:00:00.000Z', updatedBy: 'Владелец', reason: 'Назначение', ...overrides,
});
const state = (value: WorkResponsibility | undefined) => ({ works: [{ id: 'work-1', title: 'Т-2 · устранение утечки ввода', responsibility: value }] }) as unknown as WorkspaceState;
const organizations = { 'member-ksk': 'ORG-KSK', 'member-lift': 'ORG-LIFT' };

test('assigned participants are named by their organization instead of the account email', () => {
  const names = new Map([['ORG-KSK', 'КСК «Каспий-Тест»'], ['ORG-LIFT', 'Учебная лифтовая организация']]);
  const result = labelAssignedOrganizations(state(responsibility()), organizations, names).works[0].responsibility!;
  assert.equal(result.executorLabel, 'КСК «Каспий-Тест»');
  assert.equal(result.reviewerDeputyLabel, 'Учебная лифтовая организация');
  assert.equal(result.reviewerLabel, 'Владелец пространства', 'The owner is not a membership and keeps its label');
  assert.equal(result.executorId, 'member-ksk', 'Identifiers are untouched');
});

test('an organization the reader does not receive keeps the stored label', () => {
  const result = labelAssignedOrganizations(state(responsibility()), organizations, new Map([['ORG-KSK', 'КСК «Каспий-Тест»']])).works[0].responsibility!;
  assert.equal(result.executorLabel, 'КСК «Каспий-Тест»');
  assert.equal(result.reviewerDeputyLabel, 'lift@synthetic.invalid');
});

test('hidden participants stay hidden and unchanged state is returned as is', () => {
  const names = new Map([['ORG-KSK', 'КСК «Каспий-Тест»']]);
  const restricted = state(responsibility({ executorId: null, executorLabel: null, reviewerId: null, reviewerLabel: null, reviewerDeputyId: null, reviewerDeputyLabel: null, participantsRestricted: true }));
  assert.equal(labelAssignedOrganizations(restricted, organizations, names), restricted);
  const unassigned = state(undefined);
  assert.equal(labelAssignedOrganizations(unassigned, organizations, names), unassigned);
  const original = state(responsibility());
  assert.equal(labelAssignedOrganizations(original, undefined, names), original, 'Without a server map nothing changes');
  labelAssignedOrganizations(original, organizations, names);
  assert.equal(original.works[0].responsibility!.executorLabel, 'ksk@synthetic.invalid', 'The stored record is not mutated');
});

test('a request names its assignee by organization in the card and in the assignment history', () => {
  const request = { id: 'request-1', assigneeId: 'member-ksk', assigneeLabel: 'ksk@synthetic.invalid', history: [
    { id: 'h-1', kind: 'submitted', text: 'Следы влаги у соединения.' },
    { id: 'h-2', kind: 'assigned', text: 'Назначен исполнитель', assigneeId: 'member-lift', assigneeLabel: 'lift@synthetic.invalid' },
    { id: 'h-3', kind: 'assigned', text: 'Назначен исполнитель', assigneeId: 'member-ksk', assigneeLabel: 'ksk@synthetic.invalid' },
  ] };
  const original = { works: [], requests: [request] } as unknown as WorkspaceState;
  const result = labelAssignedOrganizations(original, organizations, new Map([['ORG-KSK', 'КСК «Каспий-Тест»']])).requests![0];
  assert.equal(result.assigneeLabel, 'КСК «Каспий-Тест»');
  assert.deepEqual(result.history.map(entry => entry.assigneeLabel), [undefined, 'lift@synthetic.invalid', 'КСК «Каспий-Тест»'],
    'History is relabeled per entry; an organization this reader does not receive keeps the stored label');
  assert.equal(result.assigneeId, 'member-ksk', 'Identifiers are untouched');
  assert.equal(request.assigneeLabel, 'ksk@synthetic.invalid', 'The stored request is not mutated');
  assert.equal(request.history[2].assigneeLabel, 'ksk@synthetic.invalid');
  const owner = { works: [], requests: [{ ...request, assigneeId: 'owner', assigneeLabel: 'Владелец пространства', history: [] }] } as unknown as WorkspaceState;
  assert.equal(labelAssignedOrganizations(owner, organizations, new Map([['ORG-KSK', 'КСК «Каспий-Тест»']])), owner, 'The owner keeps its label');
});

test('participant organizations are read for one workspace without emails or principals', async () => {
  const seen: { sql: string; values: unknown[] } = { sql: '', values: [] };
  const db = { prepare(sql: string) { seen.sql = sql; return { bind(...values: unknown[]) { seen.values = values; return this; },
    async all() { return { results: [{ id: 'member-ksk', organization_id: 'ORG-KSK' }] }; } }; } } as unknown as SqlDatabase;
  assert.deepEqual(await loadParticipantOrganizations(db, 'ws_1'), { 'member-ksk': 'ORG-KSK' });
  assert.match(seen.sql, /SELECT id,organization_id FROM workspace_members WHERE workspace_id=\?/);
  assert.deepEqual(seen.values, ['ws_1']);
});
