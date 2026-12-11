'use client';

import { useState } from 'react';
import { BookOpen, ClipboardCheck, ShieldCheck } from 'lucide-react';
import type { Mutation, WorkspaceMeta, WorkspaceState } from '@/lib/contracts';
import type { QualityAccess } from '@/lib/quality';
import QualityPanel from './QualityPanel';
import DataFreshnessPanel from './DataFreshnessPanel';
import SourceReviewPanel from './SourceReviewPanel';
import './data-freshness.css';

export default function DataQualityHub({ state, meta, initialRecordId, onSelect, onOpenRecord, onOpenDocument, onSubmit, onPlanWork, canPlanWork, canInspect, busy, error, overlayActive = true }: {
  state: WorkspaceState; meta: WorkspaceMeta; initialRecordId?: string;
  onSelect: (id: string) => void; onOpenRecord: (id: string) => void; onOpenDocument: (id: string) => void;
  onSubmit: (mutation: Mutation) => Promise<boolean>; onPlanWork?: (id: string) => void;
  canPlanWork?: (id: string) => boolean; canInspect?: QualityAccess; busy?: boolean; error?: string; overlayActive?: boolean;
}) {
  const [tab, setTab] = useState<'quality' | 'freshness' | 'sources'>(initialRecordId ? 'freshness' : 'quality');
  return <div className="data-quality-hub">
    <div className="dq-tabs" role="group" aria-label="Контроль данных">
      <button className={tab === 'quality' ? 'active' : ''} aria-pressed={tab === 'quality'} onClick={() => setTab('quality')}><ShieldCheck size={18}/>Замечания</button>
      <button className={tab === 'freshness' ? 'active' : ''} aria-pressed={tab === 'freshness'} onClick={() => setTab('freshness')}><ClipboardCheck size={18}/>Актуальность паспортов</button>
      <button className={tab === 'sources' ? 'active' : ''} aria-pressed={tab === 'sources'} onClick={() => setTab('sources')}><BookOpen size={18}/>Источники и правила</button>
    </div>
    {tab === 'quality' && <QualityPanel state={state} onSelect={onSelect} onPlanWork={onPlanWork} canPlanWork={canPlanWork} canInspect={canInspect}/>}
    {tab === 'freshness' && <DataFreshnessPanel state={state} meta={meta} initialRecordId={initialRecordId} onOpenEntity={onSelect} onOpenRecord={onOpenRecord} onOpenDocument={onOpenDocument} onSubmit={onSubmit} busy={busy} error={error} overlayActive={overlayActive}/>}
    {tab === 'sources' && <SourceReviewPanel state={state} onOpenRecord={onOpenRecord}/>}
  </div>;
}
