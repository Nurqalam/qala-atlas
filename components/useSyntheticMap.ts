'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { WorkspaceResponse } from '@/lib/contracts';
import { syncSyntheticMap, waitForSyntheticMap, type SyntheticMapSyncStatus, type SyntheticMapTransport } from '@/lib/synthetic-map-sync';

const loading: SyntheticMapSyncStatus = { phase: 'loading' };
const denied: SyntheticMapSyncStatus = { phase: 'denied' };
const mapInterval = 350;
const workspaceInterval = 5000;
const readTimeout = 15_000;

interface Options {
  scope: string;
  workspaceId: string;
  membershipId?: string | null;
  revision: number;
  transport: SyntheticMapTransport;
  isContextCurrent?: () => boolean;
  onWorkspaceSync: (response: WorkspaceResponse) => boolean | void;
}

export function useSyntheticMap({scope, workspaceId, membershipId, revision, transport, isContextCurrent, onWorkspaceSync}: Options) {
  const lease = useMemo(() => ({scope, workspaceId, membershipId, transport, isContextCurrent}), [scope, workspaceId, membershipId, transport, isContextCurrent]);
  const currentRequest = useRef({lease, revision});
  const syncWorkspace = useRef(onWorkspaceSync);
  useLayoutEffect(() => { currentRequest.current = {lease, revision}; syncWorkspace.current = onWorkspaceSync; }, [lease, revision, onWorkspaceSync]);
  const deniedLease = useRef<typeof lease | null>(null);
  const mapRead = useRef({lease, at: Number.NEGATIVE_INFINITY});
  const workspaceRead = useRef({lease, at: Number.NEGATIVE_INFINITY});
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{lease: typeof lease; revision: number; status: SyntheticMapSyncStatus} | null>(null);

  useEffect(() => {
    if (deniedLease.current === lease || isContextCurrent?.() === false) return;
    const controller = new AbortController();
    const {signal} = controller;
    const current = () => !signal.aborted && currentRequest.current.lease === lease && currentRequest.current.revision === revision && isContextCurrent?.() !== false;
    const publish = (status: SyntheticMapSyncStatus) => {
      if (!current()) return;
      if (status.phase === 'denied') deniedLease.current = lease;
      setResult({lease, revision, status});
    };
    const timeout = setTimeout(() => {
      if (deniedLease.current === lease) return;
      publish({phase:'error', message:'Учебный слой долго не отвечает. Повторите загрузку.'});
      controller.abort();
    }, readTimeout);
    void syncSyntheticMap({revision, transport, signal, current, onStatus: publish,
      beforeAttempt: async () => {
        const recent = mapRead.current;
        if (recent.lease === lease) await waitForSyntheticMap(mapInterval - (Date.now() - recent.at), signal);
        if (current()) mapRead.current = {lease, at: Date.now()};
      },
      refreshWorkspace: async (mapRevision, read) => {
        const recent = workspaceRead.current;
        if (recent.lease === lease && Date.now() - recent.at < workspaceInterval) return;
        workspaceRead.current = {lease, at: Date.now()};
        const response = await read('/api/workspace');
        if (!response?.ok) return;
        const latest = await response.json() as WorkspaceResponse;
        if (current() && latest?.meta?.workspaceId === workspaceId && (latest.meta.membershipId || '') === (membershipId || '') &&
          Number.isSafeInteger(latest.state?.revision) && latest.state.revision >= mapRevision) syncWorkspace.current(latest);
      },
    }).finally(() => clearTimeout(timeout));
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [lease, revision, retry, transport, workspaceId, membershipId, isContextCurrent]);

  const status = isContextCurrent?.() === false ? denied : result?.lease === lease &&
    (result.revision === revision || result.status.phase === 'denied') ? result.status : loading;
  return {status, retry: () => {
    if (status.phase !== 'error' || isContextCurrent?.() === false) return;
    setResult({lease, revision, status: loading});
    setRetry(value => value + 1);
  }};
}
