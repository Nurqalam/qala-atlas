import test from 'node:test';
import assert from 'node:assert/strict';
import type { Entity, Mutation, WorkspaceState } from '../lib/contracts.ts';
import { createCaspianState, accountDefinitions } from '../lib/caspian-seed.ts';
import { createCaspian029Plan, caspian029Coverage } from '../lib/caspian-029.ts';
import { applyMutation } from '../lib/domain.ts';
import { authorizeMutation, filterWorkspace, permitted, workspacePermissions } from '../lib/workspace-policy.ts';
import { buildRootReport } from '../lib/organization-report.ts';
import { buildEngineeringReport } from '../lib/engineering-report.ts';
import { reportDatasetKind, trainingReportRecordIds } from '../lib/report-dataset.ts';
import { collectExportEntityIds } from '../lib/record-export.ts';
import { applyImport, previewImport } from '../lib/importer.ts';
import { projectSyntheticMap } from '../lib/caspian-map.ts';
import { validateWorkspaceStorage } from '../lib/workspace-storage-validation.ts';
import { readingHistory } from '../lib/operations.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';
import { planCaspian029Commands, planCaspian029R1Commands, upgradeCaspian029 } from '../scripts/caspian-029-upgrade.mjs';

const createdAt = '2026-12-08T08:00:00.000Z';
const now = '2026-12-09T08:00:00.000Z';
const ownerId = 'test-caspian-owner';
const workspaceId = 'ws_' + '0'.repeat(32);
const actor = 'Владелец учебного экземпляра';
const original = createCaspianState({ createdAt, principalId: ownerId });
const pinned = structuredClone(original);
const plan = createCaspian029Plan(createdAt);
const pending = planCaspian029Commands(original, createdAt);
const apply = (state: WorkspaceState, command: Mutation) => applyMutation(state, command, actor, now, { isOwner: true, organizationId: null });
const upgraded: WorkspaceState = (pending.commands as Mutation[]).reduce(apply, original);
const home = (state: WorkspaceState, id: string): Entity => state.entities.find(entity => entity.id === id)!;

test('C29 compatibility: register fields before geometry, preserve legacy IDs, relations and snapshots, repeat without writes', () => {
  assert.deepEqual(original, pinned);
  assert.equal(pending.status, 'READY');
  assert.equal(upgraded.revision, original.revision + pending.commands.length);
  assert.equal(upgraded.entities.length, original.entities.length + plan.creates.length);
  assert.equal(upgraded.relations.length, original.relations.length + plan.relations.length);
  assert.deepEqual(upgraded.relations.slice(0, original.relations.length), original.relations);
  assert.deepEqual(upgraded.documents, original.documents);
  assert.deepEqual(upgraded.works, original.works);
  assert.deepEqual(upgraded.dataReviews, original.dataReviews);
  assert.deepEqual(upgraded.audit.slice(0, original.audit.length), original.audit);
  assert.equal(planCaspian029Commands(upgraded, createdAt).status, 'NO_OP');
  assert.deepEqual(planCaspian029Commands(upgraded, createdAt).commands, []);
  assert.equal(validateWorkspaceStorage(upgraded), undefined);
  for (const old of original.entities) {
    const current = home(upgraded, old.id);
    const patch = plan.updates.find(entry => entry.legacy.id === old.id);
    assert.equal(current.version, old.version + (patch ? 1 : 0));
    assert.deepEqual(current.position, old.position);
    assert.equal(current.parentId, old.parentId);
    assert.equal(current.typeId, old.typeId);
    assert.equal(current.description, old.description);
    assert.deepEqual(current.data, { ...old.data, ...patch?.data });
  }
});

test('C29 conflict preserves current geometry, and unrelated passport edits survive', () => {
  const changedGeometry = structuredClone(original);
  const water = home(changedGeometry, 'CS28-NETWORK-WATER');
  water.data.length = 341;
  water.version += 1;
  const conflict = planCaspian029Commands(changedGeometry, createdAt);
  assert.equal(conflict.status, 'CONFLICT');
  assert.deepEqual(conflict.commands, []);
  assert.ok(conflict.conflicts.some(item => item.id === water.id && item.field === 'length'));
  assert.equal(water.data.length, 341);

  const unrelated = structuredClone(original);
  const shop = home(unrelated, 'CS28-SHOP');
  shop.description = 'Своя учебная заметка магазина, сохранённая пользователем';
  shop.version = 4;
  const commands = planCaspian029Commands(unrelated, createdAt).commands as Mutation[];
  const current = home(commands.reduce(apply, unrelated), shop.id);
  assert.equal(current.version, 5);
  assert.equal(current.description, shop.description);
  assert.equal(current.data.area, 1320);
});

