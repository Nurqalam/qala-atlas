import type { Entity, WorkspaceState } from './contracts.ts';
import {
  getHousePassportDescendants,
  getHousePassportLedger,
  getHousePassportNode,
  getHousePassportRecords,
  reviewedTrainingApplicability,
  type HousePassportNode,
} from './house-passport-navigation.ts';

export interface HousePassportLeafPresentation {
  kind: 'not-applicable' | 'alternative' | 'missing';
  label: string;
  basis: string;
  target: string;
  targetLabel: string;
  recordId?: string;
}

export interface HousePassportLeafContext {
  /** Content outside the typed records selector, for example evidence, tariffs or publications. */
  hasContent?: boolean;
  /** Only set for a complete object projection. A partial projection cannot establish absence. */
  scopeComplete?: boolean;
  financeReadable?: boolean;
}

const houses = new Set(['CS28-H1', 'CS28-H2', 'CS28-H3', 'CS28-H4']);
const standalone = new Set(['CS28-SHOP', 'CS28-OFFICE', 'CS28-UTILITY']);
const financeLeaf = /^(?:current-account|savings-account|estimates|tariffs)(?:\.|$)|^documents\.finance$|^management\.reports$/u;
const asText = (value: unknown) => typeof value === 'string' ? value.toLocaleLowerCase('ru').trim() : '';

const elementGaps: Record<string, { what: string; targets: string[] }> = {
  'networks.water.inlet': { what: 'Ввод воды', targets: ['networks.water.pipes', 'networks.water'] },
  'networks.water.pipes': { what: 'Водопроводный участок', targets: ['networks.water.inlet', 'networks.water'] },
  'networks.water.risers': { what: 'Вертикальная разводка воды', targets: ['networks.water.pipes', 'networks.water.inlet', 'networks.water'] },
  'networks.water.pumps': { what: 'Насосное оборудование водоснабжения', targets: ['networks.water.inlet', 'networks.water'] },
  'networks.water.meter': { what: 'Собственный узел учёта воды', targets: ['networks.water.inlet', 'networks.water.pipes', 'networks.water'] },
  'networks.sewer.risers': { what: 'Вертикальная канализационная разводка', targets: ['networks.sewer.pipes', 'networks.sewer.outlets', 'networks.sewer'] },
  'networks.sewer.outlets': { what: 'Собственный выпуск сточных вод', targets: ['networks.sewer.pipes', 'networks.sewer'] },
  'networks.sewer.drainage': { what: 'Собственный ливневый водоотвод', targets: ['territory.courtyard', 'networks.sewer'] },
  'networks.heating.inlet': { what: 'Собственный ввод отопления', targets: ['networks.heating.unit', 'networks.heating'] },
  'networks.heating.unit': { what: 'Тепловой узел здания', targets: ['networks.heating.inlet', 'networks.heating'] },
  'networks.heating.pipes': { what: 'Внутренние трубопроводы отопления', targets: ['networks.heating.unit', 'networks.heating'] },
  'networks.heating.risers': { what: 'Стояки отопления', targets: ['networks.heating.pipes', 'networks.heating'] },
  'networks.heating.radiators': { what: 'Отопительные приборы', targets: ['networks.heating.unit', 'networks.heating'] },
  'networks.heating.valves': { what: 'Регулирующая арматура отопления', targets: ['networks.heating.unit', 'networks.heating'] },
  'networks.heating.meter': { what: 'Собственный теплосчётчик', targets: ['networks.heating.unit', 'networks.heating'] },
  'networks.electric.inlet': { what: 'Собственная точка ввода электропитания', targets: ['networks.electric.shields', 'networks.electric.lines', 'networks.electric'] },
  'networks.electric.lines': { what: 'Кабельная линия', targets: ['networks.electric.shields', 'networks.electric.inlet', 'networks.electric'] },
  'networks.electric.meter': { what: 'Собственный счётчик электроэнергии', targets: ['networks.electric.inlet', 'networks.electric'] },
  'networks.electric.backup': { what: 'Источник резервного электропитания', targets: ['networks.electric.shields', 'networks.electric'] },
  'networks.gas.inlet': { what: 'Собственный ввод газа', targets: ['networks.gas.pipes', 'networks.gas'] },
  'networks.gas.pipes': { what: 'Участок газопровода', targets: ['networks.gas.inlet', 'networks.gas.valves', 'networks.gas'] },
  'networks.gas.meter': { what: 'Собственный газовый счётчик', targets: ['networks.gas.pipes', 'networks.gas'] },
  'networks.ventilation.ducts': { what: 'Трасса воздуховодов или шахт', targets: ['networks.ventilation.fans', 'networks.ventilation', 'services.schedule'] },
  'networks.ventilation.fans': { what: 'Вентилятор и его параметры', targets: ['networks.ventilation.ducts', 'networks.ventilation', 'services.schedule'] },
  'networks.telecom.lines': { what: 'Трасса слаботочной линии', targets: ['networks.telecom.shields', 'networks.telecom', 'technical'] },
  'networks.telecom.shields': { what: 'Слаботочный шкаф и его граница', targets: ['networks.telecom.lines', 'networks.telecom', 'technical'] },
  'meters.water': { what: 'Собственный прибор учёта воды', targets: ['networks.water.inlet', 'networks.water'] },
  'meters.heating': { what: 'Собственный прибор учёта тепла', targets: ['networks.heating.unit', 'networks.heating'] },
  'meters.electric': { what: 'Собственный прибор учёта электроэнергии', targets: ['networks.electric.inlet', 'networks.electric'] },
  'meters.gas': { what: 'Собственный прибор учёта газа', targets: ['networks.gas.pipes', 'networks.gas'] },
};

