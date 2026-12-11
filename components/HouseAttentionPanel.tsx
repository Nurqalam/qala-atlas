'use client';

import { useState } from 'react';
import { CalendarDays, ChevronRight, Clock3 } from 'lucide-react';
import type { WorkspaceState } from '@/lib/contracts';
import { getHouseAttention, houseAttentionBucketLabels, houseAttentionCategoryLabels, type HouseAttentionBucket, type HouseAttentionItem } from '@/lib/house-attention';
import './house-attention.css';

export interface HouseAttentionPanelProps {
  workspace?: WorkspaceState;
  houseId?: string;
  now?: Date | string;
  onOpenItem?: (item: HouseAttentionItem) => void;
}

const dateLabel = (value: string) => value.split('-').reverse().join('.');
const bucketOrder: HouseAttentionBucket[] = ['overdue', 'today', 'upcoming'];

export default function HouseAttentionPanel({ workspace, houseId, now, onOpenItem }: HouseAttentionPanelProps) {
  const summary = getHouseAttention(workspace, houseId, { now });
  const [filter, setFilter] = useState<HouseAttentionBucket | 'all'>('all');
  const [expanded, setExpanded] = useState(false);
  const filtered = summary.items.filter(item => filter === 'all' || item.bucket === filter);
  const shown = expanded ? filtered : filtered.slice(0, 6);
  const setView = (value: HouseAttentionBucket | 'all') => { setFilter(value); setExpanded(false); };

  function itemContent(item: HouseAttentionItem) {
    return <><span className={'ha-date ha-' + item.bucket}><time dateTime={item.dueDate}>{dateLabel(item.dueDate)}</time><small>{item.bucket === 'today' ? 'Сегодня' : item.bucket === 'overdue' ? 'Срок прошёл' : `Через ${item.daysRemaining} дн.`}</small></span><span className="ha-item-body"><span className="ha-item-tags"><span>{houseAttentionCategoryLabels[item.category]}</span>{item.shared && <span>Связанный объект</span>}</span><b>{item.title}</b><small>{item.entityName !== item.title ? item.entityName + ' · ' : ''}{item.detail}</small></span>{onOpenItem && <ChevronRight size={18} aria-hidden="true"/>}</>;
  }

  return <section className="house-attention" aria-label="Сроки и обслуживание">
    <header><div><CalendarDays size={20} aria-hidden="true"/><h3>Сроки и обслуживание</h3></div><span>На {dateLabel(summary.today)}</span></header>
    {summary.items.length > 0 ? <>
      <div className="ha-filters" role="group" aria-label="Период сроков"><button type="button" aria-pressed={filter === 'all'} onClick={() => setView('all')}>Все <b>{summary.items.length}</b></button>{bucketOrder.map(bucket => <button type="button" key={bucket} aria-pressed={filter === bucket} onClick={() => setView(bucket)}>{houseAttentionBucketLabels[bucket]} <b>{summary.counts[bucket]}</b></button>)}</div>
      <ul className="ha-list">{shown.map(item => <li key={item.id}>{onOpenItem ? <button className="ha-item" type="button" onClick={() => onOpenItem(item)} aria-label={`Открыть: ${item.title}, ${item.detail}, ${dateLabel(item.dueDate)}`}>{itemContent(item)}</button> : <div className="ha-item">{itemContent(item)}</div>}</li>)}</ul>
      {!filtered.length && <p className="ha-empty">В этом периоде сроков нет.</p>}
      {filtered.length > 6 && <button type="button" className="ha-more" onClick={() => setExpanded(value => !value)}>{expanded ? 'Свернуть список' : `Показать все (${filtered.length})`}</button>}
    </> : <p className="ha-empty"><Clock3 size={18} aria-hidden="true"/>{summary.scheduledCount ? 'В ближайшие 30 дней сроков нет.' : 'Сроки не указаны.'}</p>}
  </section>;
}
