'use client';

import { useMemo, useState } from 'react';
import { CalendarDays, ClipboardCheck, FileText, Plus, Search, Wrench } from 'lucide-react';
import type { WorkOrder, WorkReport, WorkspaceState } from '@/lib/contracts';
import { getAktauCalendarDate } from '@/lib/house-attention';
import { date, Empty } from './ui-helpers';
import RecordIdentity from './RecordIdentity';
import './work-queue.css';

type QueueStage = 'all' | 'planned' | 'in_progress' | 'submitted' | 'returned' | 'completed' | 'overdue';
const stages: Array<{ id: QueueStage; label: string }> = [
  { id: 'all', label: 'Все задания' }, { id: 'planned', label: 'В плане' },
  { id: 'in_progress', label: 'Выполняются' }, { id: 'submitted', label: 'На проверке' },
  { id: 'returned', label: 'На доработке' }, { id: 'completed', label: 'Приняты' },
  { id: 'overdue', label: 'Срок прошёл' },
];
export const executionReportLabels = { draft: 'Черновик', submitted: 'На проверке', returned: 'На доработке', accepted: 'Принят' } as const;
function stageFor(work: WorkOrder, report?: WorkReport): Exclude<QueueStage, 'all' | 'overdue'> {
  if (work.status === 'completed') return 'completed';
  if (work.status === 'acceptance') return 'submitted';
  if (report?.status === 'returned') return 'returned';
  return work.status === 'planned' ? 'planned' : 'in_progress';
}

export default function WorkQueue({ state, works, workspaceId, onOpenWork, onCreateWork, busy = false, compact = false, showSearch = true }: {
  state: WorkspaceState; works: WorkOrder[]; workspaceId?: string; onOpenWork: (id: string) => void;
  onCreateWork?: () => void; busy?: boolean; compact?: boolean; showSearch?: boolean;
}) {
  const [stage, setStage] = useState<QueueStage>('all');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(30);
  const reports = useMemo(() => new Map((state.workReports || []).map(report => [report.workId, report])), [state.workReports]);
  const entities = useMemo(() => new Map(state.entities.map(entity => [entity.id, entity])), [state.entities]);
  const today = getAktauCalendarDate();
  const matchesStage = (work: WorkOrder, candidate: QueueStage) => candidate === 'all' || (candidate === 'overdue' ? work.status !== 'completed' && work.dueDate < today : stageFor(work, reports.get(work.id)) === candidate);
  const text = query.trim().toLocaleLowerCase('ru');
  const shown = works.filter(work => matchesStage(work, stage) && (!text || [work.title, work.id, entities.get(work.entityId)?.name, work.serviceId && entities.get(work.serviceId)?.name, reports.get(work.id)?.id].join(' ').toLocaleLowerCase('ru').includes(text)))
    .slice().sort((a, b) => Number(a.status === 'completed') - Number(b.status === 'completed') || a.dueDate.localeCompare(b.dueDate) || a.title.localeCompare(b.title, 'ru'));
  return <section className={'work-queue' + (compact ? ' compact' : '')}>
    <div className="wq-heading"><div><h3>{compact ? 'Выполнение услуги' : 'Задания и приёмка'}</h3><p>План, отчёт исполнителя, замечания и результат проверки.</p></div>{onCreateWork && <button type="button" className="button primary" disabled={busy} onClick={onCreateWork}><Plus size={16}/>Запланировать работу</button>}</div>
    {!compact && <div className="wq-filters" aria-label="Состояние задания">{stages.map(item => <button type="button" key={item.id} aria-pressed={stage === item.id} className={stage === item.id ? 'active' : ''} onClick={() => { setStage(item.id); setLimit(30); }}><span>{item.label}</span><b>{works.filter(work => matchesStage(work, item.id)).length}</b></button>)}</div>}
    {showSearch && works.length > 5 && <label className="wq-search"><Search size={18}/><input aria-label="Найти задание или отчёт" value={query} onChange={event => { setQuery(event.target.value); setLimit(30); }} placeholder="Работа, услуга, объект или ID отчёта"/></label>}
    {shown.length ? <div className="wq-list">{shown.slice(0, limit).map(work => {
      const report = reports.get(work.id), currentStage = stageFor(work, report);
      const service = work.serviceId ? entities.get(work.serviceId) : undefined;
      const latestRound = report?.rounds.at(-1);
      const recorded = state.ledger.some(entry => entry.workId === work.id && entry.kind === 'expense' && !entry.voidedAt);
      const nextAction = currentStage === 'planned' ? 'Открыть план' : currentStage === 'returned' ? 'Открыть замечания' : currentStage === 'submitted' ? 'Открыть проверку' : currentStage === 'completed' ? 'Открыть результат' : work.serviceId || work.serviceProcess ? 'Выполнение и отчёт' : 'Открыть выполнение';
      return <article className="wq-row" key={work.id}>
        <div className="wq-row-main"><div className="wq-row-meta"><span className={'wq-stage stage-' + currentStage}>{stages.find(item => item.id === currentStage)?.label}</span>{work.priority === 'high' && <span className="wq-priority">Высокий приоритет</span>}{work.status !== 'completed' && work.dueDate < today && <span className="wq-overdue">Срок прошёл</span>}</div><button type="button" className="wq-title" onClick={() => onOpenWork(work.id)}>{work.title}</button><p className="wq-object">{entities.get(work.entityId)?.name || 'Объект работы'}</p>{service && <p className="wq-service"><Wrench size={14}/>{service.name}</p>}{latestRound?.decision === 'return' && report?.status === 'returned' && <p className="wq-return"><b>Замечания:</b> {latestRound.comment}</p>}<RecordIdentity id={work.id} version={work.version} workspaceId={workspaceId} link subtree/></div>
        <div className="wq-row-side"><span><CalendarDays size={16}/>До {date(work.dueDate)}</span>{report && <span><FileText size={16}/>Отчёт: {executionReportLabels[report.status].toLocaleLowerCase('ru')}</span>}{work.status === 'completed' && work.acceptedAt && <span><ClipboardCheck size={16}/>Принято {date(work.acceptedAt)}</span>}{recorded && <span className="wq-accounted">Есть записи расхода</span>}<button type="button" className="button secondary" disabled={busy} onClick={() => onOpenWork(work.id)}>{nextAction}</button></div>
      </article>;
    })}</div> : <div className="wq-empty"><Empty title={works.length ? 'На этом этапе заданий нет' : 'Работы ещё не запланированы'} text={works.length ? 'Выберите другой этап или уточните поиск.' : 'Откройте услугу и запланируйте её выполнение: объект, срок, исполнитель и основание.'}/></div>}
    {shown.length > limit && <button className="button secondary" onClick={() => setLimit(current => current + 30)}>Показать ещё · {shown.length - limit}</button>}
  </section>;
}

