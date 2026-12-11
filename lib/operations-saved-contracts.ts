import type { OperationsCriteria, OperationsKind } from './operations-contracts.ts';

export interface OperationsView {
  id: string; version: number; name: string; filters: OperationsCriteria; isDefault: boolean;
  updatedAt: string; scopeChanged: boolean; applyBlocked: boolean;
}
/** Stored privately in module_records. Never serialize scopeKey or raw filters. */
export interface StoredOperationsView {
  id: string; scopeKey: string; version: number; name: string; filters: OperationsCriteria;
  isDefault: boolean; updatedAt: string; deletedAt: string | null; scopeStamp: string;
}
export interface BriefRow {
  type: OperationsKind; sourceId: string; sourceVersion: number; currentVersion: number;
  changed: boolean; title: string; status: string; dueDate: string | null; houseIds: string[];
  link: string; section: 'open' | 'confirmed' | 'unresolved' | 'upcoming';
  references?: Array<{ type: 'workReport' | 'entity'; sourceId: string; sourceVersion: number }>;
  currentReferences?: Array<{ type: 'workReport' | 'entity'; sourceId: string; sourceVersion: number }>;
}
export type StoredBriefRow = Omit<BriefRow, 'currentVersion' | 'changed' | 'link' | 'currentReferences'>;
export interface BriefHistory { version: number; at: string; action: 'draft_saved' | 'fixed'; category: 'technical' | 'domain'; }
export interface StoredOperationsBrief {
  id: string; scopeKey: string; number: string; version: number; title: string; status: 'draft' | 'fixed';
  createdAt: string; capturedAt: string; fixedAt: string | null; authorLabel: string; sourceRevision: number;
  period: { from: string; to: string }; houseIds: string[]; rows: StoredBriefRow[]; scopeStamp: string;
  history: BriefHistory[];
}
export interface OperationsBrief extends Omit<StoredOperationsBrief, 'scopeKey' | 'scopeStamp' | 'rows'> {
  rows: BriefRow[]; scopeChanged: boolean; timeZone: 'Asia/Oral'; capturedAt: string;
}
export type ViewCommand =
  | { action: 'save'; commandId: string; expectedRevision: number; id?: string; version?: number; name: string; filters: OperationsCriteria }
  | { action: 'delete'; commandId: string; expectedRevision: number; id: string; version: number }
  | { action: 'default'; commandId: string; expectedRevision: number; id: string | null; version?: number };
export type BriefCommand =
  | { action: 'draft'; commandId: string; expectedRevision: number; id?: string; version?: number; title: string; houseIds: string[]; from: string; to: string }
  | { action: 'publish'; commandId: string; expectedRevision: number; id: string; version: number };
export interface OperationsCommandResult { id: string | null; version: number; deleted?: boolean; appliedRevision: number; replayed?: boolean; }
export interface OperationsViewsResponse {
  revision: number; items: OperationsView[]; defaultViewId: string | null; result?: OperationsCommandResult;
}
export interface OperationsBriefsResponse {
  revision: number; item: OperationsBrief | null; items: Array<Omit<OperationsBrief, 'rows'>>;
  page: { limit: number; total: number; nextCursor: string | null }; result?: OperationsCommandResult;
}