test('C29 typed geometry agrees with topology, physical dimensions and projected scope', () => {
  const overlay = projectSyntheticMap(upgraded, () => true, now);
  const features = new Map(overlay.features.map(feature => [feature.entityId, feature]));
  assert.equal(overlay.features.length, caspian029Coverage(upgraded, now).geometry.length);
  const resources = new Set();
  for (const [id, feature] of features) {
    if ('resource' in feature && feature.resource) resources.add(feature.resource);
    if (feature.kind !== 'network' || !('path' in feature)) continue;
    assert.equal(feature.length, home(upgraded, id).data.length);
    assert.equal(feature.length, home(upgraded, id).data.schematicLength);
    const endpointIds = feature.endpointIds!;
    for (const [index, end] of [feature.path[0], feature.path.at(-1)!].entries()) {
      const node = features.get(endpointIds[index])!;
      assert.ok('point' in node && 'resource' in node);
      assert.deepEqual(node.point, end);
      assert.equal(node.resource, feature.resource);
      assert.equal(node.subtype, feature.subtype);
    }
  }
  assert.deepEqual(resources, new Set(['water', 'sewer', 'heating', 'electric', 'gas', 'ventilation', 'telecom']));
  const water = features.get('CS28-NETWORK-WATER')!;
  assert.ok('path' in water);
  assert.equal(water.length, 515);
  assert.equal(features.get('CS29-TRUNK-STORM')?.kind, 'network');
  const house4 = features.get('CS28-H4')!;
  assert.ok('roof' in house4);
  assert.equal(house4.height, 15);
  assert.equal(house4.levels, 5);
  assert.equal(house4.roof?.kind, 'gable');
  assert.equal(house4.roof.rise / ((house4.bounds[3] - house4.bounds[1]) / 2) * 100, home(upgraded, 'ROOF-H4-01').data.slope);
  assert.equal(home(upgraded, 'CS28-H4').data.apartments, 40);
  assert.equal(home(upgraded, 'CS28-H4').data.entrances, 2);
  assert.equal(overlay.features.filter(feature => feature.kind === 'lift').length, 6);
  assert.ok(overlay.features.every(feature => feature.kind !== 'lift' || !feature.entityId.startsWith('DOSSIER-')));
  assert.equal(features.get('CS28-SHOP')?.levels, 2);
  assert.equal(features.get('CS28-SHOP')?.floorArea, 1320);
  assert.equal(features.get('CS28-PLOT-SHOP')?.area, 3328);
  assert.equal(features.get('CS28-OFFICE')?.kind, 'office');
});

function member(key: string): WorkspaceSession {
  const account = accountDefinitions.find(definition => definition.key === key)!;
  const principalId = 'test-principal-' + key;
  return { principalId, ownerId, workspaceId, email: account.email, actor: account.label, isOwner: account.admin,
    membership: { id: 'test-member-' + key, principalId, workspaceId, email: account.email, organizationId: account.organizationId,
      role: account.role, entityIds: account.roots, modules: account.modules, validFrom: createdAt, validTo: null, revokedAt: null, version: 1, createdBy: ownerId } };
}

test('C29 own shop and office networks are usable without foreign path, node or relation metadata', () => {
  for (const [key, branch, hidden] of [
    ['shop', 'NET-SHOP-INLET', 'CS29-NET-OFFICE-ELECTRIC'],
    ['office', 'CS29-NET-OFFICE-ELECTRIC', 'NET-SHOP-INLET'],
  ]) {
    const session = member(key);
    const read = (id: string, section: Parameters<typeof permitted>[3]) => permitted(upgraded, session, id, section, 'read', now);
    const overlay = projectSyntheticMap(upgraded, read, now);
    const feature = overlay.features.find(item => item.entityId === branch)!;
    assert.ok(feature?.kind === 'network' && 'endpointIds' in feature);
    assert.ok(feature.endpointIds!.every(id => id.includes(key.toUpperCase())));
    const visible = JSON.stringify({ overlay, state: filterWorkspace(upgraded, session) });
    assert.equal(visible.includes(hidden), false);
    assert.equal(visible.includes('CS29-NODE-H1-WATER-ENTRY'), false);
    assert.equal(visible.includes('CS28-NETWORK-WATER'), false);
  }
});