export function ExecutionReports({ state, reports, workspaceId, onOpenWork }: { state: WorkspaceState; reports: WorkReport[]; workspaceId?: string; onOpenWork: (id: string) => void }) {
  const [status, setStatus] = useState<WorkReport['status'] | 'all'>('all');
  const [limit, setLimit] = useState(20);
  const filtered = reports.filter(report => status === 'all' || report.status === status).slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const works = new Map(state.works.map(work => [work.id, work]));
  return <section className="execution-reports"><div className="wq-heading"><div><h3>Отчёты о выполнении</h3><p>Отчёт создаётся в деле работы и проходит проверку с сохранением версий.</p></div></div>
    <div className="wq-filters" aria-label="Состояние отчёта"><button type="button" aria-pressed={status === 'all'} className={status === 'all' ? 'active' : ''} onClick={() => { setStatus('all'); setLimit(20); }}>Все<b>{reports.length}</b></button>{(Object.keys(executionReportLabels) as Array<WorkReport['status']>).map(key => <button type="button" key={key} aria-pressed={status === key} className={status === key ? 'active' : ''} onClick={() => { setStatus(key); setLimit(20); }}>{executionReportLabels[key]}<b>{reports.filter(report => report.status === key).length}</b></button>)}</div>
    {filtered.length ? <div className="er-list">{filtered.slice(0, limit).map(report => <article key={report.id} className="er-card"><div className="wq-row-meta"><span className={'wq-stage stage-' + (report.status === 'accepted' ? 'completed' : report.status)}>{executionReportLabels[report.status]}</span></div><button type="button" className="wq-title" onClick={() => onOpenWork(report.workId)}>{works.get(report.workId)?.title || 'Отчёт о работе'}</button><p>{date(report.periodFrom)} — {date(report.periodTo)}</p><p className="er-summary">{report.summary}</p>{report.status === 'returned' && report.rounds.at(-1)?.comment && <p className="wq-return"><b>Замечания:</b> {report.rounds.at(-1)!.comment}</p>}<RecordIdentity id={report.id} version={report.version} workspaceId={workspaceId} link subtree/><button type="button" className="button secondary" onClick={() => onOpenWork(report.workId)}>Открыть отчёт и проверку</button></article>)}</div> : <p className="wq-empty">{reports.length ? 'Отчётов с этим статусом нет.' : 'После начала работы исполнитель заполняет отчёт в её деле. Здесь появятся черновики, замечания и принятые результаты.'}</p>}
    {filtered.length > limit && <button type="button" className="button secondary" onClick={() => setLimit(value => value + 20)}>Показать ещё · {filtered.length - limit}</button>}
  </section>;
}
