import { validMembershipId } from './workspace-context.ts';
import type { Entity, WorkspaceMeta, WorkspaceState } from './contracts.ts';

/** Works on the server-filtered projection; inaccessible parents remain outside the tree. */
export function recordAncestors(state: Pick<WorkspaceState, 'entities'>, id: string): Entity[] {
  const byId = new Map(state.entities.map(entity => [entity.id, entity]));
  const path: Entity[] = [];
  const seen = new Set<string>();
  let current = byId.get(id);
  while (current && !seen.has(current.id)) {
    seen.add(current.id); path.push(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return path.reverse();
}

export { canCreateRecord } from './record-creation.ts';

export interface VisibleRecordRow { entity: Entity; depth: number; childCount: number }

/** Iterative traversal avoids call-stack limits when many nested sections are open. */
export function visibleRecordRows(state: Pick<WorkspaceState, 'entities'>, expanded: ReadonlySet<string>): VisibleRecordRow[] {
  const byId = new Map(state.entities.map(entity => [entity.id, entity]));
  const children = new Map<string, Entity[]>();
  for (const entity of state.entities) {
    if (entity.parentId && entity.parentId !== entity.id && byId.has(entity.parentId)) {
      const siblings = children.get(entity.parentId) || [];
      siblings.push(entity); children.set(entity.parentId, siblings);
    }
  }
  const roots = state.entities.filter(entity => !entity.parentId || !byId.has(entity.parentId));
  const stack = roots.slice().reverse().map(entity => ({ entity, depth: 0 }));
  const seen = new Set<string>(), result: VisibleRecordRow[] = [];
  while (stack.length) {
    const row = stack.pop()!;
    if (seen.has(row.entity.id)) continue;
    seen.add(row.entity.id);
    const nested = children.get(row.entity.id) || [];
    result.push({ ...row, childCount: nested.length });
    if (expanded.has(row.entity.id)) for (let index = nested.length - 1; index >= 0; index--) stack.push({ entity: nested[index], depth: row.depth + 1 });
  }
  return result;
}

export function canEditRecord(meta: WorkspaceMeta | undefined, entity: Entity): boolean {
  if (!meta?.canWrite) return false;
  if (meta.isOwner || meta.role === 'owner') return true;
  if (entity.createdByOrganizationId && entity.createdByOrganizationId !== meta.organizationId) return false;
  return !!meta.permissions?.[entity.id]?.edit.length;
}

const identifier = (value: string | null) => value && /^[a-zA-Z0-9][a-zA-Z0-9:._/-]{0,255}$/.test(value) ? value : null;
export function formatRecordRoute(id: string, workspaceId?: string, membershipId?: string | null): string {
  if (!identifier(id)) return '#records';
  const params = new URLSearchParams({ id });
  if (workspaceId && identifier(workspaceId)) params.set('workspace', workspaceId);
  if (membershipId && validMembershipId(membershipId)) params.set('membershipId', membershipId);
  return '#records?' + params.toString();
}
export function parseRecordRoute(hash: string): { id: string; workspaceId?: string; membershipId?: string } | null {
  if (hash.length > 1500 || !hash.startsWith('#records?')) return null;
  const params = new URLSearchParams(hash.slice('#records?'.length));
  if (params.getAll('id').length !== 1 || params.getAll('workspace').length > 1 || params.getAll('membershipId').length > 1) return null;
  const id = identifier(params.get('id'));
  const workspaceId = identifier(params.get('workspace'));
  const membershipId = params.get('membershipId');
  if (params.has('membershipId') && (!membershipId || !validMembershipId(membershipId))) return null;
  if (!id || (params.has('workspace') && !workspaceId)) return null;
  return { id, ...(membershipId ? { membershipId } : {}), ...(workspaceId ? { workspaceId } : {}) };
}
