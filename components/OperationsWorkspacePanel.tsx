'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Building2, ChevronLeft, ChevronRight, Download, FileText, ListChecks, RefreshCw, Save, SlidersHorizontal } from 'lucide-react';
import type { WorkspaceMeta, WorkspaceState } from '@/lib/contracts';
import type { OperationsHouse, OperationsKind, OperationsPortfolioResponse, OperationsQueueResponse } from '@/lib/operations-contracts';
import { requestStatusLabels } from '@/lib/request-contracts';
import { mandateStatusLabels, mandateTermLabels } from '@/lib/mandate-contracts';
import { dataReviewFreshnessLabels } from '@/lib/data-review-contracts';
import type { OperationsBrief, OperationsBriefsResponse, OperationsView, OperationsViewsResponse } from '@/lib/operations-saved-contracts';
import { operationsCriteria, operationsQuery, type OperationsRoute } from '@/lib/operations-route';
import { OperationsClientError, downloadOperations, operationsPending, requestOperations, sendOperationsPending, type OperationsPending } from '@/lib/operations-client';
import { saveCalendarDownload } from '@/lib/calendar-client';
import type { CityClientOptions } from '@/lib/city-client';
import { useWorkspaceTransport } from './WorkspaceContext';
import { date, Field, Modal } from './ui-helpers';
import './operations-workspace.css';

export interface OperationsWorkspacePanelProps {
  state: WorkspaceState; meta: WorkspaceMeta; organizationId?: string; route?: OperationsRoute;
  onRouteChange: (route: OperationsRoute) => void; isContextCurrent: () => boolean;
  onOpenEntity: (id: string) => void; onRefresh?: () => Promise<unknown> | void;
  onOpenLink?: (url: string) => void; onOpenEvents?: () => void;
}
const kindLabels = { request: 'Обращения', work: 'Работы и приёмка', incident: 'Инциденты', calendar: 'Календарь и планы', mandate: 'Основания полномочий', access: 'Технический доступ', 'data-review': 'Актуальность сведений' };
const attentionLabels = { overdue: 'Срок прошёл', today: 'Срок сегодня', soon: 'Ближайший срок', 'no-date': 'Нет заданного срока', unknown: 'Состояние неизвестно', upcoming: 'Предстоящие', completed: 'Подтверждённый результат' };
const responsibilityLabels = { mine: 'Требуется моё действие', colleague: 'Ожидается действие коллеги', unknown: 'Ответственность не определена' };
const sourceStatusLabels: Record<OperationsKind, Record<string, string>> = {
  request: requestStatusLabels,
  work: { planned: 'Запланировано', in_progress: 'Выполнение', acceptance: 'На приёмке', completed: 'Принято', returned: 'На доработке' },
  incident: { registered: 'Зарегистрирован', assigned: 'Назначен', in_progress: 'Выполнение', review: 'Проверка результата', closed: 'Завершён', cancelled: 'Отменён' },
  calendar: { draft: 'Черновик', active: 'Действует', paused: 'Приостановлен', archived: 'Архивный' },
  mandate: mandateStatusLabels,
  access: { current: 'Действует' },
  'data-review': dataReviewFreshnessLabels,
};
function sourceStatusLabel(kind: OperationsKind, status: string): string {
  const [state, term] = status.split(':');
  const label = sourceStatusLabels[kind][state] || 'Состояние источника уточняется';
  return kind === 'mandate' && term && term in mandateTermLabels ? label + ' · ' + mandateTermLabels[term as keyof typeof mandateTermLabels] : label;
}
type ReadValue = OperationsPortfolioResponse | OperationsQueueResponse | OperationsViewsResponse | OperationsBriefsResponse;
type Editor = { token: number; path: string; payload: Record<string, unknown>; title: string; name?: string; brief?: boolean };
const emptyRoute: OperationsRoute = {};

