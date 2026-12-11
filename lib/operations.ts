import type {
  AuditEntry, Entity, LedgerEntry, MeterReading, Mutation, OperationsMutation,
  Tariff, WorkspaceState,
} from './contracts.ts';
import { isWithinHouseScope } from './house-scope.ts';

/** Compatible with the domain/API error contract without importing domain.ts. */
export class OperationsError extends Error {
  code: 'VALIDATION' | 'NOT_FOUND' | 'CONFLICT';
  constructor(message: string, code: OperationsError['code'] = 'VALIDATION') {
    super(message); this.name = 'OperationsError'; this.code = code;
  }
}
const fail = (message: string, code: OperationsError['code'] = 'VALIDATION'): never => { throw new OperationsError(message, code); };
const actions = new Set(['tariff.create', 'tariff.update', 'reading.create', 'reading.void', 'ledger.create', 'ledger.void']);
const forbiddenKeys = new Set(['__proto__', 'prototype', 'constructor']);
const tariffKeys = ['entityId', 'providerId', 'service', 'rate', 'unit', 'validFrom', 'validTo', 'category', 'basis'];

function record(value: unknown, label: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label}: ожидается объект.`);
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) fail(`${label}: некорректный объект.`);
  for (const key of Object.keys(value as Record<string, unknown>)) if (forbiddenKeys.has(key)) fail(`${label}: недопустимое имя поля.`);
}
function keys(value: Record<string, unknown>, allowed: string[], label: string) {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(`${label}: неизвестное поле «${key}».`);
}
function text(value: unknown, label: string, maximum = 1000): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum || /\u0000/.test(value)) fail(`${label}: укажите текст до ${maximum} символов.`);
}
function number(value: unknown, label: string, minimum = 0, maximum = 1e12): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) fail(`${label}: укажите число от ${minimum} до ${maximum}.`);
}
function date(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(`${label}: требуется дата ГГГГ-ММ-ДД.`);
  const parsed = new Date(`${value as string}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) fail(`${label}: дата не существует.`);
}
function entity(state: WorkspaceState, id: unknown): Entity {
  text(id, 'Объект', 180);
  return state.entities.find(e => e.id === id) ?? fail('Объект не найден.', 'NOT_FOUND');
}
function meter(state: WorkspaceState, id: unknown): Entity {
  const e = entity(state, id);
  if (e.typeId !== 'meter') fail('Показание можно добавить только к прибору учёта.');
  return e;
}
function expectedVersion(actual: number | undefined, requested: unknown) {
  if (!Number.isSafeInteger(requested) || (requested as number) < 1) fail('Укажите положительную целую версию записи.');
  if ((actual ?? 1) !== requested) fail('Запись уже изменена. Обновите данные перед сохранением.', 'CONFLICT');
}
function inSubtree(state: WorkspaceState, child: string, parent: string) {
  return isWithinHouseScope(state, child, parent);
}
function normalized(value: string) { return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('ru'); }
function validateTariff(state: WorkspaceState, tariff: Tariff, excluding?: string) {
  entity(state, tariff.entityId);
  if (entity(state, tariff.providerId).typeId !== 'organization') fail('Поставщиком должна быть организация.');
  text(tariff.service, 'Услуга', 150); text(tariff.unit, 'Единица расчёта', 60);
  text(tariff.category, 'Категория', 150); text(tariff.basis, 'Основание тарифа', 1000);
  number(tariff.rate, 'Ставка'); date(tariff.validFrom, 'Начало действия');
  if (tariff.validTo !== null) date(tariff.validTo, 'Окончание действия');
  if (tariff.validTo && tariff.validTo < tariff.validFrom) fail('Окончание действия тарифа раньше начала.');
  const end = tariff.validTo ?? '9999-12-31';
  const conflict = state.tariffs.find(t => t.id !== excluding && t.entityId === tariff.entityId &&
    t.providerId === tariff.providerId && normalized(t.service) === normalized(tariff.service) &&
    normalized(t.category) === normalized(tariff.category) &&
    t.validFrom <= end && (t.validTo ?? '9999-12-31') >= tariff.validFrom);
  if (conflict) fail('Период пересекается с тарифом той же услуги, категории и поставщика. Сначала завершите предыдущий период.');
}

