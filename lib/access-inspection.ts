import type { DocumentRecord, SectionKey, WorkOrder, WorkspaceState } from './contracts.ts';
import type { WorkspaceMembership, WorkspaceSession } from './membership-contracts.ts';
import type { AccessInspectionDecision, AccessInspectionGrant, AccessInspectionRequest, AccessInspectionResult, AccessInspectionSource, AccessInspectionWorkAction } from './access-inspection-contracts.ts';
import { ApiError } from './api-error.ts';
import { canAccess, inScope, isAccessPeriodActive } from './access.ts';
import { roleModules } from './membership-store.ts';
import { assignmentForOrganization } from './organization-assignments.ts';
import { ALL_SECTIONS, canEditBankStatement, canReadBankStatement, canReadDocument, canReadHouseFinanceScope, canReadWorkReport, mayOperateWorkForOrganization, permitted, workPermissions } from './workspace-policy.ts';
import { executionParticipantAllowed, reviewParticipantAllowed } from './work-participants.ts';

function record(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key));
}
function validId(value: unknown): value is string { return typeof value === 'string' && value.length > 0 && value.length <= 100 && !/[\u0000-\u001f\u007f]/.test(value); }
function validateGrant(state: WorkspaceState, value: unknown): AccessInspectionGrant {
  if (!record(value, ['role', 'organizationId', 'entityIds', 'modules', 'validTo'])) throw new ApiError(422, 'INSPECTION_GRANT', 'Проверьте параметры расчёта доступа.');
  if (typeof value.role !== 'string' || !Object.hasOwn(roleModules, value.role)) throw new ApiError(422, 'ROLE', 'Выберите допустимую роль.');
  if (value.organizationId !== null && (typeof value.organizationId !== 'string' || !state.entities.some(entity => entity.id === value.organizationId && entity.typeId === 'organization'))) throw new ApiError(422, 'ORGANIZATION', 'Организация не найдена.');
  if (!Array.isArray(value.entityIds) || !value.entityIds.length || value.entityIds.length > 100 || new Set(value.entityIds).size !== value.entityIds.length || value.entityIds.some(id => typeof id !== 'string' || !state.entities.some(entity => entity.id === id))) throw new ApiError(422, 'SCOPE', 'Выберите от 1 до 100 существующих объектов.');
  if (!Array.isArray(value.modules) || !value.modules.length || value.modules.length > ALL_SECTIONS.length || new Set(value.modules).size !== value.modules.length || value.modules.some(section => !ALL_SECTIONS.includes(section))) throw new ApiError(422, 'MODULES', 'Выберите допустимые разделы без повторов.');
  if (value.validTo !== null && (typeof value.validTo !== 'string' || !isAccessPeriodActive(value.validTo, null, value.validTo))) throw new ApiError(422, 'PERIOD', 'Проверьте дату окончания полномочий.');
  return { role: value.role as AccessInspectionGrant['role'], organizationId: value.organizationId as string | null, entityIds: [...value.entityIds], modules: [...value.modules], validTo: value.validTo as string | null };
}

/** Inspection deliberately accepts expired or narrowed grants, so the owner can explain denials. */
export function validateAccessInspectionRequest(state: WorkspaceState, value: unknown): AccessInspectionRequest {
  if (!record(value, ['subject', 'entityId']) || !record(value.subject, ['kind', 'id', 'grant'])) throw new ApiError(422, 'INSPECTION', 'Укажите участника или настройки для проверки.');
  if (value.entityId !== null && (typeof value.entityId !== 'string' || !state.entities.some(entity => entity.id === value.entityId))) throw new ApiError(422, 'ENTITY', 'Выберите существующий объект для проверки.');
  if (value.subject.kind === 'draft') {
    if (Object.hasOwn(value.subject, 'id')) throw new ApiError(422, 'INSPECTION', 'Черновик не содержит идентификатор участника.');
    return { subject: { kind: 'draft', grant: validateGrant(state, value.subject.grant) }, entityId: value.entityId as string | null };
  }
  if (!['member', 'invitation'].includes(String(value.subject.kind)) || !validId(value.subject.id) || Object.hasOwn(value.subject, 'grant')) throw new ApiError(422, 'INSPECTION', 'Проверьте запись доступа.');
  return { subject: { kind: value.subject.kind as 'member' | 'invitation', id: value.subject.id }, entityId: value.entityId as string | null };
}

