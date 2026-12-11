import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import type { WorkspaceState, WorkReportInput } from '../lib/contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';
import type { HouseRequest } from '../lib/request-contracts.ts';
import type { CityIncident } from '../lib/city-incident-contracts.ts';
import type { MandateRecord } from '../lib/mandate-contracts.ts';
import { ALL_SECTIONS } from '../lib/workspace-policy.ts';
import { buildOperationsQuery, buildOperationsSnapshot, boundedOperationsResponse, filterOperationsRows, operationsCriteria, parseOperationsQuery, OPERATIONS_LIMITS } from '../lib/operations-query.ts';
import { parseRecordRoute } from '../lib/record-tree.ts';
import { parseWorkspaceRoute } from '../lib/workspace-route.ts';
import { parseAktauRoute } from '../lib/house-passport-route.ts';

const NOW = '2026-12-03T20:00:00.000Z', WS = 'ws_' + 'a'.repeat(32);
const OWNER: WorkspaceSession = { workspaceId: WS, principalId: 'owner-principal', ownerId: 'owner-principal', isOwner: true, membership: null, email: 'owner@test.invalid', actor: 'Владелец' };
function member(id = 'chair-a', organizationId = 'org-manager', roots = ['building-18', 'building-19'], principalId = 'chair-principal'): WorkspaceSession {
  return { ...OWNER, isOwner: false, principalId, email: id + '@test.invalid', actor: id, membership: { id, workspaceId: WS, principalId, email: id + '@test.invalid', organizationId, entityIds: roots, modules: [...ALL_SECTIONS], role: 'manager', validFrom: '2020-01-01', validTo: '2026-12-20T00:00:00Z', revokedAt: null, version: 1, createdBy: 'Owner' } };
}
const A = member(), B = member('chair-b', 'org-lift', ['building-19', 'building-20']);
function fixture(): WorkspaceState {
  const state = createSeedState();
  state.works = [];
  state.organizationAssignments = ['org-manager', 'org-lift'].map(organizationId => ({ id: 'assignment-' + organizationId, organizationId, entityIds: organizationId === 'org-manager' ? ['building-18', 'building-19'] : ['building-19', 'building-20'], modules: [...ALL_SECTIONS], validFrom: '2020-01-01', validTo: null, revokedAt: null, version: 1, updatedAt: NOW, createdBy: 'Owner', updatedBy: 'Owner', source: 'Синтетическое закрепление' }));
  const base = state.entities.find(entity => entity.id === 'building-18')!;
  state.entities.push({ ...base, id: 'plan-template', parentId: 'building-18', typeId: 'hop_service_plan', name: 'Синтетический шаблон', data: {} });
  state.works = [{ id: 'work-open', entityId: 'building-18', title: 'Проверить ввод', description: 'PRIVATE_DETAIL', status: 'planned', priority: 'normal', contractorId: 'org-manager', dueDate: '2026-12-03', plannedAmount: null, actualAmount: 0, acceptedAt: null, source: 'Synthetic', version: 1 },
    { id: 'work-undated', entityId: 'building-19', title: 'Уточнить дефект', description: '', status: 'in_progress', priority: 'normal', contractorId: 'org-manager', dueDate: '', plannedAmount: null, actualAmount: 0, acceptedAt: null, source: 'Synthetic', version: 1, responsibility: { executorId: 'executor', executorLabel: 'PRIVATE_EXECUTOR_EMAIL', reviewerId: 'reviewer', reviewerLabel: 'PRIVATE_REVIEWER_EMAIL', reviewerDeputyId: null, reviewerDeputyLabel: null, reviewDueDate: null, updatedAt: NOW, updatedBy: 'PRIVATE_ACTOR_EMAIL', reason: 'PRIVATE_ASSIGNMENT_REASON' } },
    { id: 'work-hidden', entityId: 'building-20', title: 'HIDDEN_SENTINEL', description: '', status: 'planned', priority: 'normal', contractorId: 'org-lift', dueDate: '2026-12-02', plannedAmount: null, actualAmount: 0, acceptedAt: null, source: 'Synthetic', version: 1 }];
  state.requests = [{ id: 'request-own', entityId: 'building-18', kind: 'general', title: 'Обращение заявителя', text: 'PRIVATE_TEXT', applicantRelation: 'owner', relationBasis: 'Тест', status: 'needs_info', version: 2, createdAt: NOW, updatedAt: NOW, applicantId: A.membership!.id, applicantPrincipalId: A.principalId, applicantLabel: 'PRIVATE_APPLICANT_EMAIL', assigneeId: 'handler', assigneeLabel: 'PRIVATE_HANDLER_EMAIL', assigneePrincipalId: 'handler-principal', assigneeOrganizationId: 'org-manager', dueDate: null, deadlineBasis: 'PRIVATE_BASIS', basisDecision: 'pending', basisReason: '', ruleSnapshot: null, history: [] } as HouseRequest];
  state.cityIncidents = [{ id: 'incident-open', number: 'ИНЦ-000001', workspaceId: WS, organizationId: 'org-manager', entityId: 'building-18', affectedEntityIds: ['building-19'], category: 'Synthetic', priority: 'normal', title: 'Осмотр двух домов', description: 'PRIVATE_INCIDENT_DESCRIPTION', discoveredAt: NOW, dueDate: '2026-12-04', source: 'Synthetic', documentIds: [], version: 1, status: 'registered', registeredAt: NOW, updatedAt: NOW, responsibleId: null, responsibleLabel: null, reviewerId: null, reviewerLabel: null, works: [], history: [], closures: [] } as CityIncident];
  state.recurringPlans = [{ id: 'plan-open', organizationId: 'org-manager', entityId: 'building-18', templateId: 'plan-template', title: 'Ежедневный осмотр', description: '', frequency: 'daily', interval: 1, startDate: '2026-12-01', endDate: null, weekdays: [], monthDay: 1, executorId: null, reviewerId: null, reviewerDeputyId: null, version: 1, status: 'active', createdAt: NOW, updatedAt: NOW, history: [] }];
  state.mandates = [{ id: 'mandate-own', entityId: 'building-18', subjectId: A.membership!.id, subjectPrincipalId: A.principalId, subjectLabel: 'PRIVATE_SUBJECT_EMAIL', organizationId: 'org-manager', houseIds: ['building-18', 'building-19'], functionKind: 'chair', basisKind: 'meeting', basisDetails: 'PRIVATE_BASIS', basisDate: '2026-01-01', validFrom: '2026-01-01', validTo: '2027-01-01', scope: 'PRIVATE_SCOPE', restrictions: '', documentIds: [], multiHouseBasis: 'Synthetic', delegationBasis: '', actingReason: '', actingCouncilBasis: '', parentPowerEndsOn: null, status: 'submitted', version: 1, createdAt: NOW, updatedAt: NOW, createdBy: 'PRIVATE_CREATOR', history: [], termination: null } as MandateRecord];
  return state;
}
const queue = (state = fixture(), params = '', session = A, now = NOW) => buildOperationsQuery(state, session, new URLSearchParams(params), 'queue', now);

