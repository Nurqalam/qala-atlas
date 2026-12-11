'use client';

import type { financialSummary } from '@/lib/domain';
import { date, money } from './ui-helpers';

/** The presence of a cash record is checked separately for each fund. */
export function HouseFundSummary({ summary }: { summary: ReturnType<typeof financialSummary> }) {
  return <section className="house-fund-summary" aria-label="Итог внесённых финансовых операций">
    <h4 className="subheading">Остатки по внесённым операциям</h4>
    <div className="mini-finance">{(['current', 'savings'] as const).map(id => {
      const fund = summary.funds[id];
      return <div key={id}>
        <span>{id === 'current' ? 'Текущий счёт' : 'Накопительный счёт'}</span>
        <small>{id === 'current' ? 'Содержание и обслуживание' : 'Накопления на капитальный ремонт'}</small>
        <strong>{fund.hasCashEntries ? money(fund.balance) : '—'}</strong>
        <small>{fund.cashAsOf ? 'Операции по ' + date(fund.cashAsOf) : 'Денежные записи не внесены'}</small>
        {fund.hasCashEntries && !fund.hasOpening && <small>Входящий остаток не указан</small>}
      </div>;
    })}</div>
    <div className="finance-obligation"><span>Зарегистрированные обязательства</span><b>{summary.hasCommitments ? money(summary.commitments) : '—'}</b></div>
    {summary.commitmentsAsOf && <p className="muted small-text">Обязательства по {date(summary.commitmentsAsOf)}. Их запись не означает оплату.</p>}
    <details className="muted small-text"><summary>Расчёт и сверка</summary><p>Учтены внесённые операции. Остатки и полнота учёта сверяются с выписками по каждому счёту дома.</p></details>
  </section>;
}
