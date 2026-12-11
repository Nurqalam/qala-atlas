import type { WorkspaceState, StoredRecordVisitor } from './contracts.ts';
import type { WorkspaceMembership, WorkspaceSession } from './membership-contracts.ts';
import type { HouseRequest, RequestEvent, RequestHistoryEntry, RequestHistoryKind, RequestInput, RequestKind, RequestMeta, RequestMutation, RequestNotice, RequestPermissions, RequestReceipt, RequestRuleSnapshot, RequestTeamResponse } from './request-contracts.ts';
import { ApiError } from './api-error.ts';
import { isAccessPeriodActive } from './access.ts';
import { getServicedObjectScopeId, isServicedObject } from './serviced-object.ts';
import { assignmentForOrganization, isOrganizationAssignmentActive } from './organization-assignments.ts';
import { canReadDocument, permitted } from './workspace-policy.ts';
import { currentParticipantId } from './work-participants.ts';

type RequestWorkspace = WorkspaceState & { requests?: HouseRequest[]; requestEvents?: RequestEvent[]; requestReceipts?: RequestReceipt[] };
const KINDS: RequestKind[] = ['general', 'maintenance', 'protocol_copy', 'financial_documents'];
const HISTORY_KINDS: RequestHistoryKind[] = ['submitted', 'assigned', 'basis_confirmed', 'basis_insufficient', 'info_requested', 'supplemented', 'responded', 'closed', 'reopened'];
const INPUT_KEYS = ['entityId', 'kind', 'title', 'text', 'applicantRelation', 'relationBasis'];
const ACTION_KEYS: Record<RequestMutation['action'], string[]> = {
  'request.submit': ['action', 'version', 'input', 'clientSubmissionId'],
  'request.assign': ['action', 'id', 'version', 'assigneeId', 'dueDate', 'deadlineBasis', 'reason'],
  'request.basis.review': ['action', 'id', 'version', 'decision', 'reason'],
  'request.info': ['action', 'id', 'version', 'text'],
  'request.supplement': ['action', 'id', 'version', 'text'],
  'request.respond': ['action', 'id', 'version', 'text', 'documentIds'],
  'request.close': ['action', 'id', 'version', 'text'],
  'request.reopen': ['action', 'id', 'version', 'text'],
  'request.inbox.read': ['action', 'id', 'read'],
};
function invalid(message: string): never { throw new ApiError(422, 'REQUEST_VALIDATION', message); }
function denied(message = 'Нет полномочий для этого действия с обращением.'): never { throw new ApiError(403, 'REQUEST_ACCESS', message); }
function object(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Object.keys(value).some(key => !keys.includes(key))) invalid('Проверьте поля обращения: неизвестные параметры не принимаются.');
}
function text(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) invalid(`${label}: заполните поле, не более ${max} символов.`);
  return value.trim();
}
function id(value: unknown): string {
  if (typeof value !== 'string' || !/^[\p{L}\p{N}_.:/-]{1,256}$/u.test(value)) invalid('Некорректный идентификатор записи.');
  return value;
}
function submissionId(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) invalid('Идентификатор отправки должен иметь формат UUID. Откройте новую форму обращения.');
  return value.toLowerCase();
}
export function requestCalendarDay(now: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Oral', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
}
function calendarDay(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(`${value}T00:00:00Z`)) || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) invalid('Укажите существующую календарную дату.');
  return value;
}
function activeHouse(state: WorkspaceState, entityId: string): boolean {
  const entity = state.entities.find(item => item.id === entityId);
  return !!entity && isServicedObject(state, entityId) && entity.status !== 'archived';
}
function documentRequest(record: Pick<HouseRequest, 'kind'>): boolean { return ['protocol_copy', 'financial_documents'].includes(record.kind); }

