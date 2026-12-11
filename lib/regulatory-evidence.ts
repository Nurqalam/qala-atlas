import type { Entity, WorkspaceState } from './contracts.ts';
import type { RegulatoryCase } from './regulatory-contracts.ts';
import { isHouseEntity } from './house-scope.ts';

/** Selection aid for an already-authorized projection. Storage and permissions are rechecked on submission. */
export function regulatoryEvidenceDocuments(state: Pick<WorkspaceState, 'entities' | 'documents'>, record: Pick<RegulatoryCase, 'id' | 'entityId' | 'instructionId' | 'workId' | 'meetingId'>) {
  const entities = new Map(state.entities.map(entity => [entity.id, entity]));
  const houses = new Map<string, string | null>();
  function houseFor(id: string): string | null {
    if (houses.has(id)) return houses.get(id)!;
    let current: Entity | undefined = entities.get(id), house: string | null = null;
    const path = new Set<string>();
    while (current && !path.has(current.id)) {
      if (isHouseEntity(current)) { house = current.id; break; }
      if (houses.has(current.id)) { house = houses.get(current.id)!; break; }
      path.add(current.id); current = current.parentId ? entities.get(current.parentId) : undefined;
    }
    houses.set(id, house); for (const key of path) houses.set(key, house);
    return house;
  }
  const house = houseFor(record.entityId);
  const contexts = new Set([record.id, record.entityId, record.instructionId, record.workId, record.meetingId].filter((id): id is string => !!id));
  return state.documents.filter(document => !document.demo && document.size > 0 && (
    document.entityId === record.entityId || house !== null && houseFor(document.entityId) === house || document.linkedRecordIds?.some(id => contexts.has(id))
  ));
}
