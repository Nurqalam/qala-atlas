'use client';

import { useMemo, useState } from 'react';
import { Plus, Search } from 'lucide-react';
import type { WorkOrder, WorkReport, WorkspaceState } from '@/lib/contracts';
import { getAktauCalendarDate } from '@/lib/house-attention';
import {
  getWorkExecutorLabel, getWorkListDeadline, getWorkListStage,
  reportStatusLabels, workStatusLabels, type WorkListStage,
} from '@/lib/work-list';
import { date, Empty } from './ui-helpers';
import RecordIdentity from './RecordIdentity';
import WorkListTable, { type WorkListRow } from './WorkListTable';
import './work-queue.css';

type QueueFilter = 'all' | 'open' | WorkListStage | 'overdue';

const filters: Array<{ id: QueueFilter; label: string }> = [
  { id: 'all', label: 'Все работы' },
  { id: 'open', label: 'Открытые' },
  { id: 'planned', label: workStatusLabels.planned },
  { id: 'in_progress', label: workStatusLabels.in_progress },
  { id: 'acceptance', label: workStatusLabels.acceptance },
  { id: 'returned', label: workStatusLabels.returned },
  { id: 'completed', label: workStatusLabels.completed },
  { id: 'overdue', label: 'Просрочено' },
];
const PAGE_SIZE = 30;

export const executionReportLabels = reportStatusLabels;

function matchesFilter(row: WorkListRow, filter: QueueFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'open') return row.stage !== 'completed';
  if (filter === 'overdue') return row.urgency === 'overdue';
  return row.stage === filter;
}

function workAction(work: WorkOrder, stage: WorkListStage): string {
  switch (stage) {
    case 'planned': return 'Открыть план';
    case 'returned': return 'Открыть замечания';
    case 'acceptance': return 'Открыть проверку';
    case 'completed': return 'Открыть результат';
    case 'in_progress': return work.serviceId || work.serviceProcess ? 'Выполнение и отчёт' : 'Открыть выполнение';
  }
}

export default function WorkQueue({
  state, works, onOpenWork, onCreateWork, busy = false, compact = false, showSearch = true, showHeading = true, startWithOpen = false,
}: {
  state: WorkspaceState;
  works: WorkOrder[];
  workspaceId?: string;
  onOpenWork: (id: string) => void;
  onCreateWork?: () => void;
  busy?: boolean;
  compact?: boolean;
  showSearch?: boolean;
  showHeading?: boolean;
  startWithOpen?: boolean;
}) {
  const [filter, setFilter] = useState<QueueFilter>(startWithOpen ? 'open' : 'all');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const reports = useMemo(() => new Map((state.workReports || []).map(report => [report.workId, report])), [state.workReports]);
  const entities = useMemo(() => new Map(state.entities.map(entity => [entity.id, entity])), [state.entities]);
  const today = getAktauCalendarDate();
  const text = query.trim().toLocaleLowerCase('ru');

  const rows: Array<WorkListRow & { sortDate: string }> = [];
  for (const work of works) {
    const report = reports.get(work.id);
    const object = entities.get(work.entityId)?.name;
    const service = work.serviceId ? entities.get(work.serviceId)?.name : undefined;
    const contractor = work.contractorId ? entities.get(work.contractorId)?.name : undefined;
    const executor = getWorkExecutorLabel(work, contractor);
    const searchValues = [work.title, work.id, object, service, report?.id, executor];
    if (text && !searchValues.join(' ').toLocaleLowerCase('ru').includes(text)) continue;

    const stage = getWorkListStage(work, report);
    const deadline = getWorkListDeadline(work);
    rows.push({
      id: work.id,
      title: work.title,
      object: object || 'Объект работы',
      subtitle: service,
      stage,
      executor,
      deadline,
      deadlineLabel: stage === 'acceptance' ? 'Срок приёмки' : undefined,
      urgency: deadline && deadline < today ? 'overdue' : deadline === today ? 'today' : undefined,
      action: workAction(work, stage),
      highPriority: work.priority === 'high',
      sortDate: deadline ?? work.dueDate,
    });
  }

  const activeFilter = compact ? 'all' : filter;
  const shown = rows.filter(row => matchesFilter(row, activeFilter)).sort((a, b) =>
    Number(a.stage === 'completed') - Number(b.stage === 'completed') ||
    a.sortDate.localeCompare(b.sortDate) ||
    a.title.localeCompare(b.title, 'ru'));
  const label = compact ? 'Работы по услуге' : 'Работы и ремонты';

  return <section className={'work-queue' + (compact ? ' compact' : '')} aria-label={label}>
    {(showHeading || onCreateWork) && <div className="wq-heading">
      {showHeading && <h3>{compact ? 'Выполнение услуги' : 'Задания и приёмка'}</h3>}
      {onCreateWork && <button type="button" className="button primary wq-create" disabled={busy} onClick={onCreateWork}>
        <Plus size={16}/>{compact ? 'Запланировать работу' : 'Добавить работу'}
      </button>}
    </div>}
    {!compact && <div className="wq-filters" role="group" aria-label="Фильтры работ">{filters.map(item => <button
      type="button"
      key={item.id}
      aria-pressed={filter === item.id}
      className={(filter === item.id ? 'active ' : '') + (item.id === 'overdue' ? 'wq-deadline-filter' : '')}
      onClick={() => { setFilter(item.id); setLimit(PAGE_SIZE); }}
    ><span>{item.label}</span><b>{rows.filter(row => matchesFilter(row, item.id)).length}</b></button>)}</div>}
    {showSearch && (works.length > 5 || query) && <label className="wq-search">
      <Search size={18}/>
      <input type="search" aria-label="Найти работу или отчёт" value={query}
        onChange={event => { setQuery(event.target.value); setLimit(PAGE_SIZE); }} placeholder="Название, объект, услуга, исполнитель или ID"/>
    </label>}
    {shown.length ? <WorkListTable rows={shown.slice(0, limit)} onOpenWork={onOpenWork} label={label} busy={busy}/> : <div className="wq-empty">
      <Empty title={works.length ? 'Работы не найдены' : 'Работы ещё не запланированы'}
        text={works.length ? 'Выберите другой фильтр или уточните поиск.' : 'Запланируйте работу, указав объект, срок и исполнителя.'}/>
    </div>}
    {shown.length > limit && <div className="wq-pagination">
      <span>Показано {limit} из {shown.length}</span>
      <button type="button" className="button secondary" onClick={() => setLimit(current => current + PAGE_SIZE)}>Показать ещё</button>
    </div>}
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
