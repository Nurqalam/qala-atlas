import type { SectionKey, WorkspaceState } from './contracts.ts';
import { financialSummary } from './domain.ts';

export type QualityCategory = 'deadlines' | 'completeness' | 'sources' | 'condition' | 'finance' | 'integrity';
export type QualitySeverity = 'critical' | 'warning' | 'info';
export interface QualityIssue {
  id: string; entityId: string; title: string; detail: string;
  category: QualityCategory; severity: QualitySeverity; dueDate?: string; canPlan?: boolean;
}
export interface QualityReport {
  asOf: string; horizonDays: number; checkedObjects: number; issues: QualityIssue[];
  counts: Record<QualityCategory, number>; critical: number; warning: number; info: number;
}
export type QualityAccess = (entityId: string, section: SectionKey) => boolean;
const isDate = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
const empty = (value: unknown) => value === undefined || value === null || (typeof value === 'string' && !value.trim());
const criticalFields: Record<string, string[]> = {
  building: ['year', 'floors', 'area'], lift: ['model', 'serial', 'nextInspection'],
  meter: ['serial', 'unit', 'verificationDate'], network: ['resource', 'length', 'boundary'],
};

/** All rules use recorded dates. No inspection interval is inferred from legislation. */
export function qualityIssues(state: WorkspaceState, asOf = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Oral', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()), canInspect: QualityAccess = () => true): QualityReport {
  if (!isDate(asOf)) throw new Error('Дата проверки должна иметь формат ГГГГ-ММ-ДД и существовать.');
  const horizonDays = 30;
  const horizon = new Date(new Date(asOf + 'T00:00:00Z').getTime() + horizonDays * 86_400_000).toISOString().slice(0, 10);
  const issues: QualityIssue[] = [];
  const existing = new Set(state.entities.map(entity => entity.id));
  const active = state.entities.filter(entity => entity.status !== 'archived');
  const add = (issue: QualityIssue) => issues.push(issue);

  for (const entity of active) {
    const definition = state.types.find(type => type.id === entity.typeId);
    if (canInspect(entity.id, 'overview')) {
      if (!entity.verified) add({ id: `source:${entity.id}`, entityId: entity.id, category: 'sources', severity: 'info', title: 'Сведения не подтверждены', detail: entity.source ? `Источник указан: ${entity.source}` : 'Источник сведений отсутствует. Проверка достоверности пока не выполнена.' });
      if (['building', 'business', 'facility'].includes(entity.typeId) && !entity.address.trim()) add({ id: `address:${entity.id}`, entityId: entity.id, category: 'completeness', severity: 'warning', title: 'Не заполнен адрес', detail: 'Добавьте адрес для поиска и сопоставления с городским реестром.' });
    }
    if (canInspect(entity.id, 'technical')) {
      if (!definition) add({ id: `type:${entity.id}`, entityId: entity.id, category: 'integrity', severity: 'critical', title: 'Не найден тип объекта', detail: `Определение «${entity.typeId}» отсутствует. Проверьте конструктор.` });
      if (entity.parentId && !existing.has(entity.parentId) && canInspect(entity.parentId, 'technical')) add({ id: `parent:${entity.id}`, entityId: entity.id, category: 'integrity', severity: 'critical', title: 'Родительский объект недоступен', detail: 'Проверьте иерархию и область предоставленных сведений.' });
    }
    if (definition) {
      const required = new Set([...(criticalFields[entity.typeId] ?? []), ...definition.fields.filter(field => field.required).map(field => field.key)]);
      const missing = definition.fields.filter(field => required.has(field.key) && canInspect(entity.id, field.section) && empty(entity.data[field.key]));
      if (missing.length) add({ id: `fields:${entity.id}`, entityId: entity.id, category: 'completeness', severity: 'warning', title: 'Паспорт требует заполнения', detail: `Отсутствуют: ${missing.map(field => field.label).join(', ')}.` });
    }
    if (canInspect(entity.id, 'condition')) {
      if (entity.status === 'attention') add({ id: `condition:${entity.id}`, entityId: entity.id, category: 'condition', severity: 'warning', title: 'Объект требует внимания', detail: typeof entity.data.condition === 'string' ? entity.data.condition : 'В паспорте установлен статус «Требует внимания».', canPlan: true });
      const dateKey = entity.typeId === 'meter' ? 'verificationDate' : entity.typeId === 'lift' ? 'nextInspection' : null;
      if (dateKey) {
        const dueDate = entity.data[dateKey];
        if (isDate(dueDate) && dueDate <= horizon) {
          const overdue = dueDate < asOf;
          const title = entity.typeId === 'meter' ? overdue ? 'Срок поверки прошёл' : 'Приближается поверка' : overdue ? 'Срок осмотра прошёл' : 'Приближается осмотр';
          add({ id: `inspection:${entity.id}`, entityId: entity.id, category: 'deadlines', severity: overdue ? 'critical' : 'warning', title, detail: `Дата из паспорта: ${dueDate}. Проверьте выполнение и прикрепите подтверждающий документ.`, dueDate, canPlan: true });
        }
      }
    }
    if (entity.typeId === 'building' && canInspect(entity.id, 'finance')) {
      const summary = financialSummary(state, entity.id);
      if (summary.asOf && (summary.current < 0 || summary.savings < 0)) add({ id: `finance:${entity.id}`, entityId: entity.id, category: 'finance', severity: 'warning', title: 'Отрицательный расчётный остаток', detail: 'Внесённые финансовые записи дают отрицательный остаток одного из фондов. Проверьте входящие остатки, поступления и расходы; это не подтверждение банковского баланса.' });
    }
  }
  for (const work of state.works) {
    if (work.status === 'completed' || !existing.has(work.entityId) || !canInspect(work.entityId, 'works') || !isDate(work.dueDate) || work.dueDate > horizon) continue;
    const overdue = work.dueDate < asOf;
    add({ id: `work:${work.id}`, entityId: work.entityId, category: 'deadlines', severity: overdue ? 'critical' : 'info', title: overdue ? 'Просрочена работа' : 'Работа в ближайшие 30 дней', detail: work.title, dueDate: work.dueDate });
  }
  for (const document of state.documents) {
    if (!existing.has(document.entityId) || !canInspect(document.entityId, 'documents') || !isDate(document.validUntil) || document.validUntil > horizon) continue;
    const overdue = document.validUntil < asOf;
    add({ id: `document:${document.id}`, entityId: document.entityId, category: 'deadlines', severity: overdue ? 'critical' : 'warning', title: overdue ? 'Истёк срок документа' : 'Истекает срок документа', detail: document.title, dueDate: document.validUntil });
  }
  const severityOrder = { critical: 0, warning: 1, info: 2 };
  issues.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity] || (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || a.title.localeCompare(b.title, 'ru'));
  const counts: QualityReport['counts'] = { deadlines: 0, completeness: 0, sources: 0, condition: 0, finance: 0, integrity: 0 };
  for (const issue of issues) counts[issue.category]++;
  return { asOf, horizonDays, checkedObjects: active.length, issues, counts, critical: issues.filter(issue => issue.severity === 'critical').length, warning: issues.filter(issue => issue.severity === 'warning').length, info: issues.filter(issue => issue.severity === 'info').length };
}
