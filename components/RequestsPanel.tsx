'use client';
import { useWorkspaceTransport } from './WorkspaceContext';

import { useEffect, useState, type FormEvent } from 'react';
import { Bell, Building2, CalendarDays, Check, CheckCheck, Copy, Download, ExternalLink, Info, MapPin, MessageSquare, Plus, RefreshCw, Search, Send, ShieldCheck, UserRound } from 'lucide-react';
import { formatT2DemoMapRoute, getT2DemoRequest, T2_DEMO_LABEL } from '@/lib/caspian-t2-demo';
import type { Mutation, WorkspaceMeta, WorkspaceState } from '@/lib/contracts';
import type { HouseRequest, RequestApplicantRelation, RequestHistoryKind, RequestInput, RequestKind, RequestMutation, RequestParticipant, RequestPermissions, RequestTeamResponse } from '@/lib/request-contracts';
import { requestKindLabels, requestRelationLabels, requestStatusLabels } from '@/lib/request-contracts';
import { formatRecordRoute } from '@/lib/record-tree';
import { closeDetailsOnEscape } from '@/lib/disclosure-keyboard';
import { isHouseEntity } from '@/lib/house-scope';
import { getServicedObjectScopeId } from '@/lib/serviced-object';
import { date, Empty, Field, Modal } from './ui-helpers';
import './requests.css';
import './record-identity.css';

type Submit = (mutation: Mutation) => Promise<boolean>;
type Action = 'assign' | 'basis' | 'info' | 'supplement' | 'respond' | 'close' | 'reopen';
type PanelProps = {
  state: WorkspaceState; meta: WorkspaceMeta; onSubmit: Submit; onOpenEntity: (id: string) => void;
  onCreateIncident?: (requestId: string, entityId: string) => void;
  onRefresh?: () => Promise<unknown> | void; initialEntityId?: string; initialRecordId?: string;
  onRecordOpened?: (id: string) => void; onRecordClosed?: () => void; contextBack?: {label:string;onClick:()=>void};
  viewState?: RequestsViewState; onViewStateChange?: (view:RequestsViewState) => void;
  busy?: boolean; error?: string; compact?: boolean; overlayActive?: boolean;
};
const actionLabels: Record<Action, string> = {
  assign: 'Назначить ответственного и срок', basis: 'Проверить основание запроса', info: 'Запросить сведения',
  supplement: 'Дополнить обращение', respond: 'Подготовить ответ', close: 'Завершить обращение', reopen: 'Вернуть на рассмотрение',
};
const historyLabels: Record<RequestHistoryKind, string> = {
  submitted: 'Обращение поступило', assigned: 'Назначение и срок', basis_confirmed: 'Основание проверено',
  basis_insufficient: 'Основание требует уточнения', info_requested: 'Запрошены сведения', supplemented: 'Заявитель дополнил обращение',
  responded: 'Ответ размещён', closed: 'Заявитель завершил обращение', reopened: 'Обращение возвращено на рассмотрение',
};
const basisLabels: Record<HouseRequest['basisDecision'], string> = {
  pending: 'Ожидает проверки', confirmed: 'Подтверждено обработчиком', insufficient: 'Сведений недостаточно', not_required: 'Специальное основание не требуется',
};
const permissionForAction: Record<Action, keyof RequestPermissions> = {
  assign: 'assign', basis: 'reviewBasis', info: 'requestInfo', supplement: 'supplement', respond: 'respond', close: 'close', reopen: 'reopen',
};
function at(value: string) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? 'Дата не определена' : new Intl.DateTimeFormat('ru-RU', { timeZone: 'Asia/Oral', dateStyle: 'medium', timeStyle: 'short' }).format(parsed);
}
function calendarDay(value = new Date().toISOString()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Oral', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value));
}
function isOpen(record: HouseRequest) { return !['answered', 'closed'].includes(record.status); }
function requiresBasis(kind: RequestKind) { return kind === 'protocol_copy' || kind === 'financial_documents'; }

function LegalHelp({housing=false}:{housing?:boolean}) {
  return <details className="requests-legal"><summary>Кто может обращаться и что подтверждает статус</summary>
    <p>Обращение связано с выбранным объектом и аккаунтом заявителя. Отношение к объекту указывает заявитель; доступ в QALA Atlas сам по себе не подтверждает право собственности или представительство.</p>
    {housing?<p>Для копии протокола и финансовых документов жилого дома ответственный проверяет основание запроса и применимость нормы. Контрольную дату вводят с объяснением расчёта: календарь рабочих дней и переносов не подставляется автоматически. Предоставление копий учитывает права заявителя и защиту персональных данных.</p>:<p>Для отдельного нежилого здания доступны общие и технические обращения. Ответственный задаёт внутреннюю контрольную дату с основанием; жилищные правовые сроки к такому зданию автоматически не применяются.</p>}
    <p>Ответ и прочтение фиксируются внутри кабинета. Для внешней выдачи документов или юридически значимого вручения нужны сведения о фактическом предоставлении и его подтверждение.</p>
    {housing&&<p><a href="https://adilet.zan.kz/rus/docs/Z970000094_" target="_blank" rel="noreferrer">Закон РК «О жилищных отношениях»: статьи 42 и 51-1</a></p>}
  </details>;
}

