import type { SectionKey } from './contracts.ts';

export const operationsKinds = ['request', 'work', 'incident', 'calendar', 'mandate', 'access', 'data-review'] as const;
export type OperationsKind = typeof operationsKinds[number];
export const operationsAttention = ['overdue', 'today', 'soon', 'no-date', 'unknown', 'upcoming', 'completed'] as const;
export type OperationsAttention = typeof operationsAttention[number];
/** Stored filters contain stable IDs, never authority or cached labels. */
export interface OperationsCriteria {
  houseId?: string; organizationId?: string; kind?: OperationsKind; responsibility?: 'mine' | 'overview';
  attention?: OperationsAttention; from?: string; to?: string; search?: string;
}
export interface OperationsRow {
  id: string; kind: OperationsKind; sourceId: string; sourceVersion: number;
  entityId: string; houseIds: string[]; title: string; action: string; sourceStatus: string;
  dueDate: string | null; attention: OperationsAttention;
  responsibility: 'mine' | 'colleague' | 'unknown'; reason: string; url: string;
  /** Confirmed terminal results are included only for a saved management summary. */
  completed: boolean; occurredAt: string | null;
  /** Dependencies whose version can change without changing the primary record. */
  references?: Array<{ type: 'workReport' | 'entity'; sourceId: string; sourceVersion: number }>;
}
export interface OperationsHouse {
  id: string; name: string; address: string; organizationId: string | null; organizationName: string | null;
  sections: SectionKey[]; counts: { actions: number; overdue: number; acceptance: number; newEvents: number; noDate: number; colleague: number };
  unknownSources: OperationsKind[]; url: string;
}
export interface OperationsSnapshot {
  revision: number; today: string; generatedAt: string; portfolio: OperationsHouse[]; rows: OperationsRow[];
}
export interface OperationsMeta {
  revision: number; today: string; generatedAt: string; timeZone: 'Asia/Oral';
  workspaceId: string; membershipId: string | null; membershipVersion: number;
  administrative: boolean; snapshot: string; scope: string; criteria: OperationsCriteria;
  limits: { page: number; entities: number; records: number; graphBytes: number; responseBytes: number };
}
export interface OperationsQueueResponse extends OperationsMeta {
  items: OperationsRow[]; total: number; nextCursor: string | null;
}
export interface OperationsPortfolioResponse extends OperationsMeta {
  items: OperationsHouse[]; total: number; nextCursor: string | null; selectedHouseId: string | null;
}
