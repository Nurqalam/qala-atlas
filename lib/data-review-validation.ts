import type { DataReview, DataReviewInput } from './data-review-contracts.ts';
import type { WorkspaceState, StoredRecordVisitor } from './contracts.ts';
import { ApiError } from './api-error.ts';
import { dataReviewSectionLabels } from './data-review-contracts.ts';
import { maxDataReviewDate } from './data-review-status.ts';
import { getAktauCalendarDate, houseAttentionDate } from './house-attention.ts';

const inputKeys = ['entityId', 'section', 'status', 'source', 'checkedOn', 'nextReviewOn', 'note', 'documentIds'];
const storedKeys = [...inputKeys, 'id', 'reviewedEntityVersion', 'version', 'fields', 'createdAt', 'createdBy'];
function fail(message: string): never { throw new ApiError(422, 'DATA_REVIEW_INPUT', message); }
function record(value: unknown, allowed: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) fail('Некорректные поля проверки данных.');
  return value as Record<string, unknown>;
}
function text(value: unknown, label: string, max: number, required = true): string {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value) || required && !value.trim()) fail(`${label}: укажите текст до ${max} символов.`);
  return value.trim();
}
function id(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 256 || /[\u0000-\u0020\u007f]/u.test(value)) fail('Некорректная ссылка на объект или документ.');
  return value;
}
function date(value: unknown): string {
  if (typeof value !== 'string' || !houseAttentionDate(value) || value < '1900-01-01') fail('Укажите существующую дату не ранее 1900 года.');
  return value;
}
function input(value: Record<string, unknown>): DataReviewInput {
  const entityId = id(value.entityId);
  if (typeof value.section !== 'string' || !Object.hasOwn(dataReviewSectionLabels, value.section)) fail('Неизвестный раздел карточки.');
  if (typeof value.status !== 'string' || !['confirmed', 'needs_update', 'unavailable'].includes(value.status)) fail('Выберите результат проверки данных.');
  const checkedOn = date(value.checkedOn), nextReviewOn = value.nextReviewOn === null ? null : date(value.nextReviewOn);
  if (nextReviewOn && (nextReviewOn <= checkedOn || nextReviewOn > maxDataReviewDate(checkedOn))) fail('Повторная проверка должна быть позже даты проверки и не более чем через пять лет.');
  if (!Array.isArray(value.documentIds) || value.documentIds.length > 30 || new Set(value.documentIds).size !== value.documentIds.length) fail('Выберите не более 30 разных документов.');
  const documentIds = value.documentIds.map(id);
  return { entityId, section: value.section as DataReviewInput['section'], status: value.status as DataReviewInput['status'],
    source: text(value.source, 'Источник проверки', 1500), checkedOn, nextReviewOn,
    note: text(value.note, 'Комментарий', 4000, value.status !== 'confirmed'), documentIds };
}

/** Never accepts server-owned fields, snapshots, timestamps or author identities from a client. */
export function validateDataReviewInput(value: unknown): DataReviewInput { return input(record(value, inputKeys)); }

/** Fail closed on malformed stored reviews; old workspaces legitimately have no review collection. */
export function validateStoredDataReviews(state: Pick<WorkspaceState, 'dataReviews' | 'entities'>, visit?:StoredRecordVisitor): void {
  if (state.dataReviews === undefined) return;
  try {
    if (!Array.isArray(state.dataReviews)) fail('Некорректная коллекция проверок.');
    const seen = new Set<string>(), entities = new Map(state.entities.map(entity => [entity.id, entity]));
    for (const item of state.dataReviews) {
      visit?.('dataReviews',item?.id);
      const value = record(item, storedKeys), parsed = input(value), reviewId = id(value.id);
      if (seen.has(reviewId)) fail('Повторяющийся идентификатор проверки.');
      seen.add(reviewId);
      const entity = entities.get(parsed.entityId);
      if (!entity || !Number.isSafeInteger(value.reviewedEntityVersion) || Number(value.reviewedEntityVersion) < 1 || Number(value.reviewedEntityVersion) > entity.version || value.version !== 1) fail('Некорректная версия проверенной карточки.');
      if (typeof value.createdAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value.createdAt) || !Number.isFinite(Date.parse(value.createdAt)) || parsed.checkedOn > getAktauCalendarDate(value.createdAt)) fail('Некорректная дата сохранённой проверки.');
      text(value.createdBy, 'Автор', 180);
      if (!Array.isArray(value.fields) || !value.fields.length || value.fields.length > 85) fail('Отсутствует снимок проверенных полей.');
      const fieldKeys = new Set<string>();
      for (const field of value.fields) {
        const snapshot = record(field, ['key', 'label', 'value']);
        if (typeof snapshot.key !== 'string' || !/^(?:entity\.(?:name|address|description|status|source)|data\.[a-z][a-zA-Z0-9_]{0,63})$/u.test(snapshot.key) || fieldKeys.has(snapshot.key) || snapshot.key.startsWith('entity.') && parsed.section !== 'overview') fail('Некорректное поле снимка.');
        fieldKeys.add(snapshot.key); text(snapshot.label, 'Название поля', 180);
        if (!(snapshot.value === null || typeof snapshot.value === 'string' && snapshot.value.length <= 5000 || typeof snapshot.value === 'number' && Number.isFinite(snapshot.value) || typeof snapshot.value === 'boolean')) fail('Некорректное значение снимка.');
      }
      const normalized: DataReview = { ...item, ...parsed };
      if (JSON.stringify(normalized) !== JSON.stringify(item)) fail('Ненормализованные поля сохранённой проверки.');
    }
  } catch {
    throw new ApiError(500, 'DATA_REVIEW_STORAGE', 'Не удалось проверить сохранённую историю актуальности данных.');
  }
}

/** Used by the repository before any write: no other feature may rewrite or remove review history. */
export function assertDataReviewsAppendOnly(previous: Pick<WorkspaceState, 'dataReviews'>, next: Pick<WorkspaceState, 'dataReviews'>): void {
  const before = previous.dataReviews || [], after = next.dataReviews || [];
  if (after.length < before.length || before.some((review, index) => JSON.stringify(after[index]) !== JSON.stringify(review))) throw new ApiError(422, 'DATA_REVIEW_IMMUTABLE', 'История проверок дополняется новыми записями; изменение, перестановка или удаление прежних проверок недоступны.');
}
