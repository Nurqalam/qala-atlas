export interface WorkspaceRefreshSnapshot {
  workspaceId: string; membershipId?: string | null; revision: number; generation: number; mutationEpoch: number; busy: boolean;
}

/** A late GET must never undo a newer write, another workspace, or a deliberate reload. */
export function acceptsWorkspaceRefresh(start: WorkspaceRefreshSnapshot, current: WorkspaceRefreshSnapshot,
  response: { workspaceId?: string; membershipId?: string | null; revision: number }): boolean {
  return !current.busy && (start.membershipId || '') === (current.membershipId || '') && (response.membershipId || '') === (current.membershipId || '') && start.workspaceId === current.workspaceId && response.workspaceId === current.workspaceId
    && start.generation === current.generation && start.mutationEpoch === current.mutationEpoch
    && Number.isSafeInteger(response.revision) && response.revision >= current.revision;
}