function baselineFor(e: Entity): { value: number; date: string | null } | null {
  const value = e.data.initialReading;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  const candidate = e.data.initialReadingDate;
  const dateValue = typeof candidate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(candidate) &&
    Number.isFinite(Date.parse(`${candidate}T00:00:00Z`)) && new Date(`${candidate}T00:00:00Z`).toISOString().slice(0, 10) === candidate
    ? candidate : null;
  return { value, date: dateValue };
}

function validateReadingSeries(e: Entity, readings: MeterReading[]) {
  const active = readings.filter(r => r.meterId === e.id && !r.voidedAt).sort((a, b) => a.date.localeCompare(b.date));
  const baseline = baselineFor(e);
  let previousValue = baseline?.value; let previousDate = baseline?.date ?? null;
  for (const reading of active) {
    if (reading.entityId !== e.id) fail('Показание связано с другим объектом.');
    date(reading.date, 'Дата показания'); number(reading.value, 'Показание'); text(reading.source, 'Источник показания');
    if (previousDate && reading.date <= previousDate) fail('На эту дату уже есть показание либо дата не позже начального показания.');
    if (previousValue !== undefined && reading.value < previousValue) fail('Показания должны возрастать или оставаться равными. Для замены или оборота прибора нужен отдельный подтверждённый сценарий.');
    previousValue = reading.value; previousDate = reading.date;
  }
}

export interface ReadingHistoryRow extends MeterReading {
  consumption: number | null;
  previousValue: number | null;
  previousDate: string | null;
  baseline: boolean;
}

function readingDifference(current: number, previous: number): number {
  // Subtract the decimal values users entered, rather than rounding the result
  // to an arbitrary fixed precision. Scientific notation remains supported.
  const parts = (value: number): { integer: bigint; scale: number } => {
    const [mantissa, exponentText = '0'] = value.toString().toLowerCase().split('e');
    const [whole, fraction = ''] = mantissa.split('.');
    const scale = fraction.length - Number(exponentText);
    const integer = BigInt(whole + fraction);
    return scale < 0 ? { integer: integer * BigInt(10) ** BigInt(-scale), scale: 0 } : { integer, scale };
  };
  const a = parts(current); const b = parts(previous); const scale = Math.max(a.scale, b.scale);
  const difference = a.integer * BigInt(10) ** BigInt(scale - a.scale) - b.integer * BigInt(10) ** BigInt(scale - b.scale);
  if (scale === 0) return Number(difference);
  const digits = difference.toString().padStart(scale + 1, '0');
  return Number(`${digits.slice(0, -scale)}.${digits.slice(-scale)}`);
}

/** Ascending chronology. Voided rows stay visible but never become a baseline. */
export function readingHistory(state: WorkspaceState, meterId: string): ReadingHistoryRow[] {
  const e = state.entities.find(item => item.id === meterId && item.typeId === 'meter');
  if (!e) return [];
  const initial = baselineFor(e);
  let previousValue = initial?.value ?? null; let previousDate = initial?.date ?? null; let fromBaseline = initial !== null;
  return (state.readings ?? []).filter(r => r.meterId === meterId && r.entityId === meterId)
    .slice().sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .map(row => {
      if (row.voidedAt) return { ...row, consumption: null, previousValue: null, previousDate: null, baseline: false };
      const validDelta = previousValue !== null && row.value >= previousValue && (!previousDate || row.date > previousDate);
      const consumption = validDelta ? readingDifference(row.value, previousValue!) : null;
      const result = { ...row, consumption, previousValue, previousDate, baseline: fromBaseline };
      previousValue = row.value; previousDate = row.date; fromBaseline = false;
      return result;
    });
}

/** Exact object only; shared-network tariffs are reached through explicit links. */
export function currentTariffs(state: WorkspaceState, entityId: string, atDate: string): Tariff[] {
  date(atDate, 'Дата отбора тарифа');
  return state.tariffs.filter(t => t.entityId === entityId && t.validFrom <= atDate && (t.validTo === null || t.validTo >= atDate))
    .slice().sort((a, b) => a.service.localeCompare(b.service, 'ru') || a.category.localeCompare(b.category, 'ru'));
}

export interface CommitmentSettlement { settledAmount: number; remainingAmount: number; paymentCount: number }

