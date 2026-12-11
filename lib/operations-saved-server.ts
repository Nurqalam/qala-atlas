import type { WorkspaceState } from './contracts';
import type { WorkspaceSession } from './membership-contracts';
import type { SqlDatabase } from './membership-store';
import type { OperationsSnapshot } from './operations-contracts';
import type { OperationsBriefsResponse, OperationsCommandResult, OperationsViewsResponse, StoredOperationsBrief } from './operations-saved-contracts';
import { getContext, ApiError } from './server-context';
import { database } from './repository';
import { consistentIncidentRead, incidentReadStamp } from './city-read-snapshot';
import { loadOperationsState } from './operations-server';
import { buildOperationsSnapshot } from './operations-query';
import { projectOperationsViews, savedId } from './operations-preferences';
import { briefListQuery, operationsBriefCsv, pageOperationsBriefs, projectOperationsBrief } from './operations-briefs';
import { boundedOperationsJson, loadSavedOperations, SAVED_OPERATIONS_LIMITS, type SavedOperations } from './operations-store';
import { createOperationsBriefSourceAccess, type OperationsBriefSourceAccess } from './operations-brief-sources';

export function savedOperationsParams(request: Request): URLSearchParams {
  const params = new URL(request.url).searchParams;
  const allowed = ['workspaceId', 'membershipId', 'id', 'houseId', 'organizationId', 'kind', 'responsibility', 'attention', 'from', 'to', 'search', 'q', 'cursor', 'limit', 'format', 'expectedRevision'];
  for (const key of params.keys()) if (!allowed.includes(key) || params.getAll(key).length !== 1 || (params.get(key)?.length ?? 0) > 700) throw new ApiError(422, 'OPERATIONS_SAVED_QUERY', 'Проверьте параметры сохранённых рабочих записей.');
  const expected = params.get('expectedRevision');
  if (expected !== null && (!/^\d+$/.test(expected) || !Number.isSafeInteger(Number(expected)))) throw new ApiError(422, 'OPERATIONS_REVISION', 'Проверьте ожидаемую ревизию.');
  const format = params.get('format');
  if (format !== null && !['json', 'csv'].includes(format)) throw new ApiError(422, 'OPERATIONS_EXPORT', 'Доступна выгрузка JSON или CSV.');
  return params;
}
export function savedSnapshot(state: WorkspaceState, session: WorkspaceSession, now: string, organizationId?: string): OperationsSnapshot {
  return buildOperationsSnapshot(state, session, now, { includeCompleted: true, organizationId });
}
export function savedOperationsResponse(value: OperationsViewsResponse | OperationsBriefsResponse): Response {
  return new Response(boundedOperationsJson(value), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Qala-Revision': String(value.revision) } });
}
export function viewsResponse(state: WorkspaceState, session: WorkspaceSession, saved: SavedOperations, now: string, params: URLSearchParams, result?: OperationsCommandResult): OperationsViewsResponse {
  // An owner's explicit organization filters retain their own semantics even
  // when the cabinet currently displays a different administrative selection.
  const items = saved.views.flatMap(view => {
    let snapshot: OperationsSnapshot;
    try { snapshot = savedSnapshot(state, session, now, view.filters.organizationId); }
    catch (error) { if (!(error instanceof ApiError) || ![403, 404].includes(error.status)) throw error; snapshot = { revision: state.revision, today: now.slice(0, 10), generatedAt: now, portfolio: [], rows: [] }; }
    return projectOperationsViews([view], snapshot);
  });
  const id = params.get('id');
  if (id) { savedId(id); if (!items.some(item => item.id === id)) throw new ApiError(404, 'OPERATIONS_VIEW', 'Рабочий вид недоступен.'); }
  const search = (params.get('search') || params.get('q') || '').toLocaleLowerCase('ru');
  return { revision: state.revision, items: items.filter(item => (!id || item.id === id) && (!search || item.name.toLocaleLowerCase('ru').includes(search))).sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name, 'ru') || a.id.localeCompare(b.id)), defaultViewId: items.find(item => item.isDefault && !item.applyBlocked)?.id ?? null, ...(result ? { result } : {}) };
}
export async function briefsResponse(snapshot: OperationsSnapshot, saved: SavedOperations, params: URLSearchParams, result?: OperationsCommandResult, sourceAccess?: OperationsBriefSourceAccess): Promise<OperationsBriefsResponse> {
  const id = params.get('id');
  let item = null;
  if (id) {
    savedId(id); const stored = saved.briefs.find(brief => brief.id === id);
    if (!stored) throw new ApiError(404, 'OPERATIONS_BRIEF', 'Сводка недоступна.');
    item = projectOperationsBrief(stored, snapshot, sourceAccess);
    if (!item.houseIds.length) throw new ApiError(404, 'OPERATIONS_BRIEF', 'Сводка недоступна в текущем охвате.');
  }
  const query = briefListQuery(params);
  if (!query.search) query.search = params.get('search') || '';
  return { revision: snapshot.revision, item, ...await pageOperationsBriefs(saved.briefs, snapshot, saved.scopeKey, query, saved.authorityKey, sourceAccess), ...(result ? { result } : {}) };
}
export function assertSavedAggregate(records: StoredOperationsBrief[]): void {
  const bytes = records.reduce((total, record) => total + new TextEncoder().encode(JSON.stringify(record)).byteLength, 0);
  if (bytes > SAVED_OPERATIONS_LIMITS.aggregateBytes) throw new ApiError(422, 'OPERATIONS_SAVED_LIMIT', 'Сохранённые сводки превышают 12 МБ. Новая запись не сохранена; частичная история не используется.');
}
export async function readSavedOperations(request: Request, mode: 'views' | 'briefs', result?: OperationsCommandResult): Promise<Response> {
  const params = savedOperationsParams(request), db = database() as unknown as SqlDatabase;
  if (result) { for (const key of [...params.keys()]) if (!['workspaceId', 'membershipId', 'organizationId'].includes(key)) params.delete(key); if (mode === 'briefs' && result.id) params.set('id', result.id); }
  return consistentIncidentRead({
    context: () => getContext(request), stamp: context => incidentReadStamp(db, context), read: context => loadOperationsState(context),
    response: async (state, context) => {
      const now = new Date().toISOString(), expected = params.get('expectedRevision');
      if (expected !== null && Number(expected) !== state.revision) throw new ApiError(409, 'CONFLICT', 'Сведения изменились. Обновите кабинет перед выгрузкой.');
      const saved = await loadSavedOperations(db, context, mode);
      if (mode === 'views') {
        if (params.has('format')) throw new ApiError(422, 'OPERATIONS_EXPORT', 'Персональные виды открываются в кабинете; выгрузка предусмотрена для сводок.');
        return savedOperationsResponse(viewsResponse(state, context, saved, now, params, result));
      }
      const snapshot = savedSnapshot(state, context, now, params.get('organizationId') || undefined), sourceAccess = createOperationsBriefSourceAccess(state, context, snapshot, now), response = await briefsResponse(snapshot, saved, params, result, sourceAccess), format = params.get('format');
      if (!format) return savedOperationsResponse(response);
      if (!response.item || params.has('cursor')) throw new ApiError(422, 'OPERATIONS_EXPORT', 'Для выгрузки откройте одну сохранённую сводку без курсора.');
      const body = format === 'csv' ? operationsBriefCsv(response.item, state.revision) : boundedOperationsJson({ format: 'qala-operational-brief', formatVersion: 1, readRevision: state.revision, item: response.item });
      if (new TextEncoder().encode(body).byteLength > SAVED_OPERATIONS_LIMITS.responseBytes) throw new ApiError(422, 'OPERATIONS_EXPORT_LIMIT', 'Выгрузка превышает 1 МБ; частичный файл не выдан.');
      return new Response(body, { headers: { 'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Qala-Revision': String(state.revision), 'Content-Disposition': `attachment; filename="qala-brief-${response.item.id}.${format}"` } });
    },
  });
}
