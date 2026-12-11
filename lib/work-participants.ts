import type { WorkOrder, WorkResponsibility } from './contracts.ts';
import type { WorkspaceSession } from './membership-contracts.ts';

export const OWNER_PARTICIPANT_ID = 'owner';

export function currentParticipantId(session: WorkspaceSession): string {
  return session.isOwner ? OWNER_PARTICIPANT_ID : session.membership?.id || '';
}

/** Legacy work has no personal routing. An explicitly empty assignment is unassigned. */
export function executionParticipantAllowed(session: WorkspaceSession, work: WorkOrder): boolean {
  return session.isOwner || !work.responsibility || work.responsibility.executorId === currentParticipantId(session);
}

export function reviewParticipantAllowed(session: WorkspaceSession, work: WorkOrder): boolean {
  if (session.isOwner || !work.responsibility) return true;
  const participant = currentParticipantId(session);
  return !!participant && [work.responsibility.reviewerId, work.responsibility.reviewerDeputyId].includes(participant);
}

export function projectResponsibility(value: WorkResponsibility, session: WorkspaceSession): WorkResponsibility {
  if (session.isOwner || ['operator', 'manager', 'lift'].includes(session.membership?.role || '')) return { ...value };
  return { ...value, executorId: null, executorLabel: null, reviewerId: null, reviewerLabel: null, reviewerDeputyId: null, reviewerDeputyLabel: null, updatedBy: '', reason: '', participantsRestricted: true };
}
