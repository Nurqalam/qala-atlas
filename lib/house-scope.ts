import type { Entity, WorkspaceState } from './contracts.ts';

type EntityState = Pick<WorkspaceState, 'entities'>;
export const isHouseEntity = (entity: Pick<Entity, 'typeId'>) => entity.typeId === 'building' || entity.typeId === 'geo_building';

/** The nearest house is a boundary even in a malformed nested-house hierarchy. */
export function getHouseScopeId(state: EntityState, entityId: string): string | null {
  const byId = new Map(state.entities.map(entity => [entity.id, entity]));
  const seen = new Set<string>();
  let current = byId.get(entityId);
  while (current && !seen.has(current.id)) {
    if (isHouseEntity(current)) return current.id;
    seen.add(current.id);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return null;
}

/** Descendant membership cannot pass through a different house. */
export function isWithinHouseScope(state: EntityState, childId: string, rootId: string): boolean {
  const byId = new Map(state.entities.map(entity => [entity.id, entity]));
  const seen = new Set<string>();
  let current = byId.get(childId);
  while (current && !seen.has(current.id)) {
    if (current.id === rootId) return true;
    if (isHouseEntity(current)) return false;
    seen.add(current.id);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return false;
}

/** House work may reference sibling records; a city network may reference its own records. */
export function isWorkReferenceInScope(state: EntityState, targetEntityId: string, referenceId: string): boolean {
  const targetHouse = getHouseScopeId(state, targetEntityId);
  const referenceHouse = getHouseScopeId(state, referenceId);
  if (targetHouse || referenceHouse) return targetHouse !== null && targetHouse === referenceHouse;
  return isWithinHouseScope(state, referenceId, targetEntityId);
}
