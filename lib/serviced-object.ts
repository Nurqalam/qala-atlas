import type { WorkspaceState } from './contracts.ts';
import { isHouseEntity } from './house-scope.ts';

/** A separately managed non-residential building can use the same operational
 * correspondence. This classification never grants access or implies housing. */
export function isServicedObject(state: WorkspaceState, id: string): boolean {
  const entity = state.entities.find(item => item.id === id);
  return !!entity && (isHouseEntity(entity) || ['facility', 'hop_facility_asset'].includes(entity.typeId) && state.entities.some(item => item.parentId === id && item.typeId === 'hop_business_profile'));
}

export function getServicedObjectScopeId(state: WorkspaceState, id: string): string | null {
  const seen = new Set<string>(); let current: string | null = id;
  while (current && !seen.has(current)) {
    seen.add(current);
    if (isServicedObject(state, current)) return current;
    current = state.entities.find(item => item.id === current)?.parentId ?? null;
  }
  return null;
}
