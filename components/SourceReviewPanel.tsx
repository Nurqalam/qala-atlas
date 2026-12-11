'use client';

import { useState } from 'react';
import { BookOpen, Download, ExternalLink, Search } from 'lucide-react';
import type { WorkspaceState } from '@/lib/contracts';
import { regulatoryRules, regulatorySources } from '@/lib/regulatory-rules';
import { SOURCE_REVIEW_DATE, sourceReviewCatalog } from '@/lib/source-review-catalog';
import { date, Empty } from './ui-helpers';

const outcomeLabels = { verified: 'Полный текст доступен', partial: 'Частичная проверка', technical_unavailable: 'Текст недоступен' };

export default function SourceReviewPanel({ state, onOpenRecord }: { state: WorkspaceState; onOpenRecord: (id: string) => void }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const queryText = query.trim().toLocaleLowerCase('ru');
  const rows = regulatorySources.map(source => ({ source, check: sourceReviewCatalog.find(item => item.sourceId === source.id), rules: regulatoryRules.filter(rule => rule.sourceIds.includes(source.id)), cases: (state.regulatoryCases || []).filter(record => record.rule.sources.some(item => item.url === source.url)) }));
  const filtered = rows.filter(row => (filter === 'all' || row.check?.outcome === filter) && (!queryText || [row.source.title, row.source.id, row.source.url, row.check?.scopeNote, ...row.rules.map(rule => rule.title)].join(' ').toLocaleLowerCase('ru').includes(queryText)));
  function download() {
    const payload = { schemaVersion: 1, title: 'QALA Atlas · проверка нормативных источников', checkedOn: SOURCE_REVIEW_DATE, exportedAt: new Date().toISOString(), scope: 'Доступность и описанный объём чтения источников. Применимость нормы к конкретному делу проверяется отдельно.', sources: rows.map(({ source, check, rules }) => ({ ...source, sourceReview: check || null, linkedRuleIds: rules.map(rule => rule.id) })) };
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = `qala-sources-${SOURCE_REVIEW_DATE}.json`; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <div className="sr-page">
    <section className="panel df-intro"><div className="df-heading"><span className="df-icon"><BookOpen size={25}/></span><div><h2>Источники и правила</h2><p>Официальные основания, результат последнего обращения к источнику и связанные правила платформы.</p></div></div><button className="button secondary" onClick={download}><Download size={17}/>Выгрузить проверку</button></section>
    <p className="sr-date-note">Проверка источников: <strong>{date(SOURCE_REVIEW_DATE)}</strong>. Доступность страницы и чтение отдельных фрагментов не подтверждают действующую редакцию целиком. Для каждого источника указан фактический объём проверки.</p>
    <div className="sr-toolbar"><label className="df-search"><Search size={18}/><input aria-label="Найти нормативный источник" placeholder="Акт, правило или предмет регулирования" value={query} onChange={event => setQuery(event.target.value)}/></label><select aria-label="Результат проверки источника" value={filter} onChange={event => setFilter(event.target.value)}><option value="all">Все источники · {rows.length}</option>{Object.entries(outcomeLabels).map(([value, label]) => <option key={value} value={value}>{label} · {rows.filter(row => row.check?.outcome === value).length}</option>)}</select></div>
    {filtered.length ? <div className="sr-list">{filtered.map(({ source, check, rules, cases }) => <article className="panel sr-card" key={source.id}>
      <div className="sr-card-header"><span className={'df-badge sr-status-' + (check?.outcome || 'partial')}>{check ? outcomeLabels[check.outcome] : 'Повторная проверка не проведена'}</span><small>{check ? date(check.checkedOn) : 'Дата не указана'}</small></div>
      <h3><a href={check?.url || source.url} target="_blank" rel="noreferrer">{source.title}</a></h3>
      <p>{check?.scopeNote || 'В справочнике сохранено основание предыдущего выпуска. Новая проверка источника ещё не зафиксирована.'}</p>
      <dl><div><dt>Дата в справочнике оснований</dt><dd>{date(source.checkedAt)}</dd></div><div><dt>Связанные правила</dt><dd>{rules.length}</dd></div><div><dt>Доступные дела</dt><dd>{cases.length}</dd></div></dl>
      <details><summary>Правила и сохранённое основание</summary>{source.effectiveNote && <p>{source.effectiveNote}</p>}<ul className="sr-rule-list">{rules.map(rule => <li key={rule.id}><strong>{rule.title}</strong><br/>{rule.sourceArticle}</li>)}</ul></details>
      {cases.length > 0 && <details><summary>Открыть связанные дела</summary><div className="sr-case-links">{cases.slice(0, 12).map(record => <button type="button" className="text-button" key={record.id} onClick={() => onOpenRecord(record.id)}>{record.title}{record.period ? ' · ' + record.period : ''} · {state.entities.find(entity => entity.id === record.entityId)?.name || record.entityId}</button>)}{cases.length > 12 && <small>Показаны первые 12 дел. Остальные доступны в разделе обязательств.</small>}</div></details>}
      <div className="sr-card-footer"><a href={check?.url || source.url} target="_blank" rel="noreferrer"><ExternalLink size={15}/>Официальный источник</a>{check?.evidenceUrls?.filter(url => url !== check.url).slice(0, 2).map((url, index) => <a key={url} href={url} target="_blank" rel="noreferrer"><ExternalLink size={15}/>Материал проверки {index + 1}</a>)}</div>
    </article>)}</div> : <Empty title="Источники не найдены" text="Измените запрос или результат проверки в фильтре."/>}
    <p className="df-method">Созданные обязательства сохраняют снимок основания своего выпуска. Обновление справочника и проверка источника не переписывают этот снимок, сроки и историю уже зарегистрированного дела.</p>
  </div>;
}