export function canSubmitRequest(state: WorkspaceState, session: WorkspaceSession, entityId: string, now = new Date().toISOString()): boolean {
  return !!currentParticipantId(session) && (session.isOwner || session.membership?.role !== 'public') && activeHouse(state, entityId) && permitted(state, session, entityId, 'overview', 'read', now);
}
function memberSession(session: WorkspaceSession, member: WorkspaceMembership): WorkspaceSession {
  return { ...session, principalId: member.principalId, email: member.email, actor: member.email, isOwner: false, membership: member };
}
function handlerEligible(state: WorkspaceState, session: WorkspaceSession, entityId: string, now: string): boolean {
  if (!activeHouse(state, entityId)) return false;
  if (session.isOwner) return true;
  const member = session.membership;
  if (!member || !['operator', 'manager'].includes(member.role) || !member.organizationId) return false;
  const assignment = assignmentForOrganization(state, member.organizationId);
  return !!assignment && isOrganizationAssignmentActive(assignment, now) && permitted(state, session, entityId, 'overview', 'read', now) && permitted(state, session, entityId, 'works', 'edit', now);
}
function isApplicant(record: HouseRequest, session: WorkspaceSession): boolean {
  return !!record.applicantPrincipalId && record.applicantPrincipalId === session.principalId && record.applicantId === currentParticipantId(session);
}
function isHandler(state: WorkspaceState, record: HouseRequest, session: WorkspaceSession, now: string): boolean {
  return record.assigneeId === currentParticipantId(session) && record.assigneePrincipalId === session.principalId && record.assigneeOrganizationId === (session.isOwner ? null : session.membership?.organizationId || null) && handlerEligible(state, session, record.entityId, now);
}
export function canReadRequest(state: WorkspaceState, session: WorkspaceSession, record: HouseRequest, now = new Date().toISOString()): boolean {
  if (!currentParticipantId(session) || !session.isOwner && session.membership?.role === 'public' || !permitted(state, session, record.entityId, 'overview', 'read', now)) return false;
  return session.isOwner || isApplicant(record, session) || isHandler(state, record, session, now);
}
export function requestPermissions(state: WorkspaceState, session: WorkspaceSession, record: HouseRequest, now = new Date().toISOString()): RequestPermissions {
  const visible = canReadRequest(state, session, record, now), applicant = visible && isApplicant(record, session), handler = visible && isHandler(state, record, session, now);
  const active = ['in_progress', 'needs_info'].includes(record.status), house = activeHouse(state, record.entityId);
  return {
    assign: visible && session.isOwner && house && ['submitted', 'in_progress', 'needs_info'].includes(record.status),
    reviewBasis: handler && documentRequest(record) && active && record.applicantPrincipalId !== session.principalId,
    requestInfo: handler && active,
    supplement: applicant && house && record.status === 'needs_info',
    respond: handler && active && (!documentRequest(record) || record.basisDecision === 'confirmed' && record.applicantPrincipalId !== session.principalId),
    close: applicant && record.status === 'answered',
    reopen: applicant && house && ['answered', 'closed'].includes(record.status),
  };
}
export function requestTeamResponse(state: WorkspaceState, session: WorkspaceSession, entityId: string, members: WorkspaceMembership[], now = new Date().toISOString()): RequestTeamResponse {
  if (!session.isOwner || !activeHouse(state, entityId)) denied('Назначение обработчика доступно владельцу пространства для действующего дома.');
  const participants: RequestTeamResponse['participants'] = [{ id: 'owner', label: 'Владелец пространства', organizationId: null, organizationName: '' }];
  for (const member of members) {
    if (member.workspaceId !== session.workspaceId || member.principalId === session.ownerId || member.revokedAt || !isAccessPeriodActive(member.validFrom, member.validTo, now) || participants.some(item => item.id === member.id)) continue;
    if (!handlerEligible(state, memberSession(session, member), entityId, now)) continue;
    participants.push({ id: member.id, label: member.email, organizationId: member.organizationId, organizationName: state.entities.find(item => item.id === member.organizationId)?.name || '' });
  }
  return { entityId, participants: participants.sort((a, b) => a.label.localeCompare(b.label, 'ru')) };
}

