import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRecordExport, collectExportEntityIds, createExportRecordIndex, csvCell, recordExportCsv } from '../lib/record-export.ts';
import { filterWorkspace, organizationReferences } from '../lib/workspace-policy.ts';
import { createSeedState } from '../lib/seed.ts';
import type { Entity, SectionKey, WorkPlanRecordSnapshot, WorkReport, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';

const workspaceId = 'ws_' + '1'.repeat(32), exportedAt = '2026-11-30T08:00:00.000Z';
const options = { workspaceId, exportedAt };
function fixture(): WorkspaceState {
  const state = createSeedState();
  state.documents.push({ id: 'document-export', entityId: 'building-18', workId: 'work-lift-18', title: 'Акт с файлом', category: 'Акт', filename: 'акт № 1.pdf', uploadedAt: exportedAt, validUntil: null, visibility: 'staff', source: 'Test', fileKey: 'private/bucket/key-do-not-export', mime: 'application/pdf', size: 12, version: 2 });
  state.readings = [{ id: 'reading-export', entityId: 'meter-water-18', meterId: 'meter-water-18', date: '2026-11-30', value: 19000, source: 'Test', createdAt: exportedAt, version: 1, voidedAt: null, voidReason: null }];
  state.audit.push({ id: 'audit-export', entityId: 'building-18', action: 'document.add', description: 'Добавлен акт', actor: 'Test actor', at: exportedAt, current: { fileKey: 'private/bucket/key-do-not-export', entityId: 'building-19' } });
  return state;
}
function member(modules: SectionKey[]): WorkspaceSession {
  return { principalId: 'user-export', email: 'export@example.test', actor: 'Export', workspaceId, ownerId: 'owner', isOwner: false,
    membership: { id: 'member-export', workspaceId, principalId: 'user-export', email: 'export@example.test', organizationId: 'org-manager', role: 'manager', entityIds: ['building-18'], modules, validFrom: '2020-01-01T00:00:00Z', validTo: null, revokedAt: null, version: 1, createdBy: 'owner' } };
}

test('record export preserves canonical identifiers and versions without changing the workspace', () => {
  const state = fixture(), before = structuredClone(state);
  const payload = buildRecordExport(state, 'building-18', options);
  assert.equal(payload.rootId, 'building-18'); assert.equal(payload.root.id, 'building-18'); assert.equal(payload.root.version, 1);
  assert.equal(payload.records.length, 1); assert.equal(payload.workspaceId, workspaceId); assert.equal(payload.binaryFilesIncluded, false);
  assert.ok(payload.root.links.some(link => link.id === 'document-export' && link.url.includes('workspaceId=' + workspaceId)));
  assert.deepEqual(state, before);
});

test('all operational record kinds have direct stable lookup, including schemas and relation records', () => {
  const state = fixture();
  const expected: Array<[string, string]> = [['building-18', 'entity'], ['work-lift-18', 'work'], ['document-export', 'document'], ['tariff-water', 'tariff'], ['fin-4', 'ledger'], ['reading-export', 'reading'], ['audit-export', 'audit'], ['building', 'schema'], [state.relations[0].id, 'relation']];
  for (const [id, kind] of expected) {
    const root = buildRecordExport(state, id, options).root;
    assert.equal(root.id, id); assert.equal(root.kind, kind);
  }
});

test('exports never include document storage keys or historical audit snapshots', () => {
  const payload = buildRecordExport(fixture(), 'building-18', { ...options, scope: 'subtree' });
  const serialized = JSON.stringify(payload);
  assert.ok(!serialized.includes('private/bucket')); assert.ok(!serialized.includes('fileKey'));
  const document = payload.records.find(record => record.id === 'document-export')!;
  assert.equal(document.data.downloadUrl, `/api/documents/document-export?workspaceId=${workspaceId}`);
  assert.equal(document.data.filename, 'акт № 1.pdf');
  assert.equal(payload.records.find(record => record.id === 'audit-export')!.data.current, undefined);
});

test('missing and unreadable IDs return the same not-found result, and hidden ancestors are removed', () => {
  const state = fixture(), user = member(['overview', 'works']);
  const filtered = filterWorkspace(state, user);
  for (const id of ['building-19', 'document-export', 'fin-4', 'missing']) assert.throws(() => buildRecordExport(filtered, id, options), { code: 'NOT_FOUND', message: 'Запись не найдена.' });
  const payload = buildRecordExport(filtered, 'building-18', { ...options, scope: 'subtree' });
  assert.equal(payload.root.data.parentId, null);
  assert.ok(!JSON.stringify(payload).includes('block-samal'));
  const work = payload.records.find(record => record.id === 'work-lift-18')!;
  assert.equal(work.data.plannedAmount, undefined); assert.equal(work.data.actualAmount, undefined); assert.equal(work.data.costsRestricted, true);
});

test('subtree exports exclude another nested house and never traverse a supplies relationship', () => {
  const state = fixture(), house = state.entities.find(entity => entity.id === 'building-18')!;
  state.entities.find(entity => entity.id === 'building-19')!.parentId = 'roof-18';
  state.entities.push({ ...house, id: 'foreign-private-item', typeId: 'equipment', parentId: 'building-19', name: 'Foreign item' });
  state.ledger.push({ id: 'foreign-money', entityId: 'foreign-private-item', kind: 'expense', fund: 'current', amount: 1, date: '2026-11-30', title: 'Foreign expense', workId: null, source: 'Test' });
  const payload = buildRecordExport(state, 'building-18', { ...options, scope: 'subtree' });
  const ids = new Set(payload.records.map(record => record.id));
  assert.ok(ids.has('roof-18')); assert.ok(!ids.has('building-19')); assert.ok(!ids.has('foreign-private-item')); assert.ok(!ids.has('foreign-money')); assert.ok(!ids.has('network-water'));
  assert.ok(collectExportEntityIds(state, 'city-1').has('foreign-private-item'));
});

test('arbitrary hierarchy depth and a malformed cycle terminate without recursion', () => {
  const state = fixture(), base = state.entities.find(entity => entity.id === 'building-18')!;
  for (let i = 0; i < 3000; i++) state.entities.push({ ...base, id: `deep-${i}`, typeId: 'equipment', name: `Level ${i}`, parentId: i === 0 ? 'building-18' : `deep-${i - 1}`, data: {} });
  assert.ok(collectExportEntityIds(state, 'building-18').has('deep-2999'));
  state.entities.push({ ...base, id: 'cycle-a', typeId: 'equipment', parentId: 'cycle-b' }, { ...base, id: 'cycle-b', typeId: 'equipment', parentId: 'cycle-a' });
  assert.deepEqual([...collectExportEntityIds(state, 'cycle-a')], ['cycle-a', 'cycle-b']);
  assert.equal(buildRecordExport(state, 'cycle-a', { ...options, scope: 'subtree' }).records.filter(record => record.kind === 'entity').length, 2);
});

test('work export includes only its linked files and expenses, without pulling another work', () => {
  const state = fixture();
  state.ledger.push({ id: 'work-payment', entityId: 'building-18', kind: 'expense', fund: 'current', amount: 10, date: '2026-11-30', title: 'Оплата', workId: 'work-lift-18', source: 'Test' });
  const payload = buildRecordExport(state, 'work-lift-18', { ...options, scope: 'subtree' });
  assert.deepEqual(payload.records.map(record => record.id).sort(), ['document-export', 'fin-4', 'work-lift-18', 'work-payment'].sort());
});

test('organization attribution and authority roots expose only known authorized references', () => {
  const state = fixture(), root = state.entities.find(entity => entity.id === 'building-18')!;
  Object.assign(root, { createdByOrganizationId: 'hidden-organization', createdBy: 'secret-principal', createdAt: exportedAt });
  root.data.providerOrganizationId = 'hidden-organization';
  const filtered = { ...state, entities: state.entities.filter(entity => entity.id === 'building-18') };
  const output = buildRecordExport(filtered, 'building-18', options).root;
  assert.equal(output.data.createdByOrganizationId, null); assert.equal(output.data.createdBy, undefined);
  assert.equal((output.data.data as Record<string, unknown>).providerOrganizationId, null);
  Object.assign(root, { createdByOrganizationId: 'assigned-organization' });
  const known = buildRecordExport(filtered, 'building-18', { ...options, organizationRefs: [{ id: 'assigned-organization', name: 'My organization' }] }).root;
  assert.equal(known.data.createdByOrganizationId, 'assigned-organization');
});

test('CSV encodes quotes, Unicode, multiline content and neutralises spreadsheet formulas', () => {
  const state = fixture(), root = state.entities.find(entity => entity.id === 'building-18')!;
  root.name = '=HYPERLINK("https://example.invalid")'; root.data.example = '\t+SUM(1,2)'; root.description = 'Строка 1\nСтрока "2"';
  const csv = recordExportCsv(buildRecordExport(state, root.id, options));
  assert.ok(csv.startsWith('\uFEFF')); assert.ok(csv.includes("'=HYPERLINK")); assert.ok(csv.includes("'\t+SUM(1,2)"));
  assert.ok(csv.includes('Строка 1\nСтрока ""2""')); assert.ok(csv.includes('"/data/example"'));
  assert.equal(csvCell('  @SUM(1)'), '"\'  @SUM(1)"'); assert.equal(csvCell(-2), '"-2"');
});

test('ambiguous IDs are rejected instead of selecting whichever record appears first', () => {
  const state = fixture(); state.documents[0].id = 'building-18';
  assert.throws(() => createExportRecordIndex(state, options), { code: 'CONFLICT' });
});

test('a restricted contractor remains absent while the assigned organization reference is retained', () => {
  const state = fixture(), user = member(['overview', 'works']);
  const filtered = filterWorkspace(state, user);
  const hidden = buildRecordExport(filtered, 'work-lift-18', { ...options, organizationRefs: organizationReferences(state, user) });
  assert.equal(hidden.root.data.contractorId, null);
  state.works.find(work => work.id === 'work-lift-18')!.contractorId = 'org-manager';
  const assigned = buildRecordExport(filterWorkspace(state, user), 'work-lift-18', { ...options, organizationRefs: organizationReferences(state, user) });
  assert.equal(assigned.root.data.contractorId, 'org-manager');
});

function executionFixture(): WorkspaceState {
  const state = fixture(), house = state.entities.find(entity => entity.id === 'building-18')!;
  const work = state.works.find(work => work.id === 'work-lift-18')!;
  state.documents.find(document => document.id === 'document-export')!.entityId = work.entityId;
  state.entities.push({ ...house, id: 'service-export', typeId: 'hop_service_plan', parentId: house.id, name: 'Обслуживание лифта', data: { serviceName: 'Обслуживание лифта', providerOrganizationId: 'org-manager', cost: 700 } });
  const input = { periodFrom: '2026-11-01', periodTo: '2026-11-30', performedAt: '2026-11-29', summary: 'Проверены узлы', result: 'Двери отрегулированы', quantity: 1, unit: 'осмотр', documentIds: ['document-export'] };
  const report: WorkReport = {
    ...input, id: 'execution-export', workId: 'work-lift-18', entityId: work.entityId, serviceId: 'service-export', status: 'accepted', version: 5,
    createdAt: exportedAt, updatedAt: exportedAt, createdBy: 'Исполнитель', createdByPrincipalId: 'private-author-principal', createdByOrganizationId: 'org-manager', submittedAt: exportedAt, acceptedAt: exportedAt,
    rounds: [{ number: 1, version: 2, submittedAt: exportedAt, submittedBy: 'Исполнитель', submittedByPrincipalId: 'private-author-principal', snapshot: { ...input, result: 'Первый вариант' }, decision: 'return', comment: 'Дополнить результат', reviewedAt: exportedAt, reviewedBy: 'Проверяющий', reviewedByPrincipalId: 'private-reviewer-principal', acceptanceDocumentId: null },
      { number: 2, version: 4, submittedAt: exportedAt, submittedBy: 'Исполнитель', submittedByPrincipalId: 'private-author-principal', snapshot: input, decision: 'accept', comment: 'Замечания закрыты', reviewedAt: exportedAt, reviewedBy: 'Проверяющий', reviewedByPrincipalId: 'private-reviewer-principal', acceptanceDocumentId: 'document-export' }],
    canEdit: false, canReview: false,
  };
  state.workReports = [report];
  work.serviceId = report.serviceId; work.status = 'completed'; work.acceptedReportId = report.id;
  const service: WorkPlanRecordSnapshot = { id: report.serviceId, typeId: 'hop_service_plan', name: 'Обслуживание лифта', version: 2, description: '', source: 'Договор', data: { serviceName: 'Название при начале', providerOrganizationId: 'org-manager', cost: 700 },
    fields: [{ key: 'serviceName', label: 'Услуга', type: 'text', section: 'utilities' }, { key: 'providerOrganizationId', label: 'Организация', type: 'text', section: 'utilities' }, { key: 'cost', label: 'Стоимость', type: 'number', section: 'finance' }] };
  work.planSnapshot = { capturedAt: exportedAt, workVersion: 1, title: work.title, description: work.description, dueDate: work.dueDate, plannedAmount: 700, contractorId: 'org-manager', service, contract: null, estimate: null, estimateLines: [] };
  state.ledger.push({ id: 'execution-expense', entityId: house.id, fund: 'current', kind: 'expense', amount: 100, date: '2026-11-30', title: 'Учтённый расход', workId: work.id, source: 'Документ', acceptedReportId: report.id, acceptedReportVersion: report.version });
  return state;
}

test('execution report exports revisions, evidence and acceptance without exposing principal IDs or UI permissions', () => {
  const state = executionFixture(), before = structuredClone(state);
  const output = buildRecordExport(state, 'execution-export', options).root;
  assert.equal(output.kind, 'workReport'); assert.equal(output.version, 5); assert.equal(output.data.status, 'accepted');
  const rounds = output.data.rounds as Array<{ number: number; version: number; snapshot: { result: string }; decision: string }>;
  assert.equal(rounds[0].snapshot.result, 'Первый вариант'); assert.equal(rounds[1].decision, 'accept'); assert.equal(rounds[1].version, 4);
  assert.ok(output.links.some(link => link.id === 'document-export' && link.relationship === 'evidence'));
  assert.ok(output.links.some(link => link.id === 'execution-expense' && link.relationship === 'accounting'));
  assert.ok(output.links.some(link => link.id === 'work-lift-18')); assert.ok(output.links.some(link => link.id === 'service-export'));
  const serialized = JSON.stringify(output);
  assert.ok(!serialized.includes('private-author-principal')); assert.ok(!serialized.includes('private-reviewer-principal')); assert.ok(!serialized.includes('canReview')); assert.ok(!serialized.includes('canEdit'));
  assert.deepEqual(state, before);
});

test('work and report subtrees include their execution documents and stamped expenses without unrelated files', () => {
  const state = executionFixture();
  state.documents.push({ ...state.documents.find(document => document.id === 'document-export')!, id: 'unused-work-document', title: 'Приложение без связи с отчётом' });
  const work = buildRecordExport(state, 'work-lift-18', { ...options, scope: 'subtree' });
  assert.ok(work.records.some(record => record.id === 'execution-export'));
  const report = buildRecordExport(state, 'execution-export', { ...options, scope: 'subtree' });
  assert.deepEqual(report.records.map(record => record.id).sort(), ['document-export', 'execution-expense', 'execution-export'].sort());
  assert.equal(report.records.find(record => record.id === 'execution-expense')!.data.acceptedReportVersion, 5);
  const service = buildRecordExport(state, 'service-export', options).root;
  assert.ok(service.links.some(link => link.id === 'work-lift-18')); assert.ok(service.links.some(link => link.id === 'execution-export'));
});

test('historical plan data stays distinct from the live card and finance redaction also covers snapshots', () => {
  const state = executionFixture(), work = state.works.find(work => work.id === 'work-lift-18')!;
  const complete = buildRecordExport(state, work.id, options).root.data.planSnapshot as { service: { data: Record<string, unknown> }; plannedAmount: number };
  assert.equal(complete.service.data.serviceName, 'Название при начале'); assert.equal(complete.service.data.cost, 700); assert.equal(complete.plannedAmount, 700);
  work.costsRestricted = true;
  const output = buildRecordExport(state, work.id, options).root;
  const hidden = output.data.planSnapshot as { service: { data: Record<string, unknown>; fields: Array<{ key: string }> }; plannedAmount?: number; costsRestricted: boolean };
  assert.equal(hidden.plannedAmount, undefined); assert.equal(hidden.service.data.cost, undefined); assert.equal(hidden.costsRestricted, true);
  assert.ok(!hidden.service.fields.some(field => field.key === 'cost'));
  assert.equal(output.data.actualAmount, undefined);
});

test('secondary projection removes hidden snapshot, organization and report document references', () => {
  const state = executionFixture();
  state.entities = state.entities.filter(entity => !['service-export', 'org-manager'].includes(entity.id));
  state.documents = state.documents.filter(document => document.id !== 'document-export');
  const report = buildRecordExport(state, 'execution-export', options).root;
  assert.equal(report.data.serviceId, null); assert.equal(report.data.createdByOrganizationId, null); assert.deepEqual(report.data.documentIds, []);
  const rounds = report.data.rounds as Array<{ snapshot: { documentIds: string[] }; acceptanceDocumentId: string | null }>;
  assert.ok(rounds.every(round => round.snapshot.documentIds.length === 0 && round.acceptanceDocumentId === null));
  const work = buildRecordExport(state, 'work-lift-18', options).root;
  assert.equal((work.data.planSnapshot as { service: unknown }).service, null);
  assert.ok(!JSON.stringify([report, work]).includes('document-export'));
});

test('orphaned or cross-object execution reports cannot enter the export index', () => {
  const state = executionFixture();
  state.workReports![0].entityId = 'building-19';
  assert.throws(() => buildRecordExport(state, 'execution-export', options), { code: 'NOT_FOUND' });
  assert.equal(buildRecordExport(state, 'work-lift-18', options).root.data.acceptedReportId, null);
  state.workReports![0].entityId = 'lift-18'; state.works = state.works.filter(work => work.id !== 'work-lift-18');
  assert.throws(() => buildRecordExport(state, 'execution-export', options), { code: 'NOT_FOUND' });
});

test('server-filtered execution exports honour section removal and revoked identity across current and frozen data', () => {
  const state = executionFixture(), service = state.entities.find(entity => entity.id === 'service-export')!;
  state.types.push({ id: service.typeId, label: 'Услуга', plural: 'Услуги', icon: 'wrench', color: '#224466', builtIn: false, version: 1,
    fields: state.works.find(work => work.id === 'work-lift-18')!.planSnapshot!.service!.fields });
  const limited = member(['overview', 'utilities', 'works']);
  const filtered = filterWorkspace(state, limited);
  const report = buildRecordExport(filtered, 'execution-export', { ...options, organizationRefs: organizationReferences(state, limited) }).root;
  assert.deepEqual(report.data.documentIds, []);
  assert.ok(!JSON.stringify(filtered).includes('private-author-principal'));
  assert.ok(!JSON.stringify(filtered).includes('private-reviewer-principal'));
  const work = buildRecordExport(filtered, 'work-lift-18', options).root;
  assert.equal((work.data.planSnapshot as { service: { data: { cost?: number } } }).service.data.cost, undefined);
  const noService = filterWorkspace(state, member(['overview', 'works', 'finance']));
  assert.deepEqual(noService.workReports, []);
  assert.throws(() => buildRecordExport(noService, 'execution-export', options), { code: 'NOT_FOUND' });
  assert.equal(buildRecordExport(noService, 'execution-expense', options).root.data.acceptedReportId, undefined);
  const revoked = filterWorkspace(state, { ...limited, membership: { ...limited.membership!, revokedAt: exportedAt } });
  assert.deepEqual(revoked.workReports, []); assert.deepEqual(revoked.works, []);
  assert.throws(() => buildRecordExport(revoked, 'execution-export', options), { code: 'NOT_FOUND' });
});

test('service and containing group subtrees include explicit execution records without expanding sibling assets or networks', () => {
  const state = executionFixture(), service = state.entities.find(entity => entity.id === 'service-export')!;
  state.entities.push({ ...service, id: 'service-folder', typeId: 'hop_record_group', name: 'Группа обслуживания', parentId: 'building-18' });
  service.parentId = 'service-folder';
  const work = state.works.find(work => work.id === 'work-lift-18')!, document = state.documents.find(document => document.id === 'document-export')!;
  state.works.push({ ...work, id: 'unrelated-sibling-work', serviceId: null }, { ...work, id: 'foreign-service-work', entityId: 'building-19' });
  state.documents.push({ ...document, id: 'unrelated-sibling-document', workId: 'unrelated-sibling-work' }, { ...document, id: 'mismatched-service-document', entityId: 'building-19' });
  state.ledger.push({ ...state.ledger.find(entry => entry.id === 'execution-expense')!, id: 'unrelated-sibling-expense', workId: 'unrelated-sibling-work' },
    { ...state.ledger.find(entry => entry.id === 'execution-expense')!, id: 'mismatched-service-expense', entityId: 'building-19' });
  state.workReports!.push({ ...state.workReports![0], id: 'foreign-service-report', entityId: 'building-19', workId: 'foreign-service-work' });
  state.relations.push({ id: 'service-network-reference', fromId: service.id, toId: 'network-water', type: 'supplies', label: 'Сеть', source: 'Испытание' });
  for (const rootId of [service.id, 'service-folder']) {
    const output = buildRecordExport(state, rootId, { ...options, scope: 'subtree' }), ids = new Set(output.records.map(record => record.id));
    for (const expected of ['service-export', work.id, 'execution-export', 'document-export', 'execution-expense']) assert.ok(ids.has(expected), expected);
    for (const excluded of [work.entityId, 'building-18', 'building-19', 'network-water', 'unrelated-sibling-work', 'unrelated-sibling-document', 'unrelated-sibling-expense', 'foreign-service-work', 'foreign-service-report', 'mismatched-service-document', 'mismatched-service-expense']) assert.ok(!ids.has(excluded), excluded);
  }
});

test('unknown and explicitly zero planned amounts remain distinct in direct and frozen exports', () => {
  const state = executionFixture(), work = state.works.find(work => work.id === 'work-lift-18')!;
  work.plannedAmount = null; work.planSnapshot!.plannedAmount = null;
  const unknown = buildRecordExport(state, work.id, options).root;
  assert.equal(unknown.data.plannedAmount, null); assert.equal((unknown.data.planSnapshot as { plannedAmount: number | null }).plannedAmount, null);
  work.plannedAmount = 0; work.planSnapshot!.plannedAmount = 0;
  const zero = buildRecordExport(state, work.id, options).root;
  assert.equal(zero.data.plannedAmount, 0); assert.equal((zero.data.planSnapshot as { plannedAmount: number | null }).plannedAmount, 0);
});

test('work responsibility exports preserve authorized participant references and deadlines without private notification state', () => {
  const state = fixture(), work = state.works.find(item => item.id === 'work-lift-18')!;
  const responsibility = { executorId: 'member-executor', executorLabel: 'Исполнитель', reviewerId: 'member-reviewer', reviewerLabel: 'Проверяющий', reviewerDeputyId: null, reviewerDeputyLabel: null, reviewDueDate: '2026-12-05', updatedAt: exportedAt, updatedBy: 'Руководитель', reason: 'Назначение ответственных', principalId: 'private-user-principal' };
  Object.assign(work, { responsibility });
  Object.assign(state, { workEvents: [{ id: 'private-notification', secret: 'private-notification-payload' }], inboxReceipts: [{ id: 'private-receipt', principalId: 'private-user-principal' }] });
  const payload = buildRecordExport(state, work.id, { ...options, scope: 'subtree' });
  const exported = payload.root.data.responsibility as Record<string, unknown>;
  assert.equal(exported.executorId, 'member-executor');
  assert.equal(exported.reviewerId, 'member-reviewer');
  assert.equal(exported.reviewDueDate, '2026-12-05');
  assert.equal(exported.principalId, undefined);
  const encoded = JSON.stringify(payload);
  assert.equal(encoded.includes('private-user-principal'), false);
  assert.equal(encoded.includes('private-notification'), false);
  assert.equal(encoded.includes('private-receipt'), false);
  assert.equal(recordExportCsv(payload).includes('private-user-principal'), false);
});
