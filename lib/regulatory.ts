import type { SectionKey, WorkspaceState } from './contracts.ts';
import type { WorkspaceSession } from './membership-contracts.ts';
import type { RegulatoryCase, RegulatoryCaseInput, RegulatoryEvent, RegulatoryMeta, RegulatoryMutation, RegulatoryPermissions, RegulatoryRuleSnapshot } from './regulatory-contracts.ts';
import { regulatoryRule, regulatoryRules, regulatorySources } from './regulatory-rules.ts';
import { periodHasEnded, regulatoryNotices, reportingControlDate } from './regulatory-calendar.ts';
import { ApiError } from './api-error.ts';
import { getAktauCalendarDate, houseAttentionDate } from './house-attention.ts';
import { canReadDocument, permitted } from './workspace-policy.ts';
import { governanceProjection } from './governance.ts';
import { assignmentForOrganization, isOrganizationAssignmentActive, organizationAssignmentAllows } from './organization-assignments.ts';
import { getHouseScopeId, isHouseEntity, isWorkReferenceInScope } from './house-scope.ts';

const inputKeys = ['entityId', 'ruleId', 'period', 'triggerDate', 'dueDate', 'deadlineBasis', 'internalDueDate', 'applicabilityBasis', 'details', 'responsibleOrganizationId', 'instructionId', 'workId', 'meetingId', 'remindDays'];
const terminal = (record: RegulatoryCase) => ['closed', 'not_applicable'].includes(record.status);

