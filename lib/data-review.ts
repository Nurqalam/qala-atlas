import type { FieldValue, SectionKey, WorkspaceState } from './contracts.ts';
import type { WorkspaceSession } from './membership-contracts.ts';
import type { DataReview, DataReviewFieldSnapshot, DataReviewMeta, DataReviewMutation } from './data-review-contracts.ts';
import { dataReviewSectionLabels, dataReviewStatusLabels } from './data-review-contracts.ts';
import { createDataReviewIndex, dataReviewDocumentApplies, dataReviewSections } from './data-review-status.ts';
import { validateDataReviewInput } from './data-review-validation.ts';
import { getAktauCalendarDate } from './house-attention.ts';
import { canReadDocument, permitted } from './workspace-policy.ts';
import { RECORD_REFERENCE_FIELDS } from './record-references.ts';
import { ApiError } from './api-error.ts';

export function canCreateDataReview(state: WorkspaceState, session: WorkspaceSession, entityId: string, section: SectionKey, now = new Date().toISOString()): boolean {
  return state.entities.some(entity => entity.id === entityId && entity.status !== 'archived') && dataReviewSections(state, entityId).includes(section)
    && permitted(state, session, entityId, section, 'edit', now) && permitted(state, session, entityId, section, 'read', now);
}
export function canReadDataReview(state: WorkspaceState, session: WorkspaceSession, review: DataReview, now = new Date().toISOString()): boolean {
  return permitted(state, session, review.entityId, review.section, 'read', now);
}
export function dataReviewMeta(state: WorkspaceState, session: WorkspaceSession, now = new Date().toISOString(), permissions?: Record<string, { read: SectionKey[]; edit: SectionKey[] }>): DataReviewMeta {
  const createSections: Record<string, SectionKey[]> = {};
  const index = createDataReviewIndex(state);
  for (const entity of state.entities) {
    if (entity.status === 'archived') continue;
    const sections = index.sectionsFor(entity.id).filter(section => permissions
      ? !!permissions[entity.id]?.read.includes(section) && permissions[entity.id].edit.includes(section)
      : permitted(state, session, entity.id, section, 'edit', now) && permitted(state, session, entity.id, section, 'read', now));
    if (sections.length) createSections[entity.id] = sections;
  }
  return { createSections, generatedAt: now };
}

function authorLabel(session: WorkspaceSession): string {
  const label = session.actor.replace(/[\u0000-\u001f\u007f]/gu, '').trim().slice(0, 180);
  return label && !label.includes(session.principalId) ? label : session.isOwner ? 'Владелец пространства' : 'Участник рабочего пространства';
}
function snapshot(state: WorkspaceState, entityId: string, section: SectionKey): DataReviewFieldSnapshot[] {
  const entity = state.entities.find(item => item.id === entityId)!;
  const fields: DataReviewFieldSnapshot[] = [];
  if (section === 'overview') for (const [key, label] of [['name', 'Название'], ['address', 'Адрес'], ['description', 'Описание'], ['status', 'Состояние карточки'], ['source', 'Источник сведений']] as const) fields.push({ key: 'entity.' + key, label, value: entity[key] });
  for (const field of state.types.find(type => type.id === entity.typeId)?.fields || []) if (field.section === section) fields.push({
    key: 'data.' + field.key, label: field.label + (field.unit ? ' · ' + field.unit : ''), value: entity.data[field.key] ?? null,
  });
  return fields;
}

