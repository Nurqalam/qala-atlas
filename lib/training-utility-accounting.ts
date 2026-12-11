import type { Entity, FieldDefinition, FieldValue, LedgerEntry, MeterReading, SectionKey, Tariff, WorkspaceState } from './contracts.ts';
import { isHouseEntity, isWithinHouseScope } from './house-scope.ts';
import { reportDatasetKind } from './report-dataset.ts';
import { ApiError } from './api-error.ts';
import { trainingPremiseEntrance } from './training-premise-label.ts';

export const ODN_TYPE = 'hop_common_resource_period';
export const CHARGE_PERIOD_TYPE = 'hop_charge_period';
const open = 'Открыт';
const closed = 'Закрыт';
const contribution = 'Взнос';
const metered = 'По прибору';

function field(key: string, label: string, type: FieldDefinition['type'], section: SectionKey, options?: string[]): FieldDefinition {
  return {key, label, type, section, ...(options ? {options} : {})};
}
const dates = [
  field('periodFrom', 'Начало периода', 'date', 'finance'),
  field('periodTo', 'Конец периода по календарю', 'date', 'finance'),
];
const references = (section: SectionKey) => [
  field('meterId', 'Прибор учёта', 'text', section),
  field('readingStartId', 'Начальное показание', 'text', section),
  field('readingEndId', 'Конечное показание', 'text', section),
  field('tariffId', 'Ставка из реестра', 'text', section),
  field('periodThrough', 'Подтверждено по', 'date', section),
  field('periodStage', 'Состояние расчёта', 'select', section, [open, closed]),
  field('derivedSewer', 'Водоотведение по балансу потреблённой воды', 'boolean', section),
  field('nonDischargedWaterVolume', 'Объём воды, не поступивший в канализацию', 'number', section),
];
const evidenceFields = [
  field('calculationReference', 'Расчётный документ', 'text', 'documents'),
];
const snapshots = [
  field('rateSnapshot', 'Применённая ставка', 'number', 'finance'),
  field('rateVersion', 'Версия применённой ставки', 'number', 'finance'),
  field('rateUnitSnapshot', 'Единица применённой ставки', 'text', 'finance'),
  field('rateServiceSnapshot', 'Услуга применённой ставки', 'text', 'finance'),
  field('readingFirstVersion', 'Версия начального показания', 'number', 'finance'),
  field('readingLastVersion', 'Версия конечного показания', 'number', 'finance'),
  field('chargeAmount', 'Рассчитано, ₸', 'number', 'finance'),
];
const unitSnapshotFields = Array.from({length: 16}, (_, index) =>
  field('unitSnapshot' + (index + 1), 'Снимок расчёта по помещениям ' + (index + 1), 'text', 'finance'));
const balanceFields = [
  field('openingDue', 'Входящая задолженность, ₸', 'number', 'finance'),
  field('openingAdvance', 'Входящие авансы, ₸', 'number', 'finance'),
  field('paidPriorDue', 'Погашено из входящей задолженности, ₸', 'number', 'finance'),
  field('appliedAdvance', 'Зачтено из входящих авансов, ₸', 'number', 'finance'),
  field('dueAmount', 'Исходящая задолженность, ₸', 'number', 'finance'),
  field('advanceAmount', 'Исходящие авансы, ₸', 'number', 'finance'),
];
export const commonResourceCalculationFields = [
  field('meteredCalculation', 'Рассчитывать по журналу показаний', 'boolean', 'utilities'),
  ...references('utilities'),
  field('estimatedDeduction', 'Замещающий объём, вычитаемый из общего', 'number', 'utilities'),
  field('technicalDeduction', 'Отдельный технический объём, вычитаемый из общего', 'number', 'utilities'),
  field('technicalCommonVolume', 'Отдельно подтверждённое техническое потребление общих зон', 'number', 'utilities'),
  field('odnVolume', 'Объём на общие нужды', 'number', 'utilities'),
  field('residentialCharge', 'Распределено на жилые площади, ₸', 'number', 'finance'),
  field('commercialCharge', 'Распределено на нежилые площади, ₸', 'number', 'finance'),
  ...snapshots, ...unitSnapshotFields,
];
export const chargePeriodFields = [
  ...dates, ...references('finance'),
  field('chargeMethod', 'Способ начисления', 'select', 'finance', [contribution, metered]),
  field('fund', 'Счёт', 'select', 'finance', ['Текущий', 'Накопительный']),
  field('allocationQuantity', 'Площадь начисления, м²', 'number', 'finance'),
  field('paymentRefs', 'Поступления из журнала, относящиеся к этому начислению', 'text', 'finance'),
  field('customerLabel', 'Расчётная группа или лицевой счёт без личных данных', 'text', 'finance'),
  field('accountAllocations', 'Распределение поступлений по номерам помещений и тиынам', 'text', 'finance'),
  field('adjustmentBasis', 'Порядок и основание начисления', 'text', 'finance'),
  field('billedQuantity', 'Объём для начисления', 'number', 'finance'),
  field('paidAmount', 'Поступило по связанным операциям, ₸', 'number', 'finance'),
  ...balanceFields, ...snapshots, ...evidenceFields, ...unitSnapshotFields,
];
const computed = new Set([
  ...[...snapshots, ...balanceFields, ...unitSnapshotFields].map(item => item.key),
  'odnVolume', 'residentialCharge', 'commercialCharge', 'coefficient',
  'billedQuantity', 'paidAmount', 'wholeHouseVolume', 'readingFrom', 'readingTo', 'mainMeterRef', 'tariffReference',
]);
export function isAccountingComputedField(typeId: string, key: string, calculated = true) {
  return (typeId === CHARGE_PERIOD_TYPE || typeId === ODN_TYPE && calculated) && computed.has(key);
}

