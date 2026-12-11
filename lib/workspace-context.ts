/** A representation is selected by the link/tab, never by a shared account cookie. */
export interface WorkspaceContextSelection { workspaceId?: string; membershipId?: string | null }
export const validMembershipId = (value: string) => /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(value);

export function workspaceContextKey(context: WorkspaceContextSelection): string {
  return JSON.stringify([context.workspaceId || '', context.membershipId || '']);
}

/** Explicit query selectors also work for native downloads, images and PDF readers. */
export function workspaceApiUrl(path: string, context: WorkspaceContextSelection): string {
  const url = new URL(path, 'http://qala.local');
  if (url.searchParams.getAll('workspaceId').length > 1 || (context.workspaceId && url.searchParams.has('workspaceId') && url.searchParams.get('workspaceId') !== context.workspaceId)) {
    throw new Error('Ссылка относится к другому рабочему пространству. Откройте её в отдельной вкладке.');
  }
  if (url.searchParams.getAll('membershipId').length > 1 || (context.membershipId && url.searchParams.has('membershipId') && url.searchParams.get('membershipId') !== context.membershipId)) {
    throw new Error('Ссылка относится к другому представительству. Откройте её в отдельной вкладке.');
  }
  if (context.workspaceId) url.searchParams.set('workspaceId', context.workspaceId);
  if (context.membershipId) url.searchParams.set('membershipId', context.membershipId);
  return url.pathname + url.search + url.hash;
}

export function workspaceContextHeaders(context: WorkspaceContextSelection): Record<string, string> {
  return { ...(context.workspaceId ? { 'X-Qala-Workspace': context.workspaceId } : {}),
    ...(context.membershipId ? { 'X-Qala-Membership-Id': context.membershipId } : {}) };
}

/** Capture once. An in-flight upload cannot inherit a later tab selection. */
export const isWorkspaceContextDenial = (code: unknown) => typeof code === 'string' && ['MEMBERSHIP_ACCESS', 'WORKSPACE_ACCESS', 'MEMBERSHIP_REQUIRED', 'CONTEXT_CONFLICT', 'CONTEXT_SELECTOR', 'AUTH_REQUIRED'].includes(code);

export interface WorkspaceErrorBody { code?: string; error?: string }
/** Narrow opt-in for a caller that must invalidate its own scope from headers. */
export interface WorkspaceFetchObserver {
  current: () => boolean;
  onHeaders: (response: Response) => void | (() => boolean);
  onErrorBody: (body: WorkspaceErrorBody | null) => void;
}
export const WORKSPACE_ERROR_BODY_TIMEOUT_MS = 1000;
const ERROR_BODY_BYTES = 65_536;

/** Read one bounded error body. Never tee it: cancelling one clone can await its unused sibling forever. */
export async function readWorkspaceErrorBody(response: Response, cancel?: () => void): Promise<WorkspaceErrorBody | null> {
  let timer: ReturnType<typeof setTimeout> | undefined, reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let expired = false;
  const read = async (): Promise<unknown> => {
    // Compatibility with response-shaped tests/callers; native Responses use the bounded byte reader.
    if (!response.body?.getReader) return response.json();
    reader = response.body.getReader();
    const decoder = new TextDecoder(); let text = '', bytes = 0;
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > ERROR_BODY_BYTES) throw new Error('Error body limit');
      text += decoder.decode(part.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  };
  try {
    const value = await Promise.race([read(), new Promise<null>(resolve => { timer = setTimeout(() => { expired = true; resolve(null); }, WORKSPACE_ERROR_BODY_TIMEOUT_MS); })]);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const body = value as Record<string, unknown>;
    return { ...(typeof body.code === 'string' ? { code: body.code } : {}), ...(typeof body.error === 'string' ? { error: body.error } : {}) };
  } catch { return null; }
  finally {
    if (timer !== undefined) clearTimeout(timer);
    // All read rejections are observed by Promise.race. Cancellation is not awaited:
    // even a hostile stream's cancel() promise must not keep a denied UI operation busy.
    if (expired) cancel?.();
    if (reader) void reader.cancel().catch(() => {});
  }
}

