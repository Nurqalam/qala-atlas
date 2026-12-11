'use client';

import { useState, type FormEvent } from 'react';
import { Check, ClipboardCheck, ClipboardList, FileText, History, LockKeyhole, Pencil, Play, Plus, RotateCcw, Send, ShieldCheck, Wallet } from 'lucide-react';
import type { DocumentRecord, Mutation, WorkOrder, WorkPlanRecordSnapshot, WorkReport, WorkReportInput, WorkReportRound, WorkspaceMeta, WorkspaceState } from '@/lib/contracts';
import type { WorkLedgerRequest } from './WorkCasePanel';
import { buildWorkReportDraft as toDraft, reconcileWorkReportDraft, type WorkReportInputKey as InputKey, type WorkReportDraft as Draft } from '@/lib/work-report-form';
import { canEditModule, canReadModule } from './OperationsPanel';
import { date, Field, money } from './ui-helpers';
import RecordIdentity from './RecordIdentity';
import { isAccountingDetailField } from '@/lib/training-utility-accounting';
import './service-work-process.css';

export const workReportStatusLabel = { draft: 'Черновик', submitted: 'На проверке', returned: 'На доработке', accepted: 'Принят' } as const;
const inputLabels: Record<InputKey, string> = { periodFrom: 'Начало периода', periodTo: 'Конец периода', performedAt: 'Дата выполнения', summary: 'Выполненные работы', result: 'Результат и подтверждение', quantity: 'Объём', unit: 'Единица измерения', documentIds: 'Документы' };
function fieldText(value: unknown, documents: DocumentRecord[]) { return Array.isArray(value) ? value.map(id => documents.find(document => document.id === id)?.title || 'Связанный документ').join(', ') || 'Не выбрано' : value === '' || value === null || value === undefined ? 'Не заполнено' : String(value); }

function ReportContent({ input, documents, getDocumentUrl }: { input: WorkReportInput; documents: DocumentRecord[]; getDocumentUrl: (document: DocumentRecord) => string }) {
  const attached = documents.filter(document => input.documentIds.includes(document.id));
  return <div className="swp-report-content">
    <dl className="swp-report-dates"><div><dt>Период обслуживания</dt><dd>{date(input.periodFrom)} — {date(input.periodTo)}</dd></div><div><dt>Выполнено</dt><dd>{date(input.performedAt)}</dd></div>{input.quantity !== null && <div><dt>Объём</dt><dd>{new Intl.NumberFormat('ru-KZ').format(input.quantity)} {input.unit}</dd></div>}</dl>
    <div><h5>Выполненные работы</h5><p>{input.summary}</p></div><div><h5>Результат и подтверждение</h5><p>{input.result}</p></div>
    {attached.length > 0 && <div><h5>Документы отчёта</h5><ul className="swp-document-links">{attached.map(document => <li key={document.id}><FileText size={16}/><a href={getDocumentUrl(document)} target="_blank" rel="noreferrer">{document.title}</a></li>)}</ul></div>}
  </div>;
}

