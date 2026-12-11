import type { WorkspaceState, StoredRecordVisitor } from './contracts.ts';
import type { WorkspaceMembership, WorkspaceSession } from './membership-contracts.ts';
import type { MandateEvent, MandateHistoryEntry, MandateHistoryKind, MandateInput, MandateMeta, MandateMutation, MandatePermissions, MandateReceipt, MandateRecord, MandateTermState } from './mandate-contracts.ts';
import { mandateFunctionLabels } from './mandate-contracts.ts';
import { ApiError } from './api-error.ts';
import { isAccessPeriodActive } from './access.ts';
import { isHouseEntity } from './house-scope.ts';
import { getServicedObjectScopeId, isServicedObject } from './serviced-object.ts';
import { organizationAssignmentAllows } from './organization-assignments.ts';
import { canReadDocument, permitted } from './workspace-policy.ts';
import { currentParticipantId } from './work-participants.ts';

export type MandateWorkspace = WorkspaceState & { mandates?: MandateRecord[]; mandateEvents?: MandateEvent[]; mandateReceipts?: MandateReceipt[] };
const INPUT_KEYS: Array<keyof MandateInput> = ['subjectId', 'organizationId', 'houseIds', 'functionKind', 'basisKind', 'basisDetails', 'basisDate', 'validFrom', 'validTo', 'scope', 'restrictions', 'documentIds', 'multiHouseBasis', 'delegationBasis', 'actingReason', 'actingCouncilBasis', 'parentPowerEndsOn'];
const ACTION_KEYS: Record<MandateMutation['action'], string[]> = {
  'mandate.create': ['action', 'version', 'input', 'clientSubmissionId'],
  'mandate.update': ['action', 'id', 'version', 'input'], 'mandate.submit': ['action', 'id', 'version'],
  'mandate.review': ['action', 'id', 'version', 'decision', 'reason'],
  'mandate.terminate': ['action', 'id', 'version', 'date', 'reason', 'documentIds'], 'mandate.inbox.read': ['action', 'id', 'read'],
};
const HISTORY: MandateHistoryKind[] = ['created', 'updated', 'submitted', 'checked', 'returned', 'terminated'];
function invalid(message: string): never { throw new ApiError(422, 'MANDATE_VALIDATION', message); }
function denied(message = 'Нет полномочий для этого действия с основанием.'): never { throw new ApiError(403, 'MANDATE_ACCESS', message); }
function object(value: unknown, keys: readonly string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Object.keys(value).some(key => !keys.includes(key))) invalid('Неизвестные поля основания не принимаются. Автор и результат проверки определяются сервером.');
}
function text(value: unknown, label: string, max = 2000, required = false): string {
  if (typeof value !== 'string' || value.length > max || value.includes('\0') || required && !value.trim()) invalid(`${label}: ${required ? 'заполните поле, ' : ''}не более ${max} символов.`);
  return value.trim();
}
function id(value: unknown): string {
  if (typeof value !== 'string' || !/^[\p{L}\p{N}_.:/-]{1,256}$/u.test(value)) invalid('Некорректный идентификатор основания или связанной записи.');
  return value;
}
function ids(value: unknown, label: string, max: number, required = false): string[] {
  if (!Array.isArray(value) || value.length > max || required && !value.length || new Set(value).size !== value.length) invalid(`${label}: выберите ${required ? 'от одного до' : 'не более'} ${max} разных записей.`);
  return value.map(id);
}
export function mandateCalendarDay(now: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Oral', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
}
export function mandateCalendarDate(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(`${value}T00:00:00Z`)) || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value || value < '1900-01-01' || value > '2199-12-31') invalid('Укажите существующую календарную дату в пределах 1900–2199 годов.');
  return value;
}
/** Calendar arithmetic clamps to the final day of the target month (29 February, 31 August). */
export function addMandateCalendarMonths(day: string, months: number): string {
  mandateCalendarDate(day);
  const [year, month, date] = day.split('-').map(Number), target = new Date(Date.UTC(year, month - 1 + months, 1));
  const finalDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(date, finalDay));
  return target.toISOString().slice(0, 10);
}
function activeHouse(state: WorkspaceState, houseId: string): boolean { return state.entities.some(item => item.id === houseId && isServicedObject(state, houseId) && item.status !== 'archived'); }
function memberSession(session: WorkspaceSession, member: WorkspaceMembership): WorkspaceSession { return { ...session, principalId: member.principalId, email: member.email, actor: member.email, membership: member, isOwner: false }; }
function ownerSession(session: WorkspaceSession): WorkspaceSession { return { ...session, principalId: session.ownerId, isOwner: true, membership: null }; }
function activeMember(session: WorkspaceSession, member: WorkspaceMembership | null | undefined, now: string): member is WorkspaceMembership {
  return !!member && member.workspaceId === session.workspaceId && member.principalId !== session.ownerId && !member.revokedAt && member.role !== 'public' && isAccessPeriodActive(member.validFrom, member.validTo, now);
}
function currentSubject(record: Pick<MandateRecord, 'subjectId' | 'subjectPrincipalId'>, session: WorkspaceSession): boolean { return record.subjectPrincipalId === session.principalId && record.subjectId === currentParticipantId(session); }
function subjectScope(state: WorkspaceState, session: WorkspaceSession, input: Pick<MandateInput, 'organizationId' | 'houseIds' | 'functionKind'>, now: string): boolean {
  if (!session.isOwner && session.membership?.organizationId !== input.organizationId) return false;
  if (!state.entities.some(item => item.id === input.organizationId && item.typeId === 'organization' && item.status !== 'archived')) return false;
  return input.houseIds.length > 0 && input.houseIds.every(house => activeHouse(state, house) && (input.functionKind === 'representative' || state.entities.some(item=>item.id===house&&isHouseEntity(item))) && permitted(state, session, house, 'overview', 'read', now) && organizationAssignmentAllows(state, input.organizationId, house, 'overview', now));
}
export function canReadMandate(state: MandateWorkspace, session: WorkspaceSession, record: MandateRecord, now = new Date().toISOString()): boolean {
  if (session.isOwner) return session.principalId === session.ownerId || session.platformAdmin === true;
  return activeMember(session, session.membership, now) && currentSubject(record, session) && subjectScope(state, session, record, now);
}
/** Returns a session from freshly loaded membership, never from client-provided identities. */
function subjectSession(state: MandateWorkspace, session: WorkspaceSession, input: MandateInput, member: WorkspaceMembership | null | undefined, now: string, expectedPrincipal?: string): { session: WorkspaceSession; targets: WorkspaceMembership[] } {
  if (input.subjectId === 'owner') {
    if (!session.isOwner || expectedPrincipal && expectedPrincipal !== session.ownerId) denied('Материалы владельца готовит сам владелец. Независимого проверяющего для них в текущей модели нет.');
    const owner = ownerSession(session); if (!subjectScope(state, owner, input, now)) denied('Выберите действующую организацию и её разрешённые дома.');
    return { session: owner, targets: [] };
  }
  if (!activeMember(session, member, now) || member.id !== input.subjectId || expectedPrincipal && member.principalId !== expectedPrincipal || !session.isOwner && (member.principalId !== session.principalId || member.id !== session.membership?.id)) denied('Субъект должен быть действующим участником выбранной организации. Участник подаёт только свои материалы.');
  const subject = memberSession(session, member);
  if (!subjectScope(state, subject, input, now)) denied('Каждый выбранный дом должен входить в текущую личную область субъекта и закрепление его организации.');
  return { session: subject, targets: [member] };
}
function normalizeInput(raw: MandateInput, strict: boolean): MandateInput {
  object(raw, INPUT_KEYS);
  const value: MandateInput = {
    subjectId: id(raw.subjectId), organizationId: id(raw.organizationId), houseIds: ids(raw.houseIds, 'Дома', 100, true), functionKind: raw.functionKind,
    basisKind: raw.basisKind, basisDetails: text(raw.basisDetails, 'Вид и реквизиты основания', 3000, strict),
    basisDate: raw.basisDate === '' && !strict ? '' : mandateCalendarDate(raw.basisDate), validFrom: raw.validFrom === '' && !strict ? '' : mandateCalendarDate(raw.validFrom),
    validTo: raw.validTo === null ? null : mandateCalendarDate(raw.validTo), scope: text(raw.scope, 'Объём полномочий', 3000, strict), restrictions: text(raw.restrictions, 'Ограничения', 3000),
    documentIds: ids(raw.documentIds, 'Документы', 24, strict), multiHouseBasis: text(raw.multiHouseBasis, 'Основание полномочий по нескольким домам', 3000, strict && raw.houseIds.length > 1),
    delegationBasis: text(raw.delegationBasis, 'Основание делегирования', 3000), actingReason: text(raw.actingReason, 'Причина временного исполнения', 2000), actingCouncilBasis: text(raw.actingCouncilBasis, 'Членство в совете и решение', 2000),
    parentPowerEndsOn: raw.parentPowerEndsOn === null ? null : mandateCalendarDate(raw.parentPowerEndsOn),
  };
  if (!Object.hasOwn(mandateFunctionLabels, value.functionKind) || !['meeting', 'council_decision', 'power_of_attorney', 'other'].includes(value.basisKind)) invalid('Выберите предусмотренные вид функции и вид основания.');
  if (value.basisDate && value.validFrom && value.validFrom < value.basisDate) invalid('Начало периода не может предшествовать дате решения или выдачи. Проверьте историческое основание.');
  if (value.validTo && value.validFrom && value.validTo < value.validFrom) invalid('Окончание периода не может предшествовать началу.');
  if (value.basisKind === 'power_of_attorney') {
    if (strict && !value.basisDate) invalid('Для доверенности обязательна дата выдачи.');
    if (strict && !value.validTo) value.validTo = addMandateCalendarMonths(value.basisDate, 12);
    if (value.basisDate && value.validTo && value.validTo > addMandateCalendarMonths(value.basisDate, 36)) invalid('Срок доверенности не может превышать три календарных года от выдачи.');
    if (value.parentPowerEndsOn && value.validTo && value.validTo > value.parentPowerEndsOn) invalid('Передоверие не может действовать дольше исходной доверенности.');
  } else if (value.parentPowerEndsOn) invalid('Предел исходной доверенности применяется только к доверенности.');
  if (value.validTo && value.validFrom && value.validTo < value.validFrom) invalid('Окончание периода, включая срок доверенности по умолчанию, не может предшествовать началу.');
  if (strict && !value.validTo) invalid('Укажите окончание периода. Для доверенности без срока применяется один календарный год от выдачи.');
  if (value.functionKind === 'acting_chair') {
    if (strict && (!value.actingReason || !value.actingCouncilBasis)) invalid('Укажите невозможность исполнения председателем более 15 календарных дней, членство и.о. в совете и решение совета.');
    if (strict && value.basisKind !== 'council_decision') invalid('Для и.о. укажите решение совета, из членов которого он выбран.');
    if (value.validFrom && value.validTo && value.validTo > addMandateCalendarMonths(value.validFrom, 6)) invalid('И.о. действует до избрания нового председателя и не более шести календарных месяцев.');
  }
  if (['chair', 'council', 'auditor'].includes(value.functionKind) && value.validFrom && value.validTo && value.validTo > addMandateCalendarMonths(value.validFrom, 36)) invalid('Указанный период превышает три календарных года. Исторические сроки автоматически не продлеваются.');
  if (strict && value.basisKind === 'council_decision' && value.functionKind === 'chair' && !value.delegationBasis) invalid('Для избрания председателя решением совета укажите основание делегирования собранием. Сам протокол совета недостаточен.');
  return value;
}
function documents(state: MandateWorkspace, actor: WorkspaceSession, subject: WorkspaceSession, input: Pick<MandateInput, 'houseIds'>, raw: unknown, now: string): string[] {
  const values = ids(raw, 'Документы', 24);
  for (const documentId of values) {
    const document = state.documents.find(item => item.id === documentId), house = document && getServicedObjectScopeId(state, document.entityId);
    if (!document || !house || !input.houseIds.includes(house) || !canReadDocument(state, actor, document, now) || !canReadDocument(state, subject, document, now)) denied('Документ должен относиться к выбранному дому и быть сейчас доступен субъекту и автору действия. Ссылка не расширяет доступ.');
    if (!document.fileKey || document.demo) invalid('Приложите существующий загруженный оригинал. Учебная карточка или запись без файла не подходит.');
  }
  return values;
}
function intersectingConflict(state: MandateWorkspace, candidate: MandateRecord): boolean {
  if (!candidate.validFrom || !candidate.validTo) return false;
  const candidateEnd = candidate.termination?.date && candidate.termination.date <= candidate.validTo ? candidate.termination.date : candidate.validTo;
  const candidateExclusive = candidate.termination?.date === candidateEnd;
  if (candidateExclusive && candidate.validFrom >= candidateEnd) return false;
  return (state.mandates || []).some(other => {
    if (other.id === candidate.id || other.subjectPrincipalId !== candidate.subjectPrincipalId || !['checked', 'submitted'].includes(other.status) || !other.validFrom || !other.validTo || !other.houseIds.some(house => candidate.houseIds.includes(house))) return false;
    if (!(candidate.functionKind === 'auditor' && ['chair', 'acting_chair', 'council'].includes(other.functionKind) || other.functionKind === 'auditor' && ['chair', 'acting_chair', 'council'].includes(candidate.functionKind))) return false;
    const otherEnd = other.termination?.date && other.termination.date <= other.validTo ? other.termination.date : other.validTo;
    const otherExclusive = other.termination?.date === otherEnd;
    return (otherExclusive ? other.validFrom < otherEnd && candidate.validFrom < otherEnd : candidate.validFrom <= otherEnd) && (candidateExclusive ? other.validFrom < candidateEnd : other.validFrom <= candidateEnd);
  });
}
export function mandateTermState(record: Pick<MandateRecord, 'validFrom' | 'validTo' | 'termination'>, now = new Date().toISOString()): MandateTermState {
  const today = mandateCalendarDay(now);
  if (record.termination && record.termination.date <= today) return 'terminated';
  if (!record.validFrom || today < record.validFrom) return 'future';
  if (record.validTo && today > record.validTo) return 'expired';
  return 'current';
}
export function mandatePermissions(state: MandateWorkspace, session: WorkspaceSession, record: MandateRecord, now = new Date().toISOString(), subjectMembership?: WorkspaceMembership | null): MandatePermissions {
  const visible = canReadMandate(state, session, record, now), active = visible && !record.termination, own = currentSubject(record, session);
  const returnMaterials = active && session.isOwner && !own && record.subjectPrincipalId !== session.principalId && record.status === 'submitted';
  let checkMaterials = false;
  // Unknown or outdated subject grants never promise a positive decision in the interface.
  if (returnMaterials && activeMember(session, subjectMembership, now) && subjectMembership.id === record.subjectId && subjectMembership.principalId === record.subjectPrincipalId) {
    const subject = memberSession(session, subjectMembership);
    if (subjectScope(state, subject, record, now)) {
      try { documents(state, session, subject, record, record.documentIds, now); checkMaterials = true; } catch { /* A negative decision remains available. */ }
    }
  }
  return { edit: active && (session.isOwner || own) && record.status !== 'submitted', submit: active && (session.isOwner || own) && ['draft', 'returned'].includes(record.status), review: returnMaterials || checkMaterials, checkMaterials, returnMaterials, terminate: active && (session.isOwner || own) };
}
function snapshot(record: MandateInput): MandateInput { return Object.fromEntries(INPUT_KEYS.map(key => [key, structuredClone(record[key])])) as unknown as MandateInput; }
function sameInput(a: MandateInput, b: MandateInput): boolean { return INPUT_KEYS.every(key => JSON.stringify(a[key]) === JSON.stringify(b[key])); }
function history(session: WorkspaceSession, kind: MandateHistoryKind, now: string, reason: string): MandateHistoryEntry { return { id: `mandate-history-${crypto.randomUUID()}`, kind, at: now, actorLabel: session.actor, actorPrincipalId: session.principalId, actorParticipantId: currentParticipantId(session), reason }; }
function append(next: MandateWorkspace, record: MandateRecord, session: WorkspaceSession, kind: MandateHistoryKind, now: string): void {
  if (['submitted', 'returned', 'checked', 'terminated'].includes(kind)) {
    const recipients = [...new Set(['owner', record.subjectId])].filter(value => value !== currentParticipantId(session));
    if (recipients.length) next.mandateEvents = [...next.mandateEvents || [], { id: `mandate-notice-${crypto.randomUUID()}`, entityId: record.entityId, mandateId: record.id, mandateVersion: record.version, kind, recipientIds: recipients, at: now }];
  }
  next.audit.push({ id: `audit-${crypto.randomUUID()}`, entityId: record.entityId, action: `mandate.${kind}`, description: 'Сохранено изменение приватного реестра оснований.', actor: session.actor, at: now });
}
function version(value: unknown, record: MandateRecord): void {
  if (!Number.isSafeInteger(value) || Number(value) < 1) invalid('Укажите текущую версию основания.');
  if (value !== record.version) throw new ApiError(409, 'CONFLICT', 'Основание уже изменилось. Введённый текст сохраните в форме и сравните с новой версией перед повторным действием.');
}
function existing(state: MandateWorkspace, session: WorkspaceSession, recordId: unknown, now: string): MandateRecord {
  const record = (state.mandates || []).find(item => item.id === id(recordId));
  if (!record || !canReadMandate(state, session, record, now)) throw new ApiError(404, 'MANDATE_NOT_FOUND', 'Основание не найдено или больше не доступно.');
  return record;
}
/** Every recipient and actor comes from the server session or freshly loaded membership. */
export function applyMandateMutation(state: MandateWorkspace, session: WorkspaceSession, mutation: MandateMutation, subjectMembership?: WorkspaceMembership | null, now = new Date().toISOString()): { state: MandateWorkspace; targetMemberships: WorkspaceMembership[] } {
  if (!mutation || typeof mutation !== 'object' || Array.isArray(mutation) || typeof mutation.action !== 'string' || !Object.hasOwn(ACTION_KEYS, mutation.action)) invalid('Неизвестное действие с основанием.');
  object(mutation, ACTION_KEYS[mutation.action]);
  if (!Number.isFinite(Date.parse(now))) invalid('Некорректное время действия.');
  if (mutation.action === 'mandate.inbox.read') {
    if (typeof mutation.id !== 'string' || mutation.id.length > 500 || typeof mutation.read !== 'boolean') invalid('Проверьте отметку уведомления.');
    const notice = mandateMeta(state, session, now).inbox.items.find(item => item.id === mutation.id);
    if (!notice) throw new ApiError(404, 'MANDATE_NOTICE', 'Уведомление не найдено или больше не доступно.');
    const participantId = currentParticipantId(session), previous = state.mandateReceipts?.find(item => item.participantId === participantId && item.notificationId === notice.id);
    if (!!previous?.readAt === mutation.read) return { state, targetMemberships: [] };
    const event = state.mandateEvents?.find(item => item.id === notice.id);
    // The visible notice follows the current record scope; the private receipt belongs to its original event.
    const receipt: MandateReceipt = { id: previous?.id || `mandate-receipt-${crypto.randomUUID()}`, entityId: event?.entityId || notice.entityId, participantId, notificationId: notice.id, readAt: mutation.read ? now : null };
    return { state: { ...state, revision: state.revision + 1, mandateReceipts: previous ? state.mandateReceipts!.map(item => item.id === previous.id ? receipt : item) : [...state.mandateReceipts || [], receipt] }, targetMemberships: [] };
  }
  if (mutation.action === 'mandate.create') {
    if (mutation.version !== 0 || typeof mutation.clientSubmissionId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(mutation.clientSubmissionId)) invalid('У новой записи должны быть версия 0 и ключ отправки UUID.');
    const value = normalizeInput(mutation.input, false), subject = subjectSession(state, session, value, subjectMembership, now);
    documents(state, session, subject.session, value, value.documentIds, now);
    const key = mutation.clientSubmissionId.toLowerCase(), previous = (state.mandates || []).find(item => item.createdByPrincipalId === session.principalId && item.history[0]?.actorParticipantId === currentParticipantId(session) && item.clientSubmissionId === key);
    if (previous) {
      if (!previous.history[0]?.snapshot || !sameInput(previous.history[0].snapshot, value)) throw new ApiError(409, 'MANDATE_SUBMISSION_CONFLICT', 'Этот ключ уже создал другую запись. Сравните её с формой; отдельное основание создавайте новой формой.');
      return { state, targetMemberships: subject.targets };
    }
    const record: MandateRecord = { ...value, id: `mandate-${crypto.randomUUID()}`, entityId: value.houseIds[0], subjectLabel: value.subjectId === 'owner' ? 'Владелец пространства' : subject.session.actor, subjectPrincipalId: subject.session.principalId,
      status: 'draft', version: 1, createdAt: now, updatedAt: now, createdBy: session.actor, createdByPrincipalId: session.principalId, clientSubmissionId: key, history: [], termination: null };
    record.history.push({ ...history(session, 'created', now, 'Подготовлен черновик основания.'), snapshot: snapshot(record) });
    const next: MandateWorkspace = { ...state, revision: state.revision + 1, mandates: [...state.mandates || [], record], audit: [...state.audit] };
    append(next, record, session, 'created', now); return { state: next, targetMemberships: subject.targets };
  }
  const previous = existing(state, session, mutation.id, now); version(mutation.version, previous);
  const record = structuredClone(previous), rights = mandatePermissions(state, session, previous, now, subjectMembership);
  let entry: MandateHistoryEntry, targets: WorkspaceMembership[] = [];
  if (mutation.action === 'mandate.terminate') {
    if (!rights.terminate) denied();
    const date = mandateCalendarDate(mutation.date), reason = text(mutation.reason, 'Основание прекращения', 3000, true), documentIds = ids(mutation.documentIds, 'Документы прекращения', 24);
    const earliest = previous.basisDate || mandateCalendarDay(previous.createdAt);
    if (date < earliest || date > mandateCalendarDay(now)) invalid('Прекращение фиксируется датой от решения / выдачи (либо создания черновика без даты) до сегодняшнего дня. Будущее назначение можно отменить до начала периода.');
    if (documentIds.length || !session.isOwner) {
      const subject = subjectSession(state, session, previous, subjectMembership, now, previous.subjectPrincipalId); targets = subject.targets;
      documents(state, session, subject.session, previous, documentIds, now);
    }
    record.termination = { date, reason, documentIds }; entry = { ...history(session, 'terminated', now, reason), date, documentIds };
  } else if (mutation.action === 'mandate.review') {
    if (!session.isOwner || previous.subjectPrincipalId === session.principalId || currentSubject(previous, session)) denied('Материалы проверяет владелец, который не является субъектом. Собственные полномочия подтвердить нельзя; независимого проверяющего для владельца нет.');
    if (!rights.review) throw new ApiError(409, 'CONFLICT', 'Решение возможно только для поданной версии материалов без прекращения.');
    if (!['checked', 'returned'].includes(mutation.decision)) invalid('Выберите проверку материалов или возврат.');
    const reason = text(mutation.reason, 'Пояснение решения', 3000, true);
    if (mutation.decision === 'checked') {
      const subject = subjectSession(state, session, previous, subjectMembership, now, previous.subjectPrincipalId); targets = subject.targets;
      normalizeInput(snapshot(record), true); documents(state, session, subject.session, record, record.documentIds, now);
      if (intersectingConflict(state, record)) invalid('Известные пересекающиеся функции ревизора и управления / совета в одном доме требуют исправления периода или прекращения.');
    }
    // Return records the owner's negative decision about the already submitted snapshot.
    // It grants no access and remains possible after the subject loses their technical scope.
    record.status = mutation.decision; entry = { ...history(session, mutation.decision, now, reason), round: record.history.filter(item => item.kind === 'submitted').length };
  } else {
    const subject = subjectSession(state, session, previous, subjectMembership, now, previous.subjectPrincipalId); targets = subject.targets;
    if (mutation.action === 'mandate.update') {
      if (!rights.edit) denied('Поданные материалы сначала возвращаются. Проверенные материалы можно изменить с новой подачей и новой проверкой.');
      const value = normalizeInput(mutation.input, false);
      if (value.subjectId !== previous.subjectId || value.organizationId !== previous.organizationId) invalid('Субъект и организация исторической записи не заменяются. Для другого основания создайте отдельную запись.');
      subjectSession(state, session, value, subjectMembership, now, previous.subjectPrincipalId);
      documents(state, session, subject.session, value, value.documentIds, now);
      Object.assign(record, value); record.entityId = value.houseIds[0]; record.status = 'draft';
      entry = { ...history(session, 'updated', now, previous.status === 'checked' ? 'Материалы изменены: прежняя проверка сохранена в истории и не применяется к новой версии.' : 'Изменены материалы черновика.'), snapshot: snapshot(record) };
    } else {
      if (!rights.submit) throw new ApiError(409, 'CONFLICT', 'Подать можно только черновик или возвращённые материалы. Повторная подача не создаёт нового круга.');
      const value = normalizeInput(snapshot(record), true); Object.assign(record, value);
      documents(state, session, subject.session, record, record.documentIds, now);
      if (intersectingConflict(state, record)) invalid('В этом доме и периоде уже заявлена пересекающаяся функция ревизора и управления / совета у того же человека. Уточните периоды или зафиксируйте прекращение прежней записи.');
      record.status = 'submitted'; const round = record.history.filter(item => item.kind === 'submitted').length + 1;
      entry = { ...history(session, 'submitted', now, 'Материалы поданы на ручную проверку.'), snapshot: snapshot(record), round };
    }
  }
  record.version++; record.updatedAt = now; record.history.push(entry);
  const next: MandateWorkspace = { ...state, revision: state.revision + 1, mandates: state.mandates!.map(item => item.id === record.id ? record : item), audit: [...state.audit] };
  append(next, record, session, entry.kind, now); return { state: next, targetMemberships: targets };
}

