'use client';

import { useMemo, useState, type FormEvent } from 'react';
import { AlertCircle, CalendarDays, Check, ClipboardCheck, ExternalLink, FileText, History, Plus, Search } from 'lucide-react';
import type { Entity, FieldValue, Mutation, SectionKey, WorkspaceMeta, WorkspaceState } from '@/lib/contracts';
import type { DataReview, DataReviewInput } from '@/lib/data-review-contracts';
import { createDataReviewIndex, dataReviewEvidenceDocuments } from '@/lib/data-review-status';
import { dataReviewDateBounds, dataReviewSelectionKey as keyOf, resolveDataReviewSelection } from '@/lib/data-review-ui';
import { getAktauCalendarDate } from '@/lib/house-attention';
import { safeEvidenceUrl } from '@/lib/aktau-evidence';
import RecordIdentity from './RecordIdentity';
import { isAccountingDetailField } from '@/lib/training-utility-accounting';
import { date, Empty, Field, Modal } from './ui-helpers';

const sectionLabels: Record<SectionKey, string> = { overview: 'Общие сведения', technical: 'Технические данные', utilities: 'Инженерные системы', condition: 'Состояние', facade: 'Фасад', finance: 'Финансовые реквизиты', works: 'Сведения о работах', documents: 'Реквизиты документов', relations: 'Связи', history: 'История' };
const statusLabels = { no_review: 'Ещё не проверено', confirmed: 'Сведения подтверждены', needs_update: 'Нужны исправления', unavailable: 'Источник недоступен', changed: 'Данные изменились', overdue: 'Пора перепроверить', due_soon: 'Проверка в течение 7 дней' };
type FreshnessStatus = keyof typeof statusLabels;
const decisionLabels: Record<DataReviewInput['status'], string> = { confirmed: 'Сведения подтверждены', needs_update: 'Нужны исправления', unavailable: 'Не удалось проверить источник' };
const priority: Record<FreshnessStatus, number> = { overdue: 0, needs_update: 1, changed: 2, unavailable: 3, due_soon: 4, no_review: 5, confirmed: 6 };
const displayValue = (value: FieldValue | undefined) => value === null || value === undefined || value === '' ? 'Не заполнено' : typeof value === 'boolean' ? value ? 'Да' : 'Нет' : String(value);

function SourceText({ source }: { source: string }) {
  return safeEvidenceUrl(source) ? <a className="df-source" href={source} target="_blank" rel="noreferrer"><ExternalLink size={15}/>{source}</a> : <p className="df-source">{source || 'Источник недоступен в вашей области доступа'}</p>;
}

function currentFields(state: WorkspaceState, entity: Entity, section: SectionKey) {
  const metadata = section === 'overview' ? [
    { key: 'entity.name', label: 'Название', value: entity.name },
    { key: 'entity.address', label: 'Адрес', value: entity.address },
    { key: 'entity.description', label: 'Описание', value: entity.description },
    { key: 'entity.status', label: 'Состояние записи', value: entity.status },
    { key: 'entity.source', label: 'Источник паспорта', value: entity.source },
  ] : [];
  return [...metadata, ...(state.types.find(type => type.id === entity.typeId)?.fields || []).filter(field => field.section === section && isAccountingDetailField(entity.typeId,field.key,entity.data)).map(field => ({ key: 'data.' + field.key, label: field.label + (field.unit ? ' · ' + field.unit : ''), value: entity.data[field.key] ?? null }))];
}

