import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMutation, DomainError } from '../lib/domain.ts';
import { createSeedState } from '../lib/seed.ts';
import { houseOperationTypes } from '../lib/house-operations-catalog.ts';
import type { Entity, Mutation, WorkspaceState } from '../lib/contracts.ts';

const NOW = '2026-11-26T18:30:00.000Z';
const actor = 'Оператор испытания';
type CreateEntity = Omit<Entity, 'id' | 'version' | 'updatedAt' | 'verified'>;

function readyState(): WorkspaceState {
  const state = createSeedState();
  state.types.push(...structuredClone(houseOperationTypes));
  return state;
}
function entity(typeId: string, parentId: string | null, data: Entity['data'] = {}): CreateEntity {
  return { typeId, parentId, name: typeId === 'hop_estimate' ? 'Смета по документу' : 'Позиция по документу',
    address: '', description: '', status: 'planned', visibility: 'staff',
    source: 'Предоставленный документ для проверки иерархии', data };
}
function create(state: WorkspaceState, value: CreateEntity) {
  const next = applyMutation(state, { action: 'entity.create', entity: value }, actor, NOW);
  return { state: next, record: next.entities.at(-1)! };
}
function unchangedAfterReject(state: WorkspaceState, mutation: Mutation, code: DomainError['code'] = 'VALIDATION') {
  const before = structuredClone(state), inputBefore = structuredClone(mutation);
  assert.throws(() => applyMutation(state, mutation, actor, NOW), (error: unknown) => error instanceof DomainError && error.code === code);
  assert.deepEqual(state, before, 'Rejected mutation must preserve objects, revision, audit and financial records');
  assert.deepEqual(mutation, inputBefore, 'Caller input must remain unchanged');
}

test('domain creation attaches an estimate line to an actual estimate without altering input or financial records', () => {
  const estimate = create(readyState(), entity('hop_estimate', 'building-18'));
  const before = structuredClone(estimate.state);
  const input = entity('hop_estimate_line', estimate.record.id, { item: 'Работа из сметы', quantity: 2, lineTotal: 500 });
  const inputBefore = structuredClone(input);
  const line = create(estimate.state, input);
  assert.deepEqual(estimate.state, before); assert.deepEqual(input, inputBefore);
  assert.equal(line.record.parentId, estimate.record.id); assert.equal(line.record.typeId, 'hop_estimate_line');
  assert.equal(line.record.verified, false); assert.equal(line.record.data.quantity, 2);
  assert.equal(line.state.revision, before.revision + 1); assert.equal(line.state.audit.length, before.audit.length + 1);
  assert.deepEqual(line.state.ledger, before.ledger); assert.deepEqual(line.state.works, before.works);
});

test('domain creation rejects orphan lines and lines under a house or other object atomically', () => {
  const state = readyState();
  for (const parentId of [null, 'building-18', 'roof-18']) {
    unchangedAfterReject(state, { action: 'entity.create', entity: entity('hop_estimate_line', parentId) });
  }
  unchangedAfterReject(state, { action: 'entity.create', entity: entity('hop_estimate_line', 'missing-estimate') }, 'NOT_FOUND');
});

test('domain line updates reject invalid parents but permit an auditable move between estimates', () => {
  const first = create(readyState(), entity('hop_estimate', 'building-18'));
  const second = create(first.state, entity('hop_estimate', 'building-18'));
  const line = create(second.state, entity('hop_estimate_line', first.record.id, { item: 'Гидроизоляция', quantity: 4 }));
  for (const parentId of [null, 'building-18', 'roof-18']) {
    unchangedAfterReject(line.state, { action: 'entity.update', id: line.record.id, version: line.record.version, patch: { parentId } });
  }
  const before = structuredClone(line.state);
  const moved = applyMutation(line.state, { action: 'entity.update', id: line.record.id, version: line.record.version, patch: { parentId: second.record.id } }, actor, NOW);
  const updated = moved.entities.find(item => item.id === line.record.id)!;
  assert.deepEqual(line.state, before); assert.equal(updated.parentId, second.record.id);
  assert.deepEqual(updated.data, line.record.data); assert.equal(updated.version, line.record.version + 1);
  assert.equal((moved.audit.at(-1)!.previous as Entity).parentId, first.record.id);
  assert.equal((moved.audit.at(-1)!.current as Entity).parentId, second.record.id);
});

test('domain conversion of an estimate cannot invalidate existing lines but remains available for an empty estimate', () => {
  const estimate = create(readyState(), entity('hop_estimate', 'building-18'));
  const withLine = create(estimate.state, entity('hop_estimate_line', estimate.record.id));
  unchangedAfterReject(withLine.state, { action: 'entity.update', id: estimate.record.id, version: estimate.record.version, patch: { typeId: 'hop_contract' } });

  const before = structuredClone(estimate.state);
  const converted = applyMutation(estimate.state, { action: 'entity.update', id: estimate.record.id, version: estimate.record.version, patch: { typeId: 'hop_contract' } }, actor, NOW);
  assert.deepEqual(estimate.state, before);
  assert.equal(converted.entities.find(item => item.id === estimate.record.id)!.typeId, 'hop_contract');
  assert.equal(converted.revision, estimate.state.revision + 1);
});
