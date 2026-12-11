import type { Entity, OrganizationAssignment, SectionKey, WorkspaceState } from './contracts.ts';
import type { WorkspaceInvitation, WorkspaceMembership } from './membership-contracts.ts';
import { canAccess, inScope, isAccessPeriodActive } from './access.ts';

export interface OrganizationAccessOverview {
  members: WorkspaceMembership[];
  invitations: WorkspaceInvitation[];
  hasMore?: { members: boolean; invitations: boolean };
}

export type AssignmentReadiness = 'missing' | 'active' | 'scheduled' | 'expired' | 'revoked' | 'invalid';
export type MembershipReadiness = 'active' | 'scheduled' | 'expired' | 'revoked' | 'organization_inactive' | 'assignment_inactive' | 'scope_missing';
export type OrganizationReadiness = 'missing_organization' | 'organization_archived' | 'missing_assignment' | 'assignment_invalid' | 'assignment_scheduled' | 'assignment_expired' | 'assignment_revoked' | 'members_loading' | 'members_unknown' | 'members_needed' | 'ready';

export function accessCalendarDay(instant: string, inclusiveEnd = false): string {
  const timestamp = Date.parse(instant) - (inclusiveEnd ? 1 : 0);
  if (!Number.isFinite(timestamp)) return '';
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Aqtau', year: 'numeric', month: '2-digit', day: '2-digit' }).format(timestamp);
}

export function assignmentReadiness(assignment: OrganizationAssignment | undefined, now: string): AssignmentReadiness {
  if (!assignment) return 'missing';
  if (assignment.revokedAt) return 'revoked';
  if (isAccessPeriodActive(assignment.validFrom, assignment.validTo, now)) return 'active';
  if (!isAccessPeriodActive(assignment.validFrom, assignment.validTo, assignment.validFrom)) return 'invalid';
  if (Date.parse(assignment.validFrom) > Date.parse(now)) return 'scheduled';
  if (assignment.validTo !== null && Date.parse(assignment.validTo) <= Date.parse(now)) return 'expired';
  return 'invalid';
}

function memberScope(state: WorkspaceState, member: WorkspaceMembership, now: string, action: 'read' | 'edit'): Entity[] {
  const assignment = member.organizationId ? state.organizationAssignments?.find(item => item.organizationId === member.organizationId) : undefined;
  const modules = member.modules.filter(section => !assignment || assignment.modules.includes(section));
  return state.entities.filter(entity => entity.typeId !== 'organization' && entity.status !== 'archived'
    && (!assignment || inScope(state, entity.id, assignment.entityIds))
    && (action === 'read' || !entity.createdByOrganizationId || entity.createdByOrganizationId === member.organizationId)
    && modules.some(section => canAccess(state, [member], member.principalId, entity.id, section, action, now)));
}

export function membershipReadiness(state: WorkspaceState, member: WorkspaceMembership, now: string): MembershipReadiness {
  if (member.revokedAt) return 'revoked';
  if (!isAccessPeriodActive(member.validFrom, member.validTo, now)) return Date.parse(member.validFrom) > Date.parse(now) ? 'scheduled' : 'expired';
  if (member.organizationId) {
    const organization = state.entities.find(item => item.id === member.organizationId && item.typeId === 'organization');
    if (!organization || organization.status === 'archived') return 'organization_inactive';
    const assignment = state.organizationAssignments?.find(item => item.organizationId === member.organizationId);
    // Existing memberships without an organizational assignment retain their
    // established access. Organizational setup separately requires an assignment.
    if (assignment && assignmentReadiness(assignment, now) !== 'active') return 'assignment_inactive';
  }
  return memberScope(state, member, now, 'read').length ? 'active' : 'scope_missing';
}

export function membershipCanWork(state: WorkspaceState, member: WorkspaceMembership, now: string): boolean {
  return membershipReadiness(state, member, now) === 'active' && memberScope(state, member, now, 'edit').length > 0;
}

export function invitationIsPending(invitation: WorkspaceInvitation, now: string): boolean {
  return !invitation.revokedAt && !invitation.acceptedAt
    && isAccessPeriodActive(invitation.createdAt, invitation.expiresAt, now)
    && (invitation.validTo === null || Date.parse(invitation.validTo) > Date.parse(now));
}

export interface OrganizationSetupStatus {
  organization: Entity | undefined;
  assignment: OrganizationAssignment | undefined;
  status: OrganizationReadiness;
  assignmentStatus: AssignmentReadiness;
  roots: Entity[];
  activeMembers: WorkspaceMembership[];
  workingMembers: WorkspaceMembership[];
  pendingInvitations: WorkspaceInvitation[];
  membersIncomplete: boolean;
  invitationsIncomplete: boolean;
}

