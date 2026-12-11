'use client';
import { readWorkspaceView, workspaceViewHeaders } from '@/lib/workspace-view';
import { workspaceApiUrl } from '@/lib/workspace-context';

import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { WorkspaceResponse } from '@/lib/contracts';
import { acceptsWorkspaceRefresh } from '@/lib/workspace-refresh';

interface Options {
  workspaceId: string; membershipId?: string | null; revision: number; busy: boolean;
  projection: MutableRefObject<WorkspaceResponse | null>;
  generation: MutableRefObject<number>; mutationEpoch: MutableRefObject<number>;
  onResponse: (response: WorkspaceResponse) => boolean | void; onDenied: (message: string) => void;
}

/** Visible-tab polling is an in-app refresh channel, not email, push or proof of service. */
export function useWorkspaceLiveSync(options: Options) {
  const latest = useRef(options);
  const [status, setStatus] = useState<'current' | 'checking' | 'retrying'>('current');
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  useEffect(() => { latest.current = options; });
  useEffect(() => {
    if (!options.workspaceId) return;
    let stopped = false, pending = false, lastAttempt = 0;
    const controller = new AbortController();
    const snapshot = () => ({ workspaceId: latest.current.workspaceId, membershipId: latest.current.membershipId, revision: latest.current.revision,
      generation: latest.current.generation.current, mutationEpoch: latest.current.mutationEpoch.current, busy: latest.current.busy });
    async function refresh() {
      if (stopped || pending || document.visibilityState !== 'visible' || latest.current.busy || Date.now() - lastAttempt < 5000) return;
      const start = snapshot(), prior = latest.current.projection.current;
      if (start.workspaceId !== options.workspaceId || (start.membershipId || '') !== (options.membershipId || '')) return;
      pending = true; lastAttempt = Date.now(); setStatus('checking');
      try {
        const response = await fetch(workspaceApiUrl('/api/workspace', {workspaceId:start.workspaceId,membershipId:start.membershipId}), { headers: { 'X-Qala-Workspace': start.workspaceId, ...workspaceViewHeaders(prior) }, cache: 'no-store', signal: controller.signal });
        const body = await response.json() as {error?: string};
        if (stopped) return;
        const current = snapshot();
        if (!response.ok) {
          if ([401, 403, 404, 409].includes(response.status) && acceptsWorkspaceRefresh(start, current, current)) latest.current.onDenied(body?.error || 'Доступ к пространству изменился.');
          throw new Error('Обновление временно недоступно');
        }
        // A newer authorized result may have arrived even at the same revision.
        if (latest.current.projection.current !== prior) { setStatus('current'); return; }
        const data = readWorkspaceView(body,prior);
        if (acceptsWorkspaceRefresh(start, current, { workspaceId: data.meta?.workspaceId, membershipId: data.meta?.membershipId, revision: data.state?.revision })) {
          if (latest.current.onResponse(data) === false) return;
          setCheckedAt(new Date().toISOString());
        }
        setStatus('current');
      } catch {
        if (!stopped) setStatus('retrying');
      } finally { pending = false; }
    }
    const interval = window.setInterval(() => void refresh(), 30_000);
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus); document.addEventListener('visibilitychange', onFocus);
    return () => { stopped = true; controller.abort(); window.clearInterval(interval); window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', onFocus); };
  }, [options.workspaceId, options.membershipId]);
  return { status, checkedAt };
}
