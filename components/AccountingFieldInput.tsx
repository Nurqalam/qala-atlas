import type { FieldValue, WorkspaceState } from '@/lib/contracts';
import { residentialAccountingPremises } from '@/lib/training-utility-accounting';
import { date, money, number } from './ui-helpers';

type AllocationInputProps = {
  state: WorkspaceState; parentId?: string; data: Record<string,FieldValue>; disabled: boolean;
  onChange: (value: FieldValue) => void;
};

function paymentAllocations(value: FieldValue | undefined) {
  if (typeof value !== 'string' || !value.trim()) return new Map<number,number>();
  try {
    const rows: unknown = JSON.parse(value);
    if (Array.isArray(rows) && rows.every(row=>Array.isArray(row)&&row.length===2&&Number.isSafeInteger(row[0])&&Number.isSafeInteger(row[1]))) {
      return new Map<number,number>(rows);
    }
  } catch {}
  return null;
}

export function PremisePaymentsInput({state,parentId,data,disabled,onChange}: AllocationInputProps) {
  const premises = residentialAccountingPremises(state,parentId);
  const amounts = paymentAllocations(data.accountAllocations);
  const parent=state.entities.find(item=>item.id===parentId);
  if (!premises.length || premises.length !== parent?.data.apartments || new Set(premises.map(item=>item.number)).size !== premises.length) {
    return <p role="status">Для распределения нужен полный реестр квартир с уникальными расчётными номерами и площадями.</p>;
  }
  if (!amounts) return <p role="status">Сохранённая разбивка недоступна. Проверьте исходную запись перед корректировкой.</p>;
  const save = (next:Map<number,number>) => onChange(JSON.stringify([...next].sort(([first],[second])=>first-second)));
  return <details className="hfr-disclosure">
    <summary>Поступления по квартирам ({amounts.size} из {premises.length})</summary>
    <p>Укажите фактическую оплату в тенге. Для квартиры без оплаты укажите ноль.</p>
    <button type="button" className="text-button" disabled={disabled} onClick={()=>{
      const next=new Map(amounts);
      for (const premise of premises) if (!next.has(premise.number)) next.set(premise.number,0);
      save(next);
    }}>Заполнить нулями свободные строки</button>
    <div className="table-scroll accounting-table-scroll">
      <table>
        <thead><tr><th scope="col">Квартира</th><th scope="col">Площадь, м²</th><th scope="col">Поступило, ₸</th></tr></thead>
        <tbody>{premises.map(item=><tr key={item.id}><th scope="row">№ {item.number}</th><td>{number(item.area)}</td><td>
          <input aria-label={'Поступило по квартире № ' + item.number} type="number" step="0.01" min="0" max="1000000000000"
            inputMode="decimal" disabled={disabled} value={amounts.has(item.number) ? amounts.get(item.number)!/100 : ''}
            onChange={event=>{
              const next=new Map(amounts);
              const value=event.currentTarget.valueAsNumber;
              if (Number.isFinite(value)&&value>=0) next.set(item.number,Math.round(value*100));
              else next.delete(item.number);
              save(next);
            }}/>
        </td></tr>)}</tbody>
      </table>
    </div>
  </details>;
}

export function IncomingPaymentsInput({state,parentId,data,disabled,onChange}: AllocationInputProps) {
  const ids = typeof data.paymentRefs === 'string' ? data.paymentRefs.split(/[\s,;]+/u).filter(Boolean) : [];
  const chosen = new Set(ids);
  const fund = data.fund==='Накопительный' ? 'savings' : 'current';
  const from = typeof data.periodFrom === 'string' ? data.periodFrom : '';
  const through = typeof data.periodThrough === 'string' ? data.periodThrough : typeof data.periodTo === 'string' ? data.periodTo : '';
  const payments = state.ledger.filter(item=>item.entityId===parentId&&item.kind==='income'&&
    (chosen.has(item.id) || !item.voidedAt&&item.fund===fund&&!!from&&!!through&&item.date>=from&&item.date<=through));
  return <fieldset disabled={disabled}><legend>Поступления из денежного журнала</legend>
    {!payments.length && <p>За выбранные даты и счёт нет доступных поступлений.</p>}
    {ids.some(id=>!payments.some(item=>item.id===id)) && <p role="status">Часть ранее связанных поступлений недоступна в этой форме.</p>}
    {payments.map(item=><label key={item.id} className="accounting-payment-option">
      <input type="checkbox" checked={chosen.has(item.id)} onChange={event=>{
        if (event.currentTarget.checked) chosen.add(item.id);
        else chosen.delete(item.id);
        onChange([...chosen].join('\n'));
      }}/>
      <span>{item.title} · {date(item.date)} · {money(item.amount)}</span>
    </label>)}
  </fieldset>;
}