export function createWorkspaceTransport(selection: WorkspaceContextSelection, fetcher: typeof fetch = fetch, onDenied?: (message: string) => void) {
  const context = { workspaceId: selection.workspaceId, membershipId: selection.membershipId };
  return { ...context, url: (path: string) => workspaceApiUrl(path, context),
    fetch: async (path: string, init?: RequestInit, observer?: WorkspaceFetchObserver) => {
      // An observed response must survive its caller's early scope invalidation long
      // enough to recognize a complete membership denial. Other requests retain the old path.
      const controller = observer ? new AbortController() : undefined, external = init?.signal;
      const abort = () => controller?.abort();
      if (controller) { if (external?.aborted) controller.abort(); else external?.addEventListener('abort', abort, { once: true }); }
      let response: Response;
      try { response = await fetcher(workspaceApiUrl(path, context), controller ? { ...init, signal: controller.signal } : init); }
      catch (error) { external?.removeEventListener('abort', abort); throw error; }
      if (observer) {
        if (response.ok) return response;
        external?.removeEventListener('abort', abort);
        if (!observer.current() || external?.aborted) { abort(); return response; }
        // This happens before the first read or await of the denial body.
        const followup = observer.onHeaders(response);
        const current = typeof followup === 'function' ? followup : observer.current;
        const body = await readWorkspaceErrorBody(response, abort);
        if (current()) {
          observer.onErrorBody(body);
          if (onDenied && isWorkspaceContextDenial(body?.code)) onDenied(body?.error || 'Выберите действующее представительство.');
        }
        return response;
      }
      if (!response.ok && onDenied && !init?.signal?.aborted) {
        const body = await response.clone().json().catch(() => null) as { code?: string; error?: string } | null;
        if (isWorkspaceContextDenial(body?.code)) onDenied(body?.error || 'Выберите действующее представительство.');
      }
      return response;
    } };
}

/** Invalid explicit links retain a rejecting selector; they must never restore a saved choice. */
export function navigationMembershipId(hash: string): string {
  const query = hash.indexOf('?');
  if (query < 0) return '';
  const params = new URLSearchParams(hash.slice(query + 1));
  const value = params.get('membershipId');
  return value && params.getAll('membershipId').length === 1 && validMembershipId(value) ? value : params.has('membershipId') ? '!invalid-membership-selector' : '';
}

/** A representation-only address is incomplete: never open it under the previous workspace. */
export function navigationContextError(hash: string): string | null {
  if (!/^#(?:workspace\/|records(?:\?|$)|aktau\/)/u.test(hash)) return null;
  const query = hash.indexOf('?');
  const params = new URLSearchParams(query < 0 ? '' : hash.slice(query + 1));
  const workspaces = params.getAll('workspace');
  if (workspaces.length > 1 || (workspaces.length === 1 && !/^ws_[a-f0-9]{32}$/u.test(workspaces[0]))) {
    return 'В ссылке некорректно указано рабочее пространство. Выберите пространство и организацию заново.';
  }
  if (params.has('membershipId')) {
    if (navigationMembershipId(hash) === '!invalid-membership-selector') return 'В ссылке некорректно указано представительство. Выберите действующий доступ заново.';
    if (workspaces.length !== 1) return 'В ссылке представительства не указано рабочее пространство. Выберите пространство и организацию заново.';
  }
  return null;
}

export function rememberWorkspaceContext(storage: Pick<Storage, 'setItem'>, context: WorkspaceContextSelection): void {
  if (context.workspaceId) storage.setItem('qala-representation:' + context.workspaceId, context.membershipId || '');
}

export function restoreWorkspaceContext(storage: Pick<Storage, 'getItem'>, workspaceId: string): string {
  const value = storage.getItem('qala-representation:' + workspaceId) || '';
  return validMembershipId(value) ? value : '';
}