function NewRequestForm({ state, meta, initialEntityId, busy, onSubmit, onClose }: { state: WorkspaceState; meta: WorkspaceMeta; initialEntityId?: string; busy: boolean; onSubmit: Submit; onClose: () => void }) {
  const allowed = meta.requests?.createEntityIds || [];
  const [clientSubmissionId] = useState(() => crypto.randomUUID());
  const [draft, setDraft] = useState<RequestInput>(() => ({ entityId: allowed.includes(initialEntityId || '') ? initialEntityId! : allowed[0] || '', kind: 'general', title: '', text: '', applicantRelation: 'other', relationBasis: '' }));
  const [saving, setSaving] = useState(false), [localError, setLocalError] = useState('');
  const available = allowed.includes(draft.entityId);
  const entity=state.entities.find(item=>item.id===draft.entityId),housing=!!entity&&isHouseEntity(entity);
  function change<K extends keyof RequestInput>(key: K, value: RequestInput[K]) { setDraft(previous => {
    const next={...previous,[key]:value};
    if(key==='entityId'){const target=state.entities.find(item=>item.id===value);if((!target||!isHouseEntity(target))&&requiresBasis(next.kind))next.kind='general';}
    return next;
  }); }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || saving || !available) return;
    setSaving(true); setLocalError('');
    try { if (await onSubmit({ action: 'request.submit', version: 0, input: draft, clientSubmissionId })) onClose(); else setLocalError('Обращение не подтверждено как сохранённое. Проверьте сообщение; введённые сведения остаются в форме.'); }
    catch { setLocalError('Не удалось получить результат отправки. Обновите список перед повтором; введённый текст сохранён в форме.'); }
    finally { setSaving(false); }
  }
  return <form className="editor-form request-form" onSubmit={event => void submit(event)}>
    <div className="request-note"><p>Укажите один объект и конкретный вопрос. Обращение увидят заявитель, назначенный ответственный и владелец рабочего пространства в пределах действующих полномочий.</p></div>
    {!available && <p className="request-error" role="alert">Выбранный объект больше не доступен для обращения. Проверьте доступ или выберите другой объект.</p>}
    <fieldset className="operation-fields" disabled={busy || saving}>
      <div className="form-grid"><Field label="Объект *"><select required value={draft.entityId} onChange={event => change('entityId', event.target.value)}><option value="" disabled>Выберите объект</option>{draft.entityId && !available && <option value={draft.entityId} disabled>Прежний объект недоступен</option>}{allowed.map(id => <option key={id} value={id}>{state.entities.find(item => item.id === id)?.name || id}</option>)}</select></Field>
        <Field label="Вид обращения *"><select value={draft.kind} onChange={event => change('kind', event.target.value as RequestKind)}>{Object.entries(requestKindLabels).filter(([id])=>housing||['general','maintenance'].includes(id)).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></Field></div>
      <Field label="Тема *"><input required maxLength={180} value={draft.title} onChange={event => change('title', event.target.value)} placeholder="Какой вопрос нужно решить" /></Field>
      <Field label="Содержание обращения *"><textarea required rows={5} maxLength={6000} value={draft.text} onChange={event => change('text', event.target.value)} placeholder="Опишите вопрос, место и обстоятельства, ожидаемый результат" /></Field>
      <Field label="Ваше отношение к объекту *"><select value={draft.applicantRelation} onChange={event => change('applicantRelation', event.target.value as RequestApplicantRelation)}>{Object.entries(requestRelationLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></Field>
      <Field label="Основание обращения *" hint="Укажите характер связи с объектом и реквизиты основания. Не вводите ИИН, удостоверения личности и другие лишние персональные данные."><textarea required rows={3} maxLength={2000} value={draft.relationBasis} onChange={event => change('relationBasis', event.target.value)} placeholder={draft.applicantRelation === 'representative' ? 'Чьи интересы представляете и на каком основании; реквизиты полномочия без персональных данных' : 'Например: собственник или арендатор помещения; реквизиты документа проверяются отдельно'} /></Field>
      {requiresBasis(draft.kind) && <p className="request-note is-warning">Право получить запрошенные копии проверит ответственный по указанному основанию и применимой норме. Роль пользователя в кабинете не заменяет эту проверку.</p>}
    </fieldset>
    <LegalHelp housing={housing}/>
    {localError && <p className="request-error" role="alert">{localError}</p>}
    <div className="requests-actions"><button type="button" className="button secondary" disabled={busy || saving} onClick={onClose}>Закрыть форму</button><button type="submit" className="button primary" disabled={busy || saving || !available}><Send size={16} />{saving ? 'Отправляем…' : 'Направить обращение'}</button></div>
  </form>;
}

function useRequestTeam(entityId: string, workspaceId: string | undefined) {
  const transport=useWorkspaceTransport();
  const [nonce, setNonce] = useState(0);
  const key = `${entityId}:${workspaceId || ''}:${nonce}`;
  const [result, setResult] = useState<{ key: string; participants: RequestParticipant[]; error: string }>({ key: '', participants: [], error: '' });
  useEffect(() => {
    const abort = new AbortController();
    void transport.fetch('/api/requests/team?' + new URLSearchParams({ entityId, workspaceId: workspaceId || '' }), { cache: 'no-store', signal: abort.signal }).then(async response => {
      const data = await response.json() as Partial<RequestTeamResponse> & { error?: string };
      if (!response.ok) throw new Error(data.error || 'Список ответственных недоступен.');
      if (!abort.signal.aborted) setResult({ key, participants: data.participants || [], error: '' });
    }).catch(error => { if (!abort.signal.aborted) setResult({ key, participants: [], error: error instanceof Error ? error.message : 'Не удалось получить список ответственных.' }); });
    return () => abort.abort();
  }, [entityId, workspaceId, key,transport]);
  return { participants: result.key === key ? result.participants : [], error: result.key === key ? result.error : '', loading: result.key !== key, refresh: () => setNonce(value => value + 1) };
}

function AssignmentFields({ record, meta, assigneeId, onAssigneeChange, disabled }: { record: HouseRequest; meta: WorkspaceMeta; assigneeId: string; onAssigneeChange: (value: string) => void; disabled: boolean }) {
  const team = useRequestTeam(record.entityId, meta.workspaceId);
  return <><Field label="Ответственный *"><select required disabled={disabled || team.loading} value={assigneeId} onChange={event => onAssigneeChange(event.target.value)}><option value="" disabled>{team.loading ? 'Загружаем доступных ответственных…' : 'Выберите ответственного'}</option>{assigneeId && !team.participants.some(item => item.id === assigneeId) && <option value={assigneeId} disabled>Прежнее назначение · проверьте доступ</option>}{team.participants.map(item => <option key={item.id} value={item.id}>{item.label}{item.organizationName ? ` · ${item.organizationName}` : ''}</option>)}</select></Field>
    <button type="button" className="text-button" disabled={disabled || team.loading} onClick={team.refresh}><RefreshCw size={15} />Обновить доступных ответственных</button>
    {team.error && <p className="request-error" role="alert">{team.error}</p>}</>;
}

function RequestActionForm({ record, state, meta, action, busy, onSubmit, onClose, onRefresh }: { record: HouseRequest; state: WorkspaceState; meta: WorkspaceMeta; action: Action; busy: boolean; onSubmit: Submit; onClose: () => void; onRefresh?: () => Promise<unknown> | void }) {
  const [expectedVersion, setExpectedVersion] = useState(record.version);
  const [text, setText] = useState(''), [reason, setReason] = useState('');
  const [assigneeId, setAssigneeId] = useState(record.assigneeId || ''), [dueDate, setDueDate] = useState(record.dueDate || ''), [deadlineBasis, setDeadlineBasis] = useState(record.deadlineBasis);
  const [decision, setDecision] = useState<'confirmed' | 'insufficient'>('insufficient');
  const [documentIds, setDocumentIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false), [refreshing, setRefreshing] = useState(false), [localError, setLocalError] = useState('');
  const stale = expectedVersion !== record.version;
  const permitted = !!meta.requests?.permissions[record.id]?.[permissionForAction[action]];
  const disabled = busy || saving || refreshing;
  const availableDocuments = state.documents.filter(document => !document.demo && document.size > 0 && !!document.filename && (document.entityId === record.entityId || getServicedObjectScopeId(state, document.entityId) === record.entityId));
  const unavailableDocuments = documentIds.filter(id => !availableDocuments.some(document => document.id === id));
  async function refresh() { if (!onRefresh || disabled) return; setRefreshing(true); try { await onRefresh(); } catch { setLocalError('Не удалось обновить запись. Введённые значения остаются в форме.'); } finally { setRefreshing(false); } }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || stale || !permitted) return;
    const base = { id: record.id, version: expectedVersion };
    let mutation: RequestMutation;
    if (action === 'assign') mutation = { action: 'request.assign', ...base, assigneeId, dueDate, deadlineBasis, reason };
    else if (action === 'basis') mutation = { action: 'request.basis.review', ...base, decision, reason };
    else if (action === 'respond') mutation = { action: 'request.respond', ...base, text, documentIds };
    else mutation = { action: `request.${action}`, ...base, text } as RequestMutation;
    setSaving(true); setLocalError('');
    try { if (await onSubmit(mutation)) onClose(); else setLocalError('Изменение не подтверждено как сохранённое. Ввод сохранён в форме; обновите запись и проверьте текущие сведения.'); }
    catch { setLocalError('Не удалось получить результат сохранения. Обновите запись перед повтором; введённый текст остаётся в форме.'); }
    finally { setSaving(false); }
  }
  const textLabel: Record<Exclude<Action, 'assign' | 'basis'>, string> = {
    info: 'Какие сведения нужны и для чего *', supplement: 'Дополнительные сведения *', respond: 'Ответ заявителю *', close: 'Результат рассмотрения для вас *', reopen: 'Что осталось нерешённым *',
  };
  return <form className="editor-form request-form request-action-form" onSubmit={event => void submit(event)}>
    <h4>{actionLabels[action]}</h4>
    {stale && <div className="request-conflict" role="status"><b>Обращение изменилось в другом окне</b><p>Введённый текст сохранён. Сверьте новые сведения и историю перед продолжением.</p><dl><div><dt>Текущее состояние</dt><dd>{requestStatusLabels[record.status]} · версия {record.version}</dd></div><div><dt>Ответственный и срок</dt><dd>{record.assigneeLabel || 'Не назначен'} · {date(record.dueDate)}</dd></div><div><dt>Проверка основания</dt><dd>{basisLabels[record.basisDecision]}</dd></div><div><dt>Основание контрольной даты</dt><dd>{record.deadlineBasis || 'Не указано'}</dd></div></dl><button type="button" className="button secondary" disabled={disabled || !permitted} onClick={() => { setExpectedVersion(record.version); setLocalError(''); }}>Сведения сверены — продолжить с моим текстом</button><p>Сохранение выполняется отдельной кнопкой ниже.</p></div>}
    {!permitted && <p className="request-note is-warning" role="status">Это действие больше не доступно при текущем состоянии и полномочиях. Ваш ввод остаётся в форме.</p>}
    <fieldset className="operation-fields" disabled={disabled || !permitted}>
      {action === 'assign' && <><AssignmentFields record={record} meta={meta} assigneeId={assigneeId} onAssigneeChange={setAssigneeId} disabled={disabled} />
        <Field label="Контрольная дата ответа *" hint="Укажите дату по применимому основанию. Это не автоматический расчёт юридического срока."><input required type="date" min={calendarDay(record.createdAt)} max="9999-12-31" defaultValue={dueDate} onInput={event => setDueDate(event.currentTarget.validity.valid ? event.currentTarget.value : '')} /></Field>
        {record.ruleSnapshot && <p className="request-note is-info">{record.ruleSnapshot.title}: {record.ruleSnapshot.period}. {record.ruleSnapshot.applicability}</p>}
        <Field label="Основание и расчёт контрольной даты *"><textarea required maxLength={2000} rows={3} value={deadlineBasis} onChange={event => setDeadlineBasis(event.target.value)} placeholder="Применимая норма или договорённость, дата получения, использованный календарь и расчёт" /></Field>
        <Field label="Причина назначения или изменения *"><textarea required maxLength={2000} rows={2} value={reason} onChange={event => setReason(event.target.value)} placeholder="Почему выбран этот ответственный и установлен этот срок" /></Field>
        <p className="request-note">Назначение сотрудника определяет обработку обращения в кабинете. Оно не избирает председателя ОСИ и не передаёт прав на управление домом.</p></>}
      {action === 'basis' && <><p className="request-note">Проверьте отношение заявителя к дому, объём полномочия представителя и применимость запрошенного права. Зафиксируйте, какие сведения проверены. Учётная роль и заявление пользователя сами по себе не служат подтверждением.</p>
        <Field label="Результат проверки *"><select value={decision} onChange={event => setDecision(event.target.value as 'confirmed' | 'insufficient')}><option value="insufficient">Сведений недостаточно</option><option value="confirmed">Основание подтверждено для этого запроса</option></select></Field>
        <Field label="Что проверено и на чём основано решение *"><textarea required rows={4} maxLength={2000} value={reason} onChange={event => setReason(event.target.value)} placeholder="Реквизиты основания, применимость нормы и вывод без лишних персональных данных" /></Field>
        {decision === 'insufficient' && <p className="form-note">Заявитель увидит пояснение и сможет дополнить обращение. При необходимости направьте отдельный подробный запрос сведений.</p>}</>}
      {!['assign', 'basis'].includes(action) && <><Field label={textLabel[action as Exclude<Action, 'assign' | 'basis'>]}><textarea required rows={action === 'respond' ? 6 : 4} maxLength={action === 'close' || action === 'reopen' ? 2000 : 6000} value={text} onChange={event => setText(event.target.value)} /></Field>
        {action === 'respond' && <><fieldset className="request-document-choices"><legend>Документы к ответу · до 24 файлов</legend>{availableDocuments.length ? availableDocuments.map(document => <label key={document.id}><input type="checkbox" checked={documentIds.includes(document.id)} disabled={!documentIds.includes(document.id) && documentIds.length >= 24} onChange={event => setDocumentIds(current => event.target.checked ? [...current, document.id] : current.filter(id => id !== document.id))} /><span>{document.title}<small>{document.filename} · {document.category}</small></span></label>) : <p>В пределах ваших прав нет загруженных оригиналов этого объекта. Добавьте файл в раздел «Документы» и обновите запись. Учебные документы к ответу не прикладываются.</p>}{unavailableDocuments.length > 0 && <div className="request-note is-warning"><p>Ранее выбранных документов больше нет среди доступных: {unavailableDocuments.length}. Отправка с ними заблокирована.</p><button type="button" className="button secondary" onClick={() => setDocumentIds(current => current.filter(id => !unavailableDocuments.includes(id)))}>Убрать недоступные документы</button></div>}</fieldset><p className="request-note">Ответ и ссылки на выбранные оригиналы появятся в кабинете заявителя. При сохранении проверяется доступ к каждому файлу у вас и заявителя. Ссылка сохраняет существующие права на документ; внутреннее прочтение не подтверждает внешнее вручение.</p></>}
        {action === 'supplement' && requiresBasis(record.kind) && <p className="request-note">Дополнение сохраняется в истории. Основание документального запроса ответственный проверит заново с учётом новых сведений.</p>}
        {action === 'close' && <p className="request-note">Отметьте результат для себя. Закрытие обращения сохраняет ответ и всю историю; при необходимости вы сможете вернуть вопрос на рассмотрение.</p>}
        {action === 'reopen' && <p className="request-note">Предыдущий ответ останется в истории. Ответственный получит внутреннее уведомление о повторном рассмотрении.</p>}</>}
    </fieldset>
    {localError && <p className="request-error" role="alert">{localError}</p>}
    <div className="requests-actions"><button type="button" className="button secondary" disabled={disabled} onClick={onClose}>Закрыть форму</button>{onRefresh && <button type="button" className="button secondary" disabled={disabled} onClick={() => void refresh()}><RefreshCw size={16} />Обновить запись</button>}<button type="submit" className="button primary" disabled={disabled || stale || !permitted || action === 'assign' && (!assigneeId || !dueDate) || action === 'respond' && unavailableDocuments.length > 0}><Check size={16} />{saving ? 'Сохраняем…' : action === 'respond' ? 'Разместить ответ в кабинете' : action === 'info' ? 'Направить запрос сведений' : action === 'supplement' ? 'Отправить дополнение' : 'Сохранить'}</button></div>
  </form>;
}

