import type { DocumentRecord, Entity, FieldDefinition, LedgerEntry, ObjectTypeDefinition, SectionKey, WorkspaceState } from './contracts.ts';
import type { AktauDossier, EvidenceDocument, EvidenceFact, EvidenceSection } from './aktau-evidence.ts';
import { CHARGE_PERIOD_TYPE } from './training-utility-accounting.ts';
import { HOUSE_NETWORK_ASSET_KIND_LABELS, houseOperationTypes } from './house-operations-catalog.ts';

export type HousePassportView = 'overview' | 'records' | 'documents' | 'tariffs' | 'ledger' | 'works' | 'places' | 'rules' | 'facts' | 'publications' | 'governance' | 'regulatory';
export type HousePassportResource = 'water' | 'sewer' | 'heating' | 'electric' | 'gas' | 'ventilation' | 'telecom';
export type HousePassportAssetKind = 'inlet' | 'pipe' | 'riser' | 'valve' | 'pump' | 'reservoir' | 'meter' | 'outlet' | 'well' | 'drain' | 'heat-unit' | 'radiator' | 'shield' | 'line' | 'generator' | 'duct' | 'fan' | 'roof' | 'facade' | 'foundation' | 'floor' | 'stair' | 'basement' | 'lift';
export const HOUSE_PASSPORT_ASSET_KIND_LABELS: Record<HousePassportAssetKind, string> = {
  ...HOUSE_NETWORK_ASSET_KIND_LABELS,
  meter: 'Прибор учёта', roof: 'Кровля', facade: 'Фасад', foundation: 'Фундамент',
  floor: 'Перекрытие', stair: 'Лестница', basement: 'Подвал', lift: 'Лифт',
};
export interface HousePassportNode {
  id: string; label: string; description: string; view?: HousePassportView; icon?: string;
  moduleIds?: string[]; typeIds?: string[]; fieldKeys?: string[]; fieldSections?: SectionKey[]; houseFieldKeys?: string[];
  factIds?: string[]; factSections?: EvidenceSection[]; documentIds?: string[]; documentCategories?: string[];
  resource?: HousePassportResource | 'other'; assetKinds?: HousePassportAssetKind[];
  fund?: 'current' | 'savings'; ledgerKinds?: LedgerEntry['kind'][]; children?: HousePassportNode[];
}
export interface HousePassportField { typeId: string; field: FieldDefinition }

const NETWORK_TYPES = ['hop_network_asset', 'network', 'equipment'];
const METER_TYPES = ['hop_meter_point', 'meter'];
const HOUSE_TYPES = ['geo_building', 'building'];
// A standalone non-residential building has its own facility passport. Keep
// house boundary semantics separate: nested facilities remain ordinary children.
const PASSPORT_ROOT_TYPES = [...HOUSE_TYPES, 'facility'];
const TRAINING_AREA_FIELDS = ['areaTotalUsablePremises', 'areaResidentialPremises', 'areaLivingRooms', 'areaPrivateAuxiliary', 'areaPrivateCommercialPremises', 'areaCommonCirculation', 'areaCommonTechnicalBasement', 'areaCommonUsable', 'areaAboveGroundStructural', 'areaBasementStructural', 'areaStructural', 'areaGrossIncludingBasement', 'areaAboveGroundGross', 'areaTechnicalFootprint', 'areaMapSchematicFloor', 'areaMapSchematicFootprint', 'areaAssessmentCurrent', 'areaAssessmentSavings', 'areaOdnDenominator', 'areaSourceKey', 'areaSourceNature', 'areaBasisDate', 'areaLegacyTreatment'];
const HOUSE_RESOURCE_FIELDS: Partial<Record<HousePassportResource, string[]>> = { water: ['waterConnection'], heating: ['heatConnection'], electric: ['electricCapacity'], gas: ['gasConnection'] };
const NETWORK_FIELDS = ['assetKind', 'resource', 'location', 'length', 'diameter', 'material', 'model', 'capacity', 'pressureVoltage', 'commissioned', 'year', 'boundary', 'responsibilityBoundary', 'upstream', 'downstream', 'measurementSource', 'isolationPoints', 'meterRefs', 'maintenance', 'serviceDate', 'testDate', 'condition', 'emergencyProcedure', 'documentRefs', 'evidenceDate'];
const METER_FIELDS = ['resource', 'serial', 'model', 'unit', 'coefficient', 'location', 'coverage', 'excludedConsumers', 'meterReference', 'reading', 'readingDate', 'verificationDate', 'nextVerification', 'commissioned', 'seals', 'readingMethod', 'sourceMode', 'responsible', 'replacementBasis', 'documentRefs', 'evidenceDate'];

function node(id: string, label: string, description: string, options: Omit<HousePassportNode, 'id' | 'label' | 'description'> = {}): HousePassportNode {
  return { id, label, description, view: 'records', ...options };
}
function networkPart(resource: HousePassportResource, key: string, label: string, kind: HousePassportAssetKind, fields = NETWORK_FIELDS, facts: string[] = []): HousePassportNode {
  const metering = kind === 'meter';
  return node(`networks.${resource}.${key}`, label, metering ? 'Прибор, показания, граница учёта и поверка.' : 'Параметры, расположение, состояние и обслуживание.', {
    moduleIds: [metering ? 'metering' : 'networks'], typeIds: metering ? METER_TYPES : NETWORK_TYPES,
    resource, assetKinds: [kind], fieldKeys: fields, factIds: facts,
    ...(kind === 'inlet' && HOUSE_RESOURCE_FIELDS[resource] ? { houseFieldKeys: HOUSE_RESOURCE_FIELDS[resource] } : {}),
  });
}
function networkSystem(resource: HousePassportResource, label: string, description: string, parts: HousePassportNode[], facts: string[] = []): HousePassportNode {
  return node(`networks.${resource}`, label, description, { moduleIds: ['networks', 'metering'], typeIds: [...NETWORK_TYPES, ...METER_TYPES], resource, factIds: facts, houseFieldKeys: HOUSE_RESOURCE_FIELDS[resource], children: parts });
}
function account(fund: 'current' | 'savings', label: string): HousePassportNode {
  const id = fund === 'current' ? 'current-account' : 'savings-account';
  return node(id, label, fund === 'current' ? 'Содержание дома, поступления, расходы и обязательства.' : 'Накопления на капитальный ремонт и движение средств.', {
    view: 'ledger', icon: 'Wallet', moduleIds: ['accounts', 'reports'], typeIds: ['hop_house_account'], fund,
    children: [
      node(`${id}.details`, 'Реквизиты', 'Банк, назначение счёта, держатель и полномочия.', { moduleIds: ['accounts'], typeIds: ['hop_house_account'], fund, fieldKeys: ['fundKind', 'accountHolder', 'holderIdentifier', 'bankName', 'accountReference', 'currency', 'openedAt', 'houseScope', 'authorizedRoles', 'restrictionBasis'] }),
      node(`${id}.accruals`, 'Начисления и задолженность', 'Объём или площадь, ставка, связанные поступления и расчётный остаток.', { typeIds: [CHARGE_PERIOD_TYPE], fund }),
      node(`${id}.income`, 'Поступления', 'Входящий остаток и зачисления.', { view: 'ledger', fund, ledgerKinds: ['opening', 'income'] }),
      node(`${id}.expenses`, 'Расходы', 'Платежи, назначения и документы оплаты.', { view: 'ledger', fund, ledgerKinds: ['expense'] }),
      node(`${id}.commitments`, 'Обязательства', 'Принятые обязательства по договорам и работам.', { view: 'ledger', fund, ledgerKinds: ['commitment'] }),
      node(`${id}.statements`, 'Выписки и сверка', 'Периоды выписок, дата сверки и расхождения.', { moduleIds: ['accounts'], typeIds: ['hop_house_account'], fund, fieldKeys: ['lastStatementDate', 'statementPeriod', 'reconciledAt', 'reconciliationNote', 'openingBasis', 'documentRefs', 'evidenceDate'], documentCategories: ['Выписка', 'Акт сверки', 'Финансы'] }),
    ],
  });
}

