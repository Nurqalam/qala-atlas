import test from 'node:test';
import assert from 'node:assert/strict';
import type { Entity, ObjectTypeDefinition, Relation } from '../lib/contracts.ts';
import { getHouseNetwork, getHouseNetworkConnections, getHouseNetworkValidity } from '../lib/house-network.ts';

const entity = (id: string, typeId: string, parentId: string | null = null, data: Entity['data'] = {}): Entity => ({ id, typeId, parentId, name: id, description: '', address: '', data, status: 'active', visibility: 'staff', source: 'Карточка', verified: false, updatedAt: '2026-11-27', version: 1 });
const edge = (id: string, fromId: string, toId: string, type: Relation['type'] = 'supplies'): Relation => ({ id, fromId, toId, type, label: '', source: 'Акт' });
const state = (entities: Entity[], relations: Relation[] = []) => ({ entities, relations, types: [] });

test('house network uses explicit direct equipment relations without expanding a city chain', () => {
  const s = state([entity('house', 'building'), entity('pipe', 'hop_network_asset', 'house', { resource: 'water' }), entity('common', 'network'), entity('upstream', 'network'), entity('other-house', 'building'), entity('other-pipe', 'network', 'other-house'), entity('org', 'organization'), entity('account', 'hop_house_account', 'house'), entity('unrelated', 'network')], [edge('p', 'pipe', 'house'), edge('c', 'common', 'pipe'), edge('u', 'upstream', 'common'), edge('h', 'common', 'other-house'), edge('o', 'org', 'common', 'maintains'), edge('a', 'account', 'pipe'), edge('x', 'other-house', 'other-pipe')]);
  const m = getHouseNetwork(s, 'house');
  assert.deepEqual(new Set(m.nodes.map(n => n.id)), new Set(['house', 'pipe', 'common', 'other-house', 'org']));
  assert.deepEqual(new Set(m.edges.map(e => e.id)), new Set(['p', 'c', 'h', 'o']));
  assert.equal(m.nodes.find(n => n.id === 'common')?.scope, 'shared');
  assert.equal(m.nodes.find(n => n.id === 'other-house')?.scope, 'related');
  assert.deepEqual(getHouseNetworkConnections(m, 'common').incoming.map(e => e.id), ['o']);
  assert.deepEqual(getHouseNetworkConnections(m, 'common').outgoing.map(e => e.id), ['c', 'h']);
});

test('same names and free text do not create links; unavailable endpoints never appear', () => {
  const s = state([entity('house', 'building'), entity('a', 'network', 'house', { upstream: 'secret', resource: 'water' }), entity('b', 'network', null, { resource: 'water' })], [edge('missing', 'secret', 'a')]);
  const m = getHouseNetwork(s, 'house');
  assert.deepEqual(m.nodes.map(n => n.id), ['house', 'a']);
  assert.deepEqual(m.edges, []);
  assert.equal(JSON.stringify(m).includes('secret'), false);
});

test('resource and kind filters retain only matching equipment and its own endpoints', () => {
  const s = state([entity('house', 'building'), entity('water', 'meter', 'house', { resource: 'water' }), entity('power', 'meter', 'house', { resource: 'electric' }), entity('lift', 'lift', 'house'), entity('water-org', 'organization'), entity('power-org', 'organization')], [edge('w', 'water-org', 'water', 'maintains'), edge('e', 'power-org', 'power', 'maintains')]);
  const water = getHouseNetwork(s, 'house', { resource: 'water', kind: 'meters' });
  assert.deepEqual(water.equipmentIds, ['water']);
  assert.deepEqual(new Set(water.nodes.map(n => n.id)), new Set(['house', 'water', 'water-org']));
  assert.deepEqual(getHouseNetwork(s, 'house', { kind: 'lifts' }).equipmentIds, ['lift']);
});

test('hierarchy and relation cycles terminate; projection preserves zero without copying finance data', () => {
  const s = state([entity('house', 'building', 'pipe'), entity('pipe', 'network', 'house', { length: 0, diameter: 25, balance: 99999, secretFinance: 'restricted', boundary: 'Ввод' }), entity('second', 'meter', 'pipe')], [edge('a', 'pipe', 'second'), edge('b', 'second', 'pipe'), edge('self', 'pipe', 'pipe')]);
  const m = getHouseNetwork(s, 'house');
  assert.equal(m.nodes.length, 3); assert.equal(m.edges.length, 2);
  assert.equal(m.nodes.find(n => n.id === 'pipe')?.attributes.find(a => a.label === 'Длина')?.value, '0 м');
  assert.equal(JSON.stringify(m).includes('restricted'), false);
  assert.equal(JSON.stringify(m).includes('99999'), false);
});

test('bounded network models disclose truncation and original counts', () => {
  const entities = [entity('house', 'building'), ...Array.from({ length: 30 }, (_, i) => entity('p' + i, 'network', 'house'))];
  const m = getHouseNetwork(state(entities, entities.slice(1).map(e => edge(e.id, e.id, 'house'))), 'house', { maxNodes: 8, maxEdges: 8 });
  assert.equal(m.nodes.length, 8); assert.equal(m.totalEquipment, 30); assert.equal(m.totalNodes, 31); assert.equal(m.totalEdges, 30); assert.equal(m.truncated, true);
});