test('C29 provisioning requires real owner authority and classification does not grant write privilege', () => {
  const command = pending.commands.find(command => command.action === 'entity.create') as Mutation;
  const session = member('ksk');
  assert.throws(() => authorizeMutation(original, session, command), { status: 403 });
  assert.throws(() => applyMutation(original, command, actor, now, { isOwner: false, organizationId: 'ORG-KSK' }), { code: 'VALIDATION' });
  const echo: Extract<Mutation, { action: 'entity.update' }> = {
    action: 'entity.update', id: 'CS28-H1', version: home(upgraded, 'CS28-H1').version,
    patch: { source: 'Уточнение собственной записи', data: { geo_dataset_kind: 'training' } },
  };
  assert.doesNotThrow(() => authorizeMutation(upgraded, session, echo));
  assert.throws(() => authorizeMutation(upgraded, session, {
    ...echo, patch: { data: { geo_dataset_kind: 'operational' } },
  }), { status: 403 });
  const field = (pending.commands as Mutation[]).find(command => command.action === 'type.field.add');
  assert.ok(field?.version !== undefined);
  assert.throws(() => apply(original, { ...field, version: field.version! + 1 }), { code: 'CONFLICT' });
});

const reportOptions = { workspaceId, from: '2026-12-01', to: '2027-01-31', generatedAt: now, rootId: 'CS28-H1', isOwner: true };
const defectIds = ['DEF-H1-LIFT', 'DEF-H1-ROOF', 'DEF-H2-YARD', 'DEF-H3-LIFT', 'DEF-H4-ACCESS'];

test('C29 R1 restores installed fixture classifications while retaining edits and rejecting structural conflicts before writes', () => {
  assert.equal(upgraded.entities.filter(entity => reportDatasetKind(entity) === 'operational').length, 0);
  const installed = structuredClone(upgraded);
  const ids = collectExportEntityIds(installed, reportOptions.rootId);
  const services = installed.entities.filter(entity => ids.has(entity.id) && entity.typeId === 'hop_service_plan');
  assert.equal(services.length, 41);
  for (const entity of [...services.slice(2), ...defectIds.map(id => home(installed, id))]) delete entity.data.geo_dataset_kind;
  const edited = home(installed, 'DEF-H1-ROOF');
  edited.description = 'Собственное уточнение протечки';
  edited.verified = true;
  edited.version++;
  const outsider = { ...home(installed, 'ORG-KSK'), id: 'external-organization', parentId: null, data: {}, name: 'Другая организация' };
  installed.entities.push(outsider);
  assert.equal(buildRootReport(installed, reportOptions).summary.services, 2);
  const pending = planCaspian029R1Commands(installed, createdAt);
  assert.equal(pending.status, 'READY');
  const repaired = (pending.commands as Mutation[]).reduce(apply, installed);
  assert.deepEqual(home(repaired, edited.id), { ...edited, data: { ...edited.data, geo_dataset_kind: 'training' }, version: edited.version + 1, updatedAt: now });
  assert.deepEqual(home(repaired, outsider.id), outsider);
  assert.equal(buildRootReport(repaired, reportOptions).summary.services, 41);
  const engineering = buildEngineeringReport(repaired, { ...reportOptions, rootIds: ['CS28-DISTRICT'] });
  const trainingDefects = engineering.groups.find(group => group.kind === 'training')!.records.filter(record => record.section === 'defects');
  for (const id of defectIds) assert.ok(trainingDefects.some(record => record.id === id), id);
  assert.equal(engineering.groups.some(group => group.kind === 'operational'), false);
  assert.deepEqual(planCaspian029R1Commands(repaired, createdAt), { status: 'NO_OP', commands: [], conflicts: [] });

  const altered = structuredClone(installed);
  home(altered, 'DEF-H2-YARD').parentId = 'CS28-H1';
  const conflict = planCaspian029R1Commands(altered, createdAt);
  assert.equal(conflict.status, 'CONFLICT');
  assert.deepEqual(conflict.commands, []);
  assert.equal(conflict.conflicts.some(item => item.id === 'DEF-H2-YARD'), true);
});