/** Navigation categories are independent of the presence and number of installed house assets. */
export const HOUSE_PASSPORT_SECTIONS: HousePassportNode[] = [
  node('passport', 'Паспорт дома', 'Адрес, характеристики, состав имущества и основные даты.', {
    view: 'overview', icon: 'Building2', typeIds: PASSPORT_ROOT_TYPES, factSections: ['identity'],
    children: [
      node('passport.address', 'Адрес и назначение', 'Адрес, комплекс, назначение и идентификаторы здания.', { view: 'facts', typeIds: PASSPORT_ROOT_TYPES, fieldKeys: ['geo_kind', 'purpose', 'ownership', 'geo_longitude', 'geo_latitude', 'ownerNote'], factIds: ['address', 'complex', 'use'] }),
      node('passport.dimensions', 'Площади и этажность', 'Площади помещений, этажи, подъезды и квартиры.', { view: 'facts', typeIds: PASSPORT_ROOT_TYPES, fieldKeys: ['floors', 'geo_levels', ...TRAINING_AREA_FIELDS, 'area', 'livingArea', 'geo_footprint_area', 'entrances', 'apartments', 'geo_height'], factIds: ['levels', 'footprint'] }),
      node('passport.property', 'Общее имущество', 'Земля, помещения, границы и совместное пользование.', { moduleIds: ['property'], typeIds: ['hop_property_scope'], factIds: ['related-buildings'] }),
      node('passport.dates', 'Даты и события', 'Строительство, ввод и события дома.', { view: 'facts', typeIds: PASSPORT_ROOT_TYPES, fieldKeys: ['year', 'commissioned'], factSections: ['timeline'] }),
    ],
  }),
  node('technical', 'Конструкции', 'Кровля, фасад, фундамент, перекрытия и общие помещения.', {
    icon: 'Layers', moduleIds: ['roof', 'facade', 'structure'], typeIds: ['hop_roof_asset', 'hop_facade_asset', 'hop_structure_asset', 'structure'], factSections: ['technical'],
    houseFieldKeys: ['construction', 'walls', 'roof', 'energyClass', 'inspectionDate', 'condition', 'defects', 'facadeMaterial', 'facadeArea', 'facadeInspection', 'facadeCondition'],
    children: [
      node('technical.roof', 'Кровля', 'Покрытие, слои, водоотвод, осмотры и ремонты.', { moduleIds: ['roof'], typeIds: ['hop_roof_asset', 'structure'], assetKinds: ['roof'], houseFieldKeys: ['roof'], children: [
        node('technical.roof.covering', 'Покрытие и слои', 'Конструкция, площадь, уклон, утепление и гидроизоляция.', { moduleIds: ['roof'], typeIds: ['hop_roof_asset', 'structure'], assetKinds: ['roof'], houseFieldKeys: ['roof'], fieldKeys: ['location', 'roofType', 'measuredArea', 'area', 'slope', 'supportStructure', 'covering', 'material', 'layerComposition', 'insulation', 'waterproofing'] }),
        node('technical.roof.drainage', 'Водосток и примыкания', 'Воронки, желоба, парапеты, проходки и доступ.', { moduleIds: ['roof'], typeIds: ['hop_roof_asset'], fieldKeys: ['drainage', 'outlets', 'parapets', 'penetrations', 'access', 'waterproofing'] }),
        node('technical.roof.condition', 'Осмотры и ремонт', 'Состояние, протечки, работы и гарантия.', { moduleIds: ['roof'], typeIds: ['hop_roof_asset', 'structure'], assetKinds: ['roof'], fieldKeys: ['installedAt', 'inspectionDate', 'nextInspection', 'condition', 'defects', 'temporaryMeasures', 'maintenance', 'warrantyUntil', 'warrantyProvider', 'repairRefs', 'documentRefs'] }),
      ] }),
      node('technical.facade', 'Фасад и окна', 'Облицовка, крепления, швы, остекление и наружные элементы.', { moduleIds: ['facade'], typeIds: ['hop_facade_asset'], houseFieldKeys: ['walls', 'facadeMaterial', 'facadeArea', 'facadeInspection', 'facadeCondition'], factIds: ['walls', 'facade', 'windows'], children: [
        node('technical.facade.materials', 'Материалы и крепления', 'Система фасада, облицовка и утепление.', { moduleIds: ['facade'], typeIds: ['hop_facade_asset'], houseFieldKeys: ['walls', 'facadeMaterial', 'facadeArea'], fieldKeys: ['location', 'system', 'cladding', 'insulation', 'measuredArea'], factIds: ['walls', 'facade'] }),
        node('technical.facade.joints', 'Швы и наружные элементы', 'Примыкания, балконы, козырьки и остекление.', { moduleIds: ['facade'], typeIds: ['hop_facade_asset'], fieldKeys: ['joints', 'balconies', 'cladding'], factIds: ['windows'] }),
        node('technical.facade.condition', 'Состояние и ремонт', 'Дефекты, обследования, ограничения и работы.', { moduleIds: ['facade'], typeIds: ['hop_facade_asset'], houseFieldKeys: ['facadeInspection', 'facadeCondition'], fieldSections: ['condition', 'works', 'documents'] }),
      ] }),
      node('technical.foundation', 'Фундамент', 'Основание, гидроизоляция, осадки и обследования.', { moduleIds: ['structure'], typeIds: ['hop_structure_asset', 'structure'], assetKinds: ['foundation'] }),
      node('technical.frame', 'Каркас и перекрытия', 'Несущая схема, материалы, пролёты и состояние.', { moduleIds: ['structure'], typeIds: ['hop_structure_asset', 'structure'], assetKinds: ['floor'], houseFieldKeys: ['construction', 'walls'], factIds: ['framework'] }),
      node('technical.basement', 'Подвал и техпомещения', 'Назначение, доступ, влажность и инженерные узлы.', { moduleIds: ['structure'], typeIds: ['hop_structure_asset', 'structure'], assetKinds: ['basement'] }),
      node('technical.stairs', 'Подъезды и лестницы', 'Входные группы, лестницы, ограждения и помещения.', { moduleIds: ['structure'], typeIds: ['hop_structure_asset', 'structure', 'entrance', 'floor'], assetKinds: ['stair'], houseFieldKeys: ['entrances', 'accessibility'] }),
    ],
  }),
  node('networks', 'Инженерные сети', 'Системы снабжения, участки, узлы и границы обслуживания.', {
    icon: 'Network', moduleIds: ['networks', 'metering'], typeIds: [...NETWORK_TYPES, ...METER_TYPES],
    houseFieldKeys: ['waterConnection', 'heatConnection', 'electricCapacity', 'gasConnection', 'responsibilityBoundary'],
    children: [
      networkSystem('water', 'Водоснабжение', 'Ввод, трубы, арматура, насосы и учёт воды.', [
        networkPart('water', 'inlet', 'Ввод в дом', 'inlet'), networkPart('water', 'pipes', 'Трубы и разводка', 'pipe'),
        networkPart('water', 'risers', 'Стояки', 'riser'), networkPart('water', 'valves', 'Запорная арматура', 'valve'),
        networkPart('water', 'pumps', 'Насосы', 'pump'), networkPart('water', 'reserve', 'Резервуары', 'reservoir', NETWORK_FIELDS, ['water-reserve']),
        networkPart('water', 'meter', 'Счётчик воды', 'meter', METER_FIELDS),
      ], ['water-reserve']),
      networkSystem('sewer', 'Канализация', 'Стояки, выпуски, колодцы и отвод стоков.', [
        networkPart('sewer', 'risers', 'Канализационные стояки', 'riser'), networkPart('sewer', 'pipes', 'Трубопроводы', 'pipe'),
        networkPart('sewer', 'outlets', 'Выпуски', 'outlet'), networkPart('sewer', 'wells', 'Колодцы', 'well'),
        networkPart('sewer', 'drainage', 'Ливневая канализация', 'drain'), networkPart('sewer', 'pumps', 'Насосное оборудование', 'pump'),
      ]),
      networkSystem('heating', 'Отопление', 'Тепловой ввод, узел, трубопроводы и учёт тепла.', [
        networkPart('heating', 'inlet', 'Тепловой ввод', 'inlet'), networkPart('heating', 'unit', 'Тепловой узел', 'heat-unit'),
        networkPart('heating', 'pipes', 'Трубопроводы', 'pipe'), networkPart('heating', 'risers', 'Стояки', 'riser'),
        networkPart('heating', 'radiators', 'Отопительные приборы', 'radiator'), networkPart('heating', 'valves', 'Регулирующая арматура', 'valve'),
        networkPart('heating', 'meter', 'Теплосчётчик', 'meter', METER_FIELDS),
      ], ['heating']),
      networkSystem('electric', 'Электроснабжение', 'Ввод, щиты, кабельные линии, учёт и резервное питание.', [
        networkPart('electric', 'inlet', 'Электрический ввод', 'inlet'), networkPart('electric', 'shields', 'Щиты и распределение', 'shield'),
        networkPart('electric', 'lines', 'Кабели и линии', 'line'), networkPart('electric', 'meter', 'Электросчётчики', 'meter', METER_FIELDS),
        networkPart('electric', 'backup', 'Резервное питание', 'generator', NETWORK_FIELDS, ['power-backup']),
      ], ['power-backup']),
      networkSystem('gas', 'Газоснабжение', 'Ввод, газопровод, арматура и учёт газа.', [
        networkPart('gas', 'inlet', 'Газовый ввод', 'inlet'), networkPart('gas', 'pipes', 'Газопровод', 'pipe'),
        networkPart('gas', 'valves', 'Арматура', 'valve'), networkPart('gas', 'meter', 'Газовые счётчики', 'meter', METER_FIELDS),
      ]),
      networkSystem('ventilation', 'Вентиляция', 'Каналы, шахты, вентиляторы и обслуживание.', [
        networkPart('ventilation', 'ducts', 'Каналы и шахты', 'duct'), networkPart('ventilation', 'fans', 'Вентиляторы', 'fan'),
      ]),
      networkSystem('telecom', 'Связь и слаботочные сети', 'Линии связи, шкафы и кабельные трассы.', [
        networkPart('telecom', 'lines', 'Линии и кабели', 'line'), networkPart('telecom', 'shields', 'Шкафы и распределение', 'shield'),
      ]),
      node('networks.other', 'Прочие сети и узлы', 'Участки, для которых система ещё не указана.', { moduleIds: ['networks'], typeIds: NETWORK_TYPES, resource: 'other' }),
    ],
  }),
  node('meters', 'Счётчики', 'Приборы, показания, поверки и границы учёта.', {
    icon: 'Gauge', moduleIds: ['metering'], typeIds: METER_TYPES,
    children: (['water', 'heating', 'electric', 'gas', 'other'] as const).map((resource, index) => node(`meters.${resource}`, ['Вода', 'Тепло', 'Электроэнергия', 'Газ', 'Прочие приборы'][index], 'Паспорт прибора, показания, пломбы и поверка.', {
      moduleIds: ['metering'], typeIds: METER_TYPES, resource, fieldKeys: METER_FIELDS,
    })),
  }),
  node('lifts', 'Лифты', 'Устройства, обслуживание, диспетчеризация и освидетельствования.', {
    icon: 'ArrowUpDown', moduleIds: ['lifts'], typeIds: ['hop_lift_asset', 'lift'], factIds: ['lifts'], children: [
      node('lifts.passports', 'Паспорта лифтов', 'Модель, номер, грузоподъёмность, остановки и ввод.', { moduleIds: ['lifts'], typeIds: ['hop_lift_asset', 'lift'], fieldSections: ['technical', 'overview', 'documents'], factIds: ['lifts'] }),
      node('lifts.service', 'Обслуживание и связь', 'Организация, договор, регламент и диспетчерская связь.', { moduleIds: ['lifts'], typeIds: ['hop_lift_asset', 'lift'], fieldSections: ['utilities'] }),
      node('lifts.inspections', 'Проверки и ремонты', 'Освидетельствования, ограничения, замены и инциденты.', { moduleIds: ['lifts'], typeIds: ['hop_lift_asset', 'lift'], fieldSections: ['condition', 'works', 'documents'] }),
    ],
  }),
  node('services', 'Услуги', 'Исполнители, объём обслуживания, графики и договоры.', {
    icon: 'Wrench', moduleIds: ['services', 'contracts', 'maintenance'], typeIds: ['hop_service_plan', 'hop_contract', 'hop_maintenance_plan', 'hop_service_report'], children: [
      node('services.register', 'Услуги дома', 'Состав услуги, исполнитель, цена и периодичность.', { moduleIds: ['services'], typeIds: ['hop_service_plan'] }),
      node('services.contracts', 'Договоры', 'Стороны, сроки, стоимость, ответственность и приёмка.', { moduleIds: ['contracts'], typeIds: ['hop_contract'] }),
      node('services.reports', 'Отчёты по обслуживанию', 'Период, выполненные действия, объём и результат.', { moduleIds: ['service-reports'], typeIds: ['hop_service_report'] }),
      node('services.schedule', 'Графики обслуживания', 'Плановые операции, сроки и ответственные.', { moduleIds: ['maintenance'], typeIds: ['hop_maintenance_plan'] }),
    ],
  }),
  node('management', 'КСК / ОСИ', 'Управляющая организация, полномочия, обслуживание и решения.', {
    icon: 'Landmark', moduleIds: ['management', 'decisions', 'services'], typeIds: ['hop_management', 'hop_decision'], houseFieldKeys: ['managementForm'], factSections: ['management'], children: [
      node('management.organization', 'Организация и полномочия', 'Наименование, БИН, представитель, сроки и договор управления.', { moduleIds: ['management'], typeIds: ['hop_management'], houseFieldKeys: ['managementForm'], factIds: ['association', 'association-registration', 'related-buildings'] }),
      node('management.services', 'Услуги управления', 'Содержание, исполнители и условия обслуживания дома.', { moduleIds: ['services', 'management'], typeIds: ['hop_service_plan', 'hop_management'] }),
      node('management.decisions', 'Собрания и решения', 'Повестки, протоколы, голосование и исполнение решений.', { moduleIds: ['decisions'], typeIds: ['hop_decision'] }),
      node('management.reports', 'Отчёты и ревизия', 'Периоды, исполнение смет, сверка и заключения.', { moduleIds: ['reports'], typeIds: ['hop_house_report'] }),
      node('management.rules', 'Правила управления', 'Требования к управлению, взносам, счетам и отчётности.', { view: 'rules' }),
    ],
  }),
  node('publications', 'Публикации', 'Новости, объявления, фотографии и материалы по дому.', { view: 'publications', icon: 'FileText' }),
  node('governance', 'Поручения и собрания', 'Основания, ответственные, ответы, решения и контроль сроков.', { view: 'governance', icon: 'ClipboardList' }),
  node('regulatory', 'Обязательства и отчётность', 'Нормы, контрольные даты, подтверждающие материалы и история исполнения.', { view: 'regulatory', icon: 'ClipboardCheck' }),
  node('documents', 'Документы дома', 'Паспорта, планы, договоры, акты и финансовые документы.', {
    view: 'documents', icon: 'FileText', children: [
      node('documents.technical', 'Техническая документация', 'Техпаспорт, проект, ввод и исполнительные схемы.', { view: 'documents', documentCategories: ['Технический паспорт', 'Проект', 'Акт ввода', 'Исполнительная документация', 'Схема'] }),
      node('documents.property', 'Имущество и земля', 'Регистрация, участок, общее имущество и границы.', { view: 'documents', documentCategories: ['Право', 'Кадастр', 'Земля', 'Общее имущество'] }),
      node('documents.management', 'Управление и протоколы', 'Устав, полномочия, собрания и решения.', { view: 'documents', documentCategories: ['Устав', 'Протокол', 'Решение', 'Управление'] }),
      node('documents.contracts', 'Договоры и соглашения', 'Управление, снабжение, обслуживание и подряд.', { view: 'documents', documentCategories: ['Договор', 'Дополнительное соглашение'] }),
      node('documents.inspections', 'Осмотры и приёмка', 'Акты осмотра, испытаний, ремонта и приёмки.', { view: 'documents', documentCategories: ['Осмотр', 'Испытание', 'Акт', 'Приёмка', 'Заключение'] }),
      node('documents.finance', 'Финансовые документы', 'Сметы, отчёты, выписки и акты сверки.', { view: 'documents', documentCategories: ['Смета', 'Отчёт', 'Выписка', 'Акт сверки', 'Финансы'] }),
      node('documents.publications', 'Публикации и справки', 'Опубликованные сведения о доме и его окружении.', { view: 'documents', documentIds: ['referendum-original', 'fire-plan-page', 'yard-report', 'heat-registry', 'arena-original', 'tanym-registry-page', 'english-registry-page', 'fire-access-publication'] }),
    ],
  }),
  node('tariffs', 'Тарифы и взносы', 'Коммунальные тарифы, взносы собственников и основания начисления.', {
    view: 'tariffs', icon: 'Banknote', moduleIds: ['tariffs'], typeIds: ['hop_supplier_terms'], children: [
      node('tariffs.utilities', 'Коммунальные тарифы', 'Поставщик, ресурс, ставка, единица и период.', { view: 'tariffs', moduleIds: ['tariffs'], typeIds: ['hop_supplier_terms'] }),
      node('tariffs.contributions', 'Взносы собственников', 'Содержание, капитальный ремонт и целевые сборы.', { view: 'records', moduleIds: ['tariffs'], typeIds: ['hop_supplier_terms'], fieldKeys: ['chargeKind', 'provider', 'service', 'rate', 'rateUnit', 'validFrom', 'validTo', 'approvalBody', 'approvalNumber', 'appliesTo'] }),
      node('tariffs.basis', 'Решения и расчётные условия', 'Категории, НДС, срок действия и документы утверждения.', { moduleIds: ['tariffs'], typeIds: ['hop_supplier_terms'], fieldSections: ['utilities', 'documents', 'condition'] }),
    ],
  }),
  node('odn', 'ОДН', 'Общедомовое потребление, расчётные периоды и распределение расходов.', {
    icon: 'Gauge', moduleIds: ['odn'], typeIds: ['hop_common_resource_period'], children: (['electric', 'water', 'sewer', 'heating', 'gas', 'other'] as const).map((resource, index) => node(`odn.${resource}`, ['Электроэнергия', 'Вода', 'Водоотведение', 'Тепло', 'Газ', 'Прочие расчёты'][index], 'Период, ввод, помещения, общие зоны и распределение.', { moduleIds: ['odn'], typeIds: ['hop_common_resource_period'], resource })),
  }),
  node('estimates', 'Сметы', 'Состав работ, объёмы, цены, согласование и исполнение.', {
    icon: 'ClipboardList', moduleIds: ['estimates'], typeIds: ['hop_estimate', 'hop_estimate_line'], children: [
      node('estimates.register', 'Сметы дома', 'Вид, период, версия, утверждение и финансирование.', { moduleIds: ['estimates'], typeIds: ['hop_estimate'] }),
      node('estimates.lines', 'Позиции смет', 'Работы, услуги, материалы, объёмы и цены.', { moduleIds: ['estimates'], typeIds: ['hop_estimate_line'] }),
      node('estimates.execution', 'Исполнение и изменения', 'Принятые объёмы, оплаченные работы и отклонения.', { moduleIds: ['estimates'], typeIds: ['hop_estimate', 'hop_estimate_line'], fieldKeys: ['documentTotal', 'executionReport', 'actualVolume', 'lineTotal', 'paidReference', 'varianceReason', 'acceptanceBasis', 'approvalState', 'approvalBasis'] }),
    ],
  }),
  account('current', 'Текущий счёт'),
  account('savings', 'Накопительный счёт'),
  node('works', 'Работы и обращения', 'Планирование, дефекты, ремонт, приёмка и гарантия.', {
    view: 'works', icon: 'CalendarDays', moduleIds: ['maintenance', 'defects'], typeIds: ['hop_maintenance_plan', 'hop_defect'], children: [
      node('works.plan', 'План работ', 'Задания, сроки, исполнители и расходы.', { view: 'works', moduleIds: ['maintenance'], typeIds: ['hop_maintenance_plan'] }),
      node('works.defects', 'Дефекты и обращения', 'Местоположение, осмотры, меры и исполнение.', { moduleIds: ['defects'], typeIds: ['hop_defect'] }),
      node('works.acceptance', 'Приёмка и гарантия', 'Акты, результат, гарантийные условия и повторные обращения.', { moduleIds: ['defects'], typeIds: ['hop_defect'], fieldKeys: ['caseStatus', 'closedAt', 'acceptanceEvidence', 'recurrence', 'workReference', 'evidence'] }),
    ],
  }),
  node('safety', 'Безопасность', 'Пожарные системы, доступ, проверки и устранение замечаний.', {
    icon: 'ShieldCheck', moduleIds: ['safety'], typeIds: ['hop_safety_system'], factIds: ['security', 'fire-plan', 'fire-access-platform'], children: [
      node('safety.systems', 'Системы безопасности', 'Оборудование, проект, обслуживание и испытания.', { moduleIds: ['safety'], typeIds: ['hop_safety_system'], fieldKeys: ['systemKind', 'applicability', 'assetScope', 'designReference', 'maintenanceContract', 'responsible'] }),
      node('safety.access', 'Эвакуация и пожарный доступ', 'Выходы, пути эвакуации, проезды и площадки.', { moduleIds: ['safety'], typeIds: ['hop_safety_system'], fieldKeys: ['evacuation', 'fireAccess', 'instructions'], factIds: ['fire-access-platform', 'security'] }),
      node('safety.inspections', 'Проверки и замечания', 'Результаты, ограничения, сроки и принятые меры.', { moduleIds: ['safety'], typeIds: ['hop_safety_system'], fieldSections: ['condition', 'works', 'documents'], factIds: ['fire-plan'] }),
    ],
  }),
  node('territory', 'Двор и окружение', 'Земля, благоустройство, парковка, санитария и объекты рядом.', {
    view: 'places', icon: 'Trees', moduleIds: ['courtyard', 'environment'], typeIds: ['hop_courtyard_asset', 'hop_environment_control', 'courtyard', 'park', 'business'], houseFieldKeys: ['accessibility'], factSections: ['environment'], factIds: ['parking'], children: [
      node('territory.courtyard', 'Двор и площадки', 'Покрытия, оборудование, озеленение и освещение.', { moduleIds: ['courtyard'], typeIds: ['hop_courtyard_asset', 'courtyard', 'park'], factIds: ['playgrounds', 'landscaping'] }),
      node('territory.parking', 'Парковка и доступность', 'Паркинг, порядок доступа, пандусы и маршруты.', { moduleIds: ['courtyard'], typeIds: ['hop_courtyard_asset'], houseFieldKeys: ['accessibility'], fieldKeys: ['assetKind', 'location', 'parkingTerms', 'accessibility', 'landBasis', 'sharedBuildings'], factIds: ['parking'] }),
      node('territory.environment', 'Санитария и условия среды', 'Отходы, обработка, измерения и мероприятия.', { moduleIds: ['environment'], typeIds: ['hop_environment_control'] }),
      node('territory.nearby', 'Объекты рядом', 'Магазины, школы, медицина, спорт и городские учреждения.', { view: 'places', typeIds: ['business', 'facility'], factIds: ['schools', 'arena'] }),
    ],
  }),
  node('business', 'Помещения и бизнес', 'Магазины, организации в помещениях, деятельность и условия обслуживания.', {
    icon: 'Building2', moduleIds: ['business'], typeIds: ['business', 'premise', 'hop_business_profile', 'hop_business_service'], children: [
      node('business.premises', 'Помещения', 'Назначение, площадь и условия использования.', { typeIds: ['premise', 'business'] }),
      node('business.profiles', 'Магазины и организации', 'Название, деятельность, часы работы и контакты.', { moduleIds: ['business'], typeIds: ['hop_business_profile', 'business'] }),
      node('business.services', 'Услуги организаций', 'Состав, условия предоставления, стоимость и контакты.', { moduleIds: ['business'], typeIds: ['hop_business_service'] }),
    ],
  }),
  node('records', 'Все записи и разделы', 'Вложенные объекты, услуги и разделы с собственными идентификаторами.', {
    icon: 'Layers', moduleIds: ['record-tree'], typeIds: ['hop_record_group', 'hop_facility_asset'], children: [
      node('records.groups', 'Разделы', 'Собственная группировка записей и оборудования.', { moduleIds: ['record-tree'], typeIds: ['hop_record_group'] }),
      node('records.facilities', 'Сооружения и отдельные объекты', 'Назначение, оборудование и условия эксплуатации.', { moduleIds: ['record-tree'], typeIds: ['hop_facility_asset', 'facility'] }),
      node('records.all', 'Все вложенные записи', 'Полный состав доступных записей выбранного объекта.', { moduleIds: ['record-tree'], typeIds: ['hop_record_group'] }),
    ],
  }),

];