test('operations projection combines six live sources without turning events into duplicate tasks', async () => {
  const state = fixture();
  state.workEvents = [{ id: 'event-1', entityId: 'building-18', workId: 'work-open', kind: 'assigned', recipientIds: [A.membership!.id], at: NOW, workVersion: 1 }];
  const result = await queue(state);
  assert.deepEqual(new Set(result.items.map(row => row.kind)), new Set(['request', 'work', 'incident', 'calendar', 'mandate', 'access']));
  assert.equal(result.items.filter(row => row.sourceId === 'work-open').length, 1);
  assert.equal(result.today, '2026-12-04');
  assert.equal(result.items.find(row => row.sourceId === 'work-open')?.attention, 'overdue');
  assert.equal(result.items.find(row => row.sourceId === 'work-undated')?.attention, 'no-date');
  assert.equal(result.items.find(row => row.sourceId === 'request-own')?.responsibility, 'mine');
  assert.equal(result.items.find(row => row.sourceId === 'mandate-own')?.responsibility, 'colleague');
  const portfolio = await buildOperationsQuery(state, A, new URLSearchParams(), 'portfolio', NOW);
  assert.equal(portfolio.items.find(house => house.id === 'building-18')?.counts.newEvents, 1);
  state.inboxReceipts = [{ id: 'receipt', entityId: 'building-18', participantId: A.membership!.id, notificationId: 'event-1', readAt: NOW }];
  assert.equal(buildOperationsSnapshot(state, A, NOW).portfolio[0].counts.newEvents, 0);
  assert.equal((await queue(state)).total, result.total);
});

