import test from 'node:test';
import assert from 'node:assert/strict';
import type { Entity, LedgerEntry, WorkOrder, WorkReport, WorkspaceState } from '../lib/contracts.ts';
import { houseOperationTypes } from '../lib/house-operations-catalog.ts';
import { getHousePassportLeafPresentation } from '../lib/house-passport-leaf-presentation.ts';
import { getHousePassportNode, getHousePassportRecords, HOUSE_PASSPORT_SECTIONS } from '../lib/house-passport-navigation.ts';

const day = '2026-12-10';
const section = (id: string) => {
  const node = getHousePassportNode(id);
  assert.ok(node, id);
  return node;
};
const record = (id: string, typeId: string, parentId: string | null, data: Entity['data'] = {}): Entity => ({
  id, parentId, typeId, data, name: id, address: '', description: '', source: 'Синтетическая запись для теста',
  status: 'active', visibility: 'staff', verified: false, version: 1, updatedAt: day,
});
const root = (id: string, typeId: 'building' | 'facility') => record(id, typeId, 'CS28-DISTRICT', { geo_dataset_kind: 'training', syntheticFixtureKey: id });
const fixture = (entities: Entity[], extra: Partial<WorkspaceState> = {}): WorkspaceState => ({
  schemaVersion: 1, revision: 1, name: 'Обезличенная проекция', mode: 'demo', entities, types: houseOperationTypes,
  relations: [], works: [], workReports: [], documents: [], tariffs: [], ledger: [], audit: [], ...extra,
});

test('all seven passport roots retain their twenty-one sections and guidance links resolve to real records', () => {
  const houses = [1, 2, 3, 4].map(number => root(`CS28-H${number}`, 'building'));
  const separateBuildings = ['SHOP', 'OFFICE', 'UTILITY'].map(site => root(`CS28-${site}`, 'facility'));
  const entities = [...houses, ...separateBuildings,
    ...houses.map(house => record(`${house.id}-premise`, 'premise', house.id)),
    ...separateBuildings.map(house => record(`${house.id}-service`, 'hop_service_plan', house.id))];
  const state = fixture(entities);
  const before = structuredClone(state);
  assert.equal(HOUSE_PASSPORT_SECTIONS.length, 21);
  for (const house of houses) {
    for (const leaf of ['business.profiles', 'business.services', 'records.facilities', 'territory.nearby']) {
      const hint = getHousePassportLeafPresentation(section(leaf), house, state);
      assert.equal(hint?.kind, 'alternative', [house.id, leaf].join(' '));
      assert.ok(getHousePassportRecords(section(hint.target), state, house.id).length);
      assert.ok(!hint.basis.includes('не применяется'));
    }
  }
  for (const house of separateBuildings) {
    const hint = getHousePassportLeafPresentation(section('business.premises'), house, state);
    assert.equal(hint?.target, 'passport.dimensions');
    assert.equal(getHousePassportRecords(section(hint.target), state, house.id)[0].id, house.id);
  }
  assert.deepEqual(state, before);
});

test('an office platform and local heating system link to their own equipment cards', () => {
  const office = root('CS28-OFFICE', 'facility'), shop = root('CS28-SHOP', 'facility');
  const platform = record('CS29-OFFICE-PLATFORM', 'equipment', office.id);
  const heater = record('CS29-E31-OFFICE-HEATING-RESERVE', 'equipment', office.id, { resource: 'heating' });
  const state = fixture([office, shop, platform, heater]);
  const lifts = getHousePassportLeafPresentation(section('lifts.passports'), office, state);
  assert.equal(lifts?.recordId, platform.id);
  assert.match(lifts.basis, /подъёмная платформа/u);
  const heating = getHousePassportLeafPresentation(section('meters.heating'), office, state);
  assert.equal(heating?.recordId, heater.id);
  assert.match(heating.basis, /локальная резервная/u);
  assert.ok(getHousePassportRecords(section(heating.target), state, office.id).some(item => item.id === heater.id));
  assert.notEqual(getHousePassportLeafPresentation(section('lifts.passports'), shop, state)?.recordId, platform.id);
  const hiddenEquipment = fixture([office, shop]);
  assert.equal(getHousePassportLeafPresentation(section('lifts.passports'), office, hiddenEquipment), null);
  assert.equal(getHousePassportLeafPresentation(section('meters.heating'), office, hiddenEquipment)?.kind, 'missing');
});

test('documented natural ducts offer their own card, unknown fans and risers remain actionable gaps', () => {
  const house = root('CS28-H1', 'building'), office = root('CS28-OFFICE', 'facility');
  const duct = record('NET-H1-VENT', 'hop_network_asset', house.id, {
    resource: 'Вентиляция', assetKind: 'Канал или шахта вентиляции', pressureVoltage: 'Бытовые каналы без электропривода',
  });
  const officePipe = record('OFFICE-WATER', 'hop_network_asset', office.id, { resource: 'Водоснабжение', assetKind: 'Трубопровод' });
  const state = fixture([house, office, duct, officePipe]);
  const ventilation = getHousePassportLeafPresentation(section('networks.ventilation.fans'), house, state);
  assert.equal(ventilation?.recordId, duct.id);
  assert.equal(ventilation.target, 'networks.ventilation.ducts');
  const risers = getHousePassportLeafPresentation(section('networks.water.risers'), office, state);
  assert.equal(risers?.kind, 'missing');
  assert.equal(risers.target, 'networks.water.pipes');
  assert.match(risers.basis, /Вертикальная разводка воды/u);
  const incomplete = fixture([house, { ...duct, data: { ...duct.data, pressureVoltage: null } }]);
  assert.equal(getHousePassportLeafPresentation(section('networks.ventilation.fans'), house, incomplete)?.kind, 'missing');
});

