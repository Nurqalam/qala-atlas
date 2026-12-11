'use client';
import { useWorkspaceTransport } from './WorkspaceContext';

import { useMemo, useState, type FormEvent } from 'react';
import type { Mutation, WorkspaceState } from '@/lib/contracts';
import type { BankLineView, BankReconciliationMutation, BankStatementView } from '@/lib/bank-reconciliation-contracts';
import { bankHouseScopeIds, bankLedgerMinor, createBankReconciliationIndex } from '@/lib/bank-reconciliation-view';
import { formatRecordRoute } from '@/lib/record-tree';
import { Field, date } from './ui-helpers';

export type BankAction = 'match' | 'create-entry' | 'reset' | 'exception' | 'close' | 'reopen' | 'withdraw';
export const bankActionTitles: Record<BankAction, string> = { match: 'Сопоставить с записью журнала', 'create-entry': 'Создать финансовую запись', reset: 'Снять результат строки', exception: 'Объяснить расхождение', close: 'Завершить разбор выписки', reopen: 'Открыть сверку повторно', withdraw: 'Отозвать выписку' };
const amount = (minor: number | null) => minor === null ? 'Не определён' : (minor / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ₸';

export default function BankActionForm({ action, view, row, state, onSubmit, onClose, workspaceId, editable, busy = false, error = '' }: {
  action: BankAction; view: BankStatementView; row?: BankLineView; state: WorkspaceState;
  onSubmit: (mutation: Mutation) => Promise<boolean>; onClose: () => void; workspaceId?: string; editable: boolean; busy?: boolean; error?: string;
}) {
  const transport=useWorkspaceTransport();
  const statement = view.statement;
  const [baseline, setBaseline] = useState(statement.version);
  const [reviewedRevision, setReviewedRevision] = useState(state.revision);
  const [ledgerId, setLedgerId] = useState(''), [ledgerVersion, setLedgerVersion] = useState(0);
  const [query, setQuery] = useState(''), [reason, setReason] = useState('');
  const [title, setTitle] = useState(row?.line.description || 'Операция по банковской выписке');
  const [source, setSource] = useState(row ? `Выписка ${statement.sourceFileName}, строка ${row.line.rowNumber}; сверка ${statement.id}` : '');
  const [acceptDifferences, setAcceptDifferences] = useState(false), [localError, setLocalError] = useState('');
  const choices = useMemo(() => {
    if (!row || action !== 'match') return [];
    const scope = bankHouseScopeIds(state, statement.entityId), index = createBankReconciliationIndex(state);
    return state.ledger.filter(entry => scope.has(entry.entityId) && entry.fund === statement.fund && !entry.voidedAt && entry.kind === (row.line.direction === 'credit' ? 'income' : 'expense') && bankLedgerMinor(entry.amount) === row.line.amountMinor && !index.claims.has(entry.id))
      .sort((a, b) => Number(b.date === row.line.bookingDate) - Number(a.date === row.line.bookingDate) || a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  }, [state, statement.entityId, statement.fund, row, action]);
  const chosen = state.ledger.find(entry => entry.id === ledgerId);
  const stale = baseline !== statement.version || action === 'close' && reviewedRevision !== state.revision || !!ledgerId && (!choices.some(entry => entry.id === ledgerId) || (chosen?.version ?? 1) !== ledgerVersion);
  const matches = choices.filter(entry => (entry.title + ' ' + entry.source + ' ' + entry.date + ' ' + entry.id).toLocaleLowerCase('ru').includes(query.toLocaleLowerCase('ru')));
  const actionsUnavailable = !editable || (['match', 'create-entry', 'reset', 'exception', 'close'].includes(action) && statement.status !== 'open') || action === 'reopen' && statement.status !== 'closed' || statement.status === 'withdrawn';
  async function submit(event: FormEvent) {
    event.preventDefault(); setLocalError('');
    if (busy || stale || actionsUnavailable) return;
    const base = { id: statement.id, version: baseline, reason: reason.trim() };
    let mutation: BankReconciliationMutation;
    if (action === 'match' && row && chosen) mutation = { action: 'bank-statement.match', ...base, lineId: row.line.id, ledgerEntryId: ledgerId, ledgerVersion };
    else if (action === 'create-entry' && row) mutation = { action: 'bank-statement.create-entry', ...base, lineId: row.line.id, entry: { entityId: statement.entityId, fund: statement.fund, kind: row.line.direction === 'credit' ? 'income' : 'expense', amount: row.line.amountMinor / 100, date: row.line.bookingDate, title: title.trim(), source: source.trim(), workId: null, commitmentId: null } };
    else if ((action === 'reset' || action === 'exception') && row) mutation = { action: action === 'reset' ? 'bank-statement.reset' : 'bank-statement.exception', ...base, lineId: row.line.id };
    else if (action === 'close') mutation = { action: 'bank-statement.close', ...base, acceptDifferences, workspaceRevision: reviewedRevision };
    else if (action === 'reopen' || action === 'withdraw') mutation = { action: action === 'reopen' ? 'bank-statement.reopen' : 'bank-statement.withdraw', ...base };
    else { setLocalError('Выберите запись для сопоставления.'); return; }
    if (await onSubmit(mutation)) onClose();
    else setLocalError('Изменение не сохранено. Проверьте сообщение и текущую версию сверки.');
  }
  return <form className="bank-action-form" onSubmit={event => void submit(event)}>
    <p>{statement.accountLabel} · {statement.fund === 'current' ? 'текущий' : 'накопительный'} фонд · {date(statement.periodFrom)} — {date(statement.periodTo)}</p>
    {row && <div className="bank-action-source"><span>Строка {row.line.rowNumber} · {date(row.line.bookingDate)}</span><strong>{row.line.direction === 'credit' ? 'Зачисление' : 'Списание'} {amount(row.line.amountMinor)}</strong><p>{row.line.description || 'Назначение не указано'}{row.line.reference && ` · № ${row.line.reference}`}</p></div>}
    {stale && <div className="bank-warning" role="status"><p>Сверка или данные журнала изменились после открытия формы. Сначала ознакомьтесь с текущими данными; введённый текст сохранён.</p><button type="button" className="button secondary" disabled={busy} onClick={() => { setBaseline(statement.version); setReviewedRevision(state.revision); setLedgerId(''); setLedgerVersion(0); setAcceptDifferences(false); }}>Принять текущую версию и выбрать заново</button></div>}
    {actionsUnavailable && <p className="bank-warning">Это действие недоступно при текущем состоянии выписки или правах доступа. Введённый текст сохранён в форме.</p>}
    {action === 'match' && <section><p>Сопоставление связывает одну строку выписки с одной действующей записью того же дома, фонда, направления и суммы.</p>
      <Field label="Найти запись журнала"><input value={query} disabled={busy} onChange={event => setQuery(event.target.value)} placeholder="Название, дата или идентификатор"/></Field>
      <Field label="Запись журнала *"><select required value={ledgerId} disabled={busy || stale} onChange={event => { const entry = choices.find(item => item.id === event.target.value); setLedgerId(entry?.id || ''); setLedgerVersion(entry?.version ?? 1); }}><option value="">Выберите запись</option>{matches.slice(0, 100).map(entry => <option key={entry.id} value={entry.id}>{date(entry.date)} · {entry.title} · {entry.id}</option>)}{chosen && !matches.slice(0, 100).some(entry => entry.id === chosen.id) && <option value={chosen.id}>{date(chosen.date)} · {chosen.title}</option>}</select></Field>
      {matches.length > 100 && <p className="muted">Первые 100 совпадений. Уточните поиск.</p>}{!choices.length && <p className="bank-note">Свободных записей с такой суммой и направлением нет.</p>}
      {chosen && <div className="bank-note"><div><p>{date(chosen.date)} · {chosen.title} · {amount(Math.round(chosen.amount * 100))}</p><p>Источник: {chosen.source}</p><a className="text-button" href={formatRecordRoute(chosen.id, workspaceId, transport.membershipId)} target="_blank" rel="noreferrer">Открыть запись в новой вкладке</a>{chosen.date !== row?.line.bookingDate && <p>Даты различаются. Объясните причину сопоставления в основании.</p>}</div></div>}
    </section>}
    {action === 'create-entry' && <section><p className="bank-warning">Будет создана новая запись финансового журнала и сразу связана с этой строкой. Сумма войдёт в финансовые итоги дома.</p>
      <dl className="bank-details-grid"><div><dt>Объект</dt><dd>{state.entities.find(entity => entity.id === statement.entityId)?.name}</dd></div><div><dt>Дата и сумма</dt><dd>{date(row?.line.bookingDate)} · {amount(row?.line.amountMinor ?? null)}</dd></div></dl>
      <Field label="Название финансовой записи *"><input required maxLength={200} value={title} disabled={busy} onChange={event => setTitle(event.target.value)}/></Field>
      <Field label="Источник финансовой записи *"><textarea required maxLength={1000} value={source} disabled={busy} onChange={event => setSource(event.target.value)}/></Field>
      <p className="muted">Если операция оплачивает работу или закрывает обязательство, создайте её в финансовом реестре с нужным основанием, затем сопоставьте здесь.</p>
    </section>}
    {action === 'reset' && <p>Строка вернётся к выбору записи. Запись журнала останется в учёте; предыдущий результат строки сохранится в истории.</p>}
    {action === 'exception' && <p>Строка будет отмечена как объяснённое расхождение. Укажите причину и дальнейшие действия. Такой результат отдельно отражается при завершении сверки.</p>}
    {action === 'close' && <section><div className="bank-metrics"><div><span>Сопоставлено</span><b>{view.counts.matched}</b></div><div><span>Объяснено</span><b>{view.counts.exception}</b></div><div><span>Без подтверждения в журнале</span><b>{view.unmatchedLedger.length}</b></div></div>
      <p>Сохранится неизменяемый результат текущей проверки: строки, версии записей журнала, остатки и объяснения.</p>
      <p>Проверка остатков: {view.balanceStatus === 'unknown' ? 'не определена — начальный или конечный остаток не указан' : view.balanceStatus === 'matched' ? 'арифметически совпадают' : 'есть расхождение'}. Разница: {amount(view.totals.balanceDifferenceMinor)}.</p>
      {view.blockingReasons.length > 0 && <div className="bank-warning"><ul>{view.blockingReasons.map(reason => <li key={reason}>{reason}</li>)}</ul></div>}
      {view.hasDifferences && <label className="bank-checkbox"><input type="checkbox" checked={acceptDifferences} disabled={busy} required onChange={event => setAcceptDifferences(event.target.checked)}/><span>Я ознакомился с расхождениями и сохраняю результат с их явным указанием.</span></label>}
    </section>}
    {action === 'reopen' && <p>Сверка снова станет доступна для разбора. Ранее сохранённые результаты закрытия останутся в истории.</p>}
    {action === 'withdraw' && <p>Выписка перестанет участвовать в текущей сверке и освободит связи с журналом. Оригинал, строки, финансовые записи и вся история сохранятся.</p>}
    <Field label="Основание действия *"><textarea required minLength={3} maxLength={1000} value={reason} disabled={busy} onChange={event => setReason(event.target.value)} placeholder="Что проверено и почему выбран этот результат"/></Field>
    {(error || localError) && <p className="bank-error" role="alert">{error || localError}</p>}
    <div className="bank-actions"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>Отмена</button><button className="button primary" disabled={busy || stale || actionsUnavailable || !reason.trim() || action === 'match' && !ledgerId || action === 'close' && (!view.canClose || view.hasDifferences && !acceptDifferences)}>{busy ? 'Сохраняю…' : bankActionTitles[action]}</button></div>
  </form>;
}