export function isAccountingRecord(typeId: string) {
  return typeId === ODN_TYPE || typeId === CHARGE_PERIOD_TYPE;
}

const accountingStorageFields = new Set([
  'accountAllocations', 'paymentRefs', 'meterId', 'readingStartId', 'readingEndId', 'tariffId',
  'rateVersion', 'readingFirstVersion', 'readingLastVersion', 'meteredCalculation',
  'syntheticFixtureKey', 'syntheticCreatedAt',
]);
const accountingSummaryFields = new Set([
  'rateSnapshot', 'rateUnitSnapshot', 'rateServiceSnapshot', 'chargeAmount', 'paidAmount',
  'residentialCharge', 'commercialCharge', 'odnVolume', 'billedQuantity',
  ...balanceFields.map(item => item.key),
]);

export function isAccountingDetailField(typeId: string, key: string, data?: Entity['data']) {
  if (!isAccountingRecord(typeId)) return true;
  if (/^unitSnapshot\d+$/u.test(key) || accountingStorageFields.has(key) || accountingSummaryFields.has(key)) return false;
  if (key === 'calculationReference') return false;
  if (key === 'derivedSewer' || key === 'nonDischargedWaterVolume') {
    return resourceKind(text(data?.resource) || text(data?.rateServiceSnapshot)) === 'sewer';
  }
  if (key === 'mainMeterRef' || key === 'tariffReference') return data?.meteredCalculation !== true;
  return true;
}

function fail(message: string): never {
  throw new ApiError(422, 'VALIDATION', message);
}
class UnreconciledCommonVolume extends ApiError {
  readonly volume: number;
  constructor(volume: number, unit: string) {
    super(422,'VALIDATION','В общедомовом балансе есть неподтверждённая разница ' + volume + ' ' + unit
      + '. Начисление заблокировано до сверки объёма.');
    this.volume = volume;
  }
}
const text = (value: FieldValue | undefined) => typeof value === 'string' ? value.trim() : '';
const required = (value: FieldValue | undefined, label: string) => text(value) || fail('Укажите: ' + label + '.');
const normalize = (value: string) => value.toLocaleLowerCase('ru').replace(/\s+/gu, '');
function resourceKind(value: string) {
  const normalized = normalize(value);
  if (/водоотвед|канализац|сток/u.test(normalized)) return 'sewer';
  if (/газ/u.test(normalized)) return 'gas';
  if (/электр/u.test(normalized)) return 'electric';
  if (/тепл|отоплен/u.test(normalized)) return 'heat';
  if (/вод/u.test(normalized)) return 'water';
  return null;
}
function date(value: FieldValue | undefined, label: string) {
  const str = required(value, label);
  const parsed = /^\d{4}-\d{2}-\d{2}$/u.test(str) ? new Date(str + 'T00:00:00Z') : null;
  if (!parsed || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== str) fail('Некорректная дата: ' + label + '.');
  return str;
}
const tomorrow = (value: string) => new Date(Date.parse(value + 'T00:00:00Z') + 86_400_000).toISOString().slice(0, 10);

function fixed(value: FieldValue | undefined, scale: number, label: string, optional = false): bigint {
  if (optional && (value === undefined || value === null || value === '')) return BigInt(0);
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return fail(label + ': требуется неотрицательное число.');
  const units = Math.round(value * scale);
  if (!Number.isSafeInteger(units) || Math.abs(value * scale - units) > 0.00001) return fail(label + ': превышена допустимая точность.');
  return BigInt(units);
}

export function divideHalfUp(numerator: bigint, denominator: bigint) {
  if (numerator < BigInt(0) || denominator <= BigInt(0)) throw new RangeError('Expected nonnegative numerator and positive denominator.');
  return (BigInt(2) * numerator + denominator) / (BigInt(2) * denominator);
}

function decimal(value: bigint, scale: number) {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) fail('Расчёт превышает допустимую точность.');
  return Number(value) / scale;
}

function period(data: Entity['data']) {
  const from = date(data.periodFrom, 'начало периода');
  const to = date(data.periodTo, 'конец периода');
  const through = date(data.periodThrough, 'подтверждено по');
  const stage = data.periodStage;
  if (stage !== open && stage !== closed) return fail('Выберите состояние расчёта.');
  if (from > through || through > to || stage === closed && through !== to) return fail('Подтверждённый диапазон должен лежать в периоде. Для закрытого расчёта нужна последняя дата периода.');
  return {from,to,through,stage};
}

function sameScope(state: WorkspaceState, parent: Entity, referenced: Entity) {
  return isWithinHouseScope(state, referenced.id, parent.id) && reportDatasetKind(parent) === reportDatasetKind(referenced);
}

function exactTariff(state: WorkspaceState, entity: Entity, data: Entity['data'], window: ReturnType<typeof period>): Tariff {
  const id = required(data.tariffId,'ставка из реестра');
  const rate = state.tariffs.find(item => item.id === id && item.entityId === entity.id);
  if (!rate || rate.validFrom > window.from || rate.validTo && rate.validTo < window.through) return fail('Тариф объекта должен покрывать весь подтверждённый диапазон. При смене ставки разделите расчёт.');
  return rate;
}

function reading(state: WorkspaceState, id: FieldValue | undefined, meter: Entity, when: string): MeterReading {
  const row = state.readings?.find(item => item.id === id);
  if (!row || row.voidedAt || row.meterId !== meter.id || row.entityId !== meter.id || row.date !== when) return fail('Выберите действующее показание того же прибора на границе диапазона.');
  return row;
}