function text(value: unknown, label: string, max = 1500, required = true): string {
  if (typeof value !== 'string' || value.length > max || value.includes('\0') || required && !value.trim()) throw new ApiError(422, 'REGULATORY_INPUT', `${label}: укажите текст до ${max} символов.`);
  return value.trim();
}
function date(value: unknown, label: string, optional = false): string | null {
  if (optional && (value === null || value === '')) return null;
  const parsed = houseAttentionDate(value);
  if (!parsed || parsed !== value) throw new ApiError(422, 'REGULATORY_DATE', `${label}: укажите существующую дату.`);
  return parsed;
}
function ref(value: unknown): string | null {
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || !value || value.length > 256 || /[\u0000-\u0020]/.test(value)) throw new ApiError(422, 'REGULATORY_LINK', 'Некорректная ссылка на запись.');
  return value;
}
function remind(value: unknown): number {
  if (!Number.isInteger(value) || Number(value) < 0 || Number(value) > 90) throw new ApiError(422, 'REGULATORY_REMINDER', 'Напоминание задаётся от 0 до 90 дней.');
  return Number(value);
}
function organizationEditor(state: WorkspaceState, session: WorkspaceSession): boolean {
  return session.isOwner || !!session.membership && ['manager', 'operator'].includes(session.membership.role) &&
    state.entities.some(entity => entity.id === session.membership?.organizationId && entity.typeId === 'organization' && entity.status !== 'archived');
}
function canCreateInSection(state: WorkspaceState, session: WorkspaceSession, entityId: string, section: SectionKey, now: string): boolean {
  const entity = state.entities.find(item => item.id === entityId);
  return !!entity && entity.status !== 'archived' && organizationEditor(state, session) &&
    permitted(state, session, entityId, 'overview', 'read', now) && permitted(state, session, entityId, section, 'edit', now);
}
export function canCreateRegulatoryCase(state: WorkspaceState, session: WorkspaceSession, entityId: string, ruleId: string, now = new Date().toISOString()): boolean {
  const rule = regulatoryRule(ruleId);
  if (!rule || !canCreateInSection(state, session, entityId, rule.requiredSection, now)) return false;
  return rule.deadline.calculation === 'manual' || state.entities.some(entity => entity.id === entityId && isHouseEntity(entity));
}
export function canReadRegulatoryCase(state: WorkspaceState, session: WorkspaceSession, record: RegulatoryCase, now = new Date().toISOString()): boolean {
  if (session.isOwner) return state.entities.some(entity => entity.id === record.entityId);
  return !!session.membership && !['resident', 'public'].includes(session.membership.role) &&
    !!record.responsibleOrganizationId && session.membership.organizationId === record.responsibleOrganizationId &&
    permitted(state, session, record.entityId, 'overview', 'read', now) && permitted(state, session, record.entityId, record.rule.requiredSection, 'read', now);
}
function canManage(state: WorkspaceState, session: WorkspaceSession, record: RegulatoryCase, now: string): boolean {
  return canReadRegulatoryCase(state, session, record, now) && canCreateInSection(state, session, record.entityId, record.rule.requiredSection, now);
}
function allEvidenceIds(record: RegulatoryCase): string[] {
  return [...new Set([...record.documentIds, ...record.deliveryDocumentIds, ...record.events.flatMap(event => event.documentIds)])];
}
function evidenceReadable(state: WorkspaceState, session: WorkspaceSession, record: RegulatoryCase, now: string): boolean {
  const documents = new Map(state.documents.map(document => [document.id, document]));
  return allEvidenceIds(record).every(id => { const document = documents.get(id); return !!document && canReadDocument(state, session, document, now); });
}
export function regulatoryCasePermissions(state: WorkspaceState, session: WorkspaceSession, record: RegulatoryCase, now: string): RegulatoryPermissions {
  const manage = canManage(state, session, record, now), evidence = evidenceReadable(state, session, record, now);
  let linked = true;
  try { validateLinks(state, session, record.entityId, record, now); } catch { linked = false; }
  const reviewer = manage && evidence && linked && permitted(state, session, record.entityId, record.rule.requiredSection, 'accept', now) &&
    (session.isOwner || !!record.preparedByPrincipalId && record.preparedByPrincipalId !== session.principalId);
  return {
    edit: manage && linked && record.status === 'open', prepare: manage && evidence && linked && record.status === 'open' && periodHasEnded(record, now),
    provide: manage && evidence && linked && record.status === 'prepared',
    close: reviewer && (record.status === 'provided' || !record.rule.requiresDelivery && record.status === 'prepared'),
    reopen: manage && record.status !== 'open', exclude: manage && evidence && linked && !terminal(record), reschedule: manage && !terminal(record),
  };
}
function validateLinks(state: WorkspaceState, session: WorkspaceSession, entityId: string, input: Pick<RegulatoryCaseInput, 'instructionId' | 'workId' | 'meetingId'>, now: string) {
  const instructionId = ref(input.instructionId), meetingId = ref(input.meetingId), workId = ref(input.workId);
  if (workId) {
    const work = state.works.find(item => item.id === workId);
    if (!work || !isWorkReferenceInScope(state, entityId, work.entityId) || !permitted(state, session, work.entityId, 'works', 'read', now)) throw new ApiError(403, 'REGULATORY_LINK', 'Связанная работа недоступна или относится к другому дому.');
  }
  if (instructionId || meetingId) {
    const visible = governanceProjection(state, session, now);
    if (instructionId && !visible.governanceInstructions?.some(item => item.id === instructionId && item.entityId === entityId)) throw new ApiError(403, 'REGULATORY_LINK', 'Выберите доступное поручение этого объекта.');
    if (meetingId && !visible.governanceMeetings?.some(item => item.id === meetingId && item.entityId === entityId)) throw new ApiError(403, 'REGULATORY_LINK', 'Выберите доступное собрание этого объекта.');
  }
  return { instructionId, workId, meetingId };
}
function validateOrganization(state: WorkspaceState, session: WorkspaceSession, organizationId: unknown, entityId: string, section: SectionKey, now: string): string | null {
  const id = ref(organizationId);
  if (!session.isOwner && id !== session.membership?.organizationId) throw new ApiError(403, 'REGULATORY_ORGANIZATION', 'Выберите свою организацию.');
  if (id) {
    if (!state.entities.some(entity => entity.id === id && entity.typeId === 'organization' && entity.status !== 'archived') || !organizationAssignmentAllows(state, id, entityId, section, now)) throw new ApiError(403, 'REGULATORY_ORGANIZATION', 'Организация не имеет действующего закрепления на этот раздел.');
    // A new delegation by the owner must have an explicit current organizational mandate.
    if (session.isOwner) {
      const assignment = assignmentForOrganization(state, id);
      if (!assignment || !isOrganizationAssignmentActive(assignment, now)) throw new ApiError(403, 'REGULATORY_ORGANIZATION', 'Сначала закрепите объект и раздел за организацией в кабинете доступа.');
    }
  }
  return id;
}
function documents(state: WorkspaceState, session: WorkspaceSession, value: unknown, now: string, record: RegulatoryCase, required = true): string[] {
  if (!Array.isArray(value) || value.length > 30 || value.some(id => typeof id !== 'string' || !id || id.length > 256) || new Set(value).size !== value.length || required && value.length === 0) throw new ApiError(422, 'REGULATORY_EVIDENCE', 'Приложите от 1 до 30 разных документов.');
  for (const id of value) {
    const document = state.documents.find(item => item.id === id);
    if (!document || !canReadDocument(state, session, document, now)) throw new ApiError(403, 'REGULATORY_EVIDENCE_ACCESS', 'Документ недоступен.');
    if (!document.fileKey || document.demo) throw new ApiError(422, 'REGULATORY_ORIGINAL', 'Приложите загруженный файл; учебная карточка не подтверждает исполнение.');
    const house = getHouseScopeId(state, record.entityId);
    const sameScope = document.entityId === record.entityId || !!house && getHouseScopeId(state, document.entityId) === house;
    const contexts = new Set([record.id, record.entityId, record.instructionId, record.workId, record.meetingId].filter(Boolean));
    if (!sameScope && !document.linkedRecordIds?.some(id => contexts.has(id))) throw new ApiError(422, 'REGULATORY_EVIDENCE_SCOPE', 'Для общего документа сначала укажите явную связь с этим объектом, обязательством или его связанным делом.');
  }
  return value;
}
function save(state: WorkspaceState, previous: RegulatoryCase | undefined, next: RegulatoryCase, event: Omit<RegulatoryEvent, 'id' | 'at' | 'actor'>, session: WorkspaceSession, now: string): WorkspaceState {
  const stored: RegulatoryCase = { ...next, version: (previous?.version || 0) + 1, updatedAt: now,
    events: [...(previous?.events || []), { ...event, id: 'regulatory-event-' + crypto.randomUUID(), at: now, actor: session.actor }] };
  return { ...state, revision: state.revision + 1,
    regulatoryCases: previous ? (state.regulatoryCases || []).map(record => record.id === stored.id ? stored : record) : [...(state.regulatoryCases || []), stored],
    audit: [...state.audit, { id: 'audit-' + crypto.randomUUID(), entityId: stored.entityId, action: 'regulatory.' + event.action,
      description: `Обязательство «${stored.title}»: ${event.comment}`, actor: session.actor, at: now,
      previous: previous ? { id: previous.id, status: previous.status, version: previous.version, internalDueDate: previous.internalDueDate } : undefined,
      current: { id: stored.id, status: stored.status, version: stored.version, internalDueDate: stored.internalDueDate } }],
  };
}
function current(state: WorkspaceState, session: WorkspaceSession, id: string, version: number, now: string): RegulatoryCase {
  const record = state.regulatoryCases?.find(item => item.id === id);
  if (!record || !canManage(state, session, record, now)) throw new ApiError(403, 'REGULATORY_ACCESS', 'Карточка недоступна для изменения.');
  if (record.version !== version) throw new ApiError(409, 'CONFLICT', 'Карточка уже изменилась. Сверьте текущую версию перед сохранением.');
  return record;
}

