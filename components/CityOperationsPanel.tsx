'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import { AlertTriangle, Building2, ChevronLeft, ChevronRight, Download, Focus, List, MapPin, RefreshCw, Search } from 'lucide-react';
import type { WorkspaceMeta, WorkspaceState } from '@/lib/contracts';
import type { CityObject, CityQueryResponse } from '@/lib/city-query-contracts';
import type { CityRoute } from '@/lib/city-route';
import { cityQuery } from '@/lib/city-route';
import { cityDownload, cityRequest, type CityClientOptions } from '@/lib/city-client';
import { saveCalendarDownload } from '@/lib/calendar-client';
import CityRelationsPanel from './CityRelationsPanel';
import CityIncidentsPanel from './CityIncidentsPanel';
import { useWorkspaceTransport } from './WorkspaceContext';
import { date, EntityIcon, Field, statusLabel, workLabel } from './ui-helpers';
import { incidentPriorityLabels, incidentStatusLabels, type IncidentPriority, type IncidentStatus } from '@/lib/city-incident-contracts';
import './city-operations.css';

export interface CityOperationsPanelProps {
  workspace: WorkspaceState; meta: WorkspaceMeta; route?: CityRoute;
  onRouteChange: (route: CityRoute) => void; isContextCurrent: () => boolean;
  onOpenRecord: (id: string) => void; onOpenWork?: (id: string) => void; onOpenDocument?: (id: string) => void;
  onFocus?: (object: CityObject) => void; onMapItems?: (items: CityObject[]) => void;
  bbox?: string; onRefreshWorkspace?: () => void | Promise<unknown>;
}
const emptyRoute: CityRoute = { tab: 'objects' };
export default function CityOperationsPanel({ workspace, meta, route = emptyRoute, onRouteChange, isContextCurrent, onOpenRecord, onOpenWork, onOpenDocument, onFocus, onMapItems, bbox, onRefreshWorkspace }: CityOperationsPanelProps) {
  const transport = useWorkspaceTransport();
  const [stored, setStored] = useState<{ key: string; scope: string; value: CityQueryResponse } | null>(null), [detail, setDetail] = useState<{ id: string; scope: string; value: CityQueryResponse } | null>(null);
  const [loading, setLoading] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(''), [nonce, setNonce] = useState(0), [denied, setDenied] = useState(false), [generation, setGeneration] = useState(0);
  const [cursor, setCursor] = useState(''), [previousCursors, setPreviousCursors] = useState<string[]>([]), [draftQuery, setDraftQuery] = useState(route.q || '');
  const layer = route.mapLayer || 'passports';
  const scope = JSON.stringify([meta.workspaceId, meta.membershipId, meta.organizationId, meta.permissions, meta.createPermissions]);
  const scopeRef = useRef(scope); useLayoutEffect(() => { scopeRef.current = scope; }, [scope]);
  const boundary = useRef({ generation: 0, denied: false }), mounted = useRef(true), controllers = useRef(new Set<AbortController>()), readEpoch = useRef(0), detailEpoch = useRef(0), mapEpoch = useRef(0), latestRevision = useRef(workspace.revision);
  useLayoutEffect(() => { latestRevision.current = Math.max(latestRevision.current, workspace.revision); }, [workspace.revision]);
  const current = useCallback(() => mounted.current && scopeRef.current === scope && isContextCurrent() && boundary.current.generation === generation && !boundary.current.denied, [scope, isContextCurrent, generation]);
  const denyScope = useCallback(() => {
    if (!current()) return;
    boundary.current.denied = true; readEpoch.current++; detailEpoch.current++; mapEpoch.current++;
    for (const controller of controllers.current) controller.abort(); controllers.current.clear();
    setStored(null); setDetail(null); setDenied(true); setBusy(false); setLoading(false); setError('Доступ к городским сведениям изменился. Прежние карточки и формы закрыты.'); onMapItems?.([]);
    return () => mounted.current && scopeRef.current === scope && isContextCurrent() && boundary.current.generation === generation;
  }, [current, scope, isContextCurrent, generation, onMapItems]);
  const client: CityClientOptions = { transport, current, onScopeDenied: denyScope };
  useEffect(() => { const requests = controllers.current; mounted.current = true; return () => { mounted.current = false; for (const controller of requests) controller.abort(); requests.clear(); }; }, []);
  const query = cityQuery(route, route.tab === 'summary' ? 'summary' : route.tab === 'works' ? 'works' : 'objects').toString();
  const pageQuery = query + '&limit=25' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
  const queryRef = useRef(query); useLayoutEffect(() => { queryRef.current = query; }, [query]);
  const snapshot = stored?.key === pageQuery && stored.scope === scope && stored.value.revision >= workspace.revision ? stored.value : null;
  const selected = detail && detail.id === route.objectId && detail.scope === scope && detail.value.revision >= workspace.revision ? detail.value : null;
  function change(next: Partial<CityRoute>) { if (!current()) return; setCursor(''); setPreviousCursors([]); onRouteChange({ ...route, ...next }); }
  function retry() {
    if (!mounted.current || !isContextCurrent() || scopeRef.current !== scope) return;
    if (boundary.current.denied) {
      const next = generation + 1; boundary.current = { generation: next, denied: false }; setGeneration(next); setDenied(false);
      setCursor('');setPreviousCursors([]);
      // Retry the permitted registry rather than repeatedly requesting the
      // selected record whose scope denial just cleared the whole panel.
      onRouteChange({...route,objectId:undefined,incidentId:undefined,sourceRequestId:undefined});
    }
    setNonce(value => value + 1);
  }
  const [previousQuery, setPreviousQuery] = useState(query);
  if (previousQuery !== query) { setPreviousQuery(query); setCursor(''); setPreviousCursors([]); setDraftQuery(route.q || ''); }
  useEffect(() => {
    if (!current() || route.tab === 'incidents') return;
    const controller = new AbortController(), request = ++readEpoch.current, activeRequests = controllers.current; activeRequests.add(controller);
    const valid = () => current() && !controller.signal.aborted && request === readEpoch.current && queryRef.current === query;
    const timer = window.setTimeout(() => {
      setLoading(true); setError('');
      void cityRequest<CityQueryResponse>({ transport, current: valid, onScopeDenied: denyScope }, '/api/city?' + pageQuery, { signal: controller.signal, cache: 'no-store' }).then(result => { if (result && valid() && result.revision >= latestRevision.current) { latestRevision.current = result.revision; setStored({ key: pageQuery, scope, value: result }); } }).catch(cause => { if (valid()) setError(cause instanceof Error ? cause.message : 'Не удалось загрузить городские сведения.'); }).finally(() => { controllers.current.delete(controller); if (valid()) setLoading(false); });
    }, 120);
    return () => { window.clearTimeout(timer); controller.abort(); activeRequests.delete(controller); };
  }, [current, denyScope, transport, pageQuery, scope, query, route.tab, nonce, workspace.revision]);
  useEffect(() => {
    if (!current() || !route.objectId) return;
    const controller = new AbortController(), request = ++detailEpoch.current, activeRequests = controllers.current; activeRequests.add(controller);
    const valid = () => current() && !controller.signal.aborted && request === detailEpoch.current;
    void cityRequest<CityQueryResponse>({ transport, current: valid, onScopeDenied: denyScope }, '/api/city?kind=object&objectId=' + encodeURIComponent(route.objectId), { signal: controller.signal, cache: 'no-store' }).then(result => { if (result && valid() && result.revision >= latestRevision.current) { latestRevision.current = result.revision; setDetail({ id: route.objectId!, scope, value: result }); } }).catch(cause => { if (valid()) setError(cause instanceof Error ? cause.message : 'Карточка недоступна.'); }).finally(() => controllers.current.delete(controller));
    return () => { controller.abort(); activeRequests.delete(controller); };
  }, [current, denyScope, transport, route.objectId, scope, nonce, workspace.revision]);
  useEffect(() => {
    if (!onMapItems || !current()) return;
    onMapItems([]);
    if (layer === 'none') return;
    const controller = new AbortController(), request = ++mapEpoch.current, activeRequests = controllers.current; activeRequests.add(controller);
    const valid = () => current() && !controller.signal.aborted && request === mapEpoch.current;
    const params = cityQuery(route, 'map'); params.set('limit', '200'); if (bbox) params.set('bbox', bbox);
    if (layer === 'passports' || layer === 'equipment') params.set('layer', layer); if (layer === 'works') params.set('hasWork', '1'); if (layer === 'incidents') params.set('hasIncident', '1');
    const timer = window.setTimeout(() => { void cityRequest<CityQueryResponse>({ transport, current: valid, onScopeDenied: denyScope }, '/api/city?' + params, { signal: controller.signal, cache: 'no-store' }).then(result => { if (result && valid() && result.revision >= latestRevision.current) { latestRevision.current = result.revision; onMapItems(result.items); } }).catch(cause => { if (valid()) setError(cause instanceof Error ? cause.message : 'Слой недоступен.'); }).finally(() => controllers.current.delete(controller)); }, 300);
    return () => { window.clearTimeout(timer); controller.abort(); activeRequests.delete(controller); };
  }, [current, onMapItems, denyScope, transport, query, layer, bbox, workspace.revision, nonce, route]);
  async function exportList(format: 'csv' | 'json') {
    if (!current() || busy) return;
    const controller = new AbortController(); controllers.current.add(controller); const valid = () => current() && !controller.signal.aborted;
    setBusy(true); setError('');
    try { const params = cityQuery(route, 'objects'); params.set('format', format); params.set('expectedRevision', String(latestRevision.current)); await cityDownload({ transport, current: valid, onScopeDenied: denyScope, revision: () => latestRevision.current, save: saveCalendarDownload }, '/api/city?' + params, format, controller.signal); }
    catch (cause) { if (valid()) setError(cause instanceof Error ? cause.message : 'Выгрузка не подтверждена.'); }
    finally { controllers.current.delete(controller); if (valid()) setBusy(false); }
  }
  const object = selected?.item;
  const filtered = !!(route.q || route.typeId || route.status || route.organizationId || (route.geo && route.geo !== 'all') || route.priority || route.incidentStatus || route.hasWork || route.hasIncident);
  const foldFilters = (form: ReactElement) => route.tab === 'summary' ? <details className="city-filters-disclosure" open={filtered}><summary>{filtered ? 'Фильтры · применены' : 'Фильтры'}</summary>{form}</details> : form;
  return <section className="city-operations panel" aria-label="Городские операции">
    <header className="city-operations-heading"><div><span className="aktau-kicker">РАБОЧИЕ СВЕДЕНИЯ</span><h2>Работа по городу</h2><p>Объекты, инциденты и сводка в пределах вашего доступа.</p></div><button type="button" className="button secondary" disabled={busy} onClick={retry}><RefreshCw size={16}/>Обновить</button></header>
    <nav className="city-tabs" aria-label="Работа с городом">{([{ id: 'objects', label: 'Объекты', icon: List }, { id: 'incidents', label: 'Инциденты', icon: AlertTriangle }, { id: 'summary', label: 'Сводка', icon: Building2 }] as const).map(tab => <button type="button" key={tab.id} className={route.tab === tab.id ? 'active' : ''} aria-pressed={route.tab === tab.id} onClick={() => change({ tab: tab.id })}><tab.icon size={16}/>{tab.label}</button>)}</nav>
    {onMapItems && <div className="city-layer-controls"><span>Рабочий слой карты</span>{([{ id: 'passports', label: 'Паспорта' }, { id: 'equipment', label: 'Оборудование / сети' }, { id: 'works', label: 'Активные работы' }, { id: 'incidents', label: 'Инциденты' }, { id: 'none', label: 'Скрыть рабочий слой' }] as const).map(item => <button type="button" key={item.id} aria-pressed={layer === item.id} className={layer === item.id ? 'active' : ''} onClick={() => { change({ mapLayer: item.id }); }}>{item.label}</button>)}<small>До 200 разрешённых объектов в текущем окне, до 80 меток на экране. Полный доступный список — ниже.</small></div>}
    {route.tab !== 'incidents' && foldFilters(<form className="city-filters" onSubmit={event => { event.preventDefault(); change({ q: draftQuery.trim() || undefined }); }}>
      <Field label="Поиск по рабочим сведениям"><div className="city-search"><Search size={16}/><input maxLength={160} value={draftQuery} onChange={event => setDraftQuery(event.target.value)} placeholder="Название, адрес, источник"/><button type="submit" className="button secondary small">Найти</button></div></Field>
      <Field label="Тип объекта"><select value={route.typeId || ''} onChange={event => change({ typeId: event.target.value || undefined })}><option value="">Все доступные типы</option>{snapshot?.facets.types.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></Field>
      <Field label="Состояние"><select value={route.status || ''} onChange={event => change({ status: event.target.value || undefined })}><option value="">Любое состояние</option>{snapshot?.facets.statuses.map(item => <option key={item} value={item}>{statusLabel[item as keyof typeof statusLabel] || item}</option>)}</select></Field>
      <Field label="Организация в текущей области"><select value={route.organizationId || ''} onChange={event => change({ organizationId: event.target.value || undefined })}><option value="">Все доступные организации</option>{snapshot?.facets.organizations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
      <Field label="Геопривязка"><select value={route.geo || 'all'} onChange={event => change({ geo: event.target.value as CityRoute['geo'] })}><option value="all">С привязкой и без неё</option><option value="located">С геопривязкой</option><option value="missing">Без геопривязки</option></select></Field>
      <Field label="Приоритет инцидента"><select value={route.priority || ''} onChange={event => change({ priority: event.target.value || undefined })}><option value="">Любой</option>{snapshot?.facets.priorities.map(item => <option key={item} value={item}>{({ normal: 'Обычный', high: 'Высокий', critical: 'Критический', low: 'Низкий' } as Record<string, string>)[item] || item}</option>)}</select></Field>
      <Field label="Статус инцидента"><select value={route.incidentStatus || ''} onChange={event => change({ incidentStatus: event.target.value || undefined })}><option value="">Любой</option>{snapshot?.facets.incidentStatuses.map(item => <option key={item} value={item}>{item}</option>)}</select></Field>
      <label className="city-checkbox"><input type="checkbox" checked={!!route.hasWork} onChange={event => change({ hasWork: event.target.checked || undefined })}/>Есть активная работа</label><label className="city-checkbox"><input type="checkbox" checked={!!route.hasIncident} onChange={event => change({ hasIncident: event.target.checked || undefined })}/>Есть незавершённый инцидент</label>
    </form>)}
    {error && <p className="city-error" role="alert">{error}</p>}
    {denied ? <p>Прежние сведения скрыты. Для нового чтения нажмите «Обновить».</p> : <>
      {route.tab === 'incidents' ? <CityIncidentsPanel workspace={workspace} meta={meta} route={route} onRouteChange={next => { if (current()) onRouteChange(next); }} client={client} current={current} onOpenRecord={id => { if (current()) onOpenRecord(id); }} onOpenWork={id => { if (current()) onOpenWork?.(id); }} onOpenDocument={id => { if (current()) onOpenDocument?.(id); }} onChanged={() => { if (current()) { setNonce(value => value + 1); void onRefreshWorkspace?.(); } }}/> : <>
        {loading && <p role="status">Загружаем разрешённые сведения…</p>}
        {snapshot && <p className="city-scope" title={'Ревизия ' + snapshot.revision + ' · ' + snapshot.timeZone + (Object.keys(snapshot.criteria).length ? ' · ' + Object.entries(snapshot.criteria).map(([key, value]) => key + '=' + value).join(', ') : '')}>На {date(snapshot.today)} · {snapshot.scope}{Object.keys(snapshot.criteria).length ? ' · применены фильтры' : ''}</p>}
        {snapshot && route.tab === 'summary' && <CitySummaryView snapshot={snapshot} route={route} onFilter={next => change(next)}/>}
        {snapshot && route.tab === 'works' && <><div className="city-object-list">{snapshot.workItems?.map(work => <button className="city-object-row" key={work.id} onClick={() => { if (current()) onOpenWork?.(work.id); }}><List size={18}/><span><b>{work.title}</b><small>{workspace.entities.find(item => item.id === work.entityId)?.name || 'Доступный объект'}</small></span><small>{workLabel[work.status]} · {date(work.dueDate)}</small><ChevronRight size={15}/></button>)}</div>{!snapshot.workItems?.length && <p className="city-empty">Доступных работ по выбранным фильтрам нет.</p>}<div className="city-pagination"><button className="button secondary small" disabled={!previousCursors.length || loading} onClick={() => { if (!current()) return; setCursor(previousCursors.at(-1) || ''); setPreviousCursors(items => items.slice(0, -1)); }}>Назад</button><span>Страница {previousCursors.length + 1}</span><button className="button secondary small" disabled={!snapshot.nextCursor || loading} onClick={() => { if (!current()) return; setPreviousCursors(items => [...items, cursor]); setCursor(snapshot.nextCursor || ''); }}>Далее</button></div></>}{snapshot && route.tab === 'objects' && <><div className="city-export"><span>Выдано {snapshot.items.length} записей на этой странице</span><button className="text-button" disabled={busy} onClick={() => void exportList('json')}><Download size={14}/>JSON</button><button className="text-button" disabled={busy} onClick={() => void exportList('csv')}><Download size={14}/>CSV</button></div><div className="city-object-list" aria-label="Доступные эксплуатационные объекты">{snapshot.items.map(item => <button key={item.id} type="button" className={'city-object-row ' + (route.objectId === item.id ? 'selected' : '')} onClick={() => change({ objectId: item.id })}><EntityIcon type={item.typeId}/><span><b>{item.name}</b><small>{item.datasetKind ? 'Учебные данные · ' : ''}{item.typeLabel} · {item.address || 'Адрес неизвестен'}</small><small>{item.datasetKind ? item.coordinates ? 'На учебной схеме' : 'На схеме не задано' : item.coordinates ? 'Геопривязка: ' + (item.geoSource || 'источник не указан') : 'Без геопривязки'} · {statusLabel[item.status]}</small></span><span>{item.activeWorkCount > 0 && <small>Работ: {item.activeWorkCount}</small>}{item.activeIncidentCount > 0 && <small>Инцидентов: {item.activeIncidentCount}</small>}</span><ChevronRight size={16}/></button>)}</div>{!snapshot.items.length && <p className="city-empty">Доступных записей по этим фильтрам нет. Это не означает исправность объектов или отсутствие событий за пределами вашей области.</p>}<div className="city-pagination"><button type="button" className="button secondary small" disabled={!previousCursors.length || loading} onClick={() => { if (!current()) return; setCursor(previousCursors.at(-1) || ''); setPreviousCursors(items => items.slice(0, -1)); }}><ChevronLeft size={15}/>Назад</button><span>Страница {previousCursors.length + 1}</span><button type="button" className="button secondary small" disabled={!snapshot.nextCursor || loading} onClick={() => { if (!current()) return; setPreviousCursors(items => [...items, cursor]); setCursor(snapshot.nextCursor || ''); }}>Далее<ChevronRight size={15}/></button></div></>}
      </>}
      {object && <article className="city-working-card" aria-label="Рабочая карточка объекта"><header><div><small>{object.datasetKind ? 'Учебные данные · ' : ''}{object.typeLabel}</small><h3>{object.name}</h3></div><button type="button" className="text-button" onClick={() => change({ objectId: undefined })}>Закрыть карточку</button></header><p>{object.address || 'Адрес неизвестен'} · {statusLabel[object.status]}</p><dl><div><dt>Источник</dt><dd>{object.source || 'Не указан'}</dd></div><div><dt>Обновлено</dt><dd>{date(object.updatedAt)}</dd></div><div><dt>Организация создания записи</dt><dd>{object.organizationName || 'Не установлена доступными сведениями'}</dd></div><div><dt>Геопривязка</dt><dd>{object.datasetKind ? object.coordinates ? 'Условное положение на учебной схеме' : 'На схеме не задано' : object.coordinates ? object.coordinates.join(', ') + ' · ' + (object.geoSource || 'Источник неизвестен') : 'Отсутствует.'}</dd></div></dl><div className="city-actions"><button className="button primary" onClick={() => { if (current()) onOpenRecord(object.id); }}>Открыть точный паспорт</button>{object.coordinates && onFocus && <button className="button secondary" onClick={() => { if (current()) onFocus(object); }}><Focus size={16}/>На карте</button>}<button className="button secondary" onClick={() => change({ tab: 'incidents', objectId: object.id, incidentId: undefined })}><AlertTriangle size={16}/>Инциденты / регистрация</button></div><h4>Работы</h4>{selected.works?.length ? selected.works.map(work => <button className="city-case-link" key={work.id} onClick={() => { if (current()) onOpenWork?.(work.id); }}><span>{work.title}</span><small>{workLabel[work.status]} · {date(work.dueDate)}</small><ChevronRight size={15}/></button>) : <p>Доступные работы не зарегистрированы.</p>}<h4>Инциденты</h4>{selected.incidents?.length ? selected.incidents.map(incident => <button className="city-case-link" key={incident.id} onClick={() => change({ tab: 'incidents', incidentId: incident.id })}><span>{incident.title}</span><small>{incident.status} · {incident.priority}</small><ChevronRight size={15}/></button>) : <p>Доступные инциденты не зарегистрированы.</p>}<p className="city-note">Организация создания записи не подтверждает обслуживание. Основания обслуживания показаны в зарегистрированных связях.</p><CityRelationsPanel key={object.id + scope} objectId={object.id} workspace={workspace} meta={meta} current={current} client={client} revision={selected.revision} onOpenRecord={onOpenRecord} onChanged={() => { if (current()) { setNonce(value => value + 1); void onRefreshWorkspace?.(); } }}/></article>}
    </>}
    <p className="city-note"><MapPin size={14}/>Неизвестные сведения остаются неизвестными. Географическая близость не доказывает снабжение, обслуживание или затронутость. Внутренние сроки не являются нормативными сроками аварийной службы; QALA не вызывает экстренные службы и не управляет оборудованием.</p>
  </section>;
}

function CitySummaryView({ snapshot, route, onFilter }: { snapshot: CityQueryResponse; route: CityRoute; onFilter: (next: Partial<CityRoute>) => void }) {
  const summary = snapshot.summary;
  return <div className="city-summary">{summary.trainingObjects !== undefined && <p>Учебные объекты: {summary.trainingObjects} · Рабочие объекты: {summary.operationalObjects}</p>}<div className="city-summary-metrics">
    <button onClick={() => onFilter({ tab: 'incidents', hasIncident: true })}><b>{summary.activeIncidents}</b><span>Активные инциденты</span></button>
    <button disabled={!!route.incidentDue && route.incidentDue !== 'overdue'} onClick={() => onFilter({ tab: 'incidents', hasIncident: true, incidentDue: 'overdue' })}><b>{summary.overdueIncidents}</b><span>Инциденты с прошедшим сроком</span></button>
    <button disabled={!!route.incidentDue && route.incidentDue !== 'soon'} onClick={() => onFilter({ tab: 'incidents', hasIncident: true, incidentDue: 'soon' })}><b>{summary.soonIncidents}</b><span>Инциденты со сроком в ближайшие 7 дней</span></button>
    <button disabled={!!route.workStatus && route.workStatus !== 'in_progress'} onClick={() => onFilter({ tab: 'works', workStatus: 'in_progress' })}><b>{summary.inProgressWorks}</b><span>Работы в выполнении</span></button>
    <button disabled={!!route.workStatus && route.workStatus !== 'acceptance'} onClick={() => onFilter({ tab: 'works', workStatus: 'acceptance' })}><b>{summary.awaitingReview}</b><span>Работы ждут приёмки</span></button>
    <button onClick={() => onFilter({ tab: 'objects', hasIncident: true })}><b>{summary.objectsWithIncidents}</b><span>Объекты с открытыми инцидентами</span></button>
    <button onClick={() => onFilter({ tab: 'objects' })}><b>{summary.visibleObjects}</b><span>Объектов в доступе</span></button>
    <button disabled={route.geo === 'located'} onClick={() => onFilter({ tab: 'objects', geo: 'missing' })}><b>{summary.missingObjects}</b><span>Без привязки к карте</span></button>
    <button onClick={() => onFilter({ tab: 'objects', needsReview: true })}><b>{summary.needsReview}</b><span>Объекты с подтверждённым процессом актуализации</span></button>
  </div><div className="city-summary-groups"><section><h3>Инциденты по статусу</h3>{Object.entries(summary.byStatus).map(([status, count]) => <button className="city-case-link" key={status} onClick={() => onFilter({ tab: 'incidents', hasIncident: true, incidentStatus: status })}><span>{incidentStatusLabels[status as IncidentStatus] ?? status}</span><b>{count}</b><ChevronRight size={15}/></button>)}</section><section><h3>Инциденты по приоритету</h3>{Object.entries(summary.byPriority).map(([priority, count]) => <button className="city-case-link" key={priority} onClick={() => onFilter({ tab: 'incidents', hasIncident: true, priority })}><span>{incidentPriorityLabels[priority as IncidentPriority] ?? priority}</span><b>{count}</b><ChevronRight size={15}/></button>)}</section></div><p className="city-note">Сводка считается по доступным вам сведениям и выбранным фильтрам. Ноль не означает, что проблем нет.</p></div>;
}