function RequestIdentity({ record, workspaceId }: { record: HouseRequest; workspaceId?: string }) {
  const transport=useWorkspaceTransport();
  const [copied, setCopied] = useState(''), [error, setError] = useState('');
  const href = formatRecordRoute(record.id, workspaceId, transport.membershipId);
  async function copy(kind: 'id' | 'link') {
    setError('');
    try { await navigator.clipboard.writeText(kind === 'id' ? record.id : new URL(href, window.location.origin + '/').href); setCopied(kind); }
    catch { setError('Скопируйте ID или адрес страницы вручную.'); }
  }
  // Same disclosure as works: ID, version and link stay one click away for staff.
  return <details className="record-identity-disclosure" onKeyDown={closeDetailsOnEscape}><summary><Info size={15} aria-hidden="true"/>Сведения о записи</summary><div className="request-identity"><span>ID</span><code>{record.id}</code><span>Версия {record.version}</span><button type="button" onClick={() => void copy('id')}><Copy size={15} />{copied === 'id' ? 'ID скопирован' : 'Скопировать ID'}</button><button type="button" onClick={() => void copy('link')}><Copy size={15} />{copied === 'link' ? 'Ссылка скопирована' : 'Скопировать ссылку'}</button><a href={href} target="_blank" rel="noreferrer"><ExternalLink size={15} />Открыть отдельно</a>{error && <span role="status">{error}</span>}</div></details>;
}

