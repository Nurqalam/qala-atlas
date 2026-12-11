import type { WorkspaceState } from './contracts';
import type { WorkspaceMembership, WorkspaceSession } from './membership-contracts';
import { ApiError } from './api-error.ts';
import { findMembershipById, membership, type SqlDatabase } from './membership-store.ts';
import { isServicedObject } from './serviced-object.ts';
import type { HouseRequest } from './request-contracts';

/** Only the owner can inspect the bounded handler roster; final domain policy checks each candidate. */
export async function loadRequestMemberships(db: SqlDatabase, state: WorkspaceState, session: WorkspaceSession, entityId: string, now = new Date().toISOString()): Promise<WorkspaceMembership[]> {
  const house = state.entities.find(item => item.id === entityId);
  if (!session.isOwner || !house || !isServicedObject(state, entityId) || house.status === 'archived') throw new ApiError(403, 'REQUEST_ACCESS', 'Назначение обработчика доступно владельцу пространства для действующего обслуживаемого объекта.');
  const ancestors: string[] = []; let current = house;
  while (current && !ancestors.includes(current.id)) {
    ancestors.push(current.id);
    const parent = current.parentId ? state.entities.find(item => item.id === current.parentId) : undefined;
    if (!parent) break;
    current = parent;
  }
  const result = await db.prepare("SELECT m.* FROM workspace_members m WHERE m.workspace_id=? AND m.revoked_at IS NULL AND m.valid_from<=? AND (m.valid_to IS NULL OR m.valid_to>?) AND m.organization_id IS NOT NULL AND m.role IN ('operator','manager') AND EXISTS (SELECT 1 FROM json_each(m.entity_ids) roots WHERE roots.value IN (SELECT value FROM json_each(?))) ORDER BY m.email LIMIT 1001").bind(session.workspaceId, now, now, JSON.stringify(ancestors)).all<Record<string, unknown>>();
  if (result.results.length > 1000) throw new ApiError(422, 'TEAM_SCOPE', 'У дома более 1000 возможных обработчиков. Уточните закрепления сотрудников.');
  return result.results.map(membership);
}

/** Identity comes from the stored request, never from submitted recipient fields. */
export async function loadRequestApplicantMembership(db: SqlDatabase, session: WorkspaceSession, record: HouseRequest, now = new Date().toISOString()): Promise<WorkspaceMembership | null> {
  if (!record.applicantPrincipalId || record.applicantPrincipalId === session.ownerId) return null;
  return findMembershipById(db, session.workspaceId, record.applicantPrincipalId, record.applicantId, now);
}