function usedResource(state: WorkspaceState, parent: Entity, data: Entity['data'], window: ReturnType<typeof period>, tariff: Tariff) {
  const meter = state.entities.find(item => item.id === data.meterId);
  if (!meter || meter.typeId !== 'meter' || meter.status === 'archived' || !sameScope(state, parent, meter)) return fail('Выберите действующий прибор в области этого объекта.');
  if (normalize(text(meter.data.unit)) !== normalize(tariff.unit)) return fail('Единицы прибора и ставки должны совпадать.');
  const sourceKind = resourceKind(text(meter.data.resource));
  const tariffKind = resourceKind(tariff.service);
  const declared = text(data.resource);
  if (!sourceKind || !tariffKind || (declared && resourceKind(declared) !== tariffKind)) return fail('Обозначение ресурса и предмет ставки должны совпадать.');
  if (data.derivedSewer === true ? sourceKind !== 'water' || tariffKind !== 'sewer' : sourceKind !== tariffKind) {
    return fail('Прибор и ставка должны относиться к одному ресурсу. Расчёт водоотведения по воде требует отдельного обоснования.');
  }
  // A reading on the next date represents the ending boundary at 00:00.
  const first = reading(state, data.readingStartId, meter, window.from);
  const last = reading(state, data.readingEndId, meter, tomorrow(window.through));
  const points = state.entities.filter(item => item.typeId === 'hop_meter_point' && item.status !== 'archived' &&
    item.data.meterReference === meter.id && sameScope(state, parent, item));
  if (points.length !== 1) return fail('Для прибора требуется одна действующая карточка точки учёта.');
  const [point] = points;
  if (resourceKind(text(point.data.resource)) !== sourceKind) return fail('Ресурс точки учёта отличается от ресурса прибора.');
  const verifiedFrom = date(point.data.verificationDate, 'дата поверки прибора');
  const verifiedThrough = date(point.data.nextVerification, 'срок поверки прибора');
  if (verifiedFrom > first.date || verifiedThrough < last.date) {
    return fail('Поверка прибора действительна с ' + verifiedFrom + ' по ' + verifiedThrough
      + ', а расчёту нужны граничные показания ' + first.date + ' и ' + last.date + '.');
  }
  const multiplier = fixed(point.data.coefficient,1000,'Коэффициент');
  if (multiplier === BigInt(0)) return fail('Коэффициент преобразования должен быть больше нуля.');
  const delta = fixed(last.value,1000000,'Конечное показание') - fixed(first.value,1000000,'Начальное показание');
  if (delta < BigInt(0)) return fail('Конечное показание должно быть не ниже начального.');
  const gross = divideHalfUp(delta * multiplier,BigInt(1000));
  const retained = fixed(data.nonDischargedWaterVolume,1000000,'Вода вне канализации',true);
  if (retained > BigInt(0)) required(data.calculationReference,'документ об исключённом объёме воды');
  if (retained > gross || (retained > BigInt(0) && data.derivedSewer !== true)) return fail('Вода вне канализации не может превышать приток.');
  return {meter,first,last,multiplier,quantity:gross-retained};
}

function paymentIds(input: FieldValue | undefined) {
  const ids = text(input).split(/[\s,;]+/u).filter(Boolean);
  if (ids.length > 80 || new Set(ids).size !== ids.length) return fail('Укажите не более 80 разных денежных записей.');
  return ids;
}

function activePayments(state: WorkspaceState, parent: Entity, record: Entity, window: ReturnType<typeof period>, fund: LedgerEntry['fund']) {
  const ids = paymentIds(record.data.paymentRefs);
  const incoming = new Map(state.ledger.map(item => [item.id,item]));
  let paid = BigInt(0);
  const otherPayments = new Set(state.entities.filter(item => item.id !== record.id && item.parentId === parent.id && item.typeId === CHARGE_PERIOD_TYPE && item.status !== 'archived').flatMap(item => paymentIds(item.data.paymentRefs)));
  for (const id of ids) {
    const row = incoming.get(id);
    if (!row || row.voidedAt || row.entityId !== parent.id || row.fund !== fund || row.kind !== 'income' || row.date < window.from || row.date > window.through || otherPayments.has(id)) {
      return fail('Свяжите начисление с действующими поступлениями того же объекта, счёта и периода, ещё не учтёнными в других строках.');
    }
    paid += fixed(row.amount,100,'Поступление');
  }
  return paid;
}

function allocationEntries(record: Entity): [number,number][] {
  const raw = text(record.data.accountAllocations);
  if (!raw) return [];
  if (record.data.chargeMethod !== contribution || raw.length > 4000) return fail('Распределяйте поступления по помещениям только в расчёте взноса.');
  let values: unknown;
  try { values=JSON.parse(raw); } catch { return fail('Распределение поступлений должно содержать номера помещений и целые тиыны.'); }
  if (!Array.isArray(values) || !values.length || values.length > 250) return fail('Укажите от 1 до 250 строк распределения.');
  const unique = new Set<number>();
  return values.map((line: unknown) => {
    if (!Array.isArray(line) || line.length !== 2 || !Number.isSafeInteger(line[0]) || line[0] <= 0 ||
      !Number.isSafeInteger(line[1]) || line[1] < 0 || unique.has(line[0])) {
      return fail('Каждое помещение укажите один раз, оплата задаётся целым неотрицательным числом тиынов.');
    }
    unique.add(line[0]);
    return [line[0],line[1]];
  });
}

const zero = BigInt(0);
const minimum = (left: bigint,right: bigint) => left < right ? left : right;
const byStableId = (left: {id: string}, right: {id: string}) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
type UnitSnapshot = [id: string, number: number, area: number, charged: number, paid: number, openingDue: number,
  openingAdvance: number, paidPriorDue: number, appliedAdvance: number, due: number, advance: number];
const moneyValue = (value: number) => value / 100;
function unitRow(line: UnitSnapshot) {
  const [id,number,area,charged,paid,openingDue,openingAdvance,paidPriorDue,appliedAdvance,due,advance] = line;
  return {id,number,area:area/1000000,charged:moneyValue(charged),paid:moneyValue(paid),
    openingDue:moneyValue(openingDue),openingAdvance:moneyValue(openingAdvance),paidPriorDue:moneyValue(paidPriorDue),
    appliedAdvance:moneyValue(appliedAdvance),due:moneyValue(due),advance:moneyValue(advance)};
}

