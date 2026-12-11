import { getAktauCalendarDate, houseAttentionDate } from './house-attention.ts';
import type { RegulatoryCase, RegulatoryNotice, RegulatoryRuleSnapshot } from './regulatory-contracts.ts';

/** A control date is not a legal conclusion about timeliness or an automatic holiday extension. */
export function reportingControlDate(calculation: RegulatoryRuleSnapshot['calculation'], period: string, minimumPeriod?: string): string | null {
  if (minimumPeriod && period < minimumPeriod) return null;
  if (calculation === 'monthly-report') {
    if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(period)) return null;
    const [year, month] = period.split('-').map(Number);
    return new Date(Date.UTC(year, month, 20)).toISOString().slice(0, 10);
  }
  if (calculation === 'annual-report') {
    if (!/^20\d{2}$/.test(period)) return null;
    return String(Number(period) + 1) + '-04-01';
  }
  return null;
}

export function periodHasEnded(record: Pick<RegulatoryCase, 'rule' | 'period'>, now: Date | string): boolean {
  const today = getAktauCalendarDate(now);
  if (record.rule.calculation === 'monthly-report') return /^20\d{2}-(0[1-9]|1[0-2])$/.test(record.period) && record.period < today.slice(0, 7);
  if (record.rule.calculation === 'annual-report') return /^20\d{2}$/.test(record.period) && record.period < today.slice(0, 4);
  return true;
}

/** Receipts do not erase dates. Only explicit terminal internal decisions remove the case from the active queue. */
export function regulatoryNotices(records: readonly RegulatoryCase[], now: Date | string): RegulatoryNotice[] {
  const today = Date.parse(getAktauCalendarDate(now) + 'T00:00:00.000Z');
  return records.filter(record => !['closed', 'not_applicable'].includes(record.status)).flatMap(record => {
    const dates: Array<{ kind: 'control' | 'internal'; date: string | null }> = [{ kind: 'control', date: record.dueDate }];
    if (record.internalDueDate && record.internalDueDate !== record.dueDate) dates.push({ kind: 'internal', date: record.internalDueDate });
    return dates.flatMap(({ kind, date }) => {
      const parsed = houseAttentionDate(date);
      if (!parsed) return [];
      const daysRemaining = (Date.parse(parsed + 'T00:00:00.000Z') - today) / 86_400_000;
      if (daysRemaining > record.remindDays) return [];
      return [{ id: `regulatory:${record.id}:${kind}:${parsed}`, caseId: record.id, entityId: record.entityId, title: record.title,
        dueDate: parsed, kind, severity: daysRemaining < 0 ? 'danger' as const : 'warning' as const, daysRemaining }];
    });
  }).sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.title.localeCompare(b.title, 'ru') || a.id.localeCompare(b.id));
}
