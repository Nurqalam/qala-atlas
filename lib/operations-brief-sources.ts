import type { WorkspaceState } from './contracts.ts';
import type { WorkspaceSession } from './membership-contracts.ts';
import type { OperationsKind, OperationsRow, OperationsSnapshot } from './operations-contracts.ts';
import { createCityAccess } from './city-access.ts';
import { canReadWorkReport } from './workspace-policy.ts';
import { canReadRequest } from './requests.ts';
import { canReadMandate } from './mandates.ts';
import { canReadIncident, incidentObjectIds } from './city-incidents.ts';
import { canReadPlan } from './recurring-plans.ts';
import { canReadDataReview } from './data-review.ts';
import { dataReviewSectionLabels } from './data-review-contracts.ts';
import { isHouseEntity } from './house-scope.ts';
import { formatRecordRoute } from './record-tree.ts';
import { formatWorkspaceRoute } from './workspace-route.ts';
import { formatAktauRoute } from './house-passport-route.ts';

type Reference = NonNullable<OperationsRow['references']>[number];
export interface OperationsBriefSource {
  sourceId: string; sourceVersion: number; houseIds: string[]; title: string; url: string;
  references?: Reference[];
}
/** Request-local authorization over stable source IDs. Eligibility for today's
 * action queue is deliberately absent: a completed or superseded source still
 * has its own current domain policy and version. No raw source is serialized. */