function ruleSnapshot(kind: RequestKind, now: string): RequestRuleSnapshot | null {
  if (kind === 'protocol_copy') return {
    ruleId: 'housing-meeting-protocol-copy', title: 'Предоставление копии протокола собрания', sourceUrl: 'https://adilet.zan.kz/rus/docs/Z970000094_',
    article: 'Закон РК «О жилищных отношениях», статья 42, пункт 17', period: 'В течение пяти рабочих дней по письменному требованию', capturedAt: now,
    applicability: 'Письменное требование собственника квартиры, нежилого помещения, парковочного места, кладовки либо жилищной инспекции. Статус заявителя, дату получения требования, рабочий календарь и конкретный срок проверяет ответственный.', calculation: 'manual',
  };
  if (kind === 'financial_documents') return {
    ruleId: 'housing-financial-documents-request', title: 'Предоставление финансовых документов', sourceUrl: 'https://adilet.zan.kz/rus/docs/Z970000094_',
    article: 'Закон РК «О жилищных отношениях»: статья 51-1(5)(12); для управляющей компании — статья 51-5(2)(10); для КСК — статья 51-6', period: 'В течение одного месяца по письменному требованию собственника', capturedAt: now,
    applicability: 'Письменное требование собственника квартиры, нежилого помещения, парковочного места или кладовки. Нужно установить надлежащего ответственного, полномочия получателя, дату получения и допустимый состав копий с учётом персональных данных. Доступ в QALA сам по себе не подтверждает эти условия.', calculation: 'manual',
  };
  return null;
}
function inputValue(state: WorkspaceState, session: WorkspaceSession, raw: RequestInput, now: string): RequestInput {
  object(raw, INPUT_KEYS); const entityId = id(raw.entityId);
  if (!canSubmitRequest(state, session, entityId, now)) denied('Обращение можно направить только по доступному действующему дому.');
  if (!KINDS.includes(raw.kind)) invalid('Выберите вид обращения.');
  if (getServicedObjectScopeId(state, entityId) === entityId && !['building','geo_building'].includes(state.entities.find(item=>item.id===entityId)!.typeId) && !['general','maintenance'].includes(raw.kind)) invalid('Для отдельного нежилого объекта доступны общие и технические обращения; жилищные правовые сроки к нему автоматически не применяются.');
  if (!['owner', 'representative', 'tenant', 'other'].includes(raw.applicantRelation)) invalid('Укажите ваше отношение к дому.');
  return { entityId, kind: raw.kind, title: text(raw.title, 'Тема', 180), text: text(raw.text, 'Содержание', 6000), applicantRelation: raw.applicantRelation, relationBasis: text(raw.relationBasis, 'Основание обращения', 2000) };
}
function historyEntry(session: WorkspaceSession, record: HouseRequest, kind: RequestHistoryKind, value: string, now: string): RequestHistoryEntry {
  return { id: `request-history-${crypto.randomUUID()}`, kind, at: now, text: value, actorRole: isApplicant(record, session) ? 'applicant' : session.isOwner ? 'owner' : 'handler', actorLabel: session.actor, actorPrincipalId: session.principalId, actorParticipantId: currentParticipantId(session) };
}
function appendEvent(next: RequestWorkspace, previous: HouseRequest | undefined, record: HouseRequest, session: WorkspaceSession, kind: RequestHistoryKind, now: string): void {
  const recipientIds = [...new Set(['owner', record.applicantId, record.assigneeId, previous?.assigneeId].filter((item): item is string => !!item && item !== currentParticipantId(session)))];
  if (!recipientIds.length) return;
  next.requestEvents = [...(next.requestEvents || []), { id: `request-notice-${crypto.randomUUID()}`, requestId: record.id, entityId: record.entityId, requestVersion: record.version, kind, recipientIds, at: now }];
}
function audit(next: RequestWorkspace, session: WorkspaceSession, record: HouseRequest, action: string, now: string): void {
  next.audit.push({ id: `audit-${crypto.randomUUID()}`, entityId: record.entityId, action, description: 'Сохранено изменение приватного обращения по дому.', actor: session.actor, at: now, current: { id: record.id, status: record.status, version: record.version } });
}
function ensureVersion(raw: unknown, record: HouseRequest): void {
  if (!Number.isSafeInteger(raw) || Number(raw) < 1) invalid('Укажите версию обращения.');
  if (raw !== record.version) throw new ApiError(409, 'CONFLICT', 'Обращение уже изменено. Сверьте текущую версию; введённый текст ещё не сохранён.');
}
function recordForMutation(state: RequestWorkspace, session: WorkspaceSession, recordId: unknown, now: string): HouseRequest {
  const record = (state.requests || []).find(item => item.id === id(recordId));
  if (!record || !canReadRequest(state, session, record, now)) throw new ApiError(404, 'REQUEST_NOT_FOUND', 'Обращение не найдено или больше не доступно.');
  return record;
}