const accountGaps: Record<string, string> = {
  details: 'Для реквизитов нужен документ с банковским счётом и полномочиями держателя.',
  accruals: 'Для начисления нужны подтверждённая ставка, объём или расчётная площадь и период.',
  income: 'Для поступления нужна запись реестра с документом зачисления.',
  expenses: 'Для расхода нужен подтверждённый платёж с назначением и основанием.',
  statements: 'Для сверки нужны выписка и документы операций выбранного счёта.',
};

/** The returned link always resolves within the currently available projection. */
export function getHousePassportLeafPresentation(
  node: HousePassportNode,
  house?: Entity | null,
  state?: WorkspaceState | null,
  context: HousePassportLeafContext = {},
): HousePassportLeafPresentation | null {
  if (!house || !state || node.children?.length || context.hasContent || house.data.geo_dataset_kind !== 'training' ||
    house.data.syntheticFixtureKey !== house.id || !state.entities.some(item => item.id === house.id && item.typeId === house.typeId) ||
    getHousePassportRecords(node, state, house.id).length || (node.view === 'ledger' && getHousePassportLedger(node, state, house.id).length)) return null;

  const residential = houses.has(house.id) && ['geo_building', 'building'].includes(house.typeId);
  const facility = standalone.has(house.id) && house.typeId === 'facility';
  if (!residential && !facility) return null;
  if ((node.fund || financeLeaf.test(node.id)) && context.financeReadable === false) return null;

  const houseId = house.id;
  const assets = getHousePassportDescendants(state, houseId);
  const ids = new Set(assets.map(item => item.id));
  const ownWorks = (state.works || []).filter(item => ids.has(item.entityId));
  const accepted = (state.workReports || []).some(item => ids.has(item.entityId) && item.status === 'accepted' &&
    ownWorks.some(work => work.id === item.workId && work.status === 'completed' && (!work.acceptedReportId || work.acceptedReportId === item.id)));
  if (node.id === 'governance' && ((state.governanceInstructions || []).some(item => ids.has(item.entityId)) ||
    (state.governanceMeetings || []).some(item => ids.has(item.entityId)))) return null;
  if (node.id === 'regulatory' && (state.regulatoryCases || []).some(item => ids.has(item.entityId))) return null;

  function suggestion(kind: HousePassportLeafPresentation['kind'], label: string, basis: string, targets: string[], recordId?: string): HousePassportLeafPresentation | null {
    for (const target of targets) {
      const section = getHousePassportNode(target);
      if (!section || section.id !== target || target === node.id) continue;
      const records = getHousePassportRecords(section, state, houseId);
      if (recordId) {
        if (records.some(record => record.id === recordId)) return { kind, label, basis, target, targetLabel: section.label, recordId };
      } else if (records.length || (target === 'works.plan' && ownWorks.length) ||
        (target === 'services.reports' && accepted) || (section.view === 'ledger' && getHousePassportLedger(section, state, houseId).length)) {
        return { kind, label, basis, target, targetLabel: section.label };
      }
    }
    return null;
  }

  const alternative = (basis: string, targets: string[], recordId?: string) => suggestion('alternative', 'Где посмотреть сведения', basis, targets, recordId);
  const missing = (basis: string, targets: string[]) => suggestion('missing', 'Требует заполнения', basis, [...targets, 'passport']);

  if (node.id === 'works.acceptance' && accepted) {
    return alternative('У объекта есть принятые отчёты по работам. Откройте отчёты, чтобы посмотреть результат и подтверждение приёмки.', ['services.reports', 'works.plan']);
  }

  // Use the existing reviewed rules when an absence is visible to a complete projection.
  // The rules for apartment charges and savings describe the registered facility purpose.
  const structuralRule = facility && /^(?:odn|savings-account)(?:\.|$)|^tariffs\.contributions$/u.test(node.id);
  if (context.scopeComplete || structuralRule) {
    const reviewed = reviewedTrainingApplicability(node.id, house, state);
    if (reviewed) return suggestion('not-applicable', reviewed.label, reviewed.basis, [reviewed.target, 'passport']);
  }

  if (residential && ['business.profiles', 'business.services', 'records.facilities', 'territory.nearby'].includes(node.id)) {
    const basis = node.id.startsWith('business.')
      ? 'Вкладка предназначена для зарегистрированных организаций и их услуг в помещениях дома. Самостоятельные торговые и офисные здания района ведутся отдельными паспортами.'
      : node.id === 'records.facilities'
        ? 'Самостоятельные здания района открываются своими паспортами. Доступные записи этого дома собраны в его составе.'
        : 'Самостоятельные объекты района ведутся отдельными паспортами. Сведения о собственном участке и дворе относятся к этому дому.';
    return alternative(basis, node.id.startsWith('business.') ? ['business.premises', 'passport']
      : node.id === 'territory.nearby' ? ['territory.courtyard', 'passport.property', 'passport'] : ['records.all', 'passport']);
  }

  if (facility && node.id === 'business.premises') {
    return alternative('Объект описан как самостоятельное нежилое здание. Назначение, площадь и этажность указаны в паспорте здания; отдельные помещения добавляются по плану помещений.', ['passport.dimensions', 'passport']);
  }
  if (house.id === 'CS28-UTILITY' && ['business.profiles', 'business.services'].includes(node.id)) {
    return suggestion('not-applicable', 'Не применяется', 'Это общий технический узел. Его эксплуатационные услуги и график ведутся в реестре обслуживания.', ['services.register', 'services.schedule', 'passport']);
  }
  if (node.id === 'records.groups') return alternative('Отдельная группировка появляется при создании разделов. Уже зарегистрированные записи доступны в общем списке объекта.', ['records.all']) ||
    missing('Собственные разделы создаются для группировки записей об оборудовании и услугах объекта.', []);

  if (house.id === 'CS28-OFFICE' && node.id.startsWith('lifts.')) {
    const platform = assets.find(item => item.id === 'CS29-OFFICE-PLATFORM' && item.typeId === 'equipment' && item.status !== 'archived');
    if (platform) return alternative('В инвентаре офиса есть подъёмная платформа у входа. Параметры и обслуживание указаны в её самостоятельной карточке оборудования.', ['records.all'], platform.id);
  }
  if (house.id === 'CS28-SHOP' && node.id.startsWith('lifts.')) {
    return missing('Паспорт пассажирского лифта в доступной части реестра магазина не подтверждён. Маршрут входа и доступность описаны отдельно.', ['safety.access', 'territory.parking']);
  }

  if (['CS28-SHOP', 'CS28-OFFICE'].includes(house.id) && /^(?:networks\.heating\.|meters\.heating$)/u.test(node.id)) {
    const heatId = 'CS29-E31-' + house.id.slice(5) + '-HEATING-RESERVE';
    const reserve = assets.find(item => item.id === heatId && item.typeId === 'equipment' && item.status !== 'archived');
    if (reserve) return alternative('В паспорте зарегистрирована локальная резервная установка для части помещений. Параметры общезданийного отопления требуют отдельного подтверждения.', ['records.all'], reserve.id);
  }

  if (residential && node.id === 'networks.ventilation.fans') {
    const ducts = assets.find(item => item.id === 'NET-' + house.id.slice(5) + '-VENT' && item.status !== 'archived' &&
      asText(item.data.pressureVoltage).includes('без электропривода'));
    if (ducts) return alternative('В паспорте вентиляции описаны бытовые каналы без электропривода. Сведения о самих каналах и порядке обслуживания находятся в их карточке.', ['networks.ventilation.ducts'], ducts.id);
  }

  if (node.id === 'networks.other') {
    return alternative('Участки с определённым ресурсом распределены по именованным системам. Для записи нового участка укажите его назначение.', ['networks']) ||
      missing('Для регистрации участка сети укажите его назначение и границы обслуживания.', []);
  }
  if (houseId === 'CS28-UTILITY') {
    const trunk: Record<string, { id: string; target: string; line: string }> = {
      'networks.water.pipes': { id: 'CS28-NETWORK-WATER', target: 'networks.water', line: 'водоснабжения' },
      'networks.electric.lines': { id: 'CS29-TRUNK-ELECTRIC', target: 'networks.electric', line: 'электроснабжения' },
      'networks.gas.pipes': { id: 'CS29-TRUNK-GAS', target: 'networks.gas', line: 'газоснабжения' },
    };
    const item = trunk[node.id];
    if (item && assets.some(record => record.id === item.id && record.status !== 'archived')) {
      const knownTrunk = alternative(`Сведения о магистрали ${item.line} хранятся в её общей карточке, где указан ресурс и граница обслуживания.`, [item.target], item.id);
      if (knownTrunk) return knownTrunk;
    }
  }
  const element = elementGaps[node.id];
  if (element) return missing(`В доступном реестре нет отдельной карточки «${element.what}». По ссылке открываются зарегистрированные сведения об объекте.`, element.targets);

  if (node.id.endsWith('.commitments')) {
    const fund = node.fund === 'savings' ? 'Накопительные средства' : 'Текущий фонд';
    return missing(`В доступном реестре фонда «${fund}» нет записей принятых обязательств. Для ввода требуется основание по договору или работе.`, [node.id.split('.')[0] + '.details', 'services.contracts', 'works.plan']);
  }
  if (house.id === 'CS28-UTILITY') {
    if (node.id.startsWith('current-account.')) {
      const reason = accountGaps[node.id.split('.')[1]];
      if (reason) return missing(`Сведения по собственному текущему счёту техузла в этой вкладке отсутствуют. ${reason}`, ['services.contracts', 'management.organization']);
    }
    if (node.id.startsWith('estimates.')) return missing('Для сметных сведений техузла нужен отдельный подтверждённый расчёт затрат. План работ доступен в своём разделе.', ['works.plan']);
    if (node.id === 'documents.finance' || node.id === 'management.reports') return missing('Финансовый документ по самому техузлу не представлен. Для включения в реестр нужен документ со ссылкой на его собственный объект учёта.', ['management.organization', 'services.contracts']);
    if (node.id === 'tariffs.utilities' || node.id === 'tariffs.basis') return missing('Для тарифа техузла нужно собственное основание по договору снабжения. Тарифы обслуживаемых зданий ведутся в их паспортах.', ['services.contracts']);
    if (node.id === 'works.defects') return missing('Дефект регистрируется по результату осмотра с указанием места и срока. Уже созданные работы техузла доступны в плане.', ['works.plan']);
  }
  if (node.id === 'governance') return missing('В этом разделе появляются поручения и собрания, оформленные для данного объекта. Действующие полномочия смотрите в карточке управления.', ['management.organization']);
  if (node.id === 'regulatory') return missing('Для обязательства или отчётного события нужны основание, срок и собственный объект исполнения. Доступные подтверждающие материалы находятся в реестре объекта.', ['services.contracts', 'management.organization']);
  return null;
}
