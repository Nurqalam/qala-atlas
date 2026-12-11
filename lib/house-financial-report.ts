import type { Entity } from './contracts.ts';
import type { LedgerEntry, SectionKey, WorkspaceMeta, WorkspaceState } from './contracts.ts';
import type {
  HouseFinancialBankReconciliation, HouseFinancialCommitment, HouseFinancialFund, HouseFinancialFundReport,
  HouseFinancialPeriod, HouseFinancialReport, HouseFinancialReportOptions, HouseFinancialWarning,
} from './house-financial-report-contracts.ts';
import { isHouseEntity } from './house-scope.ts';
import { accountingReportRows } from './training-utility-accounting.ts';
import { isReportDate } from './organization-report.ts';
import { collectExportEntityIds, documentDownloadUrl, encodeCsv, recordApiUrl } from './record-export.ts';
import { createBankReconciliationIndex } from './bank-reconciliation-view.ts';
import { reportDatasetKind, reportDatasetLabels } from './report-dataset.ts';

export type * from './house-financial-report-contracts.ts';

export class HouseFinancialReportError extends Error {
  code: 'VALIDATION' | 'NOT_FOUND' | 'FORBIDDEN';
  constructor(message: string, code: HouseFinancialReportError['code'] = 'VALIDATION') {
    super(message); this.name = 'HouseFinancialReportError'; this.code = code;
  }
}

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const byId = <T extends { id: string }>(a: T, b: T) => compare(a.id, b.id);
const byDate = <T extends { id: string; date: string }>(a: T, b: T) => compare(a.date, b.date) || byId(a, b);
const sortedIds = (values: Iterable<string>) => [...new Set(values)].sort(compare);
const zero = BigInt(0);
const months = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Aqtau', year: 'numeric', month: '2-digit', day: '2-digit' });

export function houseFinancialReportPeriod(kind: HouseFinancialReportOptions['periodKind'], key: string): HouseFinancialPeriod {
  if (kind === 'year' && /^[1-9]\d{3}$/u.test(key)) return { kind, key, from: `${key}-01-01`, to: `${key}-12-31`, label: `${key} год` };
  if (kind === 'month' && /^[1-9]\d{3}-(?:0[1-9]|1[0-2])$/u.test(key)) {
    const year = Number(key.slice(0, 4)), month = Number(key.slice(5));
    return { kind, key, from: `${key}-01`, to: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10), label: `${months[month - 1]} ${year}` };
  }
  throw new HouseFinancialReportError('Укажите месяц в формате ГГГГ-ММ или год в формате ГГГГ.');
}

