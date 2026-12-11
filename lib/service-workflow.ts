import type { Entity, Mutation, ServiceWorkflowMutation, WorkOrder, WorkPlanRecordSnapshot, WorkPlanSnapshot, WorkReport, WorkReportInput, WorkspaceState } from './contracts.ts';
import { isWorkReferenceInScope } from './house-scope.ts';

export class ServiceWorkflowError extends Error {
  code: 'VALIDATION' | 'NOT_FOUND' | 'CONFLICT';
  constructor(message: string, code: ServiceWorkflowError['code'] = 'VALIDATION') { super(message); this.name = 'ServiceWorkflowError'; this.code = code; }
}
function fail(message: string, code: ServiceWorkflowError['code'] = 'VALIDATION'): never { throw new ServiceWorkflowError(message, code); }
const actions = new Set(['work-report.save', 'work-report.submit', 'work-report.review']);
export const SERVICE_TYPE_IDS = new Set(['hop_service_plan', 'hop_business_service']);
export interface WorkflowActor { organizationId: string | null; principalId?: string; isOwner?: boolean }
function text(value: unknown, label: string, max = 4000, required = true): asserts value is string {
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max || value.includes('\0')) fail(`${label}: укажите текст до ${max} символов.`);
}
function record(value: unknown, label: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail(`${label}: ожидается объект.`);
}
function keys(value: Record<string, unknown>, allowed: string[], label: string) {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(`${label}: неизвестное поле «${key}».`);
}
function date(value: unknown, label: string) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(`${label}: требуется дата ГГГГ-ММ-ДД.`);
  const instant = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(instant.getTime()) || instant.toISOString().slice(0, 10) !== value) fail(`${label}: дата не существует.`);
}
function version(actual: number, expected: unknown, label: string) {
  if (!Number.isSafeInteger(expected) || expected !== actual) fail(`${label} уже изменён. Обновите данные перед сохранением.`, 'CONFLICT');
}
export function serviceForWork(state: WorkspaceState, work: Pick<WorkOrder, 'entityId' | 'serviceId'>): Entity | null {
  if (work.serviceId === undefined || work.serviceId === null) return null;
  text(work.serviceId, 'Услуга', 180);
  const service = state.entities.find(entity => entity.id === work.serviceId) ?? fail('Услуга не найдена.', 'NOT_FOUND');
  if (!SERVICE_TYPE_IDS.has(service.typeId)) fail('Для работы выберите карточку услуги.');
  if (!isWorkReferenceInScope(state, work.entityId, service.id)) fail('Услуга должна относиться к тому же дому или составу обслуживаемого объекта.');
  return service;
}
export function captureWorkPlan(state: WorkspaceState, work: WorkOrder, now: string): WorkPlanSnapshot {
  const capture = (entity: Entity | undefined | null): WorkPlanRecordSnapshot | null => entity ? structuredClone({
    id: entity.id, typeId: entity.typeId, name: entity.name, version: entity.version,
    description: entity.description, source: entity.source, data: entity.data,
    fields: state.types.find(type => type.id === entity.typeId)?.fields || [],
  }) : null;
  const service = serviceForWork(state, work);
  if (!service || service.status === 'archived') fail('Для начала работы требуется действующая карточка услуги.');
  return {
    capturedAt: now, workVersion: work.version, title: work.title, description: work.description,
    dueDate: work.dueDate, plannedAmount: work.plannedAmount, contractorId: work.contractorId,
    service: capture(service), estimate: capture(state.entities.find(entity => entity.id === work.estimateId)),
    estimateLines: work.estimateId ? state.entities.filter(entity => entity.typeId === 'hop_estimate_line' && entity.parentId === work.estimateId).map(entity => capture(entity)!) : [],
    contract: capture(state.entities.find(entity => entity.id === work.contractId)),
  };
}
const inputKeys = ['periodFrom', 'periodTo', 'performedAt', 'summary', 'result', 'quantity', 'unit', 'documentIds'];
function reportInput(state: WorkspaceState, work: WorkOrder, input: WorkReportInput, now: string): WorkReportInput {
  record(input, 'Отчёт'); keys(input as unknown as Record<string, unknown>, inputKeys, 'Отчёт');
  date(input.periodFrom, 'Начало периода'); date(input.periodTo, 'Конец периода'); date(input.performedAt, 'Дата выполнения');
  if (input.periodTo < input.periodFrom) fail('Конец отчётного периода не может предшествовать его началу.');
  if (input.performedAt < input.periodFrom || input.performedAt > input.periodTo) fail('Дата выполнения должна находиться внутри отчётного периода.');
  const today = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Aqtau', year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date(now));
  if (input.performedAt > today || input.periodTo > today) fail('Отчёт о выполнении не может описывать будущий период.');
  text(input.summary, 'Выполненные работы', 5000); text(input.result, 'Результат проверки', 5000); text(input.unit, 'Единица объёма', 80, false);
  if (input.quantity !== null && (typeof input.quantity !== 'number' || !Number.isFinite(input.quantity) || input.quantity < 0 || input.quantity > 1e12)) fail('Объём должен быть неотрицательным числом или оставаться незаполненным.');
  if (input.quantity !== null && !input.unit.trim()) fail('Для объёма укажите единицу измерения.');
  if (!Array.isArray(input.documentIds) || input.documentIds.length > 50 || new Set(input.documentIds).size !== input.documentIds.length) fail('В отчёте допустимо до 50 различных документов.');
  for (const id of input.documentIds) {
    text(id, 'Документ отчёта', 180);
    const document = state.documents.find(item => item.id === id) ?? fail('Документ отчёта не найден.', 'NOT_FOUND');
    if (document.workId !== work.id || document.entityId !== work.entityId) fail('Документы отчёта должны быть прикреплены к этой работе.');
  }
  return { periodFrom: input.periodFrom, periodTo: input.periodTo, performedAt: input.performedAt, summary: input.summary.trim(), result: input.result.trim(), quantity: input.quantity, unit: input.unit.trim(), documentIds: [...input.documentIds] };
}
export function workReportInput(report: WorkReportInput): WorkReportInput {
  return { periodFrom: report.periodFrom, periodTo: report.periodTo, performedAt: report.performedAt, summary: report.summary, result: report.result, quantity: report.quantity, unit: report.unit, documentIds: [...report.documentIds] };
}

