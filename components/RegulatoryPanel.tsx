'use client';

import { useMemo, useState, type FormEvent } from 'react';
import { Bell, BookOpen, CalendarDays, Check, ClipboardCheck, ExternalLink, FileText, Link2, Plus, Search, ShieldCheck, Upload } from 'lucide-react';
import type { Mutation, WorkspaceMeta, WorkspaceState } from '@/lib/contracts';
import type { RegulatoryCase, RegulatoryCaseInput, RegulatoryEvent, RegulatoryMutation, RegulatoryPermissions } from '@/lib/regulatory-contracts';
import { regulatoryStatusLabels } from '@/lib/regulatory-contracts';
import { regulatoryRules, regulatorySources, type RegulatoryDomain, type RegulatoryRule } from '@/lib/regulatory-rules';
import { periodHasEnded, reportingControlDate } from '@/lib/regulatory-calendar';
import { regulatoryEvidenceDocuments } from '@/lib/regulatory-evidence';
import { getAktauCalendarDate } from '@/lib/house-attention';
import { getHousePassportDescendants } from '@/lib/house-passport-navigation';
import { assignmentForOrganization, isOrganizationAssignmentActive, organizationAssignmentAllows } from '@/lib/organization-assignments';
import { isHouseEntity } from '@/lib/house-scope';
import { date, Empty, Field, Modal } from './ui-helpers';
import RecordIdentity from './RecordIdentity';
import RegulatoryReadiness from './RegulatoryReadiness';
import './regulatory.css';

export interface RegulatoryPanelProps {
  state: WorkspaceState;
  meta: WorkspaceMeta;
  initialEntityId?: string;
  defaultCreateEntityId?: string;
  initialRecordId?: string;
  onSubmit: (mutation: Mutation) => Promise<boolean>;
  onOpenRecord: (id: string) => void;
  onOpenDocument: (id: string) => void;
  onUpload?: (entityId: string) => void;
  busy?: boolean;
  error?: string;
  compact?: boolean;
  overlayActive?: boolean;
}

const domainLabels: Record<RegulatoryDomain, string> = { housing: 'Управление домом', finance: 'Финансы и отчётность', meetings: 'Собрания и решения', utilities: 'Коммунальные услуги', safety: 'Безопасность', privacy: 'Данные и доступ', documents: 'Документы и передача' };
const eventLabels: Record<RegulatoryEvent['action'], string> = { created: 'Поставлено на контроль', updated: 'Описание уточнено', prepared: 'Материалы подготовлены', provided: 'Предоставление зафиксировано', closed: 'Внутренняя проверка завершена', not_applicable: 'Неприменимость зафиксирована', reopened: 'Контроль возобновлён', rescheduled: 'Рабочий план изменён' };
type AdvanceStep = Extract<RegulatoryMutation, { action: 'regulatory.advance' }>['step'];
type CaseAction = AdvanceStep | 'update' | 'reschedule';
const actionLabels: Record<CaseAction, string> = { prepare: 'Подготовить материалы', provide: 'Зафиксировать предоставление', close: 'Завершить внутреннюю проверку', not_applicable: 'Указать неприменимость', reopen: 'Возобновить контроль', update: 'Изменить описание и связи', reschedule: 'Изменить рабочий срок' };
const actionHints: Record<AdvanceStep, string> = {
  prepare: 'Выберите документы, составленные по этому обязательству, и опишите результат подготовки.',
  provide: 'Укажите состоявшуюся передачу: дату, способ, получателей и подтверждающий документ.',
  close: 'Зафиксируйте результат внутренней проверки и приложите её основание.',
  not_applicable: 'Опишите, почему правило не применяется к этому объекту или событию, и приложите подтверждение.',
  reopen: 'Укажите причину возврата на контроль. Прежние материалы сохранятся в истории; новые подготовка и предоставление фиксируются повторно.',
};
const noPermissions: RegulatoryPermissions = { edit: false, prepare: false, provide: false, close: false, reopen: false, exclude: false, reschedule: false };
const isTerminal = (record: RegulatoryCase) => record.status === 'closed' || record.status === 'not_applicable';
const normalized = (value: string) => value.toLocaleLowerCase('ru').trim();

function availableAction(action: CaseAction, permissions: RegulatoryPermissions) {
  return permissions[action === 'update' ? 'edit' : action === 'not_applicable' ? 'exclude' : action];
}
function defaultPeriod(rule: RegulatoryRule | undefined, today: string) {
  if (!rule || rule.deadline.calculation === 'manual') return '';
  if (rule.deadline.calculation === 'annual-report') return String(Number(today.slice(0, 4)) - 1);
  const first = new Date(today.slice(0, 7) + '-01T00:00:00Z');
  first.setUTCMonth(first.getUTCMonth() - 1);
  return first.toISOString().slice(0, 7);
}
function allowedOrganizations(state: WorkspaceState, meta: WorkspaceMeta, entityId: string, rule: RegulatoryRule | undefined) {
  if (!rule || !entityId || !(meta.isOwner || meta.role === 'owner')) return [];
  const now = meta.regulatory?.generatedAt || new Date().toISOString();
  return state.entities.filter(entity => {
    if (entity.typeId !== 'organization' || entity.status === 'archived') return false;
    const assignment = assignmentForOrganization(state, entity.id);
    return !!assignment && isOrganizationAssignmentActive(assignment, now) && organizationAssignmentAllows(state, entity.id, entityId, rule.requiredSection, now);
  });
}
function canUpload(meta: WorkspaceMeta, entityId: string) {
  return meta.canWrite && (meta.isOwner || meta.role === 'owner' || meta.permissions?.[entityId]?.edit.includes('documents'));
}