function DraftForm({ work, report, documents, busy, canEdit, externalError, onSubmit, onClose }: { work: WorkOrder; report?: WorkReport; documents: DocumentRecord[]; busy: boolean; canEdit: boolean; externalError: string; onSubmit: (mutation: Mutation) => Promise<boolean>; onClose: () => void }) {
  const [baseline, setBaseline] = useState(() => ({ workVersion: work.version, id: report?.id, version: report?.version || 0, values: toDraft(report) }));
  const [draft, setDraft] = useState(() => toDraft(report));
  const [dirty, setDirty] = useState(new Set<InputKey>());
  const [conflicts, setConflicts] = useState<InputKey[]>([]);
  const [localError, setLocalError] = useState('');
  const stale = work.version !== baseline.workVersion || (report?.version || 0) !== baseline.version || report?.id !== baseline.id;
  const locked = !canEdit || work.status !== 'in_progress' || (!!report && !['draft', 'returned'].includes(report.status));
  function change<K extends InputKey>(key: K, value: Draft[K]) { setDraft(previous => ({ ...previous, [key]: value })); setDirty(previous => new Set([...previous, key])); setLocalError(''); }
  function reconcile() {
    const latest = toDraft(report);
    const reconciled = reconcileWorkReportDraft(baseline.values, draft, dirty, latest);
    setDraft(reconciled.draft);
    setBaseline({ workVersion: work.version, id: report?.id, version: report?.version || 0, values: latest });
    setConflicts(reconciled.conflicts); setLocalError('');
  }
  function resolve(key: InputKey, server: boolean) {
    if (server) { setDraft(previous => ({ ...previous, [key]: baseline.values[key] })); setDirty(previous => new Set([...previous].filter(item => item !== key))); }
    setConflicts(previous => previous.filter(item => item !== key));
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setLocalError('');
    if (stale || conflicts.length || locked) { setLocalError('Сверьте форму с текущей версией перед сохранением.'); return; }
    const ok = await onSubmit({ action: 'work-report.save', workId: work.id, workVersion: baseline.workVersion, ...(baseline.id ? { id: baseline.id } : {}), version: baseline.version, report: { ...draft, summary: draft.summary.trim(), result: draft.result.trim(), quantity: draft.quantity === '' ? null : Number(draft.quantity), unit: draft.unit.trim() } });
    if (ok) onClose(); else setLocalError('Отчёт не сохранён. Введённые данные остались в форме.');
  }
  return <form className="editor-form swp-draft" onSubmit={event => void save(event)}>
    <div className="swp-section-heading"><div><h4>{baseline.id ? 'Редактирование отчёта' : 'Отчёт о выполнении'}</h4><p>Заполните результат, затем сохраните и отправьте на проверку.</p></div><span className="swp-version">{baseline.version ? `Версия ${baseline.version}` : 'Новая запись'}</span></div>
    {stale && <div className="swp-notice" role="status"><b>Данные работы изменились</b><p>Ваш ввод сохранён в форме. Сверьте его с текущей версией.</p>{!locked && <button className="button secondary" type="button" disabled={busy} onClick={reconcile}><RotateCcw size={16}/>Сверить с текущей версией</button>}</div>}
    {locked && <div className="swp-notice" role="alert"><b>Редактирование этой версии завершено</b><p>Отчёт отправлен, принят или недоступен для изменения с текущими правами. Введённый текст остаётся доступен для копирования.</p></div>}
    {conflicts.map(key => <div className="swp-conflict" key={key}><h5>{inputLabels[key]} изменилось в другом окне</h5><p><b>Текущее значение:</b> {fieldText(baseline.values[key], documents)}</p><p><b>Ваше значение:</b> {fieldText(draft[key], documents)}</p><div className="work-case-actions"><button type="button" className="button secondary" disabled={busy} onClick={() => resolve(key, true)}>Взять текущее значение</button><button type="button" className="button secondary" disabled={busy} onClick={() => resolve(key, false)}>Оставить моё</button></div></div>)}
    <fieldset disabled={busy || locked} className="operation-fields">
      <div className="form-grid"><Field label="Период: с *"><input type="date" required value={draft.periodFrom} max={draft.periodTo || undefined} onChange={event => change('periodFrom', event.target.value)}/></Field><Field label="Период: по *"><input type="date" required value={draft.periodTo} min={draft.periodFrom || undefined} onChange={event => change('periodTo', event.target.value)}/></Field><Field label="Дата выполнения *"><input type="date" required min={draft.periodFrom || undefined} max={draft.periodTo || undefined} value={draft.performedAt} onChange={event => change('performedAt', event.target.value)}/></Field></div>
      <Field label="Что выполнено *"><textarea required rows={4} maxLength={5000} value={draft.summary} onChange={event => change('summary', event.target.value)} placeholder="Опишите состав выполненных работ"/></Field>
      <Field label="Результат и подтверждение *"><textarea required rows={4} maxLength={5000} value={draft.result} onChange={event => change('result', event.target.value)} placeholder="Результат осмотра, замеры, устранённый дефект или другое подтверждение"/></Field>
      <div className="form-grid"><Field label="Объём"><input type="number" min="0" step="any" value={draft.quantity} onChange={event => change('quantity', event.target.value)}/></Field><Field label={draft.quantity !== '' ? 'Единица измерения *' : 'Единица измерения'}><input required={draft.quantity !== ''} maxLength={80} value={draft.unit} onChange={event => change('unit', event.target.value)} placeholder="м², шт., выезд"/></Field></div>
      <fieldset className="swp-evidence"><legend>Документы отчёта</legend>{documents.length ? documents.map(document => <label key={document.id}><input type="checkbox" checked={draft.documentIds.includes(document.id)} onChange={event => change('documentIds', event.target.checked ? [...draft.documentIds, document.id] : draft.documentIds.filter(id => id !== document.id))}/><span>{document.title}<small>{document.category} · {date(document.uploadedAt)}</small></span></label>) : <p className="form-note">Документы можно прикрепить к работе во вкладке «Документы», затем выбрать в отчёте.</p>}</fieldset>
      {localError && !externalError && <p className="swp-form-error" role="alert">{localError}</p>}
      <div className="work-case-actions"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>{dirty.size ? 'Закрыть без сохранения' : 'Закрыть форму'}</button><button type="submit" className="button primary" disabled={busy || stale || conflicts.length > 0 || locked}><Check size={16}/>{busy ? 'Сохраняем…' : 'Сохранить отчёт'}</button></div>
    </fieldset>
    {locked && <button className="button secondary" type="button" onClick={onClose}>К текущему отчёту</button>}
  </form>;
}

