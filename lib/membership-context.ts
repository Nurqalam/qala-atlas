import { ApiError } from './api-error.ts';

/** A selector is request-local, so links, iframes and independent tabs use the same policy as fetch. */
export function requestContextSelectors(request?: Request): { workspaceId: string | null; membershipId: string | null } {
  const params = request ? new URL(request.url).searchParams : new URLSearchParams();
  const read = (query: string, header: string): string | null => {
    const values = params.getAll(query);
    const supplied = request?.headers.get(header) ?? null;
    if (values.length > 1 || (values.length && supplied !== null && values[0] !== supplied)) {
      throw new ApiError(422, 'CONTEXT_CONFLICT', 'Параметры выбранного рабочего контекста не совпадают. Откройте ссылку заново.');
    }
    const value = supplied ?? values[0] ?? null;
    if (value !== null && (value.length < 1 || value.length > 100 || /[\s,\u0000-\u001f\u007f]/u.test(value))) {
      throw new ApiError(422, 'CONTEXT_SELECTOR', 'Некорректный выбранный рабочий контекст.');
    }
    return value;
  };
  return { workspaceId: read('workspaceId', 'x-qala-workspace'), membershipId: read('membershipId', 'x-qala-membership-id') };
}
