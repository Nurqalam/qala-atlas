'use client';
import { useWorkspaceTransport } from './WorkspaceContext';

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { FileUp, Info } from 'lucide-react';
import type { WorkspaceMeta, WorkspaceResponse, WorkspaceState } from '@/lib/contracts';
import { BANK_CSV_MAX_BYTES, inspectBankCsv, previewBankCsv, parseBankMoneyMinor, type BankCsvMapping, type BankCsvDelimiterChoice } from '@/lib/bank-csv';
import { DOCUMENT_DATA_CLASSES } from '@/lib/data-governance';
import type { BankStatementImportInput } from '@/lib/bank-reconciliation-contracts';
import { Field } from './ui-helpers';

const amount = (minor: number | null) => minor === null ? 'Не определено' : (minor / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ₸';
type MappingKey = keyof BankCsvMapping;
const labels: Record<MappingKey, string> = { date: 'Дата операции', amount: 'Сумма со знаком', debit: 'Списание', credit: 'Зачисление', description: 'Назначение', reference: 'Номер операции', balance: 'Остаток после операции' };
const normalized = (value: string) => value.trim().toLocaleLowerCase('ru').replace(/[\s_-]+/g, ' ');
function suggestMapping(headers: string[]): BankCsvMapping {
  const variants: Record<MappingKey, string[]> = {
    date: ['дата', 'дата операции', 'booking date', 'date'], amount: ['сумма', 'amount'], debit: ['списание', 'дебет', 'debit'], credit: ['зачисление', 'кредит', 'credit'],
    description: ['назначение', 'назначение платежа', 'описание', 'description'], reference: ['номер', 'номер операции', 'reference'], balance: ['остаток', 'остаток после операции', 'balance'],
  };
  const result: BankCsvMapping = { date: -1 };
  for (const key of Object.keys(variants) as MappingKey[]) { const index = headers.findIndex(header => variants[key].includes(normalized(header))); if (index >= 0) result[key] = index; }
  return result;
}

export default function BankImportForm({ state, meta, onCommitted, onClose, onBusyChange }: {
  state: WorkspaceState; meta: WorkspaceMeta; onCommitted: (response: WorkspaceResponse, id: string) => void; onClose: () => void; onBusyChange: (busy: boolean) => void;
}) {
  const transport=useWorkspaceTransport();
  const houses = state.entities.filter(entity => meta.bankReconciliation?.importEntityIds.includes(entity.id));
  const [entityId, setEntityId] = useState(houses.length === 1 ? houses[0].id : '');
  const [fund, setFund] = useState<'current' | 'savings'>('current');
  const [accountLabel, setAccountLabel] = useState('');
  const [file, setFile] = useState<File | null>(null), [text, setText] = useState('');
  const [delimiter, setDelimiter] = useState<BankCsvDelimiterChoice>('auto');
  const [mapping, setMapping] = useState<BankCsvMapping>({ date: -1 });
  const [amountMode, setAmountMode] = useState<'signed' | 'split'>('signed');
  const [periodFromOverride, setPeriodFrom] = useState<string | null>(null), [periodToOverride, setPeriodTo] = useState<string | null>(null);
  const [opening, setOpening] = useState(''), [closing, setClosing] = useState('');
  const [overlapReason, setOverlapReason] = useState(''), [source, setSource] = useState(''), [dataClass, setDataClass] = useState('');
  const [busy, setBusy] = useState(false), [reading, setReading] = useState(false), [error, setError] = useState('');
  const controller = useRef<AbortController | null>(null), fileGeneration = useRef(0), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; controller.current?.abort(); }; }, []);
  const inspection = useMemo(() => inspectBankCsv(text, delimiter), [text, delimiter]);
  const selectedMapping = useMemo(() => ({ date: mapping.date, description: mapping.description, reference: mapping.reference, balance: mapping.balance,
    ...(amountMode === 'signed' ? { amount: mapping.amount } : { debit: mapping.debit, credit: mapping.credit }) }), [mapping, amountMode]);
  const preview = useMemo(() => previewBankCsv(text, selectedMapping, delimiter), [text, selectedMapping, delimiter]);
  const periodFrom = periodFromOverride ?? preview.summary.firstDate ?? '';
  const periodTo = periodToOverride ?? preview.summary.lastDate ?? '';
  const openingMinor = opening.trim() ? parseBankMoneyMinor(opening) : null;
  const closingMinor = closing.trim() ? parseBankMoneyMinor(closing) : null;
  const invalidBalance = !!opening.trim() && openingMinor === null || !!closing.trim() && closingMinor === null;
  const overlaps = (state.bankStatements || []).filter(statement => statement.status !== 'withdrawn' && statement.entityId === entityId && statement.fund === fund && periodFrom && periodTo && statement.periodFrom <= periodTo && statement.periodTo >= periodFrom);
  async function readFile(next: File | null) {
    const generation = ++fileGeneration.current;
    setFile(null); setText(''); setError(''); setMapping({ date: -1 }); setPeriodFrom(null); setPeriodTo(null);
    if (!next) return;
    if (!/\.csv$/i.test(next.name) || !next.size || next.size > BANK_CSV_MAX_BYTES) { setError('Выберите непустой CSV UTF-8 размером до 1 МБ.'); return; }
    setReading(true);
    try {
      const value = new TextDecoder('utf-8', { fatal: true }).decode(await next.arrayBuffer());
      if (generation !== fileGeneration.current || !alive.current) return;
      const sample = inspectBankCsv(value, delimiter), suggested = suggestMapping(sample.headers);
      setFile(next); setText(value); setMapping(suggested); setAmountMode(suggested.amount === undefined && suggested.debit !== undefined && suggested.credit !== undefined ? 'split' : 'signed');
    } catch { if (generation === fileGeneration.current && alive.current) setError('Не удалось прочитать UTF-8. Сохраните файл в CSV UTF-8 и выберите его заново.'); }
    finally { if (generation === fileGeneration.current && alive.current) setReading(false); }
  }
  function column(key: MappingKey, required = false) {
    return <Field label={labels[key] + (required ? ' *' : '')} key={key}><select value={mapping[key] ?? -1} disabled={busy} onChange={event => setMapping(previous => ({ ...previous, [key]: Number(event.target.value) < 0 ? (key === 'date' ? -1 : null) : Number(event.target.value) }))}>
      <option value={-1}>{required ? 'Выберите столбец' : 'Не используется'}</option>{inspection.headers.map((header, index) => <option value={index} key={index}>{index + 1}. {header}</option>)}
    </select></Field>;
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !file || !preview.canImport || invalidBalance) return;
    setBusy(true); onBusyChange(true); setError(''); controller.current = new AbortController();
    const input: BankStatementImportInput = { entityId, fund, accountLabel: accountLabel.trim(), periodFrom, periodTo, openingBalanceMinor: openingMinor, closingBalanceMinor: closingMinor, overlapReason: overlapReason.trim() };
    const body = new FormData(); body.set('file', file); body.set('input', JSON.stringify(input)); body.set('mapping', JSON.stringify(selectedMapping)); body.set('delimiter', delimiter); body.set('source', source.trim()); body.set('dataClass', dataClass);
    try {
      const response = await transport.fetch('/api/bank-statements', { method: 'POST', headers: { 'X-Qala-Workspace': meta.workspaceId || '' }, body, signal: controller.current.signal });
      const result = await response.json() as WorkspaceResponse & { error?: string; importedStatementId: string };
      if (!response.ok) throw new Error(result.error || 'Выписка не сохранена.');
      if (alive.current) onCommitted(result as WorkspaceResponse, result.importedStatementId);
    } catch (cause) { if (alive.current && !(cause instanceof Error && cause.name === 'AbortError')) setError(cause instanceof Error ? cause.message : 'Выписка не сохранена.'); }
    finally { if (alive.current) { setBusy(false); onBusyChange(false); } }
  }
  return <form className="bank-import" onSubmit={event => void submit(event)}>
    <p className="bank-note"><Info size={18}/>Импорт сохраняет оригинал и строки выписки. Финансовые записи создаются отдельным действием после проверки.</p>
    <div className="bank-form-grid">
      <Field label="Дом *"><select required value={entityId} disabled={busy} onChange={event => setEntityId(event.target.value)}><option value="">Выберите дом</option>{houses.map(house => <option value={house.id} key={house.id}>{house.name}</option>)}</select></Field>
      <Field label="Фонд *"><select value={fund} disabled={busy} onChange={event => setFund(event.target.value as typeof fund)}><option value="current">Текущий фонд</option><option value="savings">Накопительный фонд</option></select></Field>
      <Field label="Обозначение счёта *" hint="Короткое название, по которому сотрудники узнают счёт."><input required maxLength={120} value={accountLabel} disabled={busy} placeholder="Например: основной счёт дома" onChange={event => setAccountLabel(event.target.value)}/></Field>
      <Field label="Выписка CSV UTF-8 *" hint="До 1 МБ, до 1000 строк; первая строка содержит названия столбцов."><input type="file" accept=".csv,text/csv" disabled={busy || reading} onChange={event => void readFile(event.target.files?.[0] || null)}/></Field>
      <Field label="Разделитель столбцов"><select value={delimiter} disabled={busy} onChange={event => { const next = event.target.value as BankCsvDelimiterChoice; setDelimiter(next); setMapping(suggestMapping(inspectBankCsv(text, next).headers)); }}><option value="auto">Определить по файлу</option><option value=";">Точка с запятой</option><option value=",">Запятая</option><option value={'\t'}>Табуляция</option></select></Field>
      <Field label="Как записаны суммы"><select value={amountMode} disabled={busy} onChange={event => setAmountMode(event.target.value as typeof amountMode)}><option value="signed">Один столбец: плюс — зачисление, минус — списание</option><option value="split">Отдельные столбцы списания и зачисления</option></select></Field>
    </div>
    {reading && <p role="status">Читаю файл…</p>}
    {file && <section><h3>Соответствие столбцов</h3><p className="muted">Проверьте выбор перед импортом. Даты: ГГГГ-ММ-ДД или ДД.ММ.ГГГГ; десятичный знак суммы — точка или запятая.</p><div className="bank-form-grid">{column('date', true)}{amountMode === 'signed' ? column('amount', true) : <>{column('debit', true)}{column('credit', true)}</>}{column('description')}{column('reference')}{column('balance')}</div></section>}
    {file && <section><h3>Предварительная проверка</h3>{preview.issues.length > 0 && <div className="bank-warning" role="status"><b>Исправьте ошибки перед импортом</b><ul>{preview.issues.slice(0, 12).map((issue, index) => <li key={index}>{issue.rowNumber !== null && `Строка ${issue.rowNumber}: `}{issue.message}</li>)}</ul>{preview.issues.length > 12 && <p>Ещё ошибок: {preview.issues.length - 12}.</p>}</div>}
      <div className="bank-metrics"><div><span>Строк в файле</span><b>{preview.summary.sourceRowCount}</b></div><div><span>Зачисления</span><b>{amount(preview.summary.creditsMinor)}</b></div><div><span>Списания</span><b>{amount(preview.summary.debitsMinor)}</b></div></div>
      {preview.rows.length > 0 && <div className="table-scroll"><table className="data-table bank-preview"><thead><tr><th>Строка</th><th>Дата</th><th>Направление</th><th>Сумма</th><th>Назначение</th><th>Номер</th></tr></thead><tbody>{preview.rows.slice(0, 8).map(row => <tr key={row.rowNumber}><td>{row.rowNumber}</td><td>{row.bookingDate}</td><td>{row.direction === 'credit' ? 'Зачисление' : 'Списание'}</td><td>{amount(row.amountMinor)}</td><td>{row.description || 'Не указано'}</td><td>{row.reference || 'Не указан'}</td></tr>)}</tbody></table></div>}
      {preview.rows.length > 8 && <p className="muted">Показаны первые 8 корректных строк из {preview.rows.length}. Все строки проверяются перед сохранением.</p>}
    </section>}
    <section><h3>Период и остатки</h3><div className="bank-form-grid">
      <Field label="Начало периода *"><input required type="date" value={periodFrom} max={periodTo || undefined} disabled={busy} onChange={event => setPeriodFrom(event.target.value)}/></Field>
      <Field label="Конец периода *"><input required type="date" value={periodTo} min={periodFrom || undefined} disabled={busy} onChange={event => setPeriodTo(event.target.value)}/></Field>
      <Field label="Остаток на начало, ₸" hint="Оставьте пустым, если выписка его не подтверждает."><input inputMode="decimal" value={opening} disabled={busy} onChange={event => setOpening(event.target.value)} placeholder="Не указан"/></Field>
      <Field label="Остаток на конец, ₸"><input inputMode="decimal" value={closing} disabled={busy} onChange={event => setClosing(event.target.value)} placeholder="Не указан"/></Field>
    </div>{invalidBalance && <p role="alert" className="bank-error">Проверьте остатки: требуется точная сумма с двумя или меньшим числом знаков после разделителя.</p>}
      {overlaps.length > 0 && <p className="bank-warning">Есть активные выписки с пересекающимся периодом: {overlaps.length}. Укажите причину дополнительного импорта.</p>}
      <Field label="Причина пересечения с другой выпиской" hint="Потребуется при пересечении периода или совпадении операций."><textarea maxLength={1000} value={overlapReason} required={overlaps.length > 0} disabled={busy} onChange={event => setOverlapReason(event.target.value)}/></Field>
    </section>
    <section><h3>Источник</h3><Field label="Источник и основание использования *"><textarea required maxLength={1500} value={source} disabled={busy} onChange={event => setSource(event.target.value)} placeholder="Откуда получена выписка и на каком основании она используется"/></Field>
      <Field label="Состав данных *"><select required value={dataClass} disabled={busy} onChange={event => setDataClass(event.target.value)}><option value="">Выберите категорию</option>{DOCUMENT_DATA_CLASSES.map(item => <option value={item.value} key={item.value}>{item.label}</option>)}</select></Field>
      {dataClass === 'personal' && <p className="bank-warning">Загрузка документов с персональными данными пока недоступна: условия хранения и обработки не подтверждены.</p>}
      <p className="muted">Оригинал доступен сотрудникам с правами на документы и полным финансовым доступом к дому. Классификацию подтверждает загрузивший файл.</p>
    </section>
    {error && <p role="alert" className="bank-error">{error}</p>}
    <div className="bank-actions"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>Отмена</button><button className="button primary" disabled={busy || reading || !file || !preview.canImport || invalidBalance || dataClass === 'personal'}><FileUp size={17}/>{busy ? 'Сохраняю выписку…' : 'Импортировать выписку'}</button></div>
  </form>;
}
