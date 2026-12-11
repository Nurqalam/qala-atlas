import type { Entity, WorkspaceState, ViewRole, SectionKey } from './contracts.ts';
import { isHouseEntity } from './house-scope.ts';

export interface AccessGrant {
  principalId: string; role: ViewRole; entityIds: string[]; modules: SectionKey[];
  validFrom: string; validTo: string | null;
}
export type AccessAction = 'read' | 'edit' | 'accept' | 'configure';
const roleModules: Record<ViewRole, SectionKey[]> = {
  operator: ['overview','technical','utilities','condition','facade','finance','works','documents','relations','history'],
  manager: ['overview','technical','utilities','condition','facade','finance','works','documents','relations','history'],
  lift: ['overview','technical','utilities','condition','works','documents','history'],
  resident: ['overview','technical','utilities','condition','facade','finance','works','documents'],
  public: ['overview','utilities','condition'],
};

function accessInstant(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) return null;
  const calendar = value.slice(0, 10);
  const calendarTime = Date.parse(calendar + 'T00:00:00.000Z');
  const instant = Date.parse(value);
  return Number.isFinite(calendarTime) && new Date(calendarTime).toISOString().slice(0, 10) === calendar && Number.isFinite(instant) ? instant : null;
}

export function isAccessPeriodActive(validFrom: string, validTo: string | null, now = new Date().toISOString()): boolean {
  const instant = accessInstant(now), from = accessInstant(validFrom), to = validTo === null ? Infinity : accessInstant(validTo);
  return instant !== null && from !== null && to !== null && from <= instant && to > instant;
}

export function inScope(state: WorkspaceState, entityId: string, roots: string[]): boolean {
  const seen = new Set<string>();
  let current: Entity | undefined = state.entities.find(entity => entity.id === entityId);
  let crossedHouse = false;
  const hasHouseAncestor = (entity: Entity) => {
    const visited = new Set<string>();
    let ancestor: Entity | undefined = entity;
    while (ancestor && !visited.has(ancestor.id)) {
      if (isHouseEntity(ancestor)) return true;
      visited.add(ancestor.id);
      ancestor = ancestor.parentId ? state.entities.find(item => item.id === ancestor!.parentId) : undefined;
    }
    return false;
  };
  while (current && !seen.has(current.id)) {
    // A district/city root may intentionally include several houses. A house or
    // its component must never inherit the contents of another nested house.
    if (roots.includes(current.id) && (!crossedHouse || !hasHouseAncestor(current))) return true;
    if (isHouseEntity(current)) crossedHouse = true;
    seen.add(current.id);
    current = current.parentId ? state.entities.find(entity => entity.id === current!.parentId) : undefined;
  }
  return false;
}

export function canAccess(state: WorkspaceState, grants: AccessGrant[], principalId: string,
  entityId: string, section: SectionKey, action: AccessAction, now = new Date().toISOString()): boolean {
  const entity=state.entities.find(e=>e.id===entityId);
  if (!entity) return false;
  return grants.some(grant=> {
    if(grant.principalId!==principalId || !isAccessPeriodActive(grant.validFrom,grant.validTo,now)) return false;
    if(!Array.isArray(grant.entityIds) || !Array.isArray(grant.modules) || !inScope(state,entityId,grant.entityIds) || !grant.modules.includes(section) || !roleModules[grant.role]?.includes(section)) return false;
    if(grant.role==='public') return action==='read' && entity.visibility==='public';
    if(grant.role==='resident') return action==='read' && entity.visibility!=='staff';
    if(action==='configure') return grant.role==='operator';
    if(action==='accept') return grant.role==='operator' || grant.role==='manager';
    return true;
  });
}
