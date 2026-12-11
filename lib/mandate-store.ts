import type { WorkspaceState } from './contracts';
import type { WorkspaceMembership, WorkspaceSession } from './membership-contracts';
import type { MandateMutation } from './mandate-contracts';
import { canReadMandate } from './mandates.ts';
import { findMembershipById, membership, type SqlDatabase } from './membership-store.ts';

/** Bounded lookup: no roster or principal identifiers are returned to the caller's browser. */
export async function loadMandateSubjectMembership(db: SqlDatabase, session: WorkspaceSession, state: WorkspaceState, mutation: MandateMutation, now = new Date().toISOString()): Promise<WorkspaceMembership | null> {
  if (mutation.action === 'mandate.inbox.read') return null;
  if (mutation.action === 'mandate.create') {
    const subjectId = mutation.input?.subjectId;
    if (subjectId === 'owner') return null;
    if (typeof subjectId !== 'string' || !subjectId || subjectId.length > 256 || !session.isOwner && subjectId !== session.membership?.id) return null;
    const row = await db.prepare('SELECT * FROM workspace_members WHERE workspace_id=? AND id=? AND revoked_at IS NULL AND valid_from<=? AND (valid_to IS NULL OR valid_to>?)').bind(session.workspaceId, subjectId, now, now).first<Record<string, unknown>>();
    return row ? membership(row) : null;
  }
  const record = state.mandates?.find(item => item.id === mutation.id);
  if (!record || !canReadMandate(state, session, record, now) || !record.subjectPrincipalId || record.subjectPrincipalId === session.ownerId) return null;
  // The stored subject controls identity even if an update forges a different input.subjectId.
  return findMembershipById(db, session.workspaceId, record.subjectPrincipalId, record.subjectId, now);
}
