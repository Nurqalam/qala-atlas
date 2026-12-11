import type { WorkspaceState } from './contracts.ts';
import type { WorkspaceSession } from './membership-contracts.ts';
import type { AccessInspectionSource } from './access-inspection-contracts.ts';
import { inspectAccess, validateAccessInspectionRequest } from './access-inspection.ts';
import { getAccessSubject, type SqlDatabase } from './membership-store.ts';
import { requireOwner } from './workspace-policy.ts';

/** Owner diagnostics only. Existing membership records always come from this workspace. */
export async function inspectWorkspaceAccess(
  db: SqlDatabase, state: WorkspaceState, session: WorkspaceSession,
  raw: unknown, now = new Date().toISOString(),
) {
  requireOwner(session);
  const request = validateAccessInspectionRequest(state, raw);
  let source: AccessInspectionSource;
  if (request.subject.kind === 'member') {
    source = { kind: 'member', member: await getAccessSubject(db, session.workspaceId, 'member', request.subject.id) };
  } else if (request.subject.kind === 'invitation') {
    source = { kind: 'invitation', invitation: await getAccessSubject(db, session.workspaceId, 'invitation', request.subject.id) };
  } else {
    source = { kind: 'draft', grant: request.subject.grant };
  }
  return inspectAccess(state, { workspaceId: session.workspaceId, ownerId: session.ownerId }, source, request.entityId, now);
}
