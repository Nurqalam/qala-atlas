import type { WorkspaceState } from './contracts.ts';
import type { WorkspaceSession } from './membership-contracts.ts';
import type { OperationsAttention, OperationsCriteria, OperationsHouse, OperationsKind, OperationsMeta, OperationsPortfolioResponse, OperationsQueueResponse, OperationsRow, OperationsSnapshot } from './operations-contracts.ts';
import { operationsAttention, operationsKinds } from './operations-contracts.ts';
import { ApiError } from './api-error.ts';
import { createCityAccess } from './city-access.ts';
import { ALL_SECTIONS, permitted, workPermissions, canReadWorkReport } from './workspace-policy.ts';
import { canReadRequest, requestPermissions } from './requests.ts';
import { canReadMandate, mandatePermissions, mandateTermState } from './mandates.ts';
import { canReadIncident, incidentObjectIds, incidentPermissions } from './city-incidents.ts';
import { canReadPlan, recurrenceDates, validCalendarDate, boundedPeriod, planInput } from './recurring-plans.ts';
import { isOrganizationAssignmentActive } from './organization-assignments.ts';
import { inScope } from './access.ts';
import { isHouseEntity } from './house-scope.ts';
import { requestCalendarDay } from './requests.ts';
import { createDataReviewIndex } from './data-review-status.ts';
import { dataReviewSectionLabels } from './data-review-contracts.ts';
import { canCreateDataReview } from './data-review.ts';
import { currentParticipantId } from './work-participants.ts';
import { formatRecordRoute } from './record-tree.ts';
import { formatWorkspaceRoute } from './workspace-route.ts';
import { formatAktauRoute } from './house-passport-route.ts';

export const OPERATIONS_LIMITS = Object.freeze({ page: 100, entities: 25_000, records: 50_000, graphBytes: 64_000_000, responseBytes: 4_000_000 });
const scope = 'Доступная часть выбранного представительства. Недоступные источники и чужая переписка не означают отсутствие проблем.';
const criterionKeys = ['houseId', 'organizationId', 'kind', 'responsibility', 'attention', 'from', 'to', 'search'] as const;

export function operationsCriteria(value: unknown): OperationsCriteria {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !(criterionKeys as readonly string[]).includes(key))) throw new ApiError(422, 'OPERATIONS_FILTER', 'Проверьте набор фильтров рабочего кабинета.');
  const input = value as Record<string, unknown>, result: OperationsCriteria = {};
  for (const key of criterionKeys) {
    const raw = input[key];
    if (raw === undefined || raw === '') continue;
    if (typeof raw !== 'string' || raw.length > (key === 'search' ? 200 : 256) || /[\u0000-\u001f\u007f]/u.test(raw)) throw new ApiError(422, 'OPERATIONS_FILTER', 'Слишком длинный или недопустимый фильтр.');
    Object.assign(result, { [key]: raw.trim() });
  }
  if (result.kind && !operationsKinds.includes(result.kind) || result.attention && !operationsAttention.includes(result.attention) || result.responsibility && !['mine', 'overview'].includes(result.responsibility)) throw new ApiError(422, 'OPERATIONS_FILTER', 'Неизвестный вид дела, внимания или ответственности.');
  for (const key of ['houseId', 'organizationId'] as const) if (result[key] && !/^[\p{L}\p{N}_.:/-]{1,256}$/u.test(result[key]!)) throw new ApiError(422, 'OPERATIONS_FILTER', 'Проверьте идентификатор охвата.');
  for (const key of ['from', 'to'] as const) if (result[key] && !validCalendarDate(result[key])) throw new ApiError(422, 'OPERATIONS_FILTER', 'Укажите существующую календарную дату.');
  if (result.from && result.to) boundedPeriod(result.from, result.to, 366);
  return result;
}

