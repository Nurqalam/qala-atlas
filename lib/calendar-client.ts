import type { WorkspaceResponse } from './contracts.ts';
import { readWorkspaceErrorBody, type WorkspaceErrorBody, type WorkspaceFetchObserver } from './workspace-context.ts';

export interface CalendarWireResponse { workspace: WorkspaceResponse }
export class CalendarClientError extends Error {
  status: number; code?: string;
  constructor(message: string, status: number, code?: string) { super(message); this.name = 'CalendarClientError'; this.status = status; this.code = code; }
}
export interface CalendarRequestOptions {
  transport: { fetch: (path: string, init?: RequestInit, observer?: WorkspaceFetchObserver) => Promise<Response> };
  current: () => boolean;
  onWorkspace: (workspace: WorkspaceResponse) => boolean | void;
  onScopeDenied?: (error: CalendarClientError) => void | (() => boolean);
}

function calendarObservation(options: Pick<CalendarRequestOptions, 'current' | 'onScopeDenied'>) {
  let denied: CalendarClientError | null = null, followup: (() => boolean) | undefined;
  let parsed = false, body: WorkspaceErrorBody | null = null;
  const headers = (response: Response) => {
    if (!denied && [403, 404].includes(response.status) && options.current()) {
      denied = new CalendarClientError('Источник календаря больше недоступен. Обновите доступные сведения.', response.status);
      const guard = options.onScopeDenied?.(denied);
      followup = typeof guard === 'function' ? guard : options.current;
    }
    return followup;
  };
  const observer: WorkspaceFetchObserver = { current: options.current, onHeaders: headers, onErrorBody: value => { parsed = true; body = value; } };
  return { observer, headers, denialCurrent: () => !!denied && !!followup?.(), parsed: () => parsed, body: () => body, denied: () => denied };
}

/** Every stage uses the callback's captured context generation, including A→B→A. */
export async function requestCalendar<T extends CalendarWireResponse>(options: CalendarRequestOptions, path: string, init?: RequestInit): Promise<T | null> {
  if (!options.current()) return null;
  const observation = calendarObservation(options);
  const response = await options.transport.fetch(path, init, observation.observer);
  if (!options.current() && !observation.denialCurrent()) return null;
  if ([403, 404].includes(response.status)) {
    observation.headers(response); // Response-shaped mock transports can omit the observer.
    const body = observation.parsed() ? observation.body() : await readWorkspaceErrorBody(response);
    if (!options.current() && !observation.denialCurrent()) return null;
    throw new CalendarClientError(body?.error || observation.denied()?.message || 'Источник календаря недоступен.', response.status, body?.code);
  }
  const payload = (observation.parsed() ? observation.body() : await response.json().catch(() => null)) as (T & { error?: string; code?: string }) | null;
  if (!options.current()) return null;
  if (!response.ok) {
    const error = new CalendarClientError(payload?.error || 'Не удалось получить календарь. Повторите запрос.', response.status, payload?.code);
    throw error;
  }
  if (!payload?.workspace?.state || !payload.workspace.meta) throw new Error('Сервер вернул неполные сведения календаря.');
  if (options.onWorkspace(payload.workspace) === false || !options.current()) return null;
  return payload;
}

/** Native links cannot cancel a late download; this guarded path can. */
export async function downloadCalendar(options: Omit<CalendarRequestOptions, 'onWorkspace'> & {
  revision: () => number;
  save: (blob: Blob, filename: string) => void;
}, path: string, format: 'json' | 'csv', signal?: AbortSignal): Promise<boolean> {
  if (!options.current()) return false;
  const observation = calendarObservation(options);
  const response = await options.transport.fetch(path, { cache: 'no-store', signal }, observation.observer);
  if (!options.current() && !observation.denialCurrent()) return false;
  if (!response.ok) {
    observation.headers(response);
    const body = observation.parsed() ? observation.body() : await readWorkspaceErrorBody(response);
    if (!options.current() && !observation.denialCurrent()) return false;
    const error = new CalendarClientError(body?.error || 'Выгрузка недоступна.', response.status, body?.code);
    throw error;
  }
  const header = response.headers.get('X-Qala-Revision'), revision = header === null ? NaN : Number(header);
  if (!Number.isSafeInteger(revision) || revision < 0 || revision < options.revision()) throw new Error('Сведения изменились. Обновите календарь и повторите выгрузку.');
  const blob = await response.blob();
  if (!options.current()) return false;
  if (revision < options.revision()) throw new Error('Сведения изменились. Повторите выгрузку актуального календаря.');
  options.save(blob, 'qala-calendar-r' + revision + '.' + format);
  return true;
}

export function saveCalendarDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = filename;
  document.body.appendChild(anchor); anchor.click(); anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}
