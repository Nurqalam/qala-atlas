import { FEATURED_HOUSE_ID } from './aktau-evidence.ts';
import type { WorkspaceMeta, WorkspaceState } from './contracts.ts';
import { formatAktauRoute } from './house-passport-route.ts';

export const T2_DEMO_LABEL = 'Учебный сценарий';
const t2HouseId = 'CS28-H2';
const t2WaterCaseId = 'CS28-H2-C01';

export function formatT2DemoMapRoute({ workspaceId, membershipId }: Pick<WorkspaceMeta, 'workspaceId' | 'membershipId'>) {
  return formatAktauRoute({
    view: 'city', featureId: FEATURED_HOUSE_ID, location: { nodeId: 'passport' },
    workspaceId, membershipId: membershipId ?? undefined,
  });
}

/** Link to the request already present in the current user's case projection. */
export function getT2DemoRequest(state: Pick<WorkspaceState, 'mode' | 'entities' | 'requests'>) {
  if (state.mode !== 'demo') return undefined;
  const records = state.entities.find(entity =>
    entity.id === t2WaterCaseId && entity.parentId === t2HouseId && entity.data.caseKey === t2WaterCaseId)?.data.caseRecordIds;
  if (typeof records !== 'string' || records.length > 4000) return undefined;
  let ids: unknown;
  try { ids = JSON.parse(records); } catch { return undefined; }
  if (!Array.isArray(ids)) return undefined;
  return state.requests?.find(request =>
    ids.includes(request.id) && request.entityId === t2HouseId && request.kind === 'maintenance');
}
