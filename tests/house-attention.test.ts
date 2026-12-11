import test from 'node:test';
import assert from 'node:assert/strict';
import type { DocumentRecord, Entity, WorkOrder, WorkspaceState } from '../lib/contracts.ts';
import { getAktauCalendarDate, getHouseAttention, houseAttentionDate } from '../lib/house-attention.ts';

const TODAY = '2026-11-27';
const entity = (id: string, typeId = 'equipment', parentId: string | null = 'house', data: Entity['data'] = {}): Entity => ({ id, typeId, parentId, data, name: id, description: '', address: '', status: 'active', visibility: 'staff', source: 'Паспорт', verified: false, updatedAt: TODAY, version: 1 });
const house = () => entity('house', 'geo_building', null);
const work = (id: string, entityId = 'house', dueDate = TODAY): WorkOrder => ({ id, entityId, dueDate, title: id, description: '', status: 'planned', priority: 'normal', contractorId: null, plannedAmount: 999999, actualAmount: 888888, acceptedAt: null, source: 'Задание', version: 1 });
const document = (id: string, entityId = 'house', validUntil: string | null = TODAY): DocumentRecord => ({ id, entityId, validUntil, title: id, category: 'Паспорт', filename: id + '.pdf', uploadedAt: TODAY, visibility: 'staff', source: 'Документ', fileKey: 'private/key', mime: 'application/pdf', size: 10, version: 1 });
const state = (entities: Entity[] = [house()]): WorkspaceState => ({ schemaVersion: 1, revision: 1, name: 'Дом', mode: 'demo', entities, relations: [], types: [], works: [], documents: [], tariffs: [], ledger: [], readings: [], audit: [] });
const collect = (input: WorkspaceState, houseId = 'house') => getHouseAttention(input, houseId, { now: TODAY });

test('attention uses the Aktau calendar, strict real dates and explicit timestamp timezones', () => {
  assert.equal(getAktauCalendarDate('2026-11-26T18:59:59.999Z'), '2026-11-26');
  assert.equal(getAktauCalendarDate('2026-11-26T19:00:00.000Z'), '2026-11-27');
  assert.equal(getAktauCalendarDate(new Date('2026-11-26T19:00:00Z')), '2026-11-27');
  assert.equal(getAktauCalendarDate('2026-11-27T00:00:00+05:00'), TODAY);
  assert.equal(getAktauCalendarDate(TODAY), TODAY);
  assert.equal(houseAttentionDate('2024-02-29'), '2024-02-29');
  for (const value of ['2026-02-29', '2026-02-30', '2026-13-01', '27.11.2026', '2026-1-01', '2026-11-27T00:00:00Z', '', null, 0, false]) assert.equal(houseAttentionDate(value), null);
  assert.throws(() => getAktauCalendarDate('2026-11-26T23:00:00'), RangeError);
  assert.throws(() => getAktauCalendarDate('2026-02-30'), RangeError);
  assert.throws(() => getAktauCalendarDate(new Date('invalid')), RangeError);
});

test('only known next dates are scheduled; original and profile meter date semantics stay distinct', () => {
  const input = state([
    house(), entity('meter', 'meter', 'house', { verificationDate: TODAY }),
    entity('profile', 'hop_meter_point', 'house', { verificationDate: '2026-11-20', nextVerification: '2026-11-28' }),
    entity('profile-last-only', 'hop_meter_point', 'house', { verificationDate: '2026-11-20' }),
    entity('roof', 'hop_roof_asset', 'house', { inspectionDate: TODAY, nextInspection: TODAY, warrantyUntil: TODAY }),
    entity('pipe', 'hop_network_asset', 'house', { testDate: TODAY, commissioned: TODAY, serviceDate: TODAY }),
    entity('equipment', 'equipment', 'house', { serviceDate: TODAY }),
    entity('service', 'hop_service_plan', 'house', { lastAcceptedService: TODAY, nextService: TODAY }),
    entity('plan', 'hop_maintenance_plan', 'house', { lastDone: TODAY, nextDue: TODAY }),
    entity('contract', 'hop_contract', 'house', { signedAt: TODAY, validFrom: TODAY, validTo: TODAY }),
    entity('safety', 'hop_safety_system', 'house', { lastTest: TODAY, nextTest: TODAY }),
    entity('environment', 'hop_environment_control', 'house', { observedAt: TODAY, nextReview: TODAY }),
    entity('financial-period', 'hop_house_report', 'house', { periodTo: TODAY }),
  ]);
  const items = collect(input).items;
  assert.equal(items.length, 9);
  assert.equal(items.find(item => item.entityId === 'meter')?.fieldKey, 'verificationDate');
  assert.equal(items.find(item => item.entityId === 'profile')?.fieldKey, 'nextVerification');
  assert.ok(!items.some(item => ['profile-last-only', 'pipe', 'financial-period'].includes(item.entityId)));
  assert.equal(items.filter(item => item.entityId === 'roof').length, 1);
});

