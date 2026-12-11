import type { Entity, LedgerEntry, WorkspaceMeta, WorkspaceState } from './contracts.ts';
import { collectExportEntityIds, collectServiceWorkIds, collectServiceWorkLedgerIds, createExportRecordIndex, encodeCsv, RecordExportError, type ExportRecord } from './record-export.ts';
import { reportDatasetKind, reportDatasetLabels } from './report-dataset.ts';

export interface FundReport {
  income: number; expenses: number; netMovement: number;
  openingBalance: number | null; closingBalance: number | null;
  commitmentsRemaining: number | null; entryCount: number;
}
export interface RootReportOptions {
  rootId: string; workspaceId: string; from: string; to: string;
  permissions?: WorkspaceMeta['permissions']; isOwner?: boolean; generatedAt?: string;
  membershipId?: string | null;
  organizationRefs?: WorkspaceMeta['organizationRefs'];
  trainingReportRecordIds?: readonly string[];
}
export interface RootReport {
  format: 'qala-atlas-root-report'; formatVersion: 1; workspaceId: string; workspaceRevision: number; generatedAt: string;
  root: { id: string; name: string; typeId: string }; period: { from: string; to: string };
  classification?: { kind: 'training'; label: string };
  summary: {
    objects: number; services: number; activeServices: number; works: number;
    planned: number; inProgress: number; acceptance: number; completed: number;
    dueInPeriod: number; completedInPeriod: number; overdueAtEnd: number;
    documents: number; readings: number; reports: number; undatedReports: number;
    executionReports: number; executionDrafts: number; executionSubmitted: number;
    executionReturned: number; executionAccepted: number; executionUndated: number; executionAcceptedInPeriod: number;
  };
  financialAccess: 'full' | 'partial' | 'none';
  finance: null | { coverage: 'full' | 'partial'; currency: 'KZT'; current: FundReport; savings: FundReport };
  services: ExportRecord[]; works: ExportRecord[]; documents: ExportRecord[]; readings: ExportRecord[];
  reportRecords: ExportRecord[]; executionReports: ExportRecord[]; ledger: ExportRecord[];
  basis: { inventory: 'current_permitted_records'; workStatus: 'current'; executionReportStatus: 'current'; acceptance: 'recorded_workflow_decision'; financialRecords: 'manual_ledger'; financialScope: 'object_ledgers' | 'object_ledgers_and_service_work_entries'; voidedEntriesExcluded: true; bankReconciled: false; timeZone: 'Asia/Aqtau' };
  notes: string[];
}

const serviceTypes = new Set(['hop_service_plan', 'hop_business_service']);
const reportTypes = new Set(['hop_house_report', 'hop_service_report']);
const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Aqtau', year: 'numeric', month: '2-digit', day: '2-digit' });

export function isReportDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export function validateReportPeriod(from: unknown, to: unknown): asserts from is string {
  if (!isReportDate(from) || !isReportDate(to)) throw new RecordExportError('Укажите существующие даты начала и окончания отчёта в формате ГГГГ-ММ-ДД.');
  if (from > to) throw new RecordExportError('Начало отчёта не может быть позже окончания.');
}
export function reportCalendarDate(value: unknown): string | null {
  if (isReportDate(value)) return value;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/u.test(value) || !/(?:Z|[+-]\d{2}:\d{2})$/u.test(value) || !isReportDate(value.slice(0, 10))) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const parts = Object.fromEntries(calendar.formatToParts(date).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
function inPeriod(value: unknown, from: string, to: string): boolean {
  const date = reportCalendarDate(value); return date !== null && date >= from && date <= to;
}
function cents(value: number): bigint {
  if (!Number.isFinite(value) || value < 0 || value > 1e12 || Math.abs(value * 100 - Math.round(value * 100)) > 0.000001) throw new RecordExportError('Финансовая запись содержит некорректную сумму.');
  return BigInt(Math.round(value * 100));
}
function amount(value: bigint): number {
  const max = BigInt(Number.MAX_SAFE_INTEGER);
  if (value > max || value < -max) throw new RecordExportError('Сумма превышает безопасную точность отчёта. Выберите меньшую область.');
  return Number(value) / 100;
}
function sum(entries: LedgerEntry[]): bigint { return entries.reduce((total, entry) => total + cents(entry.amount), BigInt(0)); }

/** A balance requires an explicit opening entry for every represented cash ledger. Flows alone never manufacture a known balance. */
function recordedBalance(entries: LedgerEntry[], at: string, beforeDay: boolean): number | null {
  const cash = entries.filter(entry => entry.kind !== 'commitment');
  if (!cash.length) return null;
  const objectIds = new Set(cash.map(entry => entry.entityId));
  let total = BigInt(0);
  for (const id of objectIds) {
    const objectEntries = cash.filter(entry => entry.entityId === id);
    const opening = objectEntries.filter(entry => entry.kind === 'opening' && entry.date <= at).sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id))[0];
    if (!opening) return null;
    total += cents(opening.amount);
    for (const entry of objectEntries) {
      if (entry.kind === 'opening' || entry.date < opening.date || (beforeDay ? entry.date >= at : entry.date > at)) continue;
      total += (entry.kind === 'expense' ? -BigInt(1) : BigInt(1)) * cents(entry.amount);
    }
  }
  return amount(total);
}

