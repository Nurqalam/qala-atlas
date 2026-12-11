'use client';

import { useMemo, useState } from 'react';
import { AlertTriangle, CalendarDays, CheckCircle2, ClipboardCheck, FileSearch, Search, ShieldCheck, Wrench } from 'lucide-react';
import type { WorkspaceState } from '@/lib/contracts';
import { qualityIssues, type QualityAccess, type QualityCategory } from '@/lib/quality';
import { date, EntityIcon } from './ui-helpers';
import './import-quality.css';

interface Props { state: WorkspaceState; onSelect: (id: string) => void; onPlanWork?: (entityId: string) => void; canPlanWork?: (entityId: string) => boolean; canInspect?: QualityAccess }
const categories: Array<{ id: QualityCategory | 'all'; label: string }> = [
  { id: 'all', label: 'Все замечания' }, { id: 'deadlines', label: 'Сроки' }, { id: 'completeness', label: 'Заполнение паспортов' },
  { id: 'condition', label: 'Состояние' }, { id: 'sources', label: 'Источники' }, { id: 'finance', label: 'Финансы' }, { id: 'integrity', label: 'Целостность' },
];
const todayInKazakhstan = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Oral', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

export function QualityPanel({ state, onSelect, onPlanWork, canPlanWork, canInspect }: Props) {
  const [asOf, setAsOf] = useState(todayInKazakhstan);
  const [category, setCategory] = useState<QualityCategory | 'all'>('all');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(30);
  const report = useMemo(() => qualityIssues(state, asOf || todayInKazakhstan(), canInspect), [state, asOf, canInspect]);
  const entityMap = useMemo(() => new Map(state.entities.map(entity => [entity.id, entity])), [state.entities]);
  const query = search.trim().toLocaleLowerCase('ru-RU');
  const filtered = report.issues.filter(issue => (category === 'all' || issue.category === category) && (!query || `${issue.title} ${issue.detail} ${entityMap.get(issue.entityId)?.name ?? ''}`.toLocaleLowerCase('ru-RU').includes(query)));

  return <div className="quality-page">
    <section className="panel quality-intro"><div><span className="quality-intro-icon"><ShieldCheck size={25} /></span><div><h2>Контроль полноты и сроков</h2><p>Замечания рассчитаны по внесённым сведениям. Проверяемая дата и горизонт напоминаний указаны явно.</p></div></div><label>На дату<input aria-label="Дата проверки качества" type="date" min="1900-01-01" max="2200-12-31" value={asOf} onChange={event => { if (!event.target.value || /^\d{4}-\d{2}-\d{2}$/.test(event.target.value)) setAsOf(event.target.value); setLimit(30); }} /></label></section>
    <div className="quality-metrics">
      <article className="panel"><span><AlertTriangle size={18} />Срок уже прошёл / ошибка</span><strong>{report.critical}</strong><small>Проверить в первую очередь</small></article>
      <article className="panel"><span><ClipboardCheck size={18} />Требует внимания</span><strong>{report.warning}</strong><small>Заполнение, состояние и ближайшие сроки</small></article>
      <article className="panel"><span><FileSearch size={18} />Информационные замечания</span><strong>{report.info}</strong><small>Включая неподтверждённые источники</small></article>
      <article className="panel"><span><CalendarDays size={18} />Горизонт напоминаний</span><strong>{report.horizonDays}<em>дней</em></strong><small>От {date(report.asOf)}</small></article>
    </div>
    <div className="quality-filter-bar"><div className="quality-categories" role="group" aria-label="Категории замечаний">{categories.map(item => <button key={item.id} className={category === item.id ? 'active' : ''} aria-pressed={category === item.id} onClick={() => { setCategory(item.id); setLimit(30); }}>{item.label}<span>{item.id === 'all' ? report.issues.length : report.counts[item.id]}</span></button>)}</div><label className="quality-search"><Search size={17} /><input aria-label="Поиск замечаний" value={search} onChange={event => { setSearch(event.target.value); setLimit(30); }} placeholder="Объект или замечание" /></label></div>
    <p className="quality-scope">Проверено объектов: <strong>{report.checkedObjects}</strong>. Найдено по фильтру: <strong>{filtered.length}</strong>. Архивные паспорта исключены из проверки полноты.</p>
    {filtered.length ? <div className="quality-list">{filtered.slice(0, limit).map(issue => {
      const entity = entityMap.get(issue.entityId);
      return <article key={issue.id} className={'panel quality-issue severity-' + issue.severity}>
        <div className="quality-issue-mark">{issue.severity === 'critical' ? <AlertTriangle size={21} /> : issue.category === 'deadlines' ? <CalendarDays size={21} /> : <ClipboardCheck size={21} />}</div>
        <div className="quality-issue-content"><div className="quality-issue-heading"><h3>{issue.title}</h3><span className={'iq-badge ' + (issue.severity === 'critical' ? 'danger' : issue.severity === 'warning' ? 'warning' : 'neutral')}>{issue.severity === 'critical' ? 'Приоритетно' : issue.severity === 'warning' ? 'Внимание' : 'Сведения'}</span></div><p>{issue.detail}</p><button className="quality-object" onClick={() => onSelect(issue.entityId)}><EntityIcon type={entity?.typeId ?? ''} size={16} /><span>{entity?.name ?? 'Открыть объект'}</span></button>{issue.dueDate && <small className="quality-due">Срок: {date(issue.dueDate)}</small>}</div>
        <div className="quality-issue-actions"><button className="button secondary small" onClick={() => onSelect(issue.entityId)}>Открыть паспорт</button>{issue.canPlan && onPlanWork && (!canPlanWork || canPlanWork(issue.entityId)) && <button className="text-button" onClick={() => onPlanWork(issue.entityId)}><Wrench size={15} />Запланировать работу</button>}</div>
      </article>;
    })}</div> : <section className="panel quality-empty"><CheckCircle2 size={38} /><h3>По выбранным условиям замечаний нет</h3><p>Это результат текущих правил проверки, а не подтверждение технической исправности или достоверности сведений.</p></section>}
    {filtered.length > limit && <div className="quality-more"><button className="button secondary" onClick={() => setLimit(current => current + 30)}>Показать ещё {Math.min(30, filtered.length - limit)}</button></div>}
    <div className="quality-method"><ShieldCheck size={18} /><p>Сроки берутся из паспортов, документов и планов работ. Для поверок и осмотров система не назначает нормативные интервалы самостоятельно. Отсутствие записи не считается подтверждением выполнения.</p></div>
  </div>;
}
export default QualityPanel;