/** Workflow changes are one workspace revision, so a report and its work cannot split states. */
export function applyServiceWorkflowMutation(state: WorkspaceState, mutation: Mutation, actor: string, now: string, provenance?: WorkflowActor): WorkspaceState | undefined {
  if (!actions.has(mutation.action)) return undefined;
  const m = mutation as ServiceWorkflowMutation;
  const oldReport = 'id' in m && m.id ? state.workReports?.find(report => report.id === m.id) : undefined;
  const workId = m.action === 'work-report.save' ? m.workId : oldReport?.workId;
  const oldWork = state.works.find(work => work.id === workId) ?? fail('Работа или отчёт не найдены.', 'NOT_FOUND');
  version(oldWork.version, m.workVersion, 'План работы');
  const service = serviceForWork(state, oldWork);
  if (!service || !oldWork.planSnapshot) fail('Сначала начните работу, связанную с услугой.');
  const principalId = provenance?.principalId || actor;
  const next = structuredClone(state);
  let report: WorkReport;
  let changedWork = { ...oldWork, version: oldWork.version + 1 };
  let description = '';
  if (m.action === 'work-report.save') {
    keys(m as unknown as Record<string, unknown>, ['action', 'workId', 'workVersion', 'id', 'version', 'report'], 'Сохранение отчёта');
    if (oldWork.status !== 'in_progress') fail('Отчёт можно изменять только во время выполнения работы.');
    if (m.id && !oldReport) fail('Отчёт не найден.', 'NOT_FOUND');
    if (oldReport && oldReport.workId !== m.workId) fail('Отчёт относится к другой работе.');
    const other = state.workReports?.find(item => item.workId === oldWork.id && item.id !== oldReport?.id);
    if (other) fail('Для работы уже существует отчёт. Откройте его и продолжите заполнение.', 'CONFLICT');
    version(oldReport?.version ?? 0, m.version, 'Отчёт');
    if (oldReport && !['draft', 'returned'].includes(oldReport.status)) fail('Представленная версия отчёта не редактируется.');
    const input = reportInput(state, oldWork, m.report, now);
    report = oldReport ? { ...oldReport, ...input, version: oldReport.version + 1, updatedAt: now } : {
      ...input, id: `report-${crypto.randomUUID()}`, workId: oldWork.id, entityId: oldWork.entityId, serviceId: service.id,
      status: 'draft', version: 1, createdAt: now, updatedAt: now, createdBy: actor, createdByPrincipalId: principalId,
      createdByOrganizationId: provenance?.organizationId || null, submittedAt: null, acceptedAt: null, rounds: [],
    };
    description = `${oldReport ? 'Обновлён' : 'Создан'} отчёт по работе «${oldWork.title}».`;
  } else {
    if (!oldReport) fail('Отчёт не найден.', 'NOT_FOUND');
    version(oldReport.version, m.version, 'Отчёт');
    if (oldReport.entityId !== oldWork.entityId || oldReport.serviceId !== service.id) fail('Связи отчёта не соответствуют работе.');
    if (m.action === 'work-report.submit') {
      keys(m as unknown as Record<string, unknown>, ['action', 'id', 'version', 'workVersion'], 'Подача отчёта');
      if (oldWork.status !== 'in_progress' || !['draft', 'returned'].includes(oldReport.status)) fail('К проверке можно передать черновик или исправленный отчёт выполняемой работы.');
      const input = reportInput(state, oldWork, workReportInput(oldReport), now);
      const round = { number: oldReport.rounds.length + 1, version: oldReport.version + 1, submittedAt: now, submittedBy: actor, submittedByPrincipalId: principalId, snapshot: input, decision: null, comment: '', reviewedAt: null, reviewedBy: null, reviewedByPrincipalId: null, acceptanceDocumentId: null };
      report = { ...oldReport, status: 'submitted', version: oldReport.version + 1, submittedAt: now, updatedAt: now, rounds: [...oldReport.rounds, round] };
      changedWork = { ...changedWork, status: 'acceptance' };
      description = `Отчёт по работе «${oldWork.title}» передан на проверку, подача ${round.number}.`;
    } else {
      keys(m as unknown as Record<string, unknown>, ['action', 'id', 'version', 'workVersion', 'decision', 'comment', 'acceptanceDocumentId'], 'Проверка отчёта');
      if (!['accept', 'return'].includes(m.decision)) fail('Выберите приёмку или возврат на исправление.');
      if (oldWork.status !== 'acceptance' || oldReport.status !== 'submitted') fail('К проверке доступна только представленная версия отчёта.');
      const last = oldReport.rounds.at(-1);
      if (!last || last.decision !== null || last.version !== oldReport.version) fail('Версия представленного отчёта не соответствует истории.', 'CONFLICT');
      if (!provenance?.isOwner && (oldReport.createdByPrincipalId === principalId || last.submittedByPrincipalId === principalId)) fail('Проверку выполняет другой уполномоченный сотрудник.');
      text(m.comment, m.decision === 'return' ? 'Замечания для исправления' : 'Результат приёмки', 4000, m.decision === 'return');
      const acceptanceDocumentId = m.acceptanceDocumentId || null;
      if (m.decision === 'return' && acceptanceDocumentId) fail('Документ приёмки указывается при принятии отчёта.');
      if (acceptanceDocumentId) {
        text(acceptanceDocumentId, 'Документ приёмки', 180);
        const document = state.documents.find(item => item.id === acceptanceDocumentId) ?? fail('Документ приёмки не найден.', 'NOT_FOUND');
        if (document.workId !== oldWork.id || document.entityId !== oldWork.entityId) fail('Документ приёмки должен относиться к этой работе.');
      }
      if (m.decision === 'accept' && !m.comment.trim() && !acceptanceDocumentId) fail('Укажите результат приёмки или прикреплённый документ.');
      const rounds = oldReport.rounds.map((round, index) => index === oldReport.rounds.length - 1 ? { ...round, decision: m.decision, comment: m.comment.trim(), reviewedAt: now, reviewedBy: actor, reviewedByPrincipalId: principalId, acceptanceDocumentId } : round);
      report = { ...oldReport, status: m.decision === 'accept' ? 'accepted' : 'returned', version: oldReport.version + 1, updatedAt: now, acceptedAt: m.decision === 'accept' ? now : null, rounds };
      changedWork = m.decision === 'accept' ? { ...changedWork, status: 'completed', acceptedAt: now, acceptanceBasis: m.comment.trim() || null, acceptanceDocumentId, acceptedReportId: oldReport.id } : { ...changedWork, status: 'in_progress' };
      description = m.decision === 'accept' ? `Принят отчёт по работе «${oldWork.title}», подача ${last.number}.` : `Отчёт по работе «${oldWork.title}» возвращён с замечаниями.`;
    }
  }
  next.workReports = oldReport ? (next.workReports || []).map(item => item.id === oldReport.id ? report : item) : [...(next.workReports || []), report];
  next.works = next.works.map(work => work.id === changedWork.id ? changedWork : work);
  next.revision = state.revision + 1;
  next.audit.push({ id: `audit-${crypto.randomUUID()}`, entityId: oldWork.entityId, action: m.action, description, actor, at: now, ...(oldReport ? {previous: structuredClone(oldReport)} : {}), current: structuredClone(report) });
  return next;
}
