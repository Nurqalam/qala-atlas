'use client';

import { useState, type FormEvent } from 'react';
import { CalendarDays, Check, ClipboardList, FileText, Link2, Pencil, Plus, RefreshCw, ShieldCheck, Wallet, Wrench } from 'lucide-react';
import { documentsForRecord } from '@/lib/document-links';
import { regulatoryStatusLabels } from '@/lib/regulatory-contracts';
import type { DocumentRecord, Mutation, WorkOrder, WorkRevision, WorkspaceMeta, WorkspaceState } from '@/lib/contracts';
import { isWorkReferenceInScope } from '@/lib/house-scope';
import { getCommitmentSettlements } from '@/lib/operations';
import { getWorkListStage, workStatusLabels } from '@/lib/work-list';
import { buildWorkOrderDraft, reconcileWorkOrderDraft, type WorkOrderDraft, type WorkOrderDraftKey } from '@/lib/work-order-form';
import { canEditModule, canReadModule } from './OperationsPanel';
import { date, Field, money } from './ui-helpers';
import EstimateSummaryPanel from './EstimateSummaryPanel';
import RecordIdentity from './RecordIdentity';
import ServiceWorkProcess from './ServiceWorkProcess';
import WorkResponsibilityPanel from './WorkResponsibilityPanel';
import './work-case.css';

type CaseTab = 'process' | 'overview' | 'documents' | 'finance' | 'acceptance' | 'history';
export interface WorkLedgerRequest { entityId: string; workId: string; kind: 'expense' | 'commitment'; fund?: 'current' | 'savings'; commitmentId?: string }
const refTypes = { defectId: 'hop_defect', estimateId: 'hop_estimate', contractId: 'hop_contract' } as const;
const refLabels = { defectId: 'Дефект или обращение', estimateId: 'Смета', contractId: 'Договор' } as const;
const refSections = { defectId: 'condition', estimateId: 'finance', contractId: 'overview' } as const;
const steps = ['planned', 'in_progress', 'acceptance', 'completed'] as const;
const workFieldLabels: Record<WorkOrderDraftKey, string> = { title: 'Название работы', serviceId: 'Услуга', description: 'Описание', dueDate: 'Срок выполнения', priority: 'Приоритет', contractorId: 'Подрядчик', plannedAmount: 'Плановая стоимость', source: 'Основание и источник', defectId: 'Дефект или обращение', estimateId: 'Смета', contractId: 'Договор' };
function organizations(state: WorkspaceState, meta: WorkspaceMeta) {
  const refs = new Map((meta.organizationRefs || []).map(item => [item.id, item]));
  state.entities.filter(item => item.typeId === 'organization').forEach(item => refs.set(item.id, { id: item.id, name: item.name }));
  return [...refs.values()];
}