function unitSnapshots(data: Entity['data']): UnitSnapshot[] {
  return unitSnapshotFields.flatMap(({key}) => {
    const content = text(data[key]);
    if (!content) return [];
    let lines: unknown;
    try { lines = JSON.parse(content); } catch { return fail('Сохранённый расчёт по помещениям повреждён.'); }
    if (!Array.isArray(lines) || lines.some(line => !Array.isArray(line) || line.length !== 11 || typeof line[0] !== 'string' ||
      !line[0] || line.slice(1).some(value => !Number.isSafeInteger(value) || value < 0))) {
      return fail('Сохранённый расчёт по помещениям повреждён.');
    }
    return lines as UnitSnapshot[];
  });
}

function serializeUnits(lines: UnitSnapshot[]): Entity['data'] {
  const chunks: string[] = [];
  let chunk = '';
  for (const line of lines) {
    const item = JSON.stringify(line);
    if (chunk && chunk.length + item.length + 3 > 4000) {
      chunks.push('[' + chunk + ']');
      chunk = '';
    }
    chunk += (chunk ? ',' : '') + item;
  }
  if (chunk) chunks.push('[' + chunk + ']');
  if (chunks.length > unitSnapshotFields.length) return fail('Слишком большой снимок помещений. Разделите начисление по помещениям с сохранением одного расчёта на помещение.');
  return Object.fromEntries(unitSnapshotFields.map(({key},index) => [key,chunks[index] ?? null]));
}

function privatePremises(state: WorkspaceState, parent: Entity) {
  const residential: Entity[] = [], commercial: Entity[] = [];
  for (const item of state.entities) {
    if (item.typeId !== 'premise' || item.status === 'archived' || !sameScope(state,parent,item)) continue;
    const purpose = normalize(text(item.data.purpose));
    if (/общегопользован|общеепомещен|общиепомещен|общееимущество|местаобщего/u.test(purpose)) continue;
    (/(нежил|коммерч|магазин|офис)/u.test(purpose) ? commercial : residential).push(item);
  }
  return {residential,commercial};
}

export function residentialAccountingPremises(state: WorkspaceState, parentId: string | undefined) {
  const parent=state.entities.find(item=>item.id===parentId);
  if (!parent || !isHouseEntity(parent)) return [];
  return privatePremises(state,parent).residential.flatMap(premise=>{
    const number=premise.data.settlementNumber;
    const area=premise.data.area;
    return typeof number==='number' && Number.isSafeInteger(number) && number>0 && typeof area==='number' && area>0
      ? [{id:premise.id,number,area}] : [];
  }).sort((left,right)=>left.number-right.number);
}

function residentialRegister(parent: Entity, premises: Entity[], declaredArea: FieldValue | undefined) {
  const expected = parent.data.apartments;
  if (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 0) {
    return fail('Для распределения требуется число квартир по паспорту дома.');
  }
  if (premises.length !== expected) {
    return fail('Расчётный реестр неполон: доступно ' + premises.length + ' жилых помещений из ' + expected + ' по паспорту дома.');
  }
  const byNumber = new Map<number, {id: string;number: number;area: bigint}>();
  let totalArea = zero;
  for (const premise of premises) {
    const number = premise.data.settlementNumber;
    if (typeof number !== 'number' || !Number.isSafeInteger(number) || number <= 0 || byNumber.has(number)) {
      return fail('Каждому жилому помещению дома нужен уникальный положительный расчётный номер.');
    }
    const area = fixed(premise.data.area,1000000,'Площадь помещения');
    if (area === zero) return fail('Для каждого жилого помещения укажите положительную расчётную площадь.');
    totalArea += area;
    byNumber.set(number,{id:premise.id,number,area});
  }
  if (totalArea !== fixed(declaredArea,1000000,'Заявленная расчётная площадь')) {
    return fail('Заявленная расчётная площадь отличается от суммы площадей жилых помещений.');
  }
  return byNumber;
}

function odnAreaBasis(state: WorkspaceState, parent: Entity, data: Entity['data']) {
  const scope = privatePremises(state,parent);
  const premises = residentialRegister(parent,scope.residential,data.residentialArea);
  const residential = fixed(data.residentialArea,1000000,'Жилая площадь');
  const commercial = fixed(data.commercialArea,1000000,'Нежилая площадь');
  const registeredCommercialArea = scope.commercial.reduce((sum,premise)=>{
    const area = fixed(premise.data.area,1000000,'Площадь нежилого помещения');
    if (area === zero) return fail('Для каждого нежилого помещения укажите положительную расчётную площадь.');
    return sum + area;
  },zero);
  if (commercial !== registeredCommercialArea) return fail('Заявленная нежилая площадь отличается от суммы площадей нежилых помещений дома.');
  if (residential + commercial === zero) return fail('Укажите положительную площадь распределения.');
  for (const [key,area,label] of [
    ['areaResidentialPremises',residential,'Жилая площадь'],
    ['areaPrivateCommercialPremises',commercial,'Нежилая площадь'],
    ['areaOdnDenominator',residential+commercial,'Общая расчётная площадь ОДН'],
  ] as const) {
    const declared = parent.data[key];
    if (declared != null && declared !== '' && fixed(declared,1000000,label) !== area) {
      return fail(label + ' не совпадает с экспликацией в паспорте дома.');
    }
  }
  return {residential,commercial,premises:[...premises.values()].sort(byStableId)};
}