test('access is enforced before titles, houses, search, totals and links; no private identities or history are serialized', async () => {
  const result = await queue(), json = JSON.stringify(result);
  for (const forbidden of ['HIDDEN_SENTINEL', 'building-20', 'PRIVATE_', 'chair-principal', 'owner-principal']) assert.equal(json.includes(forbidden), false, forbidden);
  assert.equal((await queue(fixture(), 'search=HIDDEN_SENTINEL')).total, 0);
  for (const row of result.items) {
    const record = parseRecordRoute(row.url), route = parseWorkspaceRoute(row.url), city = parseAktauRoute(row.url);
    assert.ok(record || route || city, row.url);
    const context = record || route || city!;
    assert.equal(context.workspaceId, WS); assert.equal(context.membershipId, A.membership!.id);
  }
  await assert.rejects(queue(fixture(), 'houseId=building-20'), { code: 'OPERATIONS_SCOPE' });
  await assert.rejects(queue(fixture(), 'organizationId=org-lift'), { code: 'OPERATIONS_SCOPE' });
});

test('two memberships of one person have isolated house portfolio and private sources', async () => {
  const a = await queue(), b = await queue(fixture(), '', B);
  assert.equal(a.items.some(row => row.sourceId === 'request-own'), true);
  for (const kind of ['request', 'mandate', 'incident', 'calendar']) assert.equal(b.items.some(row => row.kind === kind), false, kind);
  const portfolio = await buildOperationsQuery(fixture(), B, new URLSearchParams(), 'portfolio', NOW);
  assert.deepEqual(new Set(portfolio.items.map(house => house.id)), new Set(['building-19', 'building-20']));
});

test('shared address, parent and a house nested under another house never grant neighbouring scope', async () => {
  const state = fixture(), original = state.entities.find(entity => entity.id === 'building-18')!;
  state.entities.push({ ...original, id: 'nested-hidden', parentId: original.id });
  state.works.push({ ...state.works[0], id: 'nested-work', entityId: 'nested-hidden', title: 'NESTED_SECRET' });
  const result = await queue(state, '', member('single', 'org-manager', ['building-18']));
  assert.equal(JSON.stringify(result).includes('nested-hidden'), false);
  assert.equal(JSON.stringify(result).includes('NESTED_SECRET'), false);
  assert.equal(result.items.some(row => row.sourceId === 'incident-open'), false);
});

test('unavailable sections report unknown source coverage and preserve no-date distinction', async () => {
  const partial = member(); partial.membership!.modules = ['overview'];
  const portfolio = await buildOperationsQuery(fixture(), partial, new URLSearchParams(), 'portfolio', NOW);
  assert.equal(portfolio.items.length, 2);
  assert.ok(portfolio.items.every(house => house.unknownSources.includes('work') && house.unknownSources.includes('incident')));
  assert.equal((await queue(fixture(), '', partial)).items.some(row => ['work', 'incident', 'calendar'].includes(row.kind)), false);
  const undated = await queue(fixture(), 'attention=no-date');
  assert.ok(undated.items.every(row => row.dueDate === null));
  assert.ok(undated.items.length > 0);
});

