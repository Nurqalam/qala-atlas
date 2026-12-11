'use client';
import { useWorkspaceTransport } from './WorkspaceContext';

import { useMemo, useState } from 'react';
import { Bell, CalendarClock, CalendarDays, Check, CircleAlert, FileClock, FileText, Inbox, Mail, Search, Wallet } from 'lucide-react';
import type { Mutation, WorkspaceMeta, WorkspaceState } from '@/lib/contracts';
import type { GovernanceNotice } from '@/lib/governance-contracts';
import { dataReviewFreshnessLabels } from '@/lib/data-review-contracts';
import { regulatoryStatusLabels } from '@/lib/regulatory-contracts';
import { getWorkspaceControlSummary, type WorkspaceControlSummary } from '@/lib/workspace-control';
import { formatRecordRoute } from '@/lib/record-tree';
import RecordIdentity from './RecordIdentity';
import { date } from './ui-helpers';
import './workspace-control.css';

type DocumentFilter = 'all' | 'expired' | 'ending';

function eventDate(value: string): string {
  const stamp = Date.parse(value);
  return Number.isFinite(stamp)
    ? new Intl.DateTimeFormat('ru-RU', { timeZone: 'Asia/Aqtau', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(stamp)
    : 'Дата не указана';
}

function OpenRecord({ id, label, workspaceId, onOpenRecord, busy }: {
  id: string; label: string; workspaceId?: string; onOpenRecord?: (id: string) => void; busy: boolean;
}) {
  const transport=useWorkspaceTransport();
  return onOpenRecord
    ? <button type="button" className="button secondary" disabled={busy} onClick={() => onOpenRecord(id)}>{label}</button>
    : <a className="button secondary" href={formatRecordRoute(id, workspaceId, transport.membershipId)}>{label}</a>;
}

export default function WorkspaceControlPanel({ state, meta, summary: providedSummary, onSubmit, onOpenRecord, busy = false }: {
  state: WorkspaceState; meta: WorkspaceMeta; summary?: WorkspaceControlSummary;
  onSubmit: (mutation: Mutation) => Promise<boolean>; onOpenRecord?: (id: string) => void; busy?: boolean;
}) {
  const summary = useMemo(() => providedSummary || getWorkspaceControlSummary(state, meta), [providedSummary, state, meta]);
  const entities = useMemo(() => new Map(state.entities.map(item => [item.id, item])), [state.entities]);
  const instructions = useMemo(() => new Map((state.governanceInstructions || []).map(item => [item.id, item])), [state.governanceInstructions]);
  const regulatoryCases = useMemo(() => new Map((state.regulatoryCases || []).map(item => [item.id, item])), [state.regulatoryCases]);
  const [query, setQuery] = useState('');
  const [noticeFilter, setNoticeFilter] = useState<'unread' | 'all'>('unread');
  const [documentFilter, setDocumentFilter] = useState<DocumentFilter>('all');
  const [noticeLimit, setNoticeLimit] = useState(16);
  const [documentLimit, setDocumentLimit] = useState(16);
  const [regulatoryFilter, setRegulatoryFilter] = useState<'all' | 'control' | 'internal' | 'overdue'>('all');
  const [regulatoryLimit, setRegulatoryLimit] = useState(16);
  const [reviewLimit, setReviewLimit] = useState(16);
  const [bankLimit,setBankLimit]=useState(16);
  const [pendingNotice, setPendingNotice] = useState<string | null>(null);
  const [error, setError] = useState('');
  const search = query.trim().toLocaleLowerCase('ru');
  const matches = (values: Array<string | undefined>) => !search || values.join(' ').toLocaleLowerCase('ru').includes(search);
  const notices = summary.notices.filter(item => (noticeFilter === 'all' || !item.readAt)
    && matches([item.title, item.detail, item.instructionId, entities.get(item.entityId)?.name]));
  const documents = summary.documents.filter(item => (documentFilter === 'all' || (documentFilter === 'expired' ? item.status === 'expired' : item.status !== 'expired'))
    && matches([item.title, item.category, item.documentId, entities.get(item.entityId)?.name]));
  const regulatoryNotices = summary.regulatoryNotices.filter(item => (regulatoryFilter === 'all' || (regulatoryFilter === 'overdue' ? item.daysRemaining < 0 : item.kind === regulatoryFilter))
    && matches([item.title, item.caseId, regulatoryCases.get(item.caseId)?.period, entities.get(item.entityId)?.name]));

  const dataReviews = summary.dataReviews.filter(item => matches([item.title, item.reviewId, entities.get(item.entityId)?.name]));
  const bankStatements=summary.bankStatements.filter(item=>matches([item.title,item.statementId,item.periodFrom,item.periodTo,entities.get(item.entityId)?.name]));

  async function markNotice(item: GovernanceNotice) {
    if (busy || pendingNotice) return;
    setPendingNotice(item.id); setError('');
    try {
      if (!await onSubmit({ action: 'governance.inbox.read', id: item.id, read: !item.readAt })) {
        setError('Отметка прочтения не сохранена. Обновите данные и повторите.');
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Не удалось сохранить отметку прочтения.');
    } finally { setPendingNotice(null); }
  }

  return <section className="workspace-control" aria-label="Обязательства, сверки, проверки, поручения и сроки документов">
    <div className="wcp-summary">
      <div className={summary.regulatoryNotices.some(item => item.kind === 'control' && item.daysRemaining < 0) ? 'is-overdue' : ''}><CalendarDays size={21}/><strong>{summary.regulatoryControlCount}</strong><span>Контрольных дат обязательств: скоро или уже прошли</span></div>
      <div className={summary.regulatoryNotices.some(item => item.kind === 'internal' && item.daysRemaining < 0) ? 'is-overdue' : ''}><CalendarClock size={21}/><strong>{summary.regulatoryInternalCount}</strong><span>Внутренних рабочих сроков: скоро или уже прошли</span></div>
      <div><Bell size={21}/><strong>{summary.unreadCount}</strong><span>Непрочитанных уведомлений поручений</span></div>
      <div className={summary.expiredCount ? 'is-overdue' : ''}><FileClock size={21}/><strong>{summary.expiredCount}</strong><span>Документов с истёкшим сроком</span></div>
      <div><CalendarClock size={21}/><strong>{summary.endingCount}</strong><span>Документов со сроком сегодня или в ближайшие 7 дней</span></div>
      {summary.bankStatements.length>0&&<div className={summary.bankStatements.some(item=>item.status==='stale')?'is-overdue':''}><Wallet size={21}/><strong>{summary.bankStatements.length}</strong><span>Банковских сверок для разбора или повторной проверки</span></div>}
    </div>
    <label className="wcp-search"><Search size={18}/><input aria-label="Найти обязательство, сверку, поручение или документ" value={query} onChange={event => { setQuery(event.target.value); setNoticeLimit(16); setDocumentLimit(16); setRegulatoryLimit(16); setReviewLimit(16);setBankLimit(16); }} placeholder="Название, объект, период или ID"/></label>
    {error && <p className="wcp-error" role="alert">{error}</p>}
    <section className="wcp-section" aria-labelledby="wcp-regulatory-heading">
      <header className="wcp-section-heading"><div><span className="wcp-eyebrow"><CalendarDays size={16}/>Обязательства и отчётность</span><h2 id="wcp-regulatory-heading">Контрольные и рабочие сроки</h2><p>Внутренний перенос сохраняет исходную контрольную дату. Напоминания действуют до завершения внутренней проверки или фиксации неприменимости.</p></div><div className="wcp-filters" aria-label="Сроки обязательств">
        {([{ id: 'all', label: 'Все', count: summary.regulatoryNotices.length }, { id: 'control', label: 'Контрольные', count: summary.regulatoryControlCount }, { id: 'internal', label: 'Рабочие', count: summary.regulatoryInternalCount }, { id: 'overdue', label: 'Срок прошёл', count: summary.regulatoryOverdueCount }] as const).map(filter => <button type="button" key={filter.id} className={regulatoryFilter === filter.id ? 'active' : ''} aria-pressed={regulatoryFilter === filter.id} onClick={() => { setRegulatoryFilter(filter.id); setRegulatoryLimit(16); }}>{filter.label}<b>{filter.count}</b></button>)}
      </div></header>
      {regulatoryNotices.length ? <div className="wcp-list">{regulatoryNotices.slice(0, regulatoryLimit).map(item => {
        const record = regulatoryCases.get(item.caseId);
        return <article key={item.id} className={'wcp-card wcp-instruction severity-' + item.severity}>
          <div className="wcp-card-symbol">{item.daysRemaining < 0 ? <CircleAlert size={22}/> : <CalendarClock size={22}/>}</div>
          <div className="wcp-card-content"><div className="wcp-card-meta"><span className="wcp-kind is-instruction">{item.kind === 'control' ? 'Контрольная дата' : 'Внутренний рабочий срок'}</span><span className={item.daysRemaining < 0 ? 'wcp-expiry is-expired' : ''}>{item.daysRemaining < 0 ? 'Срок прошёл' : item.daysRemaining === 0 ? 'Срок сегодня' : `Осталось ${item.daysRemaining} дн.`}</span><time dateTime={item.dueDate}>{date(item.dueDate)}</time></div>
            <h3>{item.title}</h3><p className="wcp-description">{record ? regulatoryStatusLabels[record.status] : 'Обязательство'}{record?.period ? ' · Период: ' + record.period : ''}</p><p className="wcp-object">{entities.get(item.entityId)?.name || 'Объект обязательства'}</p>
            <RecordIdentity id={item.caseId} version={record?.version} workspaceId={meta.workspaceId} link/>
            <div className="wcp-actions"><OpenRecord id={item.caseId} label="Открыть обязательство" workspaceId={meta.workspaceId} onOpenRecord={onOpenRecord} busy={busy}/></div>
          </div>
        </article>;
      })}</div> : <div className="wcp-empty"><CalendarDays size={29}/><h3>{search ? 'Подходящих обязательств нет' : 'Нет сроков для напоминания'}</h3><p>{search ? 'Измените поиск или вид срока.' : 'Здесь появятся сроки доступных вам обязательств, когда наступит выбранный в карточке период напоминания.'}</p></div>}
      {regulatoryNotices.length > regulatoryLimit && <button type="button" className="button secondary wcp-more" onClick={() => setRegulatoryLimit(value => value + 16)}>Ещё сроки · {regulatoryNotices.length - regulatoryLimit}</button>}
    </section>
    <section className="wcp-section" aria-labelledby="wcp-data-reviews-heading">
      <header className="wcp-section-heading"><div><span className="wcp-eyebrow"><FileClock size={16}/>Актуальность паспортов</span><h2 id="wcp-data-reviews-heading">Сведения для повторной проверки</h2><p>Замечания, изменения карточек и выбранные даты проверки. Откройте запись, чтобы сверить значения с источником и сохранить новый результат.</p></div></header>
      {dataReviews.length ? <div className="wcp-list">{dataReviews.slice(0, reviewLimit).map(item => <article key={item.reviewId} className={'wcp-card wcp-instruction severity-' + (item.status === 'overdue' || item.status === 'needs_update' ? 'danger' : 'warning')}>
        <div className="wcp-card-symbol"><FileClock size={22}/></div><div className="wcp-card-content"><div className="wcp-card-meta"><span className="wcp-kind is-instruction">Проверка сведений</span><span>{dataReviewFreshnessLabels[item.status]}</span>{item.dueDate && <time dateTime={item.dueDate}>{date(item.dueDate)}</time>}</div><h3>{item.title}</h3><p className="wcp-object">{entities.get(item.entityId)?.name || 'Объект проверки'}</p><p className="wcp-description">Проверена версия {item.reviewedEntityVersion} · текущая версия {item.entityVersion}</p><div className="wcp-actions"><OpenRecord id={item.reviewId} label="Открыть проверку" workspaceId={meta.workspaceId} onOpenRecord={onOpenRecord} busy={busy}/></div></div>
      </article>)}</div> : <div className="wcp-empty"><FileClock size={29}/><h3>{search ? 'Подходящих проверок нет' : 'Повторных проверок в очереди нет'}</h3><p>{search ? 'Измените поисковый запрос.' : 'Очередь пополняется после сохранённой проверки, когда меняется карточка, фиксируется замечание или приближается выбранная дата.'}</p></div>}
      {dataReviews.length > reviewLimit && <button type="button" className="button secondary wcp-more" onClick={() => setReviewLimit(value => value + 16)}>Ещё проверки · {dataReviews.length - reviewLimit}</button>}
    </section>
    <section className="wcp-section" aria-labelledby="wcp-bank-heading">
      <header className="wcp-section-heading"><div><span className="wcp-eyebrow"><Wallet size={16}/>Банковская сверка</span><h2 id="wcp-bank-heading">Выписки для разбора и завершения</h2><p>Импортированные выписки, по которым остался разбор, сохранение заключения или повторная проверка после изменения финансового реестра.</p></div></header>
      {bankStatements.length?<div className="wcp-list">{bankStatements.slice(0,bankLimit).map(item=><article key={item.statementId} className={'wcp-card wcp-instruction severity-'+(item.status==='stale'?'danger':item.status==='ready_to_close'?'info':'warning')}>
        <div className="wcp-card-symbol"><Wallet size={22}/></div><div className="wcp-card-content"><div className="wcp-card-meta"><span className="wcp-kind is-instruction">{item.fund==='current'?'Текущий фонд':'Накопительный фонд'}</span><span>{item.status==='stale'?'Требует повторной проверки':item.status==='ready_to_close'?'Ожидает сохранения заключения':'Остался разбор'}</span></div>
          <h3>{item.title}</h3><p className="wcp-object">{entities.get(item.entityId)?.name||'Дом сверки'} · {date(item.periodFrom)} — {date(item.periodTo)}</p>
          <p className="wcp-description">Без сопоставления: {item.unmatchedCount} · Устаревшие связи: {item.staleCount} · Объяснённые расхождения: {item.exceptionCount}{item.unmatchedLedgerCount>0?' · Записей реестра без связи: '+item.unmatchedLedgerCount:''}</p>
          {item.status==='ready_to_close'&&item.hasDifferences&&<p className="wcp-description">Перед завершением проверьте объяснения и указанные расхождения.</p>}
          <RecordIdentity id={item.statementId} version={item.version} workspaceId={meta.workspaceId} link/>
          <div className="wcp-actions"><OpenRecord id={item.statementId} label="Открыть сверку" workspaceId={meta.workspaceId} onOpenRecord={onOpenRecord} busy={busy}/></div>
        </div>
      </article>)}</div>:<div className="wcp-empty"><Wallet size={29}/><h3>{search?'Подходящих сверок нет':'Незавершённых банковских сверок нет'}</h3><p>{search?'Измените поисковый запрос.':'Здесь появятся доступные импортированные выписки, которые требуют разбора или повторной проверки.'}</p></div>}
      {bankStatements.length>bankLimit&&<button type="button" className="button secondary wcp-more" onClick={()=>setBankLimit(value=>value+16)}>Ещё сверки · {bankStatements.length-bankLimit}</button>}
    </section>
    <section className="wcp-section" aria-labelledby="wcp-notices-heading">
      <header className="wcp-section-heading"><div><span className="wcp-eyebrow"><Bell size={16}/>Уведомления поручений</span><h2 id="wcp-notices-heading">Назначения и ответы</h2><p>Прочтение уведомления сохраняется отдельно от исполнения поручения.</p></div><div className="wcp-filters" aria-label="Прочтение уведомлений поручений">
        <button type="button" className={noticeFilter === 'unread' ? 'active' : ''} aria-pressed={noticeFilter === 'unread'} onClick={() => { setNoticeFilter('unread'); setNoticeLimit(16); }}>Непрочитанные<b>{summary.unreadCount}</b></button>
        <button type="button" className={noticeFilter === 'all' ? 'active' : ''} aria-pressed={noticeFilter === 'all'} onClick={() => { setNoticeFilter('all'); setNoticeLimit(16); }}>Все<b>{summary.notices.length}</b></button>
      </div></header>
      {notices.length ? <div className="wcp-list">{notices.slice(0, noticeLimit).map(item => {
        const instruction = instructions.get(item.instructionId);
        return <article key={item.id} className={'wcp-card wcp-instruction severity-' + item.severity + (item.readAt ? ' is-read' : ' is-unread')}>
          <div className="wcp-card-symbol">{item.severity === 'danger' ? <CircleAlert size={22}/> : item.severity === 'warning' ? <CalendarClock size={22}/> : <Bell size={22}/>}</div>
          <div className="wcp-card-content"><div className="wcp-card-meta"><span className="wcp-kind is-instruction">Уведомление поручения</span><span>{item.readAt ? 'Прочитано' : 'Новое'}</span><time dateTime={item.dueDate || item.at}>{item.dueDate ? `Срок ${date(item.dueDate)}` : eventDate(item.at)}</time></div>
            <h3>{item.title}</h3><p className="wcp-description">{item.detail}</p><p className="wcp-object">{entities.get(item.entityId)?.name || 'Объект поручения'}</p>
            <RecordIdentity id={item.instructionId} version={instruction?.version} workspaceId={meta.workspaceId} link/>
            <div className="wcp-actions"><OpenRecord id={item.instructionId} label="Открыть поручение" workspaceId={meta.workspaceId} onOpenRecord={onOpenRecord} busy={busy}/>
              <button type="button" className="text-button" disabled={busy || pendingNotice !== null} onClick={() => void markNotice(item)}>{item.readAt ? <Mail size={16}/> : <Check size={16}/>}{pendingNotice === item.id ? 'Сохраняем…' : item.readAt ? 'Отметить непрочитанным' : 'Отметить прочитанным'}</button>
            </div>
          </div>
        </article>;
      })}</div> : <div className="wcp-empty"><Inbox size={29}/><h3>{search ? 'Подходящих уведомлений нет' : noticeFilter === 'unread' ? 'Непрочитанных уведомлений поручений нет' : 'Уведомлений поручений пока нет'}</h3><p>{search ? 'Измените запрос или фильтр прочтения.' : summary.notices.length ? 'Откройте «Все», чтобы посмотреть прочитанные уведомления.' : 'Здесь появятся назначения, ответы и напоминания о сроках доступных вам поручений.'}</p></div>}
      {notices.length > noticeLimit && <button type="button" className="button secondary wcp-more" onClick={() => setNoticeLimit(value => value + 16)}>Ещё уведомления · {notices.length - noticeLimit}</button>}
    </section>
    <section className="wcp-section" aria-labelledby="wcp-documents-heading">
      <header className="wcp-section-heading"><div><span className="wcp-eyebrow"><FileText size={16}/>Сроки документов</span><h2 id="wcp-documents-heading">Продление и проверка</h2><p>Дата контроля — {date(summary.today)}, время Актау. Учитывается указанное в карточке поле «Действует до».</p></div><div className="wcp-filters" aria-label="Срок действия документов">
        {([{ id: 'all', label: 'Все сроки', count: summary.documents.length }, { id: 'expired', label: 'Срок истёк', count: summary.expiredCount }, { id: 'ending', label: 'До 7 дней', count: summary.endingCount }] as const).map(filter => <button type="button" key={filter.id} className={documentFilter === filter.id ? 'active' : ''} aria-pressed={documentFilter === filter.id} onClick={() => { setDocumentFilter(filter.id); setDocumentLimit(16); }}>{filter.label}<b>{filter.count}</b></button>)}
      </div></header>
      {documents.length ? <div className="wcp-list">{documents.slice(0, documentLimit).map(item => <article key={item.documentId} className={'wcp-card wcp-document status-' + item.status}>
        <div className="wcp-card-symbol"><FileClock size={22}/></div><div className="wcp-card-content">
          <div className="wcp-card-meta"><span className="wcp-kind is-document">Срок документа</span><span className={'wcp-expiry is-' + item.status}>{item.status === 'expired' ? 'Срок истёк' : item.status === 'today' ? 'Последний день — сегодня' : 'Срок заканчивается'}</span><time dateTime={item.validUntil}><CalendarDays size={15}/>Действует до {date(item.validUntil)}</time></div>
          <h3>{item.title}</h3><p className="wcp-object">{item.category}{item.category ? ' · ' : ''}{entities.get(item.entityId)?.name || 'Объект документа'}</p>
          <RecordIdentity id={item.documentId} version={item.version} workspaceId={meta.workspaceId} link/>
          <div className="wcp-actions"><OpenRecord id={item.documentId} label="Открыть документ" workspaceId={meta.workspaceId} onOpenRecord={onOpenRecord} busy={busy}/></div>
        </div>
      </article>)}</div> : <div className="wcp-empty"><FileText size={29}/><h3>{search ? 'Подходящих документов нет' : documentFilter === 'expired' ? 'Документов с истёкшим сроком нет' : documentFilter === 'ending' ? 'В ближайшие 7 дней сроки не заканчиваются' : 'Ближайших сроков документов нет'}</h3><p>{search ? 'Измените запрос или фильтр сроков.' : 'Здесь отображаются доступные документы с заполненным сроком действия, который уже прошёл или заканчивается в ближайшие семь дней.'}</p></div>}
      {documents.length > documentLimit && <button type="button" className="button secondary wcp-more" onClick={() => setDocumentLimit(value => value + 16)}>Ещё документы · {documents.length - documentLimit}</button>}
    </section>
  </section>;
}