function flatten(nodes: readonly HousePassportNode[]): HousePassportNode[] {
  return nodes.flatMap(item => [item, ...flatten(item.children || [])]);
}
const allNodes = flatten(HOUSE_PASSPORT_SECTIONS);
export function getHousePassportNode(id: string): HousePassportNode | undefined { return allNodes.find(item => item.id === id); }
export function getHousePassportPath(id: string): HousePassportNode[] {
  function walk(nodes: readonly HousePassportNode[], path: HousePassportNode[]): HousePassportNode[] | undefined {
    for (const item of nodes) {
      if (item.id === id) return [...path, item];
      const result = walk(item.children || [], [...path, item]);
      if (result) return result;
    }
  }
  return walk(HOUSE_PASSPORT_SECTIONS, []) || [];
}
export function getHousePassportLeaves(parent: HousePassportNode): HousePassportNode[] {
  return parent.children?.length ? parent.children.flatMap(getHousePassportLeaves) : [parent];
}
export function getHousePassportFields(parent: HousePassportNode, types: readonly ObjectTypeDefinition[] = houseOperationTypes): HousePassportField[] {
  const selectedTypes = new Set(parent.typeIds || []);
  const keys = parent.fieldKeys ? new Set(parent.fieldKeys) : null;
  const sections = parent.fieldSections ? new Set(parent.fieldSections) : null;
  return types.filter(type => selectedTypes.has(type.id)).flatMap(type => type.fields.filter(field => (!keys || keys.has(field.key)) && (!sections || sections.has(field.section))).map(field => ({ typeId: type.id, field })));
}
/** Labels change only for the four explicitly sourced fictional explications. */
export function getHousePassportFieldLabel(field: FieldDefinition, record?: Entity | null): string {
  if (field.key === 'geo_height') return 'Высота модели';
  if (!record || !/^CS28-H[1-4]$/u.test(record.id) || record.data.areaSourceKey !== `R10-TRAINING-AREA-${record.id.slice(5)}-V1`) return field.label;
  if (field.key === 'area') return record.data.area === record.data.areaMapSchematicFloor ? 'Архивная схема карты × этажи' : record.data.area === record.data.areaTotalUsablePremises ? 'Все помещения: полезная площадь' : field.label;
  if (field.key === 'livingArea') return record.data.livingArea === record.data.areaResidentialPremises ? 'Архивный агрегат полной площади квартир' : record.data.livingArea === record.data.areaLivingRooms ? 'Жилые комнаты' : field.label;
  return field.label;
}
/** House-level values stay on the house and do not become installed asset records. */
export function getHousePassportHouseFields(parent: HousePassportNode, types: readonly ObjectTypeDefinition[]): HousePassportField[] {
  const keys = new Set(parent.houseFieldKeys || []);
  return types.filter(type => HOUSE_TYPES.includes(type.id)).flatMap(type => type.fields.filter(field => keys.has(field.key)).map(field => ({ typeId: type.id, field })));
}
export function getHousePassportFacts(parent: HousePassportNode, dossier?: AktauDossier | null): EvidenceFact[] {
  if (!dossier) return [];
  const descendants = flatten([parent]);
  const ids = new Set(descendants.flatMap(item => item.factIds || []));
  const sections = new Set(descendants.flatMap(item => item.factSections || []));
  return dossier.facts.filter(fact => ids.has(fact.id) || sections.has(fact.section));
}
export function getHousePassportDocuments(parent: HousePassportNode, dossier?: AktauDossier | null): EvidenceDocument[] {
  if (!dossier) return [];
  if (parent.id === 'documents') return [...dossier.documents];
  const ids = new Set(flatten([parent]).flatMap(item => item.documentIds || []));
  return dossier.documents.filter(document => ids.has(document.id));
}

