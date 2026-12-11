import { validMembershipId } from './workspace-context.ts';
import type { WorkspaceMeta, WorkspaceState } from './contracts.ts';
import { normalizeHousePassportLocation, parseAktauRoute, type HousePassportLocation } from './house-passport-route.ts';
import { parseRecordRoute } from './record-tree.ts';
import { operationsRouteKeys, parseOperationsRoute, writeOperationsRoute, type OperationsRoute } from './operations-route.ts';

/** Navigation within the operational workspace is independent of a record's deep link. */
export const workspacePages = ['home-preview', 'my-work', 'calendar', 'overview', 'registry', 'networks', 'works', 'documents', 'publications', 'requests', 'mandates', 'governance', 'regulatory', 'finance', 'operations', 'organizations', 'import', 'quality', 'builder', 'access', 'house-operations'] as const;
export type WorkspacePage = typeof workspacePages[number];
export type HomeLayout = 'map' | 'summary' | 'queue';
const validHomeLayout = (value: string): value is HomeLayout => value === 'map' || value === 'summary' || value === 'queue';
export interface WorkspaceRoute {
  page: WorkspacePage; workspaceId?: string; membershipId?: string; objectId?: string; organizationId?: string; operations?: OperationsRoute;
  passport?: HousePassportLocation; report?: 'engineering'; homeLayout?: HomeLayout;
}

/** An explicit link is the source of workspace context, including on the city map. */
export function navigationWorkspaceId(hash: string): string {
  return parseWorkspaceRoute(hash)?.workspaceId || parseRecordRoute(hash)?.workspaceId || parseAktauRoute(hash)?.workspaceId || '';
}

/** Use only after a deliberate workspace switch; never overwrite a deep link on load. */
export function workspaceLandingRoute(meta: Pick<WorkspaceMeta, 'workspaceId' | 'membershipId' | 'organizationId' | 'isOwner' | 'role'>): WorkspaceRoute {
  const owner = meta.isOwner === true || meta.role === 'owner';
  return {
    page: owner ? 'my-work' : meta.organizationId ? 'organizations' : 'registry',
    ...(meta.workspaceId ? { workspaceId: meta.workspaceId } : {}),
    ...(meta.membershipId ? { membershipId: meta.membershipId } : {}),
    ...(!owner && meta.organizationId ? { organizationId: meta.organizationId } : {}),
  };
}

export interface OperationRecordTarget { tab: 'ledger' | 'tariffs'; entityId: string; recordId: string }

/** Resolve a stable record link against the current authorized workspace projection. */
export function resolveOperationRecordTarget(state: Pick<WorkspaceState, 'entities' | 'ledger' | 'tariffs'>, id: string): OperationRecordTarget | null {
  const entry = state.ledger.find(record => record.id === id);
  const tariff = state.tariffs.find(record => record.id === id);
  const record = entry || tariff;
  if (!record || !state.entities.some(entity => entity.id === record.entityId)) return null;
  return { tab: entry ? 'ledger' : 'tariffs', entityId: record.entityId, recordId: record.id };
}

const validRecordId = (value: string) => /^[\p{L}\p{N}_.:/-]{1,256}$/u.test(value);
const validWorkspaceId = (value: string) => /^ws_[a-f0-9]{32}$/.test(value);

export function formatWorkspaceRoute(route: WorkspaceRoute): string {
  const params = new URLSearchParams();
  if (route.workspaceId && validWorkspaceId(route.workspaceId)) params.set('workspace', route.workspaceId);
  if (route.membershipId && validMembershipId(route.membershipId)) params.set('membershipId', route.membershipId);
  if (route.objectId && validRecordId(route.objectId)) params.set('object', route.objectId);
  if (route.organizationId && validRecordId(route.organizationId) && ['organizations', 'access'].includes(route.page)) params.set('organization', route.organizationId);
  if (route.page === 'organizations') writeOperationsRoute(params, route.operations);
  if (route.page === 'house-operations' && route.passport) {
    const location=normalizeHousePassportLocation(route.passport);
    if (location.nodeId!=='passport') params.set('section',location.nodeId);
    if (location.recordId) params.set('record',location.recordId);
    if (location.recordId && location.recordTab && location.recordTab!=='properties') params.set('tab',location.recordTab);
  }
  if (route.page==='networks' && route.report==='engineering') params.set('report','engineering');
  if (route.page === 'home-preview' && route.homeLayout) params.set('layout', route.homeLayout);
  return '#workspace/' + route.page + (params.size ? '?' + params.toString() : '');
}

export function parseWorkspaceRoute(hash: string): WorkspaceRoute | null {
  const match = /^#workspace\/([^?]+)(?:\?(.*))?$/.exec(hash);
  if (!match || !(workspacePages as readonly string[]).includes(match[1])) return null;
  const params = new URLSearchParams(match[2] || '');
  const extras=match[1]==='organizations'?operationsRouteKeys:match[1]==='house-operations'?['section','record','tab']:match[1]==='networks'?['report']:match[1]==='home-preview'?['layout']:[];
  if ([...params.keys()].some(key => !['workspace', 'membershipId', 'object', 'organization', ...extras].includes(key) || params.getAll(key).length !== 1)) return null;
  const membershipId = params.get('membershipId');
  if (membershipId !== null && !validMembershipId(membershipId)) return null;
  const workspaceId = params.get('workspace'), objectId = params.get('object'), organizationId = params.get('organization');
  if (workspaceId !== null && !validWorkspaceId(workspaceId)) return null;
  if (objectId !== null && !validRecordId(objectId)) return null;
  if (organizationId !== null && (!validRecordId(organizationId) || !['organizations', 'access'].includes(match[1]))) return null;
  const operations = parseOperationsRoute(params); if (operations === null) return null;
  const passport=['section','record','tab'].some(key=>params.has(key))?normalizeHousePassportLocation({
    nodeId:params.get('section')||'passport',recordId:params.get('record'),recordTab:params.get('tab') as HousePassportLocation['recordTab'],
  }):undefined;
  const report=params.get('report');if(report!==null&&report!=='engineering')return null;
  const homeLayout = params.get('layout');
  if (homeLayout !== null && !validHomeLayout(homeLayout)) return null;
  return { page: match[1] as WorkspacePage, ...(membershipId ? { membershipId } : {}), ...(workspaceId ? { workspaceId } : {}), ...(objectId ? { objectId } : {}), ...(organizationId ? { organizationId } : {}), ...(operations ? { operations } : {}),
    ...(passport?{passport}:{}),...(report?{report}:{}), ...(homeLayout ? { homeLayout } : {}) };
}