function RequestDetail({ record, state, meta, busy, onSubmit, onOpenEntity, onRefresh, onCreateIncident }: { record: HouseRequest; state: WorkspaceState; meta: WorkspaceMeta; busy: boolean; onSubmit: Submit; onOpenEntity: (id: string) => void; onRefresh?: () => Promise<unknown> | void; onCreateIncident?: (requestId: string, entityId: string) => void }) {
  const [action, setAction] = useState<Action | null>(null);
  const rights = meta.requests?.permissions[record.id];
  const overdue = isOpen(record) && !!record.dueDate && record.dueDate < calendarDay();
  const incidents = state.caseNavigationReferences?.filter(item => item.sourceRequestId === record.id) ?? [];
  const isT2Demo = getT2DemoRequest(state)?.id === record.id;
  return <div className="request-detail"><header>
      <div className="request-badges">
        {isT2Demo && <span>{T2_DEMO_LABEL}</span>}<span className={'request-status status-' + record.status}>{requestStatusLabels[record.status]}</span><span>{requestKindLabels[record.kind]}</span></div>
      <h3>{record.title}</h3><button type="button" className="text-button" onClick={() => onOpenEntity(record.entityId)}><Building2 size={16} />{state.entities.find(item => item.id === record.entityId)?.name || 'Объект обращения'}</button>
      {isT2Demo && <a className="text-button" href={formatT2DemoMapRoute(meta)}>
        <MapPin size={16}/>Green Plaza, дом 8 на карте
      </a>}
    </header>
    <dl className="request-facts"><div><dt>Заявитель</dt><dd>{record.applicantLabel}</dd></div><div><dt>Поступило в кабинет</dt><dd>{at(record.createdAt)}</dd></div><div><dt>Ответственный</dt><dd>{record.assigneeLabel || 'Ожидает назначения'}</dd></div><div><dt>Контрольная дата</dt><dd className={overdue ? 'request-overdue' : ''}>{date(record.dueDate)}{overdue ? ' · срок прошёл' : ''}</dd></div><div><dt>Проверка основания</dt><dd>{basisLabels[record.basisDecision]}</dd></div><div><dt>Обновлено</dt><dd>{at(record.updatedAt)}</dd></div></dl>
    {incidents.length > 0 && <section><h4>Связанные инциденты</h4><div className="requests-actions">{incidents.map(incident => <button type="button" className="button secondary" key={incident.id} disabled={busy} onClick={() => onOpenEntity(incident.id)}>{incident.title}</button>)}</div></section>}
    {onCreateIncident && !incidents.length && (meta.isOwner || meta.role === 'owner' || meta.permissions?.[record.entityId]?.edit.includes('works')) && <div className="request-note is-info"><button type="button" className="button secondary" disabled={busy} onClick={() => onCreateIncident(record.id, record.entityId)}>Зарегистрировать инцидент по обращению</button><p>Связь сохраняется явно. Заявитель, текст переписки и вложения не копируются: рабочие сведения инцидента заполните отдельно.</p></div>}
    <section><h4>Содержание обращения</h4><p className="request-prose">{record.text}</p></section>
    <section><h4>Отношение к объекту и основание</h4><p className="request-prose"><b>{requestRelationLabels[record.applicantRelation]}</b> · указано заявителем</p><p className="request-prose">{record.relationBasis}</p>{record.basisReason && <div className="request-note"><b>Результат проверки основания</b><p className="request-prose">{record.basisReason}</p></div>}</section>
    {(record.ruleSnapshot || record.deadlineBasis) && <section><h4>Основание и срок рассмотрения</h4>{record.ruleSnapshot && <div className="request-note is-info"><p><b>{record.ruleSnapshot.title}</b> · {record.ruleSnapshot.period}</p><p>{record.ruleSnapshot.applicability}</p><p><a href={record.ruleSnapshot.sourceUrl} target="_blank" rel="noreferrer">{record.ruleSnapshot.article}</a> · основание сохранено {at(record.ruleSnapshot.capturedAt)}</p></div>}{record.deadlineBasis && <p className="request-prose">{record.deadlineBasis}</p>}<p className="form-note">Контрольная дата вводится с основанием. Изменения срока и прежние объяснения сохраняются в истории.</p></section>}
    {requiresBasis(record.kind) && record.basisDecision !== 'confirmed' && isOpen(record) && <p className="request-note is-warning">До содержательного ответа по документальному запросу ответственному нужно проверить основание заявителя. При недостатке сведений направляется отдельный запрос уточнения.</p>}
    {!action && <div className="requests-actions">{(['assign', 'basis', 'info', 'supplement', 'respond', 'close', 'reopen'] as const).filter(value => rights?.[permissionForAction[value]]).map(value => <button type="button" key={value} className={'button ' + (['respond', 'supplement', 'close'].includes(value) ? 'primary' : 'secondary')} disabled={busy} onClick={() => setAction(value)}>{value === 'basis' ? <ShieldCheck size={16} /> : value === 'assign' ? <UserRound size={16} /> : value === 'respond' || value === 'supplement' ? <Send size={16} /> : value === 'close' ? <CheckCheck size={16} /> : <MessageSquare size={16} />}{actionLabels[value]}</button>)}</div>}
    {action && <RequestActionForm key={`${record.id}:${action}`} record={record} state={state} meta={meta} action={action} onSubmit={onSubmit} onClose={() => setAction(null)} onRefresh={onRefresh} busy={busy} />}
    <section><h4>История рассмотрения</h4><div className="request-history">{record.history.map(entry => <article key={entry.id} className={'request-event' + (entry.kind === 'responded' ? ' is-response' : '')}><header><b>{historyLabels[entry.kind]}</b><time dateTime={entry.at}>{at(entry.at)}</time></header><small>{entry.actorLabel}</small>{entry.text && <p className="request-prose">{entry.text}</p>}{entry.assigneeLabel && <p className="request-prose">Ответственный: {entry.assigneeLabel}</p>}{entry.dueDate && <p className="request-prose">Контрольная дата: {date(entry.dueDate)}</p>}{entry.deadlineBasis && <p className="request-prose">Основание срока: {entry.deadlineBasis}</p>}{entry.documentIds?.length ? <div className="request-document-links">{entry.documentIds.flatMap(id => { const document = state.documents.find(item => item.id === id); if (!document) return []; const params = new URLSearchParams(); if (meta.workspaceId) params.set('workspaceId', meta.workspaceId); if (meta.membershipId) params.set('membershipId', meta.membershipId); return [<a key={id} className="button secondary" href={'/api/documents/' + encodeURIComponent(id) + (params.size ? '?' + params.toString() : '')} target="_blank" rel="noreferrer"><Download size={16} /><span>{document.title}<small>{document.filename}</small></span></a>]; })}</div> : null}{entry.documentsRestricted && <p className="form-note">Часть документов этого ответа сейчас недоступна в пределах ваших полномочий. История ответа сохраняется.</p>}</article>)}</div></section>
    <RequestIdentity record={record} workspaceId={meta.workspaceId} />
  </div>;
}

