'use client';
import { useWorkspaceTransport } from './WorkspaceContext';

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Building2, CalendarDays, Check, CircleAlert, Copy, Download, FileText, LockKeyhole, PiggyBank, Printer, Search, Wallet } from 'lucide-react';
import type { LedgerEntry, WorkspaceMeta, WorkspaceState } from '@/lib/contracts';
import { buildHouseFinancialReport } from '@/lib/house-financial-report';
import type { HouseFinancialBankReconciliation, HouseFinancialCommitment, HouseFinancialEntry, HouseFinancialFund, HouseFinancialFundReport, HouseFinancialPeriodKind, HouseFinancialReport } from '@/lib/house-financial-report-contracts';
import { getAktauCalendarDate } from '@/lib/house-attention';
import { getHouseScopeId } from '@/lib/house-scope';
import { isFinancialReportEntity } from '@/lib/house-financial-report';
import { date, money, workLabel } from './ui-helpers';
import { AccountingAllocationTable } from './AccountingAllocationTable';
import './house-financial-report.css';

export interface HouseFinancialReportPanelProps {
  state: WorkspaceState;
  meta: WorkspaceMeta;
  initialEntityId?: string;
  onOpenRecord: (id: string) => void;
  compact?: boolean;
  periodView?: HouseFinancialPeriodView;
  onPeriodViewChange?: (view: HouseFinancialPeriodView) => void;
  onEntityViewChange?: (id: string) => void;
}

export interface HouseFinancialPeriodView {
  periodKind: HouseFinancialPeriodKind;
  month: string;
  year: string;
}

