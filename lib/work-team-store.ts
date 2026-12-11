import type { WorkspaceState } from './contracts';
import type { WorkspaceMembership, WorkspaceSession } from './membership-contracts';
import { membership, type SqlDatabase } from './membership-store';
import { ApiError } from './api-error';

/** Query only members whose configured roots can contain this work's target. */
export async function loadWorkTeamMemberships(db: SqlDatabase, state: WorkspaceState, session: WorkspaceSession, workId: string, now = new Date().toISOString()): Promise<WorkspaceMembership[]> {
  const work = state.works.find(item => item.id === workId);
  if (!work) throw new ApiError(404, 'WORK_ACCESS', 'Работа недоступна.');
  const ancestorIds: string[] = [];
  let current = state.entities.find(entity => entity.id === work.entityId);
  while (current && !ancestorIds.includes(current.id)) {
    ancestorIds.push(current.id);
    current = current.parentId ? state.entities.find(entity => entity.id === current!.parentId) : undefined;
  }
  if (!ancestorIds.length) return [];
  const result = await db.prepare("SELECT m.* FROM workspace_members m WHERE m.workspace_id=? AND m.revoked_at IS NULL AND m.valid_from<=? AND (m.valid_to IS NULL OR m.valid_to>?) AND m.role IN ('operator','manager','lift') AND EXISTS (SELECT 1 FROM json_each(m.entity_ids) roots WHERE roots.value IN (SELECT value FROM json_each(?))) ORDER BY m.email LIMIT 1001").bind(session.workspaceId, now, now, JSON.stringify(ancestorIds)).all<Record<string, unknown>>();
  if (result.results.length > 1000) throw new ApiError(422, 'TEAM_SCOPE', 'У объекта слишком много назначенных участников. Уточните закрепления сотрудников перед назначением работы.');
  return result.results.map(membership);
}
