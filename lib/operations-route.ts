import type { OperationsCriteria } from './operations-contracts.ts';

export interface OperationsRoute extends OperationsCriteria {
  tab?: 'portfolio' | 'queue' | 'views' | 'briefs';
  viewId?: string; briefId?: string;
}
export const operationsRouteKeys = ['opsTab', 'opsHouse', 'opsKind', 'opsResponsibility', 'opsAttention', 'opsFrom', 'opsTo', 'opsQ', 'opsView', 'opsBrief'] as const;
const identifiers = /^[\p{L}\p{N}_.:/-]{1,256}$/u;
const kinds = ['request', 'work', 'incident', 'calendar', 'mandate', 'access', 'data-review'];
const attentions = ['overdue', 'today', 'soon', 'no-date', 'unknown', 'upcoming', 'completed'];
const date = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
/** Invalid explicit scope never falls back to all houses. */
export function parseOperationsRoute(params: URLSearchParams): OperationsRoute | undefined | null {
  if (!operationsRouteKeys.some(key => params.has(key))) return undefined;
  if (operationsRouteKeys.some(key => params.getAll(key).length > 1)) return null;
  const route: OperationsRoute = {};
  const tab = params.get('opsTab');
  if (tab && !['portfolio', 'queue', 'views', 'briefs'].includes(tab)) return null;
  if (tab) route.tab = tab as OperationsRoute['tab'];
  for (const [key, query] of [['houseId', 'opsHouse'], ['viewId', 'opsView'], ['briefId', 'opsBrief']] as const) {
    const value = params.get(query); if (value !== null && !identifiers.test(value)) return null;
    if (value) route[key] = value;
  }
  const kind = params.get('opsKind'), attention = params.get('opsAttention'), responsibility = params.get('opsResponsibility');
  if (kind && !kinds.includes(kind) || attention && !attentions.includes(attention) || responsibility && !['mine', 'overview'].includes(responsibility)) return null;
  if (kind) route.kind = kind as OperationsRoute['kind'];
  if (attention) route.attention = attention as OperationsRoute['attention'];
  if (responsibility) route.responsibility = responsibility as OperationsRoute['responsibility'];
  for (const [key, query] of [['from', 'opsFrom'], ['to', 'opsTo']] as const) { const value = params.get(query); if (value !== null && !date(value)) return null; if (value) route[key] = value; }
  if (route.from && route.to && route.from > route.to) return null;
  const search = params.get('opsQ'); if (search !== null && (search.length > 200 || /[\u0000-\u001f]/.test(search))) return null;
  if (search) route.search = search;
  return route;
}
export function writeOperationsRoute(params: URLSearchParams, route?: OperationsRoute): void {
  if (!route) return;
  const values = { opsTab: route.tab, opsHouse: route.houseId, opsKind: route.kind, opsResponsibility: route.responsibility, opsAttention: route.attention, opsFrom: route.from, opsTo: route.to, opsQ: route.search, opsView: route.viewId, opsBrief: route.briefId };
  const candidate = new URLSearchParams(); for (const [key, value] of Object.entries(values)) if (value) candidate.set(key, value);
  if (parseOperationsRoute(candidate) === null) throw new Error('Некорректный адрес рабочего кабинета.');
  for (const [key, value] of candidate) params.set(key, value);
}
export function operationsCriteria(route: OperationsRoute): OperationsCriteria {
  const { houseId, kind, responsibility, attention, from, to, search } = route;
  return { ...(houseId ? { houseId } : {}), ...(kind ? { kind } : {}), ...(responsibility ? { responsibility } : {}), ...(attention ? { attention } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}), ...(search ? { search } : {}) };
}
export function operationsQuery(route: OperationsRoute): URLSearchParams {
  return new URLSearchParams(Object.entries(operationsCriteria(route)).map(([key, value]) => [key, String(value)]));
}