const fundLabels: Record<HouseFinancialFund, string> = { current: 'Текущий фонд', savings: 'Накопительный фонд' };
const kindLabels: Record<LedgerEntry['kind'], string> = { opening: 'Входящий остаток', income: 'Поступление', expense: 'Расход', commitment: 'Обязательство' };
const commitmentLabels: Record<HouseFinancialCommitment['status'], string> = { unpaid: 'К погашению', partial: 'Частично погашено', paid: 'Погашено', voided: 'Аннулировано', unknown: 'Требует сверки' };
const bankReviewLabels:Record<HouseFinancialBankReconciliation['reviewStatus'],string>={open:'На сверке',closed:'Разбор завершён',stale:'Требует повторной проверки',withdrawn:'Отозвана'};
const amount = (value: number | null) => value === null || !Number.isFinite(value) ? 'Нет данных' : money(value);
const normalize = (value: string) => value.toLocaleLowerCase('ru').trim();
// A native <input type="month"> is rendered in the browser's language ("December 2026");
// these selects keep the report period in Russian and still produce the same YYYY-MM value.
const MONTH_NAMES = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
function yearChoices(selected: string) {
  const current = new Date().getFullYear(), years = new Set<string>();
  for (let value = current + 1; value >= current - 10; value -= 1) years.add(String(value));
  if (/^\d{4}$/u.test(selected)) years.add(selected);
  return [...years].sort((a, b) => Number(b) - Number(a));
}
const timestamp = (value: string) => new Intl.DateTimeFormat('ru-RU', { timeZone: 'Asia/Aqtau', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(value));
const canReadFinance = (meta: WorkspaceMeta, id: string) => meta.isOwner === true || meta.role === 'owner' || !!meta.permissions?.[id]?.read.includes('finance');

type RecordAction = { onOpenRecord: (id: string) => void; printing?: boolean };
type ReportViewProps = RecordAction & { report: HouseFinancialReport; compact?: boolean };

function Identity({ id, version, printing = false }: { id: string; version?: number; printing?: boolean }) {
  const [copied, setCopied] = useState(false), [failed, setFailed] = useState(false);
  async function copy() {
    try { await navigator.clipboard.writeText(id); setCopied(true); setFailed(false); }
    catch { setFailed(true); }
  }
  return <div className="hfr-identity"><span>ID</span><code>{id}</code>{version !== undefined && <span>Версия {version}</span>}
    {!printing && <button type="button" className="hfr-copy" aria-label="Скопировать идентификатор" title="Скопировать идентификатор" onClick={() => void copy()}>{copied ? <Check size={15}/> : <Copy size={15}/>}</button>}
    {failed && <span role="status">Выделите идентификатор и скопируйте его.</span>}
  </div>;
}

function RecordButton({ id, title, onOpenRecord, printing, hideMetadata }: RecordAction & { id: string; title: string; hideMetadata?: boolean }) {
  return printing ? <span className="hfr-record-text">{title}{!hideMetadata && <> <code>{id}</code></>}</span> : <button type="button" className="hfr-record-button" onClick={() => onOpenRecord(id)}>{title}</button>;
}

function DocumentLinks({ ids, report, onOpenRecord, printing }: ReportViewProps & { ids: string[] }) {
  const documents = report.documents.filter(item => ids.includes(item.id));
  return documents.length ? <div className="hfr-document-links">{documents.map(item => <div key={item.id}><FileText size={17}/><RecordButton id={item.id} title={item.title} onOpenRecord={onOpenRecord} printing={printing}/></div>)}</div> : null;
}

function FundCard({ fund, data }: { fund: HouseFinancialFund; data: HouseFinancialFundReport }) {
  const Icon = fund === 'current' ? Wallet : PiggyBank;
  return <section className={'hfr-fund hfr-fund-' + fund} aria-label={fundLabels[fund]}>
    <header><span className="hfr-fund-icon"><Icon size={23}/></span><h3>{fundLabels[fund]}</h3></header>
    <div className="hfr-fund-balance"><span>На конец периода по записям</span><strong className={data.closingBalance === null ? 'hfr-unknown' : undefined}>{amount(data.closingBalance)}</strong><small>{data.balanceStatus === 'calculated' ? 'Расчёт по внесённым остаткам и операциям' : data.balanceStatus === 'partial' ? 'Доступна часть записей для расчёта' : 'Для остатка недостаточно оснований'}</small></div>
    <dl className="hfr-fund-lines"><div><dt>На начало периода</dt><dd>{amount(data.openingBalance)}</dd></div><div><dt>Поступления</dt><dd className={data.income === null ? undefined : 'hfr-positive'}>{amount(data.income)}</dd></div><div><dt>Расходы</dt><dd>{amount(data.expenses)}</dd></div><div><dt>Изменение за период</dt><dd>{amount(data.netMovement)}</dd></div></dl>
    <div className="hfr-commitment-total"><span>Непогашенные обязательства</span><b>{amount(data.commitmentsRemaining)}</b></div>
    <p className="hfr-fund-caption">{data.cashAsOf ? 'Денежные записи по ' + date(data.cashAsOf) : 'Денежные записи не внесены'}{data.voidedEntryCount > 0 ? ' · Аннулировано записей: ' + data.voidedEntryCount : ''}</p>
  </section>;
}

function EntryDetail({ entry, report, onOpenRecord, printing }: ReportViewProps & { entry: HouseFinancialEntry }) {
  const work = report.works.find(item => item.id === entry.workId);
  const commitment = report.commitments.find(item => item.id === entry.commitmentId);
  return <details className={'hfr-entry' + (entry.voidedAt ? ' hfr-entry-voided' : '')} open={printing || undefined}>
    <summary><div className="hfr-entry-main"><div className="hfr-labels"><span>{date(entry.date)}</span><span>{kindLabels[entry.kind]}</span><span>{fundLabels[entry.fund]}</span>{entry.voidedAt && <b className="hfr-status hfr-status-voided">Аннулировано</b>}</div><h4>{entry.title}</h4><span className="hfr-entry-object">{entry.entityName}</span></div><strong className={entry.kind === 'income' && !entry.voidedAt ? 'hfr-positive' : undefined}>{entry.kind === 'expense' ? '−' : entry.kind === 'income' ? '+' : ''}{money(entry.amount)}</strong></summary>
    <div className="hfr-entry-detail"><Identity id={entry.id} version={entry.version} printing={printing}/><dl className="hfr-facts"><div><dt>Источник и основание</dt><dd>{entry.source || 'Не указан'}</dd></div><div><dt>Объект учёта</dt><dd><RecordButton id={entry.entityId} title={entry.entityName} onOpenRecord={onOpenRecord} printing={printing}/></dd></div>
      {work && <div><dt>Работа</dt><dd><RecordButton id={work.id} title={work.title} onOpenRecord={onOpenRecord} printing={printing}/></dd></div>}
      {commitment && <div><dt>В счёт обязательства</dt><dd><RecordButton id={commitment.id} title={commitment.title} onOpenRecord={onOpenRecord} printing={printing}/></dd></div>}
      {entry.acceptedReportId && <div><dt>Отчёт по работе</dt><dd><RecordButton id={entry.acceptedReportId} title={'Принятый отчёт' + (entry.acceptedReportVersion ? ' · версия ' + entry.acceptedReportVersion : '')} onOpenRecord={onOpenRecord} printing={printing}/></dd></div>}
    </dl>
    {entry.voidedAt && <p className="hfr-notice">Аннулировано {date(entry.voidedAt)}. {entry.voidReason || 'Причина не указана'}</p>}
    <DocumentLinks ids={entry.documentIds} report={report} onOpenRecord={onOpenRecord} printing={printing}/>
    {!printing && <button type="button" className="hfr-record-button" onClick={() => onOpenRecord(entry.id)}>Открыть запись</button>}
    </div>
  </details>;
}

function EntryList({ report, entries, onOpenRecord, printing, compact, label }: ReportViewProps & { entries: HouseFinancialEntry[]; label: string }) {
  const [query, setQuery] = useState(''), [fund, setFund] = useState<HouseFinancialFund | 'all'>('all'), [limit, setLimit] = useState(20);
  const search = normalize(query);
  const filtered = printing ? entries : entries.filter(entry => (fund === 'all' || fund === entry.fund) && (!search || normalize([entry.title, entry.id, entry.entityName, entry.source].join(' ')).includes(search)));
  const visible = printing ? filtered : filtered.slice(0, limit);
  return <div className="hfr-entry-list">
    {!printing && entries.length > 0 && <div className="hfr-entry-toolbar"><label className="hfr-search"><Search size={18}/><input aria-label={'Поиск: ' + label} placeholder="Назначение, ID или основание" value={query} onChange={event => { setQuery(event.target.value); setLimit(20); }}/></label><label className="hfr-select-label"><span>Фонд</span><select value={fund} onChange={event => { setFund(event.target.value as HouseFinancialFund | 'all'); setLimit(20); }}><option value="all">Оба фонда</option><option value="current">Текущий фонд</option><option value="savings">Накопительный фонд</option></select></label></div>}
    {visible.length ? <div className="hfr-entries">{visible.map(entry => <EntryDetail key={entry.id} entry={entry} report={report} onOpenRecord={onOpenRecord} printing={printing} compact={compact}/>)}</div> : <p className="hfr-empty">{entries.length ? 'По выбранным условиям записи не найдены.' : 'Операции за этот период не внесены.'}</p>}
    {!printing && filtered.length > 0 && <div className="hfr-list-footer"><span>Показано {visible.length} из {filtered.length}</span>{visible.length < filtered.length && <button type="button" className="button secondary" onClick={() => setLimit(current => current + 40)}>Показать ещё</button>}</div>}
  </div>;
}

function Commitments({ report, onOpenRecord, printing }: ReportViewProps) {
  const [all, setAll] = useState(false);
  const outstanding = report.commitments.filter(item => ['unpaid', 'partial', 'unknown'].includes(item.status));
  const records = printing || all ? report.commitments : outstanding;
  return <section className="hfr-section"><div className="hfr-section-heading"><div><h3>Обязательства</h3><p>Состояние на {date(report.period.to)} · {outstanding.length} к погашению или сверке</p></div>{!printing && report.commitments.length > outstanding.length && <label className="hfr-checkbox"><input type="checkbox" checked={all} onChange={event => setAll(event.target.checked)}/><span>Показать погашенные и аннулированные</span></label>}</div>
    {records.length ? <div className="hfr-entries">{records.map(item => <details key={item.id} className="hfr-entry" open={printing || undefined}><summary><div className="hfr-entry-main"><div className="hfr-labels"><span>{fundLabels[item.fund]}</span><span>{date(item.date)}</span><b className={'hfr-status hfr-status-' + item.status}>{commitmentLabels[item.status]}</b></div><h4>{item.title}</h4></div><div className="hfr-outstanding"><span>Осталось</span><strong>{amount(item.remainingAmount)}</strong></div></summary><div className="hfr-entry-detail"><Identity id={item.id} printing={printing}/><dl className="hfr-amount-grid"><div><dt>Сумма обязательства</dt><dd>{money(item.amount)}</dd></div><div><dt>Связанные оплаты</dt><dd>{money(item.paidAmount)}</dd></div><div><dt>Остаток обязательства</dt><dd>{amount(item.remainingAmount)}</dd></div></dl><p className="hfr-prose">{item.source || 'Основание не указано'}</p>
      {item.workId && report.works.some(work => work.id === item.workId) && <p className="hfr-linked-line"><span>Работа:</span><RecordButton id={item.workId} title={report.works.find(work => work.id === item.workId)!.title} onOpenRecord={onOpenRecord} printing={printing}/></p>}
      {item.paymentIds.length > 0 && <div className="hfr-linked-records"><span>Оплаты</span>{item.paymentIds.map(id => { const payment = report.entries.find(entry => entry.id === id); return <div key={id}><RecordButton id={id} title={payment ? payment.title + ' · ' + money(payment.amount) : id} onOpenRecord={onOpenRecord} printing={printing}/></div>; })}</div>}
      {item.voidedPaymentIds.length > 0 && <p className="hfr-muted">Аннулированных оплат: {item.voidedPaymentIds.length}. Они исключены из погашения.</p>}
      <DocumentLinks ids={item.documentIds} report={report} onOpenRecord={onOpenRecord} printing={printing}/>
    </div></details>)}</div> : <p className="hfr-empty">{report.commitments.length ? 'В доступных записях нет непогашенных обязательств на конец периода.' : 'Обязательства не внесены.'}</p>}
  </section>;
}

function RelatedRecords({ report, onOpenRecord, printing, compact }: ReportViewProps) {
  return <>
    <details className="hfr-section hfr-disclosure" open={printing || undefined}><summary>Работы и основания расходов <span>{report.works.length}</span></summary><div className="hfr-related-list">
      {report.works.length ? report.works.map(work => <article className="hfr-related-card" key={work.id}><div className="hfr-labels"><span>{workLabel[work.status]}</span>{work.acceptedAt && <span>Приёмка: {date(work.acceptedAt)}</span>}</div><h4><RecordButton id={work.id} title={work.title} onOpenRecord={onOpenRecord} printing={printing}/></h4><Identity id={work.id} version={work.version} printing={printing}/><dl className="hfr-amount-grid"><div><dt>План по карточке</dt><dd>{amount(work.plannedAmount)}</dd></div><div><dt>Сумма по карточке</dt><dd>{amount(work.reportedActualAmount)}</dd></div><div><dt>Расходы за период</dt><dd>{amount(work.ledgerExpenses)}</dd></div></dl><p className="hfr-muted">Расходы учитываются по денежным записям, связанным с работой.</p><div className="hfr-link-group">{work.estimateId && <RecordButton id={work.estimateId} title="Смета" onOpenRecord={onOpenRecord} printing={printing}/>} {work.contractId && <RecordButton id={work.contractId} title="Договор" onOpenRecord={onOpenRecord} printing={printing}/>} {work.acceptedReportId && <RecordButton id={work.acceptedReportId} title="Принятый отчёт" onOpenRecord={onOpenRecord} printing={printing}/>}</div><DocumentLinks ids={work.documentIds} report={report} onOpenRecord={onOpenRecord} printing={printing}/></article>) : <p className="hfr-empty">Связанных с финансовыми записями работ нет.</p>}
    </div></details>
    <details className="hfr-section hfr-disclosure" open={printing || (!compact && report.documents.length > 0) || undefined}><summary>Подтверждающие документы <span>{report.documents.length}</span></summary><div className="hfr-related-list">
      {report.documents.length ? report.documents.map(document => <article className="hfr-related-card" key={document.id}><div className="hfr-labels"><FileText size={17}/><span>{document.category || 'Документ'}</span><span>{date(document.uploadedAt)}</span></div><h4><RecordButton id={document.id} title={document.title} onOpenRecord={onOpenRecord} printing={printing}/></h4><Identity id={document.id} version={document.version} printing={printing}/>{document.filename && <p className="hfr-prose">{document.filename}</p>}<p className="hfr-muted">{document.source || 'Источник не указан'}</p>{document.linkedRecordIds.length > 0 && <div className="hfr-linked-records"><span>Связанные записи</span>{document.linkedRecordIds.map(id => { const record = report.entries.find(item => item.id === id) || report.works.find(item => item.id === id) || report.tariffs.find(item => item.id === id) || report.calculations.find(item => item.id === id); return <div key={id}><RecordButton id={id} title={record?.title || 'Связанная запись'} onOpenRecord={onOpenRecord} printing={printing} hideMetadata/></div>; })}</div>}</article>) : <p className="hfr-empty">К доступным операциям и работам подтверждающие документы не прикреплены.</p>}
    </div></details>
    {report.tariffs.length > 0 && <details className="hfr-section hfr-disclosure" open={printing || undefined}><summary>Тарифы в периоде <span>{report.tariffs.length}</span></summary><p className="hfr-muted">Ставки и основания за выбранный период. Начисления отражаются в расчётных строках. Денежный журнал показывает фактические поступления и расходы.</p><div className="hfr-related-list">{report.tariffs.map(tariff => <article className="hfr-related-card" key={tariff.id}><h4><RecordButton id={tariff.id} title={tariff.title} onOpenRecord={onOpenRecord} printing={printing}/></h4><p className="hfr-tariff-rate">{money(tariff.rate)} / {tariff.unit.replace(/^₸\//u, '')}</p><div className="hfr-labels"><span>{tariff.category}</span><span>С {date(tariff.validFrom)}{tariff.validTo ? ' по ' + date(tariff.validTo) : ''}</span></div><Identity id={tariff.id} version={tariff.version} printing={printing}/><p className="hfr-prose">{tariff.basis || 'Основание не указано'}</p><DocumentLinks ids={tariff.documentIds} report={report} onOpenRecord={onOpenRecord} printing={printing}/></article>)}</div></details>}
  </>;
}

function BankReconciliations({ report,onOpenRecord,printing }:ReportViewProps) {
  return <section className="hfr-section"><div className="hfr-section-heading"><div><h3>Банковская сверка</h3><p>Доступные выписки и сохранённые результаты их разбора</p></div></div>
    <p className="hfr-muted">Суммы ниже относятся к полному периоду каждой выписки. Сверка подтверждает сопоставление отдельных операций; итоги по фондам рассчитаны отдельно по финансовому реестру.</p>
    {report.bankReconciliations.length?<div className="hfr-entries">{report.bankReconciliations.map(statement=><details className="hfr-entry" key={statement.id} open={printing||undefined}>
      <summary><div className="hfr-entry-main"><div className="hfr-labels"><span>{fundLabels[statement.fund]}</span><b className={'hfr-status hfr-status-'+(statement.reviewStatus==='closed'?'paid':statement.reviewStatus==='withdrawn'?'voided':'unknown')}>{bankReviewLabels[statement.reviewStatus]}</b></div><h4>{statement.accountLabel}</h4><span className="hfr-entry-object">{date(statement.periodFrom)} — {date(statement.periodTo)}</span></div><div className="hfr-outstanding"><span>Сопоставлено строк</span><strong>{statement.matchedLineCount} / {statement.lineCount}</strong></div></summary>
      <div className="hfr-entry-detail"><Identity id={statement.id} version={statement.version} printing={printing}/>
        {!statement.coversReportPeriod&&<p className="hfr-notice">Период этой выписки охватывает часть периода отчёта.</p>}
        {statement.reviewStatus==='withdrawn'&&<p className="hfr-notice">Выписка отозвана. Её разбор сохранён как история.</p>}
        {statement.closeStale&&<p className="hfr-notice">Сохранённое заключение требует повторной проверки: после завершения сверки изменились связанные сведения.</p>}
        {statement.linksRestricted&&<p className="hfr-notice">Часть исторических связей недоступна при текущих правах.</p>}
        <dl className="hfr-amount-grid"><div><dt>Поступления по выписке</dt><dd>{money(statement.bankCredit)}</dd></div><div><dt>Списания по выписке</dt><dd>{money(statement.bankDebit)}</dd></div><div><dt>Изменение по выписке</dt><dd>{money(statement.bankNetMovement)}</dd></div></dl>
        <dl className="hfr-facts"><div><dt>Строки, требующие разбора</dt><dd>Без сопоставления: {statement.unmatchedLineCount} · Устаревшие связи: {statement.staleLineCount} · Объяснённые расхождения: {statement.exceptionLineCount}</dd></div><div><dt>Операции реестра без сопоставления</dt><dd>Поступления: {amount(statement.unmatchedLedgerIncome)} · Расходы: {amount(statement.unmatchedLedgerExpenses)}</dd></div><div><dt>Проверка указанных остатков выписки</dt><dd>{statement.balanceStatus==='unknown'?'Для проверки нужны оба остатка.':statement.balanceStatus==='matched'?'Указанные остатки и движение сходятся арифметически.':'Расхождение: '+amount(statement.balanceDifference)}</dd></div>
          {statement.closedAt&&<div><dt>Последнее сохранённое завершение</dt><dd>{timestamp(statement.closedAt)}{statement.closureOutcome==='exceptions'?' · С объяснёнными расхождениями':statement.closureOutcome==='matched'?' · Операции сопоставлены':''}{statement.closeEventId&&<><br/><code>{statement.closeEventId}</code></>}</dd></div>}
          <div><dt>Оригинал и контрольная сумма</dt><dd><DocumentLinks ids={[statement.sourceDocumentId]} report={report} onOpenRecord={onOpenRecord} printing={printing}/><span>SHA-256: </span><code>{statement.sourceSha256}</code></dd></div>
        </dl>
        {!printing&&<RecordButton id={statement.id} title="Открыть сверку и историю решений" onOpenRecord={onOpenRecord}/>}
      </div>
    </details>)}</div>:<p className="hfr-empty">За выбранный период нет доступных свидетельств банковской сверки.</p>}
  </section>;
}

function Calculations({ report,onOpenRecord,printing }: ReportViewProps) {
  if (!report.calculations.length) return null;
  return <section className="hfr-section"><div className="hfr-section-heading"><div><h3>{report.house.typeId==='facility'?'Начисления за ресурсы здания':'Начисления и общедомовые нужды'}</h3><p>Расчёт по сохранённым ставкам и объёмам. Поступления учтены только по связанным записям денежного журнала.</p></div></div>
    <div className="hfr-related-list">{report.calculations.map(row => <article className="hfr-related-card" key={row.id}>
      <h4><RecordButton id={row.id} title={row.title} onOpenRecord={onOpenRecord} printing={printing} hideMetadata/></h4>
      <p>{date(row.periodFrom)} — {date(row.through)} · {row.periodStage} · {row.service || 'Ставка по основанию'}</p>
      {row.calculationStatus !== 'calculated' && <p className='hfr-notice' role='status'>{row.calculationReason}</p>}
      <dl className="hfr-amount-grid"><div><dt>{row.kind === 'common-resource' ? 'Объём ОДН' : 'База начисления'}</dt><dd>{row.volume === null ? '—' : row.volume.toLocaleString('ru-KZ') + ' ' + row.unit.replace(/^₸\s*\/\s*/u,'')}</dd></div><div><dt>Ставка</dt><dd>{row.rate === null ? '—' : amount(row.rate) + (row.unit ? '/' + row.unit.replace(/^₸\s*\/\s*/u,'') : '')}</dd></div><div><dt>{row.kind === 'common-resource' ? 'Сумма ОДН' : 'Начислено'}</dt><dd>{amount(row.charged)}</dd></div>
        {row.kind==='common-resource' ? <><div><dt>На жилые площади</dt><dd>{amount(row.residentialCharge)}</dd></div><div><dt>На нежилые площади</dt><dd>{amount(row.commercialCharge)}</dd></div></> : <><div><dt>Поступило</dt><dd>{amount(row.paid)}</dd></div><div><dt>Долг на конец периода</dt><dd>{amount(row.due)}</dd></div><div><dt>Аванс на конец периода</dt><dd>{amount(row.advance)}</dd></div></>}
      </dl>
      <AccountingAllocationTable mode="contribution" rows={row.units} printing={printing} onOpenRecord={onOpenRecord}/>
      {row.commonAllocationMonth && <p className="hfr-muted">{row.commonAllocationReason}</p>}
      <AccountingAllocationTable mode="odn" rows={row.commonUnits} totalArea={row.commonAllocationArea ?? 0}
        summary={row.commonAllocationMonth ? 'Доли ОДН за ' + new Intl.DateTimeFormat('ru-RU',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(row.commonAllocationMonth + '-01T00:00:00Z')) + ' · ' + amount(row.commonAllocationCharge) : undefined}
        printing={printing} onOpenRecord={onOpenRecord}/>
      {row.documentIds.length > 0 && <div className="hfr-link-group">{row.documentIds.map(id=><RecordButton key={id} id={id} title="Расчётный оригинал" onOpenRecord={onOpenRecord} printing={printing}/>)}</div>}
    </article>)}</div>
  </section>;
}
function ReportContents({ report, onOpenRecord, compact = false, printing = false }: ReportViewProps) {
  const currentEntries = report.entries.filter(entry => entry.role === 'period'), basisEntries = report.entries.filter(entry => entry.role !== 'period');
  return <div className={'hfr-report-content' + (printing ? ' hfr-report-print' : '')}>
    <header className="hfr-report-heading">{printing && <p className="hfr-print-title">Отчёт по дому</p>}<div className="hfr-report-house"><Building2 size={23}/><div><h3>{report.house.name}</h3><p>{report.house.address || 'Адрес не указан'}</p></div></div><div className="hfr-period-label"><CalendarDays size={18}/><span>{report.period.label}</span></div><Identity id={report.house.id} printing={printing}/></header>
    {report.financialAccess === 'partial' && <div className="hfr-notice" role="status"><LockKeyhole size={19}/><p>Доступна часть финансовых записей дома. Итоги относятся к доступному набору сведений.</p></div>}
    <div className="hfr-funds"><FundCard fund="current" data={report.funds.current}/><FundCard fund="savings" data={report.funds.savings}/></div>
    {report.warnings.length > 0 && <details className="hfr-quality" open={printing || undefined}><summary><CircleAlert size={19}/><span>Что требует проверки</span><b>{report.warnings.length}</b></summary><ul>{report.warnings.map((warning, index) => <li key={warning.code + ':' + warning.fund + ':' + index}>{warning.fund && <strong>{fundLabels[warning.fund]}. </strong>}{warning.message}{warning.recordIds.length > 0 && <div className="hfr-link-group">{warning.recordIds.map(id => <RecordButton key={id} id={id} title={id} onOpenRecord={onOpenRecord} printing={printing}/>)}</div>}</li>)}</ul></details>}
    <section className="hfr-section"><div className="hfr-section-heading"><div><h3>Операции за период</h3><p>{date(report.period.from)} — {date(report.period.to)} · {currentEntries.length} записей</p></div></div><EntryList key={report.house.id + report.period.key} entries={currentEntries} report={report} onOpenRecord={onOpenRecord} printing={printing} compact={compact} label="Операции за период"/></section>
    <Commitments key={report.house.id + ':' + report.period.key} report={report} onOpenRecord={onOpenRecord} printing={printing}/>
    <BankReconciliations report={report} onOpenRecord={onOpenRecord} printing={printing}/>
    <Calculations report={report} onOpenRecord={onOpenRecord} printing={printing}/>
    <RelatedRecords report={report} onOpenRecord={onOpenRecord} printing={printing} compact={compact}/>
    {basisEntries.length > 0 && <details className="hfr-section hfr-disclosure" open={printing || undefined}><summary>Операции до начала периода <span>{basisEntries.length}</span></summary><p className="hfr-muted">Основания для входящего остатка и погашения обязательств.</p><EntryList key={report.house.id + ':basis:' + report.period.key} entries={basisEntries} report={report} onOpenRecord={onOpenRecord} printing={printing} compact={compact} label="Операции до начала периода"/></details>}
    <details className="hfr-section hfr-disclosure hfr-method" open={printing || undefined}><summary>Расчёт и состав отчёта</summary><dl className="hfr-facts"><div><dt>Область</dt><dd>Дом и его вложенные объекты, доступные участнику.</dd></div><div><dt>Остатки</dt><dd>Расчёт по входящему остатку каждого объекта и фонда, поступлениям и расходам. Сверка с банковской выпиской выполняется отдельно.</dd></div><div><dt>Обязательства</dt><dd>Погашение определяется связанными расходами до конца выбранного периода.</dd></div><div><dt>Исправления</dt><dd>Аннулированные записи сохранены для просмотра; итоговые суммы рассчитаны по действующим операциям.</dd></div><div><dt>Состав файлов</dt><dd>JSON и CSV содержат сводку, записи, идентификаторы и ссылки на документы. Файлы вложений открываются в карточках документов.</dd></div></dl></details>
    <footer className="hfr-report-footer"><span>Сформировано {timestamp(report.generatedAt)} · Актау</span><span>Редакция данных {report.workspaceRevision}</span></footer>
  </div>;
}

/** Keep the snapshot until print() consumes it, including browsers that omit afterprint. */
function printReportSnapshot(onComplete: () => void, onError: () => void): () => void {
  let settled = false, timer: number | undefined;
  const finish = () => {
    if (settled) return;
    settled = true;
    document.body.classList.remove('hfr-printing');
    onComplete();
  };
  const schedule = () => {
    // The portal is already committed by this effect. rAF can remain suspended in a background tab.
    timer = window.setTimeout(() => {
      if (settled) return;
      try { window.print(); }
      catch { onError(); }
      // A dialog may be suppressed without throwing or firing afterprint. Even a
      // nonblocking print implementation consumes the document snapshot before returning.
      finally { finish(); }
    }, 0);
  };
  document.body.classList.add('hfr-printing');
  window.addEventListener('afterprint', finish);
  // print() called before load may merely queue a later print. Do not discard its snapshot early.
  if (document.readyState === 'complete') schedule();
  else window.addEventListener('load', schedule, { once: true });
  return () => {
    settled = true;
    if (timer !== undefined) window.clearTimeout(timer);
    window.removeEventListener('load', schedule);
    window.removeEventListener('afterprint', finish);
    document.body.classList.remove('hfr-printing');
  };
}

/** The supplied state is a server-authorized projection; exports recheck permissions on the server. */
export default function HouseFinancialReportPanel({ state, meta, initialEntityId, onOpenRecord, compact = false, periodView, onPeriodViewChange, onEntityViewChange }: HouseFinancialReportPanelProps) {
  const transport=useWorkspaceTransport();
  const houses = useMemo(() => state.entities.filter(entity => isFinancialReportEntity(entity) && canReadFinance(meta, entity.id)).sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true })), [state.entities, meta]);
  const initialRoot = initialEntityId && houses.find(house => house.id === initialEntityId);
  const requestedHouseId = initialEntityId ? initialRoot ? initialRoot.id : getHouseScopeId(state, initialEntityId) || '' : houses[0]?.id || '';
  const [selection, setSelection] = useState({ initialEntityId, houseId: requestedHouseId });
  if (selection.initialEntityId !== initialEntityId) setSelection({ initialEntityId, houseId: requestedHouseId });
  const houseId = selection.initialEntityId === initialEntityId ? selection.houseId : requestedHouseId;
  const selectedHouse = houses.find(house => house.id === houseId);
  const [localPeriod,setLocalPeriod] = useState<HouseFinancialPeriodView>(() => {
    const today = getAktauCalendarDate();
    return {periodKind:'month',month:today.slice(0,7),year:today.slice(0,4)};
  });
  const {periodKind,month,year} = periodView ?? localPeriod;
  function updatePeriod(patch: Partial<HouseFinancialPeriodView>) {
    const next = {periodKind,month,year,...patch};
    if (!periodView) setLocalPeriod(next);
    onPeriodViewChange?.(next);
  }
  function changePeriodKind(periodKind: HouseFinancialPeriodKind) {
    if (periodKind === 'year') updatePeriod({periodKind,year:/^\d{4}-\d{2}$/u.test(month) ? month.slice(0,4) : year});
    else updatePeriod({periodKind,month:/^\d{4}$/u.test(year) ? year+'-'+(month.slice(5,7)||'01') : month});
  }
  const period = periodKind === 'month' ? month : year;
  const [downloading, setDownloading] = useState<'json' | 'csv' | null>(null), [exportError, setExportError] = useState(''), [downloaded, setDownloaded] = useState('');
  const [printSnapshot, setPrintSnapshot] = useState<HouseFinancialReport | null>(null);
  const exportRequest = useRef<AbortController | null>(null);
  const built = useMemo(() => {
    if (!selectedHouse) return { report: null, error: '' };
    if (!period || (periodKind === 'year' && !/^\d{4}$/u.test(period))) return { report: null, error: 'Укажите полный отчётный период.' };
    try { return { report: buildHouseFinancialReport(state, { houseId: selectedHouse.id, workspaceId: meta.workspaceId || '', periodKind, period, generatedAt: new Date().toISOString(), permissions: meta.permissions, isOwner: meta.isOwner === true || meta.role === 'owner', scopeCoverage: meta.houseFinancialScope?.[selectedHouse.id] }), error: '' }; }
    catch (error) { return { report: null, error: error instanceof Error ? error.message : 'Проверьте выбранный дом и период отчёта.' }; }
  }, [state, selectedHouse, meta, periodKind, period]);
  const report = built.report;

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- A new report identity invalidates the previous export state.
    setExportError(''); setDownloaded(''); setDownloading(null);
    setPrintSnapshot(null);
    exportRequest.current?.abort(); exportRequest.current = null;
    return () => { exportRequest.current?.abort(); };
  }, [houseId, periodKind, period, meta.workspaceId]);

  useEffect(() => {
    if (!printSnapshot) return;
    return printReportSnapshot(
      () => setPrintSnapshot(null),
      () => setExportError('Не удалось открыть печать. Сохраните отчёт в JSON или CSV.'),
    );
  }, [printSnapshot]);

  async function download(format: 'json' | 'csv') {
    if (!report || !selectedHouse || !canReadFinance(meta, selectedHouse.id) || downloading) return;
    const controller = new AbortController(); exportRequest.current = controller;
    setDownloading(format); setExportError(''); setDownloaded('');
    try {
      const params = new URLSearchParams({ houseId: report.house.id, periodKind: report.period.kind, period: report.period.key, format, expectedRevision: String(report.workspaceRevision) });
      if (meta.workspaceId) params.set('workspaceId', meta.workspaceId);
      const response = await transport.fetch('/api/house-financial-report?' + params.toString(), { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
      if (!response.ok) {
        if (response.status === 409) throw new Error('Данные дома изменились после формирования отчёта. Обновите страницу и скачайте отчёт заново.');
        if (response.status === 401 || response.status === 403) throw new Error('Для скачивания нужен доступ к финансовому разделу этого дома. Проверьте вход и полномочия.');
        const payload: unknown = await response.json().catch(() => null);
        throw new Error(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : 'Отчёт не удалось скачать. Повторите попытку.');
      }
      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes(format === 'json' ? 'application/json' : 'text/csv')) throw new Error('Сервер вернул неожиданный формат. Обновите страницу и повторите скачивание.');
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(blob), link = document.createElement('a');
      link.href = url; link.download = 'qala-house-report-' + report.house.id.replace(/[^A-Za-z0-9_.-]/gu, '_').slice(0, 60) + '-' + report.period.key + '.' + format;
      document.body.appendChild(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      setDownloaded('Отчёт ' + format.toUpperCase() + ' передан в загрузки.');
    } catch (error) {
      if (!controller.signal.aborted) setExportError(error instanceof Error ? error.message : 'Отчёт не удалось скачать. Повторите попытку.');
    } finally {
      if (exportRequest.current === controller) { exportRequest.current = null; setDownloading(null); }
    }
  }

  const reportTitle = selectedHouse?.typeId === 'facility' ? 'Отчёт по объекту' : 'Отчёт по дому';
  return <section className={'hfr-panel' + (compact ? ' hfr-compact' : '')} aria-label={reportTitle}>
    <header className="hfr-heading"><div><h2>{reportTitle}</h2><p>Поступления, расходы, накопления и обязательства за выбранный период.</p></div></header>
    {!houses.length ? <div className="hfr-empty-access"><LockKeyhole size={26}/><h3>Нет доступных домов для отчёта</h3><p>Для просмотра нужен доступ к финансовому разделу дома.</p></div> : <>
      <div className="hfr-controls">
        {!compact && <label className="hfr-field hfr-house-select"><span>Дом</span><select value={selectedHouse?.id || ''} onChange={event => {setSelection({ initialEntityId, houseId: event.target.value });onEntityViewChange?.(event.target.value)}}>{!selectedHouse && <option value="">Выберите доступный дом</option>}{houses.map(house => <option key={house.id} value={house.id}>{house.name}{house.address && house.address !== house.name ? ' · ' + house.address : ''}</option>)}</select></label>}
        <label className="hfr-field"><span>Отчётный период</span><select value={periodKind} onChange={event => changePeriodKind(event.target.value === 'year' ? 'year' : 'month')}><option value="month">За месяц</option><option value="year">За год</option></select></label>
        {periodKind === 'month' ? <div className="hfr-field" role="group" aria-label="Месяц отчёта"><span>Месяц</span><span className="hfr-month-pick">
          <select aria-label="Месяц" value={month.slice(5, 7)} onChange={event => updatePeriod({month:month.slice(0, 4) + '-' + event.target.value})}>{MONTH_NAMES.map((name, index) => <option key={name} value={String(index + 1).padStart(2, '0')}>{name}</option>)}</select>
          <select aria-label="Год" value={month.slice(0, 4)} onChange={event => updatePeriod({month:event.target.value + '-' + month.slice(5, 7)})}>{yearChoices(month.slice(0, 4)).map(value => <option key={value} value={value}>{value}</option>)}</select>
        </span></div> : <label className="hfr-field"><span>Год</span><input type="text" inputMode="numeric" maxLength={4} pattern="[0-9]{4}" aria-label="Год отчёта" value={year} onChange={event => updatePeriod({year:event.target.value.replace(/\D/gu, '')})}/></label>}
      </div>
      {!selectedHouse && <p className="hfr-notice" role="status">Финансовый раздел выбранного дома недоступен. {compact ? 'Выберите другой дом в паспорте.' : 'Выберите дом из доступного списка.'}</p>}
      {built.error && <p className="hfr-error" role="alert">{built.error}</p>}
      {report && <><div className="hfr-report-actions"><button type="button" className="button secondary" disabled={!!downloading} onClick={() => void download('json')}><Download size={17}/>{downloading === 'json' ? 'Готовим JSON…' : 'Скачать JSON'}</button><button type="button" className="button secondary" disabled={!!downloading} onClick={() => void download('csv')}><Download size={17}/>{downloading === 'csv' ? 'Готовим CSV…' : 'Скачать CSV'}</button><button type="button" className="button secondary" disabled={!!printSnapshot} onClick={() => { setExportError(''); setPrintSnapshot(report); }}><Printer size={17}/>{printSnapshot ? 'Открываем печать…' : 'Печать'}</button>{printSnapshot && <button type="button" className="button secondary" onClick={() => setPrintSnapshot(null)}>Вернуться к отчёту</button>}</div>
        {exportError && <p className="hfr-error" role="alert">{exportError}</p>}{downloaded && <p className="hfr-download-status" role="status"><Check size={17}/>{downloaded}</p>}
        <ReportContents report={report} onOpenRecord={onOpenRecord} compact={compact}/>
      </>}
    </>}
    {printSnapshot && typeof document !== 'undefined' && createPortal(<div className="hfr-print-surface"><ReportContents report={printSnapshot} onOpenRecord={onOpenRecord} printing/></div>, document.body)}
  </section>;
}
