import type { FieldValue, SectionKey } from './contracts.ts';

export type DataReviewStatus = 'confirmed' | 'needs_update' | 'unavailable';
export type DataReviewFreshnessStatus = 'no_review' | DataReviewStatus | 'changed' | 'overdue' | 'due_soon';

/** A review concerns fields of one entity section, never a whole house or a bank balance. */
export interface DataReviewInput {
  entityId: string;
  section: SectionKey;
  status: DataReviewStatus;
  /** Plain text; not HTML. */
  source: string;
  checkedOn: string;
  nextReviewOn: string | null;
  /** Plain text; not HTML. */
  note: string;
  documentIds: string[];
}
export interface DataReviewFieldSnapshot { key: string; label: string; value: FieldValue }
export interface DataReview extends DataReviewInput {
  id: string;
  reviewedEntityVersion: number;
  version: 1;
  fields: DataReviewFieldSnapshot[];
  createdAt: string;
  createdBy: string;
  /** Projection flags only: hidden evidence and historical fields are not disclosed. */
  documentsRestricted?: boolean;
  fieldsRestricted?: boolean;
}
export interface DataReviewMeta { createSections: Record<string, SectionKey[]>; generatedAt: string }
export interface DataReviewFreshness {
  status: DataReviewFreshnessStatus;
  review: DataReview | null;
  daysRemaining: number | null;
}
export type DataReviewMutation = { action: 'data-review.create'; entityVersion: number; input: DataReviewInput };

export const dataReviewStatusLabels: Record<DataReviewStatus, string> = {
  confirmed: 'Сведения подтверждены', needs_update: 'Требуется обновление', unavailable: 'Не удалось проверить',
};
export const dataReviewFreshnessLabels: Record<DataReviewFreshnessStatus, string> = {
  no_review: 'Проверка не зафиксирована', ...dataReviewStatusLabels,
  changed: 'Данные изменились после проверки', overdue: 'Срок повторной проверки прошёл', due_soon: 'Скоро повторная проверка',
};
export const dataReviewSectionLabels: Record<SectionKey, string> = {
  overview: 'Общие сведения', technical: 'Технические характеристики', utilities: 'Инженерные системы',
  condition: 'Состояние', facade: 'Фасад', finance: 'Финансовые поля карточки', works: 'Поля работ в карточке',
  documents: 'Поля документов в карточке', relations: 'Поля связей в карточке', history: 'Поля истории в карточке',
};
