import type { SectionKey, ViewRole } from './contracts';

export interface WorkspaceMembership {
  id:string; workspaceId:string; principalId:string; email:string; organizationId:string|null;
  role:ViewRole; entityIds:string[]; modules:SectionKey[]; validFrom:string; validTo:string|null;
  revokedAt:string|null; version:number; createdBy:string;
}
export interface WorkspaceInvitation {
  id:string; workspaceId:string; email:string; organizationId:string|null; role:ViewRole;
  entityIds:string[]; modules:SectionKey[]; validTo:string|null; expiresAt:string;
  createdAt:string; acceptedAt:string|null; revokedAt:string|null;
}
export interface InviteInput {
  email:string; organizationId:string|null; role:ViewRole; entityIds:string[];
  modules:SectionKey[]; validTo:string|null;
}
/** A grant update cannot replace the account or the membership's identity. */
export type MemberGrantInput = Omit<InviteInput, 'email'>;
/** Safe account-owned choices; never includes another principal or a grant's private data. */
export interface WorkspaceContextChoice {
  membershipId:string|null; organizationId:string|null; organizationName?:string;
  role:'owner'|ViewRole; validFrom?:string; validTo?:string|null; version?:number;
}
export interface WorkspaceChoice {id:string;name:string;role:'owner'|'member';organizationName?:string;contexts?:WorkspaceContextChoice[];}
export type PublicWorkspaceMembership = Omit<WorkspaceMembership, 'principalId' | 'createdBy'>;
export interface WorkspaceSession {
  /** Trusted standalone context only; never populated from client input. */
  platformAdmin?:true;
  principalId:string;email:string;actor:string;workspaceId:string;ownerId:string;isOwner:boolean;
  membership:WorkspaceMembership|null;
  /** Trusted server context only: membership id → organization id, for naming assigned participants. */
  participantOrganizations?:Readonly<Record<string,string>>;
}