function carryFromPriorPeriods(state: WorkspaceState, parent: Entity, record: Entity, relevantIds: Set<string>, selectedNumbers: Set<number>, enforceOrder: boolean) {
  const current = period(record.data);
  const carry = new Map<string, {due: bigint;advance: bigint}>();
  const others = state.entities.filter(item => item.id !== record.id && item.parentId === parent.id &&
    item.typeId === CHARGE_PERIOD_TYPE && item.status !== 'archived' && reportDatasetKind(item) === reportDatasetKind(record) &&
    item.data.chargeMethod === contribution && item.data.fund === record.data.fund && !!text(item.data.accountAllocations))
    .sort((left,right) => text(right.data.periodThrough).localeCompare(text(left.data.periodThrough)) || byStableId(left,right));
  for (const item of others) {
    const previous = period(item.data);
    const snapshots = unitSnapshots(item.data);
    const matched = snapshots.filter(line => relevantIds.has(line[0]));
    const unresolved = !snapshots.length && allocationEntries(item).some(([number]) => selectedNumbers.has(number));
    if (!matched.length && !unresolved) continue;
    if (previous.from > current.through) {
      if (enforceOrder) return fail('По помещению уже существует более поздний расчёт этого фонда. Сохраните закрытые остатки и оформите корректировку отдельно.');
      continue;
    }
    if (previous.through >= current.from) return fail('Периоды начисления на одно помещение и фонд не могут пересекаться.');
    if (previous.stage !== closed || unresolved) return fail('Сначала закройте предыдущий расчёт по этому помещению и фонду с проверенным исходящим остатком.');
    for (const line of matched) if (!carry.has(line[0])) {
      carry.set(line[0], {due:BigInt(line[9]),advance:BigInt(line[10])});
    }
  }
  return carry;
}

function accountAllocations(state: WorkspaceState, parent: Entity, record: Entity, rate: bigint, paid: bigint, enforceOrder: boolean): UnitSnapshot[] {
  const values = allocationEntries(record);
  if (record.data.chargeMethod !== contribution || !isHouseEntity(parent) && !values.length) return [];
  if (!isHouseEntity(parent)) return fail('Распределение по лицевым счетам применяется к реестру жилых помещений дома.');
  const premises = residentialRegister(parent,privatePremises(state,parent).residential,record.data.allocationQuantity);
  if (values.length !== premises.size) return fail('Для начисления взноса распределите поступления по всем жилым помещениям дома, включая нулевые оплаты.');
  let sumArea = zero, sumPaid = zero;
  const rows=values.map(([number,payment]) => {
    const premise=premises.get(number);
    if (!premise) return fail('Лицевой счёт не связан с помещением объекта.');
    const {area}=premise;
    const amount=BigInt(payment);
    sumArea+=area;
    sumPaid+=amount;
    return {id:premise.id,number,area,amount};
  });
  if (sumPaid!==paid || sumArea!==fixed(record.data.allocationQuantity,1000000,'Площадь начисления')) {
    return fail('Суммы по помещениям не совпадают с расчётной площадью или связанными поступлениями.');
  }
  const denominator=BigInt(100000000);
  const target=divideHalfUp(sumArea*rate,denominator);
  const portions=rows.map(row=>({...row,charged:row.area*rate/denominator,remainder:row.area*rate%denominator}));
  let extra=target-portions.reduce((sum,row)=>sum+row.charged,zero);
  const priority=[...portions].sort((a,b)=>a.remainder===b.remainder ? byStableId(a,b) : a.remainder>b.remainder ? -1 : 1);
  for (const row of priority) if (extra>zero) {row.charged+=BigInt(1);extra-=BigInt(1);}
  const carry = carryFromPriorPeriods(state,parent,record,new Set(rows.map(row=>row.id)),new Set(values.map(([number])=>number)),enforceOrder);
  return portions.map(row => {
    const opening = carry.get(row.id) ?? {due:zero,advance:zero};
    const paidPriorDue = minimum(opening.due,row.amount);
    const appliedAdvance = minimum(opening.advance,row.charged);
    const remainingCharge = row.charged - appliedAdvance;
    const availablePayment = row.amount - paidPriorDue;
    const paidCurrent = minimum(remainingCharge,availablePayment);
    const due = opening.due - paidPriorDue + remainingCharge - paidCurrent;
    const advance = opening.advance - appliedAdvance + availablePayment - paidCurrent;
    return [row.id,row.number,decimal(row.area,1),decimal(row.charged,1),decimal(row.amount,1),
      decimal(opening.due,1),decimal(opening.advance,1),decimal(paidPriorDue,1),decimal(appliedAdvance,1),decimal(due,1),decimal(advance,1)];
  });
}
const closedInputs = new Set([
  'periodFrom','periodTo','periodThrough','periodStage','tariffId','resource','meteredCalculation','meterId',
  'readingStartId','readingEndId','derivedSewer','nonDischargedWaterVolume','residentialVolume','commercialVolume',
  'estimatedDeduction','technicalDeduction','directCommonVolume','technicalCommonVolume','residentialArea','commercialArea',
  'fund','chargeMethod','allocationQuantity','accountAllocations','paymentRefs','customerLabel',
  'adjustmentBasis','allocationBasis','allocationMethod','estimatedVolume','technicalUse','lossEvidence','calculationReference',
]);

function hasSnapshot(data: Entity['data']) {
  return typeof data.rateSnapshot === 'number' && typeof data.rateVersion === 'number' && typeof data.chargeAmount === 'number';
}

