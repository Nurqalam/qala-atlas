'use client';

import { useMemo, useState } from 'react';
import { Building2, Bell, CalendarDays, Check, CheckCheck, ClipboardCheck, ClipboardList, Clock3, FileText, Inbox, Mail, RefreshCw, Search, ShieldCheck, UserRound, Users, Wallet } from 'lucide-react';
import type { Mutation, WorkOrder, WorkReport, WorkspaceMeta, WorkspaceState } from '@/lib/contracts';
import { getAktauCalendarDate, houseAttentionDate } from '@/lib/house-attention';
import { getWorkspaceControlSummary } from '@/lib/workspace-control';
import { personalInbox, personalUnreadCount, type PersonalNotice } from '@/lib/personal-inbox';
import RecordIdentity from './RecordIdentity';
import WorkspaceControlPanel from './WorkspaceControlPanel';
import { date, Empty, workLabel } from './ui-helpers';
import './my-work.css';

type WorkFilter = 'all' | 'execute' | 'review' | 'returned' | 'due_soon' | 'overdue' | 'completed';
const filters: Array<{ id: WorkFilter; label: string }> = [
  { id: 'all', label: 'Все мои' }, { id: 'execute', label: 'Выполнить' }, { id: 'review', label: 'Проверить' },
  { id: 'returned', label: 'Исправить' }, { id: 'due_soon', label: 'Ближайшие 7 дней' },
  { id: 'overdue', label: 'Просрочено' }, { id: 'completed', label: 'Завершено' },
];
const DAY_MS = 86_400_000;
const DUE_SOON_DAYS = 7;
const reportLabels: Record<WorkReport['status'], string> = { draft: 'Черновик', submitted: 'На проверке', returned: 'На доработке', accepted: 'Принят' };

