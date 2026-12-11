'use client';

import { useMemo, useState } from 'react';
import { Building2, CircleDot, Gauge, Landmark, List, MapPin, Network, Plus, Search } from 'lucide-react';
import type { WorkspaceState } from '@/lib/contracts';
import type { HousePassportResource } from '@/lib/house-passport-navigation';
import type { SyntheticMapFeature } from '@/lib/caspian-map';
import { getHouseNetwork, getHouseNetworkConnections, HOUSE_NETWORK_RELATION_LABELS, HOUSE_NETWORK_RESOURCE_LABELS, type HouseNetworkEdge, type HouseNetworkNode } from '@/lib/house-network';
import './house-network.css';

export interface HouseNetworkPanelProps {
  workspace?: WorkspaceState; houseId?: string; resource?: HousePassportResource | 'other'; kind?: 'meters' | 'lifts';
  selectedRecordId?: string | null; onOpenRecord?: (id: string) => void;
  onAddEquipment?: () => void; onAddConnection?: (fromId?: string) => void;
  mappedFeatures?: ReadonlyMap<string, SyntheticMapFeature>; onMap?: (featureId: string) => void;
}
const statusLabels = { active: 'В эксплуатации', attention: 'Требует внимания', planned: 'Запланировано', archived: 'В архиве' };
const validityLabels = { current: 'В периоде действия', future: 'Период не начался', ended: 'Период завершён', undated: 'Срок не указан', invalid: 'Период требует уточнения' };
const formatDate = (value?: string) => value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value.split('-').reverse().join('.') : value || '';
function NodeIcon({ node }: { node: HouseNetworkNode }) {
  const Icon = node.kind === 'house' || node.kind === 'facility' ? Building2 : node.kind === 'organization' ? Landmark : ['meter', 'hop_meter_point'].includes(node.typeId) ? Gauge : Network;
  return <Icon size={20} aria-hidden="true"/>;
}
function Period({ edge }: { edge: HouseNetworkEdge }) {
  return <span className={'hn-period hn-period-' + edge.validity}>{validityLabels[edge.validity]}{edge.validFrom || edge.validTo ? <small>{edge.validFrom ? 'с ' + formatDate(edge.validFrom) : ''}{edge.validFrom && edge.validTo ? ' ' : ''}{edge.validTo ? 'по ' + formatDate(edge.validTo) : ''}</small> : null}</span>;
}
function FlowArrow() {
  return <span className="hn-flow-arrow" aria-hidden="true"><svg viewBox="0 0 28 12"><path d="M1 6h24M20 1l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.6"/></svg></span>;
}