export function accountingFields(state: WorkspaceState, record: Entity): Entity['data'] | null {
  const prior = state.entities.find(item => item.id === record.id);
  if (prior && [ODN_TYPE,CHARGE_PERIOD_TYPE].includes(prior.typeId) && prior.data.periodStage === closed && hasSnapshot(prior.data)) {
    if (prior.typeId !== record.typeId || prior.parentId !== record.parentId ||
      reportDatasetKind(prior) !== reportDatasetKind(record) || record.status === 'archived' ||
      [...closedInputs, ...computed].some(key => prior.data[key] !== record.data[key])) {
      return fail('Закрытый расчёт и его исходные суммы защищены. Сохраните историю и оформите корректировку отдельным документом.');
    }
    return null;
  }
  if (record.typeId === ODN_TYPE && record.data.meteredCalculation !== true) {
    if (record.data.periodStage === closed) return fail('Закрыть общедомовой период можно только с подтверждённым расчётом.');
    return null;
  }
  if (record.typeId !== ODN_TYPE && record.typeId !== CHARGE_PERIOD_TYPE) return null;
  return calculateAccountingFields(state, record, true);
}

function calculateAccountingFields(state: WorkspaceState, record: Entity, enforceOrder: boolean): Entity['data'] {
  const odn = record.typeId === ODN_TYPE;
  const data = record.data;
  const parent = state.entities.find(item => item.id === record.parentId);
  if (!parent || (odn ? !isHouseEntity(parent) : !isHouseEntity(parent) && parent.typeId !== 'facility')) {
    return fail(odn ? 'ОДН относится к многоквартирному дому.' : 'Начисление должно относиться к зданию.');
  }
  if (reportDatasetKind(parent) !== reportDatasetKind(record)) return fail('Расчёт и объект относятся к разным наборам данных.');
  const window = period(data);
  const tariff = exactTariff(state,parent,data,window);
  const rate = fixed(tariff.rate,10000,'Ставка');
  const snapshot = {rateSnapshot:tariff.rate,rateVersion:tariff.version ?? 1,rateUnitSnapshot:tariff.unit,rateServiceSnapshot:tariff.service};
  if (odn) {
    required(data.allocationBasis,'основание распределения');
    required(data.resource,'ресурс общедомового расчёта');
    const usage = usedResource(state,parent,data,window,tariff);
    const estimated = fixed(data.estimatedDeduction,1000000,'Замещающий объём',true);
    const technicalExcluded = fixed(data.technicalDeduction,1000000,'Исключённый технический объём',true);
    const technicalCommon = fixed(data.technicalCommonVolume,1000000,'Подтверждённый объём технических нужд',true);
    if (estimated > zero) required(data.estimatedVolume,'обоснование замещающего объёма');
    if (technicalExcluded > zero) required(data.lossEvidence,'обоснование исключённого объёма');
    if (technicalCommon > zero) required(data.technicalUse,'обоснование технического потребления');
    if (estimated > zero || technicalExcluded > zero || technicalCommon > zero) required(data.calculationReference,'расчётный документ по общедомовому балансу');
    const residual = usage.quantity - fixed(data.residentialVolume,1000000,'Жилое потребление')
      - fixed(data.commercialVolume,1000000,'Нежилое потребление') - estimated - technicalExcluded;
    const quantity = fixed(data.directCommonVolume,1000000,'Прямой учёт общих зон') + technicalCommon;
    if (residual < quantity) return fail('Подтверждённые общие нужды превышают остаток после учтённого потребления и исключений.');
    if (residual > quantity) {
      throw new UnreconciledCommonVolume(decimal(residual-quantity,1000000),tariff.unit);
    }
    const {residential,commercial,premises} = odnAreaBasis(state,parent,data);
    if (window.from.slice(0,7) !== window.through.slice(0,7)) return fail('Период общедомового баланса должен лежать в одном календарном месяце.');
    const unitBasis: UnitSnapshot[] = premises.map(({id,number,area})=>[id,number,decimal(area,1),0,0,0,0,0,0,0,0]);
    const overlap = state.entities.some(item => item.id !== record.id && item.parentId === parent.id && item.typeId === ODN_TYPE && item.status !== 'archived' &&
      item.data.meteredCalculation === true && resourceKind(text(item.data.resource)) === resourceKind(text(data.resource)) &&
      text(item.data.periodFrom) <= window.through && text(item.data.periodThrough) >= window.from);
    if (overlap) return fail('Расчёт этого ресурса уже охватывает выбранные даты.');
    const amount = divideHalfUp(quantity * rate,BigInt(100000000));
    const residentialAmount = divideHalfUp(amount * residential,residential + commercial);
    return {...snapshot,readingFirstVersion:usage.first.version,readingLastVersion:usage.last.version,
      mainMeterRef:usage.meter.id,readingFrom:usage.first.value,readingTo:usage.last.value,coefficient:decimal(usage.multiplier,1000),
      wholeHouseVolume:decimal(usage.quantity,1000000),odnVolume:decimal(quantity,1000000),tariffReference:tariff.id,
      chargeAmount:decimal(amount,100),residentialCharge:decimal(residentialAmount,100),commercialCharge:decimal(amount-residentialAmount,100),
      ...serializeUnits(unitBasis)};
  }
  required(data.customerLabel,'расчётная группа');
  required(data.adjustmentBasis,'основание начисления');
  if (data.fund !== 'Текущий' && data.fund !== 'Накопительный') return fail('Выберите счёт начисления.');
  const fund = data.fund === 'Текущий' ? 'current' : 'savings';
  const method = data.chargeMethod;
  if (method !== contribution && method !== metered) return fail('Выберите способ начисления.');
  const usage = method === metered ? usedResource(state,parent,data,window,tariff) : null;
  if (method === contribution) {
    if (normalize(tariff.unit) !== 'м²вмесяц') return fail('Для взноса нужна ставка за квадратный метр в месяц.');
    const knownCategory = normalize(tariff.service);
    if (fund === 'current' ? /накоп|капитал/u.test(knownCategory) : /содержан|текущ/u.test(knownCategory)) {
      return fail('Ставка взноса относится к другому фонду.');
    }
  }
  const quantity = usage?.quantity ?? fixed(data.allocationQuantity,1000000,'Площадь начисления');
  if (quantity === BigInt(0)) return fail('База начисления должна быть больше нуля.');
  const overlap = state.entities.some(item => item.id !== record.id && item.parentId === parent.id && item.typeId === CHARGE_PERIOD_TYPE && item.status !== 'archived' &&
    item.data.chargeMethod === method && text(item.data.fund) === data.fund &&
    (usage ? resourceKind(state.tariffs.find(rate => rate.id === item.data.tariffId)?.service || text(item.data.rateServiceSnapshot)) === resourceKind(tariff.service)
      : (!text(data.accountAllocations) || !text(item.data.accountAllocations)) && normalize(text(item.data.customerLabel)) === normalize(text(data.customerLabel))) &&
    text(item.data.periodFrom) <= window.through && text(item.data.periodThrough) >= window.from);
  if (overlap) return fail('Такое начисление уже зарегистрировано на выбранные даты.');
  const charged = divideHalfUp(quantity * rate,BigInt(100000000));
  const paid = activePayments(state,parent,record,window,fund);
  const units = accountAllocations(state,parent,record,rate,paid,enforceOrder);
  const total = (column: 5|6|7|8|9|10) => decimal(units.reduce((sum,line)=>sum+BigInt(line[column]),zero),100);
  return {...snapshot,readingFirstVersion:usage?.first.version ?? null,readingLastVersion:usage?.last.version ?? null,
    billedQuantity:decimal(quantity,1000000),chargeAmount:decimal(charged,100),paidAmount:decimal(paid,100),
    openingDue:total(5),openingAdvance:total(6),paidPriorDue:total(7),appliedAdvance:total(8),
    dueAmount:units.length ? total(9) : decimal(charged>paid ? charged-paid : zero,100),
    advanceAmount:units.length ? total(10) : decimal(paid>charged ? paid-charged : zero,100),
    ...serializeUnits(units)};
}

