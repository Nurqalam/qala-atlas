import type { Mutation, WorkOrder, WorkResponsibility, WorkResponsibilityInput, WorkTeamParticipant, WorkTeamResponse, WorkspaceState } from './contracts.ts';
import type { WorkspaceMembership, WorkspaceSession } from './membership-contracts.ts';
import { isAccessPeriodActive } from './access.ts';
import { ApiError } from './api-error.ts';
import { canReadDocument, mayAssignWork, mayOperateWorkForOrganization, permitted } from './workspace-policy.ts';
import { OWNER_PARTICIPANT_ID } from './work-participants.ts';

type AssignmentMutation = Extract<Mutation, { action: 'work.assign' }>;

export function participantSession(session: WorkspaceSession, member: WorkspaceMembership): WorkspaceSession {
  return { principalId: member.principalId, email: member.email, actor: member.email, workspaceId: session.workspaceId, ownerId: session.ownerId, isOwner: false, membership: member };
}

export function isCurrentTeamMember(member: WorkspaceMembership, session: WorkspaceSession, now: string): boolean {
  return member.workspaceId === session.workspaceId && !member.revokedAt && isAccessPeriodActive(member.validFrom, member.validTo, now);
}

function candidate(state: WorkspaceState, session: WorkspaceSession, work: WorkOrder, member: WorkspaceMembership, now: string): WorkTeamParticipant | null {
  if (!isCurrentTeamMember(member, session, now)) return null;
  const context = participantSession(session, member);
  if (!permitted(state, context, work.entityId, 'works', 'read', now)) return null;
  const report = state.workReports?.find(item => item.workId === work.id);
  const canExecute = mayOperateWorkForOrganization(state, context, work, now);
  const evidenceReadable = !report || report.documentIds.every(id => {
    const document = state.documents.find(item => item.id === id);
    return !!document && canReadDocument(state, context, document, now);
  });
  const canReview = permitted(state, context, work.entityId, 'works', 'accept', now) &&
    (!work.serviceId || permitted(state, context, work.serviceId, 'utilities', 'read', now)) && evidenceReadable &&
    (!report || report.createdByPrincipalId !== member.principalId && report.rounds.at(-1)?.submittedByPrincipalId !== member.principalId);
  if (!canExecute && !canReview) return null;
  return { id: member.id, label: member.email, organizationId: member.organizationId, organizationName: state.entities.find(entity => entity.id === member.organizationId && entity.typeId === 'organization')?.name || '', role: member.role, canExecute, canReview };
}

/** The directory is restricted to a work's assigner and already eligible memberships. */
export function workTeamResponse(state: WorkspaceState, session: WorkspaceSession, workId: string, members: WorkspaceMembership[], now = new Date().toISOString()): WorkTeamResponse {
  const work = state.works.find(item => item.id === workId);
  if (!work || !permitted(state, session, work.entityId, 'works', 'read', now)) throw new ApiError(404, 'WORK_ACCESS', 'Работа недоступна.');
  const canAssign = mayAssignWork(state, session, work, now);
  if (!canAssign) throw new ApiError(403, 'WORK_ASSIGN', 'Назначение сотрудников доступно руководителю обслуживающей организации и владельцу.');
  const participants: WorkTeamParticipant[] = [{ id: OWNER_PARTICIPANT_ID, label: 'Владелец пространства', organizationId: null, organizationName: '', role: 'owner', canExecute: true, canReview: true }];
  const seen = new Set<string>([OWNER_PARTICIPANT_ID]);
  for (const member of members) {
    if (seen.has(member.id) || member.principalId === session.ownerId) continue;
    const person = candidate(state, session, work, member, now);
    if (person) { participants.push(person); seen.add(person.id); }
  }
  participants.splice(1, participants.length - 1, ...participants.slice(1).sort((a, b) => a.organizationName.localeCompare(b.organizationName, 'ru') || a.label.localeCompare(b.label, 'ru')));
  return { workId: work.id, workVersion: work.version, canAssign, participants };
}

function object(value: unknown, allowed: string[], label: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Object.keys(value).some(key => !allowed.includes(key))) throw new ApiError(422, 'VALIDATION', `${label}: проверьте параметры.`);
}
function calendarDate(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const instant = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(instant) && new Date(instant).toISOString().slice(0, 10) === value;
}