test('overdue, today and thirty-day horizon use calendar dates, including the boundary day', () => {
  const input = state();
  input.works = [work('overdue', 'house', '2026-11-26'), work('today'), work('day30', 'house', '2026-12-27'), work('day31', 'house', '2026-12-28')];
  const result = getHouseAttention(input, 'house', { now: '2026-11-26T19:00:00Z' });
  assert.deepEqual(result.counts, { overdue: 1, today: 1, upcoming: 1 });
  assert.equal(result.scheduledCount, 4);
  assert.deepEqual(result.items.map(item => [item.workId, item.daysRemaining, item.bucket]), [['overdue', -1, 'overdue'], ['today', 0, 'today'], ['day30', 30, 'upcoming']]);
  assert.equal(getHouseAttention(input, 'house', { now: TODAY, horizonDays: 0 }).items.length, 2);
  assert.equal(getHouseAttention(input, 'house', { now: TODAY, horizonDays: NaN }).horizonDays, 30);
});

test('completed, accepted and voided work is excluded; operational summaries carry no amounts or file secrets', () => {
  const input = state();
  input.works = [work('planned'), { ...work('progress'), status: 'in_progress' }, { ...work('acceptance'), status: 'acceptance' }, { ...work('completed'), status: 'completed' }, { ...work('accepted'), acceptedAt: TODAY }, Object.assign(work('voided'), { voidedAt: TODAY })];
  input.documents = [document('document'), Object.assign(document('void-document'), { voidedAt: TODAY })];
  const items = collect(input).items;
  assert.deepEqual(items.filter(item => item.kind === 'work').map(item => item.workId).sort(), ['acceptance', 'planned', 'progress']);
  assert.deepEqual(items.filter(item => item.kind === 'document').map(item => item.documentId), ['document']);
  const serialized = JSON.stringify(items);
  assert.ok(!serialized.includes('999999') && !serialized.includes('888888') && !serialized.includes('private/key'));
});

test('closed defects, archived branches and voided entities produce no pending deadlines', () => {
  const input = state([
    house(), entity('open', 'hop_defect', 'house', { targetDate: TODAY, caseStatus: 'В работе' }),
    entity('closed', 'hop_defect', 'house', { targetDate: TODAY, closedAt: TODAY }),
    entity('closed-by-status', 'hop_defect', 'house', { targetDate: TODAY, caseStatus: 'Закрыто по акту' }),
    entity('not-confirmed', 'hop_defect', 'house', { targetDate: TODAY, caseStatus: 'Не подтверждено по акту' }),
    { ...entity('archived', 'equipment', 'house', { serviceDate: TODAY }), status: 'archived' },
    entity('archived-child', 'equipment', 'archived', { serviceDate: TODAY }),
    entity('void', 'equipment', 'house', { serviceDate: TODAY, voidedAt: TODAY }),
  ]);
  input.works.push(work('archived-work', 'archived'), work('archived-child-work', 'archived-child'));
  assert.deepEqual(collect(input).items.map(item => item.entityId), ['open']);
});