export interface RequestsViewState { view:'requests'|'inbox'; query:string; filter:string; houseFilter:string; inboxFilter:'unread'|'all'; limit:number; inboxLimit:number }

export default function RequestsPanel({ state, meta, onSubmit, onOpenEntity, onRefresh, onCreateIncident, initialEntityId, initialRecordId, onRecordOpened, onRecordClosed, contextBack, viewState, onViewStateChange, busy = false, error = '', compact = false, overlayActive = true }: PanelProps) {
  const [view, setView] = useState<'requests' | 'inbox'>(viewState?.view||'requests'), [query, setQuery] = useState(viewState?.query||''), [filter, setFilter] = useState(viewState?.filter||'all');
  const [houseFilter, setHouseFilter] = useState(initialEntityId || viewState?.houseFilter || ''), [selected, setSelected] = useState<string | null>(initialRecordId || null), [creating, setCreating] = useState(false);
  const [inboxFilter, setInboxFilter] = useState<'unread' | 'all'>(viewState?.inboxFilter||'unread'), [limit, setLimit] = useState(viewState?.limit||24), [inboxLimit, setInboxLimit] = useState(viewState?.inboxLimit||24);
  useEffect(()=>{onViewStateChange?.({view,query,filter,houseFilter,inboxFilter,limit,inboxLimit});},[onViewStateChange,view,query,filter,houseFilter,inboxFilter,limit,inboxLimit]);
  const [refreshing, setRefreshing] = useState(false), [noticeSaving, setNoticeSaving] = useState<string | null>(null), [localError, setLocalError] = useState('');
  const [previousInitialRecord, setPreviousInitialRecord] = useState(initialRecordId);
  // Incoming deep links are render inputs; keeping the modal mounted preserves any active action draft.
  if (initialRecordId !== previousInitialRecord) {
    setPreviousInitialRecord(initialRecordId);
    if (initialRecordId || onRecordClosed) { setSelected(initialRecordId||null); setCreating(false); }
  }
  const records = (state.requests || []).filter(item => !initialEntityId || item.entityId === initialEntityId);
  const q = query.trim().toLocaleLowerCase('ru');
  const today = calendarDay();
  const inHouse = (entityId: string) => !houseFilter || entityId === houseFilter;
  const filtered = records.filter(item => inHouse(item.entityId) && (!q || [item.title, item.text, item.id, state.entities.find(entity => entity.id === item.entityId)?.name].join(' ').toLocaleLowerCase('ru').includes(q)) && (filter === 'all' || filter === 'active' && isOpen(item) || filter === 'overdue' && isOpen(item) && !!item.dueDate && item.dueDate < today || item.status === filter)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  const notices = (meta.requests?.inbox.items || []).filter(item => (!initialEntityId || item.entityId === initialEntityId) && inHouse(item.entityId));
  const shownNotices = notices.filter(item => inboxFilter === 'all' || !item.readAt);
  const unread = notices.filter(item => !item.readAt).length;
  const houses = state.entities.filter(item => (meta.requests?.createEntityIds || []).includes(item.id) || records.some(record => record.entityId === item.id));
  const selectedRecord = state.requests?.find(item => item.id === selected);
  const helpObjectId=selectedRecord?.entityId||houseFilter||initialEntityId;
  const housingHelp=helpObjectId?state.entities.some(entity=>entity.id===helpObjectId&&isHouseEntity(entity)):houses.some(isHouseEntity);
  const canCreate = !!meta.requests?.createEntityIds.some(id => !initialEntityId || id === initialEntityId);
  async function refresh() { if (!onRefresh || refreshing || busy) return; setRefreshing(true); setLocalError(''); try { await onRefresh(); } catch { setLocalError('Не удалось обновить обращения. Повторите обновление.'); } finally { setRefreshing(false); } }
  function open(id: string) { setSelected(id); setCreating(false); onRecordOpened?.(id); }
  async function markNotice(id: string, read: boolean) { if (busy || noticeSaving) return; setNoticeSaving(id); setLocalError(''); try { if (!await onSubmit({ action: 'request.inbox.read', id, read })) setLocalError('Отметка прочтения не сохранена. Обновите данные и повторите.'); } catch { setLocalError('Не удалось сохранить отметку прочтения.'); } finally { setNoticeSaving(null); } }
  return <section className={'requests-panel' + (compact ? ' requests-compact' : '')}>
    <header className="requests-heading"><div>{compact ? <h2>Обращения по объекту</h2> : <h1>Обращения</h1>}<p>Вопрос, основание, ответственный и ответ — в одном деле. Каждое обращение связано с объектом и личным кабинетом заявителя.</p></div><div className="requests-actions">{onRefresh && <button type="button" className="button secondary" disabled={busy || refreshing} onClick={() => void refresh()}><RefreshCw size={16} />{refreshing ? 'Обновляем…' : 'Обновить'}</button>}{canCreate && <button type="button" className="button primary" disabled={busy} onClick={() => setCreating(true)}><Plus size={16} />Новое обращение</button>}</div></header>
    <div className="requests-metrics"><div><b>{records.filter(isOpen).length}</b><span>На рассмотрении</span></div><div><b>{records.filter(item => item.status === 'answered').length}</b><span>Ответ подготовлен</span></div><div><b>{unread}</b><span>Непрочитанных уведомлений</span></div></div>
    <nav className="requests-tabs" aria-label="Обращения и уведомления"><button type="button" className={view === 'requests' ? 'active' : ''} aria-pressed={view === 'requests'} onClick={() => setView('requests')}><MessageSquare size={18} />Обращения</button><button type="button" className={view === 'inbox' ? 'active' : ''} aria-pressed={view === 'inbox'} onClick={() => setView('inbox')}><Bell size={18} />Уведомления{unread > 0 && <b>{unread}</b>}</button></nav>
    {(error || localError) && <p role="alert" className="request-error">{error || localError}</p>}
    <div className="requests-toolbar">{view === 'requests' && <label className="requests-search"><Search size={18} /><input aria-label="Найти обращение" value={query} onChange={event => { setQuery(event.target.value); setLimit(24); }} placeholder="Тема, объект или ID обращения" /></label>}{!initialEntityId && <select aria-label="Объект обращения" value={houseFilter} onChange={event => { setHouseFilter(event.target.value); setLimit(24); setInboxLimit(24); }}><option value="">Все доступные объекты</option>{houseFilter && !houses.some(item => item.id === houseFilter) && <option value={houseFilter}>Прежний объект недоступен</option>}{houses.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}</select>}{view === 'requests' && <select aria-label="Состояние обращения" value={filter} onChange={event => { setFilter(event.target.value); setLimit(24); }}><option value="active">На рассмотрении</option><option value="all">Все обращения</option><option value="overdue">Срок прошёл</option>{Object.entries(requestStatusLabels).map(([id, label]) => <option value={id} key={id}>{label}</option>)}</select>}</div>
    {view === 'requests' ? <>{filtered.length ? <div className="requests-list">{filtered.slice(0, limit).map(item => <article className="request-card" key={item.id}><div className="request-badges"><span className={'request-status status-' + item.status}>{requestStatusLabels[item.status]}</span><span>{requestKindLabels[item.kind]}</span></div><button type="button" className="request-title" onClick={() => open(item.id)}>{item.title}</button><p>{state.entities.find(entity => entity.id === item.entityId)?.name || 'Объект обращения'}</p><p className="request-excerpt">{item.text}</p><dl><div><dt>Ответственный</dt><dd>{item.assigneeLabel || 'Ожидает назначения'}</dd></div><div><dt>Контрольная дата</dt><dd className={isOpen(item) && !!item.dueDate && item.dueDate < today ? 'request-overdue' : ''}>{date(item.dueDate)}</dd></div></dl><button type="button" className="button secondary" onClick={() => open(item.id)}>Открыть обращение</button></article>)}</div> : <Empty title={records.length ? 'Подходящих обращений нет' : 'Обращений пока нет'} text={records.length ? 'Измените поиск, объект или состояние. Завершённые обращения доступны в разделе «Все обращения».' : canCreate ? 'Выберите объект, опишите вопрос и укажите основание. После отправки дело появится у заявителя и владельца пространства для назначения ответственного.' : 'Обращения доступны по назначенным объектам. Проверьте подключение рабочего пространства и область доступа.'} />}{filtered.length > limit && <button type="button" className="button secondary requests-more" onClick={() => setLimit(value => value + 24)}>Показать ещё · {filtered.length - limit}</button>}</> : <section className="requests-inbox" aria-label="Личные уведомления об обращениях"><div className="requests-inbox-toolbar"><div className="requests-filters"><button type="button" className={inboxFilter === 'unread' ? 'active' : ''} aria-pressed={inboxFilter === 'unread'} onClick={() => { setInboxFilter('unread'); setInboxLimit(24); }}>Непрочитанные<b>{unread}</b></button><button type="button" className={inboxFilter === 'all' ? 'active' : ''} aria-pressed={inboxFilter === 'all'} onClick={() => { setInboxFilter('all'); setInboxLimit(24); }}>Все<b>{notices.length}</b></button></div><p>Прочтение сохраняется для вашего аккаунта и не меняет состояние обращения.</p></div>{shownNotices.length ? shownNotices.slice(0, inboxLimit).map(item => <article key={item.id} className={'request-notice severity-' + item.severity + (item.readAt ? ' is-read' : '')}>{item.kind === 'responded' || item.kind === 'closed' ? <CheckCheck size={21} /> : item.kind === 'due_soon' || item.kind === 'overdue' ? <CalendarDays size={21} /> : <Bell size={21} />}<div><div className="request-notice-meta"><span>{item.readAt ? 'Прочитано' : 'Новое'}{!item.actionable ? ' · История события' : ''}</span><time dateTime={item.at}>{item.dueDate ? `Срок ${date(item.dueDate)}` : at(item.at)}</time></div><button type="button" className="request-title" onClick={() => open(item.requestId)}>{item.title}</button><p>{item.detail}</p><small>{state.entities.find(entity => entity.id === item.entityId)?.name || 'Объект обращения'}</small><div className="requests-actions"><button type="button" className="button secondary" disabled={busy} onClick={() => open(item.requestId)}>Открыть обращение</button><button type="button" className="text-button" disabled={busy || !!noticeSaving} onClick={() => void markNotice(item.id, !item.readAt)}>{noticeSaving === item.id ? 'Сохраняем…' : item.readAt ? 'Отметить непрочитанным' : 'Отметить прочитанным'}</button></div></div></article>) : <Empty title={inboxFilter === 'unread' ? 'Непрочитанных уведомлений нет' : 'Уведомлений пока нет'} text={inboxFilter === 'unread' && notices.length ? 'Доступные события сохранены в разделе «Все».' : 'Здесь появятся изменения назначения, запросы сведений, ответы и напоминания по доступным вам обращениям.'} />}{shownNotices.length > inboxLimit && <button type="button" className="button secondary requests-more" onClick={() => setInboxLimit(value => value + 24)}>Показать ещё · {shownNotices.length - inboxLimit}</button>}</section>}
    <LegalHelp housing={housingHelp}/>
    {selected && !creating && <Modal active={overlayActive} wide title="Дело обращения" contextBack={contextBack} onClose={() => { if (!busy) {if(onRecordClosed)onRecordClosed();else setSelected(null);} }}>{selectedRecord ? <RequestDetail key={selectedRecord.id} record={selectedRecord} state={state} meta={meta} busy={busy} onSubmit={onSubmit} onOpenEntity={onOpenEntity} onRefresh={onRefresh} onCreateIncident={onCreateIncident} /> : <Empty title="Обращение недоступно" text="Обновите данные и проверьте выбранное пространство и действующие полномочия." />}{error && <p className="request-error" role="alert">{error}</p>}</Modal>}
    {creating && <Modal active={overlayActive} wide title="Новое обращение" onClose={() => { if (!busy) setCreating(false); }}><NewRequestForm state={state} meta={meta} initialEntityId={initialEntityId || houseFilter || undefined} busy={busy} onSubmit={onSubmit} onClose={() => setCreating(false)} />{error && <p className="request-error" role="alert">{error}</p>}</Modal>}
  </section>;
}
