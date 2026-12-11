import type { WorkspaceInvitation, WorkspaceMembership } from './membership-contracts.ts';

export type AccessRegistryKind = 'members' | 'invitations';

export interface AccessRegistryOptions {
  kind: AccessRegistryKind;
  /** Omit for all organizations; "none" selects personal access without an organization. */
  organizationId?: string;
  /** A literal, case-insensitive email substring. */
  search?: string;
  cursor?: string;
  limit?: number;
}

export type AccessRegistryPage = {
  nextCursor: string | null;
  hasMore: boolean;
} & (
  | { kind: 'members'; items: WorkspaceMembership[] }
  | { kind: 'invitations'; items: WorkspaceInvitation[] }
);