test('house scope excludes other buildings, orphan entities, foreign documents and indirect shared branches', () => {
  const input = state([
    house(), entity('own', 'equipment', 'house', { serviceDate: TODAY }),
    entity('other-house', 'building', null), entity('foreign', 'equipment', 'other-house', { serviceDate: TODAY }),
    entity('nested-house', 'building', 'house'), entity('nested-foreign', 'equipment', 'nested-house', { serviceDate: TODAY }),
    entity('orphan', 'equipment', 'hidden-parent', { serviceDate: TODAY }),
    entity('shared', 'equipment', null, { serviceDate: TODAY }),
    entity('shared-child', 'equipment', 'shared', { serviceDate: TODAY }),
    entity('indirect', 'equipment', null, { serviceDate: TODAY }),
  ]);
  input.relations = [
    { id: 'direct', fromId: 'shared', toId: 'house', type: 'supplies', label: '', source: '' },
    { id: 'indirect', fromId: 'indirect', toId: 'shared', type: 'supplies', label: '', source: '' },
    { id: 'adjacent-house', fromId: 'other-house', toId: 'house', type: 'adjacent', label: '', source: '' },
  ];
  input.documents = [document('own-doc', 'own'), document('foreign-doc', 'foreign'), document('shared-doc', 'shared')];
  input.works = [work('own-work', 'own'), work('shared-work', 'shared'), work('foreign-work', 'foreign')];
  const result = collect(input);
  assert.deepEqual([...new Set(result.items.map(item => item.entityId))].sort(), ['own', 'shared']);
  assert.deepEqual(result.items.filter(item => item.shared).map(item => item.kind).sort(), ['record', 'work']);
  assert.deepEqual(result.items.filter(item => item.kind === 'document').map(item => item.documentId), ['own-doc']);
  // Already-filtered state is authoritative: a relation cannot restore absent data.
  input.entities = input.entities.filter(item => item.id !== 'shared');
  assert.ok(!collect(input).items.some(item => item.entityId === 'shared'));
});

test('shared equipment requires an active dated relation and never expands via an organization or contract', () => {
  const input = state([house()]);
  const links = [
    { id: 'active', validFrom: '2026-11-01', validTo: TODAY },
    { id: 'expired', validTo: '2026-11-26' },
    { id: 'future', validFrom: '2026-11-28' },
    { id: 'invalid', validTo: '2026-02-30' },
    { id: 'unbounded' },
  ];
  for (const link of links) {
    input.entities.push(entity(link.id, 'equipment', null, { serviceDate: TODAY }));
    input.relations.push({ ...link, fromId: link.id, toId: 'house', type: 'serves', label: '', source: '' });
  }
  input.entities.push(entity('organization', 'organization', null, { serviceDate: TODAY }), entity('contract', 'hop_contract', null, { validTo: TODAY }), entity('owned-only', 'equipment', null, { serviceDate: TODAY }));
  input.relations.push({ id: 'org', fromId: 'organization', toId: 'house', type: 'serves', label: '', source: '' }, { id: 'contract', fromId: 'contract', toId: 'house', type: 'serves', label: '', source: '' }, { id: 'owns', fromId: 'house', toId: 'owned-only', type: 'owns', label: '', source: '' });
  assert.deepEqual(collect(input).items.map(item => item.entityId), ['active', 'unbounded']);
});

test('cycles terminate, dates sort deterministically, inputs stay unchanged and missing houses stay empty', () => {
  const input = state([{ ...house(), parentId: 'cycle' }, entity('cycle', 'equipment', 'house', { serviceDate: TODAY }), entity('second', 'equipment', 'cycle', { serviceDate: '2026-11-26' })]);
  const before = structuredClone(input);
  const result = collect(input);
  assert.deepEqual(result.items.map(item => item.entityId), ['second', 'cycle']);
  assert.deepEqual(input, before);
  assert.equal(collect(input, 'missing').scheduledCount, 0);
  assert.equal(collect(input, 'cycle').scheduledCount, 0);
  assert.equal(getHouseAttention(undefined, undefined, { now: TODAY }).items.length, 0);
  input.entities[0].status = 'archived';
  assert.equal(collect(input).scheduledCount, 0);
});

test('absence of dates remains different from scheduled obligations beyond the horizon', () => {
  const input = state([house(), entity('next-year', 'equipment', 'house', { serviceDate: '2027-01-01' })]);
  assert.equal(collect(input).items.length, 0);
  assert.equal(collect(input).scheduledCount, 1);
  input.entities[1].data = { serviceDate: 'после ремонта' };
  assert.equal(collect(input).scheduledCount, 0);
});
