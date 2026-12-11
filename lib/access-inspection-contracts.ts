import type { SectionKey, ViewRole, WorkPermissions, WorkStatus } from './contracts.ts';
import type { WorkspaceInvitation, WorkspaceMembership } from './membership-contracts.ts';

export interface AccessInspectionGrant {
  role: ViewRole;
  organizationId: string | null;
  entityIds: string[];
  modules: SectionKey[];
  validTo: string | null;
}
export type AccessInspectionSubject =
  | { kind: 'member'; id: string }
  | { kind: 'invitation'; id: string }
  | { kind: 'draft'; grant: AccessInspectionGrant };
export interface AccessInspectionRequest { subject: AccessInspectionSubject; entityId: string | null }
/** Only the server loads existing records; a request can never supply its own membership. */
export type AccessInspectionSource =
  | { kind: 'member'; member: WorkspaceMembership }
  | { kind: 'invitation'; invitation: WorkspaceInvitation }
  | { kind: 'draft'; grant: AccessInspectionGrant };
export interface AccessInspectionDecision { allowed: boolean; reasons: string[] }
export interface AccessInspectionSection {
  section: SectionKey;
  read: AccessInspectionDecision;
  edit: AccessInspectionDecision;
  accept?: AccessInspectionDecision;
}
export interface AccessInspectionObject {
  id: string; name: string; typeId: string;
  readSections: SectionKey[]; editSections: SectionKey[];
}
export type AccessInspectionWorkAction = keyof Required<WorkPermissions>;
export interface AccessInspectionWork {
  id: string; title: string; status: WorkStatus;
  read: AccessInspectionDecision;
  actions: Record<AccessInspectionWorkAction, AccessInspectionDecision>;
}
export interface AccessInspectionResult {
  checkedAt: string;
  workspaceRevision: number;
  subject: {
    kind: AccessInspectionSource['kind'];
    id: string | null;
    label: string;
    role: ViewRole;
    organizationId: string | null;
    organizationName: string | null;
    version: number | null;
    validFrom: string;
    validTo: string | null;
    status: 'active' | 'restricted' | 'inactive';
    notes: string[];
  };
  configured: { entityIds: string[]; modules: SectionKey[] };
  assignment: null | {
    id: string; version: number; entityIds: string[]; modules: SectionKey[];
    validFrom: string; validTo: string | null; revokedAt: string | null;
  };
  effective: {
    modules: SectionKey[];
    readableEntityCount: number;
    editableEntityCount: number;
    objects: AccessInspectionObject[];
  };
  selected: null | {
    entityId: string; entityName: string;
    sections: AccessInspectionSection[];
    works: AccessInspectionWork[];
    documents: Array<{ id: string; title: string; read: AccessInspectionDecision }>;
    bankStatements: Array<{ id: string; read: AccessInspectionDecision; edit: AccessInspectionDecision }>;
  };
}