function ReviewForm({ work, report, documents, onSubmit, busy, externalError }: { work: WorkOrder; report: WorkReport; documents: DocumentRecord[]; onSubmit: (mutation: Mutation) => Promise<boolean>; busy: boolean; externalError: string }) {
  const [baseline, setBaseline] = useState({ workVersion: work.version, reportVersion: report.version });
  const [comment, setComment] = useState('');
  const [acceptanceDocumentId, setAcceptanceDocumentId] = useState('');
  const [decision, setDecision] = useState<'accept' | 'return'>('accept');
  const [localError, setLocalError] = useState('');
  const stale = baseline.workVersion !== work.version || baseline.reportVersion !== report.version;
  async function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setLocalError('');
    if (stale) { setLocalError('Сверьте текущую версию отчёта перед проверкой.'); return; }
    const ok = await onSubmit({ action: 'work-report.review', id: report.id, version: baseline.reportVersion, workVersion: baseline.workVersion, decision, comment: comment.trim(), acceptanceDocumentId: decision === 'accept' ? acceptanceDocumentId || null : null });
    if (!ok) setLocalError('Решение не сохранено. Проверьте текущую версию и сообщение об ошибке.');
  }
  return <form className="editor-form swp-review" onSubmit={event => void review(event)}><div className="swp-section-heading"><h4>Решение по отчёту</h4><span className="swp-version">Версия {baseline.reportVersion}</span></div>
    {stale && <div className="swp-notice" role="status"><p>Отчёт или работа изменились. Проверьте обновлённые сведения перед сохранением решения.</p><button className="button secondary" type="button" onClick={() => { setBaseline({ workVersion: work.version, reportVersion: report.version }); setLocalError(''); }}>Проверить текущую версию</button></div>}
    <fieldset disabled={busy} className="operation-fields"><Field label="Решение"><select value={decision} onChange={event => setDecision(event.target.value as 'accept' | 'return')}><option value="accept">Принять результат</option><option value="return">Вернуть на доработку</option></select></Field>
      <Field label={decision === 'return' ? 'Что нужно исправить *' : 'Основание приёмки *'}><textarea required maxLength={3000} rows={3} value={comment} onChange={event => setComment(event.target.value)} placeholder={decision === 'return' ? 'Укажите замечания и ожидаемый результат исправления' : 'Укажите проверенный объём, результат и основание решения'}/></Field>
      {decision === 'accept' && <Field label="Документ приёмки"><select value={acceptanceDocumentId} onChange={event => setAcceptanceDocumentId(event.target.value)}><option value="">Без отдельного документа</option>{documents.map(document => <option key={document.id} value={document.id}>{document.title}</option>)}</select></Field>}
      <p className="form-note">{decision === 'return' ? 'Исполнитель увидит замечания, внесёт исправления и отправит новую версию. Предыдущая подача останется в истории.' : 'Работа завершится с этой версией отчёта. После приёмки можно зарегистрировать расход по финансовому основанию.'}</p>
      {localError && !externalError && <p className="swp-form-error" role="alert">{localError}</p>}
      <button className={'button ' + (decision === 'accept' ? 'primary' : 'secondary')} type="submit" disabled={busy || stale}>{decision === 'accept' ? <ShieldCheck size={16}/> : <RotateCcw size={16}/>} {busy ? 'Сохраняем…' : decision === 'accept' ? 'Принять отчёт и завершить работу' : 'Вернуть с замечаниями'}</button>
    </fieldset>
  </form>;
}

