import test from 'node:test';
import assert from 'node:assert/strict';
import type { DocumentRecord, Entity, WorkReport, WorkspaceState } from '../lib/contracts.ts';
import { houseOperationTypes } from '../lib/house-operations-catalog.ts';
import { getHousePassportRecordLocation, searchHousePassport } from '../lib/house-passport-search.ts';

const entity = (id: string, typeId: string, parentId: string | null, name: string, data: Entity['data'] = {}): Entity => ({ id, typeId, parentId, name, data, address: '', description: '', status: 'active', visibility: 'staff', source: 'Документ', verified: false, updatedAt: '2026-11-27', version: 1 });
const document = (id: string, entityId: string, title: string): DocumentRecord => ({ id, entityId, title, category: 'Схема', filename: id + '.pdf', source: 'Документ', fileKey: null, mime: 'application/pdf', size: 120, uploadedAt: '2026-11-27', validUntil: null, visibility: 'staff', version: 1 });
function fixture(): WorkspaceState {
  return { schemaVersion: 1, revision: 1, mode: 'demo', name: 'Проверка поиска', types: houseOperationTypes, entities: [
    entity('house-a', 'geo_building', null, 'Дом А'), entity('house-b', 'geo_building', null, 'Дом Б'),
    entity('pipe-a', 'hop_network_asset', 'house-a', 'Участок В-01', { resource: 'Водоснабжение', assetKind: 'Трубопровод', length: 0, material: 'Полипропилен' }),
    entity('meter-a', 'hop_meter_point', 'house-a', 'Вводной прибор', { resource: 'Водоснабжение', serial: 'AK-901722' }),
    entity('pipe-b', 'hop_network_asset', 'house-b', 'Секретный трубопровод', { resource: 'Водоснабжение', assetKind: 'Трубопровод', material: 'Чужой материал' }),
    entity('shared', 'hop_network_asset', null, 'Общий водовод', { resource: 'Водоснабжение', assetKind: 'Трубопровод' }),
  ], relations: [{ id: 'supply', fromId: 'shared', toId: 'house-a', type: 'supplies', label: 'Водоснабжение', source: 'Схема' }], works: [], documents: [], tariffs: [], ledger: [], audit: [] };
}

test('house search finds inventory numbers and entered technical values', () => {
  const workspace = fixture();
  const serial = searchHousePassport({ query: 'ak-901722', workspace, houseId: 'house-a' });
  assert.equal(serial[0].entityId, 'meter-a');
  assert.equal(serial[0].location.nodeId, 'meters.water');
  assert.match(serial[0].detail, /AK-901722/);
  const material = searchHousePassport({ query: 'полипропилен', workspace, houseId: 'house-a' });
  assert.equal(material[0].entityId, 'pipe-a');
  assert.equal(material[0].location.nodeId, 'networks.water.pipes');
  assert.ok(searchHousePassport({ query: '0', workspace, houseId: 'house-a' }).some(result => result.entityId === 'pipe-a'));
});

test('search respects house boundaries, explicit shared links and already filtered state', () => {
  const workspace = fixture();
  workspace.documents.push(document('foreign-doc', 'pipe-b', 'Секретная схема'));
  assert.equal(searchHousePassport({ query: 'секрет', workspace, houseId: 'house-a' }).length, 0);
  assert.equal(searchHousePassport({ query: 'чужой материал', workspace, houseId: 'house-a' }).length, 0);
  assert.ok(searchHousePassport({ query: 'общий водовод', workspace, houseId: 'house-a' }).some(result => result.entityId === 'shared'));
  workspace.relations = [];
  assert.equal(searchHousePassport({ query: 'общий водовод', workspace, houseId: 'house-a' }).length, 0);
  workspace.entities = workspace.entities.filter(item => item.id !== 'meter-a');
  assert.equal(searchHousePassport({ query: 'AK-901722', workspace, houseId: 'house-a' }).length, 0);
});

test('documents and work targets open the relevant element tab or house section', () => {
  const workspace = fixture();
  workspace.documents.push(document('pipe-doc', 'pipe-a', 'Узел подключения'), document('house-doc', 'house-a', 'Генеральная схема'));
  workspace.works.push({ id: 'repair', entityId: 'pipe-a', title: 'Замена изоляции', description: '', status: 'planned', priority: 'normal', contractorId: null, dueDate: '2026-12-01', plannedAmount: 0, actualAmount: 0, acceptedAt: null, source: 'План', version: 1 });
  const pipeDoc = searchHousePassport({ query: 'узел подключения', workspace, houseId: 'house-a' }).find(result => result.documentId === 'pipe-doc')!;
  assert.equal(pipeDoc.location.recordId, 'pipe-a');
  assert.equal(pipeDoc.location.recordTab, 'documents');
  const houseDoc = searchHousePassport({ query: 'генеральная схема', workspace, houseId: 'house-a' }).find(result => result.documentId === 'house-doc')!;
  assert.equal(houseDoc.location.nodeId, 'documents.technical');
  const repair = searchHousePassport({ query: 'изоляции', workspace, houseId: 'house-a' }).find(result => result.workId === 'repair')!;
  assert.equal(repair.location.recordId, 'pipe-a');
  assert.equal(repair.location.recordTab, 'works');
});