function responseDocuments(state: RequestWorkspace, session: WorkspaceSession, record: HouseRequest, raw: unknown, applicantMembership: WorkspaceMembership | null | undefined, now: string): { ids: string[]; targets: WorkspaceMembership[] } {
  if (raw === undefined) return { ids: [], targets: [] };
  if (!Array.isArray(raw) || raw.length > 24 || new Set(raw).size !== raw.length) invalid('Выберите до 24 разных документов.');
  const values = raw.map(value => id(value));
  if (!values.length) return { ids: [], targets: [] };
  let applicant: WorkspaceSession;
  const targets: WorkspaceMembership[] = [];
  if (record.applicantPrincipalId === session.ownerId) {
    applicant = { ...session, isOwner: true, principalId: session.ownerId, membership: null };
  } else {
    const member = applicantMembership;
    if (!member || member.id !== record.applicantId || member.workspaceId !== session.workspaceId || member.principalId !== record.applicantPrincipalId || member.revokedAt || !isAccessPeriodActive(member.validFrom, member.validTo, now)) denied('Для ссылки на файл заявитель должен сохранять действующий доступ именно через представительство, из которого подано обращение. Можно сохранить текстовый ответ без вложений.');
    applicant = memberSession(session, member); targets.push(member);
  }
  if (!canReadRequest(state, applicant, record, now)) denied('Заявитель больше не имеет доступа к обращению. Можно сохранить текстовый ответ без вложений.');
  for (const value of values) {
    const document = state.documents.find(item => item.id === value);
    if (!document || getServicedObjectScopeId(state, document.entityId) !== record.entityId || !canReadDocument(state, session, document, now) || !canReadDocument(state, applicant, document, now)) denied('Документ недоступен заявителю или обработчику либо относится к другому дому. Ссылка не расширяет права доступа.');
    if (!document.fileKey || document.demo) invalid('К ответу можно приложить только ранее загруженный исходный файл.');
  }
  return { ids: values, targets };
}

