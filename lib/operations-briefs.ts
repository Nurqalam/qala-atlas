import type { WorkspaceSession } from './membership-contracts.ts';
import type { OperationsSnapshot, OperationsRow } from './operations-contracts.ts';
import type { BriefCommand, OperationsBrief, StoredOperationsBrief, StoredBriefRow } from './operations-saved-contracts.ts';
import { commandObject, savedName } from './operations-preferences.ts';
import { SAVED_OPERATIONS_LIMITS, boundedOperationsJson, operationsDigest } from './operations-store.ts';
import { boundedPeriod } from './recurring-plans.ts';
import { encodeCsv } from './record-export.ts';
import { ApiError } from './api-error.ts';
import { requestCalendarDay } from './requests.ts';
import type { OperationsBriefSourceAccess } from './operations-brief-sources.ts';

export function validateBriefCommand(value: unknown): BriefCommand {
  const input = commandObject(value, {
    draft: ['action', 'commandId', 'expectedRevision', 'id', 'version', 'title', 'houseIds', 'from', 'to'],
    publish: ['action', 'commandId', 'expectedRevision', 'id', 'version'],
  });
  if ((input.action === 'publish' || input.id) && (!input.id || !input.version)) throw new ApiError(422, 'OPERATIONS_VERSION', 'Для изменения выберите сводку и её текущую версию.');
  if (input.action === 'publish') return input as unknown as BriefCommand;
  if (!Array.isArray(input.houseIds) || !input.houseIds.length || input.houseIds.length > 50 || input.houseIds.some(id => typeof id !== 'string' || !id || id.length > 256) || new Set(input.houseIds).size !== input.houseIds.length) throw new ApiError(422, 'OPERATIONS_BRIEF_SCOPE', 'Явно выберите от 1 до 50 доступных домов без повторений.');
  boundedPeriod(input.from as string, input.to as string, 366);
  return { action: 'draft', commandId: String(input.commandId), expectedRevision: Number(input.expectedRevision), ...(input.id ? { id: String(input.id), version: Number(input.version) } : {}), title: savedName(input.title, 'Название сводки'), houseIds: [...input.houseIds as string[]].sort(), from: String(input.from), to: String(input.to) };
}
const sourceKey = (row: Pick<OperationsRow, 'kind' | 'sourceId'>) => row.kind + ':' + row.sourceId;
function briefScopeStamp(snapshot: OperationsSnapshot, houseIds: string[]): string {
  return JSON.stringify(snapshot.portfolio.filter(house => houseIds.includes(house.id)).map(house => [house.id, [...house.sections].sort(), [...house.unknownSources].sort()]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
}
/** A saved row contains only the narrow operational facts, no raw case/history,
 * participant, principal, original document, invitation or storage-key payload. */
export function captureBriefRows(snapshot: OperationsSnapshot, houseIds: string[], from: string, to: string): StoredBriefRow[] {
  const houses = new Set(houseIds);
  if (houseIds.some(id => !snapshot.portfolio.some(house => house.id === id))) throw new ApiError(404, 'OPERATIONS_BRIEF_SCOPE', 'Один из выбранных домов недоступен. Выберите действующий охват сводки.');
  const rows: StoredBriefRow[] = [];
  for (const row of snapshot.rows) {
    // Multi-house records must be accessible in full and wholly within the
    // explicitly selected coverage. An overlap cannot silently enlarge it.
    if (!row.houseIds.length || !row.houseIds.every(id => houses.has(id))) continue;
    if (row.completed && (!row.occurredAt || requestCalendarDay(row.occurredAt) < from || requestCalendarDay(row.occurredAt) > to)) continue;
    const section = row.completed ? 'confirmed' : ['request', 'incident'].includes(row.kind) ? 'unresolved' : row.dueDate && row.dueDate >= snapshot.today && row.dueDate >= from && row.dueDate <= to ? 'upcoming' : 'open';
    rows.push({ type: row.kind, sourceId: row.sourceId, sourceVersion: row.sourceVersion, title: row.title, status: row.sourceStatus, dueDate: row.dueDate, houseIds: [...row.houseIds], section, ...(row.references?.length ? { references: structuredClone(row.references) } : {}) });
    if (rows.length > SAVED_OPERATIONS_LIMITS.rows) throw new ApiError(422, 'OPERATIONS_BRIEF_LIMIT', 'Сводка превышает 500 строк. Выберите меньше домов или сократите период подтверждённых результатов; открытые дела не обрезаются.');
  }
  rows.sort((a, b) => a.section.localeCompare(b.section) || (a.dueDate ?? '9999-12-31').localeCompare(b.dueDate ?? '9999-12-31') || a.type.localeCompare(b.type) || a.sourceId.localeCompare(b.sourceId));
  boundedOperationsJson(rows, SAVED_OPERATIONS_LIMITS.recordBytes - 30_000);
  return rows;
}
/** Revalidate each captured object and its houses under today's exact grant.
 * If its current title projection differs without a source version change (a
 * field/section grant narrowed), release the current safe title, never recover
 * the historical label from the stored snapshot. */
export function projectOperationsBrief(stored: StoredOperationsBrief, snapshot: OperationsSnapshot, sourceAccess?: OperationsBriefSourceAccess): OperationsBrief {
  const houses = new Set(snapshot.portfolio.map(house => house.id)), current = new Map(snapshot.rows.map(row => [sourceKey(row), row]));
  const houseIds = stored.houseIds.filter(id => houses.has(id));
  let scopeChanged = houseIds.length !== stored.houseIds.length || stored.scopeStamp !== briefScopeStamp(snapshot, stored.houseIds);
  const changedAuthority = scopeChanged;
  const rows = stored.rows.flatMap(row => {
    // Production callers supply stable-source authorization. The conservative
    // row-only fallback keeps older pure projections fail-closed when no source
    // context is available; action eligibility is never used by the server.
    const latest = sourceAccess ? sourceAccess.resolve(row.type, row.sourceId) : current.get(row.type + ':' + row.sourceId);
    if (!latest || !row.houseIds.every(id => houses.has(id)) || !latest.houseIds.every(id => houses.has(id)) || latest.houseIds.some(id => !houseIds.includes(id))) { scopeChanged = true; return []; }
    const unchangedSource = latest.sourceVersion === row.sourceVersion && JSON.stringify(row.references ?? []) === JSON.stringify(latest.references ?? []);
    // A work can remain readable after access to its referenced report changes.
    // Historical provenance must not revive that report's ID or old version.
    const references = (row.references ?? []).filter(reference => sourceAccess ? sourceAccess.referenceAllowed(row.type, row.sourceId, reference) : latest.references?.some(allowed => allowed.type === reference.type && allowed.sourceId === reference.sourceId));
    const referencesRestricted = references.length !== (row.references?.length ?? 0);
    if (referencesRestricted) scopeChanged = true;
    const { references: _storedReferences, ...safeRow } = row;
    void _storedReferences;
    return [{ ...safeRow, title: sourceAccess ? row.title : unchangedSource || changedAuthority || referencesRestricted ? latest.title : row.title, currentVersion: latest.sourceVersion, changed: !unchangedSource, link: latest.url, ...(references.length ? { references: structuredClone(references) } : {}), ...(latest.references?.length ? { currentReferences: structuredClone(latest.references) } : {}) }];
  });
  const { scopeKey: _privateScope, scopeStamp: _privateStamp, ...safe } = stored;
  void _privateScope;
  void _privateStamp;
  // No count of omitted rows/houses is returned. Consumers derive totals from
  // the currently permitted rows and see only a scope-changed boolean.
  return { ...safe, title: scopeChanged ? 'Сводка: доступная часть' : stored.title, houseIds, rows, scopeChanged, timeZone: 'Asia/Oral' };
}
export function applyBriefCommand(stored: StoredOperationsBrief[], snapshot: OperationsSnapshot, session: WorkspaceSession, scopeKey: string, command: BriefCommand, now: string, createId: () => string = () => 'brief_' + crypto.randomUUID(), sourceAccess?: OperationsBriefSourceAccess): StoredOperationsBrief {
  const previous = command.id ? stored.find(item => item.id === command.id) : undefined;
  if (command.id && !previous) throw new ApiError(404, 'OPERATIONS_BRIEF', 'Сводка недоступна.');
  if (previous && previous.version !== command.version) throw new ApiError(409, 'CONFLICT', 'Сводка изменилась в другом окне. Сверьте сохранённую версию.');
  if (previous?.status === 'fixed') throw new ApiError(409, 'OPERATIONS_BRIEF_FIXED', 'Зафиксированная сводка неизменна. Создайте новую сводку текущих данных.');
  if ((previous?.history.length ?? 0) >= SAVED_OPERATIONS_LIMITS.history) throw new ApiError(422, 'OPERATIONS_BRIEF_HISTORY', 'Достигнут предел 100 событий сводки. Создайте новую управленческую запись.');
  if (command.action === 'publish') {
    const projected = projectOperationsBrief(previous!, snapshot, sourceAccess);
    if (projected.scopeChanged) throw new ApiError(403, 'OPERATIONS_BRIEF_SCOPE', 'Охват черновика изменился. Явно составьте новый черновик по доступным домам.');
    return { ...previous!, version: previous!.version + 1, status: 'fixed', fixedAt: now, history: [...previous!.history, { version: previous!.version + 1, at: now, action: 'fixed', category: 'domain' }] };
  }
  if (!previous && stored.length >= SAVED_OPERATIONS_LIMITS.briefs) throw new ApiError(422, 'OPERATIONS_BRIEF_COUNT', 'Доступно до 200 сохраняемых сводок для этого представительства. Существующая история не удаляется.');
  const rows = captureBriefRows(snapshot, command.houseIds, command.from, command.to), version = (previous?.version ?? 0) + 1;
  const id = previous?.id ?? createId();
  const next: StoredOperationsBrief = { id, scopeKey, number: previous?.number ?? 'ОС-' + requestCalendarDay(now).replaceAll('-', '') + '-' + id.slice(-12), version, title: command.title, status: 'draft', createdAt: previous?.createdAt ?? now, capturedAt: now, fixedAt: null, authorLabel: session.isOwner ? 'Владелец пространства' : 'Автор выбранного представительства', sourceRevision: snapshot.revision, period: { from: command.from, to: command.to }, houseIds: command.houseIds, scopeStamp: briefScopeStamp(snapshot, command.houseIds), rows, history: [...(previous?.history ?? []), { version, at: now, action: 'draft_saved', category: 'technical' }] };
  boundedOperationsJson(next, SAVED_OPERATIONS_LIMITS.recordBytes);
  return next;
}
export interface BriefListQuery { houseId: string; search: string; from: string; to: string; limit: number; cursor: string; }
export function briefListQuery(params: URLSearchParams): BriefListQuery {
  const houseId = params.get('houseId') ?? '', search = params.get('q') ?? '', from = params.get('from') ?? '', to = params.get('to') ?? '', limit = Number(params.get('limit') ?? 25), cursor = params.get('cursor') ?? '';
  if (houseId.length > 256 || search.length > 200 || cursor.length > 700 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new ApiError(422, 'OPERATIONS_BRIEF_QUERY', 'Проверьте поиск, дом и страницу сводок.');
  if (from || to) boundedPeriod(from || to, to || from, 366);
  return { houseId, search, from, to, limit, cursor };
}
export async function pageOperationsBriefs(stored: StoredOperationsBrief[], snapshot: OperationsSnapshot, scopeKey: string, query: BriefListQuery, authorityKey = '', sourceAccess?: OperationsBriefSourceAccess): Promise<{ items: Array<Omit<OperationsBrief, 'rows'>>; page: { total: number; limit: number; nextCursor: string | null } }> {
  if (query.houseId && !snapshot.portfolio.some(house => house.id === query.houseId)) throw new ApiError(404, 'OPERATIONS_BRIEF_SCOPE', 'Дом списка сводок недоступен.');
  const safe = stored.map(item => projectOperationsBrief(item, snapshot, sourceAccess)).filter(item => item.houseIds.length && (!query.houseId || item.houseIds.includes(query.houseId)) && (!query.search || `${item.number} ${item.title}`.toLocaleLowerCase('ru').includes(query.search.toLocaleLowerCase('ru'))) && (!query.from || item.period.to >= query.from) && (!query.to || item.period.from <= query.to)).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  const binding = await operationsDigest({ scopeKey, authorityKey, revision: snapshot.revision, today: snapshot.today, portfolio: snapshot.portfolio.map(house => [house.id, house.sections, house.unknownSources]), query: { ...query, cursor: '' }, versions: stored.map(item => [item.id, item.version]).sort() });
  let offset = 0;
  if (query.cursor) try { const decoded = JSON.parse(atob(query.cursor.replace(/-/g, '+').replace(/_/g, '/'))); if (decoded.key !== binding || !Number.isSafeInteger(decoded.offset) || decoded.offset < 1 || decoded.offset > safe.length) throw Error(); offset = decoded.offset; } catch { throw new ApiError(409, 'OPERATIONS_BRIEF_CURSOR', 'Страница сводок устарела после изменения данных, фильтров или доступа. Откройте список заново.'); }
  const items = safe.slice(offset, offset + query.limit).map(item => { const { rows: _rows, ...metadata } = item; void _rows; return metadata; });
  const nextCursor = offset + query.limit < safe.length ? btoa(JSON.stringify({ key: binding, offset: offset + query.limit })).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_') : null;
  return { items, page: { total: safe.length, limit: query.limit, nextCursor } };
}
export function operationsBriefCsv(item: OperationsBrief, revision: number): string {
  const columns = ['briefId', 'number', 'status', 'snapshotVersion', 'capturedAt', 'sourceRevision', 'readRevision', 'timeZone', 'from', 'to', 'houseIds', 'scopeChanged', 'author', 'section', 'type', 'sourceId', 'sourceVersion', 'currentVersion', 'references', 'currentReferences', 'changed', 'title', 'sourceStatus', 'dueDate', 'rowHouseIds', 'url'];
  const metadata = [item.id, item.number, item.status, item.version, item.capturedAt, item.sourceRevision, revision, item.timeZone, item.period.from, item.period.to, item.houseIds.join('|'), item.scopeChanged, item.authorLabel];
  return encodeCsv([columns, ...item.rows.map(row => [...metadata, row.section, row.type, row.sourceId, row.sourceVersion, row.currentVersion, JSON.stringify(row.references ?? []), JSON.stringify(row.currentReferences ?? []), row.changed, row.title, row.status, row.dueDate ?? '', row.houseIds.join('|'), row.link]), ...(item.rows.length ? [] : [[...metadata]])]);
}
