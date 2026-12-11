'use client';

import { useMemo, useState } from 'react';
import { FolderTree, Plus, Search } from 'lucide-react';
import type { Entity, WorkspaceMeta, WorkspaceState } from '@/lib/contracts';
import { houseOperationTypes, getHouseOperationParentTypeIds } from '@/lib/house-operations-catalog';
import { canCreateRecord } from '@/lib/record-creation';
import { trainingPremiseLabel } from '@/lib/training-premise-label';
import { EntityIcon, Status } from './ui-helpers';
import './record-children.css';

export default function RecordChildren({ state, meta, parent, onOpen, onCreate }: {
  state: WorkspaceState; meta?: WorkspaceMeta; parent: Entity;
  onOpen: (id: string) => void; onCreate?: (typeId: string, parentId: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [selectedType, setSelectedType] = useState('');
  const [limit, setLimit] = useState(30);
  const types = useMemo(() => [...state.types, ...houseOperationTypes.filter(type => !state.types.some(item => item.id === type.id))], [state.types]);
  const choices = types.filter(type => !['city', 'district', 'block', 'organization', 'building', 'geo_building'].includes(type.id)
    && canCreateRecord(meta, parent.id, type.id)
    && (!getHouseOperationParentTypeIds(type.id) || getHouseOperationParentTypeIds(type.id)!.includes(parent.typeId)));
  const selected = choices.find(type => type.id === selectedType);
  const direct = state.entities.filter(entity => entity.parentId === parent.id && entity.id !== parent.id);
  const term = query.trim().toLocaleLowerCase('ru');
  const found = direct.filter(entity => !term || `${trainingPremiseLabel(entity,state)} ${entity.name} ${entity.id} ${types.find(type => type.id === entity.typeId)?.label || ''}`.toLocaleLowerCase('ru').includes(term));
  const childCounts = useMemo(() => { const counts = new Map<string, number>(); for (const entity of state.entities) if (entity.parentId) counts.set(entity.parentId, (counts.get(entity.parentId) || 0) + 1); return counts; }, [state.entities]);
  return <section className="record-children" aria-label="Вложенные записи">
    <header><div><FolderTree size={20}/><h3>Вложенные записи</h3><span>{direct.length}</span></div></header>
    {!!choices.length && onCreate && <div className="record-child-create"><label><span>Что добавить в этот объект</span><select value={selected?.id || ''} onChange={event => setSelectedType(event.target.value)}><option value="">Выберите вид записи</option>{choices.map(type => <option key={type.id} value={type.id}>{type.label}</option>)}</select></label><button type="button" className="button secondary" disabled={!selected} onClick={() => selected && onCreate(selected.id, parent.id)}><Plus size={16}/>Добавить</button></div>}
    {direct.length > 6 && <label className="record-child-search"><Search size={17}/><input aria-label="Поиск вложенных записей" placeholder="Название, вид или ID" value={query} onChange={event => { setQuery(event.target.value); setLimit(30); }}/></label>}
    <div className="record-child-list">{found.slice(0, limit).map(entity => <button type="button" key={entity.id} onClick={() => onOpen(entity.id)}><EntityIcon type={entity.typeId} size={20}/><span><strong>{trainingPremiseLabel(entity,state)}</strong><small>{types.find(type => type.id === entity.typeId)?.label || entity.typeId}</small><code>{entity.id}</code></span><div><Status status={entity.status}/>{!!childCounts.get(entity.id) && <small>{childCounts.get(entity.id)} вложенных</small>}</div></button>)}</div>
    {!found.length && <p className="record-child-empty">{direct.length ? 'По запросу ничего не найдено.' : 'Вложенные записи ещё не добавлены.'}</p>}
    {found.length > limit && <button type="button" className="button secondary" onClick={() => setLimit(previous => previous + 30)}>Показать ещё · {found.length - limit}</button>}
  </section>;
}
