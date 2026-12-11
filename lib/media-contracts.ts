import type { Visibility } from './contracts.ts';

export type PublicationStatus = 'draft' | 'published' | 'archived';
export interface PublicationInput {
  entityId: string; title: string; summary: string; body: string;
  coverDocumentId: string | null; documentIds: string[]; visibility: Visibility; source: string;
}
export interface Publication extends PublicationInput {
  id: string; status: PublicationStatus; version: number; createdAt: string; updatedAt: string;
  publishedAt: string | null; createdBy: string; updatedBy: string; createdByOrganizationId: string | null;
}
export interface PublicationPermissions { edit: boolean; publish: boolean; archive: boolean; restore: boolean }
export type MediaMutation =
  | { action: 'publication.save'; id?: string; version: number; publication: PublicationInput }
  | { action: 'publication.status'; id: string; version: number; status: 'published' | 'archived' | 'draft'; reason: string }
  | { action: 'document.links'; id: string; version: number; linkedRecordIds: string[]; reason: string };
export type DocumentPreviewKind = 'image' | 'pdf';
export interface MediaRecordReference { id: string; entityId: string; kind: 'entity' | 'ledger' | 'work' | 'report' | 'publication' | 'directive' | 'meeting' | 'regulatory' | 'dataReview' | 'bankStatement' | 'request' | 'mandate'; title: string }
export interface DocumentBacklink extends MediaRecordReference { relationship: string }