function fundReport(entries: LedgerEntry[], from: string, to: string, complete: boolean): FundReport {
  const valid = entries.filter(entry => !entry.voidedAt && isReportDate(entry.date) && entry.date <= to);
  const period = valid.filter(entry => entry.date >= from);
  const income = sum(period.filter(entry => entry.kind === 'income'));
  const expenses = sum(period.filter(entry => entry.kind === 'expense'));
  const commitments = valid.filter(entry => entry.kind === 'commitment');
  const byId = new Map(commitments.map(entry => [entry.id, entry]));
  const paid = new Map<string, bigint>();
  for (const entry of valid) {
    if (entry.kind !== 'expense' || !entry.commitmentId) continue;
    const commitment = byId.get(entry.commitmentId);
    if (!commitment || commitment.entityId !== entry.entityId || commitment.fund !== entry.fund || commitment.workId !== entry.workId || entry.date < commitment.date) continue;
    paid.set(commitment.id, (paid.get(commitment.id) || BigInt(0)) + cents(entry.amount));
  }
  const remaining = commitments.reduce((total, commitment) => {
    const balance = cents(commitment.amount) - (paid.get(commitment.id) || BigInt(0));
    return total + (balance > BigInt(0) ? balance : BigInt(0));
  }, BigInt(0));
  return {
    income: amount(income), expenses: amount(expenses), netMovement: amount(income - expenses),
    openingBalance: complete ? recordedBalance(valid, from, true) : null,
    closingBalance: complete ? recordedBalance(valid, to, false) : null,
    commitmentsRemaining: commitments.length ? amount(remaining) : null, entryCount: period.length,
  };
}

function periodMatch(start: unknown, end: unknown, from: string, to: string): 'overlap' | 'outside' | 'unknown' {
  if (!isReportDate(start) || !isReportDate(end) || start > end) return 'unknown';
  return start <= to && end >= from ? 'overlap' : 'outside';
}
function reportPeriodMatch(record: Entity, from: string, to: string): 'overlap' | 'outside' | 'unknown' {
  return periodMatch(record.data.periodFrom, record.data.periodTo, from, to);
}