export function parseOperationsQuery(params: URLSearchParams) {
  const allowed = new Set<string>(['workspaceId', 'membershipId', 'cursor', 'limit', 'expectedRevision', ...criterionKeys]);
  for (const key of params.keys()) if (!allowed.has(key) || params.getAll(key).length !== 1) throw new ApiError(422, 'OPERATIONS_QUERY', 'Проверьте параметры рабочего кабинета.');
  const criteria = operationsCriteria(Object.fromEntries(criterionKeys.flatMap(key => params.has(key) ? [[key, params.get(key)]] : [])));
  const raw = params.get('limit') ?? '25', limit = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isInteger(limit) || limit < 1 || limit > OPERATIONS_LIMITS.page) throw new ApiError(422, 'OPERATIONS_PAGE', 'Размер страницы от 1 до 100.');
  const expected = params.get('expectedRevision');
  if (expected !== null && (!/^\d+$/.test(expected) || !Number.isSafeInteger(Number(expected)))) throw new ApiError(422, 'OPERATIONS_REVISION', 'Проверьте ожидаемую ревизию.');
  return { criteria, limit, cursor: params.get('cursor') || '', expectedRevision: expected === null ? null : Number(expected) };
}

/** No ambient membership union, cached labels or event payload enters this projection. */
export function buildOperationsSnapshot(state: WorkspaceState, session: WorkspaceSession, now: string, options: { includeCompleted?: boolean; organizationId?: string } = {}): OperationsSnapshot {
  const today = requestCalendarDay(now), soon = plusDays(today, 7), horizon = plusDays(today, 30);
  const read = createCityAccess(state, session, now), byId = new Map(state.entities.map(entity => [entity.id, entity]));
  const organizationId = options.organizationId || session.membership?.organizationId || null;
  if (organizationId && (!session.isOwner && organizationId !== session.membership?.organizationId || !byId.has(organizationId) || byId.get(organizationId)?.typeId !== 'organization')) throw new ApiError(404, 'OPERATIONS_SCOPE', 'Выбранный охват недоступен.');
  const assignment = state.organizationAssignments?.find(item => item.organizationId === organizationId);
  // An administrator's organization filter follows explicit current assignment,
  // not creator/address/parent coincidence. It never impersonates a member.
  const administratorHouse = (id: string) => !session.isOwner || !organizationId || !!assignment && isOrganizationAssignmentActive(assignment, now) && inScope(state, id, assignment.entityIds);
  const roots = state.entities.filter(entity => isHouseEntity(entity) && entity.status !== 'archived' && read(entity.id, 'overview') && administratorHouse(entity.id));
  const rootIds = new Set(roots.map(entity => entity.id));
  const memo = new Map<string, string | null>();
  const house = (id: string): string | null => {
    if (memo.has(id)) return memo.get(id)!;
    const trail = new Set<string>(); let entity = byId.get(id), result: string | null = null;
    while (entity && !trail.has(entity.id)) {
      if (memo.has(entity.id)) { result = memo.get(entity.id)!; break; }
      trail.add(entity.id);
      if (isHouseEntity(entity)) { result = rootIds.has(entity.id) ? entity.id : null; break; }
      entity = entity.parentId ? byId.get(entity.parentId) : undefined;
    }
    for (const id of trail) memo.set(id, result);
    return result;
  };
  const recordUrl = (id: string) => formatRecordRoute(id, session.workspaceId, session.membership?.id);
  const rows: OperationsRow[] = [], sources = new Map<string, string[]>();
  type RowInput = Omit<OperationsRow, 'id' | 'houseIds' | 'attention' | 'responsibility' | 'completed' | 'occurredAt' | 'dueDate' | 'url'> & { houseIds?: string[]; mine?: boolean; responsibility?: OperationsRow['responsibility']; completed?: boolean; occurredAt?: string | null; dueDate?: string | null; url?: string; unknown?: boolean };
  const add = (input: RowInput) => {
    const houseIds = [...new Set(input.houseIds || [house(input.entityId)].filter((id): id is string => !!id))];
    if (!houseIds.length || houseIds.some(id => !rootIds.has(id))) return;
    const id = `${input.kind}:${input.sourceId}`;
    sources.set(id, houseIds);
    if (input.completed && !options.includeCompleted) return;
    const dueDate = validCalendarDate(input.dueDate) ? input.dueDate : null;
    const attention: OperationsAttention = input.completed ? 'completed' : input.unknown ? 'unknown' : !dueDate ? 'no-date' : dueDate < today ? 'overdue' : dueDate === today ? 'today' : dueDate <= soon ? 'soon' : 'upcoming';
    rows.push({ id, kind: input.kind, sourceId: input.sourceId, sourceVersion: input.sourceVersion, entityId: input.entityId, houseIds, title: input.title, action: input.action, sourceStatus: input.sourceStatus, dueDate, attention, responsibility: input.responsibility || (input.mine ? 'mine' : 'colleague'), reason: input.reason, url: input.url || recordUrl(input.sourceId), completed: !!input.completed, occurredAt: input.occurredAt || null, ...(input.references?.length ? { references: input.references } : {}) });
  };

  const readableWorks = state.works.filter(work => !!house(work.entityId) && read(work.entityId, 'works') && (!work.serviceId || read(work.serviceId, 'utilities')));
  // The accepted work policy owns execution/review and principal separation.
  const rights = workPermissions({ ...state, works: readableWorks }, session, now);
  const reports = new Map((state.workReports || []).map(report => [report.workId, report]));
  for (const work of readableWorks) {
    const right = rights[work.id], reportCandidate = reports.get(work.id), report = reportCandidate && canReadWorkReport(state, session, reportCandidate, now) ? reportCandidate : undefined, complete = work.status === 'completed';
    if (complete && (!work.acceptedAt || work.serviceId && report?.status !== 'accepted')) continue;
    const reviewing = work.status === 'acceptance', returned = report?.status === 'returned';
    const mine = reviewing ? !!right?.review : !!right && (right.edit || right.report || right.submit || work.status === 'planned' && right.assign);
    add({ kind: 'work', sourceId: work.id, sourceVersion: work.version, entityId: work.entityId, title: work.title, sourceStatus: returned && !complete ? 'returned' : work.status,
      action: complete ? 'Открыть принятое решение' : reviewing ? mine ? 'Проверить и принять работу' : 'Открыть работу на приёмке' : returned ? mine ? 'Исправить отчёт' : 'Ожидается исправление отчёта' : work.status === 'planned' ? mine ? 'Начать работу / проверить назначение' : 'Ожидается начало работы' : mine ? 'Подать результат работы' : 'Ожидается результат исполнителя',
      dueDate: reviewing ? work.responsibility?.reviewDueDate : work.dueDate, mine, responsibility: !mine && work.responsibility && !(reviewing ? work.responsibility.reviewerId || work.responsibility.reviewerDeputyId : work.responsibility.executorId) ? 'unknown' : undefined, completed: complete, occurredAt: work.acceptedAt, references: report ? [{ type: 'workReport', sourceId: report.id, sourceVersion: report.version }] : undefined,
      reason: complete ? 'Сохранена приёмка результата существующим процессом работ.' : reviewing ? 'Работа передана на независимую приёмку. Доступность решения проверяется существующей политикой.' : returned ? 'Существующий отчёт возвращён на доработку.' : 'Незавершённая работа; срок взят из её карточки или назначения.' });
  }
  for (const request of state.requests || []) {
    if (!house(request.entityId) || !canReadRequest(state, session, request, now)) continue;
    const right = requestPermissions(state, session, request, now), complete = request.status === 'closed';
    const mine = request.status === 'needs_info' ? right.supplement : request.status === 'answered' ? right.close : right.assign || right.reviewBasis || right.respond;
    add({ kind: 'request', sourceId: request.id, sourceVersion: request.version, entityId: request.entityId, title: request.title, sourceStatus: request.status, mine, completed: complete,
      action: complete ? 'Открыть закрытое обращение' : request.status === 'needs_info' ? mine ? 'Дополнить обращение' : 'Ожидаются сведения заявителя' : request.status === 'answered' ? mine ? 'Прочитать ответ и завершить обращение' : 'Ожидается решение заявителя' : right.assign && request.status === 'submitted' ? 'Назначить обработчика обращения' : right.reviewBasis && request.basisDecision !== 'confirmed' ? 'Рассмотреть основание заявителя' : mine ? 'Подготовить ответ на обращение' : 'Ожидается обработчик обращения',
      dueDate: request.dueDate, responsibility: !mine && request.status === 'submitted' && !request.assigneeId ? 'unknown' : undefined, occurredAt: complete ? request.updatedAt : null,
      reason: complete ? 'Заявитель явно завершил обращение; прочтение события его не закрывало.' : 'Доступная незавершённая переписка. Доступ имеют только действующие участники дела.' });
  }
  for (const incident of state.cityIncidents || []) {
    if (!canReadIncident(state, session, incident, now)) continue;
    const houseIds = [...new Set(incidentObjectIds(incident).map(house))];
    if (houseIds.some(id => !id)) continue;
    const right = incidentPermissions(state, session, incident, now), complete = ['closed', 'cancelled'].includes(incident.status);
    const mine = incident.status === 'review' ? right.close || right.return : incident.status === 'assigned' ? right.start : incident.status === 'in_progress' ? right.review : right.assign;
    add({ kind: 'incident', sourceId: incident.id, sourceVersion: incident.version, entityId: incident.entityId, houseIds: houseIds as string[], title: incident.title, sourceStatus: incident.status,
      action: complete ? 'Открыть решение по инциденту' : incident.status === 'review' ? mine ? 'Проверить результат инцидента' : 'Ожидается проверяющий' : incident.status === 'registered' ? mine ? 'Назначить участников инцидента' : 'Ожидается назначение' : mine ? 'Открыть и обработать инцидент' : 'Ожидается действие участника инцидента',
      dueDate: incident.dueDate, mine, responsibility: !mine && !(incident.status === 'review' ? incident.reviewerId : incident.responsibleId) ? 'unknown' : undefined, completed: complete, occurredAt: complete ? incident.updatedAt : null,
      reason: complete ? 'Сохранено явное решение существующего процесса инцидентов.' : 'Нерешённый инцидент; весь его фактический охват доступен выбранному представительству.',
      url: formatAktauRoute({ view: 'city', featureId: null, location: { nodeId: 'passport' }, workspaceId: session.workspaceId, ...(session.membership?.id ? { membershipId: session.membership.id } : {}), city: { tab: 'incidents', incidentId: incident.id } }) });
  }
  for (const plan of state.recurringPlans || []) {
    if (!house(plan.entityId) || !canReadPlan(state, session, plan, now) || ['archived', 'paused'].includes(plan.status)) continue;
    const generated = new Set((state.planOccurrences || []).filter(item => item.planId === plan.id).map(item => item.date));
    const next = plan.status === 'active' ? recurrenceDates(planInput(plan), today, horizon).find(date => !generated.has(date)) : null;
    if (plan.status === 'active' && !next) continue;
    const mine = (session.isOwner || ['operator', 'manager'].includes(session.membership?.role || '')) && permitted(state, session, plan.entityId, 'works', 'edit', now);
    add({ kind: 'calendar', sourceId: plan.id, sourceVersion: plan.version, entityId: plan.entityId, title: plan.title, sourceStatus: plan.status, mine, dueDate: next,
      action: plan.status === 'draft' ? mine ? 'Проверить и включить повторяемый план' : 'Ожидается включение плана' : mine ? 'Сформировать задания плана' : 'Ожидается формирование заданий',
      reason: plan.status === 'draft' ? 'План сохранён черновиком; задания ещё не формируются.' : 'В ближайшие 30 календарных дней есть повторение без сформированной работы. Уже созданные работы учтены отдельно.',
      url: formatWorkspaceRoute({ page: 'calendar', workspaceId: session.workspaceId, membershipId: session.membership?.id, objectId: plan.id }) });
  }
  for (const mandate of state.mandates || []) {
    if (!canReadMandate(state, session, mandate, now) || mandate.houseIds.some(id => !rootIds.has(id))) continue;
    sources.set(`mandate:${mandate.id}`, mandate.houseIds);
    const right = mandatePermissions(state, session, mandate, now), term = mandateTermState(mandate, now), dates = [mandate.validTo, mandate.parentPowerEndsOn].filter((date): date is string => validCalendarDate(date)).sort();
    const end = dates[0] || null, awaiting = ['draft', 'returned', 'submitted'].includes(mandate.status) && !mandate.termination;
    const nearEnd = !mandate.termination && !!end && end <= horizon;
    if (!awaiting && !nearEnd && !options.includeCompleted) continue;
    const complete = !awaiting && !nearEnd && (mandate.status === 'checked' || !!mandate.termination);
    const mine = mandate.status === 'submitted' ? right.review : right.submit || right.edit;
    add({ kind: 'mandate', sourceId: mandate.id, sourceVersion: mandate.version, entityId: mandate.entityId, houseIds: mandate.houseIds, title: 'Основание полномочий', sourceStatus: `${mandate.status}:${term}`, mine,
      action: complete ? 'Открыть сохранённое решение по основанию' : mandate.status === 'submitted' ? mine ? 'Рассмотреть материалы основания' : 'Ожидается независимое рассмотрение основания' : awaiting ? mine ? 'Подготовить и подать основание' : 'Ожидаются материалы основания' : 'Проверить документированный срок',
      dueDate: nearEnd ? end : null, completed: complete, occurredAt: complete ? mandate.updatedAt : null,
      reason: nearEnd ? 'Срок взят из документированных материалов; он не продлевает технический доступ и не подтверждает юридическую действительность.' : 'Реестр материалов полномочий имеет отдельный процесс; сам по себе не выдаёт права.' });
  }
  const member = session.membership;
  if (member?.validTo && roots.length) add({ kind: 'access', sourceId: member.id, sourceVersion: member.version, entityId: roots[0].id, houseIds: roots.map(entity => entity.id), title: 'Срок выбранного технического доступа', sourceStatus: 'current', dueDate: requestCalendarDay(member.validTo),
    action: 'Открыть действующий доступ и обратиться к владельцу', responsibility: 'colleague', reason: 'Окончание относится только к выбранному представительству. Продление выполняет владелец отдельно от реестра оснований.',
    url: formatWorkspaceRoute({ page: 'access', workspaceId: session.workspaceId, membershipId: member.id, organizationId: member.organizationId || undefined }) });
  const reviews = createDataReviewIndex(state);
  for (const entity of state.entities) {
    if (!house(entity.id) || entity.status === 'archived') continue;
    for (const section of reviews.sectionsFor(entity.id)) {
      if (!read(entity.id, section)) continue;
      const freshness = reviews.freshnessFor(entity.id, section, now), review = freshness.review;
      if (!review || !['changed', 'needs_update', 'unavailable', 'overdue', 'due_soon'].includes(freshness.status)) continue;
      add({ kind: 'data-review', sourceId: review.id, sourceVersion: review.version, entityId: entity.id, title: `Проверка актуальности: ${dataReviewSectionLabels[section]}`, sourceStatus: freshness.status,
        dueDate: review.nextReviewOn, mine: canCreateDataReview(state, session, entity.id, section, now), unknown: freshness.status === 'unavailable', action: 'Проверить актуальность сведений объекта', reason: 'Последняя сохранённая оценка раздела требует реакции. Исторические значения и личности в очередь не включаются.', url: recordUrl(entity.id), references: [{ type: 'entity', sourceId: entity.id, sourceVersion: entity.version }] });
    }
  }

  const newEvents = new Map<string, number>(), participant = currentParticipantId(session);
  const countEvents = (kind: OperationsKind, events: Array<{ id: string; recipientIds: string[] }>, receipts: Array<{ participantId: string; notificationId: string; readAt: string | null }>, sourceId: (event: { id: string }) => string) => {
    const readEvents = new Set(receipts.filter(item => item.participantId === participant && item.readAt).map(item => item.notificationId));
    for (const event of events) if (event.recipientIds.includes(participant) && !readEvents.has(event.id)) for (const id of sources.get(`${kind}:${sourceId(event)}`) || []) newEvents.set(id, (newEvents.get(id) || 0) + 1);
  };
  const workEvents = state.workEvents || [], requestEvents = state.requestEvents || [], incidentEvents = state.cityIncidentEvents || [], mandateEvents = state.mandateEvents || [];
  const workByEvent = new Map(workEvents.map(item => [item.id, item.workId])), requestByEvent = new Map(requestEvents.map(item => [item.id, item.requestId])), incidentByEvent = new Map(incidentEvents.map(item => [item.id, item.incidentId])), mandateByEvent = new Map(mandateEvents.map(item => [item.id, item.mandateId]));
  countEvents('work', workEvents, state.inboxReceipts || [], event => workByEvent.get(event.id) || '');
  countEvents('request', requestEvents, state.requestReceipts || [], event => requestByEvent.get(event.id) || '');
  countEvents('incident', incidentEvents, state.cityIncidentReceipts || [], event => incidentByEvent.get(event.id) || '');
  countEvents('mandate', mandateEvents, state.mandateReceipts || [], event => mandateByEvent.get(event.id) || '');
  const portfolio: OperationsHouse[] = roots.map(entity => {
    const sections = ALL_SECTIONS.filter(section => read(entity.id, section)), houseRows = rows.filter(row => !row.completed && row.houseIds.includes(entity.id));
    const unknownSources: OperationsKind[] = [];
    if (!read(entity.id, 'works')) unknownSources.push('work', 'incident', 'calendar');
    else if (!read(entity.id, 'utilities')) unknownSources.push('calendar');
    if (!session.isOwner) unknownSources.push('request', 'mandate');
    const organization = organizationId ? byId.get(organizationId) : null;
    return { id: entity.id, name: entity.name, address: entity.address, organizationId, organizationName: organization && (session.membership?.organizationId === organization.id || read(organization.id, 'overview')) ? organization.name : null, sections,
      counts: { actions: houseRows.filter(row => row.responsibility === 'mine').length, overdue: houseRows.filter(row => row.attention === 'overdue').length, acceptance: houseRows.filter(row => row.kind === 'work' && row.sourceStatus === 'acceptance').length, newEvents: newEvents.get(entity.id) || 0, noDate: houseRows.filter(row => row.attention === 'no-date').length, colleague: houseRows.filter(row => row.responsibility === 'colleague').length },
      unknownSources, url: formatWorkspaceRoute({ page: 'organizations', workspaceId: session.workspaceId, membershipId: session.membership?.id, organizationId: organizationId || undefined, objectId: entity.id }) };
  });
  return { revision: state.revision, today, generatedAt: now, portfolio, rows: rows.sort(rowOrder) };
}

