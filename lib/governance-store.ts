import type { WorkspaceState } from './contracts';
import type { WorkspaceMembership, WorkspaceSession } from './membership-contracts';
import { membership, type SqlDatabase } from './membership-store';
import { ApiError } from './api-error';
import { canPrepareGovernance } from './governance';

/** Only potential members of the target hierarchy are read; domain policy narrows by organization and rights. */
export async function loadGovernanceMemberships(db: SqlDatabase, state: WorkspaceState, session: WorkspaceSession, entityId: string, now = new Date().toISOString()): Promise<WorkspaceMembership[]> {
  if (!canPrepareGovernance(state, session, entityId, now)) throw new ApiError(403, 'GOVERNANCE_ACCESS', 'Назначение исполнителей недоступно.');
  const ancestors: string[] = []; let current = state.entities.find(item => item.id === entityId);
  while (current && !ancestors.includes(current.id)) { ancestors.push(current.id); current = current.parentId ? state.entities.find(item => item.id === current!.parentId) : undefined; }
  const result = await db.prepare("SELECT m.* FROM workspace_members m WHERE m.workspace_id=? AND m.revoked_at IS NULL AND m.valid_from<=? AND (m.valid_to IS NULL OR m.valid_to>?) AND m.role IN ('operator','manager','lift') AND EXISTS (SELECT 1 FROM json_each(m.entity_ids) roots WHERE roots.value IN (SELECT value FROM json_each(?))) ORDER BY m.email LIMIT 1001").bind(session.workspaceId, now, now, JSON.stringify(ancestors)).all<Record<string, unknown>>();
  if (result.results.length > 1000) throw new ApiError(422, 'TEAM_SCOPE', 'Уточните область назначения: у объекта более 1000 участников.');
  return result.results.map(membership);
}
