'use client';
import { useWorkspaceTransport } from './WorkspaceContext';

import { useEffect, useState, type FormEvent } from 'react';
import { CalendarDays, Check, FileText, Link2, Pencil, Plus, RefreshCw, Send, ShieldCheck, X } from 'lucide-react';
import type { Mutation, WorkspaceMeta, WorkspaceState } from '@/lib/contracts';
import type { MandateInput, MandateRecord } from '@/lib/mandate-contracts';
import type { WorkspaceMembership } from '@/lib/membership-contracts';
import type { AccessRegistryPage } from '@/lib/access-registry-contracts';
import { isAccessPeriodActive } from '@/lib/access';
import { getHouseScopeId } from '@/lib/house-scope';
import { formatRecordRoute } from '@/lib/record-tree';
import { mandateDateDefaults, mandateDateInputValue } from '@/lib/mandate-date-input';
import { mandateReviewDecisions, withMandateBasisKind } from '@/lib/mandate-ui';
import { date, Empty, Field, Modal } from './ui-helpers';
import './mandates.css';

type Submit = (mutation: Mutation) => Promise<boolean>;
type Props = {
  state: WorkspaceState; meta: WorkspaceMeta; onSubmit: Submit; onOpenEntity: (id: string) => void;
  onOpenDocument?: (id: string) => void; onRefresh?: () => Promise<unknown> | void;
  onRecordOpened?: (id: string) => void; initialRecordId?: string; initialEntityId?: string;
  initialSubjectId?: string; organizationId?: string; busy?: boolean; error?: string; compact?: boolean;
};
const functionLabels: Record<MandateInput['functionKind'], string> = { chair: 'Председатель ОСИ', acting_chair: 'Исполняющий обязанности председателя', council: 'Член совета дома', auditor: 'Ревизор / член ревизионной комиссии', representative: 'Представитель / доверенность' };
const basisLabels: Record<MandateInput['basisKind'], string> = { meeting: 'Решение собрания', council_decision: 'Решение совета', power_of_attorney: 'Доверенность', other: 'Иное основание' };
const statusLabels: Record<MandateRecord['status'], string> = { draft: 'Черновик', submitted: 'Материалы поданы', returned: 'Возвращено на доработку', checked: 'Материалы проверены' };
const termLabels = { future: 'Ещё не началось', current: 'В пределах срока', expired: 'Срок истёк', terminated: 'Прекращено' };
const historyLabels = { created: 'Сохранён черновик', updated: 'Материалы изменены', submitted: 'Материалы поданы', checked: 'Материалы проверены', returned: 'Возвращено на доработку', terminated: 'Зафиксировано прекращение' };
const technicalRoleLabels: Record<string, string> = { owner: 'Владелец пространства', operator: 'Оператор города', manager: 'Управление организацией', resident: 'Житель', lift: 'Лифтовая организация', public: 'Наблюдатель' };
const day = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Oral', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const at = (value: string) => new Intl.DateTimeFormat('ru-RU', { timeZone: 'Asia/Oral', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
const organizationName = (state: WorkspaceState, meta: WorkspaceMeta, id: string) => state.entities.find(item => item.id === id)?.name || meta.organizationRefs?.find(item => item.id === id)?.name || meta.organizationName || id;
function inputFrom(record: MandateRecord): MandateInput {
  return { subjectId: record.subjectId, organizationId: record.organizationId, houseIds: [...record.houseIds], functionKind: record.functionKind, basisKind: record.basisKind, basisDetails: record.basisDetails, basisDate: record.basisDate, validFrom: record.validFrom, validTo: record.validTo, scope: record.scope, restrictions: record.restrictions, documentIds: [...record.documentIds], multiHouseBasis: record.multiHouseBasis, delegationBasis: record.delegationBasis, actingReason: record.actingReason, actingCouncilBasis: record.actingCouncilBasis, parentPowerEndsOn: record.parentPowerEndsOn };
}

