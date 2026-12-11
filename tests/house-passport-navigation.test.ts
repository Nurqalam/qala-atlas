import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { DocumentRecord, Entity, WorkspaceState } from '../lib/contracts.ts';
import type { AktauDossier } from '../lib/aktau-evidence.ts';
import { createSeedState } from '../lib/seed.ts';
import { applyMutation } from '../lib/domain.ts';
import { HOUSE_NETWORK_ASSET_KIND_LABELS, houseOperationModules, houseOperationTypes } from '../lib/house-operations-catalog.ts';
import {
  HOUSE_PASSPORT_SECTIONS, HOUSE_PASSPORT_ASSET_KIND_LABELS, getHousePassportNode, getHousePassportPath, getHousePassportLeaves,
  getHousePassportFields, getHousePassportHouseFields, getHousePassportFacts, getHousePassportDocuments, getHousePassportWorkspaceDocuments,
  getHousePassportResource, getHousePassportAssetKind, getHouseAccountFund,
  getHousePassportDescendants, getHousePassportRecords, getHousePassportLedger,
  type HousePassportNode,
} from '../lib/house-passport-navigation.ts';

const flatten = (nodes: HousePassportNode[]): HousePassportNode[] => nodes.flatMap(item => [item, ...flatten(item.children || [])]);
const make = (id: string, typeId: string, parentId: string | null, data: Entity['data'] = {}, name = id): Entity => ({ id, typeId, parentId, data, name, source: 'Карточка оператора', description: '', address: '', status: 'active', visibility: 'staff', verified: false, updatedAt: '2026-11-26', version: 1 });
const document = (id: string, entityId: string, category: string, title = id): DocumentRecord => ({ id, entityId, category, title, filename: `${id}.pdf`, uploadedAt: '2026-11-26', validUntil: null, visibility: 'staff', source: 'Документ дома', fileKey: null, mime: 'application/pdf', size: 120, version: 1 });
function stateWith(entities: Entity[]): WorkspaceState { const state = createSeedState(); return { ...state, entities, relations: [], ledger: [], works: [], documents: [], tariffs: [] }; }

