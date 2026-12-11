import type { Entity, WorkspaceState } from './contracts.ts';

export type HouseAttentionBucket = 'overdue' | 'today' | 'upcoming';
export type HouseAttentionCategory = 'work' | 'verification' | 'inspection' | 'service' | 'contract' | 'document' | 'safety' | 'environment' | 'defect';
export interface HouseAttentionItem {
  id: string;
  kind: 'record' | 'work' | 'document';
  entityId: string;
  entityName: string;
  recordId?: string;
  workId?: string;
  documentId?: string;
  fieldKey?: string;
  title: string;
  detail: string;
  category: HouseAttentionCategory;
  dueDate: string;
  daysRemaining: number;
  bucket: HouseAttentionBucket;
  shared: boolean;
}
export interface HouseAttentionSummary {
  today: string;
  horizonDays: number;
  items: HouseAttentionItem[];
  counts: Record<HouseAttentionBucket, number>;
  /** Number of active, dated obligations, including those beyond the displayed horizon. */
  scheduledCount: number;
}
export interface HouseAttentionOptions { now?: Date | string; horizonDays?: number }

export const houseAttentionCategoryLabels: Record<HouseAttentionCategory, string> = {
  work: 'Работа', verification: 'Поверка', inspection: 'Осмотр', service: 'Обслуживание',
  contract: 'Договор', document: 'Документ', safety: 'Безопасность', environment: 'Условия среды', defect: 'Обращение',
};
export const houseAttentionBucketLabels: Record<HouseAttentionBucket, string> = {
  overdue: 'Срок прошёл', today: 'Сегодня', upcoming: 'Ближайшие 30 дней',
};

const DAY_MS = 86_400_000;
const AKTAU_OFFSET_MS = 5 * 60 * 60 * 1000;
const HOUSE_TYPES = new Set(['building', 'geo_building']);
const SHARED_TYPES = new Set(['network', 'equipment', 'meter', 'lift', 'hop_network_asset', 'hop_meter_point', 'hop_lift_asset']);
const SHARED_RELATIONS = new Set(['supplies', 'measures', 'serves']);
type DeadlineField = { key: string; category: HouseAttentionCategory; label: string };
const DEADLINE_FIELDS: Record<string, readonly DeadlineField[]> = {
  // The original meter field means NEXT verification; the passport profile's
  // verificationDate means LAST verification and must never be used here.
  meter: [{ key: 'verificationDate', category: 'verification', label: 'Следующая поверка' }],
  hop_meter_point: [{ key: 'nextVerification', category: 'verification', label: 'Следующая поверка' }],
  lift: [{ key: 'nextInspection', category: 'inspection', label: 'Следующий осмотр' }],
  hop_lift_asset: [{ key: 'nextInspection', category: 'inspection', label: 'Следующее освидетельствование' }],
  hop_roof_asset: [{ key: 'nextInspection', category: 'inspection', label: 'Следующий осмотр кровли' }],
  hop_structure_asset: [{ key: 'nextInspection', category: 'inspection', label: 'Следующее обследование' }],
  equipment: [{ key: 'serviceDate', category: 'service', label: 'Следующее обслуживание' }],
  hop_service_plan: [{ key: 'nextService', category: 'service', label: 'Следующее выполнение услуги' }],
  hop_maintenance_plan: [{ key: 'nextDue', category: 'service', label: 'Следующее выполнение по графику' }],
  hop_contract: [{ key: 'validTo', category: 'contract', label: 'Окончание срока договора' }],
  hop_safety_system: [{ key: 'nextTest', category: 'safety', label: 'Следующая проверка' }],
  hop_environment_control: [{ key: 'nextReview', category: 'environment', label: 'Следующая проверка' }],
  hop_defect: [{ key: 'targetDate', category: 'defect', label: 'Срок по принятому заданию' }],
};

export function getHouseAttentionDeadlineFields(typeId: string): readonly DeadlineField[] {
  return DEADLINE_FIELDS[typeId] || [];
}

/** Rejects partial dates, rollover dates and arbitrary text instead of guessing. */
export function houseAttentionDate(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const milliseconds = Date.parse(value + 'T00:00:00.000Z');
  return Number.isFinite(milliseconds) && new Date(milliseconds).toISOString().slice(0, 10) === value ? value : null;
}

/** Aktau calendar day (+05:00), independent of the executor/browser's timezone. */
export function getAktauCalendarDate(now: Date | string = new Date()): string {
  if (typeof now === 'string' && houseAttentionDate(now)) return now;
  if (typeof now === 'string' && !/(?:Z|[+-]\d{2}:\d{2})$/i.test(now)) throw new RangeError('Use a calendar date or a timestamp with a timezone.');
  const milliseconds = now instanceof Date ? now.getTime() : Date.parse(now);
  if (!Number.isFinite(milliseconds)) throw new RangeError('Invalid current date.');
  return new Date(milliseconds + AKTAU_OFFSET_MS).toISOString().slice(0, 10);
}

const dayIndex = (value: string) => Date.parse(value + 'T00:00:00.000Z') / DAY_MS;
const hasVoid = (value: object): boolean => 'voidedAt' in value && typeof value.voidedAt === 'string' && value.voidedAt.trim().length > 0;