/** Construct one local scope lookup for the supplied visible state, including malformed-tree boundaries. */
function contextWorks(state: WorkspaceState, entityId: string) {
  const entities = new Map(state.entities.map(entity => [entity.id, entity]));
  const nearestHouse = (id: string) => {
    const seen = new Set<string>(); let current = entities.get(id);
    while (current && !seen.has(current.id)) { if (isHouseEntity(current)) return current.id; seen.add(current.id); current = current.parentId ? entities.get(current.parentId) : undefined; }
    return null;
  };
  const house = nearestHouse(entityId);
  if (house) return state.works.filter(work => nearestHouse(work.entityId) === house);
  const descendants = new Set(getHousePassportDescendants(state, entityId).map(entity => entity.id));
  return state.works.filter(work => descendants.has(work.entityId) && nearestHouse(work.entityId) === null);
}

type ContextLinks = Pick<RegulatoryCaseInput, 'instructionId' | 'workId' | 'meetingId'>;
function ContextSelectors({ state, entityId, value, onChange }: { state: WorkspaceState; entityId: string; value: ContextLinks; onChange: (patch: Partial<ContextLinks>) => void }) {
  const works = useMemo(() => contextWorks(state, entityId), [state, entityId]);
  const instructions = state.governanceInstructions?.filter(item => item.entityId === entityId) || [];
  const meetings = state.governanceMeetings?.filter(item => item.entityId === entityId) || [];
  return <fieldset className="reg-block"><legend>Связанные процессы</legend><div className="form-grid">
    <Field label="Поручение"><select value={value.instructionId || ''} onChange={e => onChange({ instructionId: e.target.value || null })}><option value="">Без поручения</option>{instructions.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></Field>
    <Field label="Работа"><select value={value.workId || ''} onChange={e => onChange({ workId: e.target.value || null })}><option value="">Без работы</option>{works.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></Field>
    <Field label="Собрание"><select value={value.meetingId || ''} onChange={e => onChange({ meetingId: e.target.value || null })}><option value="">Без собрания</option>{meetings.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></Field>
  </div></fieldset>;
}

function Sources({ sources, article }: { sources: Array<{ title: string; url: string; checkedAt: string; effectiveNote?: string }>; article: string }) {
  return <div className="reg-sources"><p>{article}</p>{sources.map(source => <div key={source.url}><a href={source.url} target="_blank" rel="noreferrer"><ExternalLink size={15}/><span>{source.title}</span></a><small>Редакция проверена {date(source.checkedAt)}</small>{source.effectiveNote && <p>{source.effectiveNote}</p>}</div>)}</div>;
}

function RuleDetail({ rule, onCreate }: { rule: RegulatoryRule; onCreate?: () => void }) {
  return <div className="reg-detail editor-form"><header><div className="reg-labels"><span>{domainLabels[rule.domain]}</span><span>{rule.scope === 'aktau' ? 'Актау' : 'Республика Казахстан'}</span></div><h3>{rule.title}</h3><p className="reg-prose">{rule.summary}</p></header>
    <dl className="reg-facts"><div><dt>Ответственный</dt><dd>{rule.actor}</dd></div><div><dt>Когда возникает</dt><dd>{rule.trigger}</dd></div><div><dt>Срок</dt><dd>{rule.deadline.label}</dd></div></dl>
    <section><h4>К каким случаям относится</h4><p className="reg-prose">{rule.applicability}</p></section>
    <section><h4>Подтверждающие материалы</h4><ul className="reg-list">{rule.evidence.map(item => <li key={item}>{item}</li>)}</ul></section>
    {!!rule.limits.length && <section><h4>Условия применения</h4><ul className="reg-list">{rule.limits.map(item => <li key={item}>{item}</li>)}</ul></section>}
    <section><h4>Нормативное основание</h4><Sources sources={regulatorySources.filter(source => rule.sourceIds.includes(source.id))} article={rule.sourceArticle}/></section>
    <p className="reg-muted">Редакция правила: {rule.version}{rule.automationFromPeriod ? '. Расчёт отчётного срока доступен начиная с периода ' + rule.automationFromPeriod + '.' : ''}</p>
    {onCreate && <button className="button primary" onClick={onCreate}><Plus size={16}/>Поставить на контроль</button>}
  </div>;
}

function CreateCaseForm({ state, meta, entityIds, initialEntityId, initialRuleId, onSubmit, onClose, busy, error }: Pick<RegulatoryPanelProps, 'state' | 'meta' | 'onSubmit' | 'error'> & { entityIds: string[]; initialEntityId?: string; initialRuleId?: string; onClose: () => void; busy: boolean }) {
  const [draft, setDraft] = useState<RegulatoryCaseInput>(() => {
    const possible = initialRuleId ? entityIds.filter(id => meta.regulatory?.createRuleIds[id]?.includes(initialRuleId)) : entityIds;
    const entityId = initialEntityId && possible.includes(initialEntityId) ? initialEntityId : possible[0] || '';
    const ruleId = initialRuleId || meta.regulatory?.createRuleIds[entityId]?.[0] || '';
    const rule = regulatoryRules.find(item => item.id === ruleId), period = defaultPeriod(rule, getAktauCalendarDate());
    return { entityId, ruleId, period, triggerDate: null, dueDate: rule ? reportingControlDate(rule.deadline.calculation, period, rule.automationFromPeriod) || '' : '', deadlineBasis: rule && rule.deadline.calculation !== 'manual' ? rule.deadline.label + '. ' + rule.sourceArticle : '', internalDueDate: null, applicabilityBasis: '', details: '', responsibleOrganizationId: meta.isOwner || meta.role === 'owner' ? null : meta.organizationId || null, instructionId: null, workId: null, meetingId: null, remindDays: 3 };
  });
  const [localError, setLocalError] = useState('');
  const rule = regulatoryRules.find(item => item.id === draft.ruleId), automatic = rule?.deadline.calculation !== 'manual';
  const allowedRules = regulatoryRules.filter(item => meta.regulatory?.createRuleIds[draft.entityId]?.includes(item.id));
  const organizations = useMemo(() => allowedOrganizations(state, meta, draft.entityId, rule), [state, meta, draft.entityId, rule]);
  const owner = meta.isOwner || meta.role === 'owner';
  const allowed = !!meta.regulatory?.createRuleIds[draft.entityId]?.includes(draft.ruleId);
  const duplicate = automatic && state.regulatoryCases?.find(item => item.entityId === draft.entityId && item.rule.id === draft.ruleId && item.period === draft.period);
  function change(patch: Partial<RegulatoryCaseInput>) { setDraft(current => ({ ...current, ...patch })); }
  function changeRule(ruleId: string, entityId = draft.entityId) {
    const next = regulatoryRules.find(item => item.id === ruleId), period = defaultPeriod(next, getAktauCalendarDate());
    change({ entityId, ruleId, period, triggerDate: null, dueDate: next ? reportingControlDate(next.deadline.calculation, period, next.automationFromPeriod) || '' : '', deadlineBasis: next && next.deadline.calculation !== 'manual' ? next.deadline.label + '. ' + next.sourceArticle : '', responsibleOrganizationId: owner ? null : meta.organizationId || null, instructionId: null, workId: null, meetingId: null });
  }
  async function save(event: FormEvent) {
    event.preventDefault(); if (!allowed || busy || duplicate) return;
    setLocalError('');
    if (await onSubmit({ action: 'regulatory.create', input: draft })) onClose();
    else setLocalError('Карточка не создана. Введённые данные сохранены; проверьте сообщение и выбранный период.');
  }
  return <form className="editor-form reg-form" onSubmit={event => void save(event)}><fieldset className="reg-fields" disabled={busy || !entityIds.length}>
    <div className="form-grid"><Field label="Объект *"><select required value={draft.entityId} onChange={e => changeRule(meta.regulatory?.createRuleIds[e.target.value]?.includes(draft.ruleId) ? draft.ruleId : meta.regulatory?.createRuleIds[e.target.value]?.[0] || '', e.target.value)}>{entityIds.map(id => <option key={id} value={id}>{state.entities.find(entity => entity.id === id)?.name || id}</option>)}</select></Field><Field label="Обязательство *"><select required value={draft.ruleId} onChange={e => changeRule(e.target.value)}>{allowedRules.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></Field></div>
    {rule && <div className="reg-note"><BookOpen size={19}/><div><b>{rule.deadline.label}</b><p>{rule.applicability}</p><small>{rule.sourceArticle}</small></div></div>}
    <div className="form-grid">{automatic ? <Field label="Отчётный период *" hint={rule?.automationFromPeriod ? 'Первый доступный период: ' + rule.automationFromPeriod : undefined}><input required type={rule?.deadline.calculation === 'monthly-report' ? 'month' : 'number'} min={rule?.automationFromPeriod} max={rule?.deadline.calculation === 'annual-report' ? '2099' : '2099-12'} step={1} value={draft.period} onChange={e => change({ period: e.target.value, dueDate: rule ? reportingControlDate(rule.deadline.calculation, e.target.value, rule.automationFromPeriod) || '' : '' })}/></Field> : <Field label="Дата события *" hint={rule?.trigger}><input required type="date" value={draft.triggerDate || ''} onChange={e => change({ triggerDate: e.target.value || null })}/></Field>}
    <Field label="Контрольная дата *" hint={automatic ? 'Рассчитывается по отчётному периоду.' : 'Рассчитайте по событию, применимой норме и календарю.'}><input required readOnly={automatic} type="date" value={draft.dueDate} onChange={e => change({ dueDate: e.target.value })}/></Field></div>
    {duplicate && <p className="reg-warning" role="status">Обязательство за этот период уже зарегистрировано: {duplicate.title}. Откройте существующую карточку в реестре.</p>}
    <Field label="Основание контрольной даты *"><textarea rows={2} required maxLength={1500} value={draft.deadlineBasis} onChange={e => change({ deadlineBasis: e.target.value })} placeholder="Пункт нормы, дата события и порядок расчёта срока"/></Field>
    <Field label="Почему правило применяется к объекту *"><textarea rows={3} required maxLength={1500} value={draft.applicabilityBasis} onChange={e => change({ applicabilityBasis: e.target.value })} placeholder="Укажите период управления, договор, полномочия или конкретное событие"/></Field>
    <Field label="Задача и пояснения"><textarea rows={3} maxLength={4000} value={draft.details} onChange={e => change({ details: e.target.value })}/></Field>
    <div className="form-grid"><Field label="Внутренний рабочий срок" hint="Используется для планирования; контрольная дата сохраняется."><input type="date" value={draft.internalDueDate || ''} onChange={e => change({ internalDueDate: e.target.value || null })}/></Field><Field label="Напомнить за, дней"><input type="number" required min={0} max={90} step={1} value={draft.remindDays} onChange={e => change({ remindDays: Number(e.target.value) })}/></Field></div>
    {owner ? <Field label="Ответственная организация" hint="В списке организации с действующим закреплением объекта и раздела."><select value={draft.responsibleOrganizationId || ''} onChange={e => change({ responsibleOrganizationId: e.target.value || null })}><option value="">Владелец кабинета</option>{organizations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field> : <p className="reg-note">Ответственная организация: {meta.organizationName || state.entities.find(item => item.id === meta.organizationId)?.name || 'Ваша организация'}</p>}
    <ContextSelectors state={state} entityId={draft.entityId} value={draft} onChange={change}/>
  </fieldset>{!allowed && <p className="reg-error">Создание для выбранного объекта сейчас недоступно. Проверьте закрепление и полномочия.</p>}{(localError || error) && <p className="reg-error" role="alert">{error || localError}</p>}<div className="reg-actions"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>Закрыть форму</button><button type="submit" className="button primary" disabled={busy || !allowed || !!duplicate || !draft.dueDate}><Plus size={16}/>Поставить на контроль</button></div></form>;
}

function EvidencePicker({ state, selected, onChange, record, meta, onUpload, onOpenDocument, disabled }: Pick<RegulatoryPanelProps, 'state' | 'meta' | 'onUpload' | 'onOpenDocument'> & { selected: string[]; onChange: (ids: string[]) => void; record: RegulatoryCase; disabled: boolean }) {
  const [query, setQuery] = useState('');
  const documents = useMemo(() => regulatoryEvidenceDocuments(state, record), [state, record]);
  const visible = documents.filter(item => normalized(item.title + ' ' + item.filename + ' ' + item.id).includes(normalized(query)));
  const missing = selected.filter(id => !documents.some(item => item.id === id));
  return <fieldset className="reg-evidence" disabled={disabled}><legend>Подтверждающие файлы · {selected.length} / 30</legend>
    <div className="reg-actions">{onUpload && canUpload(meta, record.entityId) && <button type="button" className="button secondary" onClick={() => onUpload(record.entityId)}><Upload size={16}/>Загрузить файл</button>}<input className="reg-search-input" aria-label="Найти подтверждающий файл" placeholder="Название файла или ID" value={query} onChange={e => setQuery(e.target.value)}/></div>
    {missing.length > 0 && <div className="reg-warning">Часть выбранных файлов больше недоступна. Уберите их из выбора перед продолжением.<button type="button" className="text-button" onClick={() => onChange(selected.filter(id => !missing.includes(id)))}>Убрать недоступные файлы ({missing.length})</button></div>}
    <div className="reg-evidence-options">{visible.slice(0, 80).map(document => <div key={document.id}><label><input type="checkbox" checked={selected.includes(document.id)} disabled={!selected.includes(document.id) && selected.length >= 30} onChange={e => onChange(e.target.checked ? [...selected, document.id] : selected.filter(id => id !== document.id))}/><span><b>{document.title}</b><small>{document.filename} · {state.entities.find(entity => entity.id === document.entityId)?.name || document.entityId}</small></span></label><button type="button" className="icon-button" aria-label={'Открыть файл «' + document.title + '»'} onClick={() => onOpenDocument(document.id)}><FileText size={17}/></button></div>)}</div>
    {!visible.length && <p className="reg-muted">{query ? 'Файлы не найдены. Измените поиск.' : 'Загрузите подтверждающий документ, затем выберите его здесь.'}</p>}{visible.length > 80 && <p className="reg-muted">Показаны первые 80 файлов. Уточните поиск.</p>}
    <p className="reg-muted">Показаны файлы объекта и его дома. Для общего документа сначала укажите связь с этой карточкой или её процессом в библиотеке документов.</p>
  </fieldset>;
}

function DocumentButtons({ ids, state, onOpenDocument }: Pick<RegulatoryPanelProps, 'state' | 'onOpenDocument'> & { ids: string[] }) {
  const documents = new Map(state.documents.map(item => [item.id, item]));
  return <div className="reg-document-links">{[...new Set(ids)].map(id => { const document = documents.get(id); return document ? <button type="button" key={id} className="button secondary" onClick={() => onOpenDocument(id)}><FileText size={16}/>{document.title}</button> : <span className="reg-muted" key={id}>Файл недоступен</span>; })}</div>;
}

function CaseActionForm({ state, meta, record, action, onSubmit, onClose, onOpenDocument, onUpload, busy, error }: Pick<RegulatoryPanelProps, 'state' | 'meta' | 'onSubmit' | 'onOpenDocument' | 'onUpload' | 'error'> & { record: RegulatoryCase; action: CaseAction; onClose: () => void; busy: boolean }) {
  const [version, setVersion] = useState(record.version), [reviewRequired, setReviewRequired] = useState(false), [localError, setLocalError] = useState('');
  const [comment, setComment] = useState(''), [occurredOn, setOccurredOn] = useState(getAktauCalendarDate()), [documentIds, setDocumentIds] = useState<string[]>([]), [channel, setChannel] = useState(''), [recipientGroup, setRecipientGroup] = useState('');
  const [details, setDetails] = useState(record.details), [applicabilityBasis, setApplicabilityBasis] = useState(record.applicabilityBasis), [links, setLinks] = useState<ContextLinks>({ instructionId: record.instructionId, workId: record.workId, meetingId: record.meetingId });
  const [internalDueDate, setInternalDueDate] = useState(record.internalDueDate || ''), [remindDays, setRemindDays] = useState(record.remindDays);
  const permissions = meta.regulatory?.cases[record.id] || noPermissions, allowed = availableAction(action, permissions), stale = version !== record.version;
  const advance = action !== 'update' && action !== 'reschedule';
  const latestOccurrence = record.events.reduce((latest, event) => event.occurredOn && event.occurredOn > latest ? event.occurredOn : latest, '');
  const periodEnd = action === 'prepare' && record.rule.calculation === 'monthly-report' ? reportingControlDate('monthly-report', record.period)?.replace(/20$/, '01') || '' : action === 'prepare' && record.rule.calculation === 'annual-report' ? String(Number(record.period) + 1) + '-01-01' : '';
  const minDate = [latestOccurrence, periodEnd || '', action === 'provide' ? record.preparedOn || '' : action === 'close' ? record.providedOn || record.preparedOn || '' : ''].sort().at(-1) || undefined;
  const missingEvidence = advance && action !== 'reopen' && documentIds.length === 0;
  async function submit(event: FormEvent) {
    event.preventDefault(); if (!allowed || stale || reviewRequired || busy || missingEvidence) return;
    setLocalError('');
    const mutation: RegulatoryMutation = action === 'update' ? { action: 'regulatory.update', id: record.id, version, details, applicabilityBasis, ...links, reason: comment } : action === 'reschedule' ? { action: 'regulatory.reschedule', id: record.id, version, internalDueDate: internalDueDate || null, remindDays, reason: comment } : { action: 'regulatory.advance', id: record.id, version, step: action, comment, occurredOn, documentIds, ...(action === 'provide' ? { channel, recipientGroup } : {}) };
    if (await onSubmit(mutation)) onClose();
    else { setLocalError('Действие не выполнено. Введённые данные сохранены.'); setReviewRequired(true); }
  }
  return <form className="reg-action-form reg-form" onSubmit={event => void submit(event)}><h4>{actionLabels[action]}</h4>
    {(stale || reviewRequired) && <div className="reg-warning" role="status"><b>{stale ? 'Карточка изменилась' : 'Проверьте данные перед повторным действием'}</b><p>Ваш ввод сохранён. Текущая версия: {record.version}; состояние: {regulatoryStatusLabels[record.status]}.</p>{action === 'update' && <details open><summary>Текущие описание и связи</summary><p>Применимость: {record.applicabilityBasis}</p><p>Описание: {record.details || 'Не заполнено'}</p><p>Поручение: {record.instructionId || 'Не связано'} · Работа: {record.workId || 'Не связана'} · Собрание: {record.meetingId || 'Не связано'}</p></details>}{action === 'reschedule' && <p>Текущий рабочий срок: {date(record.internalDueDate)}. Напоминание: за {record.remindDays} дн.</p>}<button type="button" className="button secondary" disabled={busy || !allowed} onClick={() => { setVersion(record.version); setReviewRequired(false); setLocalError(''); }}>Сверил данные · использовать версию {record.version}</button></div>}
    {!allowed && <p className="reg-warning">Действие больше недоступно при текущем состоянии или полномочиях. Введённый текст остаётся в форме.</p>}
    <fieldset className="reg-fields" disabled={busy || !allowed}>
      {action === 'update' && <><Field label="Почему правило применяется к объекту *"><textarea required maxLength={1500} rows={3} value={applicabilityBasis} onChange={e => setApplicabilityBasis(e.target.value)}/></Field><Field label="Задача и пояснения"><textarea maxLength={4000} rows={3} value={details} onChange={e => setDetails(e.target.value)}/></Field><ContextSelectors state={state} entityId={record.entityId} value={links} onChange={patch => setLinks(current => ({ ...current, ...patch }))}/></>}
      {action === 'reschedule' && <><p className="reg-note">Контрольная дата: {date(record.dueDate)}. Изменение рабочего плана сохраняет её и историю напоминаний.</p><div className="form-grid"><Field label="Внутренний рабочий срок" hint="Пустое поле убирает отдельный рабочий срок."><input type="date" value={internalDueDate} onChange={e => setInternalDueDate(e.target.value)}/></Field><Field label="Напомнить за, дней"><input required type="number" min={0} max={90} step={1} value={remindDays} onChange={e => setRemindDays(Number(e.target.value))}/></Field></div></>}
      {advance && <><p className="reg-note">{actionHints[action]}</p><Field label="Дата состоявшегося действия *"><input required type="date" min={minDate} max={getAktauCalendarDate()} value={occurredOn} onChange={e => setOccurredOn(e.target.value)}/></Field></>}
      {action === 'provide' && <div className="form-grid"><Field label="Способ предоставления *"><input required maxLength={500} value={channel} onChange={e => setChannel(e.target.value)} placeholder="Канал передачи, реквизиты отправления"/></Field><Field label="Получатели *"><input required maxLength={300} value={recipientGroup} onChange={e => setRecipientGroup(e.target.value)} placeholder="Организация или группа получателей"/></Field></div>}
      <Field label={advance ? 'Результат и основание *' : 'Причина изменения *'}><textarea required rows={3} maxLength={1500} value={comment} onChange={e => setComment(e.target.value)}/></Field>
      {advance && <EvidencePicker state={state} meta={meta} record={record} selected={documentIds} onChange={setDocumentIds} onUpload={onUpload} onOpenDocument={onOpenDocument} disabled={busy || !allowed}/>}
    </fieldset>{(error || localError) && <p role="alert" className="reg-error">{error || localError}</p>}<div className="reg-actions"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>Закрыть действие</button><button type="submit" className="button primary" disabled={busy || !allowed || stale || reviewRequired || missingEvidence}><Check size={16}/>Зафиксировать</button></div>
  </form>;
}

function CaseDetail({ state, meta, record, onSubmit, onOpenRecord, onOpenDocument, onUpload, busy, error }: Pick<RegulatoryPanelProps, 'state' | 'meta' | 'onSubmit' | 'onOpenRecord' | 'onOpenDocument' | 'onUpload' | 'error'> & { record: RegulatoryCase; busy: boolean }) {
  const [action, setAction] = useState<CaseAction | null>(null);
  const permissions = meta.regulatory?.cases[record.id] || noPermissions;
  const entity = state.entities.find(item => item.id === record.entityId);
  const organization = state.entities.find(item => item.id === record.responsibleOrganizationId)?.name || meta.organizationRefs?.find(item => item.id === record.responsibleOrganizationId)?.name;
  const links = [record.instructionId && { id: record.instructionId, kind: 'Поручение', title: state.governanceInstructions?.find(item => item.id === record.instructionId)?.title }, record.workId && { id: record.workId, kind: 'Работа', title: state.works.find(item => item.id === record.workId)?.title }, record.meetingId && { id: record.meetingId, kind: 'Собрание', title: state.governanceMeetings?.find(item => item.id === record.meetingId)?.title }].filter((item): item is { id: string; kind: string; title: string | undefined } => !!item);
  const today = getAktauCalendarDate(), overdue = !isTerminal(record) && record.dueDate < today;
  return <div className="editor-form reg-detail"><header><div className="reg-labels"><span className={'reg-status reg-status-' + record.status}>{regulatoryStatusLabels[record.status]}</span>{record.period && <span>Период: {record.period}</span>}{overdue && <span className="reg-overdue">Контрольная дата прошла</span>}</div><h3>{record.title}</h3><button type="button" className="text-button" onClick={() => onOpenRecord(record.entityId)}><Link2 size={15}/>{entity?.name || record.entityId}</button><RecordIdentity id={record.id} version={record.version} workspaceId={meta.workspaceId} link/></header>
    <dl className="reg-facts"><div><dt>Контрольная дата</dt><dd className={overdue ? 'reg-overdue' : ''}>{date(record.dueDate)}</dd></div><div><dt>Внутренний рабочий срок</dt><dd>{date(record.internalDueDate)}</dd></div><div><dt>Напоминание</dt><dd>За {record.remindDays} дн.</dd></div><div><dt>Ответственный</dt><dd>{record.responsibleOrganizationId ? organization || 'Закреплённая организация' : 'Владелец кабинета'}</dd></div><div><dt>Дата события</dt><dd>{date(record.triggerDate)}</dd></div><div><dt>Редакция правила</dt><dd>{record.rule.version}</dd></div></dl>
    <section><h4>Основание и задача</h4><p className="reg-prose"><b>Контрольная дата:</b> {record.deadlineBasis}</p><p className="reg-prose"><b>Применимость:</b> {record.applicabilityBasis}</p>{record.details && <p className="reg-prose">{record.details}</p>}<p className="reg-muted">Рабочий срок можно менять с указанием причины. Контрольная дата сохраняется в карточке.</p></section>
    <section><h4>Материалы и предоставление</h4><dl className="reg-facts"><div><dt>Подготовлены</dt><dd>{date(record.preparedOn)}</dd></div><div><dt>Предоставлены</dt><dd>{date(record.providedOn)}</dd></div><div><dt>Внутренняя проверка</dt><dd>{date(record.closedOn)}</dd></div></dl><DocumentButtons ids={record.documentIds} state={state} onOpenDocument={onOpenDocument}/>{record.deliveryChannel && <p className="reg-prose"><b>{record.deliveryChannel}</b><br/>Получатели: {record.recipientGroup}</p>}<DocumentButtons ids={record.deliveryDocumentIds} state={state} onOpenDocument={onOpenDocument}/>{!record.documentIds.length && !record.deliveryDocumentIds.length && <p className="reg-muted">Текущие подтверждающие материалы ещё не выбраны.</p>}{record.documentsRestricted && <p className="reg-warning">Часть материалов ограничена вашими полномочиями.</p>}</section>
    {!!links.length && <section><h4>Связанные процессы</h4>{links.map(link => <button type="button" className="reg-linked-record" key={link.id} onClick={() => onOpenRecord(link.id)}><Link2 size={18}/><span><b>{link.title || link.id}</b><small>{link.kind}</small></span></button>)}</section>}{record.linksRestricted && <p className="reg-muted">Часть связей недоступна при текущих полномочиях.</p>}
    <section><h4>Действия по карточке</h4>{!action && <div className="reg-actions">{(Object.keys(actionLabels) as CaseAction[]).filter(item => availableAction(item, permissions)).map(item => <button type="button" key={item} className={'button ' + (['prepare', 'provide', 'close'].includes(item) ? 'primary' : 'secondary')} disabled={busy} onClick={() => setAction(item)}>{actionLabels[item]}</button>)}</div>}
      {!action && !Object.values(permissions).some(Boolean) && <p className="reg-muted">Для этой карточки доступен просмотр.</p>}
      {record.status === 'open' && !periodHasEnded(record, today) && <p className="reg-note">Подготовку отчёта можно зафиксировать после окончания выбранного периода.</p>}
      {record.status === 'prepared' && record.rule.requiresDelivery && <p className="reg-note">Перед внутренним завершением зарегистрируйте предоставление и приложите его подтверждение.</p>}
      {action && <CaseActionForm key={record.id + ':' + action} state={state} meta={meta} record={record} action={action} onSubmit={onSubmit} onClose={() => setAction(null)} onOpenDocument={onOpenDocument} onUpload={onUpload} busy={busy} error={error}/>}
    </section>
    <details className="reg-history"><summary>История действий · {record.events.length}</summary><div>{[...record.events].reverse().map(event => <article key={event.id}><div className="reg-labels"><b>{eventLabels[event.action]}</b><span>{date(event.occurredOn || event.at)}</span></div><p className="reg-prose">{event.comment}</p>{event.channel && <p className="reg-muted">{event.channel} · {event.recipientGroup}</p>}{event.action === 'rescheduled' && <p className="reg-muted">Рабочий срок: {date(event.previousInternalDueDate)} → {date(event.internalDueDate)}</p>}<DocumentButtons ids={event.documentIds} state={state} onOpenDocument={onOpenDocument}/><small>{event.actor} · Зарегистрировано {date(event.at)}</small></article>)}</div></details>
    <details className="reg-history"><summary>Норма и источники на момент создания</summary><p className="reg-prose">{record.rule.deadlineLabel}</p><Sources sources={record.rule.sources} article={record.rule.sourceArticle}/></details>
  </div>;
}

export default function RegulatoryPanel({ state, meta, initialEntityId, defaultCreateEntityId, initialRecordId, onSubmit, onOpenRecord, onOpenDocument, onUpload, busy = false, error, compact = false, overlayActive = true }: RegulatoryPanelProps) {
  const [tab, setTab] = useState<'cases' | 'rules' | 'readiness'>('cases'), [query, setQuery] = useState(''), [filter, setFilter] = useState('active'), [domain, setDomain] = useState('all');
  const [selection, setSelection] = useState({ requestedId: initialRecordId, id: initialRecordId || null as string | null }), [selectedRule, setSelectedRule] = useState<string | null>(null), [creating, setCreating] = useState<{ ruleId?: string } | null>(null), [limit, setLimit] = useState(24);
  if (selection.requestedId !== initialRecordId) setSelection({ requestedId: initialRecordId, id: initialRecordId || null });
  const selected = selection.id;
  function setSelected(id: string | null) { setSelection({ requestedId: initialRecordId, id }); }
  const entities = useMemo(() => new Map(state.entities.map(item => [item.id, item])), [state.entities]);
  const scope = useMemo(() => initialEntityId ? new Set(getHousePassportDescendants(state, initialEntityId).map(item => item.id)) : null, [state, initialEntityId]);
  const records = (state.regulatoryCases || []).filter(item => !scope || scope.has(item.entityId));
  const createEntityIds = Object.keys(meta.regulatory?.createRuleIds || {}).filter(id => entities.has(id) && (!scope || scope.has(id)) && meta.regulatory!.createRuleIds[id].length > 0);
  const availableRuleIds = new Set(createEntityIds.flatMap(id => meta.regulatory?.createRuleIds[id] || []));
  const today = getAktauCalendarDate(), active = records.filter(item => !isTerminal(item)), overdueIds = new Set(active.filter(item => item.dueDate < today || !!item.internalDueDate && item.internalDueDate < today).map(item => item.id));
  const items = records.filter(item => (filter === 'all' || (filter === 'active' ? !isTerminal(item) : filter === 'overdue' ? overdueIds.has(item.id) : item.status === filter)) && normalized(item.title + ' ' + item.period + ' ' + item.id + ' ' + (entities.get(item.entityId)?.name || '')).includes(normalized(query))).sort((a, b) => Number(isTerminal(a)) - Number(isTerminal(b)) || a.dueDate.localeCompare(b.dueDate) || a.title.localeCompare(b.title, 'ru'));
  const rules = regulatoryRules.filter(rule => (domain === 'all' || domain === rule.domain) && normalized(rule.title + ' ' + rule.summary + ' ' + rule.actor + ' ' + rule.sourceArticle).includes(normalized(query)));
  const record = state.regulatoryCases?.find(item => item.id === selected), rule = regulatoryRules.find(item => item.id === selectedRule);
  function create(ruleId?: string) { setSelectedRule(null); setCreating({ ruleId }); }
  function changeTab(next: typeof tab) { setTab(next); setQuery(''); setLimit(24); }
  return <section className={'reg-panel' + (compact ? ' reg-compact' : '')}><header className="reg-heading"><div>{compact ? <h2>Обязательства и сроки</h2> : <h1>Обязательства и сроки</h1>}<p>Основания, документы, предоставление и внутренний контроль по каждому объекту.</p></div>{createEntityIds.length > 0 && <button className="button primary" disabled={busy} onClick={() => create()}><Plus size={17}/>Поставить на контроль</button>}</header>
    <div className="reg-metrics"><button onClick={() => { changeTab('cases'); setFilter('active'); }}><b>{active.length}</b><span>На контроле</span></button><button className={overdueIds.size ? 'reg-metric-attention' : ''} onClick={() => { changeTab('cases'); setFilter('overdue'); }}><b>{overdueIds.size}</b><span>Срок прошёл</span></button><button onClick={() => { changeTab('cases'); setFilter('provided'); }}><b>{records.filter(item => item.status === 'provided').length}</b><span>Предоставлено · на проверке</span></button><button onClick={() => { changeTab('cases'); setFilter('closed'); }}><b>{records.filter(item => item.status === 'closed').length}</b><span>Внутренняя проверка завершена</span></button></div>
    <nav className="reg-tabs" aria-label="Обязательства и нормативные правила">{([['cases', 'Реестр обязательств', ClipboardCheck], ['rules', 'Правила и основания', BookOpen], ['readiness', 'Готовность системы', ShieldCheck]] as const).map(([id, label, Icon]) => <button key={id} className={tab === id ? 'active' : ''} aria-pressed={tab === id} onClick={() => changeTab(id)}><Icon size={17}/>{label}</button>)}</nav>
    {error && !selected && !creating && <p className="reg-error" role="alert">{error}</p>}
    {tab !== 'readiness' && <div className="reg-toolbar"><label className="reg-search"><Search size={18}/><input aria-label={tab === 'cases' ? 'Найти обязательство' : 'Найти правило'} placeholder={tab === 'cases' ? 'Название, дом, период или ID' : 'Название, предмет или статья'} value={query} onChange={e => { setQuery(e.target.value); setLimit(24); }}/></label>{tab === 'cases' ? <select aria-label="Состояние обязательства" value={filter} onChange={e => { setFilter(e.target.value); setLimit(24); }}><option value="active">Все незавершённые</option><option value="all">Все обязательства</option><option value="overdue">Срок прошёл</option>{Object.entries(regulatoryStatusLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select> : <select aria-label="Раздел законодательства" value={domain} onChange={e => setDomain(e.target.value)}><option value="all">Все разделы</option>{Object.entries(domainLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>}</div>}
    {tab === 'cases' && (items.length ? <><p className="reg-muted reg-count">Найдено: {items.length}{initialEntityId ? ' · ' + (entities.get(initialEntityId)?.name || initialEntityId) : ''}</p><div className="reg-cards">{items.slice(0, limit).map(item => <article key={item.id} className="reg-card"><div className="reg-labels"><span className={'reg-status reg-status-' + item.status}>{regulatoryStatusLabels[item.status]}</span>{overdueIds.has(item.id) && <span className="reg-overdue"><Bell size={14}/>Срок прошёл</span>}</div><button className="reg-title" onClick={() => setSelected(item.id)}>{item.title}</button><p>{entities.get(item.entityId)?.name || item.entityId}{item.period ? ' · ' + item.period : ''}</p><dl><div><dt>Контрольная дата</dt><dd className={!isTerminal(item) && item.dueDate < today ? 'reg-overdue' : ''}>{date(item.dueDate)}</dd></div><div><dt>Рабочий срок</dt><dd className={!isTerminal(item) && item.internalDueDate && item.internalDueDate < today ? 'reg-overdue' : ''}>{date(item.internalDueDate)}</dd></div></dl>{item.details && <p className="reg-excerpt">{item.details}</p>}<button className="button secondary" onClick={() => setSelected(item.id)}>Открыть карточку</button></article>)}</div>{items.length > limit && <button className="button secondary reg-more" onClick={() => setLimit(value => value + 24)}>Показать ещё {Math.min(items.length - limit, 24)}</button>}</> : <Empty title={query || filter !== 'active' ? 'Обязательства не найдены' : 'Нет открытых обязательств'} text={query || filter !== 'active' ? 'Измените поиск или состояние в фильтре.' : 'Выберите правило, объект и срок. Подготовка, предоставление и проверка будут отражены в одной карточке.'} action={createEntityIds.length > 0 ? <button className="button secondary" onClick={() => changeTab('rules')}><BookOpen size={16}/>Выбрать правило</button> : undefined}/>)}
    {tab === 'rules' && <><p className="reg-muted reg-count">Правил: {rules.length} · Выберите применимое основание для конкретного объекта.</p><div className="reg-cards">{rules.map(item => <article className="reg-card reg-rule-card" key={item.id}><div className="reg-labels"><span>{domainLabels[item.domain]}</span><span>{item.scope === 'aktau' ? 'Актау' : 'РК'}</span></div><button className="reg-title" onClick={() => setSelectedRule(item.id)}>{item.title}</button><p>{item.summary}</p><div className="reg-rule-deadline"><CalendarDays size={17}/><span>{item.deadline.label}</span></div><div className="reg-actions"><button className="button secondary" onClick={() => setSelectedRule(item.id)}>Основания и материалы</button>{availableRuleIds.has(item.id) && <button className="text-button" disabled={busy} onClick={() => create(item.id)}><Plus size={15}/>На контроль</button>}</div></article>)}</div>{!rules.length && <Empty title="Правила не найдены" text="Измените поисковую строку или выберите другой раздел."/>}</>}
    {tab === 'readiness' && <RegulatoryReadiness onCreate={availableRuleIds.size ? id => create(id) : undefined} canCreateRule={id => availableRuleIds.has(id)}/>}
    {selected && !creating && <Modal wide active={overlayActive} title="Карточка обязательства" onClose={() => { if (!busy) setSelected(null); }}>{record ? <CaseDetail key={record.id} state={state} meta={meta} record={record} onSubmit={onSubmit} onOpenRecord={onOpenRecord} onOpenDocument={onOpenDocument} onUpload={onUpload} busy={busy} error={error}/> : <Empty title="Карточка недоступна" text="Проверьте область доступа или откройте запись из реестра."/>}</Modal>}
    {rule && !creating && <Modal wide active={overlayActive} title="Правило и основания" onClose={() => setSelectedRule(null)}><RuleDetail rule={rule} onCreate={availableRuleIds.has(rule.id) ? () => create(rule.id) : undefined}/></Modal>}
    {creating && <Modal wide active={overlayActive} title="Новое обязательство" onClose={() => { if (!busy) setCreating(null); }}><CreateCaseForm state={state} meta={meta} entityIds={createEntityIds} initialEntityId={initialEntityId || defaultCreateEntityId} initialRuleId={creating.ruleId} onSubmit={onSubmit} onClose={() => { setCreating(null); setTab('cases'); setFilter('active'); setQuery(''); }} busy={busy} error={error}/></Modal>}
  </section>;
}