test('server filters mine, house, type, attention and period apply to authorized complete source set', async () => {
  assert.deepEqual((await queue(fixture(), 'kind=work&houseId=building-18&responsibility=mine&attention=overdue')).items.map(row => row.sourceId), ['work-open']);
  assert.deepEqual((await queue(fixture(), 'search=Уточнить')).items.map(row => row.sourceId), ['work-undated']);
  const period = await queue(fixture(), 'from=2027-02-01&to=2027-03-01');
  assert.ok(period.items.length > 0); assert.ok(period.items.every(row => row.dueDate === null));
});

test('cursor binds exact membership version, workspace, accepted date, filters, page size, kind and revision', async () => {
  const state = fixture(), first = await queue(state, 'limit=2');
  assert.ok(first.nextCursor);
  const cursor = '&cursor=' + encodeURIComponent(first.nextCursor!);
  const next = await queue(state, 'limit=2' + cursor);
  assert.equal(next.items.some(row => first.items.some(old => row.id === old.id)), false);
  const collected = [...first.items, ...next.items];
  let page = next;
  while (page.nextCursor) { page = await queue(state, 'limit=2&cursor=' + encodeURIComponent(page.nextCursor)); collected.push(...page.items); }
  assert.equal(new Set(collected.map(row => row.id)).size, first.total);
  for (const params of ['limit=3', 'limit=2&kind=work', 'limit=2&search=осмотр', 'limit=2&houseId=building-18']) await assert.rejects(queue(state, params + cursor), { code: 'OPERATIONS_CURSOR' });
  for (const session of [B, { ...A, workspaceId: 'ws_' + 'b'.repeat(32) }, { ...A, membership: { ...A.membership!, version: 2 } }]) await assert.rejects(queue(state, 'limit=2' + cursor, session), { code: 'OPERATIONS_CURSOR' });
  await assert.rejects(queue(state, 'limit=2' + cursor, A, '2026-12-04T20:00:00Z'), { code: 'OPERATIONS_CURSOR' });
  await assert.rejects(buildOperationsQuery(state, A, new URLSearchParams('limit=2' + cursor), 'portfolio', NOW), { code: 'OPERATIONS_CURSOR' });
  await assert.rejects(queue({ ...state, revision: state.revision + 1 }, 'limit=2' + cursor), { code: 'OPERATIONS_CURSOR' });
});

test('revocation, expiry, version mismatch source rights and scope withdrawal never retain old cards', async () => {
  for (const patch of [{ revokedAt: NOW }, { validTo: NOW }, { principalId: 'foreign-person' }, { workspaceId: 'ws_' + 'b'.repeat(32) }]) {
    const context = { ...A, membership: { ...A.membership!, ...patch } };
    assert.equal((await queue(fixture(), '', context)).total, 0);
  }
  const state = fixture(); state.organizationAssignments![0].entityIds = ['building-19'];
  const result = await queue(state);
  assert.equal(result.items.some(row => row.houseIds.includes('building-18')), false);
  assert.equal(result.items.some(row => ['incident-open', 'mandate-own'].includes(row.sourceId)), false);
});

test('owner context is explicitly administrative and selected organization follows current assignment', async () => {
  const all = await buildOperationsQuery(fixture(), OWNER, new URLSearchParams(), 'portfolio', NOW);
  assert.equal(all.administrative, true); assert.equal(all.membershipId, null);
  const selected = await buildOperationsQuery(fixture(), OWNER, new URLSearchParams('organizationId=org-lift'), 'portfolio', NOW);
  assert.deepEqual(new Set(selected.items.map(house => house.id)), new Set(['building-19', 'building-20']));
  const state = fixture(); state.organizationAssignments = [];
  assert.equal((await buildOperationsQuery(state, OWNER, new URLSearchParams('organizationId=org-lift'), 'portfolio', NOW)).total, 0);
});

