import { readWorkspaceErrorBody, type WorkspaceErrorBody, type WorkspaceFetchObserver } from './workspace-context.ts';

export class CityClientError extends Error {
  status: number; code?: string; outcomeUnknown: boolean;
  constructor(message: string, status: number, code?: string) {
    super(message); this.name = 'CityClientError'; this.status = status; this.code = code;
    // A gateway/server failure (or timeout) cannot prove whether the command
    // committed. A durable command key must remain usable after that response.
    this.outcomeUnknown = status >= 500 || status === 408;
  }
}
export interface CityClientOptions {
  transport: { fetch: (path: string, init?: RequestInit, observer?: WorkspaceFetchObserver) => Promise<Response> };
  current: () => boolean;
  onScopeDenied: () => void | (() => boolean);
}
/** Early scope clearing must still allow the transport to recognize a global denial. */
export async function cityRequest<T>(options: CityClientOptions, path: string, init?: RequestInit): Promise<T | null> {
  if (!options.current()) return null;
  let denial = false, followup: (() => boolean) | undefined, parsed = false, errorBody: WorkspaceErrorBody | null = null;
  const headers = (response: Response) => {
    if (!denial && [403, 404].includes(response.status) && options.current()) {
      denial = true;
      const next = options.onScopeDenied(); followup = typeof next === 'function' ? next : options.current;
    }
    return followup;
  };
  const observer: WorkspaceFetchObserver = { current: options.current, onHeaders: headers, onErrorBody: body => { parsed = true; errorBody = body; } };
  const response = await options.transport.fetch(path, init, observer);
  const current = () => options.current() || (denial && !!followup?.());
  if (!current()) return null;
  if (!response.ok) {
    headers(response);
    const body = parsed ? errorBody : await readWorkspaceErrorBody(response);
    if (!current()) return null;
    throw new CityClientError(body?.error || 'Городские сведения недоступны. Повторите запрос.', response.status, body?.code);
  }
  const payload = await response.json() as T;
  return options.current() ? payload : null;
}

export async function cityDownload(options: CityClientOptions & { revision: () => number; save: (blob: Blob, filename: string) => void }, path: string, format: 'csv' | 'json', signal?: AbortSignal): Promise<boolean> {
  if (!options.current()) return false;
  let parsed = false, body: WorkspaceErrorBody | null = null, denied = false, followup: (() => boolean) | undefined;
  const headers = (response: Response) => { if (!denied && [403, 404].includes(response.status) && options.current()) { denied = true; const next = options.onScopeDenied(); followup = typeof next === 'function' ? next : options.current; } return followup; };
  const response = await options.transport.fetch(path, { cache: 'no-store', signal }, { current: options.current, onHeaders: headers, onErrorBody: value => { parsed = true; body = value; } });
  if (!options.current() && !(denied && followup?.())) return false;
  if (!response.ok) { headers(response); const error = parsed ? body : await readWorkspaceErrorBody(response); if (!options.current() && !(denied && followup?.())) return false; throw new CityClientError(error?.error || 'Выгрузка недоступна.', response.status, error?.code); }
  const header = response.headers.get('X-Qala-Revision'), revision = header === null ? NaN : Number(header);
  if (!Number.isSafeInteger(revision) || revision < options.revision()) throw new Error('Сведения изменились. Обновите список и повторите выгрузку.');
  const blob = await response.blob();
  if (!options.current()) return false;
  if (revision < options.revision()) throw new Error('Сведения изменились. Повторите выгрузку.');
  options.save(blob, 'qala-city-r' + revision + '.' + format); return true;
}