test('utility trunks link to their specific resource cards until their asset kinds select the leaves directly', () => {
  const utility = root('CS28-UTILITY', 'facility'), office = root('CS28-OFFICE', 'facility');
  const examples = [
    ['networks.water.pipes', 'networks.water', 'CS28-NETWORK-WATER', 'water', 'pipe'],
    ['networks.electric.lines', 'networks.electric', 'CS29-TRUNK-ELECTRIC', 'electric', 'line'],
    ['networks.gas.pipes', 'networks.gas', 'CS29-TRUNK-GAS', 'gas', 'pipe'],
  ];
  for (const [leaf, target, id, resource, assetKind] of examples) {
    const trunk = record(id, 'network', utility.id, { resource });
    const state = fixture([utility, office, trunk]);
    const alternate = getHousePassportLeafPresentation(section(leaf), utility, state);
    assert.equal(alternate?.target, target);
    assert.equal(alternate.recordId, id);
    assert.ok(getHousePassportRecords(section(alternate.target), state, utility.id).some(item => item.id === id));
    assert.notEqual(getHousePassportLeafPresentation(section(leaf), office, state)?.recordId, id);
    const classified = fixture([utility, office, { ...trunk, data: { ...trunk.data, assetKind } }]);
    assert.equal(getHousePassportLeafPresentation(section(leaf), utility, classified), null);
    assert.equal(getHousePassportRecords(section(leaf), classified, utility.id)[0].id, id);
  }
});

test('the technical node acceptance leaf uses its accepted work report, not a vacant defect template', () => {
  const utility = root('CS28-UTILITY', 'facility'), office = root('CS28-OFFICE', 'facility');
  const work: WorkOrder = {
    id: 'accepted-work', entityId: utility.id, title: 'Приёмка обслуживания узла', description: '', status: 'completed', priority: 'normal',
    contractorId: null, dueDate: day, plannedAmount: null, actualAmount: 0, acceptedAt: day, source: 'Учебный отчёт', version: 5,
  };
  const report: WorkReport = {
    id: 'accepted-report', workId: work.id, entityId: utility.id, serviceId: 'utility-service', status: 'accepted', version: 3,
    createdAt: day, updatedAt: day, createdBy: 'Учебный оператор', createdByPrincipalId: 'synthetic', createdByOrganizationId: null,
    submittedAt: day, acceptedAt: day, rounds: [], periodFrom: day, periodTo: day, performedAt: day, summary: 'Обслуживание',
    result: 'Принято', quantity: 1, unit: 'шт.', documentIds: [],
  };
  const state = fixture([utility, office], { works: [work], workReports: [report] });
  const accepted = getHousePassportLeafPresentation(section('works.acceptance'), utility, state);
  assert.equal(accepted?.kind, 'alternative');
  assert.equal(accepted.target, 'services.reports');
  assert.match(accepted.basis, /принятые отчёты/u);
  assert.equal(getHousePassportLeafPresentation(section('works.acceptance'), office, state), null);
  assert.equal(getHousePassportLeafPresentation(section('works.acceptance'), utility, { ...state, workReports: [{ ...report, status: 'draft' }] }), null);
});

test('real typed, ledger, and module content takes precedence and restricted finance is not inferred', () => {
  const house = root('CS28-H1', 'building');
  const profile = record('local-business', 'hop_business_profile', house.id);
  const commitment: LedgerEntry = {
    id: 'commitment', entityId: house.id, fund: 'current', kind: 'commitment', amount: 100, date: day, title: 'Работа',
    workId: null, commitmentId: null, source: 'Проекция', version: 1, createdAt: day, voidedAt: null, voidReason: null,
  };
  const state = fixture([house, profile], { ledger: [commitment] });
  assert.equal(getHousePassportLeafPresentation(section('business.profiles'), house, state), null);
  assert.equal(getHousePassportLeafPresentation(section('current-account.commitments'), house, state), null);
  assert.equal(getHousePassportLeafPresentation(section('governance'), house, state, { hasContent: true }), null);
  const empty = fixture([house]);
  assert.equal(getHousePassportLeafPresentation(section('current-account.commitments'), house, empty, { financeReadable: false }), null);
  const gap = getHousePassportLeafPresentation(section('current-account.commitments'), house, empty, { financeReadable: true });
  assert.equal(gap?.kind, 'missing');
  assert.equal(gap.target, 'passport');
  assert.match(gap.basis, /договору или работе/u);
});

test('ordinary buildings, unreviewed missing facts and incomplete projections do not acquire false N/A', () => {
  const house = root('CS28-H4', 'building');
  const state = fixture([house]);
  assert.equal(getHousePassportLeafPresentation(section('lifts.passports'), house, state), null);
  assert.equal(getHousePassportLeafPresentation(section('lifts.passports'), house, state, { scopeComplete: true })?.kind, 'not-applicable');
  assert.equal(getHousePassportLeafPresentation(section('technical.foundation'), house, state, { scopeComplete: true }), null);
  const ordinary = { ...house, data: { ...house.data, geo_dataset_kind: 'working' } };
  assert.equal(getHousePassportLeafPresentation(section('business.profiles'), ordinary, fixture([ordinary])), null);
});
