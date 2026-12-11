import type { SyntheticMapResponse } from './caspian-map.ts';
import type { WorkspaceFetchObserver } from './workspace-context.ts';

export type SyntheticMapSyncStatus =
  | { phase: 'loading' | 'syncing' | 'denied' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; data: SyntheticMapResponse };

export type SyntheticMapTransport = {
  fetch: (path: string, init: RequestInit, observer: WorkspaceFetchObserver) => Promise<Response>;
};

const backoff = [300, 800, 1600];
const unavailable = 'Не удалось загрузить учебный слой. Повторите загрузку.';

export function isSyntheticMapId(id: string | null | undefined): boolean {
  return typeof id === 'string' && id.startsWith('synthetic:caspian-v028:');
}

function isSyntheticResponse(body: unknown): body is SyntheticMapResponse {
  if (!body || typeof body !== 'object') return false;
  const { schemaVersion, revision, features } = body as Partial<SyntheticMapResponse>;
  return schemaVersion === 1 && typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 &&
    Array.isArray(features) && features.length <= 256 && features.every(feature => feature != null &&
      typeof feature.entityId === 'string' && feature.id === 'synthetic:caspian-v028:' + feature.entityId &&
      Array.isArray(feature.links) && Array.isArray(feature.center) && Array.isArray(feature.bounds));
}

export function waitForSyntheticMap(delay: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || delay <= 0) return Promise.resolve();
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, delay);
    signal.addEventListener('abort', finish, { once: true });
  });
}

interface Options {
  revision: number;
  transport: SyntheticMapTransport;
  signal: AbortSignal;
  current: () => boolean;
  onStatus: (status: SyntheticMapSyncStatus) => void;
  beforeAttempt: () => Promise<void>;
  refreshWorkspace?: (mapRevision: number, read: (path: string) => Promise<Response | null>) => Promise<void>;
  wait?: typeof waitForSyntheticMap;
}

/** Scope and revision are checked for each publish. A mismatched payload is only a refresh hint. */
export async function syncSyntheticMap(options: Options): Promise<void> {
  const { revision, signal, transport, onStatus, beforeAttempt, refreshWorkspace, wait = waitForSyntheticMap } = options;
  const current = () => !signal.aborted && options.current();
  let denied = false, refreshedWorkspace = false, mismatch = false;
  const onHeaders = (response: Response) => {
    if (!current() || denied || ![401, 403, 404].includes(response.status)) return;
    denied = true;
    onStatus({ phase: 'denied' });
  };
  const observer: WorkspaceFetchObserver = { current, onHeaders, onErrorBody: () => {} };
  const read = async (path: string): Promise<Response | null> => {
    if (!current() || denied) return null;
    const response = await transport.fetch(path, { cache: 'no-store', signal }, observer);
    // Test/custom transports need not call the observer themselves.
    onHeaders(response);
    return current() && !denied ? response : null;
  };
  for (let attempt = 0; attempt <= backoff.length; attempt++) {
    if (attempt) await wait(backoff[attempt - 1], signal);
    if (!current() || denied) return;
    await beforeAttempt();
    if (!current() || denied) return;
    try {
      const response = await read('/api/city/synthetic');
      if (!response) return;
      if (response.ok) {
        const body: unknown = await response.json();
        if (!current()) return;
        if (!isSyntheticResponse(body)) {
          onStatus({ phase: 'error', message: 'Формат учебного слоя не поддерживается. Повторите загрузку.' });
          return;
        }
        if (body.revision === revision) {
          onStatus({ phase: 'ready', data: body });
          return;
        }
        mismatch = true;
        onStatus({ phase: 'syncing' });
        if (!refreshedWorkspace && body.revision > revision && refreshWorkspace) {
          refreshedWorkspace = true;
          await refreshWorkspace(body.revision, read);
        }
      } else if (response.status < 500 && ![408, 409, 425, 429].includes(response.status)) {
        onStatus({ phase: 'error', message: unavailable });
        return;
      }
    } catch {
      // A temporarily unavailable or interrupted read can be retried within the same scope only.
    }
  }
  if (current() && !denied) onStatus({ phase: 'error', message: mismatch
    ? 'Карта и рабочее пространство пока не согласованы. Повторите загрузку.' : unavailable });
}
