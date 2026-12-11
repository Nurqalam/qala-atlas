'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { CalendarDays, Check, ChevronLeft, ChevronRight, Download, History, List, Pencil, Plus, RefreshCw, Repeat2, X } from 'lucide-react';
import type { WorkspaceMeta, WorkspaceResponse, WorkspaceState } from '@/lib/contracts';
import type { CalendarCommand, CalendarItem, CalendarResponse, PlanStatus, RecurringPlan, RecurringPlanInput } from '@/lib/calendar-contracts';
import { CalendarClientError, downloadCalendar, requestCalendar, saveCalendarDownload } from '@/lib/calendar-client';
import { getHouseScopeId } from '@/lib/house-scope';
import { formatRecordRoute } from '@/lib/record-tree';
import { useWorkspaceTransport } from './WorkspaceContext';
import { date, Empty, Field, Modal, workLabel } from './ui-helpers';
import './calendar.css';

const kinds: Record<CalendarItem['kind'], string> = { work: 'Работы', acceptance: 'Приёмка', request: 'Обращения', 'data-review': 'Актуальность', regulatory: 'Регуляторные дела', mandate: 'Полномочия', access: 'Технический доступ' };
const statuses: Record<CalendarItem['status'], string> = { today: 'Сегодня', soon: 'Скоро', overdue: 'Просрочено', upcoming: 'Позже', completed: 'Завершено', historical: 'Историческая дата' };
const dateKinds: Record<CalendarItem['dateKind'], string> = { 'user-plan': 'Рабочая дата пользователя', normative: 'Нормативная дата', 'documented-period': 'Документированный период', 'technical-access': 'Срок технического доступа' };
const planStatuses: Record<PlanStatus, string> = { draft: 'Черновик', active: 'Активен', paused: 'Приостановлен', archived: 'Архивирован' };
const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Aqtau', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
function permissionKey(meta: WorkspaceMeta) { return JSON.stringify([meta.permissions, meta.organizationId, meta.canWrite, meta.assignedEntityIds]); }
function projectionKey(state: WorkspaceState, meta: WorkspaceMeta) { return JSON.stringify([state.revision, permissionKey(meta)]); }
function addDays(value: string, amount: number) { const stamp = Date.parse(value + 'T12:00:00Z'); return Number.isFinite(stamp) ? new Date(stamp + amount * 86400000).toISOString().slice(0, 10) : value; }
function planInput(plan: RecurringPlan): RecurringPlanInput {
  return { organizationId: plan.organizationId, entityId: plan.entityId, templateId: plan.templateId, title: plan.title, description: plan.description, frequency: plan.frequency, interval: plan.interval, startDate: plan.startDate, endDate: plan.endDate, weekdays: [...plan.weekdays], monthDay: plan.monthDay, executorId: plan.executorId, reviewerId: plan.reviewerId, reviewerDeputyId: plan.reviewerDeputyId };
}
type Props = {
  state: WorkspaceState; meta: WorkspaceMeta; initialTarget?: string;
  isContextCurrent: () => boolean; onCommitted: (response: WorkspaceResponse) => boolean | void;
  acceptedRevision: () => number; onOpenRecord: (id: string) => void;
  onSelectPlan: (id: string) => void;
};
type Preview = { result: NonNullable<CalendarResponse['result']>; key: string };