/** Each historical material snapshot and its associated decision retain their own access boundary. */
export function mandateProjection(state: MandateWorkspace, session: WorkspaceSession, now = new Date().toISOString()): MandateRecord[] {
  const readable = new Set(state.documents.filter(document => canReadDocument(state, session, document, now) && !!document.fileKey && !document.demo).map(document => document.id));
  return (state.mandates || []).filter(record => canReadMandate(state, session, record, now)).map(record => {
    const result = structuredClone(record); delete result.subjectPrincipalId; delete result.createdByPrincipalId; delete result.clientSubmissionId;
    const redact = (target: { documentIds: string[]; documentsRestricted?: boolean }) => { const before = target.documentIds.length; target.documentIds = target.documentIds.filter(value => readable.has(value)); if (before !== target.documentIds.length) { target.documentsRestricted = true; result.documentsRestricted = true; } };
    redact(result); if (result.termination) redact(result.termination);
    let material: MandateInput | undefined;
    for (let index = 0; index < result.history.length; index++) {
      const entry = result.history[index], original = record.history[index];
      if (original.snapshot) material = original.snapshot;
      delete entry.actorPrincipalId; delete entry.actorParticipantId;
      if (!session.isOwner && (!material || !subjectScope(state, session, material, now))) {
        delete entry.snapshot; delete entry.documentIds; delete entry.date; delete entry.documentsRestricted;
        entry.reason = ''; entry.actorLabel = 'Участник'; entry.historyRestricted = true; result.historyRestricted = true;
        if (entry.kind === 'terminated' && result.termination) {
          result.termination.reason = ''; result.termination.documentIds = []; result.termination.historyRestricted = true;
        }
        continue;
      }
      if (entry.snapshot) redact(entry.snapshot);
      if (entry.documentIds) { const wrapper = { documentIds: entry.documentIds }; redact(wrapper); entry.documentIds = wrapper.documentIds; }
      if (!session.isOwner) entry.actorLabel = original.actorPrincipalId === record.subjectPrincipalId ? 'Субъект записи' : 'Владелец пространства';
    }
    if (!session.isOwner) result.createdBy = record.createdByPrincipalId === session.principalId ? 'Субъект записи' : 'Владелец пространства';
    return result;
  });
}
function warnings(record: MandateRecord): string[] {
  const result: string[] = [];
  if (record.functionKind === 'chair') result.push('Председатель избирается на три года и входит в совет. Аккаунт не подтверждает собственность или предусмотренное законом семейное основание. Исторический срок не продлевается автоматически.');
  if (record.functionKind === 'acting_chair') result.push('И.о. выбирается из совета при невозможности председателя исполнять функции более 15 календарных дней, до нового избрания и максимум на шесть месяцев. Не входят функции статьи 51-1(5)(1), (5), (10): регистрация ОСИ, указанные коммунальные договоры и открытие счетов.');
  if (record.functionKind === 'auditor') result.push('Проверяются известные пересечения с управлением и советом в том же доме. Неизвестные родственные связи программа не устанавливает.');
  if (record.basisKind === 'council_decision' && record.functionKind !== 'acting_chair') result.push('Решение совета требует ручной проверки компетенции и заявленного делегирования; сам протокол совета не подтверждает его достаточность.');
  if (record.houseIds.length > 1) result.push('Проверьте решения или договоры и объём полномочий по каждому выбранному дому. Если заявлено управление несколькими домами одним ОСИ, отдельно проверьте условия статьи 49 и подтверждающее основание.');
  if (record.basisKind === 'power_of_attorney') result.push('Проверьте дату выдачи, конкретный объём и ограничения доверенности; без указанного срока применяется один календарный год, максимум три года. Передоверие ограничено исходным сроком.');
  return result;
}
export function mandateMeta(state: MandateWorkspace, session: WorkspaceSession, now = new Date().toISOString(), members?: WorkspaceMembership[]): MandateMeta {
  const participantId = currentParticipantId(session), result: MandateMeta = { createHouseIds: [], permissions: {}, effectiveHouseIds: {}, termStates: {}, selfReviewBlockedIds: [], technicalAccess: {}, warnings: {}, generatedAt: now, inbox: { items: [], unreadCount: 0, generatedAt: now } };
  if (session.isOwner || activeMember(session, session.membership, now) && session.membership.organizationId) result.createHouseIds = state.entities.filter(house => activeHouse(state, house.id) && permitted(state, session, house.id, 'overview', 'read', now) && (session.isOwner || organizationAssignmentAllows(state, session.membership!.organizationId, house.id, 'overview', now))).map(house => house.id);
  const visible = new Map((state.mandates || []).filter(record => canReadMandate(state, session, record, now)).map(record => [record.id, record]));
  for (const record of visible.values()) {
    const member = currentSubject(record, session) ? session.membership : members?.find(item => item.id === record.subjectId && item.principalId === record.subjectPrincipalId);
    result.permissions[record.id] = mandatePermissions(state, session, record, now, member); result.termStates[record.id] = mandateTermState(record, now); result.warnings[record.id] = warnings(record);
    if (record.subjectPrincipalId === session.ownerId) {
      const houseIds = record.houseIds.filter(house => activeHouse(state, house)); result.effectiveHouseIds[record.id] = houseIds;
      result.technicalAccess[record.id] = { state: 'current', role: 'owner', houseIds, detail: 'Технический доступ владельца проверяется отдельно от материалов. Запись его не расширяет.' };
    } else {
      const active = activeMember(session, member, now) && member.organizationId === record.organizationId, subject = active ? memberSession(session, member) : null;
      const houseIds = subject ? record.houseIds.filter(house => activeHouse(state, house) && permitted(state, subject, house, 'overview', 'read', now) && organizationAssignmentAllows(state, record.organizationId, house, 'overview', now)) : [];
      result.effectiveHouseIds[record.id] = houseIds;
      const evaluated = currentSubject(record, session) || members !== undefined;
      result.technicalAccess[record.id] = { state: !evaluated ? 'not_evaluated' : houseIds.length ? 'current' : 'unavailable', role: active && member ? member.role : '', houseIds, detail: !evaluated ? 'Для текущего технического доступа откройте инспектор участника.' : active ? 'Показано пересечение текущего доступа участника и домов записи. Проверка материалов не добавляет прав.' : 'Текущее членство или организация не соответствует записи. История сохранена; доступ к старой области не выдаётся.' };
    }
    if (session.isOwner && record.subjectPrincipalId === session.principalId) result.selfReviewBlockedIds.push(record.id);
  }
  const receipts = new Map((state.mandateReceipts || []).filter(receipt => receipt.participantId === participantId).map(receipt => [receipt.notificationId, receipt.readAt]));
  for (const event of state.mandateEvents || []) {
    const record = visible.get(event.mandateId); if (!record || !participantId || !event.recipientIds.includes(participantId)) continue;
    const details: Partial<Record<MandateHistoryKind, string>> = { submitted: 'Материалы поданы. Откройте запись для ручной проверки.', returned: 'Материалы возвращены. Ознакомьтесь с пояснением, исправьте и подайте повторно.', checked: 'Зарегистрирована ручная проверка материалов. Это не юридическое подтверждение полномочий.', terminated: 'Зафиксировано прекращение с основанием. Автоматическое уведомление третьих лиц не выполнялось.' };
    result.inbox.items.push({ id: event.id, mandateId: record.id, entityId: record.entityId, kind: event.kind, title: `${mandateFunctionLabels[record.functionKind]} · ${record.subjectLabel}`, detail: details[event.kind] || 'Изменение сохранено в истории основания.', at: event.at, readAt: receipts.get(event.id) || null, actionable: event.mandateVersion === record.version && Object.values(result.permissions[record.id]).some(Boolean), severity: event.kind === 'returned' ? 'warning' : event.kind === 'terminated' ? 'danger' : event.kind === 'checked' ? 'success' : 'info' });
  }
  result.inbox.items.sort((a, b) => Number(!!a.readAt) - Number(!!b.readAt) || b.at.localeCompare(a.at) || a.id.localeCompare(b.id)); result.inbox.unreadCount = result.inbox.items.filter(item => !item.readAt).length;
  return result;
}
/** Old history snapshots and decisions are never rewritten, even after new materials or lost access. */
export function assertMandatesAppendOnly(previous: MandateWorkspace, next: MandateWorkspace): void {
  const records = new Map((next.mandates || []).map(record => [record.id, record]));
  for (const old of previous.mandates || []) {
    const record = records.get(old.id), immutable: Array<keyof MandateRecord> = ['id', 'subjectId', 'subjectPrincipalId', 'organizationId', 'subjectLabel', 'createdAt', 'createdBy', 'createdByPrincipalId', 'clientSubmissionId'];
    if (!record || immutable.some(key => JSON.stringify(old[key]) !== JSON.stringify(record[key])) || old.history.some((entry, index) => JSON.stringify(entry) !== JSON.stringify(record.history[index])) || old.termination && JSON.stringify(old.termination) !== JSON.stringify(record.termination)) throw new ApiError(422, 'MANDATE_HISTORY', 'Исторические сведения, снимки подачи, решения и прекращение должны оставаться неизменными.');
    if (JSON.stringify(old) !== JSON.stringify(record) && (record.version !== old.version + 1 || record.history.length !== old.history.length + 1)) throw new ApiError(422, 'MANDATE_HISTORY', 'Изменение должно добавлять одну версию и одно событие истории.');
  }
  const events = new Map((next.mandateEvents || []).map(event => [event.id, event]));
  for (const old of previous.mandateEvents || []) if (JSON.stringify(events.get(old.id)) !== JSON.stringify(old)) throw new ApiError(422, 'MANDATE_HISTORY', 'Сохранённые события реестра не изменяются.');
}
export function validateStoredMandates(state: MandateWorkspace, visit?:StoredRecordVisitor): void {
  for (const value of [state.mandates, state.mandateEvents, state.mandateReceipts]) if (value !== undefined && !Array.isArray(value)) invalid('Некорректная сохранённая коллекция оснований.');
  const recordIds = new Set<string>(), keys = new Set<string>(), eventIds = new Set<string>(), eventVersions = new Set<string>(), receiptKeys = new Set<string>();
  for (const record of state.mandates || []) {
    visit?.('mandates',record?.id);
    if (!record || recordIds.has(record.id) || !record.subjectPrincipalId || !record.createdByPrincipalId || !Number.isFinite(Date.parse(record.createdAt)) || !Number.isFinite(Date.parse(record.updatedAt)) || !['draft', 'submitted', 'returned', 'checked'].includes(record.status) || !Number.isSafeInteger(record.version) || record.version < 1 || !Array.isArray(record.history) || record.history.length !== record.version || record.history[0]?.kind !== 'created' || record.entityId !== record.houseIds?.[0]) invalid('Некорректная сохранённая запись основания.');
    id(record.id); normalizeInput(snapshot(record), false); recordIds.add(record.id);
    const key = JSON.stringify([record.createdByPrincipalId, record.history[0]?.actorParticipantId, record.clientSubmissionId]); if (!record.clientSubmissionId || keys.has(key)) invalid('Повторный ключ создания основания.'); keys.add(key);
    let rounds = 0, expectedStatus: MandateRecord['status'] = 'draft', material: MandateInput | undefined, termination: MandateRecord['termination'] = null; const historyIds = new Set<string>();
    for (const entry of record.history) {
      if (!entry || historyIds.has(entry.id) || !HISTORY.includes(entry.kind) || !entry.actorPrincipalId || !entry.actorParticipantId || !Number.isFinite(Date.parse(entry.at))) invalid('Некорректная история основания.');
      historyIds.add(entry.id);
      if (termination) invalid('После прекращения нельзя изменять материалы или принимать новое решение.');
      if (['created', 'updated', 'submitted'].includes(entry.kind)) {
        if (!entry.snapshot || entry.snapshot.subjectId !== record.subjectId || entry.snapshot.organizationId !== record.organizationId) invalid('Отсутствует снимок материалов или заменена историческая личность / организация.');
        const normalized = normalizeInput(entry.snapshot, entry.kind === 'submitted');
        if (!sameInput(normalized, entry.snapshot)) invalid('Снимок материалов должен содержать сохранённые нормализованные значения.');
        if (entry.kind === 'created') {
          if (material || entry !== record.history[0] || entry.actorPrincipalId !== record.createdByPrincipalId) invalid('Черновик должен иметь единственное начальное событие создания.');
          expectedStatus = 'draft';
        } else if (!material || expectedStatus === 'submitted') invalid('Поданные материалы нельзя менять или подавать повторно без решения.');
        if (entry.kind === 'updated') expectedStatus = 'draft';
        if (entry.kind === 'submitted') {
          if (!material || !['draft', 'returned'].includes(expectedStatus) || !sameInput(normalizeInput(material, true), entry.snapshot)) invalid('Подача должна фиксировать текущие сохранённые материалы.');
          rounds++; if (entry.round !== rounds) invalid('Нарушена нумерация подачи.'); expectedStatus = 'submitted';
        }
        material = entry.snapshot;
      }
      if (entry.kind === 'checked' || entry.kind === 'returned') {
        if (expectedStatus !== 'submitted' || !rounds || entry.round !== rounds || !entry.reason?.trim() || entry.actorPrincipalId === record.subjectPrincipalId) invalid('Решение должно относиться к независимой проверке одной поданной версии.');
        expectedStatus = entry.kind;
      }
      if (entry.kind === 'terminated') {
        const date = mandateCalendarDate(entry.date), reason = text(entry.reason, 'Основание прекращения', 3000, true), documentIds = ids(entry.documentIds, 'Документы прекращения', 24);
        if (!material || date < (material.basisDate || mandateCalendarDay(record.createdAt)) || date > mandateCalendarDay(entry.at)) invalid('Дата прекращения должна соответствовать основанию и времени фиксации.');
        termination = { date, reason, documentIds };
      }
    }
    if (!material || !sameInput(snapshot(record), material) || record.status !== expectedStatus || JSON.stringify(record.termination) !== JSON.stringify(termination)) invalid('Текущие материалы, статус и прекращение должны соответствовать неизменяемой истории.');
    if (record.termination) { mandateCalendarDate(record.termination.date); text(record.termination.reason, 'Основание прекращения', 3000, true); ids(record.termination.documentIds, 'Документы прекращения', 24); }
  }
  for (const event of state.mandateEvents || []) {
    visit?.('mandateEvents',event?.id);
    const record = state.mandates?.find(item => item.id === event.mandateId);
    if (!record || eventIds.has(event.id) || !HISTORY.includes(event.kind) || !Number.isSafeInteger(event.mandateVersion) || event.mandateVersion < 1 || event.mandateVersion > record.version || !Array.isArray(event.recipientIds) || new Set(event.recipientIds).size !== event.recipientIds.length || event.recipientIds.some(recipient => typeof recipient !== 'string' || !recipient)) invalid('Некорректное событие основания.');
    const entry = record.history[event.mandateVersion - 1], key = JSON.stringify([event.mandateId, event.mandateVersion]);
    if (eventVersions.has(key) || !['submitted', 'checked', 'returned', 'terminated'].includes(event.kind) || entry.kind !== event.kind || entry.at !== event.at) invalid('Событие должно соответствовать единственному сохранённому переходу истории.');
    eventIds.add(event.id); eventVersions.add(key);
  }
  for (const receipt of state.mandateReceipts || []) {
    visit?.('mandateReceipts',receipt?.id);
    const key = JSON.stringify([receipt.participantId, receipt.notificationId]); if (!receipt.participantId || !receipt.notificationId || receiptKeys.has(key) || receipt.readAt !== null && !Number.isFinite(Date.parse(receipt.readAt))) invalid('Некорректная личная отметка прочтения основания.'); receiptKeys.add(key);
    const event = state.mandateEvents?.find(item => item.id === receipt.notificationId);
    if (!event || !event.recipientIds.includes(receipt.participantId) || receipt.entityId !== event.entityId) invalid('Отметка прочтения должна принадлежать получателю сохранённого события.');
  }
}