const normalize = (value: unknown): string => typeof value === 'string' ? value.trim().toLocaleLowerCase('ru').replaceAll('ё', 'е') : '';
const documentWords = (value: unknown) => normalize(value).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const documentCategoryAliases: Record<string, string[]> = {
  passport: ['Паспорт', 'Технический паспорт', 'Техпаспорт', 'Паспорт дома', 'Паспорт здания', 'Паспорт лифта', 'Паспорт оборудования', 'Паспорт прибора', 'Паспорт счётчика'],
  project: ['Проект', 'Проектная документация', 'Рабочий проект', 'Проектно-сметная документация', 'ПСД'],
  commissioning: ['Акт ввода', 'Акт ввода в эксплуатацию', 'Акт приёмки в эксплуатацию', 'Разрешение на ввод в эксплуатацию'],
  execution: ['Исполнительная документация', 'Исполнительная схема', 'Исполнительные схемы'],
  scheme: ['Схема', 'Схемы', 'План', 'Поэтажный план', 'План здания', 'План коммуникаций'],
  right: ['Право', 'Правоустанавливающий документ', 'Правоустанавливающие документы', 'Свидетельство о праве'],
  cadastre: ['Кадастр', 'Кадастровый паспорт', 'Кадастровый план', 'Кадастровая выписка'],
  land: ['Земля', 'Земельный акт', 'Акт на земельный участок', 'Земельный участок'],
  commonProperty: ['Общее имущество', 'Реестр общего имущества', 'Состав общего имущества'],
  charter: ['Устав'], protocol: ['Протокол', 'Протокол собрания', 'Протокол собственников'],
  decision: ['Решение', 'Решение собственников'], management: ['Управление', 'Документы управления'],
  contract: ['Договор', 'Контракт', 'Договор управления', 'Договор обслуживания', 'Договор подряда', 'Договор энергоснабжения', 'Договор водоснабжения'],
  amendment: ['Дополнительное соглашение', 'Допсоглашение', 'Доп соглашение'],
  inspection: ['Осмотр', 'Акт осмотра', 'Обследование', 'Акт обследования', 'Дефектный акт', 'Акт дефектовки', 'Отчёт обследования', 'Отчёт об обследовании'],
  test: ['Испытание', 'Испытания', 'Акт испытания', 'Акт испытаний', 'Протокол испытаний', 'Опрессовка', 'Акт опрессовки', 'Акт промывки'],
  acceptance: ['Приёмка', 'Акт приёмки', 'Акт приёма', 'Акт выполненных работ', 'Акт приёмки работ'],
  conclusion: ['Заключение', 'Техническое заключение', 'Экспертное заключение'], act: ['Акт'],
  estimate: ['Смета', 'Сметный расчёт', 'Тарифная смета'],
  report: ['Отчёт', 'Финансовый отчёт', 'Отчёт дома', 'Отчёт об исполнении сметы'],
  statement: ['Выписка', 'Банковская выписка', 'Выписка по счёту', 'Выписка банка'],
  reconciliation: ['Акт сверки', 'Акт сверки расчётов', 'Акт взаимной сверки'],
  finance: ['Финансы', 'Финансовые документы', 'Платёжное поручение', 'Счёт на оплату', 'Квитанция'],
};
const documentAliases = Object.entries(documentCategoryAliases).flatMap(([category, aliases]) => aliases.map(alias => ({ category, alias: documentWords(alias) })));
const documentCategoryMap = new Map(documentAliases.map(item => [item.alias, item.category]));
// These exact metadata labels do not participate in title inference.
const exactDocumentMetadataAliases: Record<string, string> = {
  'Паспорт и осмотр': 'passport',
  'Обслуживание и договоры': 'contract',
  'Собрание — проект': 'management',
  'Территория': 'land',
  'Учебное инженерное досье': 'passport',
  'Учебный журнал и метрологический лист': 'passport',
  'Учебный лифтовый паспорт и регламент': 'passport',
  'Финансы и накопления': 'finance',
  'Собственные финансы': 'finance',
  'Отчёт по обслуживанию': 'inspection',
  'Проект решения': 'decision',
  'Материалы управления': 'management',
  'Инженерный лист осмотра': 'inspection',
  'Общедомовой учёт': 'finance',
  'Тарифы и основания': 'finance',
};
for (const [alias, category] of Object.entries(exactDocumentMetadataAliases)) documentCategoryMap.set(documentWords(alias), category);
const genericDocumentCategories = new Set(['', 'прочее', 'прочие', 'другое', 'иное', 'документ', 'документы', 'без категории', 'не указано', 'other']);