function PlanForm({ state, meta, snapshot, plan, from, to, blocked, run, onClose, onSaved, current: scopeCurrent, onCommitted, onScopeDenied }: {
  state: WorkspaceState; meta: WorkspaceMeta; snapshot: CalendarResponse; plan?: RecurringPlan;
  from: string; to: string; blocked: boolean; current: () => boolean;
  run: (command: CalendarCommand) => Promise<CalendarResponse | null>; onClose: () => void;
  onCommitted: (response: WorkspaceResponse) => boolean | void;
  onSaved: (id: string) => void;
  onScopeDenied: (error: CalendarClientError) => void | (() => boolean);
}) {
  const transport = useWorkspaceTransport();
  const formMounted = useRef(true);
  useEffect(() => { formMounted.current = true; return () => { formMounted.current = false; }; }, []);
  const current = useCallback(() => formMounted.current && scopeCurrent(), [scopeCurrent]);
  const [input, setInput] = useState<RecurringPlanInput>(() => plan ? planInput(plan) : {
    organizationId: meta.organizationId || snapshot.options.organizationIds[0] || '', entityId: '', templateId: '', title: '', description: '',
    frequency: 'weekly', interval: 1, startDate: today(), endDate: null, weekdays: [1], monthDay: 1,
    executorId: null, reviewerId: null, reviewerDeputyId: null,
  });
  const [version, setVersion] = useState(plan?.version || 0), [preview, setPreview] = useState<Preview | null>(null), [error, setError] = useState('');
  const [team, setTeam] = useState<{ key: string; participants: CalendarResponse['options']['participants']; error: string }>({ key: '', participants: [], error: '' });
  const teamKey = JSON.stringify([input.organizationId, input.entityId, input.templateId]);
  useEffect(() => {
    if (!input.organizationId || !input.entityId || !input.templateId) return;
    const controller = new AbortController(), valid = () => current() && !controller.signal.aborted;
    const query = new URLSearchParams({ from, to, organizationId: input.organizationId, entityId: input.entityId, templateId: input.templateId });
    async function loadParticipants() {
      if (!valid()) return;
      try {
        const response = await requestCalendar<CalendarResponse>({ transport, current: valid, onWorkspace: onCommitted, onScopeDenied }, '/api/calendar?' + query, { signal: controller.signal, cache: 'no-store' });
        if (valid() && response) setTeam({ key: teamKey, participants: response.options.participants, error: '' });
      } catch (cause) { if (valid()) setTeam({ key: teamKey, participants: [], error: cause instanceof Error ? cause.message : 'Участники недоступны.' }); }
    }
    void loadParticipants();
    return () => controller.abort();
  }, [current, from, to, input.organizationId, input.entityId, input.templateId, teamKey, transport, onCommitted, onScopeDenied]);
  const participants = team.key === teamKey ? team.participants : [];
  const key = JSON.stringify([input, from, to]), stale = !!plan && version !== plan.version;
  const canEdit = plan ? !!plan.canEdit && plan.status !== 'archived' : snapshot.options.entityIds.length > 0;
  function change<K extends keyof RecurringPlanInput>(field: K, value: RecurringPlanInput[K]) { setInput(previous => ({ ...previous, [field]: value })); }
  async function previewDates() {
    if (!current() || blocked) return;
    setError('');
    try { const result = await run({ action: 'preview', input, from, to }); if (!current()) return; if (result?.result) setPreview({ key, result: result.result }); }
    catch (cause) { if (current()) setError(cause instanceof Error ? cause.message : 'Не удалось рассчитать даты. Ввод сохранён.'); }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!current() || blocked || stale || !canEdit) return;
    setError('');
    try {
      const result = await run({ action: 'save', revision: snapshot.workspace.state.revision, ...(plan ? { id: plan.id } : {}), version, input });
      if (!current()) return;
      if (result) { if (!plan && result.savedPlanId) onSaved(result.savedPlanId); else onClose(); } else setError('Сохранение не подтверждено. Введённые значения сохранены в форме.');
    } catch (cause) { if (current()) setError(cause instanceof Error ? cause.message : 'Сохранение не подтверждено. Ввод сохранён.'); }
  }
  const templates = snapshot.options.templates.filter(item => !input.entityId || getHouseScopeId(state, item.id) === getHouseScopeId(state, input.entityId) || item.parentId === input.entityId);
  const organizationName = (id: string) => state.entities.find(item => item.id === id)?.name || meta.organizationRefs?.find(item => item.id === id)?.name || id;
  return <form className="editor-form calendar-plan-form" onSubmit={event => void submit(event)}>
    <p className="calendar-note">План создаёт рабочие задания только по явной команде. Праздники и рабочие дни не рассчитываются. Сохранение расписания сохраняет уже созданные работы и их историю.</p>
    {stale && <div className="calendar-warning" role="status"><b>План изменился: версия {plan.version}.</b><p>Ваш ввод сохранён. Сверьте расписание с текущей карточкой и историей.</p><button type="button" className="button secondary" disabled={blocked} onClick={() => setVersion(plan.version)}>Сведения сверены — сохранить мой ввод</button></div>}
    {!canEdit && <p className="calendar-warning">Изменение плана сейчас недоступно.</p>}
    <fieldset disabled={blocked || !canEdit} className="operation-fields">
      <div className="form-grid">
        <Field label="Организация *"><select required disabled={!!plan || !!meta.organizationId} value={input.organizationId} onChange={event => change('organizationId', event.target.value)}><option value="">Выберите организацию</option>{snapshot.options.organizationIds.map(id => <option key={id} value={id}>{organizationName(id)}</option>)}</select></Field>
        <Field label="Дом / объект *"><select required disabled={!!plan} value={input.entityId} onChange={event => setInput(previous => ({ ...previous, entityId: event.target.value, templateId: '' }))}><option value="">Выберите доступный объект</option>{snapshot.options.entityIds.map(id => <option key={id} value={id}>{state.entities.find(item => item.id === id)?.name || id}</option>)}</select></Field>
        <Field label="Существующий шаблон работы *" hint="Карточка услуги из выбранного дома. Для другой области создайте отдельный план."><select required disabled={!!plan} value={input.templateId} onChange={event => { const template = templates.find(item => item.id === event.target.value); setInput(previous => ({ ...previous, templateId: event.target.value, title: previous.title || template?.name || '', description: previous.description || template?.description || '' })); }}><option value="">Выберите шаблон услуги</option>{templates.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
        <Field label="Название задания *"><input required maxLength={180} value={input.title} onChange={event => change('title', event.target.value)}/></Field>
      </div>
      <Field label="Описание работы"><textarea rows={3} maxLength={2000} value={input.description} onChange={event => change('description', event.target.value)}/></Field>
      <div className="form-grid"><Field label="Повторение"><select value={input.frequency} onChange={event => change('frequency', event.target.value as RecurringPlanInput['frequency'])}><option value="daily">Ежедневное</option><option value="weekly">Еженедельное</option><option value="monthly">Ежемесячное</option></select></Field><Field label={'Каждые N ' + ({ daily: 'дней', weekly: 'недель', monthly: 'месяцев' }[input.frequency])}><input type="number" min={1} max={12} required value={input.interval} onChange={event => change('interval', Number(event.target.value))}/></Field><Field label="Начало · ГГГГ-ММ-ДД *"><input required inputMode="numeric" maxLength={10} placeholder="2026-12-02" value={input.startDate} onChange={event => change('startDate', event.target.value)}/></Field><Field label="Окончание · ГГГГ-ММ-ДД" hint="Пустое поле — без конечной даты."><input inputMode="numeric" maxLength={10} placeholder="Необязательно" value={input.endDate || ''} onChange={event => change('endDate', event.target.value || null)}/></Field></div>
      {input.frequency === 'weekly' && <fieldset className="calendar-weekdays"><legend>Дни недели *</legend>{weekdays.map((label, index) => <label key={label}><input type="checkbox" checked={input.weekdays.includes(index + 1)} onChange={() => change('weekdays', input.weekdays.includes(index + 1) ? input.weekdays.filter(day => day !== index + 1) : [...input.weekdays, index + 1])}/>{label}</label>)}</fieldset>}
      {input.frequency === 'monthly' && <Field label="Число месяца *"><input type="number" min={1} max={31} required value={input.monthDay} onChange={event => change('monthDay', Number(event.target.value))}/></Field>}
      <p className="calendar-note">Конец месяца: если выбранного 29, 30 или 31 числа нет, используется последний день этого месяца. Например, 31 января → 28 февраля (29 в високосном году) → 31 марта. Исходное число сохраняется для следующих месяцев. Зона календаря — Asia/Aqtau.</p>
      <div className="form-grid">{(['executorId', 'reviewerId', 'reviewerDeputyId'] as const).map(field => <Field key={field} label={{ executorId: 'Исполнитель *', reviewerId: 'Проверяющий *', reviewerDeputyId: 'Заместитель проверяющего' }[field]}><select required={field !== 'reviewerDeputyId'} value={input[field] || ''} onChange={event => change(field, event.target.value || null)}><option value="">{field === 'reviewerDeputyId' ? 'Без заместителя' : 'Выберите участника'}</option>{input[field] && !participants.some(person => person.id === input[field]) && <option value={input[field]!}>Сохранённый участник · доступ проверит сервер</option>}{participants.filter(person => field === 'executorId' ? person.canExecute : person.canReview).map(person => <option key={person.id} value={person.id}>{person.label} · {person.organizationName}</option>)}</select></Field>)}</div>
      {!!input.templateId && team.key !== teamKey && <p role="status">Загружаем допустимых участников выбранного объекта…</p>}
      {team.key === teamKey && team.error && <p className="calendar-error" role="alert">{team.error}</p>}
      <p className="calendar-note">Сервер повторно проверит действующее представительство и участников для выбранного объекта. Проверяющий и исполнитель должны быть разными людьми, даже при нескольких представительствах одного аккаунта.</p>
      <div className="calendar-actions"><button type="button" className="button secondary" onClick={() => void previewDates()}><CalendarDays size={16}/>Предварительные даты {date(from)} — {date(to)}</button><button type="submit" className="button primary" disabled={stale}><Check size={16}/>{plan ? 'Сохранить изменения' : 'Сохранить черновик'}</button></div>
    </fieldset>
    {preview && preview.key === key && <DatePreview result={preview.result}/>}
    {preview && preview.key !== key && <p className="calendar-note">Расписание изменено. Рассчитайте предварительные даты заново.</p>}
    {error && <p className="calendar-error" role="alert">{error}</p>}
    <button type="button" className="text-button" disabled={blocked} onClick={onClose}><X size={15}/>Закрыть редактор</button>
  </form>;
}

