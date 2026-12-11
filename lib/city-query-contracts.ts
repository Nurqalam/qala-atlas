import type { EntityStatus, Relation, WorkStatus } from './contracts.ts';
import type { HouseNetworkValidity } from './house-network.ts';

export interface CityCriteria {
  q?: string; typeId?: string; status?: string; organizationId?: string;
  hasWork?: '1'; hasIncident?: '1'; priority?: string; incidentStatus?: string;
  geo?: 'all' | 'located' | 'missing'; bbox?: string;
  workStatus?: string; needsReview?: '1'; incidentDue?: 'overdue'|'soon'; layer?: 'passports'|'equipment';
}
export interface CityObject {
  id: string; name: string; typeId: string; typeLabel: string; status: EntityStatus;
  address: string; source: string; updatedAt: string;
  coordinates: [number, number] | null; geoSource: string | null;
  datasetKind?: 'training' | 'legacy-training';
  activeWorkCount: number; activeIncidentCount: number;
  organizationId: string | null; organizationName: string | null;
}
export interface CitySummary {
  visibleObjects: number; locatedObjects: number; missingObjects: number;
  activeIncidents: number; overdueIncidents: number; soonIncidents: number;
  inProgressWorks: number; awaitingReview: number; objectsWithIncidents: number;
  needsReview: number; byStatus: Record<string, number>; byPriority: Record<string, number>;
  trainingObjects?: number; operationalObjects?: number;
}
export interface CityFacets {
  types: Array<{id: string; label: string}>; statuses: string[];
  organizations: Array<{id: string; name: string}>; incidentStatuses: string[]; priorities: string[];
}
export interface CityQueryResponse {
  revision: number; today: string; timeZone: 'Asia/Oral'; scope: string;
  criteria: CityCriteria; items: CityObject[]; nextCursor: string | null;
  facets: CityFacets; summary: CitySummary;
  item?: CityObject;
  works?: Array<{id: string; title: string; status: WorkStatus; dueDate: string}>;
  workItems?: Array<{id:string;entityId:string;title:string;status:WorkStatus;dueDate:string}>;
  incidents?: Array<{id: string; title: string; status: string; priority: string}>;
  relations?: Array<Relation & {validity: HouseNetworkValidity}>;
  nodes?: CityObject[]; truncated?: boolean; limits: Record<string, number>;
}