export function applyRequestMutation(state: RequestWorkspace, session: WorkspaceSession, mutation: RequestMutation, members: WorkspaceMembership[] = [], now = new Date().toISOString(), applicantMembership?: WorkspaceMembership | null): { state: RequestWorkspace; targetMemberships: WorkspaceMembership[] } {
  if (!mutation || typeof mutation !== 'object' || Array.isArray(mutation) || typeof mutation.action !== 'string' || !Object.hasOwn(ACTION_KEYS, mutation.action)) invalid('Неизвестное действие с обращением.');
  object(mutation, ACTION_KEYS[mutation.action]);
  if (mutation.action === 'request.inbox.read') {
    if (typeof mutation.id !== 'string' || !mutation.id || mutation.id.length > 500 || typeof mutation.read !== 'boolean') invalid('Проверьте параметры отметки уведомления.');
    const notice = requestMeta(state, session, now).inbox.items.find(item => item.id === mutation.id);
    if (!notice) throw new ApiError(404, 'REQUEST_NOTICE', 'Уведомление не найдено или больше не доступно.');
    const participantId = currentParticipantId(session), previous = state.requestReceipts?.find(item => item.participantId === participantId && item.notificationId === notice.id);
    if (!!previous?.readAt === mutation.read) return { state, targetMemberships: [] };
    const receipt: RequestReceipt = { id: previous?.id || `request-receipt-${crypto.randomUUID()}`, entityId: notice.entityId, participantId, notificationId: notice.id, readAt: mutation.read ? now : null };
    return { state: { ...state, revision: state.revision + 1, requestReceipts: previous ? (state.requestReceipts || []).map(item => item.id === previous.id ? receipt : item) : [...(state.requestReceipts || []), receipt] }, targetMemberships: [] };
  }
  if (mutation.action === 'request.submit') {
    if (mutation.version !== 0) invalid('Новое обращение должно иметь начальную версию 0.');
    const value = inputValue(state, session, mutation.input, now);
    const key = mutation.clientSubmissionId === undefined ? undefined : submissionId(mutation.clientSubmissionId);
    if (key) {
      const existing = (state.requests || []).find(record => isApplicant(record, session) && record.submissionId === key);
      if (existing) {
        if (INPUT_KEYS.some(field => existing[field as keyof RequestInput] !== value[field as keyof RequestInput])) throw new ApiError(409, 'REQUEST_SUBMISSION_CONFLICT', 'Эта отправка уже создала обращение с другим содержанием. Сверьте существующее обращение. Для отдельного вопроса закройте форму и создайте новое обращение.');
        return { state, targetMemberships: [] };
      }
    }
    const record: HouseRequest = { ...value, id: `request-${crypto.randomUUID()}`, status: 'submitted', version: 1, createdAt: now, updatedAt: now,
      applicantId: currentParticipantId(session), applicantPrincipalId: session.principalId, applicantLabel: session.actor,
      ...(key ? { submissionId: key } : {}),
      assigneeId: null, assigneePrincipalId: null, assigneeLabel: null, assigneeOrganizationId: null,
      dueDate: null, deadlineBasis: '', basisDecision: documentRequest(value) ? 'pending' : 'not_required', basisReason: '', ruleSnapshot: ruleSnapshot(value.kind, now), history: [] };
    record.history.push(historyEntry(session, record, 'submitted', value.text, now));
    const next: RequestWorkspace = { ...state, revision: state.revision + 1, requests: [...(state.requests || []), record], audit: [...state.audit] };
    appendEvent(next, undefined, record, session, 'submitted', now); audit(next, session, record, mutation.action, now);
    return { state: next, targetMemberships: [] };
  }
  const previous = recordForMutation(state, session, mutation.id, now); ensureVersion(mutation.version, previous);
  const rights = requestPermissions(state, session, previous, now), record = structuredClone(previous), targets: WorkspaceMembership[] = [];
  let kind: RequestHistoryKind, value: string, attachedDocumentIds: string[] | undefined;
  if (mutation.action === 'request.assign') {
    if (!rights.assign) denied();
    const selected = id(mutation.assigneeId), participant = requestTeamResponse(state, session, previous.entityId, members, now).participants.find(item => item.id === selected);
    if (!participant) invalid('Обработчик больше не имеет действующих полномочий на дом. Обновите список.');
    const member = selected === 'owner' ? null : members.find(item => item.id === selected)!;
    record.assigneeId = selected; record.assigneePrincipalId = member?.principalId || session.ownerId; record.assigneeLabel = participant.label; record.assigneeOrganizationId = participant.organizationId;
    record.dueDate = calendarDay(mutation.dueDate); if (record.dueDate < requestCalendarDay(record.createdAt)) invalid('Срок ответа не может предшествовать получению обращения.');
    record.deadlineBasis = text(mutation.deadlineBasis, 'Основание срока', 2000); value = text(mutation.reason, 'Основание назначения', 2000);
    record.status = 'in_progress'; record.basisDecision = documentRequest(record) ? 'pending' : 'not_required'; record.basisReason = ''; kind = 'assigned';
    if (member) targets.push(member);
  } else if (mutation.action === 'request.basis.review') {
    if (!rights.reviewBasis) denied('Основание проверяет назначенный обработчик, который не является заявителем.');
    if (!['confirmed', 'insufficient'].includes(mutation.decision)) invalid('Выберите результат проверки основания.');
    value = text(mutation.reason, 'Основание решения', 2000); record.basisDecision = mutation.decision; record.basisReason = value;
    record.status = mutation.decision === 'insufficient' ? 'needs_info' : 'in_progress'; kind = mutation.decision === 'confirmed' ? 'basis_confirmed' : 'basis_insufficient';
  } else if (mutation.action === 'request.info') {
    if (!rights.requestInfo) denied(); value = text(mutation.text, 'Требуемые сведения', 6000); record.status = 'needs_info'; kind = 'info_requested';
    if (documentRequest(record)) { record.basisDecision = 'pending'; record.basisReason = ''; }
  } else if (mutation.action === 'request.supplement') {
    if (!rights.supplement) denied(); value = text(mutation.text, 'Дополнение заявителя', 6000); record.status = record.assigneeId ? 'in_progress' : 'submitted'; kind = 'supplemented';
    if (documentRequest(record)) { record.basisDecision = 'pending'; record.basisReason = ''; }
  } else if (mutation.action === 'request.respond') {
    if (!rights.respond) denied(documentRequest(record) ? 'Для ответа сначала независимо подтвердите основание получения документов.' : undefined);
    const attachments = responseDocuments(state, session, record, mutation.documentIds, applicantMembership, now);
    attachedDocumentIds = attachments.ids; targets.push(...attachments.targets);
    value = text(mutation.text, 'Ответ', 6000); record.status = 'answered'; kind = 'responded';
  } else if (mutation.action === 'request.close') {
    if (!rights.close) denied(); value = text(mutation.text, 'Комментарий заявителя', 2000); record.status = 'closed'; kind = 'closed';
  } else {
    if (!rights.reopen) denied(); value = text(mutation.text, 'Причина возобновления', 2000); record.status = record.assigneeId ? 'in_progress' : 'submitted'; kind = 'reopened';
    if (documentRequest(record)) { record.basisDecision = 'pending'; record.basisReason = ''; }
  }
  record.version++; record.updatedAt = now;
  const entry = historyEntry(session, record, kind, value, now);
  if (kind === 'assigned') { entry.assigneeId = record.assigneeId!; entry.assigneeLabel = record.assigneeLabel!; entry.dueDate = record.dueDate!; entry.deadlineBasis = record.deadlineBasis; }
  if (kind === 'responded') entry.documentIds = attachedDocumentIds || [];
  record.history.push(entry);
  const next: RequestWorkspace = { ...state, revision: state.revision + 1, requests: (state.requests || []).map(item => item.id === record.id ? record : item), audit: [...state.audit] };
  appendEvent(next, previous, record, session, kind, now); audit(next, session, record, mutation.action, now);
  return { state: next, targetMemberships: targets };
}

