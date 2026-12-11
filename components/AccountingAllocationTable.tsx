import { useState } from 'react';
import './accounting-allocation-table.css';

type PremiseAllocation = {
  id: string;
  number: number;
  area: number;
  entrance?: number;
};

type CommonResourceAllocation = PremiseAllocation & {
  allocated: number;
};

type ContributionAllocation = PremiseAllocation & {
  charged: number;
  paid: number;
  due: number;
  advance: number;
};

type TableOptions = {
  summary?: string;
  onOpenRecord?: (id: string) => void;
  printing?: boolean;
  expanded?: boolean;
};

type AccountingAllocationTableProps = TableOptions & (
  | { mode: 'odn'; rows: readonly CommonResourceAllocation[]; totalArea: number }
  | { mode: 'contribution'; rows: readonly ContributionAllocation[] }
);

const number = new Intl.NumberFormat('ru-KZ', {maximumFractionDigits: 6});
const percent = new Intl.NumberFormat('ru-KZ', {maximumFractionDigits: 2, style: 'percent'});
const money = new Intl.NumberFormat('ru-KZ', {style: 'currency', currency: 'KZT', currencyDisplay: 'narrowSymbol'});
const unavailable = '—';
const format = (value: number, formatter: Intl.NumberFormat) => Number.isFinite(value) ? formatter.format(value) : unavailable;
export function AccountingAllocationTable(props: AccountingAllocationTableProps) {
  const [lookup,setLookup]=useState('');
  const [openedOnce, setOpenedOnce] = useState(false);
  if (!props.rows.length) return null;
  const {printing, onOpenRecord} = props;
  const showRows = Boolean(printing || props.expanded || openedOnce);
  const common = props.mode === 'odn';
  const label = common ? 'Доли ОДН по жилым помещениям' : 'Начисления и остатки по помещениям';
  const columns = common
    ? ['Площадь, м²','Доля площади','Сумма ОДН']
    : ['Площадь, м²','Начислено','Поступило','Исходящий долг','Исходящий аванс'];

  const premiseLabel = ({id,number:premiseNumber,entrance}: PremiseAllocation) => {
    const title = 'Помещение № ' + format(premiseNumber, number) + (entrance ? ', подъезд ' + format(entrance,number) : '');
    return onOpenRecord && !printing
      ? <button type="button" className="hfr-record-button" onClick={() => onOpenRecord(id)}>{title}</button>
      : title;
  };
  const share = (area: number, totalArea: number) => {
    if (!(area >= 0 && totalArea > 0 && area <= totalArea)) return unavailable;
    const fraction = area / totalArea;
    return fraction > 0 && fraction < 0.0001 ? '< 0,01 %' : format(fraction, percent);
  };
  const row = (item: PremiseAllocation, values: string[]) => (
    <tr key={item.id}>
      <th scope="row">{premiseLabel(item)}</th>
      <td>{format(item.area, number)}</td>
      {values.map((value,index) => <td key={columns[index+1]}>{value}</td>)}
    </tr>
  );
  const sort = <Row extends PremiseAllocation>(rows: readonly Row[]) => [...rows].filter(r=>printing||!lookup||String(r.number).startsWith(lookup)).sort((left,right) => left.number-right.number);
  const body = !showRows ? null : props.mode === 'odn'
    ? sort(props.rows).map(item => row(item,[share(item.area,props.totalArea),format(item.allocated,money)]))
    : sort(props.rows).map(item => row(item,[item.charged,item.paid,item.due,item.advance].map(value => format(value,money))));

  return <details className="hfr-disclosure accounting-allocation" open={printing || props.expanded || undefined}
    onToggle={event => { if (event.currentTarget.open && !openedOnce) setOpenedOnce(true); }}>
    <summary>{props.summary ?? label} ({number.format(props.rows.length)})</summary>
    {showRows&&!printing&&props.rows.length>8&&<label className="qa-number">Номер помещения<input inputMode="numeric" placeholder="Найти по номеру" value={lookup} onChange={e=>setLookup(e.target.value.replace(/[^0-9]/g,'').slice(0,9))}/>{lookup&&<button type="button" onClick={()=>setLookup('')}>Сбросить</button>}<span role="status">{lookup?'Найдено '+(body?.length??0):''}</span></label>}
    {body && <div className="table-scroll accounting-allocation-scroll" tabIndex={printing ? undefined : 0} role="region" aria-label={label}>
      <table className="accounting-allocation-table" data-allocation-mode={props.mode} aria-label={label}>
        <thead>
          <tr>
            <th scope="col">Помещение</th>
            {columns.map(column => <th key={column} scope="col">{column}</th>)}
          </tr>
        </thead>
        <tbody>{body}</tbody>
      </table>
    </div>}
  </details>;
}