test('confirmed terminal records appear only in snapshot mode and preserve source version and Oral decision date', async () => {
  const state = fixture(); state.works[0] = { ...state.works[0], status: 'completed', acceptedAt: NOW, version: 7 };
  assert.equal((await queue(state)).items.some(row => row.sourceId === 'work-open'), false);
  const snapshot = buildOperationsSnapshot(state, A, NOW, { includeCompleted: true });
  const row = snapshot.rows.find(row => row.sourceId === 'work-open')!;
  assert.equal(row.sourceVersion, 7); assert.equal(row.completed, true); assert.equal(row.occurredAt, NOW);
  assert.equal(filterOperationsRows(snapshot, { attention: 'completed', from: '2026-12-04', to: '2026-12-04' }).length, 1);
  assert.equal(filterOperationsRows(snapshot, { attention: 'completed', from: '2026-12-03', to: '2026-12-03' }).length, 0);
  state.works[0].acceptedAt = null;
  assert.equal(buildOperationsSnapshot(state, A, NOW, { includeCompleted: true }).rows.some(row => row.sourceId === 'work-open'), false);
});

test('a second membership of report author cannot receive mine acceptance by using independent reviewer assignment', async () => {
  const state = fixture(), reviewer = member('second-membership');
  state.works[0] = { ...state.works[0], status: 'acceptance', serviceId: 'plan-template', responsibility: { executorId: A.membership!.id, executorLabel: '', reviewerId: reviewer.membership!.id, reviewerLabel: '', reviewerDeputyId: null, reviewerDeputyLabel: null, reviewDueDate: '2026-12-04', updatedAt: NOW, updatedBy: '', reason: '' } };
  const input: WorkReportInput = { periodFrom: '2026-12-01', periodTo: '2026-12-03', performedAt: '2026-12-03', summary: 'Выполнен осмотр', result: 'Результат на проверке', quantity: 1, unit: 'осмотр', documentIds: [] };
  state.workReports = [{ ...input, id: 'report', workId: state.works[0].id, entityId: 'building-18', serviceId: 'plan-template', status: 'submitted', version: 1, createdByPrincipalId: A.principalId, createdByOrganizationId: 'org-manager', createdAt: NOW, updatedAt: NOW, createdBy: '', submittedAt: NOW, acceptedAt: null, rounds: [{ number: 1, version: 1, submittedAt: NOW, submittedBy: '', submittedByPrincipalId: A.principalId, decision: null, comment: '', reviewedAt: null, reviewedBy: null, reviewedByPrincipalId: null, acceptanceDocumentId: null, snapshot: input }] }];
  assert.equal((await queue(state, 'kind=work', reviewer)).items.find(row => row.sourceId === 'work-open')?.responsibility, 'colleague');
  const independent = { ...reviewer, principalId: 'independent', membership: { ...reviewer.membership!, principalId: 'independent' } };
  assert.equal((await queue(state, 'kind=work', independent)).items.find(row => row.sourceId === 'work-open')?.responsibility, 'mine');
});

test('already generated recurrence is represented by real work, never a notification task or duplicate calendar row', async () => {
  const state = fixture(), plan = state.recurringPlans![0];
  state.planOccurrences = Array.from({ length: 31 }, (_, index) => ({ id: 'occ-' + index, entityId: 'building-18', planId: plan.id, date: new Date(Date.parse('2026-12-04') + index * 86_400_000).toISOString().slice(0, 10), planVersion: 1, workId: 'work-' + index, createdAt: NOW, snapshot: plan }));
  assert.equal((await queue(state)).items.some(row => row.kind === 'calendar'), false);
});

