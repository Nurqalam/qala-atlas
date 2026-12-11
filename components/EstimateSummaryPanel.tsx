'use client';

import { ClipboardList, TriangleAlert } from 'lucide-react';
import type { WorkspaceState } from '@/lib/contracts';
import { getEstimateSummary } from '@/lib/estimate-summary';
import { date } from './ui-helpers';
import './estimate-summary.css';

export default function EstimateSummaryPanel({ state, estimateId, onOpenRecord }: { state: WorkspaceState; estimateId: string; onOpenRecord?: (id: string) => void }) {
  const summary = getEstimateSummary(state, estimateId);
  if (!summary) return null;
  const precise = (value: number) => value.toLocaleString('ru-RU', { maximumSignificantDigits: 21, ...(value !== 0 && Math.abs(value) < 0.000001 ? { notation: 'scientific' as const } : {}) });
  const amount = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + (summary.currency ? ' ' + summary.currency : '');
  const price = (value: number) => precise(value) + (summary.currency ? ' ' + summary.currency : '');
  return <section className="estimate-summary" aria-label="Проверка итогов сметы">
    <header><ClipboardList size={21}/><div><span>Проверка сметы</span>{onOpenRecord ? <button onClick={() => onOpenRecord(estimateId)}>{summary.title}</button> : <h4>{summary.title}</h4>}</div><small>{summary.lineCount} позиций</small></header>
    <div className="estimate-summary-totals"><div><span>По строкам документа</span><strong>{summary.recordedTotal === null ? '—' : amount(summary.recordedTotal)}</strong></div><div><span>Итог документа</span><strong>{summary.documentTotal === null ? '—' : amount(summary.documentTotal)}</strong></div><div className={summary.difference !== null && summary.difference !== 0 ? 'has-difference' : ''}><span>Расхождение</span><strong>{summary.difference === null ? '—' : amount(summary.difference)}</strong></div></div>
    <div className="estimate-summary-meta"><span>Суммы заполнены: {summary.recordedLines} из {summary.lineCount}</span><span>Валюта: {summary.currency || 'не указана'}</span>{summary.archivedLineCount > 0 && <span>В архиве: {summary.archivedLineCount}</span>}{summary.period.from && <span>Период: {date(summary.period.from)}{summary.period.to ? ' — ' + date(summary.period.to) : ''}</span>}</div>
    {summary.issues.length > 0 && <details className="estimate-summary-issues"><summary><TriangleAlert size={16}/>Проверить сведения · {summary.issues.length}</summary><ul>{summary.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul></details>}
    {summary.lines.length > 0 && <details className="estimate-summary-calculation"><summary>Расчёт позиций</summary><p>База: количество × цена. Налоги и коэффициенты учитываются по условиям документа.</p><div className="estimate-summary-table"><table><thead><tr><th>Позиция</th><th>Количество</th><th>Цена</th><th>База</th><th>По документу</th></tr></thead><tbody>{summary.lines.map(line => <tr key={line.id}><td>{onOpenRecord ? <button onClick={() => onOpenRecord(line.id)}>{line.name}</button> : line.name}{line.taxTreatment && <small>{line.taxTreatment}</small>}{line.issues.length > 0 && <small>{line.issues.join('; ')}</small>}</td><td>{line.quantity === null ? '—' : precise(line.quantity)} {line.unit}</td><td>{line.unitPrice === null ? '—' : price(line.unitPrice)}</td><td>{line.baseTotal === null ? '—' : amount(line.baseTotal)}</td><td>{line.recordedTotal === null ? '—' : amount(line.recordedTotal)}</td></tr>)}</tbody></table></div><div className="estimate-summary-base"><span>База по всем позициям</span><strong>{summary.calculatedBaseTotal === null ? '—' : amount(summary.calculatedBaseTotal)}</strong></div></details>}
  </section>;
}
