'use client';

import { useEffect, useMemo, useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { EngineeringReportContent } from './EngineeringReportView';
import { Field, Modal } from './ui-helpers';
import { useWorkspaceTransport } from './WorkspaceContext';
import { engineeringReportRootChoices, type EngineeringReport } from '@/lib/engineering-report';
import { getAktauCalendarDate } from '@/lib/house-attention';
import type { WorkspaceMeta, WorkspaceState } from '@/lib/contracts';
import './engineering-report.css';

interface EngineeringReportPanelProps {
  state: WorkspaceState;
  meta: WorkspaceMeta;
  initialRootIds: string[];
  organizationRootIds?: string[];
  isContextCurrent: () => boolean;
  onOpenRecord: (id: string) => void;
  onClose: () => void;
  active?: boolean;
  contextBack?: {label:string;onClick:()=>void};
}

export default function EngineeringReportPanel({ state, meta, initialRootIds, organizationRootIds, isContextCurrent, onOpenRecord, onClose, active, contextBack }: EngineeringReportPanelProps) {
  const transport = useWorkspaceTransport();
  const rootChoices = useMemo(() => engineeringReportRootChoices(state, meta)
    .filter(entity => !organizationRootIds || organizationRootIds.includes(entity.id))
    .sort((a, b) => a.name.localeCompare(b.name, 'ru')), [meta, organizationRootIds, state]);
  const [selected, setSelected] = useState(initialRootIds);
  const [to, setTo] = useState(() => getAktauCalendarDate());
  const [from, setFrom] = useState(() => getAktauCalendarDate().slice(0, 7) + '-01');
  const [loaded, setLoaded] = useState<{ key: string; result?: EngineeringReport; error?: string } | null>(null);
  const rootIds = selected.filter(id => rootChoices.some(root => root.id === id));
  const dateValid = Boolean(from && to && from <= to);
  const rootsForQuery = rootIds.length || !organizationRootIds ? rootIds : rootChoices.map(root => root.id);
  const buildUrl = (format: 'json' | 'csv') => {
    const params = new URLSearchParams({ view: 'engineering', from, to, format });
    for (const id of rootsForQuery) params.append('rootId', id);
    return '/api/reports?' + params;
  };
  const request = dateValid && rootChoices.length ? buildUrl('json') : '';
  const key = state.revision + ':' + request;
  useEffect(() => {
    if (!request) return;
    const cancel = new AbortController();
    const current = () => !cancel.signal.aborted && isContextCurrent();
    void transport.fetch(request, { signal: cancel.signal, cache: 'no-store' }).then(async response => {
      const body = await response.json() as EngineeringReport & { error?: string };
      if (!current()) return;
      if (response.ok) setLoaded({ key, result: body });
      else setLoaded({ key, error: body.error || 'Не удалось сформировать отчёт.' });
    }).catch(() => { if (current()) setLoaded({ key, error: 'Не удалось получить отчёт. Проверьте соединение.' }); });
    return () => cancel.abort();
  }, [isContextCurrent, key, request, transport]);
  const data = loaded?.key === key ? loaded : null;
  const report = data?.result;
  return <Modal title="Инженерный отчёт" onClose={onClose} size="large" active={active} contextBack={contextBack}>
    <div className="engineering-report">
      <div className="engineering-report-filters">
        {rootChoices.length > 0 && <Field label="Объекты" hint={organizationRootIds ? 'Без выбора — все объекты организации.' : 'Без выбора — все доступные объекты.'}>
          <select multiple size={Math.min(6, rootChoices.length)} value={rootIds} onChange={event => setSelected(Array.from(event.currentTarget.selectedOptions).map(option => option.value))}>
            {rootChoices.map(entity => <option key={entity.id} value={entity.id}>{entity.name}</option>)}
          </select>
        </Field>}
        <Field label="Период с"><input value={from} type="date" max={to} onChange={event => setFrom(event.currentTarget.value)}/></Field>
        <Field label="Период по"><input value={to} type="date" min={from} onChange={event => setTo(event.currentTarget.value)}/></Field>
        <div className="engineering-report-actions">
          {rootIds.length > 0 && <button className="button secondary" onClick={() => setSelected([])}>Все доступные объекты</button>}
          {report && <><a className="button secondary" href={transport.url(buildUrl('csv'))} download><Download size={16}/>CSV</a>
            <a className="button secondary" href={transport.url(buildUrl('json'))} download><Download size={16}/>JSON</a>
            <button className="button secondary" onClick={() => { if (isContextCurrent()) window.print(); }}><Printer size={16}/>Печать / сохранить PDF</button></>}
        </div>
      </div>
      {!rootChoices.length && <p>Для отчёта нужны доступные рабочие объекты.</p>}
      {!dateValid && <p role="alert">Укажите начало и окончание периода.</p>}
      {request && !data && <p role="status">Формируем отчёт…</p>}
      {data?.error && <p role="alert">{data.error}</p>}
      {report && <EngineeringReportContent report={report} onOpenRecord={onOpenRecord}/>}
    </div>
  </Modal>;
}
