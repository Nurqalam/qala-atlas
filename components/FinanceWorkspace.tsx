'use client';

import { useState, type ReactNode } from 'react';
import { Landmark, Wallet } from 'lucide-react';
import type { Mutation, WorkspaceMeta, WorkspaceResponse, WorkspaceState } from '@/lib/contracts';
import BankReconciliationPanel from './BankReconciliationPanel';
import './bank-reconciliation.css';

export default function FinanceWorkspace({ children, initialRecordId, ...props }: {
  children: ReactNode; initialRecordId?: string; state: WorkspaceState; meta: WorkspaceMeta;
  onSubmit: (mutation: Mutation) => Promise<boolean>; onCommitted: (response: WorkspaceResponse) => void;
  onOpenRecord: (id: string) => void; onOpenDocument: (id: string) => void; busy?: boolean; error?: string; overlayActive?: boolean;
}) {
  const [tab, setTab] = useState<'overview' | 'bank'>(initialRecordId ? 'bank' : 'overview');
  return <div className="finance-workspace"><div className="bank-tabs" role="group" aria-label="Финансы"><button type="button" className={tab === 'overview' ? 'active' : ''} aria-pressed={tab === 'overview'} onClick={() => setTab('overview')}><Wallet size={18}/>Счета и операции</button><button type="button" className={tab === 'bank' ? 'active' : ''} aria-pressed={tab === 'bank'} onClick={() => setTab('bank')}><Landmark size={18}/>Выписки и сверка</button></div>{tab === 'overview' ? children : <BankReconciliationPanel {...props} initialRecordId={initialRecordId}/>}</div>;
}