/** Self-authorizing mutation handler; the repository still atomically rechecks actor scope and revision. */
export function applyRegulatoryMutation(state: WorkspaceState, session: WorkspaceSession, mutation: RegulatoryMutation, now = new Date().toISOString()): WorkspaceState {
  if (mutation.action === 'regulatory.create') {
    const value = mutation.input;
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !inputKeys.includes(key))) throw new ApiError(422, 'REGULATORY_INPUT', 'Некорректные поля обязательства.');
    if (!canCreateRegulatoryCase(state, session, value.entityId, value.ruleId, now)) throw new ApiError(403, 'REGULATORY_SCOPE', 'Нет полномочий для создания обязательства этого объекта.');
    const rule = regulatoryRule(value.ruleId)!;
    const period = text(value.period, 'Период', 7, rule.deadline.calculation !== 'manual');
    const automatic = reportingControlDate(rule.deadline.calculation, period, rule.automationFromPeriod);
    if (rule.deadline.calculation !== 'manual' && !automatic) throw new ApiError(422, 'REGULATORY_PERIOD', 'Проверьте отчётный период и применимую редакцию нормы.');
    if (rule.deadline.calculation === 'manual' && period !== '') throw new ApiError(422, 'REGULATORY_PERIOD', 'Для событийного обязательства укажите дату события вместо отчётного периода.');
    const dueDate = date(value.dueDate, 'Контрольная дата')!;
    if (automatic && automatic !== dueDate) throw new ApiError(422, 'REGULATORY_DEADLINE', 'Контрольная дата отчёта определяется его периодом. Для рабочего плана используйте отдельный внутренний срок.');
    const triggerDate = date(value.triggerDate, 'Дата события', true);
    if (rule.deadline.calculation === 'manual' && !triggerDate) throw new ApiError(422, 'REGULATORY_DATE', 'Укажите дату события, от которого проверяется срок.');
    if (automatic && state.regulatoryCases?.some(record => record.entityId === value.entityId && record.rule.id === rule.id && record.period === period)) throw new ApiError(409, 'REGULATORY_DUPLICATE', 'Обязательство по этому дому и периоду уже существует. Откройте его карточку.');
    const sourceIds = new Set(rule.sourceIds);
    const ruleSnapshot: RegulatoryRuleSnapshot = { id: rule.id, version: rule.version, title: rule.title, requiredSection: rule.requiredSection,
      deadlineLabel: rule.deadline.label, calculation: rule.deadline.calculation, requiresDelivery: !!rule.requiresDelivery,
      sourceArticle: rule.sourceArticle, sources: regulatorySources.filter(source => sourceIds.has(source.id)).map(source => ({ title: source.title, url: source.url, checkedAt: source.checkedAt })) };
    const record: RegulatoryCase = { ...value, ...validateLinks(state, session, value.entityId, value, now), id: 'regulatory-' + crypto.randomUUID(), title: rule.title,
      rule: ruleSnapshot, period, triggerDate, dueDate, deadlineBasis: text(value.deadlineBasis, 'Основание контрольной даты'),
      internalDueDate: date(value.internalDueDate, 'Внутренний срок', true), applicabilityBasis: text(value.applicabilityBasis, 'Основание применимости'),
      details: text(value.details, 'Описание', 4000, false), remindDays: remind(value.remindDays),
      responsibleOrganizationId: validateOrganization(state, session, value.responsibleOrganizationId, value.entityId, rule.requiredSection, now),
      status: 'open', version: 1, createdAt: now, updatedAt: now, createdBy: session.actor, createdByPrincipalId: session.principalId,
      preparedByPrincipalId: null, preparedOn: null, providedOn: null, closedOn: null,
      documentIds: [], deliveryDocumentIds: [], deliveryChannel: '', recipientGroup: '', events: [] };
    // Do not persist client-supplied keys outside the declared record model.
    delete (record as RegulatoryCase & { ruleId?: string }).ruleId;
    return save(state, undefined, record, { action: 'created', occurredOn: null, comment: 'Обязательство поставлено на контроль.', from: null, to: 'open', documentIds: [] }, session, now);
  }
  const previous = current(state, session, mutation.id, mutation.version, now);
  const permissions = regulatoryCasePermissions(state, session, previous, now);
  if (mutation.action === 'regulatory.update') {
    if (!permissions.edit) throw new ApiError(409, 'REGULATORY_FROZEN', 'Подготовленную карточку можно изменить после возврата на контроль.');
    const links = validateLinks(state, session, previous.entityId, mutation, now);
    const next = { ...previous, ...links, details: text(mutation.details, 'Описание', 4000, false), applicabilityBasis: text(mutation.applicabilityBasis, 'Основание применимости') };
    return save(state, previous, next, { action: 'updated', occurredOn: null, comment: text(mutation.reason, 'Причина изменения'), from: previous.status, to: previous.status, documentIds: [] }, session, now);
  }
  if (mutation.action === 'regulatory.reschedule') {
    if (!permissions.reschedule) throw new ApiError(409, 'REGULATORY_TERMINAL', 'Возобновите внутренний контроль перед изменением рабочего срока.');
    const internalDueDate = date(mutation.internalDueDate, 'Внутренний срок', true);
    const next = { ...previous, internalDueDate, remindDays: remind(mutation.remindDays) };
    return save(state, previous, next, { action: 'rescheduled', occurredOn: null, comment: text(mutation.reason, 'Причина переноса'), from: previous.status, to: previous.status, documentIds: [], previousInternalDueDate: previous.internalDueDate, internalDueDate }, session, now);
  }
  if (mutation.action !== 'regulatory.advance' || !['prepare', 'provide', 'close', 'not_applicable', 'reopen'].includes(mutation.step)) throw new ApiError(422, 'REGULATORY_ACTION', 'Неизвестное действие с обязательством.');
  const permission = mutation.step === 'not_applicable' ? permissions.exclude : permissions[mutation.step];
  if (!permission) throw new ApiError(403, 'REGULATORY_STAGE', 'Это действие недоступно в текущем состоянии или при текущих полномочиях.');
  const comment = text(mutation.comment, 'Результат и основание');
  const occurredOn = date(mutation.occurredOn, 'Дата действия')!;
  if (occurredOn > getAktauCalendarDate(now)) throw new ApiError(422, 'REGULATORY_FUTURE', 'Укажите дату уже состоявшегося действия.');
  const latestOccurrence = previous.events.reduce((last, event) => event.occurredOn && event.occurredOn > last ? event.occurredOn : last, '');
  if (occurredOn < latestOccurrence) throw new ApiError(422, 'REGULATORY_CHRONOLOGY', 'Дата действия не может предшествовать последнему действию по карточке.');
  const attached = documents(state, session, mutation.documentIds, now, previous, !['reopen'].includes(mutation.step));
  let next = { ...previous };
  let eventAction: RegulatoryEvent['action'];
  if (mutation.step === 'prepare') {
    if (!periodHasEnded(previous, occurredOn)) throw new ApiError(422, 'REGULATORY_PERIOD_OPEN', 'Отчёт за период можно зафиксировать после окончания этого периода.');
    next = { ...next, status: 'prepared', documentIds: attached, preparedByPrincipalId: session.principalId, preparedOn: occurredOn };
    eventAction = 'prepared';
  } else if (mutation.step === 'provide') {
    if (previous.preparedOn && occurredOn < previous.preparedOn) throw new ApiError(422, 'REGULATORY_CHRONOLOGY', 'Предоставление не может предшествовать подготовке материалов.');
    next = { ...next, status: 'provided', providedOn: occurredOn, deliveryDocumentIds: attached,
      deliveryChannel: text(mutation.channel, 'Способ предоставления', 500), recipientGroup: text(mutation.recipientGroup, 'Получатель или группа получателей', 300) };
    eventAction = 'provided';
  } else if (mutation.step === 'close') {
    if (occurredOn < (previous.providedOn || previous.preparedOn || '')) throw new ApiError(422, 'REGULATORY_CHRONOLOGY', 'Проверка не может предшествовать подготовке или предоставлению.');
    next = { ...next, status: 'closed', closedOn: occurredOn };
    eventAction = 'closed';
  } else if (mutation.step === 'not_applicable') {
    next = { ...next, status: 'not_applicable', closedOn: occurredOn };
    eventAction = 'not_applicable';
  } else {
    next = { ...next, status: 'open', preparedOn: null, providedOn: null, closedOn: null, preparedByPrincipalId: null,
      documentIds: [], deliveryDocumentIds: [], deliveryChannel: '', recipientGroup: '' };
    eventAction = 'reopened';
  }
  return save(state, previous, next, { action: eventAction, occurredOn, comment, from: previous.status, to: next.status, documentIds: attached,
    ...(mutation.step === 'provide' ? { channel: next.deliveryChannel, recipientGroup: next.recipientGroup } : {}) }, session, now);
}

