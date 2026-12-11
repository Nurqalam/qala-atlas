'use client';
import type { WorkspaceState } from '@/lib/contracts';
import './caspian-cases.css';

export interface CaseReference { id: string; targetId: string; title: string; context?: string }

/** Navigation is resolved from the accepted projection, never from fixture metadata. */
export function caspianCaseReferences(state: WorkspaceState): CaseReference[] {
  const entity = (id: string) => state.entities.find(value => value.id === id);
  const named = (values: Array<{id: string; title: string}> = []) => values.map(value => ({id: value.id, targetId: value.id, title: value.title}));
  const workStatus = {planned: 'запланирована', in_progress: 'выполняется', acceptance: 'ожидает приёмки', completed: 'завершена'};
  const reportStatus = {draft: 'черновик', submitted: 'передан на проверку', returned: 'возвращён', accepted: 'принят'};
  const day = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) ? value.split('-').reverse().join('.') : value;
  const references: CaseReference[] = [
    ...state.entities.map(value => ({id: value.id, targetId: value.id, title: value.name})),
    ...named(state.works), ...named(state.documents), ...named(state.requests),
    ...(state.mandates ?? []).map(value => ({id: value.id, targetId: value.id, title: 'Основание полномочий · ' + (entity(value.entityId)?.name || 'доступный объект')})),
    ...named(state.recurringPlans),
    ...(state.workReports ?? []).flatMap(value => {
      const work = state.works.find(work => work.id === value.workId);
      return work ? [{id: value.id, targetId: value.id, title: 'Отчёт · ' + work.title + ' · ' + reportStatus[value.status], context: 'Открыть дело работы и её отчёты'}] : [];
    }),
    ...(state.dataReviews ?? []).map(value => ({id: value.id, targetId: value.id, title: 'Проверка данных · ' + (entity(value.entityId)?.name || 'доступный объект') + ' · ' + day(value.checkedOn)})),
    ...named(state.cityIncidents), ...named(state.caseNavigationReferences), ...named(state.governanceMeetings), ...named(state.governanceInstructions), ...named(state.publications),
    ...(state.bankStatements ?? []).map(value => ({id: value.id, targetId: value.id, title: 'Выписка · ' + value.accountLabel + ' · ' + day(value.periodFrom) + ' — ' + day(value.periodTo)})),
    ...named(state.ledger),
    ...(state.regulatoryCases ?? []).map(value => ({id: value.id, targetId: value.id, title: 'Обязательство · ' + value.rule.title + ' · ' + value.period})),
    ...(state.readings ?? []).flatMap(value => {
      const meter = entity(value.meterId);
      return meter ? [{id: value.id, targetId: meter.id, title: 'Показание ' + day(value.date) + ' · ' + value.value.toLocaleString('ru-RU') + ' ' + String(meter.data.unit || '') + (value.voidedAt ? ' · отменено' : ''), context: 'Учёт прибора: ' + meter.name + '. Откроется прибор и его журнал; отдельное показание не выделяется.'}] : [];
    }),
  ];
  // The workspace deliberately omits plan history/snapshots. An authorized work's
  // retained recurrence is sufficient for its immutable occurrence identity.
  for (const work of state.works) if (work.recurrence) {
    references.push({id: 'occ:' + work.recurrence.planId + ':' + work.recurrence.date, targetId: work.id, title: 'Повторение ' + day(work.recurrence.date) + ' · ' + workStatus[work.status], context: 'Открыть связанную работу: ' + work.title + '. План и календарь доступны из дела работы.'});
  }
  return references;
}

/** Only the current server projection is used; fixture names are never bundled. */
export default function CaspianCasePanel({ state, recordId, onOpenRecord }: { state: WorkspaceState; recordId: string; onOpenRecord: (id: string) => void }) {
  const cases = state.entities.filter(entity => (entity.parentId === recordId || entity.id === recordId) && typeof entity.data.caseKey === 'string');
  if (!cases.length) return null;
  const references = caspianCaseReferences(state);
  return <section className="caspian-cases" aria-label="Связанные учебные кейсы"><h3>Связанные истории объекта</h3><p>Учебные данные. Откройте связанные записи, чтобы продолжить работу.</p>{cases.map(item => {
    let ids: string[] = []; try { const value: unknown = JSON.parse(String(item.data.caseRecordIds ?? '[]')); if (Array.isArray(value)) ids = value.filter((id): id is string => typeof id === 'string'); } catch { /* malformed input never becomes a link */ }
    const links = references.filter(value => ids.includes(value.id));
    return <article key={item.id}><button className="text-button" onClick={() => onOpenRecord(item.id)}><strong>{item.name}</strong></button><p>{item.description}</p><div>{links.map(value => <button className="button secondary small" key={value.id} title={value.context} onClick={() => onOpenRecord(value.targetId)}>{value.context ? <>{value.title}<small>{value.context}</small></> : value.title}</button>)}</div></article>;
  })}</section>;
}
