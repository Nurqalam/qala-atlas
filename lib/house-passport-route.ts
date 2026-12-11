import { validMembershipId } from './workspace-context.ts';
import { FEATURED_HOUSE_ID, type AktauView } from './aktau-evidence.ts';
import { getHousePassportNode } from './house-passport-navigation.ts';
import { parseCityRoute, writeCityRoute, type CityRoute } from './city-route.ts';

export type HousePassportRecordTab = 'properties' | 'allocation' | 'children' | 'service' | 'documents' | 'works' | 'relations' | 'history';
export interface HousePassportLocation {
  nodeId: string;
  recordId?: string | null;
  recordTab?: HousePassportRecordTab;
}
export interface AktauRoute {
  view: AktauView;
  featureId: string | null;
  location: HousePassportLocation;
  workspaceId?: string;
  membershipId?: string;
  city?: CityRoute;
}

const recordTabs = new Set<HousePassportRecordTab>(['properties', 'allocation', 'children', 'service', 'documents', 'works', 'relations', 'history']);
const identifier = (value: unknown): string | null => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9:._/-]{0,255}$/.test(value) ? value : null;
const workspaceIdentifier = (value: unknown): string | null => typeof value === 'string' && /^ws_[a-f0-9]{32}$/.test(value) ? value : null;

export function normalizeHousePassportLocation(value?: Partial<HousePassportLocation> | null): HousePassportLocation {
  const validSection = !!value?.nodeId && !!getHousePassportNode(value.nodeId);
  const recordId = validSection ? identifier(value?.recordId) : null;
  return {
    nodeId: validSection ? value!.nodeId! : 'passport',
    recordId,
    recordTab: recordId && value?.recordTab && recordTabs.has(value.recordTab) ? value.recordTab : 'properties',
  };
}

/** Only opaque IDs and a registered navigation path enter the address bar. */
export function parseAktauRoute(hash: string): AktauRoute | null {
  if (!hash || hash === '#') return { view: 'city', featureId: null, location: normalizeHousePassportLocation() };
  if (hash.length > 2048) return null;
  const match = hash.match(/^#aktau\/(city|district|house|sources)(?:\?([^#]*))?$/);
  if (!match) return null;
  const view = match[1] as AktauView;
  const params = new URLSearchParams(match[2] || '');
  const one = (key: string) => params.getAll(key).length === 1 ? params.get(key) : null;
  const workspaceId = workspaceIdentifier(one('workspace'));
  if (params.has('workspace') && !workspaceId) return null;
  const membershipId = one('membershipId');
  if (params.has('membershipId') && (!membershipId || !validMembershipId(membershipId))) return null;
  const workspace = { ...(workspaceId ? { workspaceId } : {}), ...(membershipId ? { membershipId } : {}) };
  const featureId = identifier(one('building'));
  // A malformed explicit building ID must never resolve to a different house.
  if (params.has('building') && !featureId) return { view: 'city', featureId: null, location: normalizeHousePassportLocation(), ...workspace };
  return {
    view,
    ...workspace,
    ...(parseCityRoute(params) ? { city: parseCityRoute(params) } : {}),
    featureId: view === 'sources' ? null : featureId || (view === 'house' ? FEATURED_HOUSE_ID : null),
    location: view === 'house' ? normalizeHousePassportLocation({ nodeId: one('section') || 'passport', recordId: one('record'), recordTab: one('tab') as HousePassportRecordTab | undefined }) : normalizeHousePassportLocation(),
  };
}

export function formatAktauRoute(route: AktauRoute): string {
  const view: AktauView = ['city', 'district', 'house', 'sources'].includes(route.view) ? route.view : 'city';
  const params = new URLSearchParams();
  const featureId = identifier(route.featureId);
  if (view !== 'sources' && featureId) params.set('building', featureId);
  if (view === 'house') {
    const location = normalizeHousePassportLocation(route.location);
    if (location.nodeId !== 'passport') params.set('section', location.nodeId);
    if (location.recordId) {
      params.set('record', location.recordId);
      if (location.recordTab !== 'properties') params.set('tab', location.recordTab!);
    }
  }
  const workspaceId = workspaceIdentifier(route.workspaceId);
  if (workspaceId) params.set('workspace', workspaceId);
  if (route.membershipId && validMembershipId(route.membershipId)) params.set('membershipId', route.membershipId);
  writeCityRoute(params, route.city);
  const query = params.toString();
  return '#aktau/' + view + (query ? '?' + query : '');
}

export function sameHousePassportLocation(a: HousePassportLocation, b: HousePassportLocation): boolean {
  const left = normalizeHousePassportLocation(a), right = normalizeHousePassportLocation(b);
  return left.nodeId === right.nodeId && left.recordId === right.recordId && left.recordTab === right.recordTab;
}