function DatePreview({ result }: { result: NonNullable<CalendarResponse['result']> }) {
  return <div className="calendar-preview" role="status"><b>{result.dates.length} дат · {result.existing.length} уже сформировано · {result.dates.length - result.existing.length} к созданию</b><p>Обработан период {date(result.processedFrom)} — {date(result.processedTo)}. Лимит — {result.limit} заданий за команду.</p><ol>{result.dates.map(value => <li key={value}><time>{date(value)}</time>{result.existing.some(item => item.date === value) && <span>Уже существует</span>}</li>)}</ol></div>;
}

export default function CalendarPanel({ state, meta, initialTarget = '', isContextCurrent, onCommitted, acceptedRevision, onOpenRecord, onSelectPlan }: Props) {
  const transport = useWorkspaceTransport();
  const [range, setRange] = useState(() => ({ from: addDays(today(), -7), to: addDays(today(), 30) }));
  const [draftRange, setDraftRange] = useState(range), [house, setHouse] = useState(() => state.entities.some(item => item.id === initialTarget) ? getHouseScopeId(state, initialTarget) || initialTarget : '');
  const [kind, setKind] = useState(''), [status, setStatus] = useState(''), [search, setSearch] = useState('');
  const [view, setView] = useState<'list' | 'week'>('list'), [tab, setTab] = useState<'calendar' | 'plans'>(initialTarget && !state.entities.some(item => item.id === initialTarget) ? 'plans' : 'calendar');
  const [storedSnapshot, setSnapshot] = useState<CalendarResponse | null>(null), [error, setError] = useState(''), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [nonce, setNonce] = useState(0);
  const [scopeDenied, setScopeDenied] = useState(false);
  const scopeKey = projectionKey(state, meta);
  const [snapshotQuery, setSnapshotQuery] = useState('');
  const [editor, setEditor] = useState<string | null>(null), [selected, setSelected] = useState(initialTarget), [planFilter, setPlanFilter] = useState('');
  const [plansOffset, setPlansOffset] = useState(0);
  const [reason, setReason] = useState(''), [preview, setPreview] = useState<Preview | null>(null), [generation, setGeneration] = useState<CalendarResponse['result']>();
  const mounted = useRef(true), requests = useRef(new Set<AbortController>()), readEpoch = useRef(0), writeEpoch = useRef(0), latestRevision = useRef(state.revision);
  const calendarBoundary = useRef({ generation: 0, denied: false });
  const [calendarGeneration, setCalendarGeneration] = useState(0);
  useEffect(() => { latestRevision.current = Math.max(latestRevision.current, state.revision); }, [state.revision]);
  const current = useCallback(() => mounted.current && isContextCurrent() && calendarBoundary.current.generation === calendarGeneration && !calendarBoundary.current.denied, [isContextCurrent, calendarGeneration]);
  const openRecord = useCallback((id: string) => { if (current()) onOpenRecord(id); }, [current, onOpenRecord]);
  const selectPlan = useCallback((id: string) => { if (current()) onSelectPlan(id); }, [current, onSelectPlan]);
  const denyCalendarScope = useCallback((cause: CalendarClientError) => {
    if (!current()) return;
    // One synchronous boundary covers reads, writes, participant lookup and Blob delivery.
    // React cleanup may follow later; no already-running continuation remains current now.
    calendarBoundary.current.denied = true; readEpoch.current++; writeEpoch.current++;
    for (const controller of requests.current) controller.abort();
    requests.current.clear();
    setSnapshot(null); setSnapshotQuery(''); setEditor(null); setGeneration(undefined); setPreview(null);
    setScopeDenied(true); setBusy(false); setLoading(false); setError(cause.message);
    // The denying response may still reveal a full membership revoke. Its own
    // abort/denied flag must not suppress that check, but retry/ABA/unmount must.
    return () => mounted.current && isContextCurrent() && calendarBoundary.current.generation === calendarGeneration;
  }, [current, isContextCurrent, calendarGeneration]);
  const retryCalendar = useCallback(() => {
    if (!mounted.current || !isContextCurrent() || calendarBoundary.current.generation !== calendarGeneration) return;
    if (calendarBoundary.current.denied) {
      const generation = calendarGeneration + 1;
      calendarBoundary.current = { generation, denied: false }; setCalendarGeneration(generation);
    }
    setNonce(value => value + 1);
  }, [isContextCurrent, calendarGeneration]);
  useEffect(() => { const controllers = requests.current; mounted.current = true; return () => { mounted.current = false; for (const controller of controllers) controller.abort(); controllers.clear(); }; }, []);
  const query = new URLSearchParams({ from: range.from, to: range.to, plansOffset: String(plansOffset), ...(planFilter ? { planStatus: planFilter } : {}), ...(selected && !state.entities.some(item => item.id === selected) ? { planId: selected } : {}), ...(house ? { entityId: house } : {}), ...(kind ? { kind } : {}), ...(status ? { status } : {}), ...(search.trim() ? { search: search.trim() } : {}) }).toString();
  const snapshot = storedSnapshot && snapshotQuery === query && projectionKey(storedSnapshot.workspace.state, storedSnapshot.workspace.meta) === scopeKey ? storedSnapshot : null;
  const reload = useCallback(async () => {
    if (!current()) return;
    const epoch = ++readEpoch.current, controller = new AbortController(); requests.current.add(controller);
    const valid = () => current() && !controller.signal.aborted && readEpoch.current === epoch;
    setLoading(true); setError('');
    try {
      const result = await requestCalendar<CalendarResponse>({ transport, current: valid, onWorkspace: onCommitted, onScopeDenied: denyCalendarScope }, '/api/calendar?' + query, { cache: 'no-store', signal: controller.signal });
      if (!valid() || !result) return;
      latestRevision.current = result.workspace.state.revision; setSnapshot(result); setSnapshotQuery(query); setScopeDenied(false);
    } catch (cause) { if (valid()) setError(cause instanceof Error ? cause.message : 'Календарь недоступен.'); }
    finally { requests.current.delete(controller); if (valid()) setLoading(false); }
  }, [current, onCommitted, query, transport, denyCalendarScope]);
  useEffect(() => { const timer = window.setTimeout(() => { void reload(); }, 150); return () => window.clearTimeout(timer); }, [reload, scopeKey, nonce]);
  const run = useCallback(async (command: CalendarCommand) => {
    if (!current()) return null;
    const epoch = ++writeEpoch.current, controller = new AbortController(); requests.current.add(controller);
    const valid = () => current() && !controller.signal.aborted && writeEpoch.current === epoch;
    setBusy(true); setError('');
    try {
      const result = await requestCalendar<CalendarResponse>({ transport, current: valid, onWorkspace: onCommitted, onScopeDenied: denyCalendarScope }, '/api/calendar?' + query, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command), signal: controller.signal });
      if (!valid() || !result) return null;
      readEpoch.current++; latestRevision.current = result.workspace.state.revision; setSnapshot(result); setSnapshotQuery(query); setLoading(false);
      return result;
    } catch (cause) { if (valid()) { setError(cause instanceof Error ? cause.message : 'Команда не подтверждена. Повторите с тем же планом и периодом.'); setNonce(value => value + 1); } throw cause; }
    finally { requests.current.delete(controller); if (valid()) setBusy(false); }
  }, [current, onCommitted, query, transport, denyCalendarScope]);
  async function exportRange(format: 'json' | 'csv') {
    if (!current() || busy) return;
    const controller = new AbortController(); requests.current.add(controller); const valid = () => current() && !controller.signal.aborted;
    setBusy(true); setError('');
    try { const expectedRevision = Math.max(latestRevision.current, acceptedRevision()); await downloadCalendar({ transport, current: valid, onScopeDenied: denyCalendarScope, revision: () => Math.max(latestRevision.current, acceptedRevision()), save: saveCalendarDownload }, '/api/calendar/export?' + query + '&format=' + format + '&expectedRevision=' + expectedRevision, format, controller.signal); }
    catch (cause) { if (valid()) setError(cause instanceof Error ? cause.message : 'Выгрузка не подтверждена.'); }
    finally { requests.current.delete(controller); if (valid()) setBusy(false); }
  }
  const editorSnapshot = storedSnapshot && permissionKey(storedSnapshot.workspace.meta) === permissionKey(meta) ? storedSnapshot : null;
  const selectedPlan = snapshot?.plans.find(item => item.id === selected), editingPlan = editorSnapshot?.plans.find(item => item.id === editor);
  const planKey = selectedPlan ? JSON.stringify([selectedPlan.id, selectedPlan.version, range]) : '';
  const occurrenceMap = new Map((snapshot?.occurrences || []).map(item => [item.workId, item]));
  const source = (item: CalendarItem) => <a href={item.url} onClick={event => { if (!current()) { event.preventDefault(); return; } if (item.kind !== 'access') { event.preventDefault(); openRecord(item.sourceId); } }}>Открыть исходную карточку</a>;
  async function previewPlan() {
    if (!current() || !selectedPlan || busy) return;
    try { const result = await run({ action: 'preview', input: planInput(selectedPlan), from: range.from, to: range.to, id: selectedPlan.id, version: selectedPlan.version }); if (current() && result?.result) setPreview({ key: planKey, result: result.result }); }
    catch { /* run retains a visible server error. */ }
  }
  async function generate() {
    if (!current() || !selectedPlan || busy || preview?.key !== planKey) return;
    try { const result = await run({ action: 'generate', id: selectedPlan.id, version: selectedPlan.version, from: range.from, to: range.to }); if (!current() || !result) return; setGeneration(result.result); setPreview(null); }
    catch { /* A retry uses the same durable plan/date keys. */ }
  }
  async function changeStatus(next: PlanStatus) {
    if (!current() || !selectedPlan || busy || !snapshot || !reason.trim()) return;
    try { const result = await run({ action: 'status', id: selectedPlan.id, version: selectedPlan.version, revision: snapshot.workspace.state.revision, status: next, reason: reason.trim() }); if (current() && result) { setReason(''); setPreview(null); } }
    catch { /* Preserve the typed reason for a conflict/retry. */ }
  }
  function shiftRange(amount: number) { const next = { from: addDays(range.from, amount), to: addDays(range.to, amount) }; setRange(next); setDraftRange(next); }
  const items = snapshot?.calendar.items || [], calendarToday = snapshot?.calendar.today || today();
  const weekDays = Array.from({ length: 7 }, (_, index) => addDays(range.from, index));
  const plans = (snapshot?.plans || []).filter(item => (!house || getHouseScopeId(state, item.entityId) === house || item.entityId === house) && (!planFilter || item.status === planFilter));
  const entities = new Map(state.entities.map(item => [item.id, item]));
  if (scopeDenied) return <section className="calendar-panel"><header className="calendar-heading"><h1>Рабочий календарь</h1></header><div className="calendar-error" role="alert"><p>{error || 'Источник календаря больше недоступен.'}</p><p>Прежние данные и редактор скрыты. Повторная загрузка заново проверит доступ.</p><button type="button" className="button secondary" disabled={busy || loading} onClick={retryCalendar}><RefreshCw size={16}/>Повторить загрузку</button></div>{loading && <p role="status">Проверяем доступ и загружаем новые сведения…</p>}</section>;
  return <section className="calendar-panel">
    <header className="calendar-heading"><div><h1>Рабочий календарь</h1><p>Сроки исходных карточек и повторяемые задания выбранного представительства.</p></div><button type="button" className="button secondary" disabled={busy || loading} onClick={retryCalendar}><RefreshCw size={16}/>Обновить</button></header>
    <nav className="calendar-tabs" aria-label="Календарь и планы"><button type="button" aria-pressed={tab === 'calendar'} className={tab === 'calendar' ? 'active' : ''} onClick={() => setTab('calendar')}><CalendarDays size={17}/>Календарь</button><button type="button" aria-pressed={tab === 'plans'} className={tab === 'plans' ? 'active' : ''} onClick={() => setTab('plans')}><Repeat2 size={17}/>Повторяемые работы</button></nav>
    <form className="calendar-filters" onSubmit={event => { event.preventDefault(); setRange({ ...draftRange }); setView('list'); }}><fieldset className="calendar-filter-fields" disabled={busy}>
      <Field label="С · ГГГГ-ММ-ДД"><input required inputMode="numeric" maxLength={10} value={draftRange.from} onChange={event => setDraftRange(previous => ({ ...previous, from: event.target.value }))}/></Field><Field label="По · ГГГГ-ММ-ДД"><input required inputMode="numeric" maxLength={10} value={draftRange.to} onChange={event => setDraftRange(previous => ({ ...previous, to: event.target.value }))}/></Field><button type="submit" className="button secondary" disabled={busy}>Применить период</button>
      <Field label="Дом"><select value={house} onChange={event => { setHouse(event.target.value); setSelected(''); setPlansOffset(0); }}><option value="">Все доступные дома</option>{state.entities.filter(item => ['building', 'geo_building'].includes(item.typeId)).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
      {tab === 'calendar' ? <><Field label="Тип события"><select value={kind} onChange={event => setKind(event.target.value)}><option value="">Все типы</option>{Object.entries(kinds).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></Field><Field label="Состояние срока"><select value={status} onChange={event => setStatus(event.target.value)}><option value="">Все состояния</option>{Object.entries(statuses).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></Field><Field label="Поиск в доступном календаре"><input value={search} maxLength={200} onChange={event => setSearch(event.target.value)} placeholder="Название или ID"/></Field></> : <Field label="Состояние плана"><select value={planFilter} onChange={event => { setPlanFilter(event.target.value); setSelected(''); setPlansOffset(0); }}><option value="">Все планы</option>{Object.entries(planStatuses).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></Field>}
    </fieldset></form>
    <p className="calendar-note">Календарь: до 366 дней и 10 000 событий; расчёт и формирование: до 93 дней и 100 заданий одного плана за команду. Для продолжения выберите следующий период. При превышении сервер отклонит запрос с объяснением.</p>
    <p className="calendar-note">«Историческая дата» — граница периода, которая не является невыполненным заданием. После наступившего прекращения прежние границы сохраняются без активных предупреждений. Календарь не подтверждает юридическую действительность полномочий.</p>
    {loading && <p role="status" className="calendar-loading">Загружаем календарь…</p>}
    {error && <div className="calendar-error" role="alert">{error}<button type="button" className="text-button" disabled={busy} onClick={retryCalendar}>Повторить загрузку</button></div>}
    {snapshot && <p className="calendar-revision">Период {date(snapshot.calendar.from)} — {date(snapshot.calendar.to)} · ревизия {snapshot.calendar.revision} · {snapshot.calendar.timeZone} · сегодня {date(calendarToday)}</p>}
    {tab === 'calendar' ? <>
      <div className="calendar-toolbar"><div className="calendar-actions"><button type="button" className="button secondary" disabled={busy} onClick={() => { const next = { from: today(), to: addDays(today(), view === 'week' ? 6 : 30) }; setRange(next); setDraftRange(next); }}>Сегодня</button><button type="button" className="icon-button" aria-label="Предыдущая неделя" disabled={busy} onClick={() => shiftRange(-7)}><ChevronLeft size={18}/></button><button type="button" className="icon-button" aria-label="Следующая неделя" disabled={busy} onClick={() => shiftRange(7)}><ChevronRight size={18}/></button><button type="button" className="button secondary" aria-pressed={view === 'list'} onClick={() => setView('list')}><List size={16}/>Список</button><button type="button" className="button secondary" aria-pressed={view === 'week'} disabled={busy} onClick={() => { setView('week'); const next = { from: range.from, to: addDays(range.from, 6) }; setRange(next); setDraftRange(next); }}><CalendarDays size={16}/>Неделя</button></div><div className="calendar-actions">{(['json', 'csv'] as const).map(format => <button key={format} type="button" className="button secondary" disabled={busy || loading || !snapshot} onClick={() => void exportRange(format)}><Download size={16}/>{format.toUpperCase()}</button>)}</div></div>
      {snapshot && <div className="calendar-counts">{Object.entries(statuses).map(([id, label]) => <span key={id} className={'calendar-badge is-' + id}>{label}: {snapshot.calendar.counts[id] || 0}</span>)}</div>}
      {!loading && !error && !items.length && <Empty title="В выбранном периоде данных нет" text="Измените период или фильтры. Записи без подходящего поля даты не получают выдуманного срока."/>}
      {items.length > 0 && view === 'week' ? <div className="calendar-week">{weekDays.map(value => <section key={value} className={value === calendarToday ? 'is-today' : ''}><h3>{date(value)}</h3>{items.filter(item => item.date === value).map(item => <article key={item.id} className={'calendar-week-event is-' + item.status}><b>{item.title}</b><span>{kinds[item.kind]} · {statuses[item.status]}</span><span>{dateKinds[item.dateKind]}</span><details><summary>Происхождение даты</summary><p>{item.origin}</p><small>{item.sourceStatus}</small></details>{source(item)}</article>)}{!items.some(item => item.date === value) && <p className="calendar-muted">Нет событий</p>}</section>)}</div> : items.length > 0 && <div className="calendar-list">{items.map(item => <article key={item.id} className={'calendar-event is-' + item.status}><div className="calendar-event-date"><time>{date(item.date)}</time><span className={'calendar-badge is-' + item.status}>{statuses[item.status]}</span></div><div className="calendar-event-main"><div className="calendar-event-label">{kinds[item.kind]} · {dateKinds[item.dateKind]}</div><h3>{item.title}</h3><p>{entities.get(item.houseId || item.entityId)?.name || 'В выбранной области'}</p><details><summary>Происхождение даты и состояние записи</summary><p>{item.origin}</p><small>Состояние источника: {item.sourceStatus} · ID: {item.sourceId}</small></details><div className="calendar-actions">{source(item)}{occurrenceMap.has(item.sourceId) && <button type="button" className="text-button" onClick={() => selectPlan(occurrenceMap.get(item.sourceId)!.planId)}><Repeat2 size={14}/>План · версия {occurrenceMap.get(item.sourceId)!.planVersion}</button>}</div></div></article>)}</div>}
    </> : <>
      <div className="calendar-toolbar"><p>Изменение плана влияет на будущую генерацию. Начатые и завершённые задания сохраняются.</p><button type="button" className="button primary" disabled={busy || !snapshot?.options.entityIds.length} onClick={() => setEditor('new')}><Plus size={16}/>Создать план</button></div>
      {!loading && !plans.length && <Empty title="Повторяемых планов пока нет" text="Создайте черновик для существующей услуги и доступных участников. Активируйте его после проверки расписания."/>}
      {snapshot && <div className="calendar-actions"><span className="calendar-muted">Планы {snapshot.planPage.total ? snapshot.planPage.offset + 1 : 0}–{Math.min(snapshot.planPage.offset + snapshot.planPage.limit, snapshot.planPage.total)} из {snapshot.planPage.total}; до 25 на странице.</span><button type="button" className="button secondary" disabled={loading || busy || plansOffset === 0} onClick={() => setPlansOffset(Math.max(0, plansOffset - 25))}>Предыдущие планы</button><button type="button" className="button secondary" disabled={loading || busy || snapshot.planPage.nextOffset === null} onClick={() => { if (snapshot.planPage.nextOffset !== null) setPlansOffset(snapshot.planPage.nextOffset); }}>Следующие планы</button></div>}<div className="calendar-plans-layout"><div className="calendar-plans">{plans.map(plan => <button type="button" key={plan.id} disabled={busy} className={'calendar-plan-card ' + (plan.id === selected ? 'active' : '')} onClick={() => { setSelected(plan.id); setPreview(null); setGeneration(undefined); setReason(''); }}><span className={'calendar-badge plan-' + plan.status}>{planStatuses[plan.status]}</span><strong>{plan.title}</strong><span>{entities.get(plan.entityId)?.name || plan.entityId}</span><small>{({ daily: 'Каждые', weekly: 'Каждые', monthly: 'Каждые' }[plan.frequency])} {plan.interval} {({ daily: 'дн.', weekly: 'нед.', monthly: 'мес.' }[plan.frequency])} · версия {plan.version}</small></button>)}</div>
      {selectedPlan && <article className="calendar-plan-detail"><header><div><span className="calendar-badge">{planStatuses[selectedPlan.status]} · версия {selectedPlan.version}</span><h2>{selectedPlan.title}</h2></div><button type="button" className="button secondary" disabled={busy || !selectedPlan.canEdit || selectedPlan.status === 'archived'} onClick={() => setEditor(selectedPlan.id)}><Pencil size={15}/>Изменить</button></header><p>{selectedPlan.description}</p><p>Начало {date(selectedPlan.startDate)} · окончание {selectedPlan.endDate ? date(selectedPlan.endDate) : 'не задано'}</p><p>{selectedPlan.frequency === 'weekly' ? 'Дни: ' + selectedPlan.weekdays.map(day => weekdays[day - 1]).join(', ') : selectedPlan.frequency === 'monthly' ? 'Число: ' + selectedPlan.monthDay + '; при отсутствии — последний день месяца' : 'Каждые ' + selectedPlan.interval + ' дн.'}</p><p className="calendar-muted">ID {selectedPlan.id}</p><div className="calendar-actions"><a href={formatRecordRoute(selectedPlan.templateId, meta.workspaceId, meta.membershipId)} onClick={event => { event.preventDefault(); if (current()) openRecord(selectedPlan.templateId); }}>Открыть шаблон услуги</a><button type="button" className="text-button" onClick={() => { if (current()) selectPlan(selectedPlan.id); }}>Прямая ссылка на план</button></div>
        {selectedPlan.canEdit && selectedPlan.status !== 'archived' && <><Field label="Причина изменения состояния *"><input maxLength={1000} value={reason} onChange={event => setReason(event.target.value)} placeholder="Для истории плана"/></Field><div className="calendar-actions">{(['draft', 'active', 'paused', 'archived'] as const).filter(next => next !== selectedPlan.status).map(next => <button key={next} type="button" className="button secondary" disabled={busy || !reason.trim()} onClick={() => void changeStatus(next)}>{({ draft: 'В черновик', active: 'Активировать', paused: 'Приостановить', archived: 'Архивировать' }[next])}</button>)}</div></>}
        <section className="calendar-generation"><h3>Формирование заданий</h3><p>{date(range.from)} — {date(range.to)}. По одной работе на дату плана. Повтор команды безопасен; сервер покажет уже существующие работы.</p><div className="calendar-actions"><button type="button" className="button secondary" disabled={busy} onClick={() => void previewPlan()}>Рассчитать даты и количество</button><button type="button" className="button primary" disabled={busy || selectedPlan.status !== 'active' || !selectedPlan.canEdit || preview?.key !== planKey} onClick={() => void generate()}><Repeat2 size={16}/>Сформировать задания</button></div>{selectedPlan.status !== 'active' && <p className="calendar-note">Формирование доступно только активному плану.</p>}{preview?.key === planKey && <DatePreview result={preview.result}/>}<p className="calendar-note">При сетевой ошибке повторите команду с тем же планом и периодом. Email/SMS/push и выполнение при закрытом приложении не подключены.</p>{generation && <div className="calendar-preview" role="status"><b>Сервер подтвердил: создано {generation.created.length}, уже существовало {generation.existing.length}.</b><p>{date(generation.processedFrom)} — {date(generation.processedTo)}</p>{[...generation.created, ...generation.existing].map(item => <p key={item.id}>{date(item.date)} · <button type="button" className="text-button" onClick={() => openRecord(item.workId)}>Открыть работу {item.workId}</button></p>)}</div>}</section>
        <section><h3>Созданные работы в выбранном периоде</h3>{snapshot?.occurrences.filter(item => item.planId === selectedPlan.id).map(item => <div className="calendar-occurrence" key={item.id}><span>{date(item.date)} · версия плана {item.planVersion}</span><button type="button" className="text-button" onClick={() => openRecord(item.workId)}>{state.works.find(work => work.id === item.workId)?.title || item.workId}</button><small>{state.works.find(work => work.id === item.workId) ? workLabel[state.works.find(work => work.id === item.workId)!.status] : ''}</small></div>)}{!snapshot?.occurrences.some(item => item.planId === selectedPlan.id) && <p className="calendar-muted">В выбранном периоде работы ещё не формировались.</p>}</section>
        <details className="calendar-history"><summary><History size={16}/>История плана · {selectedPlan.historyTotal || selectedPlan.history.length}</summary>{(selectedPlan.historyTotal || 0) > selectedPlan.history.length && <p role="status">Загружаем историю выбранного плана…</p>}{selectedPlan.history.slice().reverse().map(item => <article key={item.id}><b>{item.action === 'created' ? 'Создан' : item.action === 'updated' ? 'Изменён' : 'Состояние изменено'} · версия {item.version} · {planStatuses[item.status]}</b><time>{new Date(item.at).toLocaleString('ru-RU', { timeZone: 'Asia/Aqtau' })}</time><p>{item.actorLabel} · {item.reason}</p><p>{item.input.title} · {item.input.frequency} / {item.input.interval} · {date(item.input.startDate)} — {date(item.input.endDate)}</p><p>{item.input.frequency === 'weekly' ? 'Дни недели: ' + item.input.weekdays.map(day => weekdays[day - 1]).join(', ') : item.input.frequency === 'monthly' ? 'Число месяца: ' + item.input.monthDay + '; при отсутствии — последний день' : 'Календарные дни'}</p><p>Объект: {entities.get(item.input.entityId)?.name || item.input.entityId} · шаблон: {entities.get(item.input.templateId)?.name || item.input.templateId}</p><p>Исполнитель: {item.input.executorId || 'не назначен'} · проверяющий: {item.input.reviewerId || 'не назначен'} · заместитель: {item.input.reviewerDeputyId || 'не назначен'}</p>{item.input.description && <p>{item.input.description}</p>}</article>)}</details>
      </article>}</div>
    </>}
    {editor && editorSnapshot && <Modal title={editor === 'new' ? 'Новый повторяемый план' : 'Изменение повторяемого плана'} onClose={() => { if (current() && !busy) setEditor(null); }} wide><PlanForm key={editor} state={state} meta={meta} snapshot={editorSnapshot} plan={editingPlan} from={range.from} to={range.to} blocked={busy || !snapshot} run={run} current={current} onCommitted={onCommitted} onScopeDenied={denyCalendarScope} onSaved={id => { if (current()) onSelectPlan(id); }} onClose={() => { if (current()) setEditor(null); }}/></Modal>}
  </section>;
}