function SnapshotRecord({ title, record, state, onOpenEntity }: { title: string; record: WorkPlanRecordSnapshot | null; state: WorkspaceState; onOpenEntity: (id: string) => void }) {
  const current = record ? state.entities.find(entity => entity.id === record.id) : undefined;
  return <div className="swp-snapshot-record"><h5>{title}</h5>{record ? <><div className="swp-snapshot-title"><b>{record.name}</b><span>Версия {record.version}</span></div>{current && current.version !== record.version && <p className="swp-snapshot-changed">Карточка обновлена до версии {current.version}. Для этой работы сохранена версия {record.version}.</p>}{record.description && <p>{record.description}</p>}<dl>{record.fields.filter(field => isAccountingDetailField(record.typeId,field.key,record.data) && record.data[field.key] !== null && record.data[field.key] !== undefined && record.data[field.key] !== '').map(field => <div key={field.key}><dt>{field.label}</dt><dd>{typeof record.data[field.key] === 'boolean' ? record.data[field.key] ? 'Да' : 'Нет' : field.type === 'date' ? date(String(record.data[field.key])) : String(record.data[field.key])}{field.unit ? ` ${field.unit}` : ''}</dd></div>)}</dl>{record.source && <p className="swp-snapshot-source"><b>Основание:</b> {record.source}</p>}{current && <button className="text-button" type="button" onClick={() => onOpenEntity(record.id)}>Открыть текущую карточку</button>}</> : <p className="swp-muted">Сведения не указаны или недоступны</p>}</div>;
}

function SubmissionHistory({ rounds, documents, getDocumentUrl }: { rounds: WorkReportRound[]; documents: DocumentRecord[]; getDocumentUrl: (document: DocumentRecord) => string }) {
  if (!rounds.length) return null;
  return <details className="swp-history"><summary><History size={17}/>История подачи и проверки <span>{rounds.length}</span></summary><div>{rounds.slice().reverse().map(round => <article key={round.number}><div className="swp-round-heading"><h5>Подача {round.number} · версия {round.version}</h5><span className={'swp-status ' + (round.decision === 'accept' ? 'accepted' : round.decision === 'return' ? 'returned' : 'submitted')}>{round.decision === 'accept' ? 'Принято' : round.decision === 'return' ? 'Возвращено' : 'На проверке'}</span></div><p className="swp-muted">Отправлено {date(round.submittedAt)} · {round.submittedBy}</p><ReportContent input={round.snapshot} documents={documents} getDocumentUrl={getDocumentUrl}/>{round.decision && <div className="swp-round-decision"><b>{round.decision === 'accept' ? 'Основание приёмки' : 'Замечания'}</b><p>{round.comment}</p><small>{date(round.reviewedAt)} · {round.reviewedBy}</small>{round.acceptanceDocumentId && documents.find(document => document.id === round.acceptanceDocumentId) && <a href={getDocumentUrl(documents.find(document => document.id === round.acceptanceDocumentId)!)} target="_blank" rel="noreferrer">Документ приёмки</a>}</div>}</article>)}</div></details>;
}