/** The returned memberships must be included in the final SQL transaction guard. */
export function applyWorkAssignment(state: WorkspaceState, session: WorkspaceSession, mutation: AssignmentMutation, members: WorkspaceMembership[], now = new Date().toISOString()): { state: WorkspaceState; targetMemberships: WorkspaceMembership[] } {
  object(mutation, ['action', 'id', 'version', 'responsibility', 'reason'], 'Назначение');
  if (mutation.action !== 'work.assign') throw new ApiError(422, 'ACTION', 'Неизвестное действие назначения.');
  const team = workTeamResponse(state, session, mutation.id, members, now);
  const work = state.works.find(item => item.id === team.workId)!;
  if (!Number.isSafeInteger(mutation.version) || mutation.version !== work.version) throw new ApiError(409, 'CONFLICT', 'Назначение или работа уже изменились. Сверьте текущую версию.');
  if (work.status === 'completed') throw new ApiError(422, 'WORK_COMPLETED', 'Ответственные принятой работы сохраняются в истории.');
  if (typeof mutation.reason !== 'string' || !mutation.reason.trim() || mutation.reason.length > 1000 || mutation.reason.includes('\0')) throw new ApiError(422, 'REASON', 'Укажите основание назначения до 1000 символов.');
  object(mutation.responsibility, ['executorId', 'reviewerId', 'reviewerDeputyId', 'reviewDueDate'], 'Ответственные');
  const input = mutation.responsibility as unknown as WorkResponsibilityInput;
  for (const key of ['executorId', 'reviewerId', 'reviewerDeputyId'] as const) {
    const value = input[key];
    if (value !== null && (typeof value !== 'string' || !value || value.length > 180)) throw new ApiError(422, 'PARTICIPANT', 'Выберите действующего сотрудника либо снимите назначение.');
    if (value !== null && !team.participants.some(person => person.id === value && (key === 'executorId' ? person.canExecute : person.canReview))) throw new ApiError(422, 'PARTICIPANT_ACCESS', 'Сотрудник больше не имеет необходимых полномочий на эту работу. Обновите список участников.');
  }
  // A person may have several organization memberships; independence is about the person.
  const principal = (participantId: string | null) => participantId === OWNER_PARTICIPANT_ID ? session.ownerId : members.find(member => member.id === participantId)?.principalId;
  if (input.reviewerId && input.reviewerDeputyId && principal(input.reviewerId) === principal(input.reviewerDeputyId)) throw new ApiError(422, 'REVIEWER_DUPLICATE', 'Проверяющий и его заместитель должны быть разными людьми. Другое представительство того же аккаунта не обеспечивает независимость.');
  if (input.executorId && input.executorId !== OWNER_PARTICIPANT_ID && [input.reviewerId, input.reviewerDeputyId].some(reviewer => reviewer && principal(reviewer) === principal(input.executorId))) throw new ApiError(422, 'SELF_REVIEW', 'Исполнитель и проверяющий должны быть разными людьми. Другое представительство того же аккаунта не обеспечивает независимость.');
  if (input.reviewDueDate !== null && !calendarDate(input.reviewDueDate)) throw new ApiError(422, 'REVIEW_DUE_DATE', 'Проверьте дату окончания проверки.');
  if (input.reviewDueDate && work.dueDate && input.reviewDueDate < work.dueDate) throw new ApiError(422, 'REVIEW_DUE_DATE', 'Срок проверки не может предшествовать сроку выполнения работы.');
  const name = (id: string | null) => id ? team.participants.find(person => person.id === id)!.label : null;
  const responsibility: WorkResponsibility = { ...input, executorLabel: name(input.executorId), reviewerLabel: name(input.reviewerId), reviewerDeputyLabel: name(input.reviewerDeputyId), reason: mutation.reason.trim(), updatedAt: now, updatedBy: session.actor };
  if (work.responsibility && ['executorId', 'reviewerId', 'reviewerDeputyId', 'reviewDueDate'].every(key => work.responsibility![key as keyof WorkResponsibilityInput] === input[key as keyof WorkResponsibilityInput])) throw new ApiError(422, 'NO_CHANGE', 'Ответственные и срок проверки не изменились.');
  const next = structuredClone(state);
  next.works = next.works.map(item => item.id === work.id ? { ...item, responsibility, version: item.version + 1 } : item);
  next.revision += 1;
  next.audit.push({ id: `audit-${crypto.randomUUID()}`, entityId: work.entityId, action: 'work.assign', description: `Обновлены ответственные и срок проверки работы «${work.title}».`, actor: session.actor, at: now, previous: { id: work.id, responsibility: work.responsibility || null }, current: { id: work.id, responsibility: structuredClone(responsibility) } });
  const selected = new Set([input.executorId, input.reviewerId, input.reviewerDeputyId].filter(Boolean));
  return { state: next, targetMemberships: members.filter(member => selected.has(member.id)) };
}