/** Identity fields and other people's receipts never cross the server boundary. */
export function requestProjection(state: RequestWorkspace, session: WorkspaceSession, now = new Date().toISOString()): HouseRequest[] {
  const readableDocuments = new Set(state.documents.filter(document => canReadDocument(state, session, document, now)).map(document => document.id));
  return (state.requests || []).filter(record => canReadRequest(state, session, record, now)).map(record => {
    const result = structuredClone(record); delete result.applicantPrincipalId; delete result.assigneePrincipalId; delete result.submissionId;
    if (!session.isOwner && !isApplicant(record, session)) { result.applicantId = ''; result.applicantLabel = 'Заявитель'; }
    result.history = result.history.map(entry => {
      delete entry.actorPrincipalId; delete entry.actorParticipantId;
      if (!session.isOwner) entry.actorLabel = entry.actorRole === 'applicant' ? 'Заявитель' : entry.actorRole === 'owner' ? 'Владелец пространства' : 'Назначенный обработчик';
      if (entry.documentIds) { const previous = entry.documentIds; entry.documentIds = previous.filter(value => readableDocuments.has(value)); if (entry.documentIds.length !== previous.length) { entry.documentsRestricted = true; result.documentsRestricted = true; } }
      return entry;
    });
    return result;
  });
}
const DETAILS: Record<RequestHistoryKind, string> = {
  submitted: 'Новое обращение зарегистрировано в QALA. Назначьте обработчика и срок с основанием.',
  assigned: 'Обновлены обработчик и рабочий срок обращения. Проверьте текущее назначение.',
  basis_confirmed: 'Обработчик зарегистрировал проверку основания заявителя. Это не подтверждает передачу документов.',
  basis_insufficient: 'Для проверки основания нужны дополнительные сведения. Откройте обращение и пояснение обработчика.',
  info_requested: 'Назначенный обработчик запросил дополнительные сведения по обращению.',
  supplemented: 'Заявитель добавил сведения. Обработчику нужно проверить дополнение.',
  responded: 'В обращении сохранён ответ. Ознакомьтесь с ним и завершите обращение либо укажите, что нужно уточнить.',
  closed: 'Заявитель завершил обращение. Ответ и предыдущие действия сохранены.',
  reopened: 'Заявитель возобновил обращение с пояснением. Проверьте дальнейшие действия.',
};
export function requestMeta(state: RequestWorkspace, session: WorkspaceSession, now = new Date().toISOString()): RequestMeta {
  const result: RequestMeta = { createEntityIds: state.entities.filter(item => canSubmitRequest(state, session, item.id, now)).map(item => item.id), permissions: {}, generatedAt: now, inbox: { items: [], unreadCount: 0, generatedAt: now } };
  const participant = currentParticipantId(session), visible = new Map((state.requests || []).filter(record => canReadRequest(state, session, record, now)).map(record => [record.id, record]));
  for (const record of visible.values()) result.permissions[record.id] = requestPermissions(state, session, record, now);
  if (!participant) return result;
  const receipts = new Map((state.requestReceipts || []).filter(item => item.participantId === participant).map(item => [item.notificationId, item.readAt]));
  const seen = new Set<string>();
  for (const event of state.requestEvents || []) {
    if (!event.recipientIds.includes(participant) || seen.has(event.id)) continue;
    const record = visible.get(event.requestId); if (!record || record.entityId !== event.entityId) continue;
    const actionable = event.requestVersion === record.version && Object.values(result.permissions[record.id]).some(Boolean);
    result.inbox.items.push({ id: event.id, requestId: record.id, entityId: record.entityId, kind: event.kind, title: record.title, detail: actionable ? DETAILS[event.kind] : 'Событие сохранено в истории обращения. Текущее состояние указано в карточке.', at: event.at, readAt: receipts.get(event.id) || null, actionable, severity: ['basis_insufficient', 'info_requested', 'reopened'].includes(event.kind) ? 'warning' : event.kind === 'closed' ? 'success' : 'info' });
    seen.add(event.id);
  }
  const today = requestCalendarDay(now), horizon = new Date(Date.parse(`${today}T12:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
  for (const record of visible.values()) {
    if (!record.dueDate || !['in_progress', 'needs_info'].includes(record.status) || record.dueDate > horizon || !(session.isOwner || isHandler(state, record, session, now))) continue;
    const kind: RequestNotice['kind'] = record.dueDate < today ? 'overdue' : 'due_soon';
    const assignment = record.history.filter(entry => entry.kind === 'assigned').at(-1)?.id || String(record.version);
    const noticeId = `request-due:${record.id}:${kind}:${record.dueDate}:${assignment}`;
    result.inbox.items.push({ id: noticeId, requestId: record.id, entityId: record.entityId, kind, title: record.title, detail: kind === 'overdue' ? 'Указанный рабочий срок обращения прошёл. Проверьте основание срока и дальнейшие действия.' : 'Приближается указанный рабочий срок обращения.', at: new Date(`${record.dueDate}T00:00:00+05:00`).toISOString(), readAt: receipts.get(noticeId) || null, actionable: Object.values(result.permissions[record.id]).some(Boolean), dueDate: record.dueDate, severity: kind === 'overdue' ? 'danger' : 'warning' });
  }
  const rank = { danger: 0, warning: 1, info: 2, success: 3 };
  result.inbox.items.sort((a, b) => Number(!!a.readAt) - Number(!!b.readAt) || rank[a.severity] - rank[b.severity] || b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
  result.inbox.unreadCount = result.inbox.items.filter(item => !item.readAt).length;
  return result;
}

/** Repository guard: later modules cannot delete or rewrite submitted correspondence/history. */
export function assertRequestsAppendOnly(previous: RequestWorkspace, next: RequestWorkspace): void {
  const after = new Map((next.requests || []).map(record => [record.id, record]));
  const immutable: Array<keyof HouseRequest> = ['id', 'entityId', 'kind', 'title', 'text', 'applicantRelation', 'relationBasis', 'applicantId', 'applicantPrincipalId', 'applicantLabel', 'createdAt', 'ruleSnapshot', 'submissionId'];
  for (const old of previous.requests || []) {
    const record = after.get(old.id);
    if (!record || immutable.some(key => JSON.stringify(old[key]) !== JSON.stringify(record[key])) || old.history.some((entry, index) => JSON.stringify(entry) !== JSON.stringify(record.history[index]))) throw new ApiError(422, 'REQUEST_HISTORY', 'Исходное обращение и ранее сохранённая история должны оставаться неизменными.');
    if (JSON.stringify(old) !== JSON.stringify(record) && (record.version !== old.version + 1 || record.history.length !== old.history.length + 1)) throw new ApiError(422, 'REQUEST_HISTORY', 'Изменение обращения должно добавлять одну новую версию истории.');
  }
  const events = new Map((next.requestEvents || []).map(event => [event.id, event]));
  for (const old of previous.requestEvents || []) if (JSON.stringify(events.get(old.id)) !== JSON.stringify(old)) throw new ApiError(422, 'REQUEST_HISTORY', 'Сохранённые события обращения должны оставаться неизменными.');
}
export function validateStoredRequests(state: RequestWorkspace, visit?:StoredRecordVisitor): void {
  for (const collection of [state.requests, state.requestEvents, state.requestReceipts]) if (collection !== undefined && !Array.isArray(collection)) invalid('Сохранённый раздел обращений имеет некорректную структуру.');
  const requests = state.requests || [], requestIds = new Set<string>(), eventIds = new Set<string>(), receiptKeys = new Set<string>(), submissionKeys = new Set<string>();
  for (const record of requests) {
    visit?.('requests',record?.id);
    if (!record || typeof record !== 'object' || requestIds.has(record.id) || !KINDS.includes(record.kind) || !['submitted', 'in_progress', 'needs_info', 'answered', 'closed'].includes(record.status) || !Array.isArray(record.history) || record.history.length !== record.version || record.history[0]?.kind !== 'submitted' || !record.applicantPrincipalId || !record.applicantId) invalid('Сохранённое обращение имеет некорректную структуру.');
    id(record.id); requestIds.add(record.id);
    if (record.submissionId !== undefined) {
      const key = JSON.stringify([record.applicantPrincipalId, record.applicantId, submissionId(record.submissionId)]);
      if (submissionKeys.has(key)) invalid('Для одного заявителя сохранены повторяющиеся идентификаторы отправки.');
      submissionKeys.add(key);
    }
    const histories = new Set<string>();
    for (const entry of record.history) {
      if (!entry || histories.has(entry.id) || !HISTORY_KINDS.includes(entry.kind) || !entry.actorPrincipalId) invalid('Сохранённая история обращения некорректна.'); histories.add(entry.id);
      if (entry.documentIds !== undefined) { if (!Array.isArray(entry.documentIds) || entry.documentIds.length > 24 || new Set(entry.documentIds).size !== entry.documentIds.length || entry.kind !== 'responded') invalid('Ссылки на документы ответа некорректны.'); entry.documentIds.forEach(id); }
    }
    if (record.dueDate !== null) calendarDay(record.dueDate);
  }
  for (const event of state.requestEvents || []) {
    visit?.('requestEvents',event?.id);
    const request = requests.find(record => record.id === event.requestId);
    if (!request || eventIds.has(event.id) || event.entityId !== request.entityId || !Number.isSafeInteger(event.requestVersion) || event.requestVersion < 1 || event.requestVersion > request.version || !HISTORY_KINDS.includes(event.kind) || !Array.isArray(event.recipientIds) || new Set(event.recipientIds).size !== event.recipientIds.length || event.recipientIds.some(value => typeof value !== 'string' || !value)) invalid('Сохранённое событие обращения некорректно.');
    eventIds.add(event.id);
  }
  for (const receipt of state.requestReceipts || []) {
    visit?.('requestReceipts',receipt?.id);
    const key = JSON.stringify([receipt.participantId, receipt.notificationId]);
    if (!receipt.participantId || !receipt.notificationId || receiptKeys.has(key) || receipt.readAt !== null && !Number.isFinite(Date.parse(receipt.readAt))) invalid('Сохранённая отметка обращения некорректна.'); receiptKeys.add(key);
  }
}