test('C29 R1 applies ordinary member creation, classifies child imports and prevents accidental cross-dataset moves', () => {
  const actor = member('ksk');
  const input: Extract<Mutation, { action: 'entity.create' }> = {
    action: 'entity.create', entity: { typeId: 'hop_service_plan', name: 'Осмотр креплений', parentId: 'CS28-H1', description: '', address: '', status: 'planned', visibility: 'staff', data: {}, source: 'План КСК' },
  };
  authorizeMutation(upgraded, actor, input);
  assert.throws(() => authorizeMutation(upgraded, actor, { ...input, entity: { ...input.entity, data: { geo_dataset_kind: 'operational' } } }), { status: 403 });
  const state = applyMutation(upgraded, input, actor.actor, now, { isOwner: false, organizationId: actor.membership!.organizationId });
  const created = state.entities.at(-1)!;
  assert.equal(created.data.geo_dataset_kind, 'training');
  assert.equal(buildRootReport(state, reportOptions).summary.services, 42);
  const ownReport = buildRootReport(filterWorkspace(state, actor), { ...reportOptions, isOwner: false, permissions: workspacePermissions(state, actor) });
  assert.equal(ownReport.summary.services, 42);
  const resident = member('resident');
  const limited = filterWorkspace(state, resident);
  const otherHouseOptions = { ...reportOptions, rootId: 'CS28-H2' };
  const limitedReport = buildRootReport(limited, { ...otherHouseOptions, isOwner: false, permissions: workspacePermissions(state, resident) });
  const visible = new Set(limited.entities.map(entity => entity.id));
  assert.ok(limitedReport.services.every(service => visible.has(service.id)));
  assert.throws(() => buildRootReport(limited, reportOptions), { code: 'NOT_FOUND' });

  const realHouse = { ...home(state, 'CS28-H1'), id: 'working-house', name: 'Эксплуатационный дом', data: {}, parentId: null };
  state.entities.push(realHouse);
  const move: Mutation = { action: 'entity.update', id: created.id, version: created.version, patch: { parentId: realHouse.id } };
  assert.throws(() => apply(state, move), { code: 'CONFLICT' });
  assert.equal(previewImport(state, JSON.stringify([{ id: created.id, parentId: realHouse.id }]), 'json').valid, false);

  const customType: Mutation = { action: 'type.create', definition: { id: 'locally-defined-asset', label: 'Локальный объект', plural: 'Локальные объекты', icon: 'box', color: '#123456', fields: [] } };
  const withCustomType = apply(state, customType);
  const csv = 'typeId;name;parentId;source\nlocally-defined-asset;Учебный объект;CS28-H1;Локальный реестр\nlocally-defined-asset;Рабочий объект;working-house;Локальный реестр\n';
  const imported = applyImport(withCustomType, csv, 'csv', withCustomType.revision, actor.actor, now).state;
  const [training, operational] = imported.entities.slice(-2);
  assert.equal(reportDatasetKind(training), 'training');
  assert.equal(operational.data.geo_dataset_kind, undefined);
  assert.equal(reportDatasetKind(operational), 'operational');
  assert.equal(home(filterWorkspace(imported, actor), training.id).data.geo_dataset_kind, 'training');
  assert.equal(filterWorkspace(imported, actor).entities.some(entity => entity.id === operational.id), false);
});

test('C29 R1 keeps mixed report records and linked document/reading evidence within their authorized datasets', () => {
  const realId = 'local-working-meter';
  const meter = home(upgraded, 'METER-H1-WATER');
  let state = { ...upgraded, entities: [...upgraded.entities, { ...meter, id: realId, name: 'Прибор рабочего учёта', data: { unit: 'м³' } }] };
  for (const [entityId, label] of [[meter.id, 'Учебный'], [realId, 'Рабочий']]) {
    state = apply(state, { action: 'document.add', document: { entityId, title: label + ' акт', category: 'Акт', filename: 'act.pdf', validUntil: null, visibility: 'staff', source: 'Акт осмотра', fileKey: null, mime: 'application/pdf', size: 0 } });
    state = apply(state, { action: 'work.create', work: { entityId, title: label + ' осмотр', description: '', status: 'planned', priority: 'normal', contractorId: null, dueDate: '2026-12-10', plannedAmount: null, actualAmount: 0, source: 'Акт осмотра' } });
    state = apply(state, { action: 'reading.create', reading: { meterId: entityId, date: '2026-12-18', value: 1000, source: 'Журнал прибора' } });
  }
  const [trainingDocument, workingDocument] = state.documents.slice(-2);
  const [trainingWork, workingWork] = state.works.slice(-2);
  const [trainingReading, workingReading] = state.readings!.slice(-2);
  workingDocument.linkedRecordIds = [meter.id];
  const owner = member('admin');
  const projection = filterWorkspace(state, owner);
  assert.ok(projection.documents.some(doc => doc.id === workingDocument.id && doc.linkedRecordIds?.includes(meter.id)));
  const training = buildRootReport(projection, reportOptions);
  const working = buildRootReport(projection, { ...reportOptions, rootId: realId });
  for (const [report, own, other] of [
    [training, [trainingDocument, trainingWork, trainingReading], [workingDocument, workingWork, workingReading]],
    [working, [workingDocument, workingWork, workingReading], [trainingDocument, trainingWork, trainingReading]],
  ] as const) {
    const ids = new Set([...report.documents, ...report.works, ...report.readings].map(record => record.id));
    assert.ok(own.every(record => ids.has(record.id)));
    assert.ok(other.every(record => !ids.has(record.id)));
  }
  const engineering = buildEngineeringReport(projection, { ...reportOptions, rootIds: [reportOptions.rootId] });
  assert.ok(engineering.groups.find(group => group.kind === 'operational')?.records.some(record => record.id === workingDocument.id));
  assert.ok(engineering.groups.find(group => group.kind === 'training')?.records.some(record => record.id === trainingDocument.id));
  const sectionProjection = { ...projection, entities: projection.entities.flatMap(entity => {
    if (entity.id === 'CS28-OFFICE') return [];
    if (entity.id !== meter.id) return [entity];
    const data = { ...entity.data };
    delete data.geo_dataset_kind;
    return [{ ...entity, data }];
  }) };
  const hiddenOverview = trainingReportRecordIds(state.entities, sectionProjection.entities);
  assert.deepEqual(hiddenOverview, [meter.id]);
  const sectionOptions = { ...reportOptions, trainingReportRecordIds: hiddenOverview };
  assert.ok(buildRootReport(sectionProjection, sectionOptions).documents.some(row => row.id === trainingDocument.id));
  const sectionReport = buildEngineeringReport(sectionProjection, { ...sectionOptions, rootIds: [reportOptions.rootId] });
  assert.ok(sectionReport.groups.find(group => group.kind === 'training')?.records.some(row => row.id === trainingDocument.id));
  const resident = member('resident');
  assert.throws(() => buildRootReport(filterWorkspace(state, resident), { ...reportOptions, rootId: realId, isOwner: false }), { code: 'NOT_FOUND' });
});

