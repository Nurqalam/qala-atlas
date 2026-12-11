import type { WorkspaceResponse } from './contracts.ts';

/** One synchronous revision reference for every successful client response path. */
export function canApplyWorkspaceResponse(current: WorkspaceResponse | null, response: WorkspaceResponse,
  selection: { workspaceId?: string; membershipId?: string | null }, resolveMembership = false): boolean {
  if (!response?.meta || !response.state || !Number.isSafeInteger(response.state.revision) || response.state.revision < 0) return false;
  if (response.meta.membershipVersion !== undefined && (!Number.isSafeInteger(response.meta.membershipVersion) || response.meta.membershipVersion < 0)) return false;
  if (selection.workspaceId && response.meta.workspaceId !== selection.workspaceId) return false;
  if (!(resolveMembership && !selection.membershipId) && (response.meta.membershipId || '') !== (selection.membershipId || '')) return false;
  if (current && current.meta.workspaceId === response.meta.workspaceId && (current.meta.membershipId || '') === (response.meta.membershipId || '')) {
    if (response.state.revision < current.state.revision) return false;
    // Access rows can change without advancing workspace data. Once a versioned
    // context is accepted, an older or unversioned payload cannot restore it.
    if (current.meta.membershipVersion !== undefined && (response.meta.membershipVersion === undefined || response.meta.membershipVersion < current.meta.membershipVersion)) return false;
  }
  return true;
}