export default function ServiceWorkProcess({ state, meta, work, onSubmit, onOpenEntity, onAddDocument, onAddLedger, getDocumentUrl, busy = false, error = '' }: { state: WorkspaceState; meta: WorkspaceMeta; work: WorkOrder; onSubmit: (mutation: Mutation) => Promise<boolean>; onOpenEntity: (id: string) => void; onAddDocument: (work: WorkOrder) => void; onAddLedger: (request: WorkLedgerRequest) => void; getDocumentUrl: (document: DocumentRecord) => string; busy?: boolean; error?: string }) {
  const [editing, setEditing] = useState(false);
  const owner = meta.isOwner === true || meta.role === 'owner';
  const report = state.workReports?.find(item => item.workId === work.id);
  const service = state.entities.find(entity => entity.id === work.serviceId);
  const writable = meta.canWrite && canEditModule(meta, work.entityId, 'works') && (owner || ((!work.createdByOrganizationId || work.createdByOrganizationId === meta.organizationId) && (!service?.createdByOrganizationId || service.createdByOrganizationId === meta.organizationId)));
  const workRights = meta.workPermissions?.[work.id];
  const canUploadDocument = meta.canWrite && (workRights?.documentUpload ?? (canEditModule(meta, work.entityId, 'documents') && (owner || !work.responsibility)));
  const canEditReport = meta.canWrite && (workRights?.report ?? (writable && (report ? owner || report.canEdit === true : true))) && work.status === 'in_progress';
  const canSubmitReport = meta.canWrite && (workRights?.submit ?? canEditReport);
  const canStart = meta.canWrite && (workRights?.edit ?? writable);
  const canReview = meta.canWrite && report?.status === 'submitted' && (workRights?.review ?? (owner || report.canReview === true));
  const documents = state.documents.filter(document => document.workId === work.id && document.entityId === work.entityId);
  const finance = !work.costsRestricted && canReadModule(meta, work.entityId, 'finance');
  const expenses = finance ? state.ledger.filter(entry => entry.workId === work.id && entry.kind === 'expense' && !entry.voidedAt) : [];
  const expenseTotal = expenses.reduce((sum, entry) => sum + Math.round(entry.amount * 100), 0) / 100;
  const canExpense = meta.canWrite && canEditModule(meta, work.entityId, 'finance') && work.status === 'completed' && !!work.acceptedReportId;
  const lastRound = report?.rounds.at(-1);
  const stage = work.status === 'planned' ? 1 : work.status === 'completed' ? 5 : report?.status === 'submitted' ? 4 : report ? 3 : 2;
  const stageLabels = ['Услуга', 'План и смета', 'Выполнение', 'Отчёт', 'Приёмка', 'Расходы'];
  const guidance = work.status === 'planned' ? { title: 'Проверьте задание и начните работу', detail: 'При начале сохранятся версии условий услуги, договора и сметы. После этого задание перейдёт к выполнению.' } : work.status === 'completed' ? { title: 'Результат принят', detail: 'Принятая версия отчёта сохранена. Финансовая запись оформляется отдельно по документу, подтверждающему расход.' } : report?.status === 'submitted' ? { title: 'Отчёт ожидает проверки', detail: 'Уполномоченный участник принимает результат или возвращает отчёт с замечаниями.' } : report?.status === 'returned' ? { title: 'Исправьте замечания и отправьте отчёт повторно', detail: lastRound?.comment || 'Уточните результат выполнения и подготовьте новую версию отчёта.' } : report ? { title: 'Отчёт сохранён — проверьте и отправьте', detail: 'При отправке фиксируется версия отчёта. После отправки её проверяет ответственный участник.' } : { title: 'Работа выполняется', detail: 'По завершении опишите выполненные работы, результат и подтверждения в отчёте.' };
  const submit = onSubmit;
  return <section className="work-case-section service-work-process">
    <ol className="swp-progress" aria-label="Процесс оказания услуги">{stageLabels.map((label, index) => <li key={label} className={index === stage ? 'current' : index < stage ? 'done' : ''} aria-current={index === stage ? 'step' : undefined}><span>{index < stage ? <Check size={15}/> : index + 1}</span>{label}</li>)}</ol>
    <div className={'swp-next ' + (report?.status || work.status)}><div className="swp-next-icon">{work.status === 'completed' ? <ShieldCheck size={23}/> : report?.status === 'returned' ? <RotateCcw size={23}/> : <ClipboardList size={23}/>}</div><div><h4>{guidance.title}</h4><p>{guidance.detail}</p></div></div>
    <div className="swp-linked-service"><span>Услуга</span>{service ? <button className="text-button" type="button" onClick={() => onOpenEntity(service.id)}>{service.name}</button> : <b>Карточка услуги недоступна</b>}</div>
    {work.status === 'planned' && canStart && <button className="button primary swp-main-action" disabled={busy} onClick={() => void submit({ action: 'work.update', id: work.id, version: work.version, status: 'in_progress' })}><Play size={17}/>Начать работу</button>}
    {work.planSnapshot && <details className="swp-plan"><summary><LockKeyhole size={17}/><span>Условия на начало работы<small>Зафиксировано {date(work.planSnapshot.capturedAt)}</small></span></summary><div><dl className="swp-report-dates"><div><dt>Срок выполнения</dt><dd>{date(work.planSnapshot.dueDate)}</dd></div>{!work.planSnapshot.costsRestricted && <div><dt>Плановая стоимость</dt><dd>{work.planSnapshot.plannedAmount == null ? 'Не указана' : money(work.planSnapshot.plannedAmount)}</dd></div>}</dl><SnapshotRecord title="Условия услуги" record={work.planSnapshot.service} state={state} onOpenEntity={onOpenEntity}/><SnapshotRecord title="Договор" record={work.planSnapshot.contract} state={state} onOpenEntity={onOpenEntity}/>{!work.planSnapshot.costsRestricted && <><SnapshotRecord title="Смета" record={work.planSnapshot.estimate} state={state} onOpenEntity={onOpenEntity}/>{work.planSnapshot.estimateLines.length > 0 && <details className="swp-estimate-lines"><summary>Позиции сметы · {work.planSnapshot.estimateLines.length}</summary>{work.planSnapshot.estimateLines.map(line => <SnapshotRecord key={line.id} title="Позиция" record={line} state={state} onOpenEntity={onOpenEntity}/>)}</details>}</>}</div></details>}
    {editing ? <DraftForm work={work} report={report} documents={documents} busy={busy} canEdit={canEditReport} externalError={error} onSubmit={submit} onClose={() => setEditing(false)}/> : report ? <article className="swp-report"><div className="swp-section-heading"><div><h4>Отчёт о выполнении</h4><RecordIdentity id={report.id} workspaceId={meta.workspaceId} version={report.version} link subtree/></div><span className={'swp-status ' + report.status}>{workReportStatusLabel[report.status]}</span></div><ReportContent input={report} documents={documents} getDocumentUrl={getDocumentUrl}/><p className="swp-muted">Подготовил: {report.createdBy} · Обновлено {date(report.updatedAt)}</p>{canEditReport && ['draft', 'returned'].includes(report.status) && <div className="work-case-actions"><button className="button secondary" disabled={busy} onClick={() => setEditing(true)}><Pencil size={16}/>Редактировать отчёт</button><button className="button primary" disabled={busy || !canSubmitReport} onClick={() => void submit({ action: 'work-report.submit', id: report.id, version: report.version, workVersion: work.version })}><Send size={16}/>{report.status === 'returned' ? 'Отправить повторно' : 'Отправить на проверку'}</button></div>}</article> : work.status === 'in_progress' && <div className="swp-empty-report"><ClipboardCheck size={28}/><div><h4>Подготовьте отчёт о выполнении</h4><p>Период, состав работ, результат и документы будут связаны с этим заданием.</p></div>{canEditReport && <button className="button primary" disabled={busy} onClick={() => setEditing(true)}><Plus size={16}/>Создать отчёт</button>}</div>}
    {canReview && report && !editing && <ReviewForm work={work} report={report} documents={documents} busy={busy} externalError={error} onSubmit={submit}/>}
    {report?.status === 'submitted' && !canReview && <p className="swp-permission"><ShieldCheck size={17}/>Решение сохраняет участник с полномочием приёмки. Автор отправленного отчёта не принимает собственный результат.</p>}
    {report?.status === 'accepted' && lastRound && <div className="swp-accepted"><ShieldCheck size={20}/><div><h4>Принято {date(report.acceptedAt)}</h4><p>{lastRound.comment}</p><small>{lastRound.reviewedBy} · Подача {lastRound.number}, версия {lastRound.version}</small></div></div>}
    {report && <SubmissionHistory rounds={report.rounds} documents={documents} getDocumentUrl={getDocumentUrl}/>}
    {canUploadDocument && work.status !== 'completed' && !editing && <button className="button secondary swp-main-action" disabled={busy} onClick={() => onAddDocument(work)}><FileText size={16}/>Прикрепить документ к работе</button>}
    {work.status === 'completed' && <section className="swp-finance"><div className="swp-section-heading"><h4><Wallet size={19}/>Учёт расходов</h4>{finance && <strong>{expenses.length ? money(expenseTotal) : 'Расходы не внесены'}</strong>}</div>{finance ? <p>Расход получает ссылку на принятый отчёт и его версию. Укажите сумму, фонд, дату и финансовое основание.</p> : <p>Финансовые записи доступны участнику с правами на этот раздел.</p>}{canExpense && <button className="button primary" disabled={busy} onClick={() => onAddLedger({ entityId: work.entityId, workId: work.id, kind: 'expense' })}><Plus size={16}/>Записать расход</button>}</section>}
  </section>;
}
