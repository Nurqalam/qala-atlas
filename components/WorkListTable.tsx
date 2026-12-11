'use client';

import { ChevronRight } from 'lucide-react';
import { workStatusLabels, type WorkListStage } from '@/lib/work-list';
import { date } from './ui-helpers';
import './work-list-table.css';

export type WorkListRow = {
  id: string;
  title: string;
  object: string;
  subtitle?: string;
  stage: WorkListStage;
  executor: string;
  deadline: string | null;
  deadlineLabel?: string;
  urgency?: 'overdue' | 'today';
  action: string;
  highPriority?: boolean;
};

export default function WorkListTable({ rows, label, onOpenWork, busy }: {
  rows: readonly WorkListRow[];
  label: string;
  onOpenWork: (id: string) => void;
  busy?: boolean;
}) {
  return <div className="work-table-frame">
    <table className="work-table" role="table" aria-label={label}>
      <thead role="rowgroup">
        <tr role="row">
          <th className="work-table-title" role="columnheader" scope="col">Работа</th>
          <th className="work-table-status" role="columnheader" scope="col">Статус</th>
          <th className="work-table-object" role="columnheader" scope="col">Объект</th>
          <th className="work-table-executor" role="columnheader" scope="col">Исполнитель</th>
          <th className="work-table-deadline" role="columnheader" scope="col">Срок</th>
          <th className="work-table-next" role="columnheader" scope="col">Действие</th>
        </tr>
      </thead>
      <tbody role="rowgroup">
        {rows.map(row => <tr key={row.id} role="row">
          <td className="work-table-title" role="cell">
            <button type="button" className="work-table-link" disabled={busy} onClick={() => onOpenWork(row.id)}>{row.title}</button>
            {row.subtitle && <small>{row.subtitle}</small>}
          </td>
          <td className="work-table-status" role="cell">
            <span className={'work-table-stage stage-' + row.stage}>{workStatusLabels[row.stage]}</span>
            {row.highPriority && <small className="work-table-priority">Высокий приоритет</small>}
          </td>
          <td className="work-table-object" role="cell">
            <span className="work-table-mobile-label" aria-hidden="true">Объект</span>
            {row.object}
          </td>
          <td className="work-table-executor" role="cell">
            <span className="work-table-mobile-label" aria-hidden="true">Исполнитель</span>
            {row.executor}
          </td>
          <td className={'work-table-deadline' + (row.urgency ? ' is-' + row.urgency : '')} role="cell">
            <span className="work-table-mobile-label" aria-hidden="true">Срок</span>
            {row.deadline ? <time dateTime={row.deadline}>{date(row.deadline)}</time> : <span aria-label="Срок не указан">—</span>}
            {(row.urgency || row.deadlineLabel) && <small>
              {[row.deadlineLabel, row.urgency === 'overdue' ? 'Просрочено' : row.urgency === 'today' ? 'Сегодня' : null].filter(Boolean).join(' · ')}
            </small>}
          </td>
          <td className="work-table-next" role="cell">
            <button type="button" className="work-table-action" disabled={busy} aria-label={row.action + ': ' + row.title} onClick={() => onOpenWork(row.id)}>
              {row.action}<ChevronRight size={15} aria-hidden="true"/>
            </button>
          </td>
        </tr>)}
      </tbody>
    </table>
  </div>;
}
