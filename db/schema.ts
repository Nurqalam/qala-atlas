import { sqliteTable, text, integer, primaryKey, index, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

export const workspaces = sqliteTable('workspaces', {
  id: text('id').primaryKey(), ownerId: text('owner_id').notNull(),
  name: text('name').notNull(), mode: text('mode').notNull().default('demo'),
  schemaVersion: integer('schema_version').notNull().default(1),
  revision: integer('revision').notNull().default(1),
  initialized: integer('initialized').notNull().default(0),
  writeToken: text('write_token'), createdAt: text('created_at').notNull(),
}, (t) => [uniqueIndex('workspaces_owner_unique').on(t.ownerId)]);

export const objectTypes = sqliteTable('object_types', {
  workspaceId: text('workspace_id').notNull().references(() => workspaces.id),
  id: text('id').notNull(), payload: text('payload').notNull(),
}, (t) => [primaryKey({columns: [t.workspaceId, t.id]})]);

export const entities = sqliteTable('entities', {
  workspaceId: text('workspace_id').notNull().references(() => workspaces.id),
  id: text('id').notNull(), typeId: text('type_id').notNull(), parentId: text('parent_id'),
  name: text('name').notNull(), status: text('status').notNull(), visibility: text('visibility').notNull(),
  version: integer('version').notNull(), payload: text('payload').notNull(),
}, (t) => [primaryKey({columns:[t.workspaceId,t.id]}),
  index('entities_parent_idx').on(t.workspaceId,t.parentId),
  index('entities_type_idx').on(t.workspaceId,t.typeId),
  index('entities_status_idx').on(t.workspaceId,t.status)]);

export const relations = sqliteTable('relations', {
  workspaceId: text('workspace_id').notNull().references(() => workspaces.id),
  id: text('id').notNull(), fromId: text('from_id').notNull(), toId: text('to_id').notNull(),
  type: text('type').notNull(), payload: text('payload').notNull(),
}, (t) => [primaryKey({columns:[t.workspaceId,t.id]}),
  index('relations_from_idx').on(t.workspaceId,t.fromId),
  index('relations_to_idx').on(t.workspaceId,t.toId)]);

// Modules have their own collections and object links. Their payloads can evolve
// independently of the city graph; schema migrations remain explicit and versioned.
export const moduleRecords = sqliteTable('module_records', {
  workspaceId: text('workspace_id').notNull().references(() => workspaces.id),
  collection: text('collection').notNull(), id: text('id').notNull(), entityId: text('entity_id'),
  payload: text('payload').notNull(),
}, (t) => [primaryKey({columns:[t.workspaceId,t.collection,t.id]}),
  index('module_entity_idx').on(t.workspaceId,t.collection,t.entityId)]);

// The first release is owner-private. These explicit grants are the extension
// point for verified organisation membership, never a client-side role switch.
export const accessGrants = sqliteTable('access_grants', {
  workspaceId: text('workspace_id').notNull().references(() => workspaces.id),
  id: text('id').notNull(), principalId: text('principal_id').notNull(), role: text('role').notNull(),
  entityId: text('entity_id'), modules: text('modules').notNull(),
  validFrom: text('valid_from').notNull(), validTo: text('valid_to'),
}, (t) => [primaryKey({columns:[t.workspaceId,t.id]}),
  index('grant_principal_idx').on(t.workspaceId,t.principalId)]);

export const workspaceMembers = sqliteTable('workspace_members', {
  id:text('id').primaryKey(),workspaceId:text('workspace_id').notNull().references(()=>workspaces.id),
  principalId:text('principal_id').notNull(),email:text('email').notNull(),organizationId:text('organization_id'),
  role:text('role').notNull(),entityIds:text('entity_ids').notNull(),modules:text('modules').notNull(),
  validFrom:text('valid_from').notNull(),validTo:text('valid_to'),revokedAt:text('revoked_at'),
  version:integer('version').notNull().default(1),createdBy:text('created_by').notNull(),
},t=>[
  uniqueIndex('member_workspace_principal_organization_unique').on(t.workspaceId,t.principalId,t.organizationId).where(sql`${t.organizationId} IS NOT NULL`),
  uniqueIndex('member_workspace_principal_individual_unique').on(t.workspaceId,t.principalId).where(sql`${t.organizationId} IS NULL`),
  index('member_principal_idx').on(t.principalId),
]);

export const workspaceInvitations = sqliteTable('workspace_invitations', {
  id:text('id').primaryKey(),workspaceId:text('workspace_id').notNull().references(()=>workspaces.id),
  email:text('email').notNull(),organizationId:text('organization_id'),role:text('role').notNull(),
  entityIds:text('entity_ids').notNull(),modules:text('modules').notNull(),validTo:text('valid_to'),
  tokenHash:text('token_hash').notNull(),expiresAt:text('expires_at').notNull(),createdAt:text('created_at').notNull(),
  createdBy:text('created_by').notNull(),acceptedAt:text('accepted_at'),acceptedBy:text('accepted_by'),
  claimToken:text('claim_token'),revokedAt:text('revoked_at'),
},t=>[uniqueIndex('invite_token_unique').on(t.tokenHash),index('invite_workspace_idx').on(t.workspaceId)]);