function scopedEntities(state: WorkspaceState, houseId: string, today: string): { owned: Set<string>; shared: Set<string>; byId: Map<string, Entity> } {
  const byId = new Map(state.entities.map(entity => [entity.id, entity]));
  const house = byId.get(houseId), owned = new Set<string>(), shared = new Set<string>();
  if (!house || !HOUSE_TYPES.has(house.typeId) || house.status === 'archived') return { owned, shared, byId };
  const children = new Map<string, Entity[]>();
  for (const entity of state.entities) if (entity.parentId) {
    const siblings = children.get(entity.parentId) || [];
    siblings.push(entity); children.set(entity.parentId, siblings);
  }
  const queue = [houseId];
  for (let index = 0; index < queue.length; index++) {
    const id = queue[index];
    if (owned.has(id)) continue;
    owned.add(id);
    for (const child of children.get(id) || []) {
      // A second house is a separate scope, even if a malformed hierarchy nests it.
      if (child.status !== 'archived' && !HOUSE_TYPES.has(child.typeId) && !owned.has(child.id)) queue.push(child.id);
    }
  }
  for (const relation of state.relations) {
    if (!SHARED_RELATIONS.has(relation.type)) continue;
    const from = relation.validFrom ? houseAttentionDate(relation.validFrom) : null;
    const to = relation.validTo ? houseAttentionDate(relation.validTo) : null;
    if ((relation.validFrom && !from) || (relation.validTo && !to) || (from && from > today) || (to && to < today)) continue;
    const candidateId = owned.has(relation.fromId) ? relation.toId : owned.has(relation.toId) ? relation.fromId : null;
    const candidate = candidateId ? byId.get(candidateId) : null;
    if (candidate && !owned.has(candidate.id) && candidate.status !== 'archived' && SHARED_TYPES.has(candidate.typeId)) shared.add(candidate.id);
  }
  return { owned, shared, byId };
}

export function getHouseAttention(state?: WorkspaceState | null, houseId?: string, options: HouseAttentionOptions = {}): HouseAttentionSummary {
  const today = getAktauCalendarDate(options.now);
  const requestedHorizon = options.horizonDays ?? 30;
  const horizonDays = Number.isFinite(requestedHorizon) ? Math.min(365, Math.max(0, Math.floor(requestedHorizon))) : 30;
  const result: HouseAttentionSummary = { today, horizonDays, items: [], counts: { overdue: 0, today: 0, upcoming: 0 }, scheduledCount: 0 };
  if (!state || !houseId) return result;
  const { owned, shared, byId } = scopedEntities(state, houseId, today);
  const candidates = new Set([...owned, ...shared]);
  const add = (item: Omit<HouseAttentionItem, 'daysRemaining' | 'bucket'>) => {
    const dueDate = houseAttentionDate(item.dueDate);
    if (!dueDate) return;
    result.scheduledCount++;
    const daysRemaining = dayIndex(dueDate) - dayIndex(today);
    if (daysRemaining > horizonDays) return;
    const bucket = daysRemaining < 0 ? 'overdue' : daysRemaining === 0 ? 'today' : 'upcoming';
    result.items.push({ ...item, dueDate, daysRemaining, bucket });
    result.counts[bucket]++;
  };
  for (const id of candidates) {
    const entity = byId.get(id)!;
    if (hasVoid(entity.data)) continue;
    if (entity.typeId === 'hop_defect' && (houseAttentionDate(entity.data.closedAt) || ['Закрыто по акту', 'Не подтверждено по акту'].includes(String(entity.data.caseStatus)))) continue;
    for (const field of getHouseAttentionDeadlineFields(entity.typeId)) {
      const dueDate = houseAttentionDate(entity.data[field.key]);
      if (dueDate) add({ id: `record:${id}:${field.key}`, kind: 'record', recordId: id, entityId: id, entityName: entity.name, fieldKey: field.key, title: entity.name, detail: field.label, category: field.category, dueDate, shared: shared.has(id) });
    }
  }
  for (const work of state.works) {
    if (!candidates.has(work.entityId) || work.status === 'completed' || work.acceptedAt || hasVoid(work)) continue;
    const entity = byId.get(work.entityId)!;
    add({ id: `work:${work.id}`, kind: 'work', workId: work.id, entityId: entity.id, entityName: entity.name, title: work.title, detail: work.status === 'acceptance' ? 'Ожидает приёмки' : work.status === 'in_progress' ? 'В работе' : 'Запланировано', category: 'work', dueDate: work.dueDate, shared: shared.has(entity.id) });
  }
  for (const document of state.documents) {
    // House documents stay within their own hierarchy; no documents or financial
    // history from a linked building/common supply asset are pulled into this list.
    if (!owned.has(document.entityId) || !document.validUntil || hasVoid(document)) continue;
    const entity = byId.get(document.entityId)!;
    add({ id: `document:${document.id}`, kind: 'document', documentId: document.id, entityId: entity.id, entityName: entity.name, title: document.title, detail: 'Окончание срока документа', category: 'document', dueDate: document.validUntil, shared: false });
  }
  result.items.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.title.localeCompare(b.title, 'ru') || a.id.localeCompare(b.id));
  return result;
}
