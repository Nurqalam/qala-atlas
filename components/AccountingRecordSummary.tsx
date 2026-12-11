import { useMemo } from 'react';
import type { Entity, WorkspaceState } from '@/lib/contracts';
import { accountingReportRows, ODN_TYPE } from '@/lib/training-utility-accounting';
import { AccountingAllocationTable } from './AccountingAllocationTable';
import { date, money, number } from './ui-helpers';

const amount = (value: number | null) => value === null ? '—' : money(value);
const duration = (from: string, through: string) => from && through ? date(from) + ' — ' + date(through) : '';
const monthLabel = (month: string) => new Intl.DateTimeFormat('ru-RU', {month:'long',year:'numeric',timeZone:'UTC'})
  .format(new Date(month + '-01T00:00:00Z'));
const statusLabel = {
  calculated:'Рассчитано', stale:'Требует повторной сверки', blocked:'Расчёт заблокирован', diagnostic:'На сверке',
};

export default function AccountingRecordSummary({state,record,onOpenRecord,view='full'}:{
  state:WorkspaceState; record:Entity; onOpenRecord?:(id:string)=>void; view?: 'full' | 'summary' | 'allocation';
}) {
  const {row,monthly,visibleIds,meter} = useMemo(() => {
    const first = typeof record.data.periodFrom === 'string' ? record.data.periodFrom : '';
    const month = /^\d{4}-(0[1-9]|1[0-2])-\d{2}$/u.test(first) ? first.slice(0,7) : '';
    const rows = record.parentId ? accountingReportRows(state, record.parentId,
      month ? month + '-01' : '', month ? month + '-31' : '9999-12-31') : [];
    const row = rows.find(item => item.id === record.id);
    const monthly = row?.resourceKind && month ? rows.find(item =>
      item.resourceKind === row.resourceKind && item.commonAllocationMonth === month) : undefined;
    return {row,monthly,visibleIds:new Set(state.entities.map(entity=>entity.id)),
      meter:state.entities.find(entity=>entity.id === row?.meterId)};
  }, [state,record]);
  if (!row) return <p className="hfr-notice" role="status">Расчёт по этой записи недоступен.</p>;

  const common = record.typeId === ODN_TYPE;
  const unit = row.unit.replace(/^₸\s*\/\s*/u,'');
  const rate = row.rate === null ? '—' : money(row.rate) + (unit ? '/' + unit : '');
  const volume = row.volume === null ? '—' : number(row.volume) + (unit ? ' ' + unit : '');
  const values = common ? [
    ['Объём ОДН', volume], ['Ставка', rate], ['Сумма ОДН', amount(row.charged)],
    ['Жилые помещения', amount(row.residentialCharge)], ['Нежилые помещения', amount(row.commercialCharge)],
  ] : [
    ['База начисления', volume], ['Ставка', rate], ['Начислено', amount(row.charged)], ['Поступило', amount(row.paid)],
    ['Долг на начало', amount(row.openingDue)], ['Аванс на начало', amount(row.openingAdvance)],
    ['Погашено из прежнего долга', amount(row.paidPriorDue)], ['Зачтено из аванса', amount(row.appliedAdvance)],
    ['Долг на конец', amount(row.due)], ['Аванс на конец', amount(row.advance)],
  ];
  const showAllocation = view !== 'summary';
  const availableAllocations = showAllocation ? monthly?.commonUnits.filter(item => visibleIds.has(item.id)) ?? [] : [];
  const availableUnits = showAllocation ? row.units.filter(item => visibleIds.has(item.id)) : [];
  const label = view === 'allocation' ? 'Распределение по помещениям' : 'Сводка расчёта';
  return <section className="hfr-related-card accounting-record-summary" aria-label={label}>
    <h4>{label}</h4>
    <div className="hfr-labels">
      {duration(row.periodFrom,row.through) && <span>{duration(row.periodFrom,row.through)}</span>}
      {row.periodStage && <span>{row.periodStage}</span>}
      {row.service && <span>{row.service}</span>}
      <strong>{statusLabel[row.calculationStatus]}</strong>
    </div>
    {row.calculationStatus !== 'calculated' && <p className="hfr-notice" role="status">{row.calculationReason}</p>}
    {view !== 'allocation' && <dl className="hfr-amount-grid">{values.map(([label,value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
    {view !== 'allocation' && meter && <p>Прибор учёта · {onOpenRecord ? <button type="button" className="hfr-record-button" onClick={()=>onOpenRecord(meter.id)}>{meter.name}</button> : meter.name}</p>}
    {showAllocation && monthly && <div>
      <p>Распределение жилой доли за {monthLabel(monthly.commonAllocationMonth)}{monthly.commonAllocationCharge === null ? '' : ' · ' + amount(monthly.commonAllocationCharge)}</p>
      {monthly.commonAllocationStatus !== 'calculated' && <p className="hfr-muted">{monthly.commonAllocationReason}</p>}
      <AccountingAllocationTable mode="odn" key={record.id} rows={availableAllocations} expanded={view === 'allocation'}
        totalArea={monthly.commonAllocationArea ?? 0} onOpenRecord={onOpenRecord}/>
    </div>}
    {showAllocation && <AccountingAllocationTable mode="contribution" key={record.id + '-charges'} rows={availableUnits}
      expanded={view === 'allocation'} onOpenRecord={onOpenRecord}/>}
    {view === 'allocation' && !availableAllocations.length && !availableUnits.length && <p className="hfr-muted">За этот период нет доступных строк распределения.</p>}
  </section>;
}
