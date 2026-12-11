import type { Entity, FieldDefinition, MeterReadingInput, Mutation, WorkspaceState } from './contracts.ts';
import {
  CASPIAN_BOUNDS, CASPIAN_CENTER, CASPIAN_MODULES, accountDefinitions, caspianLocalToWgs84, caspianServiceApplicability,
  caseDefinitions, createCaspianState,
} from './caspian-seed.ts';
import {
  HOUSE_NETWORK_ASSET_KIND_LABELS,
  houseOperationModules,
} from './house-operations-catalog.ts';
import { serviceRecordTemplates } from './house-service-library.ts';
import type { HousePassportResource } from './house-passport-navigation.ts';
import { projectSyntheticMap, syntheticLineLength } from './caspian-map.ts';
import { reportDatasetField } from './report-dataset.ts';

export const CASPIAN_029_SEED_VERSION = 'caspian-v029.1';
export const CASPIAN_029_SOURCE = 'Учебный набор QALA Atlas 0.29. Данные вымышлены, размеры и положение условны.';
type Point = [number, number];
type EquipmentKind = typeof HOUSE_NETWORK_ASSET_KIND_LABELS[keyof typeof HOUSE_NETWORK_ASSET_KIND_LABELS];
type EntityInput = Extract<Mutation, { action: 'entity.create' }>['entity'];
type RelationInput = Extract<Mutation, { action: 'relation.create' }>['relation'];
type RecordData = Entity['data'];
type AssetPlacement = { kind: 'node' | 'meter' | 'lift' | 'equipment'; point: Point; height: number; levels: null; resource?: HousePassportResource; subtype?: 'stormwater'; elevation?: number; floor?: number; stops?: number };
type RoutePlacement = { kind: 'network' | 'path'; path: Point[]; height: 0; levels: null; resource?: HousePassportResource; subtype?: 'stormwater'; elevation?: number; floor?: number };
type SitePlacement = { kind: 'territory'; polygon: Point[]; height: 0; levels: null };
type Geometry = AssetPlacement | RoutePlacement | SitePlacement;

const physicalGeometryFields: FieldDefinition[] = [
  { key: 'geo_longitude', label: 'Учебная долгота WGS84', type: 'number', section: 'technical' },
  { key: 'geo_latitude', label: 'Учебная широта WGS84', type: 'number', section: 'technical' },
  { key: 'geo_source_id', label: 'Источник учебной геометрии', type: 'text', section: 'technical' },
  { key: 'geo_synthetic_geometry', label: 'Условный контур учебного объекта', type: 'text', section: 'technical' },
];
export const trainingClassificationField = reportDatasetField;
const networkFields: FieldDefinition[] = [
  { key: 'resource', label: 'Ресурс', type: 'text', section: 'utilities' },
  { key: 'schematicLength', label: 'Длина по учебной полилинии', type: 'number', section: 'technical', unit: 'м' },
  { key: 'schematicBasis', label: 'Основание длины и отметки', type: 'text', section: 'technical' },
  { key: 'nextInspection', label: 'Следующий учебный осмотр', type: 'date', section: 'condition' },
];
const registeredTypes = new Set([
  'district', 'building', 'facility', 'network', 'equipment', 'meter', 'lift', 'courtyard', 'park',
  'hop_property_scope', 'hop_courtyard_asset', 'hop_network_asset', 'hop_structure_asset',
]);
const trainingFields = { geo_dataset_kind: 'training' } as const;
const workAssets = { H2: 'DEF-H2-WATER', SHOP: 'DEF-SHOP-WATER', OFFICE: 'DEF-OFFICE-HVAC' } as const;
const localRoots = {
  H1: { dx: -100, z: -95, depth: 24, floors: 9, organization: 'ORG-KSK' },
  H2: { dx: 80, z: -95, depth: 22, floors: 6, organization: 'ORG-KSK' },
  H3: { dx: -100, z: 65, depth: 30, floors: 12, organization: 'ORG-OSI' },
  H4: { dx: 80, z: 65, depth: 20, floors: 5, organization: 'ORG-H4' },
  SHOP: { dx: 120, z: 140, depth: 22, floors: 2, organization: 'ORG-SHOP' },
  OFFICE: { dx: -35, z: 150, depth: 26, floors: 3, organization: 'ORG-OFFICE' },
} as const;
type Consumer = keyof typeof localRoots;
const allHouses = ['H1', 'H2', 'H3', 'H4'] as const;