test('house navigation exposes separate subjects, stable paths and nested system components', () => {
  assert.equal(HOUSE_PASSPORT_SECTIONS.length, 21);
  assert.equal(getHousePassportNode('publications')?.view, 'publications');
  assert.equal(getHousePassportNode('governance')?.view, 'governance');
  const nodes = flatten(HOUSE_PASSPORT_SECTIONS), ids = nodes.map(item => item.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(nodes.length > 100);
  for (const item of nodes) {
    assert.ok(item.label && item.description);
    assert.ok(!/реальн|шаблон|это структура/i.test(item.description));
    for (const id of item.moduleIds || []) assert.ok(houseOperationModules.some(module => module.id === id), id);
    assert.equal(getHousePassportNode(item.id), item);
    assert.equal(getHousePassportPath(item.id).at(-1), item);
  }
  assert.deepEqual(getHousePassportPath('networks.water.pipes').map(item => item.id), ['networks', 'networks.water', 'networks.water.pipes']);
  assert.equal(getHousePassportNode('current-account')?.fund, 'current');
  assert.equal(getHousePassportNode('savings-account')?.fund, 'savings');
  assert.ok(getHousePassportNode('odn'));
  assert.deepEqual(getHousePassportPath('missing'), []);
  assert.ok(getHousePassportLeaves(getHousePassportNode('networks')!).every(item => !item.children?.length));
});

test('field selection is local to the chosen level and does not imply installed asset records', () => {
  const state = stateWith([make('house', 'geo_building', null)]), before = structuredClone(state);
  const roof = getHousePassportNode('technical.roof.covering')!;
  const fields = getHousePassportFields(roof);
  assert.ok(fields.some(item => item.typeId === 'hop_roof_asset' && item.field.key === 'waterproofing'));
  assert.ok(fields.every(item => roof.fieldKeys!.includes(item.field.key)));
  assert.ok(!fields.some(item => item.field.key === 'warrantyUntil'));
  assert.deepEqual(getHousePassportRecords(roof, state, 'house'), []);
  assert.deepEqual(getHousePassportLedger(getHousePassportNode('savings-account')!, state, 'house'), []);
  assert.deepEqual(state, before);
  const extended = structuredClone(houseOperationTypes);
  extended.find(type => type.id === 'hop_roof_asset')!.fields.push({ key: 'localTag', label: 'Номер участка', type: 'text', section: 'technical' });
  assert.ok(getHousePassportFields(getHousePassportNode('technical.roof')!, extended).some(item => item.field.key === 'localTag'));
});

test('existing house passport fields appear in their subject without creating or borrowing asset records', () => {
  const state = stateWith([make('house', 'building', null, { roof: 'Мембранная', waterConnection: 'Ввод В1', gasConnection: 'Не предусмотрено' })]);
  const types = [...state.types, ...houseOperationTypes];
  const keys = (id: string) => getHousePassportHouseFields(getHousePassportNode(id)!, types).map(item => item.field.key);
  assert.deepEqual(keys('technical.roof'), ['roof']);
  assert.deepEqual(keys('technical.roof.covering'), ['roof']);
  assert.deepEqual(keys('technical.facade.materials'), ['walls', 'facadeMaterial', 'facadeArea']);
  assert.deepEqual(keys('technical.facade.condition'), ['facadeInspection', 'facadeCondition']);
  assert.deepEqual(keys('technical.frame'), ['construction', 'walls']);
  assert.deepEqual(keys('networks.water'), ['waterConnection']);
  assert.deepEqual(keys('networks.water.inlet'), ['waterConnection']);
  assert.deepEqual(keys('networks.heating'), ['heatConnection']);
  assert.deepEqual(keys('networks.electric'), ['electricCapacity']);
  assert.deepEqual(keys('networks.gas'), ['gasConnection']);
  assert.deepEqual(keys('management.organization'), ['managementForm']);
  assert.deepEqual(keys('networks.water.pipes'), []);
  assert.deepEqual(keys('technical.roof.condition'), []);
  assert.deepEqual(getHousePassportHouseFields(getHousePassportNode('technical')!, houseOperationTypes), []);
  assert.deepEqual(getHousePassportRecords(getHousePassportNode('technical.roof')!, state, 'house'), []);
  for (const item of flatten(HOUSE_PASSPORT_SECTIONS)) {
    for (const pair of getHousePassportHouseFields(item, types)) {
      assert.equal(pair.typeId, 'building');
      assert.ok(item.houseFieldKeys?.includes(pair.field.key));
      assert.equal(pair.field, state.types.find(type => type.id === 'building')!.fields.find(field => field.key === pair.field.key));
    }
  }
});

test('source facts retain their scope and publications never become technical passports', () => {
  const dossier = JSON.parse(readFileSync(new URL('../public/data/aktau/green-plaza-8.json', import.meta.url), 'utf8')) as AktauDossier;
  const original = structuredClone(dossier);
  for (const item of flatten(HOUSE_PASSPORT_SECTIONS)) {
    for (const id of item.factIds || []) assert.ok(dossier.facts.some(fact => fact.id === id), `${item.id}: ${id}`);
    for (const id of item.documentIds || []) assert.ok(dossier.documents.some(document => document.id === id), `${item.id}: ${id}`);
  }
  const water = getHousePassportFacts(getHousePassportNode('networks.water.reserve')!, dossier);
  assert.deepEqual(water.map(item => item.id), ['water-reserve']);
  assert.equal(water[0].scope, 'complex');
  assert.equal(water[0], dossier.facts.find(item => item.id === 'water-reserve'));
  assert.deepEqual(getHousePassportFacts(getHousePassportNode('technical.roof')!, dossier), []);
  assert.deepEqual(getHousePassportDocuments(getHousePassportNode('documents.technical')!, dossier), []);
  assert.equal(getHousePassportDocuments(getHousePassportNode('documents.publications')!, dossier).length, dossier.documents.length);
  assert.deepEqual(dossier, original);
  assert.deepEqual(getHousePassportFacts(getHousePassportNode('passport')!, null), []);
  assert.deepEqual(getHousePassportDocuments(getHousePassportNode('documents')!), []);
});

test('workspace documents use house scope and explicit semantic categories, without title substring collisions', () => {
  const state = stateWith([make('house', 'geo_building', null), make('lift', 'lift', 'house'), make('other-house', 'geo_building', null), make('shared-network', 'network', null)]);
  state.relations.push({ id: 'supplies', fromId: 'shared-network', toId: 'house', type: 'supplies', label: 'Снабжение', source: 'Схема' });
  state.documents = [
    document('house-passport', 'house', 'Паспорт', 'Паспорт дома'),
    document('lift-passport', 'lift', 'Паспорт лифта', 'Лифт № 1'),
    document('report', 'house', 'Отчет', 'Годовой отчёт'),
    document('contract', 'house', 'Контракт', 'Контракт на технический осмотр'),
    document('reconciliation', 'house', 'Акт сверки', 'Сверка за ноябрь'),
    document('generic-reconciliation', 'house', 'Прочее', 'Акт сверки расчётов за ноябрь'),
    document('generic-contract', 'house', '', 'Контракт на обслуживание лифта'),
    document('generic-passport', 'house', 'Документ', 'Технический паспорт дома № 8'),
    document('generic-cadastre', 'house', 'Прочее', 'Кадастровый паспорт земельного участка'),
    document('explicit-estimate', 'house', 'Смета', 'Схема финансирования работ'),
    document('unknown-category', 'house', 'Лицензия', 'Договор'),
    document('word-collision', 'house', 'Прочее', 'Актуальные условия'),
    document('outside', 'other-house', 'Паспорт'),
    document('shared', 'shared-network', 'Схема'),
  ];
  const before = structuredClone(state);
  const ids = (nodeId: string) => getHousePassportWorkspaceDocuments(getHousePassportNode(nodeId)!, state, 'house').map(item => item.id);
  assert.deepEqual(ids('documents.technical'), ['house-passport', 'lift-passport', 'generic-passport']);
  assert.deepEqual(ids('documents.contracts'), ['contract', 'generic-contract']);
  assert.deepEqual(ids('documents.inspections'), []);
  assert.deepEqual(ids('documents.finance'), ['report', 'reconciliation', 'generic-reconciliation', 'explicit-estimate']);
  assert.deepEqual(ids('documents.property'), ['generic-cadastre']);
  assert.deepEqual(ids('documents.publications'), []);
  assert.equal(ids('documents').length, 12);
  assert.equal(getHousePassportWorkspaceDocuments(getHousePassportNode('documents.technical')!, state, 'house')[1], state.documents[1]);
  assert.deepEqual(getHousePassportWorkspaceDocuments(getHousePassportNode('documents')!, null, 'house'), []);
  assert.deepEqual(getHousePassportWorkspaceDocuments(getHousePassportNode('documents')!, state, 'missing'), []);
  const projection = { ...state, documents: state.documents.filter(item => item.id === 'house-passport') };
  assert.deepEqual(getHousePassportWorkspaceDocuments(getHousePassportNode('documents')!, projection, 'house').map(item => item.id), ['house-passport']);
  assert.deepEqual(state, before);
});

test('current and savings statements are attached to their own account, while house-wide reports stay in financial documents', () => {
  const state = stateWith([
    make('house', 'geo_building', null),
    make('current', 'hop_house_account', 'house', { fundKind: 'Текущий' }),
    make('savings', 'hop_house_account', 'house', { fundKind: 'Сберегательный' }),
    make('unknown', 'hop_house_account', 'house'),
    make('current-period', 'hop_house_report', 'current'),
    make('nested-savings', 'hop_house_account', 'current', { fundKind: 'Сберегательный' }),
  ]);
  state.documents = [
    document('house-report', 'house', 'Финансовый отчёт'),
    document('current-statement', 'current', 'Банковская выписка'),
    document('current-period-statement', 'current-period', 'Выписка по счёту'),
    document('savings-statement', 'savings', 'Выписка'),
    document('unknown-statement', 'unknown', 'Выписка'),
    document('nested-savings-statement', 'nested-savings', 'Выписка'),
    document('account-agreement', 'current', 'Договор'),
  ];
  const ids = (nodeId: string) => getHousePassportWorkspaceDocuments(getHousePassportNode(nodeId)!, state, 'house').map(item => item.id);
  assert.deepEqual(ids('current-account.statements'), ['current-statement', 'current-period-statement']);
  assert.deepEqual(ids('savings-account.statements'), ['savings-statement', 'nested-savings-statement']);
  assert.deepEqual(ids('documents.finance'), ['house-report', 'current-statement', 'current-period-statement', 'savings-statement', 'unknown-statement', 'nested-savings-statement']);
});

test('explicit resource classification handles legacy and profile cards without guessing conflicting or missing systems', () => {
  const water = make('water', 'hop_network_asset', 'house', { resource: 'Водоснабжение' });
  const pipe = make('pipe', 'hop_network_asset', 'water', {}, 'Труба участка А');
  const missing = make('missing', 'hop_network_asset', 'house', {}, 'Узел А');
  const contradictory = make('contradictory', 'hop_network_asset', 'house', { resource: 'Водоснабжение и канализация' });
  const explicitUnknown = make('explicit-unknown', 'hop_network_asset', 'water', { resource: 'Не определён' }, 'Водопроводный участок');
  const state = stateWith([make('house', 'geo_building', null), water, pipe, missing, contradictory, explicitUnknown]);
  assert.equal(getHousePassportResource(water, state), 'water');
  assert.equal(getHousePassportResource(pipe, state), 'water');
  assert.equal(getHousePassportAssetKind(pipe), 'pipe');
  assert.equal(getHousePassportResource(missing, state), null);
  assert.equal(getHousePassportResource(contradictory, state), null);
  assert.equal(getHousePassportResource(explicitUnknown, state), null);
  assert.equal(getHousePassportResource(make('ambiguous-name', 'hop_network_asset', 'water', {}, 'Водоснабжение и канализация'), state), null);
  assert.equal(getHousePassportResource(make('cable', 'network', null, {}, 'Кабельная трасса')), null);
  assert.equal(getHousePassportResource(make('telecom-cable', 'network', null, {}, 'Кабельная линия связи')), 'telecom');
  for (const [resource, expected] of [['water', 'water'], ['heat', 'heating'], ['electric', 'electric'], ['Газ', 'gas'], ['Канализация', 'sewer'], ['Вентиляция', 'ventilation'], ['Связь', 'telecom']] as const) {
    assert.equal(getHousePassportResource(make(resource, 'network', null, { resource })), expected);
  }
  assert.deepEqual(getHousePassportRecords(getHousePassportNode('networks.water.pipes')!, state, 'house').map(item => item.id), ['pipe']);
  assert.deepEqual(getHousePassportRecords(getHousePassportNode('networks.other')!, state, 'house').map(item => item.id), ['missing', 'contradictory', 'explicit-unknown']);
});

test('new network records return to their selected leaf using its name and explicit resource', () => {
  for (const item of getHousePassportLeaves(getHousePassportNode('networks')!).filter(item => item.assetKinds?.length)) {
    const resourceLabel = getHousePassportPath(item.id)[1].label;
    const name = `${item.label} · ${resourceLabel}`;
    const entity = make(`new-${item.id}`, item.typeIds![0], 'house', { resource: item.resource! }, name);
    const state = stateWith([make('house', 'geo_building', null), entity]);
    assert.equal(getHousePassportResource(entity), item.resource, item.id);
    assert.equal(getHousePassportResource({ ...entity, data: {} }), item.resource, `${item.id} name`);
    assert.equal(getHousePassportAssetKind(entity), item.assetKinds![0], item.id);
    assert.deepEqual(getHousePassportRecords(item, state, 'house'), [entity], item.id);
  }
  for (const kind of new Set(flatten(HOUSE_PASSPORT_SECTIONS).flatMap(item => item.assetKinds || []))) {
    assert.equal(getHousePassportAssetKind(make(kind, 'equipment', 'house', { assetKind: kind }, 'Узел А')), kind);
  }
  assert.equal(getHousePassportAssetKind(make('slab', 'hop_structure_asset', 'house', { element: 'Перекрытие' }, 'Участок А')), 'floor');
  assert.equal(getHousePassportAssetKind(make('unknown', 'hop_network_asset', 'house', { assetKind: 'Не определён' }, 'Водопровод')), null);
});

test('saved explicit asset kinds survive inventory renaming and structural element takes precedence', () => {
  const state = stateWith([make('house', 'building', null)]);
  state.types.push(...structuredClone(houseOperationTypes));
  const created = applyMutation(state, { action: 'entity.create', entity: {
    typeId: 'hop_network_asset', name: 'Трубы и разводка · Водоснабжение', parentId: 'house', address: '', description: '', status: 'active', visibility: 'staff',
    source: 'Исполнительная схема', data: { resource: 'Водоснабжение', assetKind: HOUSE_PASSPORT_ASSET_KIND_LABELS.pipe, length: 12.5 },
  } }, 'Оператор', '2026-11-26');
  const record = created.entities.at(-1)!;
  const renamed = applyMutation(created, { action: 'entity.update', id: record.id, version: record.version, patch: { name: 'В-01' } }, 'Оператор', '2026-11-26');
  const matches = getHousePassportRecords(getHousePassportNode('networks.water.pipes')!, renamed, 'house');
  assert.equal(matches.length, 1);
  assert.equal(matches[0].name, 'В-01');
  assert.equal(matches[0].data.assetKind, 'Трубопровод');
  assert.equal(getHousePassportAssetKind(matches[0]), 'pipe');
  for (const [kind, label] of Object.entries(HOUSE_NETWORK_ASSET_KIND_LABELS)) {
    assert.equal(getHousePassportAssetKind(make(kind, 'hop_network_asset', 'house', { assetKind: label }, 'В-01')), kind);
  }
  assert.equal(getHousePassportAssetKind(make('structure', 'hop_structure_asset', 'house', { element: 'Фундамент', assetKind: 'Трубопровод' }, 'В-01')), 'foundation');
  assert.equal(getHousePassportAssetKind(make('unknown-structure', 'hop_structure_asset', 'house', { element: 'Не определён', assetKind: 'Трубопровод' }, 'Фундамент')), null);
});

test('linked common networks remain visible without copying neighbour records or finances into the house', () => {
  const state = stateWith([make('house', 'geo_building', null), make('neighbour', 'geo_building', null), make('common', 'network', null, { resource: 'water' }, 'Водопровод'), make('foreign-meter', 'meter', 'neighbour', { resource: 'water' })]);
  state.relations.push({ id: 'connection', fromId: 'common', toId: 'house', type: 'supplies', label: 'Водоснабжение', source: 'Акт границ' });
  state.relations.push({ id: 'adjacent', fromId: 'neighbour', toId: 'house', type: 'adjacent', label: 'Соседний дом', source: 'План' });
  state.ledger.push({ id: 'network-money', entityId: 'common', fund: 'current', kind: 'income', amount: 100, date: '2026-11-26', title: 'Средства сети', workId: null, source: 'Реестр' });
  assert.deepEqual(getHousePassportRecords(getHousePassportNode('networks.water')!, state, 'house').map(item => item.id), ['common']);
  assert.deepEqual(getHousePassportRecords(getHousePassportNode('meters.water')!, state, 'house'), []);
  assert.deepEqual(getHousePassportLedger(getHousePassportNode('current-account')!, state, 'house'), []);
  assert.deepEqual(getHousePassportDescendants(state, 'missing'), []);
});

test('current and savings account cards and ledger entries are independently selected, without zero substitution', () => {
  const current = make('current', 'hop_house_account', 'house', { fundKind: 'Текущий' });
  const savings = make('savings', 'hop_house_account', 'house', { fundKind: 'Сберегательный' });
  const unknown = make('unknown', 'hop_house_account', 'house', {}, 'Накопительный счёт');
  const state = stateWith([make('house', 'geo_building', null), current, savings, unknown]);
  for (const [id, entityId, fund, kind, voidedAt] of [['current-entry', 'current', 'current', 'income', null], ['savings-entry', 'savings', 'savings', 'opening', null], ['savings-commitment', 'house', 'savings', 'commitment', null], ['voided', 'savings', 'savings', 'income', '2026-11-26']] as const) {
    state.ledger.push({ id, entityId, fund, kind, amount: 100, date: '2026-11-26', title: id, source: 'Документ', workId: null, voidedAt });
  }
  assert.equal(getHouseAccountFund(unknown), null);
  assert.deepEqual(getHousePassportRecords(getHousePassportNode('current-account')!, state, 'house').map(item => item.id), ['current']);
  assert.deepEqual(getHousePassportRecords(getHousePassportNode('savings-account')!, state, 'house').map(item => item.id), ['savings']);
  assert.deepEqual(getHousePassportLedger(getHousePassportNode('current-account')!, state, 'house').map(item => item.id), ['current-entry']);
  assert.deepEqual(getHousePassportLedger(getHousePassportNode('savings-account.income')!, state, 'house').map(item => item.id), ['savings-entry']);
  assert.deepEqual(getHousePassportLedger(getHousePassportNode('savings-account.commitments')!, state, 'house').map(item => item.id), ['savings-commitment']);
});

test('a nested second house keeps its records, documents and funds outside the selected house', () => {
  const state = stateWith([
    make('house', 'geo_building', null),
    make('own-roof', 'hop_roof_asset', 'house'),
    make('own-account', 'hop_house_account', 'house', { fundKind: 'Текущий' }),
    make('second-house', 'building', 'house'),
    make('second-roof', 'hop_roof_asset', 'second-house'),
    make('second-account', 'hop_house_account', 'second-house', { fundKind: 'Текущий' }),
    make('deep-house', 'geo_building', 'own-roof'),
    make('deep-meter', 'meter', 'deep-house', { resource: 'water' }),
  ]);
  state.documents = [document('own-doc', 'own-roof', 'Паспорт'), document('second-doc', 'second-roof', 'Паспорт'), document('deep-doc', 'deep-meter', 'Паспорт')];
  for (const [id, entityId] of [['own-money', 'own-account'], ['second-money', 'second-account'], ['deep-money', 'deep-house']]) {
    state.ledger.push({ id, entityId, fund: 'current', kind: 'income', amount: 100, date: '2026-11-27', title: id, workId: null, source: 'Реестр' });
  }
  const before = structuredClone(state);
  assert.deepEqual(getHousePassportDescendants(state, 'house').map(item => item.id), ['house', 'own-roof', 'own-account']);
  assert.deepEqual(getHousePassportDescendants(state, 'own-roof').map(item => item.id), ['own-roof']);
  assert.deepEqual(getHousePassportRecords(getHousePassportNode('technical.roof')!, state, 'house').map(item => item.id), ['own-roof']);
  assert.deepEqual(getHousePassportRecords(getHousePassportNode('meters')!, state, 'house'), []);
  assert.deepEqual(getHousePassportRecords(getHousePassportNode('current-account')!, state, 'house').map(item => item.id), ['own-account']);
  assert.deepEqual(getHousePassportWorkspaceDocuments(getHousePassportNode('documents')!, state, 'house').map(item => item.id), ['own-doc']);
  assert.deepEqual(getHousePassportLedger(getHousePassportNode('current-account')!, state, 'house').map(item => item.id), ['own-money']);
  // The nested house still opens correctly when explicitly selected itself.
  assert.deepEqual(getHousePassportDescendants(state, 'second-house').map(item => item.id), ['second-house', 'second-roof', 'second-account']);
  assert.deepEqual(getHousePassportWorkspaceDocuments(getHousePassportNode('documents')!, state, 'second-house').map(item => item.id), ['second-doc']);
  assert.deepEqual(getHousePassportLedger(getHousePassportNode('current-account')!, state, 'second-house').map(item => item.id), ['second-money']);
  assert.deepEqual(state, before);
});

test('malformed legacy cycles terminate and selection never changes the original workspace', () => {
  const state = stateWith([make('house', 'geo_building', 'pipe'), make('pipe', 'hop_network_asset', 'house', {}, 'Труба')]);
  const before = structuredClone(state);
  assert.equal(getHousePassportResource(state.entities[1], state), null);
  assert.deepEqual(getHousePassportDescendants(state, 'house').map(item => item.id), ['house', 'pipe']);
  assert.deepEqual(getHousePassportRecords(getHousePassportNode('networks')!, state, 'house').map(item => item.id), ['pipe']);
  assert.deepEqual(state, before);
});