export function getCommitmentSettlements(state: Pick<WorkspaceState, 'ledger'>): Map<string, CommitmentSettlement> {
  const commitments = new Map(state.ledger.filter(entry => entry.kind === 'commitment' && !entry.voidedAt).map(entry => [entry.id, entry]));
  const totals = new Map<string, { cents: number; count: number }>();
  for (const entry of state.ledger) {
    if (entry.kind !== 'expense' || entry.voidedAt || !entry.commitmentId) continue;
    const commitment = commitments.get(entry.commitmentId);
    if (!commitment || entry.entityId !== commitment.entityId || entry.fund !== commitment.fund || entry.workId !== commitment.workId) continue;
    const total = totals.get(commitment.id) || { cents: 0, count: 0 };
    total.cents += Math.round(entry.amount * 100); total.count++; totals.set(commitment.id, total);
  }
  return new Map([...commitments].map(([id, commitment]) => {
    const total = totals.get(id) || { cents: 0, count: 0 };
    return [id, { settledAmount: total.cents / 100, remainingAmount: Math.max(0, Math.round(commitment.amount * 100) - total.cents) / 100, paymentCount: total.count }];
  }));
}

/** Only an explicit commitmentId settles an obligation; matching work names or IDs do not. */
export function getCommitmentSettlement(state: Pick<WorkspaceState, 'ledger'>, commitmentId: string): CommitmentSettlement | null {
  return getCommitmentSettlements(state).get(commitmentId) || null;
}

/** An entity move or type/baseline edit must not strand accepted operational records. */
export function entityOperationsError(previous: WorkspaceState, candidate: WorkspaceState, entityId: string): string | null {
  const before = previous.entities.find(entity => entity.id === entityId);
  const after = candidate.entities.find(entity => entity.id === entityId);
  if (!before || !after) return 'Объект не найден.';
  const readings = candidate.readings?.filter(reading => reading.meterId === entityId) || [];
  if (readings.length && (before.typeId !== after.typeId || before.data.initialReading !== after.data.initialReading || before.data.initialReadingDate !== after.data.initialReadingDate)) {
    if (after.typeId !== 'meter') return 'Нельзя менять тип прибора с сохранённой историей показаний.';
    try { validateReadingSeries(after, readings); } catch (error) { return error instanceof Error ? error.message : 'Изменение нарушает историю показаний.'; }
  }
  if (before.parentId !== after.parentId || before.typeId !== after.typeId) {
    if (before.typeId !== after.typeId && after.typeId !== 'organization' && candidate.tariffs.some(tariff => tariff.providerId === entityId)) return 'Нельзя менять тип поставщика с зарегистрированными тарифами.';
    for (const entry of candidate.ledger) {
      if (!entry.workId) continue;
      const work = candidate.works.find(work => work.id === entry.workId);
      const wasValid = work && inSubtree(previous, work.entityId, entry.entityId);
      if (wasValid && !inSubtree(candidate, work!.entityId, entry.entityId)) return 'Перемещение разорвёт связь финансовой записи с работой. Сначала проверьте связанные операции.';
    }
  }
  return null;
}

