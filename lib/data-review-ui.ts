import type { Entity, SectionKey, WorkspaceMeta, WorkspaceState } from './contracts.ts';
import type { DataReviewFreshness } from './data-review-contracts.ts';
import { dataReviewSectionLabels } from './data-review-contracts.ts';
import { createDataReviewIndex, maxDataReviewDate, type DataReviewIndex } from './data-review-status.ts';
import { houseAttentionDate } from './house-attention.ts';

type ReviewState = Pick<WorkspaceState, 'entities' | 'types' | 'dataReviews'>;
type ReviewMeta = Pick<WorkspaceMeta, 'isOwner' | 'role' | 'permissions' | 'canWrite' | 'dataReview'>;

export interface DataReviewSelection extends DataReviewFreshness {
  entity: Entity;
  section: SectionKey;
  key: string;
  currentSection: boolean;
  canCreate: boolean;
  readOnlyReason: 'archived' | 'historical_section' | 'permission' | null;
}

export const dataReviewSelectionKey = (entityId: string, section: SectionKey): string => entityId + '\0' + section;

/** Resolve only from the authorized projection; a historical target never grants current edit rights. */
export function resolveDataReviewSelection(state: ReviewState, meta: ReviewMeta, key: string, now: Date | string, index: DataReviewIndex = createDataReviewIndex(state)): DataReviewSelection | null {
  const parts = key.split('\0');
  if (parts.length !== 2 || !parts[0] || !Object.hasOwn(dataReviewSectionLabels, parts[1])) return null;
  const entity = state.entities.find(item => item.id === parts[0]), section = parts[1] as SectionKey;
  if (!entity) return null;
  const owner = meta.isOwner === true || meta.role === 'owner';
  if (!owner && !meta.permissions?.[entity.id]?.read.includes(section)) return null;
  const currentSection = index.sectionsFor(entity.id).includes(section), review = index.latestFor(entity.id, section);
  // Current queues omit archived entities and removed sections; their existing reviews remain addressable.
  if ((!currentSection || entity.status === 'archived') && !review) return null;
  const mayEdit = owner || !!meta.permissions?.[entity.id]?.edit.includes(section);
  const canCreate = entity.status !== 'archived' && currentSection && meta.canWrite && mayEdit && !!meta.dataReview?.createSections[entity.id]?.includes(section);
  return { entity, section, key, currentSection, canCreate,
    readOnlyReason: entity.status === 'archived' ? 'archived' : !currentSection ? 'historical_section' : !canCreate ? 'permission' : null,
    ...index.freshnessFor(entity.id, section, now) };
}

/** Native date controls can contain incomplete/out-of-range edits before form validation runs. */
export function dataReviewDateBounds(value: unknown): { min?: string; max?: string } {
  const checkedOn = houseAttentionDate(value);
  if (!checkedOn || checkedOn < '1900-01-01') return {};
  const nextDay = new Date(Date.parse(checkedOn + 'T00:00:00.000Z') + 86_400_000).toISOString().slice(0, 10);
  const lastDay = maxDataReviewDate(checkedOn);
  return { ...(houseAttentionDate(nextDay) ? { min: nextDay } : {}), ...(houseAttentionDate(lastDay) ? { max: lastDay } : {}) };
}