type Circuit = {
  key: string; resource: HousePassportResource; label: string; z: number; west: number; east: number;
  lead: number; elevation: number; endpoint: EquipmentKind; segment: EquipmentKind; reverse?: boolean;
  subtype?: 'stormwater'; consumers: readonly Consumer[];
};
const circuits: readonly Circuit[] = [
  { key: 'WATER', resource: 'water', label: 'Водоснабжение', z: -40, west: -190, east: 150, lead: 120, elevation: -1.9, endpoint: 'Запорная и регулирующая арматура', segment: 'Ввод', consumers: [...allHouses, 'SHOP'] },
  { key: 'SEWER', resource: 'sewer', label: 'Бытовая канализация', z: -26, west: -205, east: 155, lead: 124, elevation: -2.3, endpoint: 'Колодец', segment: 'Канализационный выпуск', reverse: true, consumers: [...allHouses, 'SHOP', 'OFFICE'] },
  { key: 'HEAT', resource: 'heating', label: 'Теплоснабжение', z: -44, west: -197, east: 127, lead: 126, elevation: -1.5, endpoint: 'Тепловой узел', segment: 'Трубопровод', consumers: allHouses },
  { key: 'ELECTRIC', resource: 'electric', label: 'Электроснабжение', z: -31, west: -183, east: 158, lead: 128, elevation: -0.9, endpoint: 'Распределительный щит или шкаф', segment: 'Кабельная линия', consumers: [...allHouses, 'SHOP', 'OFFICE'] },
  { key: 'GAS', resource: 'gas', label: 'Газоснабжение', z: -49, west: -213, east: -71, lead: 132, elevation: 1.2, endpoint: 'Запорная и регулирующая арматура', segment: 'Трубопровод', consumers: ['H1'] },
  { key: 'COMMS', resource: 'telecom', label: 'Связь', z: -35, west: -180, east: 163, lead: 134, elevation: -0.5, endpoint: 'Распределительный щит или шкаф', segment: 'Кабельная линия', consumers: [...allHouses, 'OFFICE'] },
  { key: 'STORM', resource: 'sewer', subtype: 'stormwater', label: 'Ливневое водоотведение', z: -22, west: -218, east: 164, lead: 137, elevation: -1.2, endpoint: 'Ливневый водоотвод', segment: 'Ливневый водоотвод', reverse: true, consumers: ['H2', 'H4', 'SHOP'] },
];

const rareExamples = [
  { templateId: 'engineering:6', parent: 'CS28-H1', asset: 'CS29-NET-H1-GAS', reason: 'Учебная надземная газовая ветка Т-1 с собственным запорным узлом.' },
  { templateId: 'engineering:7', parent: 'CS28-UTILITY', asset: 'CS29-UTILITY-GENERATOR', reason: 'Резервное питание насосной общего узла, учебный генератор.' },
  { templateId: 'lifts:5', parent: 'CS28-OFFICE', asset: 'CS29-OFFICE-PLATFORM', reason: 'Обособленная подъёмная платформа на входе в офис. В Т-4 сохранён пандус.' },
  { templateId: 'sanitation:5', parent: 'CS28-H2', asset: 'CS29-H2-WASTE-CHUTE', reason: 'Мусоропровод Т-2 с отдельным регламентом санитарного осмотра.' },
  { templateId: 'security:4', parent: 'CS28-SHOP', asset: 'CS29-SHOP-CAMERA', reason: 'Локальная учебная камера входной зоны, без трансляции и записей людей.' },
  { templateId: 'security:1', parent: 'CS28-OFFICE', asset: 'CS29-OFFICE-FIRE-SAFETY', reason: 'Своя карточка дымоудаления и пожарного насоса, отдельно от штатной вентиляции.' },
  { templateId: 'security:6', parent: 'CS28-UTILITY', asset: 'CS29-UTILITY-EARTHING', reason: 'Учебный контур заземления и молниезащиты распределительного узла.' },
  { templateId: 'security:5', parent: 'CS28-OFFICE', asset: 'CS29-OFFICE-SECURITY', reason: 'Локальный пост доступа офиса, без договорных обязательств и реальных лиц.' },
  { templateId: 'control:1', parent: 'CS28-H1', asset: 'CS29-H1-ASSESSMENT', reason: 'Учебная заявка на обследование кровли с границами и условиями результата.' },
  { templateId: 'control:4', parent: 'CS28-H3', asset: 'CS29-H3-MODERNIZATION', reason: 'Учебный план модернизации теплового ввода, работы не утверждены.' },
  { templateId: 'control:5', parent: 'CS28-H4', asset: 'CS29-H4-DESIGN', reason: 'Внутреннее учебное задание на схему водостока, без внешнего согласования.' },
  { templateId: 'communications:3', parent: 'CS28-H2', asset: 'CS29-H2-DIGITAL', reason: 'Локальный учебный шкаф связи и поддержка внутреннего реестра обращений, без внешней интеграции.' },
  { templateId: 'business:3', parent: 'CS28-SHOP', asset: 'CS29-SHOP-CHARGER', reason: 'Собственная условная точка зарядки на участке магазина, стоимость и оплата не назначены.' },
  { templateId: 'business:4', parent: 'CS28-SHOP', asset: 'CS29-SHOP-STORAGE', reason: 'Учебное помещение хранения собственной торговли, без услуг соседям.' },
  { templateId: 'business:5', parent: 'CS28-UTILITY', asset: 'CS29-UTILITY-WORKSHOP', reason: 'Учебное место ремонта оборудования площадки, без внешних заказов.' },
  { templateId: 'energy:3', parent: 'CS28-OFFICE', asset: 'CS29-OFFICE-SOLAR', reason: 'Условные панели на кровле офиса, без генерации или внешнего учёта в приложении.' },
] as const;