test('C29 gas meter uses the ordinary monotonic journal and stable owner-provisioned readings', () => {
  const journal = readingHistory(upgraded, 'CS29-METER-H1-GAS');
  assert.deepEqual(journal.map(row => [row.id, row.value, row.consumption]), [
    ['CS29-READING-H1-GAS-01', 40, null], ['CS29-READING-H1-GAS-02', 52.5, 12.5],
  ]);
  assert.equal(home(upgraded, 'CS29-METER-H1-GAS').data.unit, 'м³');
  const reading = (pending.commands as Mutation[]).find(command => command.action === 'reading.create')!;
  assert.throws(() => authorizeMutation(upgraded, member('ksk'), reading), { status: 403 });
  assert.throws(() => apply(upgraded, reading), { code: 'CONFLICT' });
});

test('C29 lost response keeps committed command and explicit retry resumes without duplicate revisions', async () => {
  let state = structuredClone(original);
  let cut = true;
  const preflightConnections: string[] = [];
  const client = {
    base: 'http://127.0.0.1:3451',
    async get(_person?: string, options?: { headers: { connection: string } }) {
      if (options) preflightConnections.push(options.headers.connection);
      return { state, meta: { isOwner: true, workspaceId } };
    },
    async mutate(command: Mutation) {
      state = apply(state, command);
      if (cut) { cut = false; throw new Error('Controlled interruption after commit'); }
      return { state };
    },
  };
  const partial = await upgradeCaspian029({ client, createdAt, workspaceId });
  assert.equal(partial.status, 'PARTIAL');
  assert.equal(partial.final.revision, original.revision + 1);
  const applied = await upgradeCaspian029({ client, createdAt, workspaceId });
  assert.equal(applied.status, 'PASS');
  assert.equal(applied.final.revision, upgraded.revision);
  const repeated = await upgradeCaspian029({ client, createdAt, workspaceId });
  assert.equal(repeated.status, 'NO_OP');
  assert.deepEqual(repeated.commands, []);
  assert.deepEqual(repeated.baseline, repeated.final);
  assert.deepEqual(preflightConnections, ['close', 'close', 'close']);
});

test('C29 every catalogue template has its own stored example; all 24 modules and accepted cases remain populated', () => {
  const coverage = caspian029Coverage(upgraded, now);
  assert.equal(coverage.templates.length, 74);
  assert.ok(coverage.templates.every(item => item.presence === 'PRESENT'));
  assert.equal(new Set(coverage.templates.map(item => item.recordId)).size, 74);
  assert.equal(coverage.templates.filter(item => item.addedIn029 && item.assetId).length, 16);
  assert.equal(coverage.modules.length, 24);
  assert.ok(coverage.modules.every(module => module.path.length > 0 && module.action.length > 0 && module.recordIds.length > 0));
  assert.equal(coverage.preservedCases.length, 12);
  assert.ok(coverage.preservedCases.every(item => item.present));
});