export function organizationSetupStatus(state: WorkspaceState, organizationId: string, access: OrganizationAccessOverview | null, now: string): OrganizationSetupStatus {
  const organization = state.entities.find(item => item.id === organizationId && item.typeId === 'organization');
  const assignment = state.organizationAssignments?.find(item => item.organizationId === organizationId);
  const assignmentStatus = assignmentReadiness(assignment, now);
  const roots = state.entities.filter(item => item.typeId !== 'organization' && item.status !== 'archived' && assignment?.entityIds.includes(item.id));
  const members = access?.members.filter(item => item.organizationId === organizationId) || [];
  const activeMembers = members.filter(item => membershipReadiness(state, item, now) === 'active');
  const workingMembers = activeMembers.filter(item => membershipCanWork(state, item, now));
  const pendingInvitations = access?.invitations.filter(item => item.organizationId === organizationId && invitationIsPending(item, now)) || [];
  const membersIncomplete = !!access && (access.hasMore?.members ?? access.members.length >= 200);
  const invitationsIncomplete = !!access && (access.hasMore?.invitations ?? access.invitations.length >= 200);
  const contentValid = !!assignment && roots.length > 0 && roots.length === assignment.entityIds.length && !!assignment.source.trim() && assignment.modules.includes('overview');
  const status: OrganizationReadiness = !organization ? 'missing_organization'
    : organization.status === 'archived' ? 'organization_archived'
    : assignmentStatus === 'missing' ? 'missing_assignment'
    : assignmentStatus === 'revoked' ? 'assignment_revoked'
    : assignmentStatus === 'scheduled' ? 'assignment_scheduled'
    : assignmentStatus === 'expired' ? 'assignment_expired'
    : assignmentStatus === 'invalid' || !contentValid ? 'assignment_invalid'
    : !access ? 'members_loading'
    : workingMembers.length ? 'ready'
    : membersIncomplete ? 'members_unknown'
    : 'members_needed';
  return { organization, assignment, status, assignmentStatus, roots, activeMembers, workingMembers, pendingInvitations, membersIncomplete, invitationsIncomplete };
}

/** Return the configured end instant, retaining sub-day organizational limits. */
export function invitationExpiryFromDay(day: string, assignment: OrganizationAssignment | undefined): string | null {
  let chosen: number | null = null;
  if (day) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('Проверьте дату окончания полномочий.');
    const utcDay = Date.parse(day + 'T00:00:00.000Z');
    if (!Number.isFinite(utcDay) || new Date(utcDay).toISOString().slice(0, 10) !== day) throw new Error('Указанная дата окончания не существует.');
    chosen = Date.parse(day + 'T00:00:00+05:00') + 86_400_000;
  }
  const organizationLimit = assignment?.validTo ? Date.parse(assignment.validTo) : null;
  if (organizationLimit !== null && Number.isFinite(organizationLimit)) chosen = chosen === null ? organizationLimit : Math.min(chosen, organizationLimit);
  return chosen === null ? null : new Date(chosen).toISOString();
}

/** Keep an unchanged personal deadline precise, but respect a newly shorter mandate. */
export function memberExpiryFromDay(day: string, assignment: OrganizationAssignment | undefined, previousEnd: string | null | undefined): string | null {
  const selected = invitationExpiryFromDay(day, assignment);
  if (previousEnd !== undefined && day === (previousEnd ? accessCalendarDay(previousEnd, true) : '')) {
    if (previousEnd === null) return selected;
    const limit = assignment?.validTo ? Date.parse(assignment.validTo) : null;
    return limit !== null && Number.isFinite(limit) && Date.parse(previousEnd) > limit
      ? new Date(limit).toISOString() : previousEnd;
  }
  return selected;
}

export function assignmentScopeSignature(assignment: OrganizationAssignment | undefined, organizationStatus: string | undefined): string {
  return JSON.stringify(assignment ? [assignment.id, assignment.version, assignment.revokedAt, assignment.validFrom, assignment.validTo, assignment.entityIds, assignment.modules, organizationStatus] : [null, organizationStatus]);
}

export function effectiveInvitationModules(roleModules: SectionKey[], selected: SectionKey[], assignment: OrganizationAssignment | undefined, organizationId: string): SectionKey[] {
  return selected.filter(section => roleModules.includes(section) && (!organizationId || !!assignment?.modules.includes(section)));
}