export default function OperationsWorkspacePanel({ state, meta, organizationId, route = emptyRoute, onRouteChange, isContextCurrent, onOpenEntity, onRefresh, onOpenLink, onOpenEvents }: OperationsWorkspacePanelProps) {
  const transport = useWorkspaceTransport();
  const tab = route.tab || 'portfolio';
  const scope = JSON.stringify([meta.workspaceId, meta.membershipId, meta.membershipVersion, meta.organizationId, organizationId, meta.permissions]);
  const [boundary, setBoundary] = useState({ scope, generation: 0 });
  const [hasExplicitInitialRoute] = useState(() => Object.keys(route).length > 0);
  const lifecycle = useRef({ scope, generation: 0, denied: false });
  const generation = boundary.generation, mounted = useRef(true), requests = useRef(new Set<AbortController>()), readEpoch = useRef(0), latestRevision = useRef(state.revision);
  useLayoutEffect(() => { lifecycle.current = { scope, generation, denied: false }; }, [scope, generation]);
  const [stored, setStored] = useState<{ key: string; generation: number; value: ReadValue } | null>(null);
  const [views, setViews] = useState<{ generation: number; value: OperationsViewsResponse } | null>(null);
  const [loading, setLoading] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState(''), [nonce, setNonce] = useState(0), [denied, setDenied] = useState(false);
  const [cursor, setCursor] = useState(''), [previous, setPrevious] = useState<string[]>([]), [editor, setEditor] = useState<Editor | null>(null), [formLocked, setFormLocked] = useState(false);
  if (boundary.scope !== scope) { setBoundary({ scope, generation: boundary.generation + 1 }); setDenied(false); setEditor(null); }
  const editorToken = useRef(0), startupApplied = useRef(false);
  useLayoutEffect(() => { latestRevision.current = Math.max(latestRevision.current, state.revision); }, [state.revision]);
  const current = useCallback(() => mounted.current && lifecycle.current.scope === scope && lifecycle.current.generation === generation && !lifecycle.current.denied && isContextCurrent(), [scope, generation, isContextCurrent]);
  const denyScope = useCallback(() => {
    if (!current()) return;
    lifecycle.current.denied = true; readEpoch.current++; editorToken.current++;
    for (const controller of requests.current) controller.abort(); requests.current.clear();
    setStored(null); setViews(null); setEditor(null); setFormLocked(false); setDenied(true); setLoading(false); setError('Доступ изменился. Прежние сведения и формы закрыты. Обновите кабинет.');
    return () => mounted.current && lifecycle.current.scope === scope && lifecycle.current.generation === generation && isContextCurrent();
  }, [current, scope, generation, isContextCurrent]);
  const client: CityClientOptions = useMemo(() => ({ transport, current, onScopeDenied: denyScope }), [transport, current, denyScope]);
  useEffect(() => { mounted.current = true; const active = requests.current; return () => { mounted.current = false; for (const controller of active) controller.abort(); active.clear(); }; }, []);
  const params = operationsQuery(route);
  if (organizationId) params.set('organizationId', organizationId);
  params.set('limit', '25'); if (cursor) params.set('cursor', cursor);
  if (tab === 'briefs') { if (route.briefId) params.set('id', route.briefId); if (route.search) params.set('q', route.search); }
  const path = '/api/operations/' + (tab === 'portfolio' ? 'portfolio' : tab === 'queue' ? 'queue' : tab === 'views' ? 'views' : 'briefs');
  const key = path + '?' + params.toString(), queryRef = useRef(key); useLayoutEffect(() => { queryRef.current = key; }, [key]);
  const [initialQueryKey] = useState(key);
  const snapshot = stored?.key === key && stored.generation === generation && stored.value.revision >= state.revision ? stored.value : null;
  const portfolio = tab === 'portfolio' ? snapshot as OperationsPortfolioResponse | null : null;
  const queue = tab === 'queue' ? snapshot as OperationsQueueResponse | null : null;
  const briefList = tab === 'briefs' ? snapshot as OperationsBriefsResponse | null : null;
  const viewList = views?.generation === generation && views.value.revision >= state.revision ? views.value : tab === 'views' ? snapshot as OperationsViewsResponse | null : null;
  const [previousKey, setPreviousKey] = useState(path + '?' + operationsQuery(route).toString());
  const filterKey = path + '?' + operationsQuery(route).toString();
  if (previousKey !== filterKey) { setPreviousKey(filterKey); setCursor(''); setPrevious([]); }
  const periodKey = JSON.stringify([scope, route.houseId, route.viewId, route.briefId, route.from, route.to]);
  const [periodDraft, setPeriodDraft] = useState({ key: periodKey, from: route.from || '', to: route.to || '' });
  if (periodDraft.key !== periodKey) setPeriodDraft({ key: periodKey, from: route.from || '', to: route.to || '' });
  const periodError = (() => {
    for (const value of [periodDraft.from, periodDraft.to]) if (value && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value + 'T00:00:00Z')) || new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) !== value)) return 'Укажите существующие календарные даты.';
    if (periodDraft.from && periodDraft.to && periodDraft.from > periodDraft.to) return 'Начало периода позже окончания. Измените одну из дат и примените период.';
    if (periodDraft.from && periodDraft.to && (Date.parse(periodDraft.to) - Date.parse(periodDraft.from)) / 86400000 + 1 > 366) return 'Выберите период не более 366 календарных дней.';
    return '';
  })();
  const periodChanged = periodDraft.from !== (route.from || '') || periodDraft.to !== (route.to || '');

  function change(next: Partial<OperationsRoute>) { if (!current()) return; startupApplied.current = true; setCursor(''); setPrevious([]); setStored(null); setError(''); onRouteChange({ ...route, ...next }); }
  function changePeriod(boundary: 'from' | 'to', value: string) { if (current()) setPeriodDraft({ ...periodDraft, [boundary]: value }); }
  function applyPeriod() { if (!current() || periodError || !periodChanged) return; change({ from: periodDraft.from || undefined, to: periodDraft.to || undefined }); }
  function openLink(url: string) { if (!current()) return; if (onOpenLink) onOpenLink(url); else window.location.assign(url.startsWith('#') ? url : new URL(url, window.location.href).hash); }
  const applyView = useCallback((view: OperationsView) => {
    if (!current() || view.applyBlocked) return;
    if (view.filters.organizationId && view.filters.organizationId !== organizationId) { setNotice('Вид относится к другой организации. Откройте её кабинет и выберите вид явно.'); return; }
    setCursor(''); setPrevious([]); setStored(null); onRouteChange({ ...view.filters, tab: 'queue', viewId: view.id });
  }, [current, onRouteChange, organizationId]);
  function refresh() {
    if (!mounted.current || !isContextCurrent() || lifecycle.current.scope !== scope) return;
    if (lifecycle.current.denied) { const next = generation + 1; lifecycle.current = { scope, generation: next, denied: false }; setBoundary({ scope, generation: next }); setDenied(false); setEditor(null); }
    readEpoch.current++;
    setCursor(''); setPrevious([]); setStored(null); setError(''); setNonce(value => value + 1); void onRefresh?.();
  }
  const reload = useCallback(async (): Promise<void> => {
    if (!current()) return;
    const controller = new AbortController(), epoch = ++readEpoch.current; requests.current.add(controller);
    const valid = () => current() && epoch === readEpoch.current && !controller.signal.aborted && queryRef.current === key;
    setLoading(true); setError('');
    try {
      const result = await requestOperations<ReadValue>({ transport, current: valid, onScopeDenied: denyScope }, key, { cache: 'no-store', signal: controller.signal });
      if (!result || !valid()) return;
      if ('membershipVersion' in result && (result.membershipVersion !== (meta.membershipVersion || 0) || result.membershipId !== (meta.membershipId || null) || result.workspaceId !== meta.workspaceId)) {
        setStored(null); setViews(null); editorToken.current++; setEditor(null); setNotice('Представительство изменилось. Загружаем действующую область перед показом данных.'); void onRefresh?.(); return;
      }
      if (result.revision < latestRevision.current) { setStored(null); setNotice('Данные уже изменились. Загрузите подтверждённую ревизию.'); return; }
      latestRevision.current = result.revision; setStored({ key, generation, value: result });
      if (tab === 'views') setViews({ generation, value: result as OperationsViewsResponse });
    } catch (cause) {
      if (!valid()) return;
      setStored(null);
      if (cause instanceof OperationsClientError && cause.status === 409) { setCursor(''); setPrevious([]); setNotice('Очередь или права изменились. Страницы сброшены; нажмите «Обновить».'); }
      setError(cause instanceof Error ? cause.message : 'Не удалось загрузить кабинет.');
    } finally { requests.current.delete(controller); if (valid()) setLoading(false); }
  }, [current, key, transport, denyScope, generation, tab, meta.membershipVersion, meta.membershipId, meta.workspaceId, onRefresh]);
  useEffect(() => {
    const timer = window.setTimeout(() => { void reload(); }, 100);
    return () => { window.clearTimeout(timer); };
  }, [reload, nonce, state.revision]);
  useEffect(() => {
    if (!current() || tab === 'views') return;
    const controller = new AbortController(), activeRequests = requests.current, initialKey = queryRef.current; activeRequests.add(controller);
    const valid = () => current() && !controller.signal.aborted;
    void requestOperations<OperationsViewsResponse>({ transport, current: valid, onScopeDenied: denyScope }, '/api/operations/views', { signal: controller.signal, cache: 'no-store' }).then(result => {
      if (!result || !valid() || result.revision < latestRevision.current) return;
      if (result.revision > latestRevision.current) { setStored(null); setNonce(value => value + 1); }
      latestRevision.current = Math.max(latestRevision.current, result.revision);
      setViews({ generation, value: result });
      if (!startupApplied.current) {
        startupApplied.current = true;
        if (!hasExplicitInitialRoute && initialKey === initialQueryKey && queryRef.current === initialQueryKey) { const initial = result.items.find(view => view.id === result.defaultViewId && !view.applyBlocked && (!view.filters.organizationId || view.filters.organizationId === organizationId)); if (initial) applyView(initial); }
      }
    }).catch(cause => { if (valid()) setNotice(cause instanceof Error ? cause.message : 'Не удалось загрузить персональные виды.'); }).finally(() => activeRequests.delete(controller));
    return () => { controller.abort(); activeRequests.delete(controller); };
  }, [current, tab, transport, denyScope, generation, organizationId, applyView, state.revision, nonce, hasExplicitInitialRoute, initialQueryKey]);
  function begin(title: string, path: string, payload: Record<string, unknown>, name?: string, brief = false) {
    if (!current()) return;
    const token = ++editorToken.current, target = path + (brief && organizationId ? '?organizationId=' + encodeURIComponent(organizationId) : ''); setFormLocked(false); setEditor({ token, path: target, payload: { expectedRevision: latestRevision.current, ...payload }, title, name, brief });
  }
  async function compare(): Promise<{ revision: number; version?: number }> {
    if (!current() || !editor) throw new Error('Форма больше недоступна.');
    const token = editor.token;
    const result = await requestOperations<OperationsViewsResponse | OperationsBriefsResponse>(client, editor.path + (editor.brief && editor.payload.id ? (editor.path.includes('?') ? '&' : '?') + 'id=' + encodeURIComponent(String(editor.payload.id)) : ''), { cache: 'no-store' });
    if (!result || !current() || editorToken.current !== token) throw new Error('Форма уже закрыта.');
    const item = 'item' in result ? result.item : result.items.find(view => view.id === editor.payload.id);
    if (editor.payload.id && !item) throw new Error('Запись больше недоступна. Черновик не был отправлен повторно.');
    latestRevision.current = Math.max(latestRevision.current, result.revision);
    return { revision: result.revision, ...(item ? { version: item.version } : {}) };
  }
  function committed(result: { revision: number; result?: { id: string | null } }, token: number) {
    if (!current() || token !== editorToken.current) return;
    latestRevision.current = Math.max(latestRevision.current, result.revision); editorToken.current++; setEditor(null); setFormLocked(false); setStored(null); setViews(null); setCursor(''); setPrevious([]); setNonce(value => value + 1); setNotice('Сохранено на ревизии ' + result.revision + '.');
    if (editor?.brief && result.result?.id) onRouteChange({ ...route, tab: 'briefs', briefId: result.result.id });
    void onRefresh?.();
  }
  async function download(format: 'csv' | 'json') {
    if (!current() || !route.briefId) return;
    const params = new URLSearchParams({ id: route.briefId, format, expectedRevision: String(latestRevision.current) }); if (organizationId) params.set('organizationId', organizationId);
    try { await downloadOperations({ ...client, revision: () => latestRevision.current, save: (blob, filename) => saveCalendarDownload(blob, filename.replace('qala-city', 'qala-brief')) }, '/api/operations/briefs?' + params, format); }
    catch (cause) { if (current()) setError(cause instanceof Error ? cause.message : 'Не удалось сохранить выгрузку.'); }
  }
  const visibleDenied = denied;
  const items = portfolio?.items || queue?.items || briefList?.items || [];
  const nextCursor = portfolio?.nextCursor || queue?.nextCursor || briefList?.page.nextCursor;
  return <section className="operations-workspace">
    <header className="ow-heading"><div><p className="op-eyebrow">Рабочий кабинет · QALA Atlas</p><h2>{meta.isOwner || meta.role === 'owner' ? 'Административный режим владельца' : 'Операционная работа председателя / управляющего'}</h2><p>{route.houseId ? 'Выбран один дом: ' + (portfolio?.items.find(house => house.id === route.houseId)?.name || route.houseId) : 'Охват: все доступные дома выбранного представительства'}</p></div><button className="button secondary" type="button" onClick={refresh}><RefreshCw size={16}/>Обновить</button></header>
    <div className="ow-scope-note">Одно точное представительство. Набор домов и фильтры не расширяют права. {snapshot && <span>Ревизия {snapshot.revision} · {'today' in snapshot ? snapshot.today : ''} · Asia/Oral</span>}</div>
    <nav className="ow-tabs" aria-label="Операционный кабинет">{([{ id: 'portfolio', label: 'Мои дома', Icon: Building2 }, { id: 'queue', label: 'Очередь действий', Icon: ListChecks }, { id: 'views', label: 'Мои виды', Icon: SlidersHorizontal }, { id: 'briefs', label: 'Оперативные сводки', Icon: FileText }] as const).map(({ id, label, Icon }) => <button type="button" className={tab === id ? 'active' : ''} key={id} onClick={() => change({ tab: id, briefId: undefined })}><Icon size={17}/>{label}</button>)}</nav>
    {!visibleDenied && <><div className="ow-filters"><Field label="Поиск"><input value={route.search || ''} maxLength={200} onChange={event => change({ search: event.target.value || undefined })} placeholder={tab === 'portfolio' ? 'Название или адрес дома' : 'Разрешённое название или ID'}/></Field>{route.houseId && <button type="button" className="button secondary" onClick={() => change({ houseId: undefined })}>Все мои дома</button>}{(tab === 'queue' || tab === 'portfolio') && <><Field label="Вид дела"><select value={route.kind || ''} onChange={event => change({ kind: event.target.value as OperationsRoute['kind'] || undefined })}><option value="">Все источники</option>{Object.entries(kindLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></Field><Field label="Ответственность"><select value={route.responsibility || 'overview'} onChange={event => change({ responsibility: event.target.value as OperationsRoute['responsibility'] })}><option value="overview">Доступный обзор</option><option value="mine">Моё действие</option></select></Field><Field label="Внимание"><select value={route.attention || ''} onChange={event => change({ attention: event.target.value as OperationsRoute['attention'] || undefined })}><option value="">Все состояния</option>{Object.entries(attentionLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></Field></>}{tab !== 'portfolio' && tab !== 'views' && <><Field label="Период с"><input type="date" value={periodDraft.from} aria-invalid={!!periodError} onChange={event => changePeriod('from', event.target.value)}/></Field><Field label="По"><input type="date" value={periodDraft.to} aria-invalid={!!periodError} onChange={event => changePeriod('to', event.target.value)}/></Field><button className="button secondary" type="button" disabled={!periodChanged || !!periodError} onClick={applyPeriod}>Применить период</button>{periodError ? <p className="ow-error" role="alert">{periodError}</p> : periodChanged && <p className="ow-note" role="status">Период изменён в черновике. Примените его для обновления очереди и сохранения вида.</p>}</>}{(tab === 'queue' || tab === 'portfolio') && <button className="button secondary" type="button" onClick={() => begin('Сохранить персональный вид', '/api/operations/views', { action: 'save', filters: { ...operationsCriteria(route), ...(organizationId ? { organizationId } : {}) } }, '')}><Save size={16}/>Сохранить вид</button>}</div>
    {tab === 'queue' && <p className="ow-note">Сроки — внутренние даты существующих процессов. «Нет заданного срока» и «Состояние неизвестно» требуют отдельной оценки. Чтение уведомления не завершает дело; полная очередь событий остаётся в «Моей работе» и в инцидентах.</p>}</>}
    {notice && <p className="ow-notice" role="status">{notice}</p>}{error && <p className="ow-error" role="alert">{error}</p>}{loading && !snapshot && !visibleDenied && <p role="status">Загружаем согласованный снимок…</p>}
    {!visibleDenied && portfolio && <><div className="ow-house-grid">{portfolio.items.map(house => <article className="panel ow-house" key={house.id}><h3>{house.name || 'Дом'}</h3>{house.address && <p>{house.address}</p>}{house.organizationName && <p className="muted">{house.organizationName}</p>}<p className="ow-sections">Доступные разделы: {house.sections.map(section => sectionTitles[section] || section).join(', ') || 'Нет доступных разделов'}</p><div className="ow-counts"><button onClick={() => change({ tab: 'queue', houseId: house.id, responsibility: 'mine', attention: undefined })}><b>{house.counts.actions}</b>Требуют реакции</button><button onClick={() => change({ tab: 'queue', houseId: house.id, attention: 'overdue' })}><b>{house.counts.overdue}</b>Срок прошёл</button><button onClick={() => change({ tab: 'queue', houseId: house.id, kind: 'work', attention: undefined })}><b>{house.counts.acceptance}</b>Ожидают приёмки</button><button disabled={!onOpenEvents} onClick={() => { if (current()) onOpenEvents?.(); }}><b>{house.counts.newEvents}</b>Новых событий</button><button onClick={() => change({ tab: 'queue', houseId: house.id, attention: 'no-date' })}><b>{house.counts.noDate}</b>Без срока</button><span><b>{house.counts.colleague}</b>Действие коллеги</span></div>{house.unknownSources.length > 0 && <p className="ow-unknown">Нет полного доступа к источникам: {house.unknownSources.map(kind => kindLabels[kind]).join(', ')}. Нулевые значения отражают только доступную часть.</p>}<div className="ow-actions"><button className="button primary" onClick={() => { if (current()) onOpenEntity(house.id); }}>Открыть дом</button><button className="button secondary" onClick={() => change({ tab: 'queue', houseId: house.id })}>Дела этого дома</button></div></article>)}</div>{!portfolio.items.length && <p className="ow-empty">Доступные дома по этому фильтру не найдены. Измените фильтр или проверьте закрепление домов и личное представительство.</p>}<p className="ow-note">Количество домов: {portfolio.total}. Географическое соседство и вложенность чужого дома не дают права на его данные.</p></>}
    {!visibleDenied && queue && <><div className="ow-queue">{queue.items.map(row => <article key={row.id} className={'panel ow-case ' + (row.attention === 'overdue' ? 'is-overdue' : '')}><div><span className="ow-tag">{kindLabels[row.kind]}</span><span className="ow-tag">{responsibilityLabels[row.responsibility]}</span><h3>{row.title}</h3><p>{row.reason}</p><p className="ow-note">{sourceStatusLabel(row.kind, row.sourceStatus)} · {attentionLabels[row.attention]}{row.dueDate ? ' · ' + date(row.dueDate) : ''}</p><small>{row.sourceId} · версия {row.sourceVersion} · {row.houseIds.length} дом(а)</small></div><button className="button primary" onClick={() => openLink(row.url)}>{row.action}</button></article>)}</div>{!queue.items.length && <p className="ow-empty">По этим фильтрам доступных действий нет. Это не подтверждение отсутствия проблем в закрытых разделах.</p>}<p className="ow-note">Доступных строк: {queue.total}. Каждая строка открывает существующий процесс с его собственными проверками полномочий и независимой приёмки.</p></>}
    {!visibleDenied && tab === 'views' && viewList && <><button className="button primary" onClick={() => begin('Новый персональный вид', '/api/operations/views', { action: 'save', filters: { ...operationsCriteria(route), ...(organizationId ? { organizationId } : {}) } }, '')}><Save size={16}/>Сохранить текущие фильтры</button>{viewList.items.length ? viewList.items.map(view => <article className="panel ow-view" key={view.id}><div><h3>{view.name}{view.isDefault ? ' · стартовый' : ''}</h3><p>Версия {view.version} · {date(view.updatedAt)}</p>{view.scopeChanged && <p className="ow-unknown">Охват изменился. Старые названия и недоступные фильтры скрыты. Явно выберите доступный охват перед изменением вида.</p>}</div><div className="ow-actions"><button className="button primary" disabled={view.applyBlocked} onClick={() => applyView(view)}>Открыть вид</button><button className="button secondary" onClick={() => begin('Изменить вид текущими фильтрами', '/api/operations/views', { action: 'save', id: view.id, version: view.version, filters: { ...operationsCriteria(route), ...(organizationId ? { organizationId } : {}) } }, view.name)}>Изменить</button><button className="button secondary" disabled={view.applyBlocked} onClick={() => begin(view.isDefault ? 'Снять стартовый вид' : 'Назначить стартовым', '/api/operations/views', { action: 'default', id: view.isDefault ? null : view.id, version: view.version })}>{view.isDefault ? 'Снять стартовый' : 'Стартовый'}</button><button className="button secondary" onClick={() => begin('Удалить персональный вид', '/api/operations/views', { action: 'delete', id: view.id, version: view.version })}>Удалить</button></div></article>) : <p className="ow-empty">Сохранённых персональных видов пока нет. Задайте фильтры очереди и нажмите «Сохранить вид».</p>}</>}
    {!visibleDenied && tab === 'briefs' && <><div className="ow-actions"><button className="button primary" onClick={() => begin('Составить оперативную сводку', '/api/operations/briefs', { action: 'draft' }, 'Оперативная сводка', true)}>Составить сводку</button>{route.briefId && <button className="button secondary" onClick={() => change({ briefId: undefined })}>К истории сводок</button>}</div><p className="ow-note">Сводка — управленческая запись QALA. Она не является юридической приёмкой, бухгалтерской формой или подтверждением соответствия нормам.</p>{briefList?.item ? <BriefDetails brief={briefList.item} onOpen={openLink} onPublish={() => begin('Зафиксировать сводку', '/api/operations/briefs', { action: 'publish', id: briefList.item!.id, version: briefList.item!.version }, undefined, true)} onNew={() => begin('Новая сводка на текущих данных', '/api/operations/briefs', { action: 'draft' }, briefList.item!.title, true)} onDownload={format => void download(format)}/> : briefList && <>{briefList.items.map(brief => <article className="panel ow-view" key={brief.id}><div><h3>{brief.number} · {brief.title}</h3><p>{brief.status === 'fixed' ? 'Зафиксирована' : 'Черновик'} · {brief.period.from} — {brief.period.to} · {brief.houseIds.length} доступных домов</p>{brief.scopeChanged && <p className="ow-unknown">Текущий доступ к охвату изменился.</p>}</div><button className="button secondary" onClick={() => change({ briefId: brief.id })}>Открыть сводку</button></article>)}{!briefList.items.length && <p className="ow-empty">Сводок по этому фильтру пока нет.</p>}</>}</>}
    {!visibleDenied && tab !== 'views' && snapshot && !route.briefId && <div className="ow-pagination"><button className="button secondary" disabled={!previous.length || loading} onClick={() => { if (!current()) return; setCursor(previous.at(-1) || ''); setPrevious(previous.slice(0, -1)); }}><ChevronLeft size={16}/>Предыдущая страница</button><span>Показано: {items.length} · страница {previous.length + 1}</span><button className="button secondary" disabled={!nextCursor || loading} onClick={() => { if (!current() || !nextCursor) return; setPrevious([...previous, cursor]); setCursor(nextCursor); }} >Следующая страница<ChevronRight size={16}/></button></div>}
    {editor && !visibleDenied && <Modal title={editor.title} wide={editor.brief} onClose={() => { if (current() && !formLocked) { editorToken.current++; setEditor(null); } }}><OperationsCommandForm key={editor.token} client={client} path={editor.path} payload={editor.payload} initialName={editor.name} brief={editor.brief && editor.payload.action === 'draft'} organizationId={organizationId} initialHouseId={route.houseId} current={current} onLock={setFormLocked} onCompare={compare} onSaved={value => committed(value, editor.token)}/></Modal>}
  </section>;
}

const sectionTitles: Record<string, string> = { overview: 'Общие сведения', technical: 'Техническая часть', utilities: 'Услуги и ресурсы', condition: 'Состояние', facade: 'Фасад и территория', finance: 'Финансы', works: 'Работы', documents: 'Документы', relations: 'Связи', history: 'История' };
function BriefDetails({ brief, onOpen, onPublish, onNew, onDownload }: { brief: OperationsBrief; onOpen: (url: string) => void; onPublish: () => void; onNew: () => void; onDownload: (format: 'csv' | 'json') => void }) {
  return <article className="panel ow-brief"><h3>{brief.number} · {brief.title}</h3><p>{brief.status === 'fixed' ? 'Зафиксирована' : 'Черновик'} · версия {brief.version} · снимок ревизии {brief.sourceRevision} · {date(brief.capturedAt)} · {brief.timeZone}</p><p>Период: {brief.period.from} — {brief.period.to} · доступных домов: {brief.houseIds.length} · автор: {brief.authorLabel}</p>{brief.scopeChanged && <p className="ow-unknown">Охват изменился. Недоступные исходные записи и их итоги исключены из текущего представления.</p>}<div className="ow-actions">{brief.status === 'draft' && <button className="button primary" onClick={onPublish}>Зафиксировать снимок</button>}<button className="button secondary" onClick={onNew}>Новая сводка</button><button className="button secondary" onClick={() => onDownload('json')}><Download size={16}/>JSON</button><button className="button secondary" onClick={() => onDownload('csv')}><Download size={16}/>CSV</button></div>{brief.rows.map((row, index) => <section className="ow-brief-row" key={row.type + ':' + row.sourceId + ':' + index}><span className="ow-tag">{{ open: 'Открытые действия', confirmed: 'Подтверждённые результаты', unresolved: 'Нерешённые дела', upcoming: 'Ближайшие сроки' }[row.section]}</span><h4>{row.title}</h4><p>{sourceStatusLabel(row.type, row.status)} · {row.dueDate ? date(row.dueDate) : 'Нет заданного срока'}</p><small>{kindLabels[row.type]} · {row.sourceId} · версия снимка {row.sourceVersion} · текущая {row.currentVersion}</small>{row.changed && <p className="ow-unknown">Исходная запись уже изменена. Зафиксированный снимок не переписан.</p>}<button className="text-button" onClick={() => onOpen(row.link)}>Открыть текущую исходную запись</button></section>)}{!brief.rows.length && <p>Разрешённых строк в выбранном периоде и охвате нет.</p>}<details><summary>История сводки</summary>{brief.history.map(item => <p key={item.version + ':' + item.action}>Версия {item.version} · {date(item.at)} · {item.action === 'fixed' ? 'Зафиксирован управленческий снимок' : 'Сохранён технический черновик'}</p>)}</details></article>;
}

function OperationsCommandForm({ client, path, payload, initialName, brief = false, organizationId, initialHouseId, current: parentCurrent, onLock, onCompare, onSaved }: { client: CityClientOptions; path: string; payload: Record<string, unknown>; initialName?: string; brief?: boolean; organizationId?: string; initialHouseId?: string; current: () => boolean; onLock: (locked: boolean) => void; onCompare: () => Promise<{ revision: number; version?: number }>; onSaved: (value: { revision: number; result?: { id: string | null } }) => void }) {
  const [base, setBase] = useState(payload), [name, setName] = useState(initialName || ''), [houseIds, setHouseIds] = useState<string[]>(initialHouseId ? [initialHouseId] : []);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Oral', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const [from, setFrom] = useState(today), [to, setTo] = useState(today), [busy, setBusy] = useState(false), [uncertain, setUncertain] = useState(false), [error, setError] = useState(''), [conflict, setConflict] = useState(false), [comparison, setComparison] = useState<{ revision: number; version?: number } | null>(null);
  const pending = useRef<OperationsPending | null>(null), mounted = useRef(true), operation = useRef(0);
  const current = useCallback(() => mounted.current && parentCurrent(), [parentCurrent]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!current() || busy || conflict) return;
    const epoch = ++operation.current;
    const valid = () => current() && epoch === operation.current;
    const input = { ...base, ...(initialName !== undefined ? brief ? { title: name, houseIds, from, to } : { name } : {}) };
    pending.current = operationsPending(path, input, pending.current);
    setBusy(true); setError(''); onLock(true);
    try {
      const result = await sendOperationsPending<{ revision: number; result?: { id: string | null } }>({ ...client, current: valid }, pending.current);
      if (!valid() || !result) return;
      pending.current = null; setUncertain(false); onLock(false); onSaved(result);
    } catch (cause) {
      if (!valid()) return;
      const unknown = !(cause instanceof OperationsClientError) || cause.outcomeUnknown;
      setUncertain(unknown);
      if (!unknown) { pending.current = null; onLock(false); }
      if (cause instanceof OperationsClientError && cause.status === 409) setConflict(true);
      setError(cause instanceof Error ? cause.message : 'Не удалось получить результат команды.');
    } finally { if (valid()) setBusy(false); }
  }
  async function compare() {
    if (!current() || busy || uncertain) return;
    const epoch = ++operation.current; setBusy(true); setError('');
    try { const value = await onCompare(); if (current() && epoch === operation.current) setComparison(value); }
    catch (cause) { if (current() && epoch === operation.current) setError(cause instanceof Error ? cause.message : 'Не удалось сверить версию.'); }
    finally { if (current() && epoch === operation.current) setBusy(false); }
  }
  return <form className="editor-form ow-command" onSubmit={event => void submit(event)}><p>Команда использует ожидаемую ревизию {String(base.expectedRevision)}{base.version !== undefined ? ', версию записи ' + String(base.version) : ''}.</p><fieldset disabled={busy || uncertain}>
    {initialName !== undefined && <Field label={brief ? 'Название сводки' : 'Имя вида'}><input required maxLength={brief ? 100 : 80} value={name} onChange={event => setName(event.target.value)}/></Field>}
    {brief && <><div className="ow-filters"><Field label="Период с"><input type="date" required value={from} max={to} onChange={event => setFrom(event.target.value)}/></Field><Field label="По"><input type="date" required value={to} min={from} onChange={event => setTo(event.target.value)}/></Field></div><HouseSelection client={client} organizationId={organizationId} selected={houseIds} onChange={setHouseIds} current={current}/><p className="ow-note">Домов выбрано явно: {houseIds.length}. Превышение предела строк или размера отклоняется сервером; уменьшите охват или период.</p></>}
    {!brief && base.filters !== undefined && <p className="ow-note">Сохраняются текущие фильтры кабинета. Вид не сохраняет разрешение: при каждом открытии проверяются действующие права.</p>}
  </fieldset>{uncertain && <p className="ow-unknown" role="status">Исход неизвестен. Ввод зафиксирован. Повтор отправит тот же ключ, данные и ожидаемую ревизию до получения определённого результата.</p>}{error && <p className="ow-error" role="alert">{error}</p>}{conflict && <div className="ow-conflict"><p>Изменения не применены поверх новой версии. Черновик сохранён.</p><button className="button secondary" type="button" disabled={busy || uncertain} onClick={compare}>Сверить текущую версию</button>{comparison && <><p>Сейчас ревизия {comparison.revision}{comparison.version !== undefined ? ', версия ' + comparison.version : ''}. Ввод формы сохранён.</p><button className="button secondary" type="button" onClick={() => { if (!current() || uncertain) return; setBase({ ...base, expectedRevision: comparison.revision, ...(comparison.version !== undefined ? { version: comparison.version } : {}) }); setConflict(false); setComparison(null); setError(''); }}>Явно использовать сверенную версию для новой команды</button></>}</div>}<button className="button primary" type="submit" disabled={busy || conflict || brief && !houseIds.length}>{busy ? 'Сохраняем…' : uncertain ? 'Уточнить исход прежней команды' : 'Подтвердить сохранение'}</button></form>;
}

function HouseSelection({ client, organizationId, selected, onChange, current }: { client: CityClientOptions; organizationId?: string; selected: string[]; onChange: (ids: string[]) => void; current: () => boolean }) {
  const [items, setItems] = useState<OperationsHouse[]>([]), [search, setSearch] = useState(''), [cursor, setCursor] = useState(''), [previous, setPrevious] = useState<string[]>([]), [nextCursor, setNextCursor] = useState<string | null>(null), [error, setError] = useState(''), [loading, setLoading] = useState(false);
  const epoch = useRef(0);
  useEffect(() => {
    const controller = new AbortController(), operation = ++epoch.current;
    const valid = () => current() && !controller.signal.aborted && operation === epoch.current;
    const params = new URLSearchParams({ limit: '25' }); if (search) params.set('search', search); if (cursor) params.set('cursor', cursor); if (organizationId) params.set('organizationId', organizationId);
    void Promise.resolve().then(() => { if (!valid()) return null; setLoading(true); setError(''); return requestOperations<OperationsPortfolioResponse>({ ...client, current: valid }, '/api/operations/portfolio?' + params, { signal: controller.signal, cache: 'no-store' }); }).then(result => { if (result && valid()) { setItems(result.items); setNextCursor(result.nextCursor); } }).catch(cause => { if (valid()) { setItems([]); setError(cause instanceof Error ? cause.message : 'Дома недоступны.'); } }).finally(() => { if (valid()) setLoading(false); });
    return () => { controller.abort(); };
  }, [search, cursor, organizationId, client, current]);
  return <fieldset className="ow-house-picker"><legend>Выберите доступные дома</legend><input aria-label="Найти дом для сводки" value={search} maxLength={200} onChange={event => { setSearch(event.target.value); setCursor(''); setPrevious([]); }}/>{loading && <p>Загружаем дома…</p>}{error && <p role="alert">{error}</p>}{items.map(house => <label key={house.id}><input type="checkbox" checked={selected.includes(house.id)} onChange={() => { if (current()) onChange(selected.includes(house.id) ? selected.filter(id => id !== house.id) : [...selected, house.id]); }}/><span>{house.name}{house.address ? ' · ' + house.address : ''}</span></label>)}<div className="ow-actions"><button type="button" className="button secondary small" disabled={!previous.length || loading} onClick={() => { if (current()) { setCursor(previous.at(-1) || ''); setPrevious(previous.slice(0, -1)); } }}>Предыдущие дома</button><button type="button" className="button secondary small" disabled={!nextCursor || loading} onClick={() => { if (current() && nextCursor) { setPrevious([...previous, cursor]); setCursor(nextCursor); } }}>Следующие дома</button></div></fieldset>;
}
