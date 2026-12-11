'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Activity, ArrowRight, Building2, ChevronRight, ClipboardList, Clock3, LocateFixed, Map as MapIcon, Plus } from 'lucide-react';
import { incidentPriorityLabels, incidentStatusLabels, type IncidentResponse } from '@/lib/city-incident-contracts';
import type { WorkspaceState } from '@/lib/contracts';
import { getAktauCalendarDate } from '@/lib/house-attention';
import { isHouseEntity } from '@/lib/house-scope';
import { getWorkListDeadline, getWorkListStage, workStatusLabels, type WorkListStage } from '@/lib/work-list';
import type { HomeLayout } from '@/lib/workspace-route';
import { date } from './ui-helpers';
import WorkQueue from './WorkQueue';
import { useWorkspaceTransport } from './WorkspaceContext';
import './home-preview.css';

const options = [
  { id: 'map', label: 'Карта', icon: MapIcon },
  { id: 'summary', label: 'Сводка', icon: Activity },
  { id: 'queue', label: 'Очередь работ', icon: ClipboardList },
] as const;

export function HomePreviewSwitch({ active, onSelect }: {
  active?: HomeLayout;
  onSelect: (layout: HomeLayout) => void;
}) {
  return <div className="home-switch" role="group" aria-label="Варианты главной страницы">
    <span className="home-switch-label">Варианты главной</span>
    <div className="home-switch-options">
      {options.map(({ id, label, icon: Icon }) => <button key={id} type="button" aria-pressed={id === active} onClick={() => onSelect(id)}>
        <Icon size={17} aria-hidden="true"/>{label}
      </button>)}
    </div>
  </div>;
}

const stageOrder: readonly WorkListStage[] = ['planned', 'in_progress', 'acceptance', 'returned', 'completed'];
const priorityOrder = { critical: 0, high: 1, normal: 2, low: 3 };