/** Self-authorizing and append-only. saveWorkspace atomically rechecks membership and workspace revision. */
export function applyDataReviewMutation(state: WorkspaceState, session: WorkspaceSession, mutation: DataReviewMutation, now = new Date().toISOString()): WorkspaceState {
  if (!mutation || typeof mutation !== 'object' || Array.isArray(mutation) || mutation.action !== 'data-review.create' || Object.keys(mutation).some(key => !['action', 'entityVersion', 'input'].includes(key))) throw new ApiError(422, 'DATA_REVIEW_ACTION', 'Неизвестное действие с проверкой данных.');
  const value = validateDataReviewInput(mutation.input);
  if (!canCreateDataReview(state, session, value.entityId, value.section, now)) throw new ApiError(403, 'DATA_REVIEW_ACCESS', 'Нет полномочий на проверку этого раздела карточки.');
  const entity = state.entities.find(item => item.id === value.entityId)!;
  if (!Number.isSafeInteger(mutation.entityVersion) || mutation.entityVersion < 1) throw new ApiError(422, 'DATA_REVIEW_VERSION', 'Укажите версию проверенной карточки.');
  if (entity.version !== mutation.entityVersion) throw new ApiError(409, 'CONFLICT', 'Карточка изменилась. Сверьте новую версию перед сохранением проверки.');
  const createdAt = new Date(now).toISOString(), today = getAktauCalendarDate(createdAt);
  if (value.checkedOn > today) throw new ApiError(422, 'DATA_REVIEW_FUTURE', 'Дата проверки не может быть позже сегодняшней даты в Актау.');
  if (value.status === 'confirmed' && value.checkedOn < getAktauCalendarDate(entity.updatedAt)) throw new ApiError(422, 'DATA_REVIEW_BEFORE_CHANGE', 'Дата подтверждения не может быть раньше последнего изменения этой версии карточки.');
  for (const documentId of value.documentIds) {
    const document = state.documents.find(item => item.id === documentId);
    if (!document || !canReadDocument(state, session, document, now)) throw new ApiError(403, 'DATA_REVIEW_DOCUMENT_ACCESS', 'Документ проверки недоступен.');
    if (!document.fileKey || document.demo || document.size <= 0) throw new ApiError(422, 'DATA_REVIEW_ORIGINAL', 'Для подтверждения приложите загруженный файл.');
    if (!dataReviewDocumentApplies(document, entity.id)) throw new ApiError(422, 'DATA_REVIEW_DOCUMENT_SCOPE', 'Документ должен относиться к этой карточке или иметь явную связь с ней.');
  }
  const createdBy = authorLabel(session);
  const review: DataReview = { ...value, id: 'data-review-' + crypto.randomUUID(), reviewedEntityVersion: entity.version,
    version: 1, fields: snapshot(state, entity.id, value.section), createdAt, createdBy };
  return { ...state, revision: state.revision + 1, dataReviews: [...(state.dataReviews || []), review],
    audit: [...state.audit, { id: 'audit-' + crypto.randomUUID(), entityId: entity.id, action: 'data-review.create',
      description: `Проверка раздела «${dataReviewSectionLabels[review.section]}»: ${dataReviewStatusLabels[review.status]}.`, actor: createdBy, at: createdAt,
      current: { id: review.id, section: review.section, status: review.status, version: review.version, reviewedEntityVersion: review.reviewedEntityVersion } }],
  };
}

/** Historical snapshots cannot restore a section, record reference, or evidence hidden by current access. */
export function dataReviewProjection(raw: WorkspaceState, session: WorkspaceSession, projected: WorkspaceState, now = new Date().toISOString()): DataReview[] {
  const documents = new Set(projected.documents.map(document => document.id));
  const visibleEntities = new Map(projected.entities.map(entity => [entity.id, entity]));
  const knownIds = new Set([...visibleEntities.keys(), ...[projected.documents, projected.works, projected.ledger, projected.tariffs, projected.readings || [], projected.workReports || [], projected.governanceInstructions || [], projected.governanceMeetings || [], projected.publications || [], projected.regulatoryCases || []].flatMap(items => items.map(item => item.id))]);
  return (raw.dataReviews || []).filter(review => visibleEntities.has(review.entityId) && canReadDataReview(raw, session, review, now)).map(review => {
    const entity = visibleEntities.get(review.entityId)!;
    const currentFields = new Map((raw.types.find(type => type.id === entity.typeId)?.fields || []).map(field => [field.key, field]));
    let fieldsRestricted = false;
    const fields = review.fields.flatMap(field => {
      if (session.isOwner) return [{ ...field }];
      const key = field.key.startsWith('data.') ? field.key.slice(5) : null;
      if (key && (!currentFields.has(key) || !permitted(raw, session, entity.id, currentFields.get(key)!.section, 'read', now))) { fieldsRestricted = true; return []; }
      // A shared route snapshot may predate the currently authorized endpoints.
      // Keep the historical original for the owner without leaking old locations.
      if (key && entity.data.geo_dataset_kind==='training' && ['network','hop_network_asset'].includes(entity.typeId)
        && ['geo_synthetic_geometry','geo_source_id','geo_longitude','geo_latitude','length'].includes(key)) { fieldsRestricted = true; return []; }
      if (key && RECORD_REFERENCE_FIELDS.has(key) && typeof field.value === 'string' && !knownIds.has(field.value)) { fieldsRestricted = true; return [{ ...field, value: null as FieldValue }]; }
      return [{ ...field }];
    });
    const documentIds = review.documentIds.filter(id => documents.has(id));
    const documentsRestricted = documentIds.length !== review.documentIds.length;
    return { ...review, fields, documentIds, documentsRestricted, fieldsRestricted,
      ...(documentsRestricted || fieldsRestricted ? { source: '', note: '' } : {}),
      createdBy: session.isOwner ? review.createdBy : 'Участник рабочего пространства' };
  });
}
