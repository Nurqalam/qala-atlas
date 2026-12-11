import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import type { WorkOrder, WorkReport, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';
import type { RecurringPlan } from '../lib/calendar-contracts.ts';
import type { HouseRequest } from '../lib/request-contracts.ts';
import type { CityIncident } from '../lib/city-incident-contracts.ts';
import type { StoredOperationsBrief } from '../lib/operations-saved-contracts.ts';
import { ALL_SECTIONS } from '../lib/workspace-policy.ts';
import { applyDataReviewMutation } from '../lib/data-review.ts';
import { buildOperationsSnapshot } from '../lib/operations-query.ts';
import { createOperationsBriefSourceAccess } from '../lib/operations-brief-sources.ts';
import { applyBriefCommand, operationsBriefCsv, pageOperationsBriefs, projectOperationsBrief } from '../lib/operations-briefs.ts';
import { generatePlan } from '../lib/recurring-plans.ts';

const NOW = '2026-12-03T10:00:00.000Z', WS = 'ws_' + 'a'.repeat(32);
const A: WorkspaceSession = { workspaceId: WS, principalId: 'synthetic-chair-principal', ownerId: 'synthetic-owner', isOwner: false, email: 'chair@test.invalid', actor: 'Синтетический участник', membership: { id: 'chair-a', workspaceId: WS, principalId: 'synthetic-chair-principal', email: 'chair@test.invalid', organizationId: 'org-manager', entityIds: ['building-18', 'building-19'], modules: [...ALL_SECTIONS], role: 'manager', validFrom: '2020-01-01T00:00:00.000Z', validTo: null, revokedAt: null, version: 1, createdBy: 'Synthetic owner' } };
function fixture(): WorkspaceState {
  const state = createSeedState();
  Object.assign(state, { works: [], workReports: [], requests: [], mandates: [], cityIncidents: [], dataReviews: [], recurringPlans: [], planOccurrences: [], workEvents: [], inboxReceipts: [], requestEvents: [], mandateEvents: [], cityIncidentEvents: [] });
  state.organizationAssignments = [{ id: 'assignment-a', organizationId: 'org-manager', entityIds: ['building-18', 'building-19'], modules: [...ALL_SECTIONS], validFrom: '2020-01-01T00:00:00.000Z', validTo: null, revokedAt: null, version: 1, updatedAt: NOW, createdBy: 'Synthetic owner', updatedBy: 'Synthetic owner', source: 'Synthetic local assignment' }];
  const house = state.entities.find(entity => entity.id === 'building-18')!;
  state.entities.push({ ...house, id: 'review1-template', parentId: house.id, typeId: 'hop_service_plan', name: 'Synthetic service', data: {}, version: 1 });
  return state;
}
function plan(): RecurringPlan {
  return { id: 'review1-plan', organizationId: 'org-manager', entityId: 'building-18', templateId: 'review1-template', title: 'PRIVATE_CAPTURED_PLAN', description: 'Synthetic lifecycle source.', frequency: 'daily', interval: 1, startDate: '2026-12-03', endDate: '2026-12-03', weekdays: [], monthDay: 1, executorId: null, reviewerId: null, reviewerDeputyId: null, version: 1, status: 'active', createdAt: NOW, updatedAt: NOW, history: [] };
}
const snapshot = (state: WorkspaceState, session = A, now = NOW) => buildOperationsSnapshot(state, session, now, { includeCompleted: true });
function context(state: WorkspaceState, session = A, now = NOW) {
  const current = snapshot(state, session, now);
  return { current, access: createOperationsBriefSourceAccess(state, session, current, now) };
}
function save(state: WorkspaceState, houseIds = ['building-18'], fixed = true): StoredOperationsBrief {
  const { current, access } = context(state);
  const draft = applyBriefCommand([], current, A, 'synthetic-scope', { action: 'draft', commandId: 'review1-draft-01', expectedRevision: state.revision, title: 'PRIVATE_BRIEF_TITLE', houseIds, from: '2026-12-01', to: '2026-12-31' }, NOW, () => 'brief_review1-lifecycle');
  return fixed ? applyBriefCommand([draft], current, A, 'synthetic-scope', { action: 'publish', commandId: 'review1-publish-01', expectedRevision: state.revision, id: draft.id, version: draft.version }, NOW, undefined, access) : draft;
}
function project(stored: StoredOperationsBrief, state: WorkspaceState, session = A, now = NOW) {
  const { current, access } = context(state, session, now);
  return projectOperationsBrief(stored, current, access);
}
function assertHistorical(stored: StoredOperationsBrief, state: WorkspaceState, id: string, currentVersion: number, now = NOW) {
  const unchanged = structuredClone(stored), projected = project(stored, state, A, now), saved = stored.rows.find(row => row.sourceId === id)!, row = projected.rows.find(row => row.sourceId === id)!;
  assert.ok(row); assert.equal(projected.scopeChanged, false); assert.equal(projected.title, stored.title); assert.deepEqual(projected.history, stored.history);
  for (const key of ['title', 'status', 'dueDate', 'sourceVersion', 'section', 'houseIds'] as const) assert.deepEqual(row[key], saved[key]);
  assert.equal(row.currentVersion, currentVersion); assert.match(row.link, /workspace/); assert.match(row.link, /membershipId/); assert.deepEqual(stored, unchanged);
  const csv = operationsBriefCsv(projected, state.revision); assert.ok(csv.includes(saved.title)); assert.ok(JSON.stringify(projected).includes(saved.title));
  return projected;
}

for (const status of ['paused', 'archived'] as const) test(`REVIEW1 fixed plan survives ordinary ${status} with original title/status/date/history`, async () => {
  const state = fixture(); state.recurringPlans = [plan()]; const fixed = save(state);
  const updated = structuredClone(state); updated.recurringPlans![0] = { ...updated.recurringPlans![0], title: 'CURRENT_RENAMED_PLAN', status, version: 2 }; updated.revision++;
  assert.equal(snapshot(updated).rows.some(row => row.sourceId === plan().id), false, 'The current action queue still excludes a stopped plan.');
  const projected = assertHistorical(fixed, updated, plan().id, 2); assert.equal(projected.rows[0].changed, true);
  const { current, access } = context(updated), list = await pageOperationsBriefs([fixed], current, 'scope', { houseId: '', search: fixed.title, from: '', to: '', limit: 25, cursor: '' }, 'authority', access);
  assert.equal(list.page.total, 1); assert.equal(list.items[0].title, fixed.title); assert.equal(list.items[0].scopeChanged, false); assert.deepEqual(list.items[0].history, fixed.history);
});
test('REVIEW1 fixed brief survives real generatePlan of the last recurrence; current queue contains its work instead', () => {
  const state = fixture(); state.recurringPlans = [plan()]; const fixed = save(state);
  const generated = generatePlan(state, A, plan().id, plan().version, '2026-12-03', '2026-12-03', [], NOW);
  assert.equal(generated.created.length, 1); assert.equal(snapshot(generated.state).rows.some(row => row.kind === 'calendar'), false); assert.ok(snapshot(generated.state).rows.some(row => row.sourceId === generated.created[0].workId));
  const result = assertHistorical(fixed, generated.state, plan().id, 1); assert.equal(result.rows[0].changed, false, 'Generation does not invent a new plan version.');
});
test('REVIEW1 historical source remains readable after leaving the current thirty-day horizon', () => {
  const state = fixture(); state.recurringPlans = [plan()]; const fixed = save(state), later = '2027-03-03T10:00:00.000Z';
  assert.equal(snapshot(state, A, later).rows.some(row => row.sourceId === plan().id), false);
  assertHistorical(fixed, state, plan().id, 1, later);
});
test('REVIEW1 stable old needs_update review survives a new confirmed review without borrowing its identity/version', () => {
  let state = fixture(); const entity = state.entities.find(entity => entity.id === 'building-18')!;
  state = applyDataReviewMutation(state, A, { action: 'data-review.create', entityVersion: entity.version, input: { entityId: entity.id, section: 'technical', status: 'needs_update', source: 'Synthetic original evidence.', checkedOn: '2026-12-03', nextReviewOn: null, note: 'Synthetic current assessment.', documentIds: [] } }, NOW);
  const old = state.dataReviews![0], fixed = save(state);
  const newer = applyDataReviewMutation(state, A, { action: 'data-review.create', entityVersion: entity.version, input: { entityId: entity.id, section: 'technical', status: 'confirmed', source: 'Synthetic independent follow-up.', checkedOn: '2026-12-03', nextReviewOn: null, note: 'New confirmed assessment.', documentIds: [] } }, '2026-12-03T10:01:00.000Z');
  assert.notEqual(newer.dataReviews!.at(-1)!.id, old.id); assert.equal(snapshot(newer).rows.some(row => row.sourceId === old.id), false);
  const projected = assertHistorical(fixed, newer, old.id, 1); assert.equal(projected.rows.find(row => row.sourceId === old.id)!.changed, false); assert.ok(newer.dataReviews!.some(review => review.id === old.id));
});
test('REVIEW1 a draft can be fixed after pause without recapturing or losing its authorized historical row', () => {
  const state = fixture(); state.recurringPlans = [plan()]; const draft = save(state, ['building-18'], false); state.recurringPlans[0].status = 'paused'; state.recurringPlans[0].version++;
  const { current, access } = context(state), fixed = applyBriefCommand([draft], current, A, 'synthetic-scope', { action: 'publish', commandId: 'review1-later-publish', expectedRevision: state.revision, id: draft.id, version: draft.version }, NOW, undefined, access);
  assert.equal(fixed.status, 'fixed'); assert.deepEqual(fixed.rows, draft.rows); assertHistorical(fixed, state, plan().id, 2);
});
for (const denial of ['house', 'utilities', 'revoked', 'expired', 'principal'] as const) test(`REVIEW1 actual ${denial} loss hides the stable source and private labels in JSON/CSV`, () => {
  const state = fixture(); state.recurringPlans = [plan()]; const fixed = save(state), narrowed = structuredClone(A);
  if (denial === 'house') narrowed.membership!.entityIds = ['building-19'];
  if (denial === 'utilities') narrowed.membership!.modules = narrowed.membership!.modules.filter(section => section !== 'utilities');
  if (denial === 'revoked') narrowed.membership!.revokedAt = NOW;
  if (denial === 'expired') narrowed.membership!.validTo = NOW;
  if (denial === 'principal') narrowed.principalId = 'another-principal';
  const denied = project(fixed, state, narrowed), text = JSON.stringify(denied) + operationsBriefCsv(denied, state.revision);
  assert.equal(denied.scopeChanged, true); assert.equal(denied.rows.length, 0); for (const privateText of [plan().id, plan().title, fixed.title]) assert.ok(!text.includes(privateText));
  assertHistorical(fixed, state, plan().id, 1);
});
test('REVIEW1 source moved to an unavailable house is denied even when the captured house remains accessible', () => {
  const state = fixture(); state.recurringPlans = [plan()]; const fixed = save(state), moved = structuredClone(state);
  const template = moved.entities.find(entity => entity.id === 'review1-template')!; moved.entities.push({ ...template, id: 'private-template-20', parentId: 'building-20' });
  moved.recurringPlans![0] = { ...moved.recurringPlans![0], entityId: 'building-20', templateId: 'private-template-20', title: 'PRIVATE_MOVED_TITLE', version: 2 };
  const denied = project(fixed, moved), text = JSON.stringify(denied) + operationsBriefCsv(denied, moved.revision);
  assert.equal(denied.scopeChanged, true); assert.equal(denied.rows.length, 0); for (const privateText of [plan().id, plan().title, 'PRIVATE_MOVED_TITLE', 'private-template-20']) assert.ok(!text.includes(privateText));
});
test('REVIEW1 losing the actual review section hides its historical ID and entity reference', () => {
  let state = fixture(); const entity = state.entities.find(entity => entity.id === 'building-18')!;
  state = applyDataReviewMutation(state, A, { action: 'data-review.create', entityVersion: entity.version, input: { entityId: entity.id, section: 'technical', status: 'needs_update', source: 'PRIVATE_REVIEW_SOURCE', checkedOn: '2026-12-03', nextReviewOn: null, note: 'PRIVATE_REVIEW_FIELDS', documentIds: [] } }, NOW);
  const fixed = save(state), narrowed = structuredClone(A); narrowed.membership!.modules = narrowed.membership!.modules.filter(section => section !== 'technical');
  const denied = project(fixed, state, narrowed), serialized = JSON.stringify(denied) + operationsBriefCsv(denied, state.revision);
  assert.equal(denied.rows.length, 0); assert.ok(!serialized.includes(state.dataReviews![0].id)); assert.ok(!serialized.includes('PRIVATE_REVIEW_SOURCE')); assert.ok(!serialized.includes('PRIVATE_REVIEW_FIELDS'));
});
function request(): HouseRequest {
  return { id: 'private-review1-request', entityId: 'building-18', kind: 'general', title: 'PRIVATE_REQUEST_TITLE', text: 'PRIVATE_REQUEST_BODY', applicantRelation: 'other', relationBasis: 'Synthetic', status: 'in_progress', version: 1, createdAt: NOW, updatedAt: NOW, applicantId: 'resident', applicantPrincipalId: 'resident-principal', applicantLabel: 'PRIVATE_EMAIL', assigneeId: A.membership!.id, assigneePrincipalId: A.principalId, assigneeLabel: 'PRIVATE_HANDLER', assigneeOrganizationId: 'org-manager', dueDate: '2026-12-04', deadlineBasis: 'Synthetic date', basisDecision: 'not_required', basisReason: '', ruleSnapshot: null, history: [] };
}
test('REVIEW1 request participation is rechecked independently of unchanged house/section access', () => {
  const state = fixture(); state.requests = [request()]; const fixed = save(state), reassigned = structuredClone(state);
  reassigned.requests![0] = { ...reassigned.requests![0], assigneeId: 'reviewer', assigneePrincipalId: 'reviewer-principal', version: 2 };
  const denied = project(fixed, reassigned), serialized = JSON.stringify(denied) + operationsBriefCsv(denied, state.revision); assert.equal(denied.scopeChanged, true); assert.equal(denied.rows.length, 0); assert.ok(!serialized.includes(request().id)); assert.ok(!serialized.includes(request().title));
  assertHistorical(fixed, state, request().id, 1);
});
test('REVIEW1 a historical multihouse source requires both its old and current full authorized scope', () => {
  const state = fixture(); const incident: CityIncident = { id: 'private-two-house-incident', number: 'SYN-1', workspaceId: WS, organizationId: 'org-manager', entityId: 'building-18', affectedEntityIds: ['building-19'], category: 'Synthetic', priority: 'normal', title: 'PRIVATE_TWO_HOUSE_TITLE', description: 'Synthetic source.', discoveredAt: NOW, dueDate: '2026-12-04', source: 'Synthetic', documentIds: [], version: 1, status: 'registered', registeredAt: NOW, updatedAt: NOW, responsibleId: null, responsibleLabel: null, reviewerId: null, reviewerLabel: null, works: [], history: [], closures: [] };
  state.cityIncidents = [incident]; const fixed = save(state, ['building-18', 'building-19']), narrowed = structuredClone(A); narrowed.membership!.entityIds = ['building-18'];
  const denied = project(fixed, state, narrowed), text = JSON.stringify(denied) + operationsBriefCsv(denied, state.revision); assert.equal(denied.rows.length, 0); assert.deepEqual(denied.houseIds, ['building-18']); for (const privateText of [incident.id, incident.title, 'building-19']) assert.ok(!text.includes(privateText));
  assertHistorical(fixed, state, incident.id, 1);
});
function workAndReport(state: WorkspaceState): void {
  const work: WorkOrder = { id: 'review1-work', entityId: 'building-18', serviceId: 'review1-template', title: 'CAPTURED_WORK_TITLE', description: 'Synthetic work.', status: 'in_progress', priority: 'normal', contractorId: null, dueDate: '2026-12-04', plannedAmount: null, actualAmount: 0, acceptedAt: null, source: 'Synthetic', version: 1 };
  const report: WorkReport = { id: 'report-original', workId: work.id, entityId: work.entityId, serviceId: work.serviceId!, status: 'draft', version: 1, createdAt: NOW, updatedAt: NOW, createdBy: 'Synthetic', createdByPrincipalId: A.principalId, createdByOrganizationId: 'org-manager', submittedAt: null, acceptedAt: null, rounds: [], periodFrom: '2026-12-03', periodTo: '2026-12-03', performedAt: '2026-12-03', summary: 'Synthetic report', result: 'Synthetic result', quantity: null, unit: '', documentIds: [] };
  state.works = [work]; state.workReports = [report];
}
test('REVIEW1 ordinary report replacement preserves independently readable historical provenance', () => {
  const state = fixture(); workAndReport(state); const fixed = save(state), newer = structuredClone(state); newer.workReports!.push({ ...newer.workReports![0], id: 'report-current', version: 2 });
  const result = project(fixed, newer); assert.equal(result.scopeChanged, false); assert.equal(result.rows[0].references![0].sourceId, 'report-original'); assert.equal(result.rows[0].currentReferences![0].sourceId, 'report-current'); assert.equal(result.rows[0].changed, true); assert.equal(result.rows[0].title, fixed.rows[0].title);
});
test('REVIEW1 denied report ID cannot be revived by a readable historical work in JSON/CSV', () => {
  const state = fixture(); workAndReport(state); const fixed = save(state), narrowed = structuredClone(state); narrowed.workReports![0].serviceId = 'private-unavailable-service';
  const result = project(fixed, narrowed), serialized = JSON.stringify(result) + operationsBriefCsv(result, state.revision); assert.equal(result.rows.length, 1); assert.equal(result.scopeChanged, true); assert.ok(!serialized.includes('report-original')); assert.ok(!serialized.includes('private-unavailable-service')); assert.equal(result.rows[0].title, fixed.rows[0].title);
});
test('REVIEW1 stable source lookup never treats a known foreign kind or another membership as authorization', () => {
  const state = fixture(); state.recurringPlans = [plan()]; const { current, access } = context(state); assert.equal(access.resolve('request', plan().id), undefined);
  const other = structuredClone(A); other.membership!.id = 'membership-b'; other.membership!.organizationId = 'org-lift'; const foreign = createOperationsBriefSourceAccess(state, other, current, NOW); assert.equal(foreign.resolve('calendar', plan().id), undefined);
});
test('REVIEW1 historical source access does not broaden current queue or invent missing source objects', () => {
  const state = fixture(); state.recurringPlans = [{ ...plan(), status: 'archived' }]; const { current, access } = context(state); assert.equal(current.rows.length, 0); assert.ok(access.resolve('calendar', plan().id)); assert.equal(access.resolve('calendar', 'missing-plan'), undefined); assert.equal(current.rows.length, 0);
});