function point(dx: number, z: number): Point { return [CASPIAN_CENTER[0] + dx, z]; }
function geometryData(id: string, geometry: Geometry): RecordData {
  const vertices = 'path' in geometry ? geometry.path : 'polygon' in geometry ? geometry.polygon : [geometry.point];
  const xs = vertices.map(vertex => vertex[0]);
  const zs = vertices.map(vertex => vertex[1]);
  const [longitude, latitude] = caspianLocalToWgs84([(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...zs) + Math.max(...zs)) / 2]);
  return {
    ...trainingFields, geo_longitude: longitude, geo_latitude: latitude,
    geo_source_id: 'synthetic:caspian-v028:' + id, geo_synthetic_geometry: JSON.stringify(geometry),
  };
}
export function caspianSchematicLength(vertices: Point[]): number {
  return Math.round(syntheticLineLength(vertices) * 1000) / 1000;
}

export interface Caspian029Plan {
  fields: Array<{ typeId: string; field: FieldDefinition }>;
  updates: Array<{ legacy: Entity; data: RecordData }>;
  creates: Array<{ id: string; entity: EntityInput }>;
  relations: Array<{ id: string; relation: RelationInput }>;
  readings: Array<{ id: string; reading: MeterReadingInput }>;
}

export function createCaspian029Plan(createdAt: string): Caspian029Plan {
  const baseline = createCaspianState(createdAt);
  const prior = new Map(baseline.entities.map(entity => [entity.id, entity]));
  const updates = new Map<string, RecordData>();
  const creates: Caspian029Plan['creates'] = [];
  const relations: Caspian029Plan['relations'] = [];
  const readings: Caspian029Plan['readings'] = [];
  const date = createdAt.slice(0, 10);
  const day = (delta: number) => new Date(Date.parse(createdAt) + delta * 86_400_000).toISOString().slice(0, 10);
  function update(id: string, data: RecordData = {}) {
    if (!prior.has(id)) throw new Error('Отсутствует исходная запись ' + id);
    updates.set(id, { ...updates.get(id), ...trainingFields, ...data });
  }
  function create(id: string, typeId: string, name: string, parentId: string, description: string, data: RecordData, geometry?: Geometry) {
    creates.push({
      id,
      entity: {
        typeId, name, parentId, description, address: 'Учебный район в Каспии',
        status: 'active', visibility: 'members', source: CASPIAN_029_SOURCE,
        data: {
          ...trainingFields, syntheticFixtureKey: id, syntheticCreatedAt: date, ...data,
          ...(geometry ? geometryData(id, geometry) : {}),
        },
      },
    });
  }
  function link(id: string, fromId: string, toId: string, type: RelationInput['type'], label: string) {
    relations.push({ id: 'CS29-REL-' + id, relation: { fromId, toId, type, label, source: CASPIAN_029_SOURCE, validFrom: date } });
  }
  function networkDetails(assetKind: EquipmentKind, circuit: Circuit, where: string, boundary: string): RecordData {
    return {
      assetKind, resource: circuit.resource, location: where, responsibilityBoundary: boundary,
      maintenance: 'Учебный регламент эксплуатационной службы, осмотр и регистрация результата',
      testDate: day(-6), nextInspection: day(28), condition: 'Учебный осмотр: рабочее состояние',
    };
  }
  function networkPoint(id: string, name: string, parentId: string, coordinate: Point, circuit: Circuit, where: string, boundary: string, assetKind = circuit.endpoint) {
    create(id, 'hop_network_asset', name, parentId, 'Условная точка схемы, обслуживание по границе ответственности.',
      networkDetails(assetKind, circuit, where, boundary),
      { kind: 'node', point: coordinate, height: 0.8, levels: null, resource: circuit.resource, subtype: circuit.subtype, elevation: circuit.elevation });
  }
  function lineData(id: string, circuit: Circuit, vertices: Point[]) {
    const length = caspianSchematicLength(vertices);
    return {
      ...geometryData(id, { kind: 'network', path: vertices, height: 0, levels: null, resource: circuit.resource, subtype: circuit.subtype, elevation: circuit.elevation }),
      length, schematicLength: length, schematicBasis: 'Длина в метрах по условной полилинии; отметка не является геодезическим измерением.',
    };
  }
  for (const entity of baseline.entities) update(entity.id);
  const [left, top, right, bottom] = CASPIAN_BOUNDS;
  update('CS28-DISTRICT', geometryData('CS28-DISTRICT', { kind: 'territory',
    polygon: [[left, top], [right, top], [right, bottom], [left, bottom], [left, top]], height: 0, levels: null }));
  const house4 = prior.get('CS28-H4')!;
  update(house4.id, { geo_synthetic_geometry: JSON.stringify({
    ...JSON.parse(String(house4.data.geo_synthetic_geometry)), roof: { kind: 'gable', rise: 4, axis: 'x', color: '#376852' },
  }) });
  // Circuit geometry is contained in individually protected records. Shared
  // mains carry no consumer identifier or private branch geometry in their data.
  for (const circuit of circuits) {
    const { key, label, consumers, reverse } = circuit;
    const trunkId = key === 'WATER' ? 'CS28-NETWORK-WATER' : 'CS29-TRUNK-' + key;
    const hubNode = 'CS29-NODE-UTILITY-' + key;
    const farNode = 'CS29-NODE-CORRIDOR-' + key;
    const hubPoint = point(-175, circuit.lead), farPoint = point(circuit.east, circuit.z);
    const path = [hubPoint, point(circuit.west, circuit.lead), point(circuit.west, circuit.z), farPoint];
    if (reverse) path.reverse();
    const boundary = 'Общий коридор до границ отдельных присоединений, без сведений о чужих объектах.';
    networkPoint(hubNode, label + ' · узел Т-У1', 'CS28-UTILITY', hubPoint, circuit, 'Оборудование технического узла', boundary);
    networkPoint(farNode, label + ' · край общего коридора', 'CS28-UTILITY', farPoint, circuit, 'Оконечная точка схемы общего коридора', boundary);
    if (key === 'WATER') update(trunkId, { ...lineData(trunkId, circuit, path), nextInspection: day(28) });
    else create(trunkId, 'network', 'Общая условная сеть · ' + label, 'CS28-UTILITY', 'Трасса общей учебной схемы.',
      { ...lineData(trunkId, circuit, path), resource: circuit.resource, boundary, year: 2020, condition: 'Учебный осмотр: рабочее состояние', nextInspection: day(28), measurementSource: 'Условная полилиния в метрах, не геодезическая съёмка' });
    link('TRUNK-' + key + '-FROM', reverse ? farNode : hubNode, trunkId, 'supplies', 'Начало потока по схеме');
    link('TRUNK-' + key + '-TO', trunkId, reverse ? hubNode : farNode, 'supplies', 'Конец потока по схеме');
    link('TRUNK-' + key + '-MAINTAINS', 'ORG-KSK', trunkId, 'maintains', 'Общий учебный узел');
    for (const consumer of consumers) {
      const root = localRoots[consumer], parent = 'CS28-' + consumer;
      const suffix = key === 'WATER' ? 'INLET' : key;
      const oldId = 'NET-' + consumer + '-' + suffix;
      const id = prior.has(oldId) ? oldId : 'CS29-' + oldId;
      const tap = 'CS29-NODE-' + consumer + '-' + key + '-TAP', entry = 'CS29-NODE-' + consumer + '-' + key + '-ENTRY';
      const offset = key === 'HEAT' ? -8 : key === 'ELECTRIC' ? 8 : key === 'SEWER' ? -12 : key === 'COMMS' ? 12 : key === 'STORM' ? -16 : 0;
      const junction = point(root.dx + offset, circuit.z);
      const side = Math.sign(circuit.z - root.z);
      const wall = point(root.dx + offset, root.z + side * root.depth / 2);
      const branchPath = reverse ? [wall, junction] : [junction, wall];
      const ownBoundary = 'Собственное присоединение от учебной точки подключения до границы здания.';
      networkPoint(tap, label + ' · присоединение ' + consumer, parent, junction, circuit, 'Точка собственного присоединения на общем коридоре', ownBoundary);
      networkPoint(entry, label + ' · граница здания ' + consumer, parent, wall, circuit, 'Собственная точка ввода/выпуска', ownBoundary);
      const data = lineData(id, circuit, branchPath);
      if (prior.has(id)) update(id, data);
      else create(id, 'hop_network_asset', label + ' · участок ' + consumer, parent, 'Собственная трасса в учебной геометрии.',
        { ...networkDetails(circuit.segment, circuit, 'Между двумя точками схемы', ownBoundary), ...data });
      const keyPrefix = consumer + '-' + key;
      link(keyPrefix + '-JOINT', tap, trunkId, 'located', 'Присоединение к своему ресурсу в общем коридоре');
      link(keyPrefix + '-FROM', reverse ? entry : tap, id, 'supplies', 'Начало потока по схеме');
      link(keyPrefix + '-TO', id, reverse ? tap : entry, 'supplies', 'Конец потока по схеме');
      link(keyPrefix + '-SERVICE', id, parent, 'serves', 'Собственный потребитель');
      link(keyPrefix + '-MAINTAINS', root.organization, id, 'maintains', 'Эксплуатационная зона организации');
      if (key === 'WATER' && (consumer === 'H2' || consumer === 'SHOP')) {
        const defect = workAssets[consumer];
        update(defect);
        link(keyPrefix + '-DEFECT', defect, id, 'located', 'Место учебного замечания по утечке');
      }
      const meterId = 'METER-' + consumer + '-' + key;
      if (prior.has(meterId)) {
        update(meterId, geometryData(meterId, {
          kind: 'meter', point: [wall[0], wall[1] - side * 2], height: 0.45, levels: null,
          resource: circuit.resource, floor: consumer === 'SHOP' || consumer === 'OFFICE' ? 1 : 0,
        }));
        link(keyPrefix + '-METER', meterId, entry, 'measures', 'Собственный учёт ресурса и журнал');
      }
      if (key === 'GAS' && consumer === 'H1') {
        const gasMeter = 'CS29-METER-H1-GAS';
        create(gasMeter, 'meter', 'Газ · общий учебный прибор Т-1', parent, 'Ручной журнал собственного учебного газового ввода.',
          { resource: 'Газ', model: 'TEST-GAS-METER', serial: 'TEST-T1-GAS-01', unit: 'м³', coverage: 'Только собственный ввод Т-1',
            verificationDate: day(180), sourceMode: 'Ручные учебные показания' },
          { kind: 'meter', point: [wall[0], wall[1] - side * 2], height: 0.45, levels: null, resource: 'gas', floor: 0 });
        link(keyPrefix + '-METER', gasMeter, entry, 'measures', 'Собственный газовый ввод Т-1 и журнал показаний');
        readings.push(
          { id: 'CS29-READING-H1-GAS-01', reading: { meterId: gasMeter, date: day(-30), value: 40, source: CASPIAN_029_SOURCE } },
          { id: 'CS29-READING-H1-GAS-02', reading: { meterId: gasMeter, date, value: 52.5, source: CASPIAN_029_SOURCE } },
        );
      }
    }
  }
  for (const [key, root] of Object.entries(localRoots)) {
    const parent = 'CS28-' + key;
    const isHouse = /^H[1-4]$/u.test(key);
    const ventilationId = isHouse ? 'NET-' + key + '-VENT' : key === 'OFFICE' ? 'HVAC-OFFICE-01' : 'CS29-SHOP-VENTILATION';
    const indoor: AssetPlacement = {
      kind: 'equipment', point: point(root.dx + 4, root.z + 4), height: 1.3, levels: null,
      resource: 'ventilation', floor: isHouse ? 1 : root.floors,
    };
    if (prior.has(ventilationId)) update(ventilationId, geometryData(ventilationId, indoor));
    else create(ventilationId, 'hop_network_asset', 'Вентиляция магазина', parent, 'Вентиляция собственного нежилого здания.',
      { assetKind: 'Вентилятор', resource: 'ventilation', location: 'Техническая зона магазина', condition: 'Учебный осмотр выполнен', testDate: day(-6), nextInspection: day(28), responsibilityBoundary: 'Собственный объект магазина' }, indoor);
    link(key + '-VENT-SERVICE', ventilationId, parent, 'serves', 'Внутренняя система здания');
    link(key + '-VENT-MAINTAINS', root.organization, ventilationId, 'maintains', 'Своя эксплуатационная служба');
    if (key === 'OFFICE') {
      update(workAssets.OFFICE);
      link('OFFICE-VENT-DEFECT', workAssets.OFFICE, ventilationId, 'located', 'Замечание к собственной вентиляционной установке');
      const outletId = 'CS29-OFFICE-VENT-OUTLET';
      const ductId = 'CS29-NET-OFFICE-VENT-DUCT';
      const outlet = point(root.dx - 7, root.z + 2);
      const path = [indoor.point, point(root.dx - 3, root.z + 4), point(root.dx - 3, root.z + 2), outlet];
      const length = caspianSchematicLength(path);
      create(outletId, 'hop_network_asset', 'Собственный выпуск вентиляции офиса', parent, 'Выпуск вентиляции на условном техническом уровне.',
        { assetKind: 'Канал или шахта вентиляции', resource: 'ventilation', location: 'Собственный технический уровень', responsibilityBoundary: 'Только офис Т-Ю1', testDate: day(-6), nextInspection: day(28) },
        { kind: 'node', point: outlet, height: 0.6, levels: null, resource: 'ventilation', floor: 3, elevation: 9 });
      create(ductId, 'hop_network_asset', 'Воздуховод от вентилятора офиса к выпуску', parent, 'Собственный внутренний воздуховод.',
        { assetKind: 'Канал или шахта вентиляции', resource: 'ventilation', location: 'Технический уровень офиса', length, schematicLength: length,
          schematicBasis: 'Условная длина по схеме, без исполнительной съёмки.', responsibilityBoundary: 'Только офис Т-Ю1',
          testDate: day(-6), nextInspection: day(28), condition: 'Проверяется с собственным вентилятором' },
        { kind: 'network', path, height: 0, levels: null, resource: 'ventilation', floor: 3, elevation: 9 });
      link('OFFICE-VENT-FLOW-FROM', ventilationId, ductId, 'supplies', 'Начало движения воздуха по учебной схеме');
      link('OFFICE-VENT-FLOW-TO', ductId, outletId, 'supplies', 'Выход вентиляции по учебной схеме');
    }
    if (!isHouse) continue;
    for (const kind of ['PUMP', 'SENSOR', 'DOOR'] as const) {
      const id = kind + '-' + key;
      update(id, geometryData(id, { kind: 'equipment', point: point(root.dx + (kind === 'PUMP' ? -4 : kind === 'SENSOR' ? 0 : 8), root.z - 3),
        height: kind === 'PUMP' ? 1 : 0.45, levels: null, floor: kind === 'DOOR' ? 1 : 0,
        resource: kind === 'DOOR' ? 'telecom' : 'water' }));
    }
    for (const index of [1, 2]) {
      const id = 'LIFT-' + key + '-0' + index;
      if (prior.has(id)) update(id, geometryData(id, { kind: 'lift', point: point(root.dx + (index === 1 ? -10 : 10), root.z), height: 2.25, levels: null, floor: 1, stops: root.floors }));
    }
  }
  // Retain the accepted path/area records. Their dimensions represent the
  // surface, not an additional pipe or building.
  const territoryPaths = [
    { id: 'COURTYARD-H2-PATH', points: [point(45, -39), point(115, -39)] },
    { id: 'COURTYARD-H4-RAMP', points: [point(72, 82), point(88, 82)] },
  ];
  for (const route of territoryPaths) update(route.id, geometryData(route.id, { kind: 'path', path: route.points, height: 0, levels: null }));
  update('CS28-H1', { gasConnection: 'Учебное подключение по собственной ветке и запорному узлу' });
  // The accepted count/height/roof geometry for all other houses is untouched.
  // Associated dossier records are deliberately geometry-free.
  const physicalExamples: Array<[string, string, string, number, number, number | undefined, HousePassportResource | undefined]> = [
    ['CS29-UTILITY-GENERATOR', 'CS28-UTILITY', 'Резервный генератор', -179, 140, 1, 'electric'],
    ['CS29-OFFICE-PLATFORM', 'CS28-OFFICE', 'Подъёмная платформа у офисного входа', -39, 152, 1, undefined],
    ['CS29-H2-WASTE-CHUTE', 'CS28-H2', 'Мусоропровод Т-2', 69, -92, 1, undefined],
    ['CS29-SHOP-CAMERA', 'CS28-SHOP', 'Учебная камера входа магазина', 116, 134, 1, 'telecom'],
    ['CS29-UTILITY-EARTHING', 'CS28-UTILITY', 'Контур заземления и молниезащиты', -168, 144, undefined, 'electric'],
    ['CS29-OFFICE-SECURITY', 'CS28-OFFICE', 'Локальный пост доступа офиса', -32, 146, 1, 'telecom'],
    ['CS29-H2-DIGITAL', 'CS28-H2', 'Шкаф связи и локального реестра', 89, -95, 1, 'telecom'],
    ['CS29-SHOP-CHARGER', 'CS28-SHOP', 'Учебная точка зарядки на участке', 130, 154, undefined, 'electric'],
    ['CS29-OFFICE-SOLAR', 'CS28-OFFICE', 'Учебные солнечные панели', -29, 150, 3, 'electric'],
    ['CS29-OFFICE-FIRE-PUMP', 'CS28-OFFICE', 'Отдельный учебный пожарный насос', -44, 146, 1, 'water'],
    ['CS29-OFFICE-SMOKE', 'CS28-OFFICE', 'Установка учебного дымоудаления', -43, 153, 3, 'ventilation'],
    ['CS29-H3-HEAT-EXCHANGER', 'CS28-H3', 'Теплообменник собственного ввода Т-3', -108, 62, 0, 'heating'],
  ];
  for (const [id, parent, name, x, z, floor, resource] of physicalExamples) create(id, 'equipment', name, parent,
    'Инвентарная карточка собственного оборудования, без внешней интеграции.',
    { model: 'TEST-' + id, year: 2026, capacity: 'Учебные параметры проверяются по своей программе', condition: 'Зарегистрировано для учебного осмотра', serviceDate: day(28), ...(resource ? { resource } : {}) },
    { kind: 'equipment', point: point(x, z), height: 0.9, levels: null, floor, resource });
  create('CS29-OFFICE-FIRE-SAFETY', 'hop_safety_system', 'Офис · дымоудаление и пожарный насос', 'CS28-OFFICE',
    'Учебная система для отдельной проверки. Проверка не устанавливает соответствие реальным нормам.',
    { systemKind: 'Дымоудаление и пожаротушение', assetScope: 'Собственная противопожарная система офиса', responsible: 'Учебная служба офиса', lastTest: day(-7), nextTest: day(21), testConclusion: 'План учебной проверки зафиксирован' });
  for (const key of ['FIRE-PUMP', 'SMOKE'] as const) link('OFFICE-' + key, 'CS29-OFFICE-' + key, 'CS29-OFFICE-FIRE-SAFETY', 'serves', 'Физический элемент одной противопожарной системы');

  for (const [asset, parent, label] of [
    ['CS29-SHOP-STORAGE', 'CS28-SHOP', 'Складское помещение собственного магазина'],
    ['CS29-UTILITY-WORKSHOP', 'CS28-UTILITY', 'Мастерская обслуживания учебного узла'],
  ] as const) create(asset, 'hop_structure_asset', label, parent, 'Функциональная карточка собственного технического помещения.',
    { element: label, material: 'Учебная конструкция', location: 'Собственная техническая зона', condition: 'Подлежит локальному осмотру', inspectionDate: day(-5), nextInspection: day(28) });
  for (const [asset, parent, label, scope] of [
    ['CS29-H1-ASSESSMENT', 'CS28-H1', 'Проект задания на обследование кровли', 'ROOF-H1-01'],
    ['CS29-H3-MODERNIZATION', 'CS28-H3', 'Учебная заявка на модернизацию ввода', 'CS29-H3-HEAT-EXCHANGER'],
    ['CS29-H4-DESIGN', 'CS28-H4', 'Разработка учебной схемы водостока', 'CS29-NET-H4-STORM'],
  ] as const) {
    create(asset, 'hop_maintenance_plan', label, parent, 'Внутренний учебный план, без заказа услуг, юридического согласования и оплаты.',
      { operation: label, assetScope: scope, planBasis: 'Условное задание пользователя', nextDue: day(35), responsible: 'Техническая служба собственного объекта', acceptanceCriteria: 'Зафиксировать границы, объёмы, наблюдения и учебный протокол' });
    if (prior.has(scope)) update(scope);
    link(asset.slice(5), asset, scope, 'serves', 'Объект учебного задания');
  }
  for (const example of rareExamples) {
    const template = serviceRecordTemplates.find(item => item.id === example.templateId)!;
    const serviceId = 'CS29-SERVICE-' + example.templateId.replace(':', '-').toUpperCase();
    create(serviceId, 'hop_service_plan', 'Учебная услуга · ' + template.title, example.parent, example.reason, {
      ...template.initialData, validFrom: date, validTo: day(365), provider: 'Техническая служба собственного объекта',
      appliesTo: example.asset, exclusions: 'Без внешних услуг и фактической оплаты',
      frequency: 'По учебному плану обслуживания', serviceWindow: 'Условный локальный график',
      qualityCriteria: 'Осмотр указанного элемента и отдельный учебный отчёт',
      reportingEvidence: 'Рабочая запись, геометрия при наличии и протокол проверки', nextService: day(28),
    });
    link(serviceId.slice(5), serviceId, example.asset, 'serves', 'Собственный пример услуги');
  }
  for (const { key, assetId, caseId, meterId } of caspian029EngineeringScenarios) {
    update(caseId);
    link(key + '-CASE', assetId, caseId, 'serves', 'Связанная учебная история: работа, ответственный, документы');
    link(key + '-METER-CASE', meterId, caseId, 'serves', 'Собственный учёт и рабочая история');
  }
  for (const entry of creates) if (entry.entity.parentId && prior.has(entry.entity.parentId)) update(entry.entity.parentId);
  const annotatedTypes = new Set([...registeredTypes, ...creates.map(item => item.entity.typeId), ...[...updates.keys()].map(id => prior.get(id)!.typeId)]);
  const geometryTypes = new Set([...creates.filter(item => item.entity.data.geo_synthetic_geometry !== undefined).map(item => item.entity.typeId),
    ...[...updates].filter(([, data]) => data.geo_synthetic_geometry !== undefined).map(([id]) => prior.get(id)!.typeId)]);
  const fields = baseline.types.filter(type => annotatedTypes.has(type.id)).flatMap(type => {
    const extensions = [trainingClassificationField,
      ...(geometryTypes.has(type.id) ? physicalGeometryFields : []),
      ...(['hop_network_asset', 'network', 'equipment'].includes(type.id) ? networkFields : []),
    ];
    return extensions.filter(field => !type.fields.some(old => old.key === field.key)).map(field => ({ typeId: type.id, field }));
  });
  return { fields, updates: [...updates].map(([id, data]) => ({ legacy: prior.get(id)!, data })), creates, relations, readings };
}

