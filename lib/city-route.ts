/** Operational selections have their own IDs; a geographic footprint is not a passport. */
export interface CityRoute {
  tab: 'objects' | 'incidents' | 'summary' | 'works';
  mapLayer?: 'passports' | 'equipment' | 'works' | 'incidents' | 'none';
  objectId?: string;
  incidentId?: string;
  incidentInbox?: boolean;
  q?: string;
  typeId?: string;
  status?: string;
  organizationId?: string;
  hasWork?: boolean;
  hasIncident?: boolean;
  priority?: string;
  incidentStatus?: string;
  incidentDue?: 'overdue' | 'soon';
  workStatus?: 'planned' | 'in_progress' | 'acceptance' | 'completed';
  needsReview?: boolean;
  sourceRequestId?: string;
  incidentSearch?: string;
  geo?: 'all' | 'located' | 'missing';
}
const id = (value: string) => /^[\p{L}\p{N}_.:/-]{1,256}$/u.test(value);
const stringKeys = ['objectId', 'incidentId', 'typeId', 'status', 'organizationId', 'priority', 'incidentStatus', 'sourceRequestId'] as const;
const names = { objectId: 'cityObject', incidentId: 'cityIncident', typeId: 'cityType', status: 'cityStatus', organizationId: 'cityOrganization', priority: 'cityPriority', incidentStatus: 'cityIncidentStatus', sourceRequestId: 'citySourceRequest' } as const;
export function parseCityRoute(params: URLSearchParams): CityRoute | undefined {
  if (![...params.keys()].some(key => key.startsWith('city'))) return undefined;
  const one = (key: string) => params.getAll(key).length === 1 ? params.get(key) : null;
  const tab = one('cityTab');
  if (tab && !['objects', 'incidents', 'summary', 'works'].includes(tab)) return undefined;
  const route: CityRoute = { tab: tab as CityRoute['tab'] || 'objects' };
  const layer = one('cityLayer'); if (layer && ['passports', 'equipment', 'works', 'incidents', 'none'].includes(layer)) route.mapLayer = layer as CityRoute['mapLayer'];
  for (const key of stringKeys) { const value = one(names[key]); if (value && id(value)) route[key] = value; }
  const query = one('cityQ'); if (query && query.length <= 160) route.q = query;
  const incidentQuery = one('cityIncidentQ'); if (incidentQuery && incidentQuery.length <= 160) route.incidentSearch = incidentQuery;
  if (one('cityWork') === '1') route.hasWork = true;
  if (one('cityActive') === '1') route.hasIncident = true;
  if (one('cityReview') === '1') route.needsReview = true;
  if (one('cityInbox') === '1') route.incidentInbox = true;
  const due = one('cityDue'); if (due && ['overdue', 'soon'].includes(due)) route.incidentDue = due as CityRoute['incidentDue'];
  const work = one('cityWorkStatus'); if (work && ['planned', 'in_progress', 'acceptance', 'completed'].includes(work)) route.workStatus = work as CityRoute['workStatus'];
  const geo = one('cityGeo'); if (geo && ['all', 'located', 'missing'].includes(geo)) route.geo = geo as CityRoute['geo'];
  return route;
}
export function writeCityRoute(params: URLSearchParams, route?: CityRoute): void {
  if (!route) return;
  params.set('cityTab', route.tab);
  if (route.mapLayer) params.set('cityLayer', route.mapLayer);
  for (const key of stringKeys) if (route[key] && id(route[key]!)) params.set(names[key], route[key]!);
  if (route.q && route.q.length <= 160) params.set('cityQ', route.q);
  if (route.incidentSearch && route.incidentSearch.length <= 160) params.set('cityIncidentQ', route.incidentSearch);
  if (route.hasWork) params.set('cityWork', '1');
  if (route.hasIncident) params.set('cityActive', '1');
  if (route.needsReview) params.set('cityReview', '1');
  if (route.incidentInbox) params.set('cityInbox', '1');
  if (route.incidentDue) params.set('cityDue', route.incidentDue);
  if (route.workStatus) params.set('cityWorkStatus', route.workStatus);
  if (route.geo && route.geo !== 'all') params.set('cityGeo', route.geo);
}
export function cityQuery(route: CityRoute, kind: string): URLSearchParams {
  const params = new URLSearchParams({ kind });
  for (const key of ['q', 'typeId', 'status', 'organizationId', 'priority', 'incidentStatus', 'incidentDue', 'workStatus', 'geo'] as const) if (route[key]) params.set(key, route[key]!);
  if (route.hasWork) params.set('hasWork', '1');
  if (route.hasIncident) params.set('hasIncident', '1');
  if (route.needsReview) params.set('needsReview', '1');
  return params;
}