function ReviewForm({ state, meta, entity, section, onSubmit, onClose, busy, error }: {
  state: WorkspaceState; meta: WorkspaceMeta; entity: Entity; section: SectionKey;
  onSubmit: (mutation: Mutation) => Promise<boolean>; onClose: () => void; busy: boolean; error: string;
}) {
  const today = getAktauCalendarDate();
  const [entityVersion, setEntityVersion] = useState(entity.version);
  const [draft, setDraft] = useState<DataReviewInput>({ entityId: entity.id, section, status: 'confirmed', source: '', checkedOn: today, nextReviewOn: null, note: '', documentIds: [] });
  const [localError, setLocalError] = useState('');
  const [attempted, setAttempted] = useState(false);
  const documents = useMemo(() => dataReviewEvidenceDocuments(state, entity.id), [state, entity.id]);
  const stale = entityVersion !== entity.version;
  const allowed = meta.canWrite && !!meta.dataReview?.createSections[entity.id]?.includes(section);
  const evidenceChanged = draft.documentIds.some(id => !documents.some(document => document.id === id));
  const nextReviewBounds = dataReviewDateBounds(draft.checkedOn);
  function patch(value: Partial<DataReviewInput>) { setDraft(previous => ({ ...previous, ...value })); setLocalError(''); }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || stale || !allowed || evidenceChanged) return;
    setAttempted(true); setLocalError('');
    if (!draft.source.trim() || !draft.note.trim()) { setLocalError('Укажите источник и опишите результат проверки.'); return; }
    if (await onSubmit({ action: 'data-review.create', entityVersion, input: draft })) onClose();
  }
  return <form className="df-review-form" onSubmit={submit}>
    <h3>Новая проверка</h3>
    <p className="df-muted">Проверяется раздел «{sectionLabels[section]}» карточки «{entity.name}», версия {entityVersion}. Результат и снимок этих сведений сохранятся в истории.</p>
    {stale && <div className="df-notice" role="status"><strong>Карточка изменилась во время проверки</strong><p>Ваш ввод сохранён. Сверьте значения выше с текущей версией {entity.version}.</p><button type="button" className="button secondary" onClick={() => { setEntityVersion(entity.version); setAttempted(false); }}>Сверил значения · версия {entity.version}</button></div>}
    {!allowed && <p className="df-error" role="alert">Право на проверку этого раздела больше недоступно.</p>}
    <fieldset disabled={busy || !allowed} className="df-form-fields">
      <Field label="Результат проверки"><select value={draft.status} onChange={event => patch({ status: event.target.value as DataReviewInput['status'] })}>{Object.entries(decisionLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
      <div className="form-grid">
        <Field label="Дата проверки *"><input required type="date" min="1900-01-01" max={today} value={draft.checkedOn} onInput={event => patch({ checkedOn: event.currentTarget.value })} onChange={event => patch({ checkedOn: event.target.value })}/></Field>
        <Field label="Следующая проверка" hint="Рабочая дата, выбранная ответственным. Нормативный интервал не назначается автоматически."><input type="date" min={nextReviewBounds.min} max={nextReviewBounds.max} value={draft.nextReviewOn || ''} onInput={event => patch({ nextReviewOn: event.currentTarget.value || null })} onChange={event => patch({ nextReviewOn: event.target.value || null })}/></Field>
      </div>
      <Field label="Источник или основание *" hint="Ссылка, название документа, реквизиты акта либо описание проведённой сверки."><input required maxLength={1500} value={draft.source} onChange={event => patch({ source: event.target.value })} placeholder="Документ, ссылка или основание проверки"/></Field>
      <Field label="Что проверено и что нужно сделать *"><textarea required rows={4} maxLength={4000} value={draft.note} onChange={event => patch({ note: event.target.value })} placeholder={draft.status === 'confirmed' ? 'Какие сведения сопоставлены с источником и что установлено' : 'Какие сведения требуют уточнения и следующий шаг'}/></Field>
      <fieldset className="df-documents"><legend>Подтверждающие документы</legend>{documents.length ? documents.map(document => <label key={document.id}><input type="checkbox" checked={draft.documentIds.includes(document.id)} onChange={event => patch({ documentIds: event.target.checked ? [...draft.documentIds, document.id] : draft.documentIds.filter(id => id !== document.id) })}/><span>{document.title}<small>{document.filename}</small></span></label>) : <p className="df-muted">Загруженных документов этого объекта нет. Основание проверки можно указать текстом или ссылкой.</p>}</fieldset>
    </fieldset>
    {evidenceChanged && <div className="df-notice" role="alert"><p>Один из выбранных документов больше недоступен. Сверьте доступные материалы перед сохранением.</p><button type="button" className="button secondary" onClick={() => patch({ documentIds: draft.documentIds.filter(id => documents.some(document => document.id === id)) })}>Убрать недоступные документы</button></div>}
    {(localError || attempted && error) && <p className="df-error" role="alert">{localError || error}</p>}
    <div className="df-actions"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>Закрыть форму</button><button type="submit" className="button primary" disabled={busy || !allowed || stale || evidenceChanged}><Check size={16}/>{busy ? 'Сохранение…' : 'Сохранить проверку'}</button></div>
  </form>;
}

function ReviewHistory({ reviews, state, meta, initialRecordId, onOpenDocument }: { reviews: DataReview[]; state: WorkspaceState; meta: WorkspaceMeta; initialRecordId?: string; onOpenDocument: (id: string) => void }) {
  return <section className="df-history"><h3><History size={19}/>История проверок <span>{reviews.length}</span></h3>
    {reviews.length ? reviews.map((review, index) => <details className="df-history-entry" key={review.id} open={review.id === initialRecordId || !initialRecordId && index === 0}>
      <summary><span><strong>{decisionLabels[review.status]}</strong><small>{date(review.checkedOn)} · {review.createdBy} · версия паспорта {review.reviewedEntityVersion}</small></span><span className="df-history-date">{review.nextReviewOn ? 'Повторить ' + date(review.nextReviewOn) : 'Следующая дата не назначена'}</span></summary>
      <div className="df-history-body"><SourceText source={review.source}/>{review.note && <p className="df-note">{review.note}</p>}
        {(review.documentsRestricted || review.fieldsRestricted) && <p className="df-muted">Часть подтверждающих сведений недоступна в вашей области доступа.</p>}
        {review.documentIds.length > 0 && <div className="df-document-links">{review.documentIds.map(id => { const document = state.documents.find(item => item.id === id); return document ? <button type="button" key={id} className="text-button" onClick={() => onOpenDocument(id)}><FileText size={15}/>{document.title}</button> : null; })}</div>}
        <details className="df-snapshot"><summary>Сведения на момент проверки</summary><dl>{review.fields.filter(field=>isAccountingDetailField(state.entities.find(entity=>entity.id===review.entityId)?.typeId || '',field.key.replace(/^data\./u,''),{resource:review.fields.find(item=>item.key==='data.resource')?.value ?? null})).map(field => <div key={field.key}><dt>{field.label}</dt><dd>{displayValue(field.value)}</dd></div>)}</dl></details>
        <RecordIdentity id={review.id} version={review.version} workspaceId={meta.workspaceId} link/>
      </div>
    </details>) : <p className="df-muted">Проверки этого раздела ещё не зафиксированы.</p>}
  </section>;
}

export default function DataFreshnessPanel({ state, meta, initialRecordId, onOpenEntity, onOpenDocument, onSubmit, busy = false, error = '', overlayActive = true }: {
  state: WorkspaceState; meta: WorkspaceMeta; initialRecordId?: string;
  onOpenEntity: (id: string) => void; onOpenRecord: (id: string) => void; onOpenDocument: (id: string) => void;
  onSubmit: (mutation: Mutation) => Promise<boolean>; busy?: boolean; error?: string; overlayActive?: boolean;
}) {
  const initial = state.dataReviews?.find(review => review.id === initialRecordId);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'attention' | FreshnessStatus>('all');
  const [selectedKey, setSelectedKey] = useState(initial ? keyOf(initial.entityId, initial.section) : '');
  const [editing, setEditing] = useState(false);
  const [limit, setLimit] = useState(30);
  const today = getAktauCalendarDate();
  const reviewIndex = useMemo(() => createDataReviewIndex(state), [state]);
  const rows = useMemo(() => state.entities.filter(entity => entity.status !== 'archived').flatMap(entity => reviewIndex.sectionsFor(entity.id)
    .filter(section => meta.isOwner || meta.role === 'owner' || meta.permissions?.[entity.id]?.read.includes(section))
    .map(section => ({ entity, section, key: keyOf(entity.id, section), ...reviewIndex.freshnessFor(entity.id, section, today) })))
    .sort((a, b) => priority[a.status] - priority[b.status] || a.entity.name.localeCompare(b.entity.name, 'ru') || sectionLabels[a.section].localeCompare(sectionLabels[b.section], 'ru')), [state, meta, today, reviewIndex]);
  const attention = rows.filter(row => ['needs_update', 'unavailable', 'changed', 'overdue'].includes(row.status)).length;
  const confirmed = rows.filter(row => row.status === 'confirmed').length;
  const planned = rows.filter(row => row.status === 'due_soon').length;
  const search = query.trim().toLocaleLowerCase('ru');
  const filtered = rows.filter(row => (filter === 'all' || filter === 'attention' && ['needs_update', 'unavailable', 'changed', 'overdue'].includes(row.status) || row.status === filter) && (!search || [row.entity.name, row.entity.id, row.entity.address, sectionLabels[row.section], row.review?.source, row.review?.note].join(' ').toLocaleLowerCase('ru').includes(search)));
  const selected = resolveDataReviewSelection(state, meta, selectedKey, today, reviewIndex);
  const selectedReviews = selected ? (state.dataReviews || []).filter(review => review.entityId === selected.entity.id && review.section === selected.section).slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt) || (state.dataReviews || []).indexOf(b) - (state.dataReviews || []).indexOf(a)) : [];
  const canCreate = selected?.canCreate;
  const close = () => { setSelectedKey(''); setEditing(false); };
  return <div className="df-page">
    <section className="panel df-intro"><div className="df-heading"><span className="df-icon"><ClipboardCheck size={25}/></span><div><h2>Актуальность паспортов</h2><p>Сверяйте сведения с источниками, фиксируйте результат и назначайте следующую проверку.</p></div></div><span className="df-asof">На {date(today)} · Актау</span></section>
    <div className="df-metrics">
      <button className="panel" onClick={() => { setFilter('attention'); setLimit(30); }}><span><AlertCircle size={18}/>Требуют повторной проверки</span><strong>{attention}</strong><small>Изменения, замечания и прошедшие даты</small></button>
      <button className="panel" onClick={() => { setFilter('due_soon'); setLimit(30); }}><span><CalendarDays size={18}/>В ближайшие 7 дней</span><strong>{planned}</strong><small>По выбранным рабочим датам</small></button>
      <button className="panel" onClick={() => { setFilter('confirmed'); setLimit(30); }}><span><ClipboardCheck size={18}/>Подтверждённая версия</span><strong>{confirmed}</strong><small>Разделы с сохранённым результатом проверки</small></button>
    </div>
    <div className="df-toolbar"><label className="df-search"><Search size={18}/><input aria-label="Найти раздел для проверки" placeholder="Объект, адрес, раздел или источник" value={query} onChange={event => { setQuery(event.target.value); setLimit(30); }}/></label><select aria-label="Актуальность сведений" value={filter} onChange={event => { setFilter(event.target.value as typeof filter); setLimit(30); }}><option value="all">Все разделы</option><option value="attention">Требуют повторной проверки</option>{Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></div>
    <p className="df-count">Найдено разделов: <b>{filtered.length}</b>. Каждая проверка относится к указанной версии отдельной карточки.</p>
    {filtered.length ? <section className="panel df-table-panel"><div className="table-scroll"><table className="data-table df-table"><thead><tr><th>Объект и раздел</th><th>Актуальность</th><th>Последняя проверка</th><th>Следующая проверка</th><th><span className="df-sr-only">Действие</span></th></tr></thead><tbody>{filtered.slice(0, limit).map(row => <tr key={row.key}><td><button type="button" className="df-object" onClick={() => { setSelectedKey(row.key); setEditing(false); }}><strong>{row.entity.name}</strong><span>{sectionLabels[row.section]}</span></button>{row.entity.address && <small>{row.entity.address}</small>}</td><td><span className={'df-badge df-status-' + row.status}>{statusLabels[row.status]}</span>{row.status === 'changed' && <small>Проверена версия {row.review?.reviewedEntityVersion} · сейчас {row.entity.version}</small>}</td><td>{row.review ? <><span>{date(row.review.checkedOn)}</span><small>{row.review.createdBy}</small></> : <span className="df-muted">Не проводилась</span>}</td><td>{row.review?.nextReviewOn ? date(row.review.nextReviewOn) : <span className="df-muted">Не назначена</span>}</td><td><button type="button" className="button secondary small" onClick={() => { setSelectedKey(row.key); setEditing(false); }}>Открыть</button></td></tr>)}</tbody></table></div></section> : <Empty title="Подходящих разделов нет" text="Измените поиск или состояние в фильтре."/>}
    {filtered.length > limit && <div className="df-more"><button className="button secondary" onClick={() => setLimit(value => value + 30)}>Показать ещё {Math.min(30, filtered.length - limit)}</button></div>}
    <p className="df-method">Проверка сохраняет источник, результат, автора и значения раздела. Изменение карточки требует новой проверки. Финансовые реквизиты паспорта проверяются отдельно от операций, банковских остатков и отчётности.</p>
    {selected && <Modal wide active={overlayActive} title={selected.entity.name + ' · ' + sectionLabels[selected.section]} onClose={close}><div className="df-detail">
      <header className="df-detail-header"><div><span className={'df-badge df-status-' + selected.status}>{statusLabels[selected.status]}</span><p className="df-muted">Текущая версия паспорта: {selected.entity.version}</p></div><button className="button secondary" onClick={() => onOpenEntity(selected.entity.id)}>Открыть паспорт</button></header>
      {selected.readOnlyReason === 'archived' && <p className="df-notice" role="status">Карточка находится в архиве. История проверок доступна для просмотра; новые проверки не создаются.</p>}
      {selected.readOnlyReason === 'historical_section' && <p className="df-notice" role="status">Этого раздела больше нет в текущем типе карточки. Сохранённые проверки и доступные снимки можно просмотреть в истории.</p>}
      {selected.readOnlyReason === 'permission' && <p className="df-muted">Раздел доступен для просмотра. Для новой проверки нужно право редактирования этого раздела.</p>}
      {selected.currentSection && <details className="df-current" open><summary>Текущие сведения раздела</summary><dl>{currentFields(state, selected.entity, selected.section).map(field => <div key={field.key}><dt>{field.label}</dt><dd>{displayValue(field.value)}</dd></div>)}</dl></details>}
      {!editing && canCreate && <button className="button primary df-new-review" onClick={() => setEditing(true)}><Plus size={17}/>Зафиксировать проверку</button>}
      {editing && canCreate && <ReviewForm key={selected.key} state={state} meta={meta} entity={selected.entity} section={selected.section} onSubmit={onSubmit} onClose={() => setEditing(false)} busy={busy} error={error}/>}
      <ReviewHistory reviews={selectedReviews} state={state} meta={meta} initialRecordId={initialRecordId} onOpenDocument={onOpenDocument}/>
    </div></Modal>}
  </div>;
}