function calendarDate(value: string): string | null {
  if (isReportDate(value as unknown)) return value;
  if (!/^\d{4}-\d{2}-\d{2}T/u.test(value) || !/(?:Z|[+-]\d{2}:\d{2})$/u.test(value) || !isReportDate(value.slice(0, 10))) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const parts = Object.fromEntries(calendar.formatToParts(date).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function cents(value: number): bigint {
  if (!Number.isFinite(value) || value < 0 || value > 1e12 || Math.abs(value * 100 - Math.round(value * 100)) > 0.000001) {
    throw new HouseFinancialReportError('Финансовая запись содержит некорректную сумму.');
  }
  return BigInt(Math.round(value * 100));
}
function amount(value: bigint): number {
  const limit = BigInt(Number.MAX_SAFE_INTEGER);
  if (value > limit || value < -limit) throw new HouseFinancialReportError('Итог превышает безопасную точность финансового отчёта.');
  return Number(value) / 100;
}
const sum = (entries: LedgerEntry[]) => entries.reduce((total, entry) => total + cents(entry.amount), zero);
const lastDate = (dates: string[]) => dates.length ? dates.sort(compare).at(-1)! : null;

/**
 * Called on the server before projection. A hidden descendant must make the house
 * incomplete even though its identifier and all of its records stay off the client.
 */
export const isFinancialReportEntity = (entity: Pick<Entity,'typeId'>) => isHouseEntity(entity) || entity.typeId === 'facility';

export function houseFinancialScopeCoverage(
  state: Pick<WorkspaceState, 'entities'>,
  permissions: WorkspaceMeta['permissions'],
  isOwner = false,
): Record<string, 'full' | 'partial'> {
  const canReadFinance = (id: string) => isOwner || permissions?.[id]?.read.includes('finance') === true;
  const houses = state.entities.filter(isFinancialReportEntity), houseIds = new Set(houses.map(house => house.id));
  const children = new Map<string, string[]>();
  for (const entity of state.entities) if (entity.parentId) {
    const ids = children.get(entity.parentId) || []; ids.push(entity.id); children.set(entity.parentId, ids);
  }
  return Object.fromEntries(houses.filter(house => canReadFinance(house.id)).map(house => {
    const seen = new Set<string>(), queue = [house.id];
    for (let index = 0; index < queue.length; index++) {
      const id = queue[index];
      if (seen.has(id)) continue;
      seen.add(id);
      if (!canReadFinance(id)) return [house.id, 'partial'];
      for (const child of children.get(id) || []) if (!houseIds.has(child)) queue.push(child);
    }
    return [house.id, 'full'];
  }));
}

/**
 * Build from an authorized projection and trusted server permissions. The clock, bank balances,
 * authoritative filing status and historical deleted versions are deliberately not inferred.
 */
export function buildHouseFinancialReport(state: WorkspaceState, options: HouseFinancialReportOptions): HouseFinancialReport {
  const period = houseFinancialReportPeriod(options.periodKind, options.period);
  if (typeof options.generatedAt !== 'string' || !options.generatedAt.includes('T') || !calendarDate(options.generatedAt)) {
    throw new HouseFinancialReportError('Укажите время формирования снимка с часовым поясом.');
  }
  if (typeof options.workspaceId !== 'string' || !options.workspaceId.trim()) throw new HouseFinancialReportError('Не указан идентификатор рабочего пространства.');
  if (!Number.isSafeInteger(state.revision) || state.revision < 0) throw new HouseFinancialReportError('Некорректная версия рабочего пространства.');
  const house = state.entities.find(entity => entity.id === options.houseId);
  if (!house || !isFinancialReportEntity(house)) throw new HouseFinancialReportError('Дом не найден.', 'NOT_FOUND');
  const canRead = (id: string, section: SectionKey) => options.isOwner === true || options.permissions?.[id]?.read.includes(section) === true;
  if (!canRead(house.id, 'finance')) throw new HouseFinancialReportError('Для отчёта нужен доступ к финансам этого дома.', 'FORBIDDEN');

  const dataset = reportDatasetKind(house);
  const entitiesInHouse = collectExportEntityIds(state, house.id);
  const entityIds = new Set(state.entities.filter(entity => entitiesInHouse.has(entity.id) && reportDatasetKind(entity) === dataset).map(entity => entity.id));
  const entities = new Map(state.entities.filter(entity => entityIds.has(entity.id)).map(entity => [entity.id, entity]));
  const financialIds = new Set([...entityIds].filter(id => canRead(id, 'finance')));
  const trustedFullScope = options.isOwner === true || options.scopeCoverage === 'full';
  const financialAccess = trustedFullScope && financialIds.size === entityIds.size ? 'full' : 'partial';
  const warnings: HouseFinancialWarning[] = [];
  const warn = (code: string, message: string, recordIds: Iterable<string> = [], fund?: HouseFinancialFund) => {
    warnings.push({ code, message, ...(fund ? { fund } : {}), recordIds: sortedIds(recordIds) });
  };
  if (financialAccess === 'partial') warn('partial_financial_access', 'Доступ охватывает часть объектов дома. Показаны доступные операции; общий входящий и исходящий остаток не рассчитываются.');
  if (calendarDate(options.generatedAt)! <= period.to) warn('period_not_closed', 'На дату формирования период ещё не завершён. Данные отражают текущую версию журнала.');

  const ledger = state.ledger.filter(entry => financialIds.has(entry.entityId));
  for (const entry of ledger) {
    if (!isReportDate(entry.date) || !['current', 'savings'].includes(entry.fund) || !['opening', 'income', 'expense', 'commitment'].includes(entry.kind)) {
      throw new HouseFinancialReportError(`Проверьте дату, фонд и вид операции «${entry.id}».`);
    }
    cents(entry.amount);
  }
  const entries = ledger.filter(entry => entry.date <= period.to).sort(byDate);
  const entryMap = new Map(entries.map(entry => [entry.id, entry]));
  if (entryMap.size !== entries.length) throw new HouseFinancialReportError('Идентификатор финансовой записи повторяется. Исправьте журнал.');
  const active = entries.filter(entry => !entry.voidedAt);
  const inPeriod = (value: string | null) => {
    const date = value ? calendarDate(value) : null;
    return date !== null && date >= period.from && date <= period.to;
  };
  const visibleWorks = state.works.filter(work => entityIds.has(work.entityId) && canRead(work.entityId, 'works'));
  const workIdsReferenced = new Set(entries.flatMap(entry => entry.workId ? [entry.workId] : []));
  const works = visibleWorks.filter(work => workIdsReferenced.has(work.id) || inPeriod(work.dueDate) || inPeriod(work.acceptedAt)).sort(byId);
  const workMap = new Map(works.map(work => [work.id, work]));
  const visibleReports = new Map((state.workReports || []).filter(report => workMap.get(report.workId)?.entityId === report.entityId).map(report => [report.id, report]));
  const tariffs = state.tariffs.filter(tariff => financialIds.has(tariff.entityId));
  const invalidTariffs = tariffs.filter(tariff => !isReportDate(tariff.validFrom) || tariff.validTo !== null && (!isReportDate(tariff.validTo) || tariff.validFrom > tariff.validTo) || !Number.isFinite(tariff.rate) || tariff.rate < 0);
  if (invalidTariffs.length) warn('invalid_tariff', 'Тарифы с некорректной ставкой или сроком действия исключены из перечня.', invalidTariffs.map(tariff => tariff.id));
  const validTariffs = tariffs.filter(tariff => !invalidTariffs.includes(tariff) && tariff.validFrom <= period.to && (tariff.validTo === null || tariff.validTo >= period.from)).sort(byId);
  const visibleDocuments = state.documents.filter(document => entityIds.has(document.entityId) && canRead(document.entityId, 'documents'));
  const documentMap = new Map(visibleDocuments.map(document => [document.id, document]));
  const documentLinks = new Map<string, Set<string>>();
  const linkDocument = (recordId: string, documentId: string) => {
    if (!documentMap.has(documentId)) return;
    const links = documentLinks.get(recordId) || new Set<string>(); links.add(documentId); documentLinks.set(recordId, links);
  };
  for (const document of visibleDocuments) {
    for (const id of document.linkedRecordIds || []) linkDocument(id, document.id);
    if (document.workId && workMap.has(document.workId)) linkDocument(document.workId, document.id);
  }
  for (const work of works) {
    if (work.acceptanceDocumentId) linkDocument(work.id, work.acceptanceDocumentId);
    const report = work.acceptedReportId ? visibleReports.get(work.acceptedReportId) : undefined;
    if (report?.status === 'accepted') for (const id of report.documentIds) linkDocument(work.id, id);
  }
  for (const entry of entries) {
    if (entry.workId && workMap.has(entry.workId)) for (const id of documentLinks.get(entry.workId) || []) linkDocument(entry.id, id);
    const report = entry.acceptedReportId ? visibleReports.get(entry.acceptedReportId) : undefined;
    if (report?.status === 'accepted' && report.version === entry.acceptedReportVersion) for (const id of report.documentIds) linkDocument(entry.id, id);
  }
  const docsFor = (id: string) => sortedIds(documentLinks.get(id) || []);
  const url = (id: string) => recordApiUrl(id, options.workspaceId);
  const permittedWorkId = (id: string | null | undefined) => id && workMap.has(id) ? id : null;
  const permittedReportId = (id: string | null | undefined) => id && visibleReports.has(id) ? id : null;
  const permittedEntityId = (id: string | null | undefined) => id && entities.has(id) ? id : null;
  const missingSources = entries.filter(entry => !entry.voidedAt && !entry.source.trim());
  if (missingSources.length) warn('missing_source', 'Для части операций не указано основание.', missingSources.map(entry => entry.id));
  const missingDocuments = entries.filter(entry => !entry.voidedAt && inPeriod(entry.date) && !docsFor(entry.id).length);
  if (missingDocuments.length) warn('missing_documents', 'У части операций периода нет доступных связанных документов.', missingDocuments.map(entry => entry.id));
  const voidedLater = entries.filter(entry => entry.voidedAt && (calendarDate(entry.voidedAt) || '') > period.to);
  if (voidedLater.length) warn('later_corrections', 'Учтены аннулирования после окончания периода. Снимок отражает текущую версию записей за выбранный период.', voidedLater.map(entry => entry.id));

  const commitments: HouseFinancialCommitment[] = [];
  const inconsistentFunds = new Set<HouseFinancialFund>();
  const validPayments = new Map<string, LedgerEntry[]>();
  for (const payment of active.filter(entry => entry.kind === 'expense' && entry.commitmentId)) {
    const commitment = entryMap.get(payment.commitmentId!);
    if (!commitment || commitment.kind !== 'commitment' || commitment.voidedAt || commitment.entityId !== payment.entityId || commitment.fund !== payment.fund || commitment.workId !== payment.workId || payment.date < commitment.date) {
      warn('invalid_settlement', 'Расход учтён в движении денег, но его связь с обязательством требует проверки.', [payment.id]);
      if (commitment?.kind === 'commitment') inconsistentFunds.add(commitment.fund);
      continue;
    }
    const payments = validPayments.get(commitment.id) || []; payments.push(payment); validPayments.set(commitment.id, payments);
  }
  for (const commitment of entries.filter(entry => entry.kind === 'commitment')) {
    const payments = validPayments.get(commitment.id) || [];
    const paid = sum(payments), planned = cents(commitment.amount);
    const overpaid = paid > planned;
    if (overpaid) {
      inconsistentFunds.add(commitment.fund);
      warn('overpaid_commitment', 'Сумма связанных оплат превышает обязательство. Непогашенная сумма не рассчитана.', [commitment.id, ...payments.map(payment => payment.id)], commitment.fund);
    }
    const invalidLink = active.some(payment => payment.kind === 'expense' && payment.commitmentId === commitment.id && !payments.includes(payment));
    const unknown = overpaid || invalidLink;
    commitments.push({
      id: commitment.id, entityId: commitment.entityId, fund: commitment.fund, title: commitment.title, date: commitment.date, amount: commitment.amount,
      paidAmount: amount(paid), remainingAmount: commitment.voidedAt || unknown ? null : amount(planned - paid),
      status: commitment.voidedAt ? 'voided' : unknown ? 'unknown' : paid === zero ? 'unpaid' : paid === planned ? 'paid' : 'partial',
      paymentIds: payments.map(payment => payment.id).sort(compare),
      voidedPaymentIds: entries.filter(payment => payment.kind === 'expense' && payment.voidedAt && payment.commitmentId === commitment.id && payment.entityId === commitment.entityId && payment.fund === commitment.fund && payment.workId === commitment.workId && payment.date >= commitment.date).map(payment => payment.id).sort(compare),
      documentIds: docsFor(commitment.id), workId: permittedWorkId(commitment.workId), source: commitment.source, recordUrl: url(commitment.id),
    });
  }

  const fundReport = (fund: HouseFinancialFund): HouseFinancialFundReport => {
    const rows = entries.filter(entry => entry.fund === fund), live = rows.filter(entry => !entry.voidedAt);
    const cash = live.filter(entry => entry.kind !== 'commitment');
    const periodCash = cash.filter(entry => entry.date >= period.from);
    const income = sum(periodCash.filter(entry => entry.kind === 'income'));
    const expenses = sum(periodCash.filter(entry => entry.kind === 'expense'));
    const openings = cash.filter(entry => entry.kind === 'opening');
    let opening = zero, closing = zero, known = financialAccess === 'full' && cash.length > 0;
    const absent: string[] = [], conflicting: string[] = [], midPeriod: string[] = [];
    for (const entityId of sortedIds(cash.map(entry => entry.entityId))) {
      const objectCash = cash.filter(entry => entry.entityId === entityId);
      const objectOpenings = objectCash.filter(entry => entry.kind === 'opening');
      if (!objectOpenings.length) { absent.push(...objectCash.map(entry => entry.id)); known = false; continue; }
      if (objectOpenings.length !== 1) { conflicting.push(...objectOpenings.map(entry => entry.id)); known = false; continue; }
      const baseline = objectOpenings[0];
      if (baseline.date > period.from) { midPeriod.push(baseline.id); known = false; continue; }
      let objectOpening = cents(baseline.amount);
      const afterBaseline = objectCash.filter(entry => entry.kind !== 'opening' && entry.date >= baseline.date);
      for (const entry of afterBaseline.filter(entry => entry.date < period.from)) objectOpening += entry.kind === 'expense' ? -cents(entry.amount) : cents(entry.amount);
      opening += objectOpening;
      closing += objectOpening + sum(afterBaseline.filter(entry => entry.kind === 'income' && entry.date >= period.from)) - sum(afterBaseline.filter(entry => entry.kind === 'expense' && entry.date >= period.from));
    }
    if (!cash.length) warn('no_cash_records', 'Нет доступных денежных записей фонда по конец периода. Остаток и движение денег неизвестны.', [], fund);
    if (absent.length) warn('missing_opening', 'Для части журналов объектов не указан входящий остаток. Показано только движение по внесённым операциям.', absent, fund);
    if (conflicting.length) warn('conflicting_opening', 'В журнале объекта есть несколько действующих входящих остатков. Остатки фонда не рассчитаны.', conflicting, fund);
    if (midPeriod.length) warn('opening_inside_period', 'Входящий остаток внесён после начала периода. Входящий и исходящий остаток за весь период неизвестны.', midPeriod, fund);
    const fundCommitments = commitments.filter(commitment => commitment.fund === fund && commitment.status !== 'voided');
    const remaining = fundCommitments.length && !inconsistentFunds.has(fund) && fundCommitments.every(commitment => commitment.remainingAmount !== null)
      ? amount(fundCommitments.reduce((total, commitment) => total + cents(commitment.remainingAmount!), zero)) : null;
    return {
      openingBalance: known ? amount(opening) : null, income: cash.length ? amount(income) : null,
      expenses: cash.length ? amount(expenses) : null, netMovement: cash.length ? amount(income - expenses) : null,
      closingBalance: known ? amount(closing) : null, commitmentsRemaining: remaining,
      balanceStatus: financialAccess === 'partial' ? 'partial' : known ? 'calculated' : 'unknown',
      entryCount: live.filter(entry => entry.date >= period.from).length,
      cashEntryCount: cash.length, voidedEntryCount: rows.filter(entry => entry.voidedAt && entry.date >= period.from).length,
      commitmentCount: fundCommitments.length, openingEntryIds: openings.map(entry => entry.id).sort(compare),
      cashAsOf: lastDate(cash.map(entry => entry.date)),
      commitmentAsOf: lastDate(live.filter(entry => entry.kind === 'commitment' || entry.kind === 'expense' && !!entry.commitmentId && validPayments.get(entry.commitmentId)?.includes(entry)).map(entry => entry.date)),
    };
  };
  const calculations = accountingReportRows(state, house.id, period.from, period.to)
    .filter(row => financialIds.has(row.id))
    .map(row => ({...row,units:row.units.filter(unit=>entities.has(unit.id)),
      commonUnits:row.commonUnits.filter(unit=>entities.has(unit.id))}));
  const funds = { current: fundReport('current'), savings: fundReport('savings') };
  const bankReconciliations:HouseFinancialBankReconciliation[]=[];
  const bankIndex=createBankReconciliationIndex(state);
  for(const statement of (financialAccess==='full'?state.bankStatements||[]:[])) {
    if(statement.entityId!==house.id||statement.periodFrom>period.to||statement.periodTo<period.from) continue;
    const source=documentMap.get(statement.sourceDocumentId);
    if(!source||source.bankStatementId!==statement.id||source.entityId!==statement.entityId) continue;
    const view=bankIndex.view(statement.id,{candidates:false});
    if(!view) continue;
    const minor=(value:number|null)=>value===null?null:value/100;
    const close=view.latestClose;
    const reviewStatus=statement.status==='withdrawn'?'withdrawn':statement.status==='closed'?(view.closeStale?'stale':'closed'):'open';
    bankReconciliations.push({
      id:statement.id,entityId:statement.entityId,title:`Сверка · ${statement.accountLabel} · ${statement.periodFrom} — ${statement.periodTo}`,
      version:statement.version,fund:statement.fund,accountLabel:statement.accountLabel,periodFrom:statement.periodFrom,periodTo:statement.periodTo,
      coversReportPeriod:statement.periodFrom<=period.from&&statement.periodTo>=period.to,amountScope:'statement_period',status:statement.status,reviewStatus,
      sourceDocumentId:source.id,sourceDocumentVersion:statement.sourceDocumentVersion,sourceSha256:statement.sourceSha256,
      lineCount:statement.lines.length,matchedLineCount:view.counts.matched,exceptionLineCount:view.counts.exception,unmatchedLineCount:view.counts.unmatched,staleLineCount:view.counts.stale,
      bankCredit:view.totals.creditMinor/100,bankDebit:view.totals.debitMinor/100,bankNetMovement:view.totals.movementMinor/100,
      matchedCredit:view.totals.matchedCreditMinor/100,matchedDebit:view.totals.matchedDebitMinor/100,
      unmatchedLedgerIncome:minor(view.totals.ledgerUnmatchedIncomeMinor),unmatchedLedgerExpenses:minor(view.totals.ledgerUnmatchedExpenseMinor),
      statementOpeningBalance:minor(statement.openingBalanceMinor),statementClosingBalance:minor(statement.closingBalanceMinor),
      calculatedStatementClosingBalance:minor(view.totals.expectedClosingMinor),balanceDifference:minor(view.totals.balanceDifferenceMinor),balanceStatus:view.balanceStatus,
      closeEventId:close?.id||null,closedAt:close?.createdAt||null,closeStatementVersion:close?.statementVersion??null,
      closureOutcome:close?.snapshot?.outcome||null,closeStale:view.closeStale,closeStaleReasons:[...view.closeStaleReasons],
      linksRestricted:statement.linksRestricted===true||view.events.some(event=>event.linksRestricted===true),recordUrl:url(statement.id),
    });
    linkDocument(statement.id,source.id);
    if(view.closeStale&&statement.status==='closed') warn('bank_reconciliation_stale','После завершения сверки связанные записи изменились. Сохранённое заключение требует повторной проверки.',[statement.id],statement.fund);
  }
  bankReconciliations.sort((a,b)=>compare(a.periodFrom,b.periodFrom)||byId(a,b));
  const reportRecords = new Set([...entryMap.keys(), ...workMap.keys(), ...validTariffs.map(tariff => tariff.id),...bankReconciliations.map(statement=>statement.id)]);
  const usedDocumentIds = new Set([...reportRecords].flatMap(docsFor));
  const documents = visibleDocuments.filter(document => usedDocumentIds.has(document.id)).sort(byId);
  const noLedgerWorks = works.filter(work => !work.costsRestricted && canRead(work.entityId, 'finance') && work.actualAmount > 0 && !active.some(entry => entry.kind === 'expense' && entry.workId === work.id && inPeriod(entry.date)));
  if (noLedgerWorks.length) warn('work_amount_without_payment', 'В карточках работ указаны фактические суммы без расходной операции в этом периоде. Эти суммы не включены в расходы.', noLedgerWorks.map(work => work.id));

  return {
    format: 'qala-atlas-house-financial-report', formatVersion: 1,
    workspaceId: options.workspaceId, workspaceRevision: state.revision, generatedAt: options.generatedAt,
    house: { id: house.id, name: house.name, address: house.address, typeId: house.typeId }, period, currency: 'KZT', financialAccess, funds,
    ...(dataset === 'training' ? { classification: { kind: dataset, label: reportDatasetLabels[dataset] } } : {}),
    entries: entries.map(entry => ({
      id: entry.id, entityId: entry.entityId, entityName: entities.get(entry.entityId)!.name, fund: entry.fund, kind: entry.kind,
      amount: entry.amount, date: entry.date, title: entry.title, source: entry.source, version: entry.version ?? 1,
      workId: permittedWorkId(entry.workId), commitmentId: entry.commitmentId && entryMap.get(entry.commitmentId)?.kind === 'commitment' ? entry.commitmentId : null,
      acceptedReportId: permittedReportId(entry.acceptedReportId), acceptedReportVersion: permittedReportId(entry.acceptedReportId) ? entry.acceptedReportVersion ?? null : null,
      voidedAt: entry.voidedAt ?? null, voidReason: entry.voidReason ?? null, documentIds: docsFor(entry.id),
      role: entry.date >= period.from ? 'period' : entry.kind === 'commitment' || entry.commitmentId ? 'commitment_basis' : 'balance_basis',
      recordUrl: url(entry.id),
    })),
    commitments,
    works: works.map(work => {
      const expenses = active.filter(entry => entry.kind === 'expense' && entry.workId === work.id && inPeriod(entry.date));
      const costsVisible = !work.costsRestricted && canRead(work.entityId, 'finance');
      return {
        id: work.id, entityId: work.entityId, title: work.title, status: work.status, dueDate: work.dueDate, acceptedAt: work.acceptedAt,
        plannedAmount: costsVisible ? work.plannedAmount : null, reportedActualAmount: costsVisible ? work.actualAmount : null,
        ledgerExpenses: expenses.length ? amount(sum(expenses)) : null, ledgerExpenseIds: expenses.map(entry => entry.id).sort(compare),
        estimateId: costsVisible ? permittedEntityId(work.estimateId) : null, contractId: permittedEntityId(work.contractId),
        acceptedReportId: permittedReportId(work.acceptedReportId), documentIds: docsFor(work.id),
        source: work.source, version: work.version, recordUrl: url(work.id),
      };
    }),
    documents: documents.map(document => ({
      id: document.id, entityId: document.entityId, title: document.title, category: document.category, filename: document.filename,
      mime: document.mime, size: document.size, uploadedAt: document.uploadedAt, source: document.source, version: document.version,
      previewKind: document.previewKind ?? null, linkedRecordIds: sortedIds([...reportRecords].filter(id => documentLinks.get(id)?.has(document.id))),
      workId: permittedWorkId(document.workId), recordUrl: url(document.id), downloadUrl: documentDownloadUrl(document.id, options.workspaceId),
    })),
    tariffs: validTariffs.map(tariff => ({
      id: tariff.id, entityId: tariff.entityId, title: tariff.service, service: tariff.service,
      providerId: !tariff.providerRestricted && state.entities.some(entity => entity.id === tariff.providerId && entity.typeId === 'organization') ? tariff.providerId : null,
      rate: tariff.rate, unit: tariff.unit, validFrom: tariff.validFrom, validTo: tariff.validTo, category: tariff.category, basis: tariff.basis,
      version: tariff.version ?? 1, documentIds: docsFor(tariff.id), recordUrl: url(tariff.id),
    })),
    bankReconciliations,
    calculations,
    warnings: warnings.sort((a, b) => compare(a.code, b.code) || compare(a.fund || '', b.fund || '') || compare(a.recordIds.join('\u0000'), b.recordIds.join('\u0000'))),
    basis: {
      scope: 'house_and_descendants', financialRecords: 'manual_ledger', snapshot: 'current_authorized_projection',
      balances: 'explicit_opening_per_object_and_fund', bankReconciled: false, voidedEntriesExcluded: true,
      workCardAmountsAddedToExpenses: false, tariffRatesAppliedToCharges: calculations.some(row=>row.charged!==null), officialForm: false, submittedExternally: false,
      timeZone: 'Asia/Aqtau', requiredSection: 'finance',
    },
  };
}

/** One auditable table. Null values stay empty; every monetary row keeps house, period and record IDs. */
export function houseFinancialReportCsv(report: HouseFinancialReport): string {
  const rows: unknown[][] = [['workspace_id', 'workspace_revision', 'generated_at', 'house_id', 'period_kind', 'period', 'period_from', 'period_to', 'section', 'record_id', 'entity_id', 'title', 'field', 'value', 'unit']];
  const add = (section: string, id: string, entityId: string, title: string, field: string, value: unknown, unit = '') => rows.push([
    report.workspaceId, report.workspaceRevision, report.generatedAt, report.house.id, report.period.kind, report.period.key,
    report.period.from, report.period.to, section, id, entityId, title, field, value, unit,
  ]);
  add('snapshot', report.house.id, report.house.id, report.house.name, 'format', report.format);
  add('snapshot', report.house.id, report.house.id, report.house.name, 'formatVersion', report.formatVersion);
  add('snapshot', report.house.id, report.house.id, report.house.name, 'financialAccess', report.financialAccess);
  if (report.classification) add('snapshot', report.house.id, report.house.id, report.house.name, 'dataset', report.classification.label);
  for (const fund of ['current', 'savings'] as const) for (const [key, value] of Object.entries(report.funds[fund])) {
    const monetary = ['openingBalance', 'income', 'expenses', 'netMovement', 'closingBalance', 'commitmentsRemaining'].includes(key);
    add(`funds.${fund}`, report.house.id, report.house.id, report.house.name, key, value, monetary ? report.currency : '');
  }
  for (const section of ['entries', 'commitments', 'works', 'documents', 'tariffs','bankReconciliations'] as const) for (const record of report[section]) {
    for (const [key, value] of Object.entries(record)) add(section, record.id, record.entityId, record.title, key, value,
      ['amount', 'paidAmount', 'remainingAmount', 'plannedAmount', 'reportedActualAmount', 'ledgerExpenses','bankCredit','bankDebit','bankNetMovement','matchedCredit','matchedDebit','unmatchedLedgerIncome','unmatchedLedgerExpenses','statementOpeningBalance','statementClosingBalance','calculatedStatementClosingBalance','balanceDifference'].includes(key) ? report.currency : '');
  }
  for (const row of report.calculations) {
    const {units,commonUnits,...summary}=row;
    const section='calculations.' + row.kind;
    for (const [key, value] of Object.entries(summary)) add(section,row.id,row.entityId,row.title,key,value,
      ['charged','paid','due','advance','openingDue','openingAdvance','paidPriorDue','appliedAdvance',
        'residentialCharge','commercialCharge','commonAllocationCharge'].includes(key) ? report.currency : '');
    for (const unit of units) {
      const {id,number,area,entrance,...balances}=unit;
      const title='Помещение № ' + number + (entrance ? ', подъезд ' + entrance : '');
      add(section+'.premises',row.id,id,title,'area',area,'м²');
      for (const [field,value] of Object.entries(balances)) add(section+'.premises',row.id,id,title,field,value,report.currency);
    }
    for (const {id,number,area,allocated,entrance} of commonUnits) {
      const title='Помещение № ' + number + (entrance ? ', подъезд ' + entrance : '');
      add(section+'.premises',row.id,id,title,'area',area,'м²');
      add(section+'.premises',row.id,id,title,'allocated',allocated,report.currency);
    }
  }
  for (const warning of report.warnings) add('warnings', '', report.house.id, warning.message, warning.code, { fund: warning.fund ?? null, recordIds: warning.recordIds });
  for (const [key, value] of Object.entries(report.basis)) add('basis', report.house.id, report.house.id, report.house.name, key, value);
  return encodeCsv(rows);
}