type CalculationStatus = 'calculated' | 'stale' | 'diagnostic' | 'blocked';
const numeric = (value: FieldValue | undefined) => typeof value === 'number' && Number.isFinite(value) ? value : null;

export function accountingReportRows(state: WorkspaceState, rootId: string, from: string, to: string) {
  const entities = new Map(state.entities.map(entity=>[entity.id,entity]));
  const entranceNumber = (id:string,number:number) => {
    const premise=entities.get(id);
    return premise?.data.settlementNumber===number ? trainingPremiseEntrance(premise,key=>entities.get(key)) : undefined;
  };
  const records = state.entities.filter(({parentId,status,typeId,data}) => {
    if (parentId !== rootId || status === 'archived' || ![ODN_TYPE,CHARGE_PERIOD_TYPE].includes(typeId)) return false;
    const first = text(data.periodFrom), last = text(data.periodThrough) || text(data.periodTo);
    return (!first || first <= to) && (!last || last >= from);
  });
  const bases = new Map<string, ReturnType<typeof unitRow>[]>();
  const rows = records.map(record => {
    const {data} = record;
    const linked = state.documents.filter(doc => doc.entityId === rootId && doc.linkedRecordIds?.includes(record.id));
    const requiresEvidence = ['estimatedDeduction','technicalDeduction','nonDischargedWaterVolume','technicalCommonVolume']
      .some(key => (numeric(data[key]) ?? 0) > 0);
    const hasEvidence = linked.some(doc => doc.demo !== true && !!doc.fileKey);
    const declaredCalculation = record.typeId === CHARGE_PERIOD_TYPE || data.meteredCalculation === true;
    const saved = declaredCalculation && hasSnapshot(data);
    const historical = saved && data.periodStage === closed;
    let calculationStatus: CalculationStatus = 'diagnostic';
    let calculationReason = text(data.reviewStatus) || 'Расчётный снимок не сохранён. Запись приведена для сверки.';
    let unexplainedVolume: number | null = null;
    let units: ReturnType<typeof unitRow>[] = [];
    let payments: string[] = [];
    try {
      payments = paymentIds(data.paymentRefs);
      if (saved) units = unitSnapshots(data).map(unitRow);
      if (declaredCalculation || text(data.tariffId)) {
        const calculated = calculateAccountingFields(state,record,false);
        if (!declaredCalculation) {
          calculationReason = text(data.reviewStatus) || 'Черновик сверки. Начисление не подтверждалось.';
        } else if (!saved || Object.entries(calculated).some(([key,value]) => (data[key] ?? null) !== value)) {
          calculationStatus = 'stale';
          calculationReason = historical
            ? 'Исходные данные изменились после закрытия. Показан сохранённый расчёт; корректировка требует отдельного основания.'
            : 'Исходные данные изменились. Перепроверьте расчёт перед начислением.';
        } else if (requiresEvidence && !hasEvidence) {
          calculationStatus = 'diagnostic';
          calculationReason = 'Для расчёта с подтверждаемыми объёмами нужен доступный связанный оригинал расчётного документа.';
        } else {
          calculationStatus = 'calculated';
          calculationReason = historical ? 'Показан закрытый расчёт.' : 'Расчёт по подтверждённой части открытого периода.';
        }
      }
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      calculationStatus = historical ? 'stale' : 'blocked';
      calculationReason = historical ? 'Показан сохранённый закрытый расчёт. ' + error.message : error.message;
      if (error instanceof UnreconciledCommonVolume) unexplainedVolume = error.volume;
    }
    const exposeAmounts = historical || calculationStatus === 'calculated';
    if (record.typeId === ODN_TYPE && exposeAmounts && units.length) bases.set(record.id, units);
    const shown = (key: string) => exposeAmounts ? numeric(data[key]) : null;
    const tariff = state.tariffs.find(row => row.id === data.tariffId);
    const estimated = numeric(data.estimatedDeduction), technical = numeric(data.technicalDeduction);
    return {
      id:record.id,entityId:rootId,title:record.name,
      kind:record.typeId === ODN_TYPE ? 'common-resource' as const : 'accrual' as const,
      periodFrom:text(data.periodFrom),periodTo:text(data.periodTo),through:text(data.periodThrough) || text(data.periodTo),periodStage:text(data.periodStage),
      service:text(data.resource) || text(data.rateServiceSnapshot) || tariff?.service || '',
      fund:text(data.fund),tariffId:text(data.tariffId),rate:shown('rateSnapshot'),rateVersion:shown('rateVersion'),
      unit:text(data.rateUnitSnapshot) || tariff?.unit || '',
      volume:shown(record.typeId === ODN_TYPE ? 'odnVolume' : 'billedQuantity'),wholeHouseVolume:numeric(data.wholeHouseVolume),
      residentialVolume:numeric(data.residentialVolume),commercialVolume:numeric(data.commercialVolume),
      directCommonVolume:numeric(data.directCommonVolume),technicalCommonVolume:numeric(data.technicalCommonVolume),unexplainedVolume,
      nonDischargedWaterVolume:numeric(data.nonDischargedWaterVolume),
      deductions:estimated === null && technical === null ? null : (estimated ?? 0) + (technical ?? 0),
      charged:shown('chargeAmount'),paid:shown('paidAmount'),due:shown('dueAmount'),advance:shown('advanceAmount'),
      openingDue:shown('openingDue'),openingAdvance:shown('openingAdvance'),paidPriorDue:shown('paidPriorDue'),appliedAdvance:shown('appliedAdvance'),
      residentialCharge:shown('residentialCharge'),commercialCharge:shown('commercialCharge'),
      meterId:text(data.meterId) || text(data.mainMeterRef),readingStartId:text(data.readingStartId),readingEndId:text(data.readingEndId),
      calculationStatus,calculationReason,
      units:exposeAmounts && record.typeId === CHARGE_PERIOD_TYPE ? units.map(unit=>({...unit,entrance:entranceNumber(unit.id,unit.number)})) : [],
      resourceKind:resourceKind(text(data.resource)||text(data.rateServiceSnapshot)),
      commonUnits:[] as {id: string;number: number;area: number;allocated: number;entrance?: number}[],
      commonAllocationMonth:'',
      commonAllocationCharge:null as number|null,
      commonAllocationArea:null as number|null,
      commonAllocationStatus:null as CalculationStatus|null,
      commonAllocationReason:'',
      paymentIds:payments,documentIds:linked.map(doc=>doc.id),
    };
  });
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const resource = row.kind === 'common-resource' && row.periodStage && resourceKind(row.service);
    if (!resource) continue;
    const key = row.periodFrom.slice(0,7) + '|' + resource;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key,[row]);
  }
  for (const group of groups.values()) {
    group.sort((left,right)=>left.periodFrom.localeCompare(right.periodFrom) || byStableId(left,right));
    const first = group[0], last = group.at(-1)!;
    const month = first.periodFrom.slice(0,7);
    const basis = bases.get(first.id) || [];
    last.commonAllocationMonth = month;
    last.commonAllocationStatus = 'diagnostic';
    if (!basis.length || group.some(row=>row.calculationStatus !== 'calculated' && row.calculationStatus !== 'stale' || row.residentialCharge === null)) {
      last.commonAllocationStatus = group.some(row=>row.calculationStatus === 'blocked') ? 'blocked' : 'diagnostic';
      last.commonAllocationReason = 'Разбивка по помещениям появится после сверки всех сегментов и подтверждения площади.';
      continue;
    }
    const monthStart = month + '-01';
    const nextMonth = new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),1)).toISOString().slice(0,10);
    if (first.periodFrom !== monthStart || (last.periodStage === closed && tomorrow(last.through) !== nextMonth) ||
      group.some((row,index)=>index>0 && tomorrow(group[index-1].through) !== row.periodFrom)) {
      last.commonAllocationReason = 'Сегменты месяца не образуют непрерывный расчётный диапазон.';
      continue;
    }
    if (group.some(row => {
      const candidate = bases.get(row.id);
      return !candidate || candidate.length !== basis.length ||
        candidate.some((unit,index)=>unit.id !== basis[index].id || unit.number !== basis[index].number || unit.area !== basis[index].area);
    })) {
      last.commonAllocationReason = 'Сегменты месяца сохранены с разными реестрами жилых площадей.';
      continue;
    }
    const total = group.reduce((sum,row)=>sum+fixed(row.residentialCharge,100,'Подтверждённая доля жилых помещений'),zero);
    const areas = basis.map(unit=>fixed(unit.area,1000000,'Площадь помещения'));
    const totalArea = areas.reduce((sum,area)=>sum+area,zero);
    const parts = basis.map((unit,index) => {
      const weighted = total * areas[index];
      return {id:unit.id,number:unit.number,area:unit.area,allocated:weighted/totalArea,remainder:weighted%totalArea};
    });
    let extra = total - parts.reduce((sum,part)=>sum+part.allocated,zero);
    const order = [...parts].sort((left,right) => left.remainder === right.remainder
      ? byStableId(left,right) : left.remainder > right.remainder ? -1 : 1);
    for (const part of order) {
      if (!extra) break;
      part.allocated++;
      extra--;
    }
    last.commonUnits = parts.map(({id,number,area,allocated})=>({id,number,area,allocated:decimal(allocated,100),entrance:entranceNumber(id,number)}));
    last.commonAllocationCharge = decimal(total,100);
    last.commonAllocationArea = decimal(totalArea,1000000);
    last.commonAllocationStatus = group.some(row=>row.calculationStatus === 'stale') ? 'stale' : 'calculated';
    last.commonAllocationReason = 'Распределение доли жилых помещений по сохранённому реестру площадей. Отдельные платежи не создаются.';
  }
  return rows;
}