function periodReasons(from: string, to: string | null, now: string, label: string): string[] {
  if (isAccessPeriodActive(from, to, now)) return [];
  if (!isAccessPeriodActive(from, null, from) || to !== null && !isAccessPeriodActive(to, null, to)) return [`${label}: период задан некорректно.`];
  if (to !== null && Date.parse(to) <= Date.parse(now)) return [`${label}: срок истёк.`];
  if (to !== null && Date.parse(to) <= Date.parse(from)) return [`${label}: период задан некорректно.`];
  if (Date.parse(from) > Date.parse(now)) return [`${label}: срок ещё не начался.`];
  return [`${label}: период задан некорректно.`];
}
const decision = (allowed: boolean, reasons: string[]): AccessInspectionDecision => ({ allowed, reasons: allowed ? [] : [...new Set(reasons.length ? reasons : ['Действующие правила доступа не разрешают это действие.'])] });

/** Pure policy projection. It neither creates a session nor grants, invites or impersonates an account. */
export function inspectAccess(state: WorkspaceState, context: { workspaceId: string; ownerId: string }, source: AccessInspectionSource, entityId: string | null, now = new Date().toISOString()): AccessInspectionResult {
  if (!isAccessPeriodActive(now, null, now)) throw new ApiError(422, 'INSPECTION_TIME', 'Некорректное время проверки.');
  if (entityId !== null && !state.entities.some(entity => entity.id === entityId)) throw new ApiError(404, 'ENTITY', 'Объект не найден.');
  const forecast = source.kind !== 'member';
  const notes: string[] = [];
  const sourceReasons: string[] = [];
  let member: WorkspaceMembership;
  if (source.kind === 'member') {
    if (source.member.workspaceId !== context.workspaceId) throw new ApiError(404, 'ACCESS_NOT_FOUND', 'Запись доступа не найдена.');
    member = { ...source.member, entityIds: [...source.member.entityIds], modules: [...source.member.modules] };
    notes.push('Проверка сохранённого членства по текущим правилам. Вход и действия самого участника этой проверкой не подтверждаются.');
  } else {
    const grant = source.kind === 'draft' ? validateGrant(state, source.grant) : source.invitation;
    if (source.kind === 'invitation') {
      const invite = source.invitation;
      if (invite.workspaceId !== context.workspaceId) throw new ApiError(404, 'ACCESS_NOT_FOUND', 'Запись доступа не найдена.');
      if (invite.revokedAt) sourceReasons.push('Приглашение отозвано.');
      if (invite.acceptedAt) sourceReasons.push('Приглашение уже принято. Для проверки действующих прав выберите участника.');
      sourceReasons.push(...periodReasons(invite.createdAt, invite.expiresAt, now, 'Приглашение'));
      notes.push('Расчёт ожидаемых прав при принятии приглашения сейчас. До принятия это приглашение не предоставляет доступ.');
    } else notes.push('Расчёт по настройкам. Права не сохранены, приглашение не создано.');
    notes.push('Персональные назначения и независимость приёмки требуют принятого членства; их выполнение здесь не подтверждается.');
    member = { id: '__inspection_unassigned_member__', workspaceId: context.workspaceId, principalId: '__inspection_unassigned_principal__', email: source.kind === 'invitation' ? source.invitation.email : '', organizationId: grant.organizationId, role: grant.role, entityIds: [...grant.entityIds], modules: [...grant.modules], validFrom: now, validTo: grant.validTo, revokedAt: sourceReasons.length ? now : null, version: 0, createdBy: context.ownerId };
  }
  const session: WorkspaceSession = { principalId: member.principalId, email: member.email, actor: member.email || 'Расчёт доступа', workspaceId: context.workspaceId, ownerId: context.ownerId, isOwner: false, membership: member };
  const organization = member.organizationId ? state.entities.find(entity => entity.id === member.organizationId && entity.typeId === 'organization') : undefined;
  const assignment = member.organizationId ? assignmentForOrganization(state, member.organizationId) : undefined;
  const sharedReasons = [...sourceReasons];
  if (source.kind === 'member' && member.revokedAt) sharedReasons.push('Полномочия участника отозваны.');
  sharedReasons.push(...periodReasons(member.validFrom, member.validTo, now, 'Полномочия участника'));
  if (member.organizationId) {
    if (!organization) sharedReasons.push('Организация отсутствует в реестре.');
    else if (organization.status === 'archived') sharedReasons.push('Организация находится в архиве.');
    if (assignment?.revokedAt) sharedReasons.push('Закрепление организации отозвано.');
    else if (assignment) sharedReasons.push(...periodReasons(assignment.validFrom, assignment.validTo, now, 'Закрепление организации'));
    else notes.push(forecast
      ? 'Отдельное закрепление организации не задано. Расчёт показывает правила доступа; возможность создать приглашение проверяется отдельно.'
      : 'Отдельное закрепление организации не задано: действующая политика сохраняет прежний доступ участника.');
  }
  notes.push(...sharedReasons);
  notes.push('Разрешение чтения документа не подтверждает наличие его файла в хранилище. Видимость названия своей организации в справочнике не означает доступ к её разделам.');

  function sectionDecision(id: string, section: SectionKey, action: 'read' | 'edit' | 'accept'): AccessInspectionDecision {
    const allowed = permitted(state, session, id, section, action, now);
    if (allowed) return decision(true, []);
    const reasons = [...sharedReasons];
    const entity = state.entities.find(item => item.id === id);
    if (!entity) reasons.push('Объект не найден.');
    if (!inScope(state, id, member.entityIds)) reasons.push('Объект не входит в выданную участнику область, включая границы отдельных домов.');
    if (!member.modules.includes(section)) reasons.push('Раздел не включён в выданные участнику полномочия.');
    if (!roleModules[member.role]?.includes(section)) reasons.push('Роль участника не допускает этот раздел.');
    if (action !== 'read' && ['resident', 'public'].includes(member.role)) reasons.push('Роль участника разрешает только чтение.');
    if (action === 'accept' && !['operator', 'manager'].includes(member.role)) reasons.push('Приёмка доступна роли оператора или управляющего.');
    if (entity && (member.role === 'public' && entity.visibility !== 'public' || member.role === 'resident' && entity.visibility === 'staff')) reasons.push('Уровень видимости объекта закрыт для этой роли.');
    if (assignment) {
      if (!assignment.modules.includes(section)) reasons.push('Раздел исключён из закрепления организации.');
      if (!inScope(state, id, assignment.entityIds)) reasons.push('Объект не входит в действующую область организации.');
    }
    if (action !== 'read' && entity?.createdByOrganizationId && entity.createdByOrganizationId !== member.organizationId) reasons.push('Запись создана другой организацией; её изменение и приёмка ограничены.');
    return decision(false, reasons);
  }

  const objects = state.entities.flatMap(entity => {
    const readSections = ALL_SECTIONS.filter(section => permitted(state, session, entity.id, section, 'read', now));
    if (!readSections.length) return [];
    return [{ id: entity.id, name: entity.name, typeId: entity.typeId, readSections, editSections: ALL_SECTIONS.filter(section => permitted(state, session, entity.id, section, 'edit', now)) }];
  });
  const modules = ALL_SECTIONS.filter(section => objects.some(object => object.readSections.includes(section)));
  const effectiveById = new Map(objects.map(object => [object.id, object]));
  const policyRestricted = state.entities.some(entity => member.modules.some(section => {
    const effective = effectiveById.get(entity.id);
    return canAccess(state, [member], member.principalId, entity.id, section, 'read', now) && !effective?.readSections.includes(section)
      || canAccess(state, [member], member.principalId, entity.id, section, 'edit', now) && !effective?.editSections.includes(section);
  }));
  const status = !objects.length ? 'inactive' : modules.length < member.modules.length || policyRestricted ? 'restricted' : 'active';
  if (status === 'restricted') notes.push('Часть выданных настроек ограничена действующей ролью, видимостью, закреплением или авторством другой организации.');

  function documentDecision(document: DocumentRecord): AccessInspectionDecision {
    if (canReadDocument(state, session, document, now)) return decision(true, []);
    const base = sectionDecision(document.entityId, 'documents', 'read');
    const reasons = [...base.reasons];
    if (member.role === 'public' && document.visibility !== 'public' || member.role === 'resident' && document.visibility === 'staff') reasons.push('Видимость документа закрыта для этой роли.');
    if (document.bankStatementId !== undefined) {
      const statement = state.bankStatements?.find(item => item.id === document.bankStatementId);
      if (!statement || statement.sourceDocumentId !== document.id || statement.entityId !== document.entityId || document.visibility !== 'staff') reasons.push('Связь оригинала с банковской выпиской не подтверждена.');
      else if (!canReadHouseFinanceScope(state, session, statement.entityId, now)) reasons.push('Оригинал банковской выписки требует доступа к финансам всего дома и его составных объектов.');
    }
    return decision(false, reasons);
  }

  const permissions = entityId === null ? {} : workPermissions(state, session, now);
  const actions: AccessInspectionWorkAction[] = ['edit', 'report', 'submit', 'review', 'assign', 'revise', 'documentUpload'];
  function workAction(work: WorkOrder, action: AccessInspectionWorkAction): AccessInspectionDecision {
    const available = !!permissions[work.id]?.[action];
    // An unaccepted invitation has no trusted principal or membership identity yet.
    if (forecast && (action === 'review' || work.responsibility && action !== 'assign')) return decision(false, ['Персональное назначение и независимость участника проверяются после принятия приглашения.']);
    if (available) return decision(true, []);
    const read = sectionDecision(work.entityId, 'works', 'read');
    if (!read.allowed) return read;
    const reasons: string[] = [];
    const review = action === 'review';
    const base = sectionDecision(work.entityId, action === 'documentUpload' ? 'documents' : 'works', review ? 'accept' : 'edit');
    reasons.push(...base.reasons);
    if (work.status === 'completed' && action !== 'documentUpload') reasons.push('Работа уже завершена.');
    if (review) {
      if (work.status !== 'acceptance') reasons.push('Работа ещё не находится на приёмке.');
      if (!reviewParticipantAllowed(session, work)) reasons.push('Участник не назначен проверяющим или его заместителем.');
    } else if (action !== 'assign' && !executionParticipantAllowed(session, work)) reasons.push('Участник не назначен исполнителем этой работы.');
    if (action === 'assign' && !['operator', 'manager'].includes(member.role)) reasons.push('Назначение команды доступно оператору или управляющему.');
    if (!review && action !== 'documentUpload' && !mayOperateWorkForOrganization(state, session, work, now, action === 'assign' || !!work.responsibility)) reasons.push('Исполнение этой работы ограничено её организацией и доступом к связанной услуге.');
    if (work.serviceId) {
      const service = sectionDecision(work.serviceId, 'utilities', 'read');
      if (!service.allowed) reasons.push('Нет доступа к связанной услуге.', ...service.reasons);
      if ((action === 'edit' || action === 'revise') && work.status !== 'planned') reasons.push('План услуги можно изменять до начала исполнения.');
    }
    const report = state.workReports?.find(item => item.workId === work.id);
    if (action === 'report' || action === 'submit') {
      if (!work.serviceId || !work.planSnapshot) reasons.push('Для отчёта требуется работа по услуге с сохранённым планом.');
      if (work.status !== 'in_progress') reasons.push('Отчёт редактируется на этапе исполнения работы.');
      if (action === 'submit' && !report) reasons.push('Сначала сохраните отчёт об исполнении.');
      if (report && !['draft', 'returned'].includes(report.status)) reasons.push('Отчёт уже передан на приёмку или принят.');
      if (report?.createdByOrganizationId && report.createdByOrganizationId !== member.organizationId) reasons.push('Отчёт подготовлен другой организацией.');
    }
    if (report && ['report', 'submit', 'review'].includes(action)) {
      if (!canReadWorkReport(state, session, report, now)) reasons.push('Отчёт об исполнении недоступен участнику.');
      if (report.documentIds.some(id => { const doc = state.documents.find(item => item.id === id); return !doc || !canReadDocument(state, session, doc, now); })) reasons.push('Не все документы отчёта доступны участнику.');
      if (review && (report.createdByPrincipalId === session.principalId || report.rounds.at(-1)?.submittedByPrincipalId === session.principalId)) reasons.push('Автор или отправитель отчёта не может принять собственный результат.');
    }
    if (review && work.serviceId && (!report || report.status !== 'submitted')) reasons.push('Для приёмки требуется переданный отчёт об исполнении.');
    return decision(false, reasons);
  }

  const selectedEntity = entityId === null ? undefined : state.entities.find(entity => entity.id === entityId);
  return {
    checkedAt: now, workspaceRevision: state.revision,
    subject: { kind: source.kind, id: source.kind === 'member' ? source.member.id : source.kind === 'invitation' ? source.invitation.id : null, label: source.kind === 'draft' ? 'Настройки без сохранения' : member.email, role: member.role, organizationId: member.organizationId, organizationName: organization?.name || null, version: source.kind === 'member' ? member.version : null, validFrom: member.validFrom, validTo: member.validTo, status, notes: [...new Set(notes)] },
    configured: { entityIds: [...member.entityIds], modules: [...member.modules] },
    assignment: assignment ? { id: assignment.id, version: assignment.version, entityIds: [...assignment.entityIds], modules: [...assignment.modules], validFrom: assignment.validFrom, validTo: assignment.validTo, revokedAt: assignment.revokedAt } : null,
    effective: { modules, readableEntityCount: objects.length, editableEntityCount: objects.filter(object => object.editSections.length).length, objects },
    selected: selectedEntity ? {
      entityId: selectedEntity.id, entityName: selectedEntity.name,
      sections: ALL_SECTIONS.map(section => ({ section, read: sectionDecision(selectedEntity.id, section, 'read'), edit: sectionDecision(selectedEntity.id, section, 'edit'), ...(section === 'works' ? { accept: sectionDecision(selectedEntity.id, section, 'accept') } : {}) })),
      works: state.works.filter(work => work.entityId === selectedEntity.id).map(work => ({ id: work.id, title: work.title, status: work.status, read: sectionDecision(work.entityId, 'works', 'read'), actions: Object.fromEntries(actions.map(action => [action, workAction(work, action)])) as Record<AccessInspectionWorkAction, AccessInspectionDecision> })),
      documents: state.documents.filter(document => document.entityId === selectedEntity.id).map(document => ({ id: document.id, title: document.title, read: documentDecision(document) })),
      bankStatements: (state.bankStatements || []).filter(statement => statement.entityId === selectedEntity.id).map(statement => {
        const document = state.documents.find(item => item.id === statement.sourceDocumentId);
        const read = decision(canReadBankStatement(state, session, statement, now), document ? documentDecision(document).reasons : ['Оригинал банковской выписки отсутствует в реестре документов.']);
        return { id: statement.id, read, edit: decision(canEditBankStatement(state, session, statement, now), [...read.reasons, ...sectionDecision(statement.entityId, 'finance', 'edit').reasons, ...(selectedEntity.status === 'archived' ? ['Объект находится в архиве.'] : [])]) };
      }),
    } : null,
  };
}