export default function HomePreview({ layout, state, map, busy, onSelectLayout, onOpenIncident, onOpenWork, onOpenMyWork, onOpenIncidents, onLocateHouse, onCreateWork }: {
  layout: HomeLayout;
  state: WorkspaceState;
  map?: ReactNode;
  busy: boolean;
  onSelectLayout: (layout: HomeLayout) => void;
  onOpenIncident: (id: string) => void;
  onOpenWork: (id: string) => void;
  onOpenMyWork: () => void;
  onOpenIncidents: () => void;
  onLocateHouse: (id: string) => void;
  onCreateWork?: () => void;
}) {
  const transport = useWorkspaceTransport();
  const [incidentRead, setIncidentRead] = useState<{ requestedRevision: number; result: IncidentResponse | null }>();
  const revision = state.revision;
  const needsIncidents = layout !== 'queue';
  useEffect(() => {
    if (!needsIncidents) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted;
    void transport.fetch('/api/city/incidents?active=1&limit=4&inboxLimit=1', { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        const result = response.ok ? await response.json() as IncidentResponse : null;
        if (current()) setIncidentRead({ requestedRevision: revision, result: result && result.revision >= revision ? result : null });
      })
      .catch(() => { if (current()) setIncidentRead({ requestedRevision: revision, result: null }); });
    return () => controller.abort();
  }, [needsIncidents, revision, transport]);

  if (layout === 'queue') {
    return <section className="home-queue" aria-labelledby="queue-title">
      <header className="home-preview-heading">
        <div><h1 id="queue-title">Очередь работ</h1><p>Открытые работы по доступным объектам. Найдите нужную по сроку, стадии или исполнителю.</p></div>
        <div className="home-heading-actions">
          <button type="button" className="button secondary" onClick={onOpenMyWork}><ClipboardList size={16} aria-hidden="true"/>Моя работа</button>
          {onCreateWork && <button type="button" className="button primary" disabled={busy} onClick={onCreateWork}><Plus size={17} aria-hidden="true"/>Добавить работу</button>}
        </div>
      </header>
      <WorkQueue state={state} works={state.works} onOpenWork={onOpenWork} busy={busy} showHeading={false} startWithOpen/>
    </section>;
  }

  const entities = new Map(state.entities.map(entity => [entity.id, entity]));
  const houses = state.entities.filter(entity => isHouseEntity(entity) && entity.status !== 'archived');
  const currentRead = incidentRead?.requestedRevision === revision ? incidentRead : undefined;
  const incidents = (currentRead?.result?.items ?? []).slice()
    .sort((a, b) => priorityOrder[a.priority] - priorityOrder[b.priority] || b.updatedAt.localeCompare(a.updatedAt));
  const emptyIncidents = !currentRead ? 'Загружаются открытые инциденты.' : currentRead.result
    ? 'В доступном пространстве нет открытых инцидентов.'
    : 'Реестр инцидентов временно недоступен.';
  const reports = new Map((state.workReports ?? []).map(report => [report.workId, report]));
  const today = getAktauCalendarDate();
  const work = state.works.map(item => ({
    item,
    stage: getWorkListStage(item, reports.get(item.id)),
    due: getWorkListDeadline(item),
  }));
  const open = work.filter(entry => entry.stage !== 'completed');
  const overdue = open.filter(entry => entry.due && entry.due < today);
  const incident = incidents[0];

  if (layout === 'map') {
    return <section className="home-map" aria-label="Карта с объектами и инцидентами">
      <div className="home-map-canvas">{map}</div>
      <aside className="home-map-rail" aria-label="Объекты на контроле">
        <div className="home-map-incident">
          <div className="home-section-label"><Activity size={16} aria-hidden="true"/>На контроле</div>
          {incident ? <>
            <h2>{incident.title}</h2>
            <p>{entities.get(incident.entityId)?.name || 'Объект инцидента'}</p>
            <span className="home-map-state">{incidentStatusLabels[incident.status]}</span>
            <button type="button" className="home-map-open" onClick={() => onOpenIncident(incident.id)}>Открыть инцидент<ArrowRight size={17} aria-hidden="true"/></button>
          </> : <>
            <h2>Инциденты</h2>
            <p role="status">{emptyIncidents}</p>
            <button type="button" className="home-map-open" onClick={onOpenIncidents}>Открыть журнал<ArrowRight size={17} aria-hidden="true"/></button>
          </>}
        </div>
        {houses.length > 0 && <div className="home-map-houses">
          <h2>Дома на карте</h2>
          {houses.slice(0, 5).map(house => <button key={house.id} type="button" onClick={() => onLocateHouse(house.id)}>
            <Building2 size={16} aria-hidden="true"/><span>{house.name}</span><LocateFixed size={15} aria-hidden="true"/>
          </button>)}
        </div>}
      </aside>
    </section>;
  }

  const metrics = [
    { label: 'Дома в пространстве', value: houses.length, icon: Building2 },
    { label: 'Открытые инциденты', value: currentRead?.result?.page.total ?? '—', icon: Activity },
    { label: 'Открытые работы', value: open.length, icon: ClipboardList },
    { label: 'Работы с просрочкой', value: overdue.length, icon: Clock3, warning: overdue.length > 0 },
  ];
  const priorityWorks = open.filter(entry => entry.stage === 'acceptance' || entry.stage === 'returned' || entry.due && entry.due < today)
    .sort((a, b) => Number(!!b.due && b.due < today) - Number(!!a.due && a.due < today) ||
      (a.due ?? '9999-12-31').localeCompare(b.due ?? '9999-12-31') || a.item.title.localeCompare(b.item.title, 'ru'))
    .slice(0, 4);

  return <section className="home-summary" aria-labelledby="summary-title">
    <header className="home-summary-top">
      <div className="home-summary-title">
        <div><h1 id="summary-title">Сводка по ЖКХ</h1><p>Доступные объекты и работы · <time dateTime={today}>{date(today)}</time></p></div>
        <button type="button" onClick={onOpenIncidents}>Журнал инцидентов<ArrowRight size={17} aria-hidden="true"/></button>
      </div>
      <dl className="home-metrics">
        {metrics.map(({ label, value, icon: Icon, warning }) => <div key={label} className={warning ? 'has-warning' : undefined}>
          <dt><Icon size={17} aria-hidden="true"/>{label}</dt><dd>{value}</dd>
        </div>)}
      </dl>
    </header>
    <div className="home-summary-body">
      <div className="home-summary-main">
        <section className="home-summary-panel" aria-labelledby="incidents-title">
          <h2 id="incidents-title">Открытые инциденты</h2>
          {incidents.length ? <ul>{incidents.slice(0, 4).map(item => <li key={item.id}>
            <button type="button" className="home-summary-row" onClick={() => onOpenIncident(item.id)}>
              <span className={'home-notice-icon' + (item.priority === 'critical' || item.priority === 'high' ? ' is-urgent' : '')}><Activity size={17} aria-hidden="true"/></span>
              <span><strong>{item.title}</strong><small>{entities.get(item.entityId)?.name || 'Объект инцидента'} · {incidentPriorityLabels[item.priority]} приоритет</small></span>
              <span className="home-summary-status">{incidentStatusLabels[item.status]}</span><ChevronRight size={16} aria-hidden="true"/>
            </button>
          </li>)}</ul> : <p className="home-summary-empty" role="status">{emptyIncidents}</p>}
        </section>
        <section className="home-summary-panel" aria-labelledby="needs-attention-title">
          <h2 id="needs-attention-title">Требуют внимания</h2>
          {priorityWorks.length ? <ul>{priorityWorks.map(({ item, stage, due }) => <li key={item.id}>
            <button type="button" className="home-summary-row" onClick={() => onOpenWork(item.id)}>
              <span className="home-notice-icon"><ClipboardList size={17} aria-hidden="true"/></span>
              <span><strong>{item.title}</strong><small>{entities.get(item.entityId)?.name || 'Объект работы'}{due && ' · до ' + date(due)}</small></span>
              <span className="home-summary-status">{workStatusLabels[stage]}</span><ChevronRight size={16} aria-hidden="true"/>
            </button>
          </li>)}</ul> : <p className="home-summary-empty">Нет просроченных работ, работ на приёмке или на доработке.</p>}
        </section>
      </div>
      <section className="home-summary-panel home-stages" aria-labelledby="work-stages-title">
        <h2 id="work-stages-title">Работы по стадиям</h2>
        {work.length > 0 ? <ul>{stageOrder.map(stage => {
          const count = work.filter(entry => entry.stage === stage).length;
          return <li key={stage}>
            <span>{workStatusLabels[stage]}</span><strong>{count}</strong>
            <progress aria-label={workStatusLabels[stage]} className={'home-stage-bar stage-' + stage} max={work.length} value={count}/>
          </li>;
        })}</ul> : <p className="home-summary-empty">Работы пока отсутствуют.</p>}
        <button type="button" className="home-queue-link" onClick={() => onSelectLayout('queue')}>Открыть очередь работ<ArrowRight size={17} aria-hidden="true"/></button>
      </section>
    </div>
  </section>;
}