export default function HouseNetworkPanel({ workspace, houseId, resource, kind, selectedRecordId, onOpenRecord, onAddEquipment, onAddConnection, mappedFeatures, onMap }: HouseNetworkPanelProps) {
  const [view, setView] = useState<'scheme' | 'register'>('scheme');
  const [chosenResource, setChosenResource] = useState<HousePassportResource | 'other' | ''>('');
  const [focusState, setFocusState] = useState<{ id: string | null; external: string | null | undefined }>({ id: null, external: selectedRecordId });
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Oral', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const filterResource = resource || chosenResource || undefined;
  const model = useMemo(() => getHouseNetwork(workspace, houseId, { resource: filterResource, kind, today, mappedFeatures }), [workspace, houseId, filterResource, kind, today, mappedFeatures]);
  const byId = new Map(model.nodes.map(node => [node.id, node]));
  const focusId = focusState.external === selectedRecordId ? focusState.id : selectedRecordId;
  const focus = byId.get(focusId || '') || byId.get(selectedRecordId || '') ||
    model.nodes.find(node => node.relatedRecordIds.includes(focusId || selectedRecordId || '')) ||
    byId.get(model.equipmentIds[0] || '') || model.nodes[0];
  const connections = getHouseNetworkConnections(model, focus?.id || '');
  const search = query.trim().toLocaleLowerCase('ru');
  const equipment = model.nodes.filter(node => node.kind === 'equipment' && (!search || [node.name, node.typeLabel, node.location, ...node.attributes.map(attribute => attribute.value)].join(' ').toLocaleLowerCase('ru').includes(search)));
  const currentPage = Math.min(page, Math.max(0, Math.ceil(equipment.length / 12) - 1));
  const pageItems = equipment.slice(currentPage * 12, currentPage * 12 + 12);
  const setFocusId = (id: string | null) => setFocusState({ id, external: selectedRecordId });
  const choose = (id: string) => { setFocusId(id); setView('scheme'); };
  const renderEdge = (edge: HouseNetworkEdge, direction: 'incoming' | 'outgoing') => {
    const other = byId.get(direction === 'incoming' ? edge.fromId : edge.toId);
    if (!other) return null;
    return <article key={edge.id} className={'hn-edge hn-edge-' + edge.validity} aria-label={[byId.get(edge.fromId)?.name, HOUSE_NETWORK_RELATION_LABELS[edge.type], byId.get(edge.toId)?.name].join(' ')}>
      <button className="hn-node-button" onClick={() => choose(other.id)}><NodeIcon node={other}/><span><strong>{other.name}</strong><small>{other.typeLabel}{other.scope === 'shared' ? ' · связанный узел' : ''}</small></span></button>
      <div className="hn-edge-relation"><b>{HOUSE_NETWORK_RELATION_LABELS[edge.type]}</b>{edge.label && edge.label !== HOUSE_NETWORK_RELATION_LABELS[edge.type] && <span>{edge.label}</span>}<span className="hn-mobile-direction">От: {byId.get(edge.fromId)?.name}<br/>К: {byId.get(edge.toId)?.name}</span></div>
      <Period edge={edge}/>
      <details className="hn-evidence"><summary>Основание</summary><p>{edge.source || 'Не указано'}</p></details>
      <FlowArrow/>
    </article>;
  };

  return <section className="house-network" aria-label="Оборудование и связи">
    <header className="hn-header"><div><h3><Network size={20} aria-hidden="true"/>Оборудование и связи</h3><p>{model.totalEquipment} объектов · {model.totalEdges} связей</p></div><div className="hn-actions">{onAddEquipment && <button className="button secondary" onClick={onAddEquipment}><Plus size={15}/>Добавить оборудование</button>}{onAddConnection && houseId && <button className="button secondary" onClick={() => onAddConnection(focus?.id || houseId)}><Plus size={15}/>Добавить связь</button>}</div></header>
    <div className="hn-toolbar"><div className="hn-view-tabs" role="group" aria-label="Вид оборудования"><button aria-pressed={view === 'scheme'} onClick={() => setView('scheme')}><Network size={16}/>Схема связей</button><button aria-pressed={view === 'register'} onClick={() => setView('register')}><List size={16}/>Реестр</button></div>{!resource && kind !== 'lifts' && <label className="hn-resource">Система<select value={chosenResource} onChange={event => { setChosenResource(event.target.value as typeof chosenResource); setFocusId(null); setPage(0); }}><option value="">Все системы</option>{Object.entries(HOUSE_NETWORK_RESOURCE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>}</div>
    {model.truncated && <p className="hn-note">Показано {model.equipmentIds.length} из {model.totalEquipment} объектов и {model.edges.length} из {model.totalEdges} связей. Выберите систему для уточнения списка.</p>}
    {!model.equipmentIds.length ? <div className="hn-empty"><Network size={26}/><b>Оборудование не добавлено</b><p>{kind === 'meters' ? 'Добавьте прибор и свяжите его с участком сети или домом.' : kind === 'lifts' ? 'Добавьте лифт и обслуживающую организацию.' : 'Добавьте ввод, участок сети, прибор учёта или оборудование.'}</p></div> : view === 'scheme' && focus ? <>
      <label className="hn-focus-select">Узел схемы<select value={focus.id} onChange={event => setFocusId(event.target.value)}>{model.nodes.map(node => <option key={node.id} value={node.id}>{node.name} · {node.typeLabel}</option>)}</select></label>
      <div className="hn-scheme">
        <div className="hn-side hn-incoming"><h4>Входящие связи <span>{connections.incoming.length}</span></h4>{connections.incoming.slice(0, 4).map(edge => renderEdge(edge, 'incoming'))}{!connections.incoming.length && <p className="hn-side-empty">Не добавлены</p>}{connections.incoming.length > 4 && <details className="hn-more"><summary>Ещё {connections.incoming.length - 4}</summary>{connections.incoming.slice(4).map(edge => renderEdge(edge, 'incoming'))}</details>}</div>
        <article className="hn-focus"><div className="hn-focus-title"><NodeIcon node={focus}/><span><small>{focus.typeLabel}</small><h4>{focus.name}</h4></span></div><div className="hn-focus-status"><CircleDot size={13}/>{statusLabels[focus.status]}{focus.scope === 'shared' && <span>Связанный узел</span>}</div>{focus.resource && <p className="hn-resource-name">{HOUSE_NETWORK_RESOURCE_LABELS[focus.resource]}</p>}{focus.location && <dl><div><dt>Расположение</dt><dd>{focus.location}</dd></div></dl>}{focus.attributes.length > 0 && <dl>{focus.attributes.map(attribute => <div key={attribute.label}><dt>{attribute.label}</dt><dd>{attribute.value}</dd></div>)}</dl>}{focus.boundary && <dl><div><dt>Граница ответственности / учёта</dt><dd>{focus.boundary}</dd></div></dl>}
          {mappedFeatures && !focus.mapId && focus.kind === 'equipment' && <p className="hn-note">На схеме не задано</p>}
          <div className="hn-focus-actions">
            {onOpenRecord && <button className="button secondary" onClick={() => onOpenRecord(focus.id)}>Открыть карточку</button>}
            {onMap && focus.mapId && <button className="hn-text-button" onClick={() => onMap(focus.mapId!)}><MapPin size={14}/>На общей карте</button>}
            {onAddConnection && <button className="hn-text-button" onClick={() => onAddConnection(focus.id)}><Plus size={14}/>Добавить связь</button>}
            {onOpenRecord && focus.relatedRecordIds.map(id => <button key={id} className="hn-text-button" onClick={() => onOpenRecord(id)}>{workspace?.entities.find(entity => entity.id === id)?.name || 'Данные оборудования'}</button>)}
          </div>
        </article>
        <div className="hn-side hn-outgoing"><h4>Исходящие связи <span>{connections.outgoing.length}</span></h4>{connections.outgoing.slice(0, 4).map(edge => renderEdge(edge, 'outgoing'))}{!connections.outgoing.length && <p className="hn-side-empty">Не добавлены</p>}{connections.outgoing.length > 4 && <details className="hn-more"><summary>Ещё {connections.outgoing.length - 4}</summary>{connections.outgoing.slice(4).map(edge => renderEdge(edge, 'outgoing'))}</details>}</div>
      </div>
    </> : <>
      <label className="hn-search"><Search size={17}/><input value={query} onChange={event => { setQuery(event.target.value); setPage(0); }} placeholder="Название, номер, модель или расположение" aria-label="Поиск оборудования"/></label>
      <div className="hn-register">{pageItems.map(node => <article key={node.id}><div className="hn-register-title"><NodeIcon node={node}/><span><h4>{node.name}</h4><small>{node.typeLabel}{node.resource ? ' · ' + HOUSE_NETWORK_RESOURCE_LABELS[node.resource] : ''}{node.scope === 'shared' ? ' · связанный узел' : ''}</small></span></div><span className="hn-register-status">{statusLabels[node.status]}</span>{node.location && <p>{node.location}</p>}<div className="hn-register-actions"><button className="hn-text-button" onClick={() => choose(node.id)}>Показать связи</button>{onOpenRecord && <button className="hn-text-button" onClick={() => onOpenRecord(node.id)}>Карточка</button>}</div></article>)}</div>
      {!equipment.length && <p className="hn-note">Оборудование не найдено.</p>}{equipment.length > 12 && <nav className="hn-pagination" aria-label="Страницы оборудования"><button disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Предыдущая</button><span>{currentPage + 1} / {Math.ceil(equipment.length / 12)}</span><button disabled={(currentPage + 1) * 12 >= equipment.length} onClick={() => setPage(currentPage + 1)}>Следующая</button></nav>}
    </>}
  </section>;
}