function workspaceDocumentCategory(document: DocumentRecord): string | null {
  const category = documentWords(document.category);
  if (!genericDocumentCategories.has(category)) return documentCategoryMap.get(category) || null;
  const title = ` ${documentWords(document.title)} `;
  const matches = documentAliases.filter(item => title.includes(` ${item.alias} `));
  if (!matches.length) return null;
  // A specific phrase wins over its generic noun: "Акт сверки" is financial,
  // and "Кадастровый паспорт" is a property document, not an equipment passport.
  const longest = Math.max(...matches.map(item => item.alias.split(' ').length));
  const categories = new Set(matches.filter(item => item.alias.split(' ').length === longest).map(item => item.category));
  return categories.size === 1 ? [...categories][0] : null;
}

/** Uses only the already-authorized workspace projection; never restores documents omitted by the server. */
export function getHousePassportWorkspaceDocuments(parent: HousePassportNode, state?: Pick<WorkspaceState, 'entities' | 'documents' | 'publications'> | null, houseId?: string, relatedEntityIds?: (document: DocumentRecord) => string[]): DocumentRecord[] {
  if (!state || !houseId) return [];
  const scoped = getHousePassportDescendants(state, houseId);
  const entities = new Map(scoped.map(entity => [entity.id, entity]));
  if (parent.id === 'documents.publications') {
    // Both publication metadata and originals have already passed the server's
    // projection. Missing documents are never restored from attachment IDs.
    const documentIds = new Set((state.publications || []).filter(publication => entities.has(publication.entityId)).flatMap(publication => [...publication.documentIds, ...(publication.coverDocumentId ? [publication.coverDocumentId] : [])]));
    return state.documents.filter(document => documentIds.has(document.id));
  }
  const categories = parent.documentCategories?.map(documentWords);
  const categoryIds = categories ? new Set(categories.flatMap(category => documentCategoryMap.has(category) ? [documentCategoryMap.get(category)!] : [])) : null;
  const matchesFund = (entityId: string): boolean => {
    if (!parent.fund) return true;
    let entity = entities.get(entityId);
    const seen = new Set<string>();
    while (entity && !seen.has(entity.id)) {
      seen.add(entity.id);
      if (entity.typeId === 'hop_house_account') return getHouseAccountFund(entity) === parent.fund;
      entity = entity.parentId ? entities.get(entity.parentId) : undefined;
    }
    return false;
  };
  return state.documents.filter(document => [document.entityId, ...(relatedEntityIds?.(document) || document.linkedRecordIds || [])].some(id => entities.has(id) && matchesFund(id)) && (
    !categories || categories.includes(documentWords(document.category)) || categoryIds!.has(workspaceDocumentCategory(document) || '')
  ));
}