export interface OperationsBriefSourceAccess {
  resolve(kind: OperationsKind, sourceId: string): OperationsBriefSource | undefined;
  referenceAllowed(kind: OperationsKind, sourceId: string, reference: Reference): boolean;
}
export function createOperationsBriefSourceAccess(state: WorkspaceState, session: WorkspaceSession, snapshot: Pick<OperationsSnapshot, 'portfolio'>, now: string): OperationsBriefSourceAccess {
  const read = createCityAccess(state, session, now), roots = new Set(snapshot.portfolio.map(house => house.id));
  const entities = new Map(state.entities.map(entity => [entity.id, entity]));
  const works = new Map(state.works.map(work => [work.id, work]));
  const requests = new Map((state.requests || []).map(record => [record.id, record]));
  const incidents = new Map((state.cityIncidents || []).map(record => [record.id, record]));
  const plans = new Map((state.recurringPlans || []).map(record => [record.id, record]));
  const mandates = new Map((state.mandates || []).map(record => [record.id, record]));
  const reviews = new Map((state.dataReviews || []).map(record => [record.id, record]));
  const reports = new Map((state.workReports || []).map(report => [report.id, report]));
  const currentReports = new Map((state.workReports || []).map(report => [report.workId, report]));
  const houseMemo = new Map<string, string | null>(), sourceMemo = new Map<string, OperationsBriefSource | undefined>();
  const reportMemo = new Map<string, boolean>();
  const house = (id: string): string | null => {
    if (houseMemo.has(id)) return houseMemo.get(id)!;
    const trail = new Set<string>(); let entity = entities.get(id), result: string | null = null;
    while (entity && !trail.has(entity.id)) {
      if (houseMemo.has(entity.id)) { result = houseMemo.get(entity.id)!; break; }
      trail.add(entity.id);
      if (isHouseEntity(entity)) { result = roots.has(entity.id) ? entity.id : null; break; }
      entity = entity.parentId ? entities.get(entity.parentId) : undefined;
    }
    for (const id of trail) houseMemo.set(id, result);
    return result;
  };
  const houses = (ids: string[]): string[] | undefined => {
    const found = ids.map(house); if (!found.length || found.some(id => !id)) return undefined;
    return [...new Set(found as string[])];
  };
  const recordUrl = (id: string) => formatRecordRoute(id, session.workspaceId, session.membership?.id);
  const reportAllowed = (id: string): boolean => {
    if (reportMemo.has(id)) return reportMemo.get(id)!;
    const report = reports.get(id), work = report && works.get(report.workId);
    // The accepted policy searches for the linked work. A one-work view avoids
    // repeated full-array scans without changing its authorization inputs.
    const allowed = !!report && !!work && canReadWorkReport({ ...state, works: [work] }, session, report, now);
    reportMemo.set(id, allowed); return allowed;
  };
  const resolve = (kind: OperationsKind, id: string): OperationsBriefSource | undefined => {
    const key = kind + ':' + id;
    if (sourceMemo.has(key)) return sourceMemo.get(key);
    let result: OperationsBriefSource | undefined;
    if (kind === 'work') {
      const work = works.get(id), scope = work && houses([work.entityId]);
      if (work && scope && read(work.entityId, 'works') && (!work.serviceId || read(work.serviceId, 'utilities'))) {
        const report = currentReports.get(work.id);
        result = { sourceId: id, sourceVersion: work.version, houseIds: scope, title: work.title, url: recordUrl(id), ...(report && reportAllowed(report.id) ? { references: [{ type: 'workReport', sourceId: report.id, sourceVersion: report.version }] } : {}) };
      }
    } else if (kind === 'request') {
      const record = requests.get(id), scope = record && houses([record.entityId]);
      if (record && scope && canReadRequest(state, session, record, now)) result = { sourceId: id, sourceVersion: record.version, houseIds: scope, title: record.title, url: recordUrl(id) };
    } else if (kind === 'incident') {
      const record = incidents.get(id), scope = record && houses(incidentObjectIds(record));
      if (record && scope && canReadIncident(state, session, record, now)) result = { sourceId: id, sourceVersion: record.version, houseIds: scope, title: record.title, url: formatAktauRoute({ view: 'city', featureId: null, location: { nodeId: 'passport' }, workspaceId: session.workspaceId, ...(session.membership?.id ? { membershipId: session.membership.id } : {}), city: { tab: 'incidents', incidentId: id } }) };
    } else if (kind === 'calendar') {
      const plan = plans.get(id), scope = plan && houses([plan.entityId]);
      if (plan && scope && canReadPlan(state, session, plan, now)) result = { sourceId: id, sourceVersion: plan.version, houseIds: scope, title: plan.title, url: formatWorkspaceRoute({ page: 'calendar', workspaceId: session.workspaceId, membershipId: session.membership?.id, objectId: id }) };
    } else if (kind === 'mandate') {
      const record = mandates.get(id);
      if (record && record.houseIds.length && record.houseIds.every(id => roots.has(id)) && canReadMandate(state, session, record, now)) result = { sourceId: id, sourceVersion: record.version, houseIds: [...record.houseIds], title: 'Основание полномочий', url: recordUrl(id) };
    } else if (kind === 'data-review') {
      const review = reviews.get(id), entity = review && entities.get(review.entityId), scope = review && houses([review.entityId]);
      if (review && entity && scope && canReadDataReview(state, session, review, now)) result = { sourceId: id, sourceVersion: review.version, houseIds: scope, title: `Проверка актуальности: ${dataReviewSectionLabels[review.section]}`, url: recordUrl(entity.id), references: [{ type: 'entity', sourceId: entity.id, sourceVersion: entity.version }] };
    } else if (kind === 'access') {
      const member = session.membership;
      if (member && member.id === id && roots.size && [...roots].every(id => read(id, 'overview'))) result = { sourceId: id, sourceVersion: member.version, houseIds: [...roots], title: 'Срок выбранного технического доступа', url: formatWorkspaceRoute({ page: 'access', workspaceId: session.workspaceId, membershipId: member.id, organizationId: member.organizationId || undefined }) };
    }
    sourceMemo.set(key, result); return result;
  };
  return {
    resolve,
    referenceAllowed(kind, sourceId, reference) {
      if (!resolve(kind, sourceId)) return false;
      if (kind === 'work' && reference.type === 'workReport') return reports.get(reference.sourceId)?.workId === sourceId && reportAllowed(reference.sourceId);
      if (kind === 'data-review' && reference.type === 'entity') return reviews.get(sourceId)?.entityId === reference.sourceId && !!house(reference.sourceId);
      return false;
    },
  };
}