function provisionedOperationId(state: WorkspaceState, target: Entity, actorOwnsWorkspace: boolean, value: unknown, kind: 'TARIFF' | 'LEDGER', ids: { id: string }[]) {
  if (value === undefined) return undefined;
  const prefix = 'CS29-R10-' + kind + '-';
  if (!actorOwnsWorkspace || state.mode !== 'demo' || target.data.geo_dataset_kind !== 'training' || target.visibility === 'public'
    || typeof value !== 'string' || !value.startsWith(prefix) || !/^CS29-[A-Z0-9]+(?:-[A-Z0-9]+)*$/u.test(value) || value.length > 96) {
    return fail('Закреплённый идентификатор операции доступен владельцу учебного района.');
  }
  if (ids.some(record => record.id === value)) return fail('Закреплённый идентификатор уже занят.', 'CONFLICT');
  return value;
}
export function applyOperationsMutation(state: WorkspaceState, mutation: Mutation, actor: string, now = new Date().toISOString(), isOwner = false): WorkspaceState | undefined {
  if (!mutation || !actions.has(mutation.action)) return undefined;
  record(mutation, 'Изменение'); text(actor, 'Автор', 180);
  if (!Number.isFinite(Date.parse(now))) fail('Некорректное время изменения.');
  const m = mutation as OperationsMutation;
  const next = structuredClone(state);
  let objectId: string; let previous: unknown; let current: unknown; let description: string;
  const id = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;

  switch (m.action) {
    case 'tariff.create': {
      keys(m, ['action', 'tariff', 'provisionedId'], 'Изменение'); record(m.tariff, 'Тариф'); keys(m.tariff, tariffKeys, 'Тариф');
      const tariff: Tariff = { ...m.tariff, id: provisionedOperationId(state, entity(state, m.tariff.entityId), isOwner, m.provisionedId, 'TARIFF', state.tariffs) ?? id('tariff'), demo: false, version: 1, updatedAt: now };
      validateTariff(state, tariff);
      next.tariffs.push(tariff); objectId = tariff.entityId; current = tariff; description = `Добавлен тариф «${tariff.service}».`;
      break;
    }
    case 'tariff.update': {
      keys(m, ['action', 'id', 'version', 'patch'], 'Изменение'); text(m.id, 'Тариф', 180);
      const old = state.tariffs.find(t => t.id === m.id) ?? fail('Тариф не найден.', 'NOT_FOUND');
      expectedVersion(old.version, m.version); record(m.patch, 'Изменения тарифа'); keys(m.patch, tariffKeys, 'Изменения тарифа');
      if (!Object.keys(m.patch).length) fail('Нет изменений для сохранения.');
      const tariff: Tariff = { ...old, ...m.patch, id: old.id, demo: false, version: (old.version ?? 1) + 1, updatedAt: now };
      validateTariff(state, tariff, old.id);
      next.tariffs[next.tariffs.findIndex(t => t.id === old.id)] = tariff;
      objectId = tariff.entityId; previous = old; current = tariff; description = `Обновлён тариф «${tariff.service}».`;
      break;
    }
    case 'reading.create': {
      keys(m, ['action', 'reading', 'provisionedId'], 'Изменение'); record(m.reading, 'Показание'); keys(m.reading, ['meterId', 'date', 'value', 'source'], 'Показание');
      const e = meter(state, m.reading.meterId);
      date(m.reading.date, 'Дата показания'); number(m.reading.value, 'Показание'); text(m.reading.source, 'Источник показания');
      const reservedId = m.provisionedId;
      if (reservedId !== undefined) {
        if (!isOwner || state.mode !== 'demo' || e.data.geo_dataset_kind !== 'training' || e.visibility === 'public'
          || typeof reservedId !== 'string' || !/^CS29-(?:R10-)?READING-[A-Z0-9]+(?:-[A-Z0-9]+)*$/u.test(reservedId) || reservedId.length > 96) {
          fail('Закреплённый идентификатор показания доступен владельцу учебного района.');
        }
        if (state.readings?.some(reading => reading.id === reservedId)) fail('Закреплённый идентификатор показания уже занят.', 'CONFLICT');
      }
      const reading: MeterReading = { ...m.reading, id: reservedId ?? id('reading'), entityId: e.id, createdAt: now, version: 1, voidedAt: null, voidReason: null };
      next.readings = [...(next.readings ?? []), reading]; validateReadingSeries(e, next.readings);
      objectId = e.id; current = reading; description = `Записано показание прибора «${e.name}» за ${reading.date}.`;
      break;
    }
    case 'reading.void': {
      keys(m, ['action', 'id', 'version', 'reason'], 'Изменение'); text(m.id, 'Показание', 180); text(m.reason, 'Причина аннулирования');
      const old = (state.readings ?? []).find(r => r.id === m.id) ?? fail('Показание не найдено.', 'NOT_FOUND');
      expectedVersion(old.version, m.version);
      if (old.voidedAt) fail('Показание уже аннулировано.', 'CONFLICT');
      const e = meter(state, old.meterId);
      const reading = { ...old, version: old.version + 1, voidedAt: now, voidReason: m.reason.trim() };
      next.readings = (next.readings ?? []).map(r => r.id === old.id ? reading : r);
      validateReadingSeries(e, next.readings);
      objectId = e.id; previous = old; current = reading; description = `Аннулировано показание «${e.name}»: ${m.reason.trim()}`;
      break;
    }
    case 'ledger.create': {
      keys(m, ['action', 'entry', 'provisionedId'], 'Изменение'); record(m.entry, 'Финансовая запись');
      keys(m.entry, ['entityId', 'fund', 'kind', 'amount', 'date', 'title', 'workId', 'source', 'commitmentId'], 'Финансовая запись');
      const input = m.entry; const e = entity(state, input.entityId);
      if (!['current', 'savings'].includes(input.fund)) fail('Выберите текущий или накопительный фонд.');
      if (!['opening', 'income', 'expense', 'commitment'].includes(input.kind)) fail('Неизвестный вид финансовой записи.');
      number(input.amount, 'Сумма', input.kind === 'opening' ? 0 : 0.01);
      if (Math.abs(input.amount * 100 - Math.round(input.amount * 100)) > 0.000001) fail('Сумма должна содержать не более двух знаков после запятой.');
      date(input.date, 'Дата операции'); text(input.title, 'Описание операции', 200); text(input.source, 'Источник финансовых сведений');
      if (input.kind === 'opening' && state.ledger.some(l => l.entityId === e.id && l.fund === input.fund && l.kind === 'opening' && !l.voidedAt)) fail('В этом фонде объекта уже есть входящий остаток. Исправление оформите аннулированием ошибочной записи.');
      let acceptedReport: {acceptedReportId:string;acceptedReportVersion:number} | undefined;
      if (input.workId !== null) {
        text(input.workId, 'Работа', 180);
        const work = state.works.find(w => w.id === input.workId) ?? fail('Работа не найдена.', 'NOT_FOUND');
        if (!inSubtree(state, work.entityId, e.id)) fail('Работа должна относиться к объекту финансовой записи или его составной части.');
        if (input.kind === 'expense' && work.serviceId) {
          const report = state.workReports?.find(item => item.id === work.acceptedReportId && item.workId === work.id && item.entityId === work.entityId && item.serviceId === work.serviceId && item.status === 'accepted');
          if (work.status !== 'completed' || !work.acceptedAt || !report) fail('Расход по услуге можно учесть после принятия отчёта о выполнении.');
          acceptedReport = {acceptedReportId:report!.id,acceptedReportVersion:report!.version};
        }
      }
      if (input.commitmentId !== undefined && input.commitmentId !== null) {
        text(input.commitmentId, 'Обязательство', 180);
        if (input.kind !== 'expense') fail('Погашение обязательства указывается только для расхода.');
        const commitment = state.ledger.find(entry => entry.id === input.commitmentId && entry.kind === 'commitment') ?? fail('Обязательство не найдено.', 'NOT_FOUND');
        if (commitment.voidedAt) fail('Нельзя погасить аннулированное обязательство.');
        if (commitment.entityId !== input.entityId || commitment.fund !== input.fund || commitment.workId !== input.workId) fail('Расход и обязательство должны относиться к одному объекту, фонду и работе.');
        if (input.date < commitment.date) fail('Дата погашения не может предшествовать дате обязательства.');
        const remaining = getCommitmentSettlement(state, commitment.id)!.remainingAmount;
        if (Math.round(input.amount * 100) > Math.round(remaining * 100)) fail('Сумма расхода превышает непогашенную часть обязательства.');
      }
      const entry: LedgerEntry = { ...input, ...acceptedReport, amount: Math.round(input.amount * 100) / 100, id: provisionedOperationId(state, e, isOwner, m.provisionedId, 'LEDGER', state.ledger) ?? id('ledger'), version: 1, voidedAt: null, voidReason: null, createdAt: now };
      next.ledger.push(entry); objectId = e.id; current = entry; description = `Добавлена финансовая запись «${entry.title}».`;
      break;
    }
    case 'ledger.void': {
      keys(m, ['action', 'id', 'version', 'reason'], 'Изменение'); text(m.id, 'Финансовая запись', 180); text(m.reason, 'Причина аннулирования');
      const old = state.ledger.find(l => l.id === m.id) ?? fail('Финансовая запись не найдена.', 'NOT_FOUND');
      expectedVersion(old.version, m.version);
      if (old.voidedAt) fail('Финансовая запись уже аннулирована.', 'CONFLICT');
      if (old.kind === 'commitment' && getCommitmentSettlement(state, old.id)!.paymentCount) fail('Сначала аннулируйте расходы, погашающие это обязательство.');
      entity(state, old.entityId);
      const entry: LedgerEntry = { ...old, version: (old.version ?? 1) + 1, voidedAt: now, voidReason: m.reason.trim() };
      next.ledger[next.ledger.findIndex(l => l.id === old.id)] = entry;
      objectId = old.entityId; previous = old; current = entry; description = `Аннулирована финансовая запись «${old.title}»: ${m.reason.trim()}`;
      break;
    }
  }
  const audit: AuditEntry = { id: id('audit'), entityId: objectId, action: m.action, actor, at: now, description,
    ...(previous === undefined ? {} : { previous: structuredClone(previous) }), ...(current === undefined ? {} : { current: structuredClone(current) }) };
  next.audit.push(audit); next.revision = state.revision + 1;
  return next;
}