test('validity treats dates inclusively and never calls expired, future or invalid relations current', () => {
  const today = '2026-11-27';
  assert.equal(getHouseNetworkValidity({}, today), 'undated');
  assert.equal(getHouseNetworkValidity({ validFrom: today, validTo: today }, today), 'current');
  assert.equal(getHouseNetworkValidity({ validTo: '2026-11-26' }, today), 'ended');
  assert.equal(getHouseNetworkValidity({ validFrom: '2026-11-28' }, today), 'future');
  assert.equal(getHouseNetworkValidity({ validFrom: '2026-02-30' }, today), 'invalid');
  assert.equal(getHouseNetworkValidity({ validFrom: '2027-01-01', validTo: today }, today), 'invalid');
  assert.equal(getHouseNetworkValidity({ validFrom: today }), 'invalid');
});

test('missing houses and financial objects cannot become engineering graph roots', () => {
  const s = state([entity('account', 'hop_house_account')]);
  assert.equal(getHouseNetwork(s, 'account').nodes.length, 0);
  assert.equal(getHouseNetwork(s, 'missing').nodes.length, 0);
  assert.equal(getHouseNetwork(undefined, 'house').nodes.length, 0);
});

test('nested houses form separate ownership boundaries; only explicit links admit their equipment', () => {
  const entities = [entity('house', 'building'), entity('entrance', 'entrance', 'house'), entity('own', 'network', 'entrance'), entity('nested', 'geo_building', 'entrance'), entity('foreign', 'network', 'nested'), entity('unlinked', 'meter', 'nested'), entity('deep-house', 'building', 'nested'), entity('deep-meter', 'meter', 'deep-house')];
  const unrelated = getHouseNetwork(state(entities), 'house');
  assert.deepEqual(new Set(unrelated.nodes.map(n => n.id)), new Set(['house', 'own']));
  const linked = getHouseNetwork(state(entities, [edge('explicit', 'foreign', 'own')]), 'house');
  assert.deepEqual(new Set(linked.nodes.map(n => n.id)), new Set(['house', 'own', 'foreign']));
  assert.equal(linked.nodes.find(n => n.id === 'own')?.scope, 'house');
  assert.equal(linked.nodes.find(n => n.id === 'foreign')?.scope, 'shared');
  assert.deepEqual(linked.edges.map(e => e.id), ['explicit']);
  assert.equal(linked.nodes.some(n => n.id === 'unlinked' || n.id === 'deep-meter'), false);
});

test('capacity keeps its registered meaning and unit without exposing finance fields', () => {
  const types: ObjectTypeDefinition[] = [
    { id: 'lift', label: 'Лифт', plural: 'Лифты', icon: '', color: '', builtIn: true, version: 1, fields: [{ key: 'capacity', label: 'Грузоподъёмность', type: 'number', section: 'technical', unit: 'кг' }, { key: 'balance', label: 'Остаток', type: 'number', section: 'finance' }] },
    { id: 'equipment', label: 'Оборудование', plural: 'Оборудование', icon: '', color: '', builtIn: true, version: 1, fields: [{ key: 'capacity', label: 'Номинальная мощность', type: 'number', section: 'technical', unit: 'кВт' }] },
    { id: 'network', label: 'Сеть', plural: 'Сети', icon: '', color: '', builtIn: true, version: 1, fields: [{ key: 'capacity', label: 'Финансовый лимит', type: 'number', section: 'finance', unit: '₸' }] },
  ];
  const s = { ...state([entity('house', 'building'), entity('lift', 'lift', 'house', { capacity: 630, balance: 99999 }), entity('pump', 'equipment', 'house', { capacity: 16 }), entity('restricted', 'network', 'house', { capacity: 77777 })]), types };
  const m = getHouseNetwork(s, 'house');
  assert.deepEqual(m.nodes.find(n => n.id === 'lift')?.attributes, [{ label: 'Грузоподъёмность', value: '630 кг' }]);
  assert.deepEqual(m.nodes.find(n => n.id === 'pump')?.attributes, [{ label: 'Номинальная мощность', value: '16 кВт' }]);
  assert.deepEqual(m.nodes.find(n => n.id === 'restricted')?.attributes, []);
  assert.equal(JSON.stringify(m).includes('99999'), false);
  assert.equal(JSON.stringify(m).includes('77777'), false);
});

test('facility and shared utility roots use their own bounded equipment graph', () => {
  const records = [entity('store', 'facility'), entity('office', 'facility'), entity('utility', 'facility'),
    entity('store-meter', 'meter', 'store', { resource:'water' }),
    entity('store-meter-file', 'hop_meter_point', 'store', { meterReference:'store-meter' }),
    entity('office-meter', 'meter', 'office'), entity('storage-lift', 'lift', 'office'),
    entity('utility-pipe', 'network', 'utility'), entity('another-pipe', 'network', 'utility')];
  const s = state(records, [edge('service', 'utility-pipe', 'store-meter-file'), edge('far-side', 'utility-pipe', 'office'), edge('upstream','another-pipe','utility-pipe')]);
  const store = getHouseNetwork(s,'store');
  assert.equal(store.nodes[0].kind, 'facility');
  assert.deepEqual(new Set(store.equipmentIds),new Set(['store-meter','utility-pipe']));
  assert.deepEqual(store.nodes.find(node=>node.id==='store-meter')?.relatedRecordIds,['store-meter-file']);
  assert.deepEqual(getHouseNetworkConnections(store,'store-meter').incoming.map(item=>item.id),['service']);
  assert.ok(!store.nodes.some(node=>node.id==='office-meter'||node.id==='another-pipe'||node.id==='storage-lift'));
  assert.deepEqual(new Set(getHouseNetwork(s,'utility').equipmentIds),new Set(['utility-pipe','another-pipe','store-meter-file']));
});
