import { ApiError } from './api-error.ts';
import type { WorkspaceState } from './contracts.ts';
import type { WorkspaceMembership, WorkspaceSession } from './membership-contracts.ts';

/** The write transaction rechecks permissions that may expire after request authorization. */
export function workspaceWriteGuard(previous: WorkspaceState, workspaceId: string, session: WorkspaceSession | undefined, now: string, targetMemberships: WorkspaceMembership[] = []): { sql: string; values: unknown[] } {
  // A membership can be revoked without changing the workspace revision. Bind every new assignee atomically.
  let targetsSql = ''; const targetsValues: unknown[] = [];
  const checkedOrganizations = new Set<string>();
  for (const target of [...new Map(targetMemberships.map(member => [member.id, member])).values()]) {
    targetsSql += ' AND EXISTS (SELECT 1 FROM workspace_members t WHERE t.id=? AND t.workspace_id=? AND t.principal_id=? AND t.version=? AND t.revoked_at IS NULL AND t.valid_from<=? AND (t.valid_to IS NULL OR t.valid_to>?))';
    targetsValues.push(target.id, workspaceId, target.principalId, target.version, now, now);
    const targetAssignment = target.organizationId ? previous.organizationAssignments?.find(assignment => assignment.organizationId === target.organizationId) : undefined;
    if (targetAssignment && !checkedOrganizations.has(targetAssignment.organizationId)) {
      checkedOrganizations.add(targetAssignment.organizationId);
      targetsSql += " AND EXISTS (SELECT 1 FROM module_records ta WHERE ta.workspace_id=? AND ta.collection='organizationAssignments' AND ta.id=? AND json_extract(ta.payload,'$.organizationId')=? AND json_extract(ta.payload,'$.version')=? AND json_extract(ta.payload,'$.revokedAt') IS NULL AND julianday(json_extract(ta.payload,'$.validFrom'))<=julianday(?) AND (json_extract(ta.payload,'$.validTo') IS NULL OR julianday(json_extract(ta.payload,'$.validTo'))>julianday(?)))";
      targetsValues.push(workspaceId, targetAssignment.id, targetAssignment.organizationId, targetAssignment.version, now, now);
    }
  }
  if (!session || session.isOwner) return { sql: targetsSql, values: targetsValues };
  const member = session.membership;
  const memberSql = ' AND EXISTS (SELECT 1 FROM workspace_members WHERE id=? AND workspace_id=? AND principal_id=? AND version=? AND revoked_at IS NULL AND valid_from<=? AND (valid_to IS NULL OR valid_to>?))';
  const memberValues = [member?.id ?? '', workspaceId, session.principalId, member?.version ?? 0, now, now];
  const assignment = member?.organizationId ? previous.organizationAssignments?.find(item => item.organizationId === member.organizationId) : undefined;
  if (!assignment) return { sql: memberSql + targetsSql, values: [...memberValues, ...targetsValues] };
  const assignmentSql = " AND EXISTS (SELECT 1 FROM module_records a WHERE a.workspace_id=? AND a.collection='organizationAssignments' AND a.id=? AND json_extract(a.payload,'$.organizationId')=? AND json_extract(a.payload,'$.version')=? AND json_extract(a.payload,'$.revokedAt') IS NULL AND julianday(json_extract(a.payload,'$.validFrom'))<=julianday(?) AND (json_extract(a.payload,'$.validTo') IS NULL OR julianday(json_extract(a.payload,'$.validTo'))>julianday(?)))";
  return { sql: memberSql + assignmentSql + targetsSql, values: [...memberValues, workspaceId, assignment.id, assignment.organizationId, assignment.version, now, now, ...targetsValues] };
}

/** Optional revision for an out-of-band reviewed writer; existing normal UI commands may omit it. */
export function assertExpectedWorkspaceRevision(request: Request, revision: number) {
  const expected=request.headers.get('x-qala-expected-revision');
  if (expected===null) return;
  if (!/^(0|[1-9]\d*)$/u.test(expected) || !Number.isSafeInteger(Number(expected))) {
    throw new ApiError(422,'VALIDATION','Некорректная ожидаемая ревизия.');
  }
  if (Number(expected)!==revision) throw new ApiError(409,'CONFLICT','Ревизия пространства изменилась. Требуется новый план.');
}