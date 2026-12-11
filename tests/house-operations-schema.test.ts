import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ApiError } from '../lib/api-error.ts';
import { createSeedState } from '../lib/seed.ts';
import { applyMutation } from '../lib/domain.ts';
import type { Entity, ObjectTypeDefinition, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';
import {
  HOUSE_OPERATIONS_CATALOG_VERSION, HOUSE_NETWORK_ASSET_KIND_LABELS, houseOperationGroups, houseOperationModules, houseOperationTypes,
  isHouseOperationsSchemaComplete, getHouseOperationParentTypeIds, validateHouseOperationParent,
} from '../lib/house-operations-catalog.ts';
import { installHouseOperationsSchema, validateHouseOperationsSchemaInput } from '../lib/house-operations-schema.ts';
import { commonResourceCalculationFields } from '../lib/training-utility-accounting.ts';

const NOW = '2026-11-26T18:30:00.000Z';
const owner: WorkspaceSession = {
  principalId: 'owner', ownerId: 'owner', workspaceId: 'ws_' + 'b'.repeat(32),
  isOwner: true, actor: 'Владелец', email: 'owner@example.test', membership: null,
};
const input = (state: WorkspaceState) => ({ catalogVersion: HOUSE_OPERATIONS_CATALOG_VERSION, expectedRevision: state.revision });
const run = (state = createSeedState()) => installHouseOperationsSchema(state, input(state), owner, NOW);
const error = (status: number, code: string) => (e: unknown) => e instanceof ApiError && e.status === status && e.code === code;

test('catalog modules form a complete connected reference map with useful optional type schemas', () => {
  assert.equal(houseOperationGroups.length, 6); assert.equal(houseOperationModules.length, 24); assert.equal(houseOperationTypes.length, 28);
  const groups = new Set(houseOperationGroups.map(group => group.id));
  const modules = new Set(houseOperationModules.map(module => module.id));
  const types = new Set(houseOperationTypes.map(type => type.id));
  assert.equal(groups.size, houseOperationGroups.length); assert.equal(modules.size, houseOperationModules.length); assert.equal(types.size, houseOperationTypes.length);
  for (const operationModule of houseOperationModules) {
    assert.ok(groups.has(operationModule.groupId)); assert.ok(operationModule.typeIds.length); assert.ok(operationModule.inputs.length); assert.ok(operationModule.documents.length);
    assert.ok(operationModule.responsible); assert.ok(operationModule.workflow.length);
    for (const type of operationModule.typeIds) assert.ok(types.has(type), type);
    for (const related of operationModule.relatedModuleIds) assert.ok(modules.has(related), related);
  }
  for (const type of houseOperationTypes) {
    assert.match(type.id, /^hop_/); assert.ok(type.fields.length >= 5 && type.fields.length <= 80);
    assert.ok(type.fields.every(field => !field.required)); assert.equal(new Set(type.fields.map(field => field.key)).size, type.fields.length);
    assert.ok(houseOperationModules.some(module => module.typeIds.includes(type.id)));
  }
});

test('request accepts only fixed catalog and safe expected revision', () => {
  const valid = { catalogVersion: HOUSE_OPERATIONS_CATALOG_VERSION, expectedRevision: 8 };
  assert.deepEqual(validateHouseOperationsSchemaInput(valid), valid);
  for (const candidate of [null, [], {}, new Date(), { ...valid, schema: {} }, { ...valid, catalogVersion: 'future' }, { ...valid, catalogVersion: '1.0.0' },
    { ...valid, expectedRevision: -1 }, { ...valid, expectedRevision: '8' }, { ...valid, expectedRevision: 1.5 },
    { ...valid, expectedRevision: Number.MAX_SAFE_INTEGER + 1 }, Object.assign(Object.create({ inherited: true }), valid),
    JSON.parse(`{"catalogVersion":"${HOUSE_OPERATIONS_CATALOG_VERSION}","expectedRevision":8,"__proto__":{}}`)]) {
    assert.throws(() => validateHouseOperationsSchemaInput(candidate), error(422, 'HOUSE_SCHEMA_INPUT'));
  }
});

test('non-owner and stale callers cannot change schema or operational records', () => {
  const state = createSeedState(), before = structuredClone(state);
  assert.throws(() => installHouseOperationsSchema(state, input(state), { ...owner, isOwner: false }, NOW), error(403, 'OWNER_REQUIRED'));
  assert.throws(() => installHouseOperationsSchema(state, { ...input(state), expectedRevision: state.revision + 1 }, owner, NOW), error(409, 'CONFLICT'));
  assert.deepEqual(state, before);
});

test('install is additive in one revision and creates no factual objects or operations', () => {
  const state = createSeedState(), before = structuredClone(state), result = run(state);
  assert.deepEqual(state, before); assert.equal(result.installed, true); assert.equal(result.catalogVersion, HOUSE_OPERATIONS_CATALOG_VERSION);
  assert.equal(result.state.revision, state.revision + 1); assert.equal(result.state.schemaVersion, state.schemaVersion);
  assert.deepEqual(result.addedTypeIds, houseOperationTypes.map(type => type.id)); assert.deepEqual(result.addedFields, []);
  assert.equal(result.state.types.length, before.types.length + 28);
  assert.equal(isHouseOperationsSchemaComplete(result.state.types), true);
  for (const original of before.types) assert.deepEqual(result.state.types.find(type => type.id === original.id), original);
  for (const collection of ['entities', 'relations', 'works', 'documents', 'tariffs', 'ledger', 'readings'] as const) assert.deepEqual(result.state[collection], before[collection]);
  assert.equal(result.state.audit.length, before.audit.length + 29);
  const last = result.state.audit.at(-1)!; assert.equal(last.action, 'house.schema.install'); assert.equal(last.entityId, null);
  assert.match(last.description, /не создавались/);
});

test('repeat install is exact no-op and does not add a revision, versions or audit', () => {
  const first = run(), before = structuredClone(first.state), result = run(first.state);
  assert.equal(result.state, first.state); assert.equal(result.installed, false); assert.deepEqual(result.addedTypeIds, []); assert.deepEqual(result.addedFields, []);
  assert.deepEqual(first.state, before);
  assert.throws(() => installHouseOperationsSchema(first.state, { ...input(first.state), expectedRevision: first.state.revision - 1 }, owner, NOW), error(409, 'CONFLICT'));
});

for (const previousVersion of ['1.0.0', '1.1.0']) test(`catalog ${previousVersion} upgrades to 1.3 without changing existing records or custom fields`, () => {
  const legacy = JSON.parse(readFileSync(new URL(`../public/data/house-operations/catalog-${previousVersion}.json`, import.meta.url), 'utf8')) as { catalogVersion: string; types: ObjectTypeDefinition[] };
  assert.equal(legacy.catalogVersion, previousVersion);
  assert.equal(HOUSE_OPERATIONS_CATALOG_VERSION, '1.3.0');
  const state = createSeedState();
  state.types.push(...structuredClone(legacy.types));
  const networkType = state.types.find(type => type.id === 'hop_network_asset')!;
  assert.equal(networkType.fields.some(field => field.key === 'assetKind'), previousVersion === '1.1.0');
  networkType.fields.push({ key: 'inventoryCode', label: 'Инвентарный номер', type: 'text', section: 'technical' });
  networkType.fields.push({ key: 'testPassed', label: 'Испытание пройдено', type: 'boolean', section: 'condition' });
  state.entities.push({ ...state.entities[0], id: 'legacy-pipe', typeId: networkType.id, parentId: 'building-18', name: 'В-01',
    data: { resource: 'Водоснабжение', inventoryCode: 'В-01', testPassed: false, length: 0, condition: null } });
  const before = structuredClone(state);
  const upgraded = run(state);
  assert.deepEqual(state, before);
  assert.deepEqual(new Set(upgraded.addedTypeIds), new Set(['hop_record_group', 'hop_service_report', 'hop_business_profile', 'hop_business_service', 'hop_facility_asset', 'hop_charge_period']));
  assert.deepEqual(new Set(upgraded.addedFields.map(item=>item.typeId+'.'+item.key)), new Set([
    ...(previousVersion === '1.0.0' ? [{ typeId: 'hop_network_asset', key: 'assetKind' }] : []),
    ...['serviceCategory', 'validFrom', 'validTo', 'publicContact'].map(key => ({ typeId: 'hop_service_plan', key })),
    ...commonResourceCalculationFields.map(({key})=>({typeId:'hop_common_resource_period',key})),
  ].map(item=>item.typeId+'.'+item.key)));
  assert.equal(upgraded.state.revision, state.revision + 1);
  const upgradedType = upgraded.state.types.find(type => type.id === networkType.id)!;
  assert.equal(upgradedType.version, networkType.version + (previousVersion === '1.0.0' ? 1 : 0));
  assert.deepEqual(upgradedType.fields.filter(field => networkType.fields.some(original => original.key === field.key)), networkType.fields);
  const added = upgradedType.fields.find(field => field.key === 'assetKind')!;
  assert.equal(added.type, 'select');
  assert.ok(!added.required);
  assert.deepEqual(added.options, Object.values(HOUSE_NETWORK_ASSET_KIND_LABELS));
  for (const type of before.types.filter(type => !['hop_network_asset', 'hop_service_plan','hop_common_resource_period'].includes(type.id))) assert.deepEqual(upgraded.state.types.find(item => item.id === type.id), type);
  const formerCommon=before.types.find(type=>type.id==='hop_common_resource_period')!;
  assert.deepEqual(upgraded.state.types.find(type=>type.id===formerCommon.id)?.fields,
    [...formerCommon.fields,...commonResourceCalculationFields]);
  const serviceBefore = before.types.find(type => type.id === 'hop_service_plan')!;
  const serviceAfter = upgraded.state.types.find(type => type.id === 'hop_service_plan')!;
  assert.deepEqual(serviceAfter.fields.slice(0, serviceBefore.fields.length), serviceBefore.fields);
  assert.equal(serviceAfter.version, serviceBefore.version + 4);
  for (const collection of ['entities', 'relations', 'works', 'documents', 'tariffs', 'ledger', 'readings'] as const) assert.deepEqual(upgraded.state[collection], before[collection]);
  assert.equal(upgraded.state.entities.find(entity => entity.id === 'legacy-pipe')!.data.assetKind, undefined);
  assert.equal(isHouseOperationsSchemaComplete(upgraded.state.types), true);
  assert.equal(run(upgraded.state).state, upgraded.state);
});

test('network asset kind addition refuses a pre-existing incompatible field without overwriting it', () => {
  const state = createSeedState(), networkType = structuredClone(houseOperationTypes.find(type => type.id === 'hop_network_asset')!);
  networkType.fields = networkType.fields.filter(field => field.key !== 'assetKind');
  networkType.fields.push({ key: 'assetKind', label: 'Собственный вид', type: 'text', section: 'technical' });
  state.types.push(networkType);
  const before = structuredClone(state);
  assert.throws(() => run(state), error(409, 'HOUSE_SCHEMA_COLLISION'));
  assert.deepEqual(state, before);
});

test('partial schema is completed while custom fields and all explicit entity values survive', () => {
  const first = run(), state = structuredClone(first.state);
  const type = state.types.find(type => type.id === 'hop_roof_asset')!;
  type.fields = type.fields.filter(field => field.key !== 'covering');
  type.fields.push({ key: 'localCode', label: 'Локальный код', type: 'text', section: 'technical' });
  state.entities.push({ ...state.entities[0], id: 'real-roof-record', typeId: type.id, name: 'Участок по акту', parentId: 'building-18',
    source: 'Введено оператором по акту', verified: true, data: { covering: '', condition: null, localCode: 'manual', measuredArea: 123.45 } });
  const before = structuredClone(state), previousVersion = type.version;
  assert.equal(isHouseOperationsSchemaComplete(state.types), false);
  const result = run(state); assert.deepEqual(state, before); assert.equal(result.state.revision, state.revision + 1);
  assert.deepEqual(result.addedTypeIds, []); assert.deepEqual(result.addedFields, [{ typeId: 'hop_roof_asset', key: 'covering' }]);
  assert.equal(result.state.types.find(type => type.id === 'hop_roof_asset')!.version, previousVersion + 1);
  assert.deepEqual(result.state.entities, before.entities); assert.equal(isHouseOperationsSchemaComplete(result.state.types), true);
  assert.equal(run(result.state).state, result.state);
});

test('semantic type and field collisions are rejected atomically, including the last planned type', () => {
  const alter: Array<(type: ObjectTypeDefinition) => void> = [
    type => { type.label = 'Другой предмет'; }, type => { type.plural = 'Другие предметы'; }, type => { type.builtIn = true; },
    type => { type.icon = 'Other'; }, type => { type.color = '#000000'; }, type => { type.version = 0; },
    type => { type.fields[0].label = 'Другое значение'; }, type => { type.fields[0].type = 'number'; },
    type => { type.fields[0].section = 'finance'; }, type => { type.fields[0].unit = 'кг'; },
    type => { type.fields[0].required = true; }, type => { type.fields[0].options = ['A']; },
  ];
  for (const change of alter) {
    const state = createSeedState(), type = structuredClone(houseOperationTypes.at(-1)!); change(type); state.types.push(type);
    const before = structuredClone(state);
    assert.throws(() => run(state), error(409, 'HOUSE_SCHEMA_COLLISION')); assert.deepEqual(state, before);
    assert.equal(isHouseOperationsSchemaComplete([...houseOperationTypes.slice(0, -1), type]), false);
  }
});

test('duplicate type IDs or field keys never produce an installed status or partial write', () => {
  for (const mode of ['type', 'field'] as const) {
    const state = run().state;
    const type = state.types.find(type => type.id === 'hop_house_account')!;
    if (mode === 'type') state.types.push(structuredClone(type)); else type.fields.push(structuredClone(type.fields[0]));
    const before = structuredClone(state);
    assert.equal(isHouseOperationsSchemaComplete(state.types), false);
    assert.throws(() => run(state), error(409, 'HOUSE_SCHEMA_COLLISION')); assert.deepEqual(state, before);
  }
});

test('a full customized type refuses an addition beyond 80 fields without losing custom data', () => {
  const state = run().state, type = state.types.find(type => type.id === 'hop_estimate')!;
  type.fields = type.fields.filter(field => field.key !== 'scope');
  while (type.fields.length < 80) type.fields.push({ key: `custom${type.fields.length}`, label: `Поле ${type.fields.length}`, type: 'text', section: 'finance' });
  const before = structuredClone(state);
  assert.equal(isHouseOperationsSchemaComplete(state.types), false);
  assert.throws(() => run(state), error(422, 'HOUSE_SCHEMA_CAPACITY')); assert.deepEqual(state, before);
});

test('installed schema objects do not share mutable references with the catalog or another install', () => {
  const catalogBefore = structuredClone(houseOperationTypes), first = run(), second = run();
  const type = first.state.types.find(type => type.id === 'hop_environment_control')!;
  type.fields[0].label = 'Изменено только в первом результате'; type.label = 'Локальное изменение';
  assert.deepEqual(houseOperationTypes, catalogBefore);
  assert.deepEqual(second.state.types.find(type => type.id === 'hop_environment_control'), catalogBefore.find(type => type.id === 'hop_environment_control'));
});

test('estimate lines require an actual estimate parent while other catalog types retain normal core hierarchy', () => {
  const state = run().state;
  assert.deepEqual(getHouseOperationParentTypeIds('hop_estimate_line'), ['hop_estimate']);
  assert.equal(getHouseOperationParentTypeIds('hop_roof_asset'), null);
  for (const parent of [null, 'missing', 'building-18']) assert.match(validateHouseOperationParent(state, 'hop_estimate_line', parent)!, /дочерним объектом.*сметы/);
  assert.equal(validateHouseOperationParent(state, 'hop_roof_asset', 'building-18'), null);
  const estimate: Entity = { ...state.entities[0], id: 'estimate-real', name: 'Смета по документу', typeId: 'hop_estimate', parentId: 'building-18', data: {} };
  state.entities.push(estimate);
  assert.equal(validateHouseOperationParent(state, 'hop_estimate_line', estimate.id), null);
  estimate.typeId = 'hop_contract';
  assert.match(validateHouseOperationParent(state, 'hop_estimate_line', estimate.id)!, /сметы/);
});

test('template accepts real operator-entered records without inserting invented required defaults', () => {
  const state = run().state;
  const result = applyMutation(state, { action: 'entity.create', entity: {
    typeId: 'hop_house_account', name: 'Счёт по выписке', parentId: 'building-18', address: '', description: '', status: 'attention', visibility: 'staff',
    source: 'Документ предоставлен оператором; реквизиты подлежат проверке', data: { fundKind: 'Сберегательный', bankName: 'Название из документа', lastStatementDate: '2026-11-20' },
  } }, owner.actor, NOW);
  const account = result.entities.at(-1)!;
  assert.equal(account.verified, false); assert.equal(Object.keys(account.data).length, 3); assert.equal(account.data.balance, undefined);
  assert.deepEqual(result.ledger, state.ledger); assert.deepEqual(result.tariffs, state.tariffs); assert.deepEqual(result.readings, state.readings);
});