test('record destinations cannot accept foreign or missing records and preserve a valid current section', () => {
  const workspace = fixture();
  assert.equal(getHousePassportRecordLocation(workspace, 'house-a', 'pipe-b'), null);
  assert.equal(getHousePassportRecordLocation(workspace, 'house-a', 'missing'), null);
  assert.equal(getHousePassportRecordLocation(workspace, 'house-a', 'pipe-a', 'relations', 'networks.water')?.nodeId, 'networks.water');
  assert.equal(getHousePassportRecordLocation(workspace, 'house-a', 'pipe-a', 'relations', 'networks.gas')?.nodeId, 'networks.water.pipes');
  assert.equal(getHousePassportRecordLocation(workspace, 'house-a', 'house-a', 'works')?.nodeId, 'works.plan');
  assert.equal(getHousePassportRecordLocation(workspace, 'house-a', 'house-a', 'documents')?.nodeId, 'documents');
});

test('section search accepts ё variants and multiple words and stays usable without a workspace', () => {
  assert.ok(searchHousePassport({ query: 'счетчик воды' }).some(result => result.location.nodeId === 'networks.water.meter'));
  assert.ok(searchHousePassport({ query: 'канализационные стояки' }).some(result => result.location.nodeId === 'networks.sewer.risers'));
  assert.deepEqual(searchHousePassport({ query: '  ' }), []);
  assert.ok(searchHousePassport({ query: 'паспорт', limit: 3 }).length <= 3);
  const workspace = fixture(), before = structuredClone(workspace);
  searchHousePassport({ query: 'вод', workspace, houseId: 'house-a' });
  assert.deepEqual(workspace, before);
});

test('inventory-only network entries keep an inline parent destination and date formats are searchable', () => {
  const workspace = fixture();
  workspace.entities.push(entity('inventory', 'hop_network_asset', 'house-a', 'Инв. 518', { resource: 'Электроэнергия' }));
  workspace.entities.find(item => item.id === 'meter-a')!.data.nextVerification = '2026-12-09';
  workspace.documents.push({ ...document('dated-doc', 'house-a', 'Действующая схема'), validUntil: '2026-12-09' });
  workspace.works.push({ id: 'dated-work', entityId: 'pipe-a', title: 'Осмотр', description: '', status: 'planned', priority: 'normal', contractorId: null, dueDate: '2026-12-09', plannedAmount: 0, actualAmount: 0, acceptedAt: null, source: 'План', version: 1 });
  assert.equal(getHousePassportRecordLocation(workspace, 'house-a', 'inventory')?.nodeId, 'networks.electric');
  const results = searchHousePassport({ query: '09.12.2026', workspace, houseId: 'house-a' });
  assert.ok(results.some(result => result.entityId === 'meter-a'));
  assert.ok(results.some(result => result.documentId === 'dated-doc'));
  assert.ok(results.some(result => result.workId === 'dated-work'));
});

test('search does not use ended or future shared relations as current house connections', () => {
  const workspace = fixture();
  workspace.relations[0].validTo = '2026-01-01';
  assert.equal(searchHousePassport({ query: 'общий водовод', workspace, houseId: 'house-a', today: '2026-11-27' }).length, 0);
  workspace.relations[0].validTo = '2027-01-01';
  workspace.relations[0].validFrom = '2026-12-01';
  assert.equal(searchHousePassport({ query: 'общий водовод', workspace, houseId: 'house-a', today: '2026-11-27' }).length, 0);
  workspace.relations[0].validFrom = '2026-11-27';
  assert.ok(searchHousePassport({ query: 'общий водовод', workspace, houseId: 'house-a', today: '2026-11-27' }).some(result => result.entityId === 'shared'));
});


test('execution report search opens the work and stays inside the selected house', () => {
  const workspace = fixture();
  workspace.works.push({ id: 'service-work', entityId: 'house-a', title: 'Осмотр примыканий', description: '', status: 'in_progress', priority: 'normal', contractorId: null, dueDate: '2026-11-30', plannedAmount: 0, actualAmount: 0, acceptedAt: null, source: 'План', version: 3 });
  const report: WorkReport = { id: 'report-check-2026', workId: 'service-work', entityId: 'house-a', serviceId: 'service-a', status: 'returned', version: 3, periodFrom: '2026-11-01', periodTo: '2026-11-30', performedAt: '2026-11-30', summary: 'Проверены примыкания на кровле', result: 'Нужен повторный осмотр', quantity: null, unit: '', documentIds: [], createdAt: '2026-11-30T08:00:00Z', updatedAt: '2026-11-30T09:00:00Z', createdBy: 'Исполнитель', createdByPrincipalId: 'actor-a', createdByOrganizationId: null, submittedAt: '2026-11-30T08:30:00Z', acceptedAt: null, rounds: [] };
  workspace.workReports = [report];
  const found = searchHousePassport({ query: report.id, workspace, houseId: 'house-a' });
  assert.equal(found[0].kind, 'report');
  assert.equal(found[0].workId, 'service-work');
  assert.equal(found[0].location.nodeId, 'services.reports');
  assert.ok(searchHousePassport({ query: 'повторный осмотр', workspace, houseId: 'house-a' }).some(item => item.id === 'report:' + report.id));
  assert.equal(searchHousePassport({ query: report.id, workspace, houseId: 'house-b' }).length, 0);
  workspace.workReports[0] = { ...report, entityId: 'house-b' };
  assert.equal(searchHousePassport({ query: report.id, workspace, houseId: 'house-b' }).length, 0, 'mismatched work/report object is not indexed');
  workspace.workReports[0] = report;
  workspace.works = [];
  assert.equal(searchHousePassport({ query: report.id, workspace, houseId: 'house-a' }).length, 0, 'unavailable work is not indexed');
});