const plusDays = (day: string, days: number) => new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);
const rowOrder = (a: OperationsRow, b: OperationsRow) => Number(a.completed) - Number(b.completed) || (a.dueDate || '9999-12-31').localeCompare(b.dueDate || '9999-12-31') || a.kind.localeCompare(b.kind) || a.sourceId.localeCompare(b.sourceId);
export function assertOperationsScope(snapshot: OperationsSnapshot, criteria: OperationsCriteria): void {
  if (criteria.houseId && !snapshot.portfolio.some(house => house.id === criteria.houseId)) throw new ApiError(404, 'OPERATIONS_SCOPE', 'Выбранный дом недоступен. Выберите охват заново.');
}
export function filterOperationsRows(snapshot: OperationsSnapshot, criteria: OperationsCriteria): OperationsRow[] {
  assertOperationsScope(snapshot, criteria);
  const search = criteria.search?.toLocaleLowerCase('ru');
  return snapshot.rows.filter(row => (!criteria.houseId || row.houseIds.includes(criteria.houseId)) && (!criteria.kind || row.kind === criteria.kind) && (criteria.responsibility !== 'mine' || row.responsibility === 'mine') && (!criteria.attention || row.attention === criteria.attention) && (!search || `${row.title} ${row.sourceId} ${row.action} ${row.reason}`.toLocaleLowerCase('ru').includes(search)) && (() => { const day = row.completed ? row.occurredAt && requestCalendarDay(row.occurredAt) : row.dueDate; return !day || (!criteria.from || day >= criteria.from) && (!criteria.to || day <= criteria.to); })());
}
async function digest(value: unknown): Promise<string> { return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)))), byte => byte.toString(16).padStart(2, '0')).join(''); }
function readCursor(cursor: string, key: string): number {
  if (!cursor) return 0;
  try { if (cursor.length > 600) throw Error(); const value = JSON.parse(atob(cursor.replace(/-/g, '+').replace(/_/g, '/'))); if (value.v !== 1 || value.key !== key || !Number.isSafeInteger(value.offset) || value.offset < 1 || value.offset > OPERATIONS_LIMITS.records) throw Error(); return value.offset; }
  catch { throw new ApiError(409, 'OPERATIONS_CURSOR', 'Страница устарела или относится к другому доступу, дате, фильтру либо ревизии. Начните выдачу заново.'); }
}
function writeCursor(offset: number, key: string): string { return btoa(JSON.stringify({ v: 1, key, offset })).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_'); }
export async function buildOperationsQuery(state: WorkspaceState, session: WorkspaceSession, params: URLSearchParams, kind: 'queue', now?: string): Promise<OperationsQueueResponse>;
export async function buildOperationsQuery(state: WorkspaceState, session: WorkspaceSession, params: URLSearchParams, kind: 'portfolio', now?: string): Promise<OperationsPortfolioResponse>;
export async function buildOperationsQuery(state: WorkspaceState, session: WorkspaceSession, params: URLSearchParams, kind: 'queue' | 'portfolio', now = new Date().toISOString()): Promise<OperationsQueueResponse | OperationsPortfolioResponse> {
  const query = parseOperationsQuery(params);
  if (query.expectedRevision !== null && query.expectedRevision !== state.revision) throw new ApiError(409, 'CONFLICT', 'Сведения изменились. Обновите рабочий кабинет.');
  const snapshot = buildOperationsSnapshot(state, session, now, { organizationId: query.criteria.organizationId });
  assertOperationsScope(snapshot, query.criteria);
  const key = await digest({ workspaceId: session.workspaceId, principalId: session.principalId, membership: session.membership, owner: session.isOwner, revision: state.revision, today: snapshot.today, criteria: query.criteria, limit: query.limit, kind });
  const offset = readCursor(query.cursor, key);
  const meta: OperationsMeta = { revision: state.revision, today: snapshot.today, generatedAt: now, timeZone: 'Asia/Oral', workspaceId: session.workspaceId, membershipId: session.membership?.id || null, membershipVersion: session.membership?.version || 0, administrative: session.isOwner, snapshot: key, scope, criteria: query.criteria, limits: OPERATIONS_LIMITS };
  if (kind === 'queue') {
    const rows = filterOperationsRows(snapshot, query.criteria);
    if (offset > rows.length) throw new ApiError(409, 'OPERATIONS_CURSOR', 'Страница больше не соответствует снимку.');
    return { ...meta, items: rows.slice(offset, offset + query.limit), total: rows.length, nextCursor: offset + query.limit < rows.length ? writeCursor(offset + query.limit, key) : null };
  }
  const q = query.criteria.search?.toLocaleLowerCase('ru'), rows = filterOperationsRows(snapshot, { ...query.criteria, search: undefined }), actionHouses = new Set(rows.flatMap(row => row.houseIds));
  const filtered = snapshot.portfolio.filter(house => (!query.criteria.houseId || query.criteria.houseId === house.id) && (!q || `${house.name} ${house.address}`.toLocaleLowerCase('ru').includes(q)) && (!query.criteria.kind && !query.criteria.attention && !query.criteria.responsibility && !query.criteria.from && !query.criteria.to || actionHouses.has(house.id))).sort((a, b) => a.id.localeCompare(b.id));
  if (offset > filtered.length) throw new ApiError(409, 'OPERATIONS_CURSOR', 'Страница больше не соответствует снимку.');
  return { ...meta, items: filtered.slice(offset, offset + query.limit), total: filtered.length, nextCursor: offset + query.limit < filtered.length ? writeCursor(offset + query.limit, key) : null, selectedHouseId: query.criteria.houseId || null };
}
export function boundedOperationsResponse(value: OperationsQueueResponse | OperationsPortfolioResponse): Response {
  const body = JSON.stringify(value);
  if (new TextEncoder().encode(body).byteLength > OPERATIONS_LIMITS.responseBytes) throw new ApiError(422, 'OPERATIONS_RESPONSE_LIMIT', 'Ответ превышает 4 МБ. Сузьте фильтры или страницу; частичный ответ не выдаётся.');
  return new Response(body, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Qala-Revision': String(value.revision) } });
}