/** All values derive from the caller's filtered projection. Pass server-generated permissions; never infer access from a record's presence alone. */
export function buildRootReport(projected: WorkspaceState, options: RootReportOptions): RootReport {
  validateReportPeriod(options.from, options.to);
  const root = projected.entities.find(entity => entity.id === options.rootId);
  if (!root) throw new RecordExportError('Объект не найден.', 'NOT_FOUND');
  const trainingIds = new Set(options.trainingReportRecordIds);
  const kind = (entity: Entity) => trainingIds.has(entity.id) ? 'training' : reportDatasetKind(entity);
  const dataset = kind(root);
  const entities = projected.entities.filter(entity => kind(entity) === dataset);
  const allowedIds = new Set(entities.map(entity => entity.id));
  const state = entities.length === projected.entities.length ? projected : {
    ...projected, entities,
    relations: projected.relations.filter(relation => allowedIds.has(relation.fromId) && allowedIds.has(relation.toId)),
    works: projected.works.filter(work => allowedIds.has(work.entityId)),
    documents: projected.documents.filter(document => allowedIds.has(document.entityId)),
    ledger: projected.ledger.filter(entry => allowedIds.has(entry.entityId)),
    readings: projected.readings?.filter(reading => allowedIds.has(reading.entityId) && allowedIds.has(reading.meterId)),
  };
  const ids = collectExportEntityIds(state, root.id);
  const scoped = state.entities.filter(entity => ids.has(entity.id));
  const index = createExportRecordIndex(state, options);
  const record = (id: string) => index.get(id)!;
  const sorted = (records: ExportRecord[]) => records.slice().sort((a, b) => a.id.localeCompare(b.id));
  const services = scoped.filter(entity => serviceTypes.has(entity.typeId));
  const serviceWorkIds = collectServiceWorkIds(state, ids);
  const serviceWorks = new Map(state.works.filter(work => serviceWorkIds.has(work.id)).map(work => [work.id, work]));
  const allWorks = state.works.filter(work => ids.has(work.entityId) || serviceWorkIds.has(work.id));
  const works = allWorks.filter(work => inPeriod(work.dueDate, options.from, options.to) || inPeriod(work.acceptedAt, options.from, options.to));
  const documents = state.documents.filter(document => (ids.has(document.entityId) || document.workId && serviceWorks.get(document.workId)?.entityId === document.entityId) && inPeriod(document.uploadedAt, options.from, options.to));
  const readings = (state.readings || []).filter(reading => ids.has(reading.entityId) && !reading.voidedAt && inPeriod(reading.date, options.from, options.to));
  const reports = scoped.filter(entity => reportTypes.has(entity.typeId) && entity.status !== 'archived');
  const matchedReports = reports.filter(entity => reportPeriodMatch(entity, options.from, options.to) === 'overlap');
  const unknownReports = reports.filter(entity => reportPeriodMatch(entity, options.from, options.to) === 'unknown');
  const execution = (state.workReports || []).filter(report => (ids.has(report.entityId) || serviceWorkIds.has(report.workId)) && index.get(report.id)?.kind === 'workReport');
  const executionMatch = (report: (typeof execution)[number]) => periodMatch(report.periodFrom, report.periodTo, options.from, options.to);
  const matchedExecution = execution.filter(report => executionMatch(report) === 'overlap');
  const unknownExecution = execution.filter(report => executionMatch(report) === 'unknown');
  const serviceLedgerIds = collectServiceWorkLedgerIds(state, serviceWorkIds);
  const scopedLedger = state.ledger.filter(entry => ids.has(entry.entityId) || serviceLedgerIds.has(entry.id));
  const serviceScopeExpanded = [...serviceWorks.values()].some(work => !ids.has(work.entityId)) || scopedLedger.some(entry => !ids.has(entry.entityId));
  const financialScopeIds = new Set([...ids, ...[...serviceWorks.values()].map(work => work.entityId), ...scopedLedger.map(entry => entry.entityId)]);
  const financialIds = new Set([...financialScopeIds].filter(id => options.isOwner === true || options.permissions?.[id]?.read.includes('finance')));
  const financialAccess = financialIds.size === 0 ? 'none' : financialIds.size === financialScopeIds.size ? 'full' : 'partial';
  const ledger = scopedLedger.filter(entry => financialIds.has(entry.entityId));
  const notes = [
    'Объекты и услуги показаны по текущему реестру доступных записей.',
    'Работы отобраны по сроку исполнения или дате приёмки; их статус отражает текущее состояние.',
    'Документы отобраны по дате добавления, показания — по дате показания. Аннулированные операции исключены из расчётов.',
  ];
  if (dataset === 'training' || state !== projected) notes.push(reportDatasetLabels[dataset] + '. Итоги рассчитаны отдельно по этому набору.');
  if (unknownReports.length) notes.push('Отчёты без полного доступного периода перечислены отдельно и не включены в количество отчётов за период.');
  if (execution.length) notes.push('Отчёты об исполнении работ отобраны по пересечению периода выполнения. Черновики, проверка, возврат и приёмка показаны раздельно по текущему статусу; карточки отчётов дома учитываются отдельно.');
  if (unknownExecution.length) notes.push('Отчёты об исполнении без полного периода перечислены отдельно и исключены из количества за период.');
  if (execution.some(report => report.status === 'accepted')) notes.push('Приёмка означает сохранённое решение по версии отчёта. Расход появляется в финансовых итогах только после отдельной записи в журнале.');
  if (serviceScopeExpanded) notes.push('По услугам включены связанные задания, отчёты и документы. Из финансового журнала других объектов включены только операции этих заданий; общий остаток не рассчитывается.');
  if (financialAccess !== 'none') notes.push('Финансовые итоги рассчитаны по внесённым операциям. Сверка с банковской выпиской этим отчётом не подтверждается.');
  if (financialAccess === 'partial') notes.push('Финансовый доступ охватывает часть объектов. Общий остаток не рассчитывается.');
  const finance: RootReport['finance'] = financialAccess === 'none' ? null : {
    coverage: financialAccess, currency: 'KZT',
    current: fundReport(ledger.filter(entry => entry.fund === 'current'), options.from, options.to, financialAccess === 'full' && !serviceScopeExpanded),
    savings: fundReport(ledger.filter(entry => entry.fund === 'savings'), options.from, options.to, financialAccess === 'full' && !serviceScopeExpanded),
  };
  return {
    format: 'qala-atlas-root-report', formatVersion: 1, workspaceId: options.workspaceId, workspaceRevision: state.revision,
    generatedAt: options.generatedAt || new Date().toISOString(), root: { id: root.id, name: root.name, typeId: root.typeId }, period: { from: options.from, to: options.to },
    ...(dataset === 'training' ? { classification: { kind: dataset, label: reportDatasetLabels[dataset] } } : {}),
    summary: {
      objects: scoped.length, services: services.length, activeServices: services.filter(service => service.status === 'active' || service.status === 'attention').length,
      works: works.length, planned: works.filter(work => work.status === 'planned').length,
      inProgress: works.filter(work => work.status === 'in_progress').length, acceptance: works.filter(work => work.status === 'acceptance').length, completed: works.filter(work => work.status === 'completed').length,
      dueInPeriod: allWorks.filter(work => inPeriod(work.dueDate, options.from, options.to)).length,
      completedInPeriod: allWorks.filter(work => work.status === 'completed' && inPeriod(work.acceptedAt, options.from, options.to)).length,
      overdueAtEnd: allWorks.filter(work => work.status !== 'completed' && isReportDate(work.dueDate) && work.dueDate < options.to).length,
      documents: documents.length, readings: readings.length, reports: matchedReports.length, undatedReports: unknownReports.length,
      executionReports: matchedExecution.length,
      executionDrafts: matchedExecution.filter(report => report.status === 'draft').length,
      executionSubmitted: matchedExecution.filter(report => report.status === 'submitted').length,
      executionReturned: matchedExecution.filter(report => report.status === 'returned').length,
      executionAccepted: matchedExecution.filter(report => report.status === 'accepted').length,
      executionUndated: unknownExecution.length,
      executionAcceptedInPeriod: execution.filter(report => report.status === 'accepted' && inPeriod(report.acceptedAt, options.from, options.to)).length,
    }, financialAccess, finance,
    services: sorted(services.map(entity => record(entity.id))), works: sorted(works.map(work => record(work.id))),
    documents: sorted(documents.map(document => record(document.id))), readings: sorted(readings.map(reading => record(reading.id))),
    reportRecords: sorted([...matchedReports, ...unknownReports].map(entity => ({ ...record(entity.id), data: { ...record(entity.id).data, reportPeriodMatch: reportPeriodMatch(entity, options.from, options.to) } }))),
    executionReports: sorted([...matchedExecution, ...unknownExecution].map(report => ({ ...record(report.id), data: { ...record(report.id).data, reportPeriodMatch: executionMatch(report) } }))),
    ledger: sorted(ledger.filter(entry => !entry.voidedAt && inPeriod(entry.date, options.from, options.to)).map(entry => record(entry.id))),
    basis: { inventory: 'current_permitted_records', workStatus: 'current', executionReportStatus: 'current', acceptance: 'recorded_workflow_decision', financialRecords: 'manual_ledger', financialScope: serviceScopeExpanded ? 'object_ledgers_and_service_work_entries' : 'object_ledgers', voidedEntriesExcluded: true, bankReconciled: false, timeZone: 'Asia/Aqtau' }, notes,
  };
}