/** No principal identifiers leave the server; unknown or withdrawn evidence never becomes visible through a backlink. */
export function regulatoryProjection(raw: WorkspaceState, session: WorkspaceSession, projected: WorkspaceState, now = new Date().toISOString()): RegulatoryCase[] {
  const documentIds = new Set(projected.documents.map(document => document.id));
  const workIds = new Set(projected.works.map(work => work.id));
  const instructionIds = new Set((projected.governanceInstructions || []).map(record => record.id));
  const meetingIds = new Set((projected.governanceMeetings || []).map(record => record.id));
  return (raw.regulatoryCases || []).filter(record => canReadRegulatoryCase(raw, session, record, now)).map(record => {
    const visible = { ...record, rule: { ...record.rule, sources: record.rule.sources.map(source => ({ ...source })) },
      documentIds: record.documentIds.filter(id => documentIds.has(id)), deliveryDocumentIds: record.deliveryDocumentIds.filter(id => documentIds.has(id)),
      events: record.events.map(event => ({ ...event, documentIds: event.documentIds.filter(id => documentIds.has(id)), actor: session.isOwner ? event.actor : 'Участник организации' })),
      documentsRestricted: allEvidenceIds(record).some(id => !documentIds.has(id)),
      instructionId: record.instructionId && instructionIds.has(record.instructionId) ? record.instructionId : null,
      meetingId: record.meetingId && meetingIds.has(record.meetingId) ? record.meetingId : null,
      workId: record.workId && workIds.has(record.workId) ? record.workId : null,
      createdBy: session.isOwner ? record.createdBy : 'Участник организации', createdByPrincipalId: '', preparedByPrincipalId: null };
    visible.linksRestricted = (!!record.instructionId && !visible.instructionId) || (!!record.meetingId && !visible.meetingId) || (!!record.workId && !visible.workId);
    return visible;
  });
}

export function regulatoryMeta(state: WorkspaceState, session: WorkspaceSession, now = new Date().toISOString()): RegulatoryMeta {
  const createRuleIds: Record<string, string[]> = {};
  if (organizationEditor(state, session)) for (const entity of state.entities) {
    const sectionPermissions = new Map<SectionKey, boolean>();
    const ids = regulatoryRules.filter(rule => {
      if (rule.deadline.calculation !== 'manual' && !isHouseEntity(entity)) return false;
      if (!sectionPermissions.has(rule.requiredSection)) sectionPermissions.set(rule.requiredSection, canCreateInSection(state, session, entity.id, rule.requiredSection, now));
      return sectionPermissions.get(rule.requiredSection);
    }).map(rule => rule.id);
    if (ids.length) createRuleIds[entity.id] = ids;
  }
  const visible = (state.regulatoryCases || []).filter(record => canReadRegulatoryCase(state, session, record, now));
  return { createRuleIds, cases: Object.fromEntries(visible.map(record => [record.id, regulatoryCasePermissions(state, session, record, now)])),
    notices: regulatoryNotices(visible, now), generatedAt: now };
}