export function WorkOrderForm({ state, meta, selectedId, initialServiceId, work, onSubmit, onCancel, busy = false, canEdit = true }: {
  state: WorkspaceState; meta: WorkspaceMeta; selectedId?: string; initialServiceId?: string; work?: WorkOrder;
  onSubmit: (mutation: Mutation) => Promise<boolean>; onCancel?: () => void; busy?: boolean; canEdit?: boolean;
}) {
  const [baseline, setBaseline] = useState(work);
  const available = state.entities.filter(entity => canEditModule(meta, entity.id, 'works'));
  const initial = state.entities.find(entity => entity.id === (initialServiceId || selectedId));
  const initialService = initial && ['hop_service_plan', 'hop_business_service'].includes(initial.typeId) ? initial : undefined;
  const referenceKind = (Object.keys(refTypes) as Array<keyof typeof refTypes>).find(key => initial?.typeId === refTypes[key]);
  const defaultTarget = referenceKind || initialService ? initial?.parentId : initial?.id;
  const [entityId, setEntityId] = useState(baseline?.entityId || (available.some(entity => entity.id === defaultTarget) ? defaultTarget! : available[0]?.id || ''));
  const [values, setValues] = useState<WorkOrderDraft>(() => ({
    ...buildWorkOrderDraft(baseline), serviceId: baseline?.serviceId || initialService?.id || '',
    defectId: baseline?.defectId || (referenceKind === 'defectId' ? initial!.id : ''),
    estimateId: baseline?.estimateId || (referenceKind === 'estimateId' ? initial!.id : ''),
    contractId: baseline?.contractId || (referenceKind === 'contractId' ? initial!.id : ''),
  }));
  const [dirty, setDirty] = useState(new Set<WorkOrderDraftKey>());
  const [conflicts, setConflicts] = useState<WorkOrderDraftKey[]>([]);
  const [comparison, setComparison] = useState<WorkOrderDraft | null>(null);
  const [localError, setLocalError] = useState('');
  const finance = canEditModule(meta, entityId, 'finance');
  const orgs = organizations(state, meta);
  const stale = !!baseline && work?.version !== baseline.version;
  const locked = !canEdit || !meta.canWrite || !!baseline && (work?.status === 'completed' || !!work?.serviceId && work.status !== 'planned');
  function change<K extends keyof typeof values>(key: K, value: (typeof values)[K]) {
    setValues(previous => ({ ...previous, [key]: value })); setDirty(previous => new Set([...previous, key])); setLocalError('');
  }
  function reconcile() {
    if (!baseline || !work || locked) return;
    const current = buildWorkOrderDraft(work);
    const merged = reconcileWorkOrderDraft(buildWorkOrderDraft(baseline), values, dirty, current);
    setValues(merged.draft); setConflicts(merged.conflicts); setComparison(current); setBaseline(work); setLocalError('');
  }
  function resolve(key: WorkOrderDraftKey, useCurrent: boolean) {
    if (useCurrent && comparison) {
      setValues(previous => ({ ...previous, [key]: comparison[key] }));
      setDirty(previous => { const next = new Set(previous); next.delete(key); return next; });
    }
    setConflicts(previous => previous.filter(item => item !== key)); setLocalError('');
  }
  function comparisonLabel(key: WorkOrderDraftKey, value: string): string {
    if (!value) return key === 'plannedAmount' ? 'Не указана' : 'Не заполнено';
    if (key === 'dueDate') return date(value);
    if (key === 'priority') return value === 'high' ? 'Высокий' : 'Обычный';
    if (key === 'plannedAmount') return Number.isFinite(Number(value)) ? money(Number(value)) : value;
    if (key === 'contractorId') return orgs.find(item => item.id === value)?.name || 'Связанная организация недоступна';
    if (key.endsWith('Id')) return state.entities.find(item => item.id === value)?.name || 'Связанная запись недоступна';
    return value;
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setLocalError('');
    if (locked || stale || conflicts.length) { setLocalError('Проверьте доступ и сверьте форму с текущей версией задания.'); return; }
    const input: WorkRevision = {
      title: values.title.trim(), description: values.description.trim(), dueDate: values.dueDate,
      priority: values.priority as WorkOrder['priority'], contractorId: values.contractorId || null,
      source: values.source.trim(), serviceId: values.serviceId || null, defectId: values.defectId || null, contractId: values.contractId || null,
      ...(finance ? { plannedAmount: values.plannedAmount === '' ? null : Number(values.plannedAmount), estimateId: values.estimateId || null } : {}),
    };
    if (baseline) {
      const patch = Object.fromEntries(Object.entries(input).filter(([key, value]) => dirty.has(key as WorkOrderDraftKey) && value !== (baseline[key as keyof WorkRevision] ?? (key.endsWith('Id') || key === 'plannedAmount' ? null : '')))) as WorkRevision;
      if (!Object.keys(patch).length) { setLocalError('Измените хотя бы одно поле.'); return; }
      if (!await onSubmit({ action: 'work.revise', id: baseline.id, version: baseline.version, patch })) setLocalError('Изменение не сохранено. Проверьте сообщение об ошибке.');
    } else {
      if (!await onSubmit({ action: 'work.create', work: {
        entityId, title: input.title!, description: input.description!, dueDate: input.dueDate!, priority: input.priority!,
        contractorId: input.contractorId!, source: input.source!, status: 'planned', plannedAmount: finance ? input.plannedAmount ?? null : null, actualAmount: 0,
        serviceId: input.serviceId, defectId: input.defectId, contractId: input.contractId, ...(finance ? { estimateId: input.estimateId } : {}),
      } })) setLocalError('Работа не сохранена. Проверьте сообщение об ошибке.');
    }
  }
  return <form className="editor-form work-order-form" onSubmit={event => void submit(event)}>
    {stale && <div className="wrp-notice" role="status"><RefreshCw size={20}/><div><p>Задание изменилось. Введённые значения сохранены в форме. Сверьте их перед сохранением.</p>{!locked && <button type="button" className="button secondary" disabled={busy} onClick={reconcile}>Сверить с текущей версией</button>}</div></div>}
    {locked && <p className="wrp-warning" role="status">Задание принято, начато по зафиксированным условиям или больше недоступно для изменения. Введённый текст сохранён в открытой форме.</p>}
    {conflicts.length > 0 && <section className="wrp-conflicts" aria-label="Сверка задания"><h4>Выберите значения для сохранения</h4>{conflicts.map(key => <article key={key}><h5>{workFieldLabels[key]}</h5><div><p><span>В форме</span><b>{comparisonLabel(key, values[key])}</b></p><p><span>Текущее значение</span><b>{comparisonLabel(key, comparison?.[key] || '')}</b></p></div><div className="wrp-conflict-actions"><button type="button" className="button secondary" disabled={busy || stale || locked} onClick={() => resolve(key, true)}>Взять текущее значение</button><button type="button" className="button secondary" disabled={busy || stale || locked} onClick={() => resolve(key, false)}>Оставить моё</button></div></article>)}</section>}
    <fieldset disabled={busy || locked} className="operation-fields">
    <Field label="Объект работы *"><select required value={entityId} disabled={!!baseline} onChange={event => { setEntityId(event.target.value); setValues(previous => ({ ...previous, serviceId: '', defectId: '', estimateId: '', contractId: '' })); }}>
      {!entityId && <option value="">Выберите объект</option>}{available.map(entity => <option value={entity.id} key={entity.id}>{entity.name}</option>)}
    </select></Field>
    <Field label="Услуга"><select value={values.serviceId} disabled={!!baseline && baseline.status !== 'planned'} onChange={event => change('serviceId', event.target.value)}><option value="">Работа без связи с услугой</option>{state.entities.filter(entity => ['hop_service_plan', 'hop_business_service'].includes(entity.typeId) && isWorkReferenceInScope(state, entityId, entity.id) && canReadModule(meta, entity.id, 'utilities') && ((meta.isOwner || meta.role === 'owner') || !entity.createdByOrganizationId || entity.createdByOrganizationId === meta.organizationId)).map(service => <option key={service.id} value={service.id}>{service.name}</option>)}</select></Field>
    {values.serviceId && <p className="form-note">Отчёт исполнителя, проверка и расходы будут связаны с этой услугой. При начале работы система сохранит выбранные условия, договор и смету.</p>}
    <Field label="Название работы *"><input required maxLength={180} value={values.title} onChange={event => change('title', event.target.value)}/></Field>
    <Field label="Описание"><textarea maxLength={2000} rows={3} value={values.description} onChange={event => change('description', event.target.value)}/></Field>
    <div className="form-grid">
      <Field label="Срок выполнения *"><input required type="date" value={values.dueDate} onChange={event => change('dueDate', event.target.value)}/></Field>
      <Field label="Приоритет"><select value={values.priority} onChange={event => change('priority', event.target.value as WorkOrder['priority'])}><option value="normal">Обычный</option><option value="high">Высокий</option></select></Field>
      <Field label="Подрядчик"><select value={values.contractorId} onChange={event => change('contractorId', event.target.value)}><option value="">{baseline?.contractorRestricted ? 'Текущее назначение · доступ ограничен' : 'Не назначен'}</option>{orgs.map(org => <option key={org.id} value={org.id}>{org.name}</option>)}</select></Field>
      {finance && <Field label="Плановая стоимость, ₸"><input type="number" min="0" step="0.01" value={values.plannedAmount} onChange={event => change('plannedAmount', event.target.value)}/></Field>}
    </div>
    {finance && <p className="form-note">Если стоимость пока неизвестна, оставьте поле пустым. Укажите 0 только для подтверждённой работы без оплаты.</p>}
    <fieldset className="form-section"><legend>Связанные записи</legend><div className="form-grid">{(Object.keys(refTypes) as Array<keyof typeof refTypes>).filter(key => key !== 'estimateId' || finance).map(key => {
      const choices = state.entities.filter(entity => entity.typeId === refTypes[key] && isWorkReferenceInScope(state, entityId, entity.id) && canReadModule(meta, entity.id, refSections[key]));
      return <Field key={key} label={refLabels[key]}><select value={values[key]} onChange={event => change(key, event.target.value)}><option value="">Не выбрано</option>{values[key] && !choices.some(item => item.id === values[key]) && <option value={values[key]}>Текущая связь</option>}{choices.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>;
    })}</div><p className="form-note">Выберите записи из паспорта этого дома. Добавлять связь можно и после создания работы.</p></fieldset>
    <Field label="Основание и источник *"><textarea required maxLength={1000} rows={2} value={values.source} onChange={event => change('source', event.target.value)} placeholder="План обслуживания, обращение или акт осмотра"/></Field>
    {localError && <p role="alert" className="modal-error">{localError}</p>}
    <div className="work-case-actions">{onCancel && <button type="button" className="button secondary" disabled={busy} onClick={onCancel}>Отмена</button>}<button type="submit" className="button primary" disabled={busy || !entityId || stale || conflicts.length > 0}><Check size={16}/>{busy ? 'Сохраняем…' : baseline ? 'Сохранить изменения' : 'Добавить в план'}</button></div>
  </fieldset>{locked && onCancel && <button type="button" className="button secondary" disabled={busy} onClick={onCancel}>Закрыть форму</button>}</form>;
}

function AcceptanceForm({ work, documents, busy, onSubmit }: { work: WorkOrder; documents: DocumentRecord[]; busy: boolean; onSubmit: (mutation: Mutation) => Promise<boolean> }) {
  const [version, setVersion] = useState(work.version);
  const [documentId, setDocumentId] = useState('');
  const [basis, setBasis] = useState('');
  const stale = version !== work.version;
  return <form className="editor-form" onSubmit={event => { event.preventDefault(); if (stale) return; void onSubmit({ action: 'work.update', id: work.id, version, status: 'completed', acceptanceDocumentId: documentId || null, acceptanceBasis: basis.trim() || null }); }}>
    {stale && <div className="wrp-notice" role="status"><RefreshCw size={20}/><div><p>Задание изменилось. Проверьте текущие сведения перед приёмкой. Основание и выбранный документ сохранены в форме.</p><button type="button" className="button secondary" disabled={busy} onClick={() => setVersion(work.version)}>Сверить с текущей версией</button></div></div>}
    <fieldset disabled={busy} className="operation-fields">
    <Field label="Документ приёмки"><select value={documentId} onChange={event => setDocumentId(event.target.value)}><option value="">Выберите прикреплённый документ</option>{documents.map(document => <option key={document.id} value={document.id}>{document.title}</option>)}</select></Field>
    <Field label={documentId ? 'Комментарий к приёмке' : 'Основание приёмки *'}><textarea required={!documentId} maxLength={1000} rows={3} value={basis} onChange={event => setBasis(event.target.value)} placeholder="Номер и дата акта, результат проверки, принятый объём"/></Field>
    <p className="form-note">Приёмка сохраняет основание и дату завершения. Расходы учитываются отдельно по финансовым документам.</p>
    <button type="submit" className="button primary" disabled={busy || stale}><ShieldCheck size={16}/>{busy ? 'Сохраняем…' : 'Принять работу'}</button>
  </fieldset></form>;
}

export default function WorkCasePanel({ state, meta, workId, onSubmit, onOpenEntity, onOpenDocument, onOpenRecord, onOpenCalendar, onAddDocument, onAddLedger, getDocumentUrl, busy = false, error = '' }: {
  state: WorkspaceState; meta: WorkspaceMeta; workId: string; onSubmit: (mutation: Mutation) => Promise<boolean>;
  onOpenDocument?: (id:string)=>void; onOpenRecord?: (id:string)=>void;
  onOpenCalendar?: (planId: string) => void;
  onOpenEntity: (id: string) => void; onAddDocument: (work: WorkOrder) => void; onAddLedger: (request: WorkLedgerRequest) => void;
  getDocumentUrl: (document: DocumentRecord) => string; busy?: boolean; error?: string;
}) {
  const [tab, setTab] = useState<CaseTab>(() => state.works.some(item => item.id === workId && (item.serviceId || item.serviceProcess)) ? 'process' : 'overview');
  const [editing, setEditing] = useState(false);
  const work = state.works.find(item => item.id === workId);
  if (!work) return <p className="work-case-empty">Работа недоступна в этом пространстве.</p>;
  const stage = getWorkListStage(work, state.workReports?.find(report => report.workId === work.id));
  const owner = meta.isOwner === true || meta.role === 'owner';
  const serviceProcess = !!(work.serviceId || work.serviceProcess);
  const service = work.serviceId ? state.entities.find(item => item.id === work.serviceId) : undefined;
  const serviceOwned = owner || ((!work.createdByOrganizationId || work.createdByOrganizationId === meta.organizationId) && (!service?.createdByOrganizationId || service.createdByOrganizationId === meta.organizationId));
  const permissions = meta.workPermissions?.[work.id];
  const canUploadDocument = meta.canWrite && (permissions?.documentUpload ?? (canEditModule(meta, work.entityId, 'documents') && (owner || !work.responsibility)));
  const canExecute = meta.canWrite && (permissions?.edit ?? (canEditModule(meta, work.entityId, 'works') && serviceOwned)) && work.status !== 'completed';
  const canRevise = meta.canWrite && (permissions?.revise ?? permissions?.edit ?? (canEditModule(meta, work.entityId, 'works') && serviceOwned)) && work.status !== 'completed' && (!serviceProcess || work.status === 'planned');
  const canAccept = meta.workPermissions?.[work.id]?.review ?? (owner || !!meta.permissions?.[work.entityId]?.accept);
  const finance = !work.costsRestricted && canReadModule(meta, work.entityId, 'finance');
  const entity = state.entities.find(item => item.id === work.entityId);
  const docs = state.documents.filter(document => document.workId === work.id && document.entityId === work.entityId);
  const visibleDocuments = documentsForRecord(state, work.id);
  const linkedInstructions = (state.governanceInstructions||[]).filter(item=>item.workId===work.id);
  const linkedRegulatoryCases = (state.regulatoryCases||[]).filter(item=>item.workId===work.id);
  const entries = finance ? state.ledger.filter(entry => entry.workId === work.id) : [];
  const active = entries.filter(entry => !entry.voidedAt);
  const payments = active.filter(entry => entry.kind === 'expense');
  const paid = payments.reduce((sum, entry) => sum + Math.round(entry.amount * 100), 0) / 100;
  const settlements = getCommitmentSettlements(state);
  const obligations = active.filter(entry => entry.kind === 'commitment');
  const remaining = obligations.reduce((sum, entry) => sum + Math.round((settlements.get(entry.id)?.remainingAmount ?? entry.amount) * 100), 0) / 100;
  const orgName = organizations(state, meta).find(org => org.id === work.contractorId)?.name;
  const act = docs.find(document => document.id === work.acceptanceDocumentId);
  const editableFinance = canEditModule(meta, work.entityId, 'finance');
  const linked = (Object.keys(refTypes) as Array<keyof typeof refTypes>).filter(key => key !== 'estimateId' || finance).map(key => ({ key, label: refLabels[key], entity: state.entities.find(item => item.id === work[key]) }));
  const estimates = finance && work.estimateId ? state.entities.find(item => item.id === work.estimateId && canReadModule(meta, item.id, 'finance')) : undefined;
  const actions = (kind: WorkLedgerRequest['kind']) => onAddLedger({ entityId: work.entityId, workId: work.id, kind });
  return <div className="work-case">
    {work.recurrence && onOpenCalendar && <div className="work-calendar-link"><CalendarDays size={17}/><span>Повторение {date(work.recurrence.date)} · версия плана {work.recurrence.planVersion}</span><button type="button" className="text-button" onClick={() => onOpenCalendar(work.recurrence!.planId)}>Открыть повторяемый план</button></div>}
    <header className="work-case-header">
      <div>
        <span className={'status status-' + (stage === 'returned' ? 'attention' : stage)}>{workStatusLabels[stage]}</span>
        <h3>{work.title}</h3>
        <RecordIdentity id={work.id} workspaceId={meta.workspaceId} version={work.version} link subtree/>
        <button className="text-button" disabled={busy} onClick={() => onOpenEntity(work.entityId)}><Wrench size={15}/>{entity?.name || 'Объект работы'}</button>
      </div>
      {canRevise && <button className="button secondary" disabled={busy} onClick={() => setEditing(!editing)}><Pencil size={15}/>{editing ? 'Закрыть форму' : 'Изменить задание'}</button>}
    </header>
    {work.status === 'completed' && act && onOpenDocument && <section className="work-case-section">
      <div className="work-case-actions">
        <button type="button" className="button secondary" onClick={() => onOpenDocument(act.id)}><FileText size={17}/>{act.title}</button>
        <span>Срок выполнения {date(work.dueDate)}</span>
      </div>
    </section>}
    {linkedInstructions.length>0&&onOpenRecord&&<section className="work-case-section"><h4>Связанные поручения</h4>{linkedInstructions.map(item=><button key={item.id} type="button" className="text-button" onClick={()=>onOpenRecord(item.id)}><ClipboardList size={16}/>{item.title}</button>)}</section>}
    {linkedRegulatoryCases.length>0&&onOpenRecord&&<section className="work-case-section"><h4>Обязательства по работе</h4><div className="work-case-links">{linkedRegulatoryCases.map(item=><div key={item.id}><span>{regulatoryStatusLabels[item.status]} · Контрольная дата: {date(item.dueDate)}</span><button type="button" disabled={busy} onClick={()=>onOpenRecord(item.id)}><CalendarDays size={17}/>{item.title}</button></div>)}</div></section>}
    {editing ? <WorkOrderForm state={state} meta={meta} work={work} canEdit={canRevise} onSubmit={async mutation => { const ok = await onSubmit(mutation); if (ok) setEditing(false); return ok; }} onCancel={() => setEditing(false)} busy={busy}/> : <>
      <WorkResponsibilityPanel work={work} meta={meta} onSubmit={onSubmit} busy={busy} error={error}/>
      {!serviceProcess && <ol className="work-case-progress" aria-label="Этапы работы">{steps.map((status, index) => <li key={status} className={work.status === status ? 'current' : index < steps.indexOf(work.status) ? 'done' : ''} aria-current={work.status === status ? 'step' : undefined}><span>{index < steps.indexOf(work.status) ? <Check size={14}/> : index + 1}</span>{workStatusLabels[status]}</li>)}</ol>}
      <nav className="work-case-tabs" aria-label="Разделы дела работы">{([...(serviceProcess ? [{ id: 'process', label: 'Процесс услуги', icon: ClipboardList }] : []), { id: 'overview', label: 'Связи и задание', icon: Link2 }, { id: 'documents', label: 'Документы', icon: FileText }, ...(finance ? [{ id: 'finance', label: 'Смета и расходы', icon: Wallet }] : []), ...(!serviceProcess ? [{ id: 'acceptance', label: 'Приёмка', icon: ShieldCheck }] : []), { id: 'history', label: 'История', icon: CalendarDays }]).map(item => <button key={item.id} className={tab === item.id ? 'active' : ''} disabled={busy} onClick={() => setTab(item.id as CaseTab)} aria-pressed={tab === item.id}><item.icon size={16}/>{item.label}</button>)}</nav>
      {tab === 'process' && serviceProcess && <ServiceWorkProcess state={state} meta={meta} work={work} onSubmit={onSubmit} onOpenEntity={onOpenEntity} onAddDocument={onAddDocument} onAddLedger={onAddLedger} getDocumentUrl={getDocumentUrl} busy={busy} error={error}/>}
      {tab === 'overview' && <section className="work-case-section">
        <div className="work-case-facts"><div><span>Срок выполнения</span><strong>{date(work.dueDate)}</strong></div><div><span>Подрядчик</span><strong>{orgName || (work.contractorRestricted ? 'Доступ ограничен' : 'Не назначен')}</strong></div><div><span>Приоритет</span><strong>{work.priority === 'high' ? 'Высокий' : 'Обычный'}</strong></div></div>
        {work.description && <p>{work.description}</p>}
        <div className="work-case-links">{serviceProcess && <div><span>Услуга</span>{service ? <button disabled={busy} onClick={() => onOpenEntity(service.id)}><ClipboardList size={17}/>{service.name}</button> : <p>Карточка услуги недоступна</p>}</div>}{linked.map(({ key, label, entity: target }) => <div key={key}><span>{label}</span>{target ? <button disabled={busy} onClick={() => onOpenEntity(target.id)}><ClipboardList size={17}/>{target.name}</button> : <p>Связь не указана или недоступна</p>}</div>)}</div>
        <div className="work-case-basis"><b>Основание задания</b><p>{work.source}</p></div>
        {canExecute && work.status === 'planned' && <button className="button primary" disabled={busy} onClick={() => void onSubmit({ action: 'work.update', id: work.id, version: work.version, status: 'in_progress' })}>Начать работу</button>}
        {canExecute && !serviceProcess && work.status === 'in_progress' && <button className="button primary" disabled={busy} onClick={() => void onSubmit({ action: 'work.update', id: work.id, version: work.version, status: 'acceptance' })}>Передать на приёмку</button>}
        {work.status === 'acceptance' && <button className="button primary" disabled={busy} onClick={() => setTab(serviceProcess ? 'process' : 'acceptance')}>Открыть приёмку</button>}
      </section>}
      {tab === 'documents' && <section className="work-case-section"><div className="work-case-section-title"><h4>Документы этой работы</h4>{canUploadDocument && <button className="button secondary" disabled={busy} onClick={() => onAddDocument(work)}><Plus size={15}/>Прикрепить документ</button>}</div>{visibleDocuments.length ? visibleDocuments.map(document => <article className="work-case-document" key={document.id}><FileText size={21}/><div><b>{document.title}</b><span>{document.category} · {date(document.uploadedAt)}</span></div>{onOpenDocument?<button type="button" className="text-button" onClick={()=>onOpenDocument(document.id)}>Просмотр и связи</button>:<a href={getDocumentUrl(document)} target="_blank" rel="noreferrer">Открыть</a>}</article>) : <p className="work-case-empty">Документы к этой работе не прикреплены.</p>}</section>}
      {tab === 'finance' && finance && <section className="work-case-section"><div className="work-case-facts"><div><span>План работы</span><strong>{work.plannedAmount == null ? 'Не указана' : money(work.plannedAmount)}</strong></div><div><span>Учтено расходов</span><strong>{payments.length ? money(paid) : '—'}</strong></div><div><span>Непогашенные обязательства</span><strong>{obligations.length ? money(remaining) : '—'}</strong></div></div>{estimates ? <>{serviceProcess && <p className="form-note">Текущая карточка сметы. Версия на начало выполнения сохранена в разделе «Процесс услуги».</p>}<EstimateSummaryPanel state={state} estimateId={estimates.id} onOpenRecord={busy ? undefined : onOpenEntity}/></> : <p className="work-case-empty">Смета не связана с работой или недоступна.</p>}
        {editableFinance && <div className="work-case-actions"><button className="button secondary" disabled={busy} onClick={() => actions('commitment')}><Plus size={15}/>Записать обязательство</button><button className="button secondary" disabled={busy || (serviceProcess && !work.acceptedReportId)} onClick={() => actions('expense')}><Plus size={15}/>Записать расход</button></div>}
        {serviceProcess && !work.acceptedReportId && <p className="form-note">Расход по этой работе можно учесть после приёмки отчёта.</p>}
        {entries.map(entry => { const settlement = entry.kind === 'commitment' ? settlements.get(entry.id) : null; return <article key={entry.id} className={'work-case-entry' + (entry.voidedAt ? ' voided' : '')}><div><b>{entry.title}</b><span>{date(entry.date)} · {entry.fund === 'current' ? 'Текущий фонд' : 'Накопительный фонд'} · {({ opening: 'Остаток', income: 'Поступление', expense: 'Расход', commitment: 'Обязательство' })[entry.kind]}</span><small>{entry.source}</small>{entry.voidedAt && <small>Аннулировано: {entry.voidReason}</small>}{settlement && !entry.voidedAt && <small>Погашено {money(settlement.settledAmount)} · осталось {money(settlement.remainingAmount)}</small>}{entry.commitmentId && <small>В счёт обязательства: {entries.find(item => item.id === entry.commitmentId)?.title || 'Связанная запись'}</small>}</div><strong>{money(entry.amount)}</strong>{settlement && settlement.remainingAmount > 0 && !entry.voidedAt && canEditModule(meta, entry.entityId, 'finance') && (!serviceProcess || !!work.acceptedReportId) && <button className="button secondary" disabled={busy} onClick={() => onAddLedger({ entityId: entry.entityId, workId: work.id, kind: 'expense', fund: entry.fund, commitmentId: entry.id })}>Учесть оплату</button>}</article>; })}
      </section>}
      {tab === 'acceptance' && !serviceProcess && <section className="work-case-section"><h4>Результат и основание приёмки</h4>{work.status === 'completed' ? <><p>Принято {date(work.acceptedAt)}</p>{work.acceptanceBasis && <p>{work.acceptanceBasis}</p>}{act && <a href={getDocumentUrl(act)} target="_blank" rel="noreferrer">{act.title}</a>}{!work.acceptanceBasis && !act && <p className="work-case-empty">Основание приёмки в доступных сведениях не указано.</p>}</> : work.status !== 'acceptance' ? <p className="work-case-empty">Приёмка доступна после передачи выполненной работы на проверку.</p> : canAccept ? <><AcceptanceForm key={work.id} work={work} documents={docs} busy={busy} onSubmit={onSubmit}/>{canUploadDocument && <button className="button secondary" disabled={busy} onClick={() => onAddDocument(work)}><Plus size={15}/>Прикрепить акт</button>}</> : <p className="work-case-empty">Работу принимает участник с полномочием приёмки.</p>}</section>}
      {tab === 'history' && <section className="work-case-section"><h4>Изменения задания</h4>{state.audit.filter(entry => entry.action.startsWith('work.') && entry.entityId === work.entityId && [entry.previous, entry.current].some(value => !!value && typeof value === 'object' && 'id' in value && value.id === work.id)).reverse().slice(0,30).map(entry => <article className="work-case-history" key={entry.id}><time>{date(entry.at)}</time><p>{entry.description}</p><small>{entry.actor}</small></article>)}<p className="work-case-muted">Текущая версия: {work.version}. В истории отображаются доступные изменения этой работы.</p></section>}
    </>}
    {error && <p className="modal-error" role="alert">{error}</p>}
  </div>;
}