export function rootReportCsv(report: RootReport): string {
  const rows: unknown[][] = [['workspace_id', 'root_id', 'period_from', 'period_to', 'section', 'record_id', 'entity_id', 'name', 'metric', 'value', 'unit']];
  const row = (section: string, id: string | null, entityId: string | null, name: string, metric: string, value: unknown, unit = '') => rows.push([report.workspaceId, report.root.id, report.period.from, report.period.to, section, id, entityId, name, metric, value, unit]);
  if (report.classification) row('scope', report.root.id, report.root.id, report.root.name, 'dataset', report.classification.label);
  for (const [key, value] of Object.entries(report.summary)) row('summary', report.root.id, report.root.id, report.root.name, key, value, 'count');
  row('scope', report.root.id, report.root.id, report.root.name, 'financialAccess', report.financialAccess);
  if (report.finance) for (const fund of ['current', 'savings'] as const) for (const [key, value] of Object.entries(report.finance[fund])) row(`finance.${fund}`, report.root.id, report.root.id, report.root.name, key, value, key === 'entryCount' ? 'count' : report.finance.currency);
  const groups = { services: report.services, works: report.works, documents: report.documents, readings: report.readings, reports: report.reportRecords, executionReports: report.executionReports, ledger: report.ledger };
  for (const [section, records] of Object.entries(groups)) for (const record of records) {
    row(section, record.id, record.entityId, record.title, 'kind', record.kind);
    row(section, record.id, record.entityId, record.title, 'record', record.data);
  }
  for (const note of report.notes) row('notes', null, report.root.id, report.root.name, 'note', note);
  return encodeCsv(rows);
}