const resourcePatterns: Array<[HousePassportResource, RegExp]> = [
  ['water', /водоснабж|водопровод|(?:^|[\s,/])вод[аы](?:$|[\s,/])|\b(?:water|hvs|gvs)\b|хвс|гвс|холодн[а-я\s]*вод|горяч[а-я\s]*вод/],
  ['sewer', /канализац|водоотвед|ливнев|\b(?:sewer|sewage|drainage)\b/],
  ['heating', /отоплен|теплоснабж|теплосет|теплов|теплосчет|\b(?:heat|heating)\b|(?:^|\s)тепло(?:$|\s)/],
  ['electric', /электр|\b(?:electric|electricity|power)\b/],
  ['gas', /газоснабж|газопровод|газов|(?:^|\s)газ(?:$|\s)|\bgas\b/],
  ['ventilation', /вентиляц|воздуховод|\bventilation\b/],
  ['telecom', /слаботоч|телеком|связ[ьи]|интернет|оптоволок|\b(?:telecom|internet)\b/],
];
function resourceFromText(text: string): { present: boolean; resource: HousePassportResource | null } {
  const matches = resourcePatterns.filter(([, pattern]) => pattern.test(text)).map(([resource]) => resource);
  return { present: matches.length > 0, resource: matches.length === 1 ? matches[0] : null };
}
function ownResource(entity: Entity): { present: boolean; resource: HousePassportResource | null } {
  const explicit = [entity.data.resource, entity.data.system, entity.data.systemKind].map(normalize).filter(Boolean);
  if (explicit.length) return { present: true, resource: resourceFromText(explicit.join(' ')).resource };
  return resourceFromText(normalize(entity.name));
}
/** Only explicit resource terms, including a parent system, are used; ambiguous labels remain unclassified. */
export function getHousePassportResource(entity: Entity, state?: Pick<WorkspaceState, 'entities'>): HousePassportResource | null {
  let current: Entity | undefined = entity;
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    const result = ownResource(current);
    if (result.present) return result.resource;
    current = state?.entities.find(item => item.id === current!.parentId);
  }
  return null;
}
const assetPatterns: Array<[HousePassportAssetKind, RegExp]> = [
  ['meter', /счетчик|теплосчет|прибор.{0,15}учет|\bmeter\b/], ['inlet', /(?:^|[\s.,:/()_-])ввод(?:$|[\s.,:/()_-])|вводн|\binlet\b/],
  ['riser', /стояк|\briser\b/], ['valve', /арматур|задвиж|вентил[ьи]|клапан|\bvalve\b/],
  ['pump', /насос|\bpump\b/], ['reservoir', /резервуар|бак.{0,12}вод|\breservoir\b/],
  ['pipe', /труб|газопровод|водопровод|\bpipe\b/], ['outlet', /выпуск|\boutlet\b/], ['well', /колод|\bwell\b/],
  ['drain', /ливнев|водосток|\bdrain\b/], ['heat-unit', /теплов.{0,8}(?:узел|пункт)|(?:^|\s)итп(?:$|\s)|элеваторн/],
  ['radiator', /радиатор|конвектор|отопительн.{0,10}прибор/], ['shield', /щит|шкаф.{0,10}(?:распредел|связ)|\bpanel\b/],
  ['line', /кабель|(?:^|\s)лини[яиюй](?:$|\s)|фидер|\bline\b/], ['generator', /генератор|резервн.{0,12}питан|\bgenerator\b/],
  ['duct', /(?:^|[\s.,:/()_-])канал(?:ы|а|ов)?(?:$|[\s.,:/()_-])|шахт|воздуховод|\bduct\b/], ['fan', /вентилятор|\bfan\b/],
  ['roof', /кровл|крыш|\broof\b/], ['facade', /фасад|\bfacade\b/], ['foundation', /фундамент|\bfoundation\b/],
  ['floor', /перекрыт|несущ|каркас|\bslab\b/], ['stair', /лестниц|подъезд|входн.{0,10}групп/], ['basement', /подвал|техпомещ|техэтаж|\bbasement\b/],
  ['lift', /лифт|\blift\b/],
];
export function getHousePassportAssetKind(entity: Entity): HousePassportAssetKind | null {
  const byType: Record<string, HousePassportAssetKind> = { meter: 'meter', hop_meter_point: 'meter', lift: 'lift', hop_lift_asset: 'lift', hop_roof_asset: 'roof', hop_facade_asset: 'facade', entrance: 'stair' };
  if (byType[entity.typeId]) return byType[entity.typeId];
  const explicit = (entity.typeId === 'hop_structure_asset' ? normalize(entity.data.element) : '') || normalize(entity.data.assetKind) || normalize(entity.data.componentKind);
  const canonical = assetPatterns.find(([kind]) => kind === explicit)?.[0];
  if (canonical) return canonical;
  const labeled = (Object.entries(HOUSE_PASSPORT_ASSET_KIND_LABELS) as Array<[HousePassportAssetKind, string]>).find(([, label]) => normalize(label) === explicit)?.[0];
  if (labeled) return labeled;
  const text = explicit || normalize(entity.name);
  // Specific kinds win over generic words, e.g. "стояк трубопровода" belongs to risers.
  return assetPatterns.find(([, pattern]) => pattern.test(text))?.[0] || null;
}
export function getHouseAccountFund(entity: Entity): 'current' | 'savings' | null {
  if (entity.typeId !== 'hop_house_account') return null;
  const value = normalize(entity.data.fundKind);
  if (['текущий', 'current'].includes(value)) return 'current';
  if (['сберегательный', 'накопительный', 'savings'].includes(value)) return 'savings';
  return null;
}
/** House scope excludes other houses, linked neighbours and common infrastructure finances. */
export function getHousePassportDescendants(state: Pick<WorkspaceState, 'entities'>, houseId: string): Entity[] {
  if (!state.entities.some(item => item.id === houseId)) return [];
  const ids = new Set([houseId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const item of state.entities) if (item.parentId && ids.has(item.parentId) && !ids.has(item.id) && !HOUSE_TYPES.includes(item.typeId)) { ids.add(item.id); grew = true; }
  }
  return state.entities.filter(item => ids.has(item.id));
}
export function getHousePassportRecords(parent: HousePassportNode, state?: WorkspaceState | null, houseId?: string): Entity[] {
  if (!state || !houseId) return [];
  const scoped = getHousePassportDescendants(state, houseId), ids = new Set(scoped.map(item => item.id));
  const candidates = new Set(ids);
  // A common pipe or meter can live outside the hierarchy but has an explicit direct house connection.
  if (parent.id === 'networks' || parent.id.startsWith('networks.') || parent.id === 'meters' || parent.id.startsWith('meters.')) {
    for (const relation of state.relations) if (['supplies', 'measures', 'serves'].includes(relation.type)) {
      if (ids.has(relation.toId)) candidates.add(relation.fromId);
      if (ids.has(relation.fromId)) candidates.add(relation.toId);
    }
  }
  const types = new Set(parent.typeIds || []);
  const rootPassport = ['passport', 'passport.address', 'passport.dimensions', 'passport.dates'].includes(parent.id);
  return state.entities.filter(entity => {
    if (rootPassport && entity.id !== houseId) return false;
    if (!candidates.has(entity.id) || (parent.id !== 'records.all' && !types.has(entity.typeId))) return false;
    if (parent.id === 'records.all' && entity.id === houseId) return false;
    if (parent.fund && (entity.typeId === CHARGE_PERIOD_TYPE ? (entity.data.fund === 'Накопительный' ? 'savings' : 'current') : getHouseAccountFund(entity)) !== parent.fund) return false;
    if (parent.resource) {
      const resource = getHousePassportResource(entity, state);
      if (parent.resource === 'other' ? resource !== null : resource !== parent.resource) return false;
    }
    if (parent.assetKinds?.length && !parent.assetKinds.includes(getHousePassportAssetKind(entity) as HousePassportAssetKind)) return false;
    return true;
  });
}
export function reviewedTrainingApplicability(nodeId: string, house?: Entity | null, state?: Pick<WorkspaceState,'entities'|'types'> | null) {
  if (!house || !state || house.data.geo_dataset_kind!=='training' || house.data.syntheticFixtureKey!==house.id ||
    !state.types.some(item=>item.id===CHARGE_PERIOD_TYPE)) return null;
  const residential=['CS28-H1','CS28-H2','CS28-H3','CS28-H4'].includes(house.id);
  const facility=['CS28-SHOP','CS28-OFFICE','CS28-UTILITY'].includes(house.id);
  if (!residential && !facility) return null;
  const section=(id:string)=>nodeId===id||nodeId.startsWith(id+'.');
  if (facility&&section('odn')) return {label:'Не применяется',basis:'Здание учитывается отдельно. Его собственные ресурсы и расходы не распределяются как общедомовые нужды квартир.',target:'meters'};
  if (facility&&section('savings-account')) return {label:'Не применяется',basis:'Для отдельного здания в учебном реестре нет накопительного счёта собственников многоквартирного дома.',target:'current-account'};
  if (facility&&nodeId==='tariffs.contributions') return {label:'Не применяется',basis:'Объект оплачивает собственные услуги по договорам. Взносов собственников квартир для него нет.',target:'tariffs.utilities'};
  const assets=getHousePassportDescendants(state,house.id);
  const hasGas=assets.some(item=>getHousePassportResource(item,state)==='gas');
  if (house.id!=='CS28-H1'&&!hasGas&&(section('networks.gas')||nodeId==='odn.gas'||nodeId==='meters.gas')) {
    return {label:'Не предусмотрено',basis:'В учебном паспорте этого объекта нет газового ввода, оборудования и отдельного газового учёта.',target:'networks'};
  }
  if ((house.id==='CS28-H4'||house.id==='CS28-UTILITY')&&section('lifts')&&
    !assets.some(item=>item.typeId==='lift'||item.typeId==='hop_lift_asset')) {
    return {label:'Не предусмотрено',basis:house.id==='CS28-H4'?'Пятиэтажный дом с доступным входом на первый этаж. Лифта и подъёмной платформы нет.':'Технический узел одноэтажный. Лифт и платформа не входят в состав оборудования.',target:'technical'};
  }
  if (nodeId==='meters.other'&&!assets.some(item=>item.typeId==='meter'&&!getHousePassportResource(item,state))) {
    return {label:'Не применяется',basis:'Учтённые приборы относятся к конкретным ресурсам в основном журнале. Приборов иных ресурсов у этого объекта нет.',target:'meters'};
  }
  if (residential&&nodeId==='odn.other'&&!assets.some(item=>item.typeId==='hop_common_resource_period'&&!getHousePassportResource(item,state))) {
    return {label:'Не применяется',basis:'Все зарегистрированные расчёты общих нужд относятся к вкладкам конкретных ресурсов. Других расчётных ресурсов у этого дома нет.',target:'odn'};
  }
  if (nodeId==='networks.sewer.pumps'&&house.id!=='CS28-UTILITY') {
    return {label:'Не предусмотрено',basis:'Сточные воды отводятся самотёком через собственный выпуск. Насос не входит в перечень оборудования этого объекта.',target:'networks.sewer'};
  }
  if (nodeId==='networks.water.reserve'&&house.id!=='CS28-OFFICE') {
    return {label:'Не предусмотрено',basis:'Выделенный резервный бак этого объекта не предусмотрен учебной схемой водоснабжения. Граница подачи описана в карточках сети.',target:'networks.water'};
  }
  return null;
}
export function getHousePassportLedger(parent: HousePassportNode, state?: WorkspaceState | null, houseId?: string): LedgerEntry[] {
  if (!state || !houseId) return [];
  const ids = new Set(getHousePassportDescendants(state, houseId).map(item => item.id));
  return state.ledger.filter(entry => ids.has(entry.entityId) && !entry.voidedAt && (!parent.fund || entry.fund === parent.fund) && (!parent.ledgerKinds || parent.ledgerKinds.includes(entry.kind)));
}