function eventDate(value: string): string {
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) ? new Intl.DateTimeFormat('ru-RU', { timeZone: 'Asia/Aqtau', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(stamp) : 'Дата не указана';
}

function personalRole(work: WorkOrder, participantId?: string) {
  return {
    execute: !!participantId && work.responsibility?.executorId === participantId,
    review: !!participantId && work.responsibility?.reviewerId === participantId,
    deputy: !!participantId && work.responsibility?.reviewerDeputyId === participantId,
  };
}

function currentDeadline(work: WorkOrder, participantId?: string): string | null {
  const role = personalRole(work, participantId);
  if (work.status === 'completed') return null;
  if (work.status === 'acceptance') return role.review || role.deputy ? houseAttentionDate(work.responsibility?.reviewDueDate) : null;
  return role.execute ? houseAttentionDate(work.dueDate) : null;
}

function nextAction(work: WorkOrder, report: WorkReport | undefined, meta: WorkspaceMeta): string {
  const permission = meta.workPermissions?.[work.id];
  if (work.status === 'completed') return 'Открыть результат';
  if (report?.status === 'returned' && permission?.report) return 'Исправить отчёт';
  if (work.status === 'acceptance' && permission?.review) return report ? 'Проверить отчёт' : 'Проверить работу';
  if (work.status === 'planned' && permission?.edit) return 'Открыть план';
  if (work.status === 'in_progress' && permission?.report) return report ? 'Продолжить отчёт' : 'Подготовить отчёт';
  if (work.status === 'in_progress' && permission?.edit) return 'Открыть выполнение';
  return 'Открыть задание';
}

export default function MyWorkPanel({ state, meta, onOpenWork, onOpenRecord, onSubmit, onRefresh, onOpenAllWorks, onOpenCalendar, onOpenCity, onOpenIncidentInbox, initialView = 'work', busy = false, error = '' }: {
  state: WorkspaceState; meta: WorkspaceMeta; onOpenWork: (id: string) => void;
  onSubmit: (mutation: Mutation) => Promise<boolean>; onRefresh?: () => Promise<unknown> | void;
  onOpenRecord?: (id: string) => void; onOpenAllWorks?: () => void; onOpenCalendar?: () => void; onOpenCity?: () => void; onOpenIncidentInbox?: () => void; initialView?: 'work' | 'inbox'; busy?: boolean; error?: string;
}) {
  const [view, setView] = useState<'work' | 'inbox' | 'control'>(initialView);
  const [filter, setFilter] = useState<WorkFilter>('all');
  const [query, setQuery] = useState('');
  const [inboxFilter, setInboxFilter] = useState<'unread' | 'all'>('unread');
  const [limit, setLimit] = useState(24);
  const [inboxLimit, setInboxLimit] = useState(24);
  const [refreshing, setRefreshing] = useState(false);
  const [pendingNotice, setPendingNotice] = useState<string | null>(null);
  const [localError, setLocalError] = useState('');
  const reports = useMemo(() => new Map((state.workReports || []).map(report => [report.workId, report])), [state.workReports]);
  const entities = useMemo(() => new Map(state.entities.map(entity => [entity.id, entity])), [state.entities]);
  const worksById = useMemo(() => new Map(state.works.map(work => [work.id, work])), [state.works]);
  const control = useMemo(() => getWorkspaceControlSummary(state, meta), [state, meta]);
  const controlUpdatedAt=meta.bankReconciliation?.generatedAt||meta.regulatory?.generatedAt||meta.governance?.inbox.generatedAt||meta.workInbox?.generatedAt;
  const notifications = personalInbox(state, meta);
  const unreadCount = personalUnreadCount(state, meta);
  const participantId = meta.currentParticipantId;
  const today = getAktauCalendarDate(meta.workInbox?.generatedAt || new Date());
  const todayIndex = Date.parse(today + 'T00:00:00.000Z') / DAY_MS;
  const mine = state.works.filter(work => { const role = personalRole(work, participantId); return role.execute || role.review || role.deputy; });
  function matches(work: WorkOrder, candidate: WorkFilter): boolean {
    const role = personalRole(work, participantId);
    if (candidate === 'all') return true;
    if (candidate === 'completed') return work.status === 'completed';
    if (work.status === 'completed') return false;
    if (candidate === 'execute') return role.execute && ['planned', 'in_progress'].includes(work.status);
    if (candidate === 'review') return (role.review || role.deputy) && work.status === 'acceptance';
    if (candidate === 'returned') return role.execute && reports.get(work.id)?.status === 'returned';
    const due = currentDeadline(work, participantId);
    if (!due) return false;
    const days = Date.parse(due + 'T00:00:00.000Z') / DAY_MS - todayIndex;
    return candidate === 'overdue' ? days < 0 : days >= 0 && days <= DUE_SOON_DAYS;
  }
  const queryText = query.trim().toLocaleLowerCase('ru');
  const filtered = mine.filter(work => matches(work, filter) && (!queryText || [work.title, work.id, entities.get(work.entityId)?.name, work.serviceId && entities.get(work.serviceId)?.name, reports.get(work.id)?.id].join(' ').toLocaleLowerCase('ru').includes(queryText)))
    .slice().sort((a, b) => Number(a.status === 'completed') - Number(b.status === 'completed') || (currentDeadline(a, participantId) || '9999-12-31').localeCompare(currentDeadline(b, participantId) || '9999-12-31') || Number(b.priority === 'high') - Number(a.priority === 'high') || a.title.localeCompare(b.title, 'ru'));
  // The server orders by unread state, urgency and event time. Keep that order when filtering.
  const notices = notifications.filter(item => inboxFilter === 'all' || !item.readAt);
  async function refresh() {
    if (!onRefresh) return;
    setRefreshing(true); setLocalError('');
    try { await onRefresh(); } catch (failure) { setLocalError(failure instanceof Error ? failure.message : 'Не удалось обновить рабочие данные.'); }
    finally { setRefreshing(false); }
  }
  async function markNotice(item: PersonalNotice) {
    setPendingNotice(item.key); setLocalError('');
    try {
      if (!await onSubmit({ action: item.readAction, id: item.id, read: !item.readAt })) setLocalError('Отметка не сохранена. Обновите уведомления и повторите.');
    } catch (failure) { setLocalError(failure instanceof Error ? failure.message : 'Не удалось сохранить отметку.'); }
    finally { setPendingNotice(null); }
  }
  return <section className="my-work-panel">
    <header className="mwp-heading"><div><h1>Моя работа</h1><p>Задания, проверка отчётов, обязательства и сроки ваших объектов.</p></div><div className="mwp-heading-actions">{onOpenCity && <button type="button" className="button secondary" onClick={onOpenCity}><Building2 size={16}/>Городская сводка</button>}{onOpenCalendar && <button type="button" className="button secondary" onClick={onOpenCalendar}><CalendarDays size={16}/>Календарь и планы</button>}{onOpenAllWorks && <button type="button" className="button secondary" disabled={busy || refreshing} onClick={onOpenAllWorks}><ClipboardList size={16}/>Все задания</button>}{onRefresh && <button type="button" className="button secondary" disabled={busy || refreshing} onClick={() => void refresh()}><RefreshCw size={16} className={refreshing ? 'mwp-spinning' : ''}/>{refreshing ? 'Обновляем…' : 'Обновить'}</button>}</div></header>
    {view !== 'control' && <div className="mwp-overview"><div><ClipboardList size={21}/><strong>{mine.filter(work => work.status !== 'completed').length}</strong><span>Открытых назначений</span></div><div><ShieldCheck size={21}/><strong>{mine.filter(work => matches(work, 'review')).length}</strong><span>Ожидают вашей проверки</span></div><div className={mine.some(work => matches(work, 'overdue')) ? 'attention' : ''}><Clock3 size={21}/><strong>{mine.filter(work => matches(work, 'overdue')).length}</strong><span>Срок прошёл</span></div><div><Bell size={21}/><strong>{unreadCount}</strong><span>Непрочитанных уведомлений</span></div></div>}
    <div className="mwp-view-tabs" aria-label="Работа, уведомления и контроль"><button type="button" className={view === 'work' ? 'active' : ''} aria-pressed={view === 'work'} onClick={() => setView('work')}><ClipboardCheck size={18}/>Задания</button><button type="button" className={view === 'inbox' ? 'active' : ''} aria-pressed={view === 'inbox'} onClick={() => setView('inbox')}><Bell size={18}/>Уведомления{unreadCount > 0 && <b>{unreadCount}</b>}</button><button type="button" className={view === 'control' ? 'active' : ''} aria-pressed={view === 'control'} onClick={() => setView('control')}><FileText size={18}/>Контроль{control.unreadCount > 0 && <b className="wcp-tab-count" aria-label={`Непрочитанных уведомлений поручений: ${control.unreadCount}`} title="Непрочитанные уведомления поручений"><Bell size={13}/>{control.unreadCount}</b>}{control.regulatoryNotices.length > 0 && <b className="wcp-tab-count is-document" aria-label={`Контрольных и рабочих сроков обязательств: ${control.regulatoryNotices.length}`} title="Контрольные и рабочие сроки обязательств"><Clock3 size={13}/>{control.regulatoryNotices.length}</b>}{control.dataReviews.length > 0 && <b className="wcp-tab-count is-document" aria-label={`Повторных проверок сведений: ${control.dataReviews.length}`} title="Актуальность паспортов"><ClipboardCheck size={13}/>{control.dataReviews.length}</b>}{control.bankStatements.length>0&&<b className="wcp-tab-count is-document" aria-label={`Банковских сверок для разбора: ${control.bankStatements.length}`} title="Банковская сверка"><Wallet size={13}/>{control.bankStatements.length}</b>}{control.documents.length > 0 && <b className="wcp-tab-count is-document" aria-label={`Документов со сроком: ${control.documents.length}`} title="Документы с истёкшим или ближайшим сроком"><FileText size={13}/>{control.documents.length}</b>}</button>{(view === 'control' ? controlUpdatedAt : meta.workInbox?.generatedAt) && <span className="mwp-updated">Обновлено {eventDate((view === 'control' ? controlUpdatedAt : meta.workInbox?.generatedAt)!)}</span>}</div>
    {(error || localError) && <p className="mwp-error" role="alert">{error || localError}</p>}
    {view === 'work' ? <>
      <div className="mwp-filters" aria-label="Состояние моих заданий">{filters.map(item => <button type="button" key={item.id} className={filter === item.id ? 'active' : ''} aria-pressed={filter === item.id} onClick={() => { setFilter(item.id); setLimit(24); }}><span>{item.label}</span><b>{mine.filter(work => matches(work, item.id)).length}</b></button>)}</div>
      <label className="mwp-search"><Search size={18}/><input aria-label="Найти моё задание" value={query} onChange={event => { setQuery(event.target.value); setLimit(24); }} placeholder="Работа, объект, услуга или ID"/></label>
      {filtered.length ? <div className="mwp-task-list">{filtered.slice(0, limit).map(work => {
        const report = reports.get(work.id), role = personalRole(work, participantId);
        const due = currentDeadline(work, participantId), overdue = !!due && due < today;
        const returned = report?.status === 'returned' && work.status !== 'completed';
        const service = work.serviceId ? entities.get(work.serviceId) : undefined;
        const waiting = work.status === 'acceptance' && role.execute && !role.review && !role.deputy ? 'Отчёт передан проверяющему.' : ['planned', 'in_progress'].includes(work.status) && !role.execute ? 'Ожидается выполнение задания и подача отчёта.' : '';
        return <article key={work.id} className={'mwp-task' + (overdue ? ' is-overdue' : '')}>
          <div className="mwp-task-main"><div className="mwp-task-badges"><span className={'mwp-stage stage-' + (returned ? 'returned' : work.status)}>{returned ? 'На доработке' : workLabel[work.status]}</span>{role.execute && <span><UserRound size={14}/>Исполнитель</span>}{role.review && <span><ShieldCheck size={14}/>Проверяющий</span>}{role.deputy && <span><Users size={14}/>Заместитель</span>}{work.priority === 'high' && <span className="mwp-priority">Высокий приоритет</span>}</div><button type="button" className="mwp-title" onClick={() => onOpenWork(work.id)}>{work.title}</button><p className="mwp-object">{entities.get(work.entityId)?.name || 'Объект работы'}{service ? ` · ${service.name}` : ''}</p>{returned && report?.rounds.at(-1)?.comment && <p className="mwp-return"><b>Замечания:</b> {report.rounds.at(-1)!.comment}</p>}{waiting && <p className="mwp-waiting">{waiting}</p>}<RecordIdentity id={work.id} version={work.version} workspaceId={meta.workspaceId} link subtree/></div>
          <div className="mwp-task-side"><span className={overdue ? 'mwp-overdue' : ''}><CalendarDays size={17}/>{work.status === 'acceptance' && (role.review || role.deputy) ? 'Проверить до ' : 'Выполнить до '}{date(work.status === 'acceptance' && (role.review || role.deputy) ? work.responsibility?.reviewDueDate : work.dueDate)}</span>{overdue && <b className="mwp-overdue">Срок прошёл</b>}{due === today && <b className="mwp-today">Срок сегодня</b>}{report && <span><FileText size={17}/>Отчёт: {reportLabels[report.status].toLocaleLowerCase('ru')}</span>}{work.status === 'completed' && <span><CheckCheck size={17}/>Принято {date(work.acceptedAt)}</span>}<button type="button" className="button secondary" disabled={busy} onClick={() => onOpenWork(work.id)}>{nextAction(work, report, meta)}</button></div>
        </article>;
      })}</div> : <div className="mwp-empty"><Empty title={mine.length ? 'Подходящих заданий нет' : 'Личных назначений пока нет'} text={mine.length ? 'Выберите другой раздел или измените запрос.' : 'Здесь появятся задания, в которых вас назначили исполнителем, проверяющим или заместителем.'} action={onOpenAllWorks && !mine.length ? <button type="button" className="button secondary" onClick={onOpenAllWorks}>Открыть все доступные задания</button> : undefined}/></div>}
      {filtered.length > limit && <button type="button" className="button secondary mwp-more" onClick={() => setLimit(value => value + 24)}>Показать ещё · {filtered.length - limit}</button>}
    </> : view === 'inbox' ? <section className="mwp-inbox" aria-label="Личные уведомления">
      {onOpenIncidentInbox && meta.cityIncidents && <p className="city-scope">Здесь показана ограниченная подборка событий инцидентов. <button type="button" className="button secondary small" onClick={onOpenIncidentInbox}>Все уведомления инцидентов · {meta.cityIncidents.inbox.totalAll ?? meta.cityIncidents.inbox.total ?? meta.cityIncidents.inbox.items.length}</button> Непрочитано в полной доступной очереди: {meta.cityIncidents.inbox.unreadCount}.</p>}
      <div className="mwp-inbox-toolbar"><div className="mwp-filters"><button type="button" className={inboxFilter === 'unread' ? 'active' : ''} aria-pressed={inboxFilter === 'unread'} onClick={() => { setInboxFilter('unread'); setInboxLimit(24); }}>Непрочитанные<b>{unreadCount}</b></button><button type="button" className={inboxFilter === 'all' ? 'active' : ''} aria-pressed={inboxFilter === 'all'} onClick={() => { setInboxFilter('all'); setInboxLimit(24); }}>Все<b>{notifications.length}</b></button></div><p>Работы, поручения и обращения. Прочтение сохраняется отдельно от результата; сообщения поступают внутри QALA.</p></div>
      {notices.length ? <div className="mwp-notices">{notices.slice(0, inboxLimit).map(item => {
        const work = item.category === 'work' ? worksById.get(item.recordId) : undefined;
        const open = () => work ? onOpenWork(work.id) : onOpenRecord?.(item.recordId);
        return <article className={'mwp-notice severity-' + item.severity + (item.readAt ? ' is-read' : ' is-unread')} key={item.key}>
          <div className="mwp-notice-icon">{item.severity === 'success' ? <CheckCheck size={21}/> : item.dueDate ? <Clock3 size={21}/> : <Bell size={21}/>}</div>
          <div className="mwp-notice-main"><div className="mwp-notice-meta"><span>{item.categoryLabel} · {item.readAt ? 'Прочитано' : 'Новое'}{!item.actionable ? ' · Событие в истории' : ''}</span><time>{item.dueDate ? `Срок ${date(item.dueDate)}` : eventDate(item.at)}</time></div>
            <h3>{item.title}</h3><p>{item.detail}</p><span className="mwp-notice-object">{entities.get(item.entityId)?.name || 'Объект'}</span>
            <div className="mwp-notice-actions"><button type="button" className="button secondary" disabled={busy || (!work && !onOpenRecord)} onClick={open}>{work && item.actionable ? nextAction(work, reports.get(work.id), meta) : item.category === 'mandate' ? 'Открыть основание' : item.category === 'request' ? 'Открыть обращение' : item.category === 'governance' ? 'Открыть поручение' : 'Открыть задание'}</button>
              <button type="button" className="text-button" disabled={busy || pendingNotice !== null} onClick={() => void markNotice(item)}>{item.readAt ? <Mail size={16}/> : <Check size={16}/>}{pendingNotice === item.key ? 'Сохраняем…' : item.readAt ? 'Отметить непрочитанным' : 'Отметить прочитанным'}</button></div>
          </div></article>;
      })}</div> : <div className="mwp-inbox-empty"><Inbox size={32}/><h3>{inboxFilter === 'unread' ? unreadCount ? 'В подборке нет непрочитанных уведомлений' : 'Непрочитанных уведомлений нет' : 'Уведомлений пока нет'}</h3><p>{unreadCount && meta.cityIncidents?.inbox.unreadCount ? 'Откройте все уведомления инцидентов, чтобы перейти к непрочитанным событиям за пределами подборки.' : inboxFilter === 'unread' && notifications.length ? 'Доступную подборку уведомлений можно посмотреть в разделе «Все».' : 'Здесь появятся события ваших работ, поручений и обращений, а также напоминания о сроках.'}</p></div>}
      {notices.length > inboxLimit && <button type="button" className="button secondary mwp-more" onClick={() => setInboxLimit(value => value + 24)}>Показать ещё · {notices.length - inboxLimit}</button>}
    </section> : <WorkspaceControlPanel state={state} meta={meta} summary={control} onSubmit={onSubmit} onOpenRecord={onOpenRecord} busy={busy}/>}
  </section>;
}