export const caspian029EngineeringScenarios = [
  { key: 'H2-WATER', rootId: 'CS28-H2', assetId: 'NET-H2-INLET', caseId: 'CS28-H2-C01', meterId: 'METER-H2-WATER', defectId: 'DEF-H2-WATER' },
  { key: 'SHOP-WATER', rootId: 'CS28-SHOP', assetId: 'NET-SHOP-INLET', caseId: 'CS28-SHOP-C01', meterId: 'METER-SHOP-WATER', defectId: 'DEF-SHOP-WATER' },
  { key: 'OFFICE-HVAC', rootId: 'CS28-OFFICE', assetId: 'HVAC-OFFICE-01', caseId: 'CS28-OFFICE-C02', meterId: 'METER-OFFICE-ELECTRIC', defectId: 'DEF-OFFICE-HVAC' },
] as const;

export function caspian029Coverage(state: WorkspaceState, observedAt = new Date().toISOString()) {
  const entities = new Map(state.entities.map(entity => [entity.id, entity]));
  const baseTemplates = new Map(caspianServiceApplicability().map(item => [item.templateId, item]));
  const examples = new Map<string, typeof rareExamples[number]>(rareExamples.map(item => [item.templateId, item]));
  return {
    classification: 'Учебные данные',
    seedVersion: CASPIAN_029_SEED_VERSION,
    accounts: accountDefinitions.map(({ key, roots, modules, admin, disabled }) => ({ key, expectedRoots: roots, expectedModules: modules, admin, disabled: disabled ?? false })),
    modules: houseOperationModules.map(module => ({
      id: module.id, title: module.title,
      recordIds: state.entities.filter(entity => module.typeIds.includes(entity.typeId)).map(entity => entity.id),
      action: module.workflow.join(' → '), path: 'Паспорт объекта → ' + module.title,
      label: 'Фактические записи. Действия подтверждаются отдельными проверками.',
    })),
    templates: serviceRecordTemplates.map(template => {
      const example = examples.get(template.id);
      const previous = baseTemplates.get(template.id)!;
      const entityId = example?.parent ?? previous.entityId;
      const recordId = example ? 'CS29-SERVICE-' + template.id.replace(':', '-').toUpperCase() : previous.recordId;
      const assetId = example?.asset ?? null;
      return {
        id: template.id, title: template.title, entityId, recordId, assetId,
        addedIn029: !!example,
        presence: recordId && entities.has(recordId) && (!assetId || entities.has(assetId)) ? 'PRESENT' : 'MISSING',
        description: example?.reason ?? previous.reason,
        path: 'Паспорт объекта → Услуги → ' + template.title,
        href: recordId ? '#records?id=' + encodeURIComponent(recordId) : null,
      };
    }),
    geometry: projectSyntheticMap(state, () => true, observedAt).features.map(feature => ({
      id: feature.entityId, name: feature.name, parentId: entities.get(feature.entityId)?.parentId ?? null,
      kind: feature.kind, resource: 'resource' in feature ? feature.resource ?? null : null,
      subtype: 'subtype' in feature ? feature.subtype ?? null : null, floor: 'floor' in feature ? feature.floor ?? null : null,
      path: 'Карта → ' + feature.name + ' → Паспорт объекта',
    })),
    preservedCases: caseDefinitions.map(item => ({
      id: item.id, present: entities.has(item.id), rootId: item.entityId, recordIds: item.recordIds.filter(id => entities.has(id)),
    })),
    scenarios: caspian029EngineeringScenarios.map(example => ({
      ...example,
      path: 'Карта → трасса или оборудование → история → работа или документ → сводка объекта',
      present: [example.assetId, example.caseId, example.meterId, example.defectId].every(id => entities.has(id)),
    })),
    gasReadingIds: state.readings?.filter(reading => reading.meterId === 'CS29-METER-H1-GAS' && !reading.voidedAt).map(reading => reading.id) ?? [],
    roleModules: CASPIAN_MODULES,
  };
}