test('report provenance is serialized only when the existing report policy permits the exact work and service', async () => {
  const state = fixture(), input: WorkReportInput = { periodFrom: '2026-12-01', periodTo: '2026-12-03', performedAt: '2026-12-03', summary: 'Synthetic report', result: 'Synthetic result', quantity: null, unit: '', documentIds: [] };
  state.workReports = [{ ...input, id: 'REPORT_REFERENCE_MUST_STAY_PRIVATE', workId: state.works[0].id, entityId: 'building-18', serviceId: 'plan-template', status: 'returned', version: 9, createdByPrincipalId: 'PRIVATE_AUTHOR', createdByOrganizationId: 'org-manager', createdAt: NOW, updatedAt: NOW, createdBy: '', submittedAt: null, acceptedAt: null, rounds: [] }];
  // A legacy work with no service cannot authorize an unrelated service report.
  const legacy = (await queue(state, 'kind=work')).items.find(row => row.sourceId === 'work-open')!;
  assert.equal(legacy.sourceStatus, 'planned');
  assert.equal(legacy.references, undefined);
  assert.equal(JSON.stringify(legacy).includes('REPORT_REFERENCE_MUST_STAY_PRIVATE'), false);
  // Matching the actual service permits the same narrow ID/version reference.
  state.works[0].serviceId = 'plan-template';
  const authorized = (await queue(state, 'kind=work')).items.find(row => row.sourceId === 'work-open')!;
  assert.deepEqual(authorized.references, [{ type: 'workReport', sourceId: 'REPORT_REFERENCE_MUST_STAY_PRIVATE', sourceVersion: 9 }]);
  // Withdrawing the real utilities section must remove that complete work row.
  const limited = member(); limited.membership!.modules = ['overview', 'works'];
  const denied = await queue(state, 'kind=work', limited);
  assert.equal(denied.items.some(row => row.sourceId === 'work-open'), false);
  assert.equal(JSON.stringify(denied).includes('REPORT_REFERENCE_MUST_STAY_PRIVATE'), false);
});

test('data review reads actual registered section and does not project private historical fields', async () => {
  const state = fixture(), entity = state.entities.find(entity => entity.id === 'building-18')!;
  state.types.find(type => type.id === entity.typeId)!.fields.push({ key: 'reviewed-finance', label: 'Поле финансового раздела', type: 'text', section: 'finance' });
  state.dataReviews = [{ id: 'review-finance', entityId: entity.id, section: 'finance', status: 'unavailable', source: 'PRIVATE_SOURCE', checkedOn: '2026-12-01', nextReviewOn: null, note: 'PRIVATE_NOTE', documentIds: [], reviewedEntityVersion: entity.version, version: 1, fields: [{ key: 'secret', label: 'PRIVATE_FIELD', value: 'PRIVATE_VALUE' }], createdAt: NOW, createdBy: 'PRIVATE_IDENTITY' }];
  const all = await queue(state, 'kind=data-review'); assert.equal(all.total, 1); assert.equal(all.items[0].attention, 'unknown');
  assert.equal(JSON.stringify(all).includes('PRIVATE_'), false);
  const restricted = member(); restricted.membership!.modules = ['overview', 'works'];
  assert.equal((await queue(state, 'kind=data-review', restricted)).total, 0);
});

test('responses serialize and enforce finite size; explicit expected revision conflicts', async () => {
  await assert.rejects(queue(fixture(), 'expectedRevision=999'), { code: 'CONFLICT' });
  const result = await queue();
  assert.equal(boundedOperationsResponse(result).headers.get('X-Qala-Revision'), String(result.revision));
  result.items[0].title = 'x'.repeat(OPERATIONS_LIMITS.responseBytes);
  assert.throws(() => boundedOperationsResponse(result), { code: 'OPERATIONS_RESPONSE_LIMIT' });
});

for (const raw of [{ unknown: 'x' }, { kind: 'inbox' }, { responsibility: 'everyone' }, { attention: 'closed' }, { from: '2026-02-30' }, { from: '2026-12-04', to: '2026-12-03' }, { search: 'x'.repeat(201) }, { houseId: 'unsafe id' }]) test('saved filter validation rejects ' + JSON.stringify(raw).slice(0, 70), () => assert.throws(() => operationsCriteria(raw)));
for (const raw of ['limit=0', 'limit=101', 'limit=-1', 'cursor=a&cursor=b', 'kind=work&kind=request', 'format=csv', 'unexpected=x', 'expectedRevision=NaN']) test('query validation rejects ' + raw, () => assert.throws(() => parseOperationsQuery(new URLSearchParams(raw))));
