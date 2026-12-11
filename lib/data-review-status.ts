import type { DocumentRecord, Entity, SectionKey, WorkspaceState } from './contracts.ts';
import type { DataReview, DataReviewFreshness } from './data-review-contracts.ts';
import { getAktauCalendarDate } from './house-attention.ts';

export const DATA_REVIEW_DUE_SOON_DAYS = 7;
export const DATA_REVIEW_MAX_YEARS = 5;
const sectionOrder: SectionKey[] = ['overview', 'technical', 'utilities', 'condition', 'facade', 'finance', 'works', 'documents', 'relations', 'history'];

export interface DataReviewIndex {
  sectionsFor(entityId: string): SectionKey[];
  latestFor(entityId: string, section: SectionKey): DataReview | null;
  freshnessFor(entityId: string, section: SectionKey, now?: Date | string): DataReviewFreshness;
}

/** Reuse for queues: one pass over entities, types and reviews; lookups do not rescan the workspace. */
export function createDataReviewIndex(state: Pick<WorkspaceState, 'entities' | 'types' | 'dataReviews'>): DataReviewIndex {
  const entities = new Map(state.entities.map(entity => [entity.id, entity]));
  const typeSections = new Map(state.types.map(type => {
    const sections = new Set<SectionKey>(['overview', ...type.fields.map(field => field.section)]);
    return [type.id, sectionOrder.filter(section => sections.has(section))] as const;
  }));
  const reviews = new Map<string, Map<SectionKey, DataReview>>();
  for (const review of state.dataReviews || []) {
    const sections = reviews.get(review.entityId) || new Map<SectionKey, DataReview>();
    const current = sections.get(review.section);
    if (!current || review.createdAt >= current.createdAt) sections.set(review.section, review);
    reviews.set(review.entityId, sections);
  }
  return {
    sectionsFor(entityId) { const entity = entities.get(entityId); return entity ? [...(typeSections.get(entity.typeId) || ['overview'])] : []; },
    latestFor(entityId, section) { return reviews.get(entityId)?.get(section) || null; },
    freshnessFor(entityId, section, now = new Date()) { return freshness(entities.get(entityId), reviews.get(entityId)?.get(section) || null, now); },
  };
}

/** These are entity fields, independent of operational ledgers and other module collections. */
export function dataReviewSections(state: Pick<WorkspaceState, 'entities' | 'types'>, entityId: string): SectionKey[] {
  const entity = state.entities.find(item => item.id === entityId);
  if (!entity) return [];
  const sections = new Set<SectionKey>(['overview', ...(state.types.find(type => type.id === entity.typeId)?.fields.map(field => field.section) || [])]);
  return sectionOrder.filter(section => sections.has(section));
}

/** The newest submitted assessment supersedes earlier assessments; backdating does not rewrite history. */
export function latestDataReview(state: Pick<WorkspaceState, 'dataReviews'>, entityId: string, section: SectionKey): DataReview | null {
  let latest: DataReview | null = null;
  for (const review of state.dataReviews || []) if (review.entityId === entityId && review.section === section && (!latest || review.createdAt >= latest.createdAt)) latest = review;
  return latest;
}

/** Call with an authorized state. Dates use Aktau's calendar, including the whole due date. */
export function dataReviewFreshness(state: Pick<WorkspaceState, 'entities' | 'dataReviews'>, entityId: string, section: SectionKey, now: Date | string = new Date()): DataReviewFreshness {
  const entity = state.entities.find(item => item.id === entityId);
  const review = entity ? latestDataReview(state, entityId, section) : null;
  return freshness(entity, review, now);
}

function freshness(entity: Entity | undefined, review: DataReview | null, now: Date | string): DataReviewFreshness {
  if (!entity || !review) return { status: 'no_review', review: null, daysRemaining: null };
  const today = getAktauCalendarDate(now);
  const daysRemaining = review.nextReviewOn ? Math.round((Date.parse(review.nextReviewOn + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86_400_000) : null;
  if (review.reviewedEntityVersion !== entity.version) return { status: 'changed', review, daysRemaining };
  if (review.status !== 'confirmed') return { status: review.status, review, daysRemaining };
  const status = daysRemaining !== null && daysRemaining < 0 ? 'overdue'
    : daysRemaining !== null && daysRemaining <= DATA_REVIEW_DUE_SOON_DAYS ? 'due_soon' : 'confirmed';
  return { status, review, daysRemaining };
}

export function maxDataReviewDate(checkedOn: string): string {
  const [year, month, day] = checkedOn.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year + DATA_REVIEW_MAX_YEARS, month, 0)).getUTCDate();
  return `${year + DATA_REVIEW_MAX_YEARS}-${String(month).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
}

export function dataReviewDocumentApplies(document: Pick<DocumentRecord, 'entityId' | 'linkedRecordIds'>, entityId: string): boolean {
  return document.entityId === entityId || !!document.linkedRecordIds?.includes(entityId);
}

/** Selection aid for an authorized projection; the server separately checks read access and storage. */
export function dataReviewEvidenceDocuments(state: Pick<WorkspaceState, 'entities' | 'documents'>, entityId: string): DocumentRecord[] {
  if (!state.entities.some(entity => entity.id === entityId)) return [];
  return state.documents.filter(document => !document.demo && document.size > 0 && dataReviewDocumentApplies(document, entityId));
}