function useSubjects(meta: WorkspaceMeta) {
  const transport=useWorkspaceTransport();
  const [search, setSearch] = useState(''), [cursor, setCursor] = useState(''), [nonce, setNonce] = useState(0);
  const [result, setResult] = useState<{ key: string; members: WorkspaceMembership[]; cursor: string; error: string }>({ key: '', members: [], cursor: '', error: '' });
  const owner = meta.isOwner === true || meta.role === 'owner';
  const key = JSON.stringify([meta.workspaceId, search, cursor, nonce]);
  useEffect(() => {
    if (!owner) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ kind: 'members', limit: '40', ...(search ? { search } : {}), ...(cursor ? { cursor } : {}) });
    const timer = window.setTimeout(() => {
      void transport.fetch('/api/access?' + query, { cache: 'no-store', signal: controller.signal, headers: meta.workspaceId ? { 'X-Qala-Workspace': meta.workspaceId } : {} }).then(async response => {
        const payload = await response.json() as AccessRegistryPage & { error?: string };
        if (!response.ok || payload.kind !== 'members') throw new Error(payload.error || 'Не удалось получить участников.');
        if (!controller.signal.aborted) setResult({ key, members: payload.items, cursor: payload.nextCursor || '', error: '' });
      }).catch(error => { if (!controller.signal.aborted) setResult({ key, members: [], cursor: '', error: error instanceof Error ? error.message : 'Список участников недоступен.' }); });
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [key, owner, meta.workspaceId, search, cursor,transport]);
  const current = result.key === key ? result : { members: [], cursor: '', error: '' };
  return { ...current, search, loading: owner && result.key !== key, setSearch: (value: string) => { setSearch(value); setCursor(''); }, next: () => setCursor(current.cursor), reset: () => { setCursor(''); setNonce(value => value + 1); } };
}

function Documents({ state, ids, onOpenDocument }: { state: WorkspaceState; ids: string[]; onOpenDocument?: (id: string) => void }) {
  const documents = ids.flatMap(id => { const item = state.documents.find(item => item.id === id); return item ? [item] : []; });
  return documents.length ? <ul className="mandate-document-links">{documents.map(item => <li key={item.id}><FileText size={15}/>{onOpenDocument ? <button type="button" className="text-button" onClick={() => onOpenDocument(item.id)}>{item.title}</button> : <span>{item.title}</span>}</li>)}</ul> : <p className="mandate-muted">Нет доступных приложений.</p>;
}

function DocumentPicker({ state, houseIds, ids, onChange, disabled }: { state: WorkspaceState; houseIds: string[]; ids: string[]; onChange: (ids: string[]) => void; disabled: boolean }) {
  const documents = state.documents.filter(item => !item.demo && item.size > 0 && !!item.filename && houseIds.includes(getHouseScopeId(state, item.entityId) || item.entityId));
  const hidden = ids.filter(id => !documents.some(item => item.id === id));
  return <fieldset className="mandate-picker" disabled={disabled}><legend>Документы основания</legend><p>Выберите существующие оригиналы выбранных домов. Сервер повторно проверит наличие файла и текущие права обеих сторон. Новый оригинал можно загрузить в разделе «Документы».</p>{documents.map(item => <label key={item.id}><input type="checkbox" checked={ids.includes(item.id)} onChange={() => onChange(ids.includes(item.id) ? ids.filter(id => id !== item.id) : [...ids, item.id])}/><span>{item.title}<small>{state.entities.find(entity => entity.id === item.entityId)?.name || 'Документ дома'}</small></span></label>)}{!documents.length && <p>Доступных оригиналов в выбранных домах нет.</p>}{hidden.length > 0 && <div className="mandate-warning">Часть ранее выбранных документов сейчас недоступна. Для сохранения удалите недоступные ссылки.<button type="button" className="text-button" onClick={() => onChange(ids.filter(id => !hidden.includes(id)))}>Убрать недоступные приложения</button></div>}</fieldset>;
}

function MandateForm({ state, meta, record, initialEntityId, initialSubjectId, organizationId, busy, onSubmit, onClose }: Props & { record?: MandateRecord; onClose: () => void }) {
  const owner = meta.isOwner === true || meta.role === 'owner';
  const allowed = meta.mandates?.createHouseIds || [];
  const organizations = [...new Map([...meta.organizationRefs || [], ...state.entities.filter(item => item.typeId === 'organization').map(item => ({ id: item.id, name: item.name }))].map(item => [item.id, item])).values()];
  const [draft, setDraft] = useState<MandateInput>(() => record ? inputFrom(record) : { subjectId: initialSubjectId || meta.currentParticipantId || '', organizationId: organizationId || meta.organizationId || '', houseIds: initialEntityId && allowed.includes(initialEntityId) ? [initialEntityId] : [], functionKind: 'chair', basisKind: 'meeting', basisDetails: '', basisDate: '', validFrom: '', validTo: null, scope: '', restrictions: '', documentIds: [], multiHouseBasis: '', delegationBasis: '', actingReason: '', actingCouncilBasis: '', parentPowerEndsOn: null });
  const [dateDefaults] = useState(() => mandateDateDefaults(draft));
  const [expectedVersion, setExpectedVersion] = useState(record?.version || 0), [clientSubmissionId] = useState(() => crypto.randomUUID());
  const [saving, setSaving] = useState(false), [localError, setLocalError] = useState('');
  const subjects = useSubjects(meta);
  const stale = !!record && expectedVersion !== record.version;
  const permitted = record ? !!meta.mandates?.permissions[record.id]?.edit : !!allowed.length;
  const blocked = busy || saving;
  const chosenSubject = subjects.members.find(item => item.id === draft.subjectId);
  const subjectOptions = subjects.members.filter(item => !item.revokedAt && item.role !== 'public' && isAccessPeriodActive(item.validFrom, item.validTo));
  function change<K extends keyof MandateInput>(key: K, value: MandateInput[K]) { setDraft(previous => ({ ...previous, [key]: value })); }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (blocked || stale || !permitted) return;
    setSaving(true); setLocalError('');
    try { if (await onSubmit(record ? { action: 'mandate.update', id: record.id, version: expectedVersion, input: draft } : { action: 'mandate.create', version: 0, input: draft, clientSubmissionId })) onClose(); else setLocalError('Сохранение не подтверждено. Введённые сведения остаются в форме; проверьте сообщение сервера.'); }
    catch { setLocalError('Не удалось получить результат сохранения. Ввод остаётся в форме.'); }
    finally { setSaving(false); }
  }
  return <form className="editor-form mandate-form" onSubmit={event => void submit(event)}>
    <p className="mandate-note">Черновик можно сохранить с незавершённым описанием. Поля со звёздочкой нужны для подачи; сервер проверит их перед отправкой. Не вносите ИИН, удостоверения личности, медицинские сведения или семейное досье.</p>
    {stale && <div className="mandate-conflict" role="status"><b>Запись изменилась: теперь версия {record.version}</b><p>Ваш ввод сохранён. Текущие сведения: {statusLabels[record.status]}, основание «{record.basisDetails}», срок {date(record.validFrom)} — {date(record.validTo)}. Сверьте запись и историю перед повторным сохранением.</p><button className="button secondary" type="button" disabled={blocked || !permitted} onClick={() => setExpectedVersion(record.version)}>Сведения сверены — продолжить с моим вводом</button></div>}
    {!permitted && <p className="mandate-warning">Редактирование сейчас недоступно. Введённые значения остаются в форме.</p>}
    <fieldset className="operation-fields" disabled={blocked || !permitted}>
      {owner ? <><Field label="Найти существующего участника по email"><input value={subjects.search} onChange={event => subjects.setSearch(event.target.value)} placeholder="Поиск по всему реестру участников"/></Field><Field label="Субъект полномочия *"><select required value={draft.subjectId} disabled={!!record} onChange={event => { const member = subjects.members.find(item => item.id === event.target.value); setDraft(previous => ({ ...previous, subjectId: event.target.value, organizationId: member?.organizationId || previous.organizationId })); }}><option value="">Выберите участника</option><option value="owner">Владелец пространства · независимая проверка недоступна</option>{draft.subjectId && draft.subjectId !== 'owner' && !subjectOptions.some(item => item.id === draft.subjectId) && <option value={draft.subjectId}>{record?.subjectLabel || 'Выбранный участник · права проверит сервер'}</option>}{subjectOptions.map(item => <option key={item.id} value={item.id}>{item.email}{item.organizationId ? ' · ' + organizationName(state, meta, item.organizationId) : ' · без организации'}</option>)}</select></Field><div className="mandate-actions">{subjects.cursor && <button type="button" className="text-button" onClick={subjects.next}>Следующие участники</button>}<button type="button" className="text-button" disabled={subjects.loading} onClick={subjects.reset}><RefreshCw size={14}/>Обновить участников</button></div>{subjects.loading && <p role="status">Загружаем участников…</p>}{subjects.error && <p className="mandate-error" role="alert">{subjects.error}</p>}</> : <p><b>Субъект:</b> {meta.userLabel} · ваш действующий аккаунт</p>}
      <Field label="Организация *"><select required value={draft.organizationId} disabled={!owner || !!record || !!chosenSubject?.organizationId} onChange={event => change('organizationId', event.target.value)}><option value="">Выберите организацию</option>{draft.organizationId && !organizations.some(item => item.id === draft.organizationId) && <option value={draft.organizationId}>{organizationName(state, meta, draft.organizationId)}</option>}{organizations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
      <fieldset className="mandate-picker"><legend>Дома *</legend>{allowed.map(id => <label key={id}><input type="checkbox" checked={draft.houseIds.includes(id)} onChange={() => change('houseIds', draft.houseIds.includes(id) ? draft.houseIds.filter(value => value !== id) : [...draft.houseIds, id])}/><span>{state.entities.find(item => item.id === id)?.name || id}</span></label>)}{draft.houseIds.some(id => !allowed.includes(id)) && <p className="mandate-warning">В записи есть дом вне текущей разрешённой области. Сохранение проверит сервер.</p>}</fieldset>
      {draft.houseIds.length > 1 && <Field label="Основание полномочий по нескольким домам *" hint="Укажите решения, договоры или иные основания полномочий по каждому выбранному дому. Если заявлено управление несколькими домами одним ОСИ, отдельно укажите предусмотренное статьёй 49 основание и его документы."><textarea rows={3} maxLength={3000} value={draft.multiHouseBasis} onChange={event => change('multiHouseBasis', event.target.value)}/></Field>}
      <div className="form-grid"><Field label="Функция *"><select value={draft.functionKind} onChange={event => change('functionKind', event.target.value as MandateInput['functionKind'])}>{Object.entries(functionLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></Field><Field label="Вид основания *" hint="При смене доверенности на другое основание предел исходной доверенности очищается."><select value={draft.basisKind} onChange={event => { const basisKind = event.target.value as MandateInput['basisKind']; setDraft(previous => withMandateBasisKind(previous, basisKind)); }}>{Object.entries(basisLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></Field></div>
      <Field label="Реквизиты и содержание основания *"><textarea rows={3} maxLength={3000} value={draft.basisDetails} onChange={event => change('basisDetails', event.target.value)} placeholder="Номер, дата, орган или лицо, принявшее решение, и конкретное основание"/></Field>
      <div className="form-grid"><Field label={draft.basisKind === 'power_of_attorney' ? 'Дата выдачи доверенности *' : 'Дата решения / выдачи *'}><input data-mandate-date="basisDate" type="date" min="1900-01-01" max="2199-12-31" defaultValue={dateDefaults.basisDate} onInput={event => change('basisDate', mandateDateInputValue(event.currentTarget))}/></Field><Field label="Начало периода *"><input data-mandate-date="validFrom" type="date" min="1900-01-01" max="2199-12-31" defaultValue={dateDefaults.validFrom} onInput={event => change('validFrom', mandateDateInputValue(event.currentTarget))}/></Field><Field label="Окончание периода" hint={draft.basisKind === 'power_of_attorney' ? 'Без указанного срока — один календарный год от выдачи; максимум три года.' : 'Дата включительно. Для избрания и и.о. срок обязателен.'}><input data-mandate-date="validTo" type="date" min="1900-01-01" max="2199-12-31" defaultValue={dateDefaults.validTo} onInput={event => change('validTo', mandateDateInputValue(event.currentTarget) || null)}/></Field></div>
      {draft.basisKind === 'power_of_attorney' && <Field label="При передоверии: окончание исходной доверенности" hint="Укажите исходное основание в реквизитах. Передоверие не может длиться дольше исходного срока."><input data-mandate-date="parentPowerEndsOn" type="date" min="1900-01-01" max="2199-12-31" defaultValue={draft.parentPowerEndsOn || ''} onInput={event => change('parentPowerEndsOn', mandateDateInputValue(event.currentTarget) || null)}/></Field>}
      {(draft.functionKind === 'chair' || draft.functionKind === 'council') && <p className="mandate-note">Председатель избирается на три года и входит в совет. Совмещение председателя и совета допустимо; собственность и родство проверяются по документам, а не по аккаунту.</p>}
      {draft.functionKind === 'acting_chair' && <><p className="mandate-warning">И.о. выбирается советом из его членов при невозможности исполнения председателем более 15 календарных дней, до нового избрания и не более шести месяцев. Исключены функции статьи 51-1(5)(1), (5), (10).</p><Field label="Причина и период невозможности исполнения председателем *"><textarea rows={3} maxLength={2000} value={draft.actingReason} onChange={event => change('actingReason', event.target.value)}/></Field><Field label="Основание членства в совете и решение об и.о. *"><textarea rows={3} maxLength={2000} value={draft.actingCouncilBasis} onChange={event => change('actingCouncilBasis', event.target.value)}/></Field></>}
      <Field label="Если заявлено делегирование совету: основание и объём" hint="Решение совета само по себе не подтверждает делегирование. Укажите исходное решение собрания и конкретные функции."><textarea rows={2} maxLength={2000} value={draft.delegationBasis} onChange={event => change('delegationBasis', event.target.value)}/></Field>
      <Field label="Конкретный объём полномочий *"><textarea rows={3} maxLength={3000} value={draft.scope} onChange={event => change('scope', event.target.value)} placeholder="Какие действия, в отношении каких домов и от чьего имени предусмотрены основанием"/></Field><Field label="Ограничения"><textarea rows={3} maxLength={3000} value={draft.restrictions} onChange={event => change('restrictions', event.target.value)} placeholder="Исключения, пределы сумм, необходимость согласования и иные условия"/></Field>
      {draft.functionKind === 'auditor' && <p className="mandate-note">Проверьте несовместимость с функциями управления и совета в тех же домах. Программа учитывает известные пересекающиеся записи; сведения о неизвестных родственниках не выводятся.</p>}
      <DocumentPicker state={state} houseIds={draft.houseIds} ids={draft.documentIds} onChange={ids => change('documentIds', ids)} disabled={blocked}/>
    </fieldset>
    {localError && <p className="mandate-error" role="alert">{localError}</p>}
    <div className="mandate-actions"><button type="button" className="button secondary" disabled={blocked} onClick={onClose}>Закрыть форму</button><button type="submit" className="button primary" disabled={blocked || stale || !permitted || !draft.houseIds.length}><Check size={16}/>{saving ? 'Сохраняем…' : record ? 'Сохранить новую версию материалов' : 'Сохранить черновик'}</button></div>
  </form>;
}

function DecisionForm({ state, meta, record, mode, busy, onSubmit, onClose }: Props & { record: MandateRecord; mode: 'review' | 'terminate'; onClose: () => void }) {
  const permission = meta.mandates?.permissions[record.id], reviewDecisions = mandateReviewDecisions(permission);
  const [expectedVersion, setExpectedVersion] = useState(record.version), [reason, setReason] = useState(''), [decision, setDecision] = useState<'checked' | 'returned'>(() => reviewDecisions[0] || 'returned');
  const [terminationDateDefault] = useState(day), [terminationDate, setTerminationDate] = useState(terminationDateDefault), [documentIds, setDocumentIds] = useState<string[]>([]), [saving, setSaving] = useState(false), [localError, setLocalError] = useState('');
  const stale = expectedVersion !== record.version, actionAvailable = mode === 'review' ? reviewDecisions.length > 0 : !!permission?.terminate;
  const permitted = mode === 'review' ? reviewDecisions.includes(decision) : actionAvailable;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy || saving || stale || !permitted) return;
    setSaving(true); setLocalError('');
    try { const mutation: Mutation = mode === 'review' ? { action: 'mandate.review', id: record.id, version: expectedVersion, decision, reason } : { action: 'mandate.terminate', id: record.id, version: expectedVersion, date: terminationDate, reason, documentIds }; if (await onSubmit(mutation)) onClose(); else setLocalError('Изменение не подтверждено. Ввод сохранён; проверьте сообщение сервера и текущую версию.'); }
    catch { setLocalError('Не удалось получить результат. Ваше пояснение остаётся в форме.'); }
    finally { setSaving(false); }
  }
  return <form className="editor-form mandate-form" onSubmit={event => void submit(event)}>
    {stale && <div className="mandate-conflict" role="status"><b>Запись изменилась: {statusLabels[record.status]} · версия {record.version}</b><p>Пояснение остаётся в форме. Сверьте новую историю перед продолжением.</p><button type="button" className="button secondary" disabled={busy || saving || !permitted} onClick={() => setExpectedVersion(record.version)}>Сведения сверены — продолжить</button></div>}
    {!permitted && <p className="mandate-warning">Выбранное действие более недоступно. Введённое пояснение остаётся в форме.{actionAvailable && ' Выберите доступное решение.'}</p>}
    <fieldset className="operation-fields" disabled={busy || saving || !actionAvailable}>{mode === 'review' ? <><p className="mandate-note">Решение относится к снимку поданных материалов. Автор определяется серверной сессией. Отметка не является юридическим подтверждением полномочия или проверкой ЭЦП.</p>{permission?.returnMaterials && !permission.checkMaterials && <p className="mandate-warning">Сейчас доступен только возврат с пояснением. Для отметки «Материалы проверены» нужен действующий доступ субъекта ко всем домам и материалам записи.</p>}<Field label="Решение *"><select value={decision} onChange={event => setDecision(event.target.value as typeof decision)}>{!reviewDecisions.includes(decision) && <option value={decision} disabled>Прежнее решение больше недоступно</option>}{reviewDecisions.includes('returned') && <option value="returned">Вернуть на доработку</option>}{reviewDecisions.includes('checked') && <option value="checked">Материалы проверены</option>}</select></Field></> : <><p className="mandate-note">Сохранится дата и основание прекращения. Прежние материалы и решения останутся в истории. Это действие не уведомляет третьих лиц и не отзывает технический доступ.</p><Field label="Дата прекращения *"><input data-mandate-date="terminationDate" required type="date" min="1900-01-01" max={day()} defaultValue={terminationDateDefault} onInput={event => setTerminationDate(mandateDateInputValue(event.currentTarget))}/></Field></>}
      <Field label={mode === 'terminate' ? 'Основание и причина прекращения *' : decision === 'returned' ? 'Что исправить и почему *' : 'Что проверено и результат *'}><textarea required maxLength={3000} rows={4} value={reason} onChange={event => setReason(event.target.value)}/></Field>
      {mode === 'terminate' && <DocumentPicker state={state} houseIds={record.houseIds} ids={documentIds} onChange={setDocumentIds} disabled={!!busy || saving}/>}</fieldset>
    {localError && <p className="mandate-error" role="alert">{localError}</p>}
    <div className="mandate-actions"><button type="button" className="button secondary" disabled={busy || saving} onClick={onClose}>Закрыть форму</button><button type="submit" className="button primary" disabled={busy || saving || stale || !permitted}>{saving ? 'Сохраняем…' : mode === 'review' ? 'Сохранить решение' : 'Зафиксировать прекращение'}</button></div>
  </form>;
}

function Snapshot({ input, state, meta, onOpenDocument }: { input: MandateInput; state: WorkspaceState; meta: WorkspaceMeta; onOpenDocument?: (id: string) => void }) {
  return <dl className="mandate-facts"><div><dt>Организация</dt><dd>{organizationName(state, meta, input.organizationId)}</dd></div><div><dt>Дома</dt><dd>{input.houseIds.map(id => state.entities.find(item => item.id === id)?.name || id).join(', ')}</dd></div><div><dt>Функция</dt><dd>{functionLabels[input.functionKind]}</dd></div><div><dt>Основание</dt><dd>{basisLabels[input.basisKind]} · {date(input.basisDate)}<p>{input.basisDetails}</p></dd></div><div><dt>Период</dt><dd>{date(input.validFrom)} — {input.validTo ? date(input.validTo) : 'без указанной конечной даты'}</dd></div><div><dt>Объём</dt><dd>{input.scope}</dd></div>{[['Ограничения', input.restrictions], ['Основание полномочий по нескольким домам', input.multiHouseBasis], ['Делегирование', input.delegationBasis], ['Причина и.о.', input.actingReason], ['Совет и решение об и.о.', input.actingCouncilBasis], ['Исходная доверенность до', input.parentPowerEndsOn]].map(([label, value]) => value ? <div key={label}><dt>{label}</dt><dd>{value}</dd></div> : null)}<div><dt>Приложения</dt><dd><Documents state={state} ids={input.documentIds} onOpenDocument={onOpenDocument}/></dd></div></dl>;
}

export default function MandatesPanel(props: Props) {
  const transport=useWorkspaceTransport();
  const { state, meta, onSubmit, onOpenEntity, onOpenDocument, onRefresh, onRecordOpened, initialRecordId, initialEntityId, initialSubjectId, organizationId, busy = false, error = '', compact = false } = props;
  const [houseFilter, setHouseFilter] = useState(initialEntityId || ''), [personFilter, setPersonFilter] = useState(initialSubjectId || ''), [statusFilter, setStatusFilter] = useState(''), [termFilter, setTermFilter] = useState('');
  const [selectedId, setSelectedId] = useState(initialRecordId || ''), [creating, setCreating] = useState(false), [editing, setEditing] = useState(false), [action, setAction] = useState<'review' | 'terminate' | null>(null);
  const [seenInitialRecordId, setSeenInitialRecordId] = useState(initialRecordId);
  const [refreshing, setRefreshing] = useState(false), [localError, setLocalError] = useState(''), [copied, setCopied] = useState(false);
  const records = (state.mandates || []).filter(item => !organizationId || item.organizationId === organizationId);
  const record = records.find(item => item.id === selectedId);
  const permission = record ? meta.mandates?.permissions[record.id] : undefined;
  const reviewDecisions = mandateReviewDecisions(permission);
  const subjects = [...new Map(records.map(item => [item.subjectId, item.subjectLabel])).entries()];
  const houses = [...new Set([...records.flatMap(item => item.houseIds), ...meta.mandates?.createHouseIds || []])];
  const filtered = records.filter(item => (!houseFilter || item.houseIds.includes(houseFilter)) && (!personFilter || item.subjectId === personFilter) && (!statusFilter || item.status === statusFilter) && (!termFilter || meta.mandates?.termStates[item.id] === termFilter));
  // An explicit navigation to a different record resets its action form. Ordinary
  // version refreshes keep this identifier stable, preserving all unsaved input.
  if (seenInitialRecordId !== initialRecordId) {
    setSeenInitialRecordId(initialRecordId);
    if (initialRecordId) { setSelectedId(initialRecordId); setEditing(false); setAction(null); }
  }
  async function refresh() { if (!onRefresh || busy || refreshing) return; setRefreshing(true); try { await onRefresh(); } catch { setLocalError('Не удалось обновить реестр.'); } finally { setRefreshing(false); } }
  function open(id: string) { setSelectedId(id); setEditing(false); setAction(null); setCopied(false); onRecordOpened?.(id); }
  async function submitMaterials() { if (!record || !permission?.submit || busy) return; setLocalError(''); try { if (!await onSubmit({ action: 'mandate.submit', id: record.id, version: record.version })) setLocalError('Подача не подтверждена. Проверьте текущую версию и сообщение сервера.'); } catch { setLocalError('Не удалось получить результат подачи. Обновите запись перед повтором.'); } }
  async function copyLink() { if (!record) return; try { await navigator.clipboard.writeText(new URL('/' + formatRecordRoute(record.id, meta.workspaceId, transport.membershipId), window.location.origin).href); setCopied(true); } catch { setLocalError('Скопируйте адрес выбранной записи из строки браузера.'); } }
  return <div className={'mandates-panel ' + (compact ? 'is-compact' : '')}>
    <header className="mandate-heading"><div><span className="eyebrow">ОРГАНИЗАЦИЯ · ДОКУМЕНТИРОВАННЫЕ ОСНОВАНИЯ</span><h2>Основания и сроки полномочий</h2><p>Материалы, ручная проверка и период действия. Техническая роль и права в приложении учитываются отдельно.</p></div><div className="mandate-actions">{onRefresh && <button className="button secondary" disabled={busy || refreshing} onClick={() => void refresh()}><RefreshCw size={16}/>{refreshing ? 'Обновляем…' : 'Обновить'}</button>}{!!meta.mandates?.createHouseIds.length && <button className="button primary" disabled={busy} onClick={() => setCreating(true)}><Plus size={16}/>Добавить основание</button>}</div></header>
    <div className="mandate-filters"><Field label="Дом"><select value={houseFilter} onChange={event => setHouseFilter(event.target.value)}><option value="">Все доступные дома</option>{houses.map(id => <option key={id} value={id}>{state.entities.find(item => item.id === id)?.name || id}</option>)}</select></Field><Field label="Человек"><select value={personFilter} onChange={event => setPersonFilter(event.target.value)}><option value="">Все доступные субъекты</option>{personFilter && !subjects.some(([id]) => id === personFilter) && <option value={personFilter}>Выбранный участник</option>}{subjects.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></Field><Field label="Проверка материалов"><select value={statusFilter} onChange={event => setStatusFilter(event.target.value)}><option value="">Все состояния</option>{Object.entries(statusLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></Field><Field label="Срок по датам"><select value={termFilter} onChange={event => setTermFilter(event.target.value)}><option value="">Все периоды</option>{Object.entries(termLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></Field></div>
    {(localError || error) && <p className="mandate-error" role="alert">{localError || error}</p>}
    <div className="mandate-layout"><section className="mandate-list" aria-label="Реестр оснований">{filtered.length ? filtered.map(item => <button className={'panel mandate-row ' + (item.id === selectedId ? 'is-selected' : '')} key={item.id} onClick={() => open(item.id)}><strong>{item.subjectLabel}</strong><span>{functionLabels[item.functionKind]}</span><div className="mandate-badges"><span>{statusLabels[item.status]}</span><span className={'term-' + meta.mandates?.termStates[item.id]}><CalendarDays size={13}/>{termLabels[meta.mandates?.termStates[item.id] || 'future']}</span></div><small>{item.houseIds.map(id => state.entities.find(entity => entity.id === id)?.name || id).join(', ')} · {date(item.validFrom)} — {date(item.validTo)}</small></button>) : <section className="panel"><Empty title="Основания не найдены" text={records.length ? 'Измените фильтры дома, человека или состояния.' : 'Сохраните черновик на действующего участника, укажите основание и приложите разрешённые документы.'}/></section>}</section>
      <section className="panel mandate-card" aria-label="Карточка основания">{record ? <><div className="mandate-heading"><div><h3>{record.subjectLabel}</h3><p>{functionLabels[record.functionKind]} · версия {record.version}</p><div className="mandate-badges"><span>{statusLabels[record.status]}</span><span className={'term-' + meta.mandates?.termStates[record.id]}>{termLabels[meta.mandates?.termStates[record.id] || 'future']}</span></div></div><button className="button secondary small" onClick={() => void copyLink()}><Link2 size={14}/>{copied ? 'Скопировано' : 'Ссылка на запись'}</button></div>
        {record.status === 'checked' && <p className="mandate-note">«Материалы проверены» фиксирует ручную проверку поданного снимка. Юридическая действительность полномочия и ЭЦП автоматически не устанавливаются.</p>}
        {meta.mandates?.selfReviewBlockedIds.includes(record.id) && <p className="mandate-warning"><ShieldCheck size={18}/>Субъект — владелец пространства. В текущей модели нет независимого проверяющего: собственные материалы нельзя отметить проверенными.</p>}
        <div className="mandate-technical"><b>Технический доступ сейчас</b><p>Техническая роль: {technicalRoleLabels[meta.mandates?.technicalAccess[record.id]?.role || ''] || 'нет текущей роли по этому основанию'}.</p><p>{meta.mandates?.technicalAccess[record.id]?.detail || 'Проверяется по действующему членству и области доступа.'}</p>{meta.mandates?.technicalAccess[record.id]?.state !== 'not_evaluated' && <p>Пересечение текущих прав субъекта и домов записи: {(meta.mandates?.effectiveHouseIds[record.id] || []).map(id => state.entities.find(item => item.id === id)?.name || id).join(', ') || 'нет доступных домов'}.</p>}<p>Эта запись не выдаёт роли, права редактирования, приёмки или чтения документов.</p></div>
        {!!meta.mandates?.warnings[record.id]?.length && <details className="mandate-note"><summary>Что требует предметной проверки</summary><ul>{meta.mandates.warnings[record.id].map(warning => <li key={warning}>{warning}</li>)}</ul></details>}
        <Snapshot input={record} state={state} meta={meta} onOpenDocument={onOpenDocument}/>
        {record.documentsRestricted && <p className="mandate-warning">Часть сохранённых документов сейчас недоступна по текущим правам. Скрытые ссылки не выдаются; оригиналы и история сохраняются.</p>}
        <div className="mandate-actions">{record.houseIds.map(id => <button className="button secondary small" key={id} onClick={() => onOpenEntity(id)}>Паспорт: {state.entities.find(item => item.id === id)?.name || id}</button>)}</div>
        {record.termination && <div className="mandate-warning">{record.termination.historyRestricted ? <p>Исторические сведения о прекращении недоступны в текущей области. Сохранённая запись не изменена.</p> : <><b>Прекращение с {date(record.termination.date)}</b><p>{record.termination.reason}</p><Documents state={state} ids={record.termination.documentIds} onOpenDocument={onOpenDocument}/></>}</div>}
        <div className="mandate-actions">{permission?.edit && <button className="button secondary" disabled={busy} onClick={() => { setEditing(true); setAction(null); }}><Pencil size={16}/>Изменить материалы</button>}{permission?.submit && <button className="button primary" disabled={busy} onClick={() => void submitMaterials()}><Send size={16}/>Подать материалы</button>}{reviewDecisions.length > 0 && <button className="button primary" disabled={busy} onClick={() => { setAction('review'); setEditing(false); }}><ShieldCheck size={16}/>{permission?.checkMaterials ? permission.returnMaterials ? 'Проверить или вернуть' : 'Проверить материалы' : 'Вернуть материалы'}</button>}{permission?.terminate && <button className="button secondary" disabled={busy} onClick={() => { setAction('terminate'); setEditing(false); }}><X size={16}/>Прекратить полномочие</button>}</div>
        {(editing || action) && <div className="mandate-inline-form">{editing ? <MandateForm key={'edit:'+record.id} {...props} record={record} onClose={() => setEditing(false)}/> : <DecisionForm key={'decision:'+record.id+':'+action} {...props} record={record} mode={action!} onClose={() => setAction(null)}/>}</div>}
        <h4>Хронология и снимки материалов</h4>{record.historyRestricted && <p className="mandate-note">Часть исторических материалов недоступна в текущей области. Сохранённые снимки и решения не изменены.</p>}<ol className="mandate-history">{record.history.map(entry => <li key={entry.id}><div><b>{historyLabels[entry.kind]}</b>{entry.round && <span> · круг {entry.round}</span>}</div><small>{at(entry.at)} · {entry.actorLabel}</small>{entry.historyRestricted ? <p className="mandate-note">Исторические материалы недоступны в текущей области. Сохранённый снимок не изменён.</p> : <>{entry.reason && <p>{entry.reason}</p>}{entry.snapshot && <details><summary>Снимок поданных материалов</summary><Snapshot input={entry.snapshot} state={state} meta={meta} onOpenDocument={onOpenDocument}/></details>}</>}</li>)}</ol>
      </> : <Empty title={selectedId ? 'Запись сейчас недоступна' : 'Выберите основание'} text={selectedId ? 'Доступ проверяется заново. Отозванное членство или смена организации могут закрыть запись; история остаётся у владельца.' : 'Откройте запись слева, чтобы увидеть материалы, сроки и историю решений.'}/>}</section>
    </div>
    {creating && <Modal title="Новое документированное основание" wide onClose={() => { if (!busy) setCreating(false); }}><MandateForm key="new" {...props} initialSubjectId={personFilter || initialSubjectId} initialEntityId={houseFilter || initialEntityId} onClose={() => setCreating(false)}/></Modal>}
  </div>;
}
