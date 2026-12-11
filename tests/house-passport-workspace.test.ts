import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import type { AktauBuilding } from '../lib/aktau-types.ts';
import type { Entity, ObjectTypeDefinition, WorkspaceMeta, WorkspaceResponse } from '../lib/contracts.ts';
import { FEATURED_HOUSE_ID } from '../lib/aktau-evidence.ts';
import { houseOperationTypes, HOUSE_OPERATIONS_CATALOG_VERSION } from '../lib/house-operations-catalog.ts';
import { filterHouseRecordData, getHouseRecordParents, houseRecordBaseType, HouseRecordWorkspaceError, prepareHouseRecordWorkspace, submitHouseRecordMutation } from '../lib/house-passport-workspace.ts';
import { createAktauPassport } from '../lib/aktau-passports.ts';
import type { AktauPassportSelection } from '../lib/aktau-passport-catalog.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';

const meta: WorkspaceMeta = { canWrite: true, storage: 'cloud', signedIn: true, userLabel: 'Владелец', role: 'owner', isOwner: true, demonstration: true, workspaceId: 'workspace-test' };
const building: AktauBuilding = { id: FEATURED_HOUSE_ID, name: 'Дом', address: null, kind: 'residential', polygons: [], center: [0, 0], coordinates: [51.18, 43.65], bounds: [0, 0, 10, 10], height: 99, minHeight: 0, heightSource: 'assumed', levels: null, area: 100, sourceUrl: 'https://www.openstreetmap.org/way/123', sourceUpdatedAt: null };
const workspace = (): WorkspaceResponse => ({ state: createSeedState(), meta });
function withHouse(previous: WorkspaceResponse): WorkspaceResponse {
  const state = structuredClone(previous.state);
  state.revision += 1;
  state.entities.push({ ...state.entities[0], id: 'prepared-house', typeId: 'geo_building', name: 'Дом', parentId: 'city-1', data: { geo_source_id: building.id } });
  return { state, meta };
}
function withSchema(previous: WorkspaceResponse): WorkspaceResponse {
  const state = structuredClone(previous.state);
  state.revision += 1;
  state.types.push(...structuredClone(houseOperationTypes));
  return { state, meta };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
function requestPath(input: string | URL | Request) {
  const url = new URL(String(input), 'http://qala.test');
  assert.equal(url.searchParams.get('workspaceId'), meta.workspaceId);
  assert.equal(url.searchParams.getAll('workspaceId').length, 1);
  assert.ok(url.searchParams.getAll('membershipId').length <= 1);
  return url.pathname;
}
function body(options?: RequestInit) { return JSON.parse(String(options?.body)) as Record<string, unknown>; }

test('new featured record prepares its house and schema sequentially with each committed revision', async () => {
  const start = workspace(), prepared = withHouse(start), installed = withSchema(prepared);
  const committed: WorkspaceResponse[] = [], calls: string[] = [];
  const fetcher: typeof fetch = async (url, options) => {
    calls.push(requestPath(url));
    assert.equal(new Headers(options?.headers).get('X-Qala-Workspace'), meta.workspaceId);
    if (calls.length === 1) {
      assert.equal(requestPath(url), '/api/geo/dossier');
      assert.deepEqual(body(options), { dossierId: 'green-plaza-8', expectedRevision: start.state.revision });
      return json({ ...prepared, passportId: 'prepared-house' });
    }
    assert.equal(requestPath(url), '/api/house/schema');
    assert.deepEqual(body(options), { catalogVersion: HOUSE_OPERATIONS_CATALOG_VERSION, expectedRevision: prepared.state.revision });
    assert.deepEqual(committed, [prepared]);
    return json(installed);
  };
  const result = await prepareHouseRecordWorkspace({ workspace: start, building, typeId: 'hop_roof_asset', onCommitted: next => committed.push({ state: next.state, meta: next.meta }), fetcher });
  assert.equal(result.houseId, 'prepared-house');
  assert.deepEqual(result.workspace.state, installed.state);
  assert.deepEqual(calls, ['/api/geo/dossier', '/api/house/schema']);
  assert.deepEqual(committed, [prepared, installed]);
});

test('house mode uses the trusted geographic endpoint and needs no operational schema', async () => {
  const start = workspace(), prepared = withHouse(start), other = { ...building, id: 'overture:another-house' };
  prepared.state.entities.at(-1)!.data.geo_source_id = other.id;
  let calls = 0;
  const fetcher: typeof fetch = async (url, options) => {
    calls++; assert.equal(requestPath(url), '/api/geo/passports');
    assert.deepEqual(body(options), { featureId: other.id, expectedRevision: start.state.revision });
    return json({ ...prepared, passportId: 'prepared-house' });
  };
  const result = await prepareHouseRecordWorkspace({ workspace: start, building: other, typeId: 'geo_building', onCommitted() {}, fetcher });
  assert.equal(result.houseId, 'prepared-house'); assert.equal(calls, 1);
  assert.equal(result.workspace.state.entities.at(-1)!.data.height, undefined);
  assert.equal(result.workspace.state.entities.at(-1)!.data.area, undefined);
});

test('prepared house and complete schema require no writes, including a retry after partial success', async () => {
  const complete = withSchema(withHouse(workspace()));
  const result = await prepareHouseRecordWorkspace({ workspace: complete, building, typeId: 'hop_network_asset', onCommitted() { assert.fail('No commit expected'); }, fetcher: async () => { assert.fail('No request expected'); } });
  assert.equal(result.houseId, 'prepared-house'); assert.equal(result.workspace, complete);
});

test('a successful house preparation survives a later failure without recreating the house', async () => {
  const start = workspace(), prepared = withHouse(start), installed = withSchema(prepared);
  let current = start;
  const firstCalls: string[] = [];
  await assert.rejects(prepareHouseRecordWorkspace({ workspace: current, building, typeId: 'hop_roof_asset', onCommitted: next => { current = next; }, fetcher: async url => {
    firstCalls.push(requestPath(url));
    return requestPath(url) === '/api/geo/dossier' ? json({ ...prepared, passportId: 'prepared-house' }) : json({ error: 'Ошибка формы' }, 422);
  } }), error => error instanceof HouseRecordWorkspaceError && error.status === 422);
  assert.equal(current.state.revision, prepared.state.revision);
  const secondCalls: string[] = [];
  await prepareHouseRecordWorkspace({ workspace: current, building, typeId: 'hop_roof_asset', onCommitted: next => { current = next; }, fetcher: async (url, options) => {
    secondCalls.push(requestPath(url)); assert.equal(body(options).expectedRevision, prepared.state.revision); return json(installed);
  } });
  assert.deepEqual(firstCalls, ['/api/geo/dossier', '/api/house/schema']);
  assert.deepEqual(secondCalls, ['/api/house/schema']);
  assert.equal(current.state.revision, installed.state.revision);
});

test('a conflict refreshes once and never retries a write automatically', async () => {
  const start = withHouse(workspace()), latest = withSchema(start), calls: string[] = [], committed: number[] = [];
  await assert.rejects(prepareHouseRecordWorkspace({ workspace: start, building, typeId: 'hop_roof_asset', onCommitted: next => committed.push(next.state.revision), fetcher: async (url, options) => {
    calls.push(`${options?.method} ${requestPath(url)}`);
    return options?.method === 'GET' ? json(latest) : json({ error: 'Конфликт версии', code: 'CONFLICT' }, 409);
  } }), error => error instanceof HouseRecordWorkspaceError && error.status === 409 && error.refreshed);
  assert.deepEqual(calls, ['POST /api/house/schema', 'GET /api/workspace']);
  assert.deepEqual(committed, [latest.state.revision]);
});

test('member preparation is blocked before any request while member data edits use only the given mutation', async () => {
  const current = workspace(); current.meta = { ...meta, role: 'member', isOwner: false };
  await assert.rejects(prepareHouseRecordWorkspace({ workspace: current, building, typeId: 'hop_roof_asset', onCommitted() {}, fetcher: async () => { assert.fail('Member must not prepare records'); } }), error => error instanceof HouseRecordWorkspaceError && error.status === 403);
  const mutation = { action: 'entity.update' as const, id: 'roof', version: 8, patch: { data: { covering: 'Материал по акту', measuredArea: 0, condition: null } } };
  let commits = 0;
  await submitHouseRecordMutation(mutation, { workspace: current, onCommitted() { commits++; }, fetcher: async (url, options) => { assert.equal(requestPath(url), '/api/workspace'); assert.deepEqual(body(options), mutation); return json(current); } });
  assert.equal(commits, 1);
});

test('delegated creation under an existing parent submits one record without preparing a passport or installing a schema', async () => {
  const current = workspace();
  current.state.types.push(structuredClone(houseOperationTypes.find(type => type.id === 'hop_service_plan')!));
  current.meta = { ...meta, role: 'member', isOwner: false, createPermissions: { 'entrance-18-2': ['hop_service_plan'] } };
  const original = structuredClone(current), calls: string[] = [], committed: WorkspaceResponse[] = [];
  const mutation = { action: 'entity.create' as const, entity: {
    typeId: 'hop_service_plan', parentId: 'entrance-18-2', name: 'Уборка подъезда', description: '', address: '',
    status: 'active' as const, visibility: 'staff' as const, data: { serviceName: 'Уборка', frequency: 'Ежедневно' }, source: 'Договор обслуживания',
  } };
  const saved: WorkspaceResponse = { state: { ...current.state, revision: current.state.revision + 1, entities: [...current.state.entities, {
    ...mutation.entity, id: 'created-service', version: 1, updatedAt: '2026-11-30T12:00:00.000Z', verified: false,
  }] }, meta: current.meta };
  const fetcher: typeof fetch = async (url, options) => {
    calls.push(`${options?.method} ${requestPath(url)}`);
    assert.equal(requestPath(url), '/api/workspace');
    assert.equal(options?.method, 'POST');
    assert.equal(new Headers(options?.headers).get('X-Qala-Workspace'), meta.workspaceId);
    assert.deepEqual(body(options), mutation);
    return json(saved);
  };
  const prepared = await prepareHouseRecordWorkspace({ workspace: current, houseId: 'building-18', parentId: 'entrance-18-2', typeId: mutation.entity.typeId, onCommitted: next => committed.push(next), fetcher });
  assert.equal(prepared.houseId, 'building-18');
  assert.equal(prepared.workspace, current);
  assert.deepEqual(calls, []);
  assert.equal(committed.length, 0);
  assert.deepEqual(current, original);
  const result = await submitHouseRecordMutation(mutation, { workspace: prepared.workspace, onCommitted: next => committed.push(next), fetcher });
  assert.deepEqual(calls, ['POST /api/workspace']);
  assert.deepEqual(committed, [saved]);
  assert.equal(result.state.entities.at(-1)!.parentId, 'entrance-18-2');
  assert.equal(result.state.entities.at(-1)!.id, 'created-service');
});

test('a delegated form and its conflict refresh remain in their captured representation', async () => {
  const current = workspace(); current.meta = { ...meta, role: 'member', isOwner: false, membershipId: 'member-a' };
  const calls: string[] = [];
  await assert.rejects(submitHouseRecordMutation({ action: 'entity.update', id: 'building-18', version: 1, patch: { description: 'Из формы А' } }, {
    workspace: current, onCommitted: next => { assert.equal(next.meta.membershipId, 'member-a'); },
    fetcher: async (input, options) => {
      const url = new URL(String(input), 'http://qala.test');
      calls.push(`${options?.method} ${requestPath(input)}`);
      assert.equal(url.searchParams.get('membershipId'), 'member-a');
      assert.equal(new Headers(options?.headers).get('X-Qala-Membership-Id'), 'member-a');
      return options?.method === 'GET' ? json(current) : json({ code: 'CONFLICT', error: 'Версия изменилась' }, 409);
    },
  }), error => error instanceof HouseRecordWorkspaceError && error.refreshed);
  assert.deepEqual(calls, ['POST /api/workspace', 'GET /api/workspace']);
});

test('delegated preparation rejects foreign or unavailable parents, missing registered types and read-only workspaces before requests', async () => {
  const current = workspace();
  current.state.types.push(structuredClone(houseOperationTypes.find(type => type.id === 'hop_service_plan')!));
  current.meta = { ...meta, role: 'member', isOwner: false, createPermissions: {
    'building-18': ['hop_service_plan', 'hop_record_group'], 'building-19': ['hop_service_plan'], 'missing-parent': ['hop_service_plan'],
  } };
  const cases = [
    { label: 'a permitted parent outside the selected root', parentId: 'building-19', typeId: 'hop_service_plan' },
    { label: 'a visible descendant without creation rights', parentId: 'entrance-18-1', typeId: 'hop_service_plan' },
    { label: 'an unavailable parent even with stale capability metadata', parentId: 'missing-parent', typeId: 'hop_service_plan' },
    { label: 'a catalog type not installed in the workspace', parentId: 'building-18', typeId: 'hop_record_group' },
    { label: 'read-only mode despite existing capability metadata', parentId: 'building-18', typeId: 'hop_service_plan', readOnly: true },
  ];
  for (const scenario of cases) {
    const candidate = structuredClone(current);
    if (scenario.readOnly) candidate.meta.canWrite = false;
    await assert.rejects(prepareHouseRecordWorkspace({ workspace: candidate, houseId: 'building-18', parentId: scenario.parentId, typeId: scenario.typeId,
      onCommitted() { assert.fail('A rejected preparation must not commit'); }, fetcher: async () => { assert.fail('A rejected preparation must not request a schema or passport'); },
    }), error => error instanceof HouseRecordWorkspaceError && error.status === 403, scenario.label);
  }
});

test('delegated preparation supports a shop and a standalone facility as existing roots without requiring a house', async () => {
  const current = withSchema(workspace());
  current.state.entities = current.state.entities.filter(entity => ['business-market', 'facility-heat'].includes(entity.id)).map(entity => ({ ...entity, parentId: null }));
  current.meta = { ...meta, role: 'member', isOwner: false, createPermissions: {
    'business-market': ['hop_business_service'], 'facility-heat': ['hop_facility_asset'],
  } };
  const original = structuredClone(current);
  for (const [rootId, typeId] of [['business-market', 'hop_business_service'], ['facility-heat', 'hop_facility_asset']]) {
    const result = await prepareHouseRecordWorkspace({ workspace: current, houseId: rootId, typeId,
      onCommitted() { assert.fail('The existing object needs no preparation'); }, fetcher: async () => { assert.fail('No house or schema request expected'); },
    });
    assert.equal(result.houseId, rootId);
    assert.equal(result.workspace, current);
    assert.deepEqual(getHouseRecordParents(current.state, result.houseId, typeId).map(entity => entity.id), [rootId]);
  }
  assert.deepEqual(current, original);
});

test('estimate positions can use only estimates within the same house hierarchy', () => {
  const current = withHouse(workspace()), base = current.state.entities[0];
  const entities: Entity[] = [
    { ...base, id: 'own-section', parentId: 'prepared-house', typeId: 'entrance' },
    { ...base, id: 'own-estimate', parentId: 'own-section', typeId: 'hop_estimate' },
    { ...base, id: 'other-house', parentId: null, typeId: 'geo_building' },
    { ...base, id: 'other-estimate', parentId: 'other-house', typeId: 'hop_estimate' },
  ];
  current.state.entities.push(...entities);
  assert.deepEqual(getHouseRecordParents(current.state, 'prepared-house', 'hop_estimate_line').map(entity => entity.id), ['own-estimate']);
  assert.deepEqual(getHouseRecordParents(current.state, undefined, 'hop_estimate_line'), []);
});

test('canonical data filtering preserves explicit zero, false and null', () => {
  const definition: ObjectTypeDefinition = { ...houseOperationTypes[0], fields: [
    { key: 'zero', label: 'Ноль', type: 'number', section: 'technical' },
    { key: 'falseValue', label: 'Нет', type: 'boolean', section: 'technical' },
    { key: 'unknown', label: 'Не указано', type: 'text', section: 'technical' },
  ] };
  assert.deepEqual(filterHouseRecordData({ zero: 0, falseValue: false, unknown: null, invented: 999 }, definition), { zero: 0, falseValue: false, unknown: null });
});

test('the base house form stays compatible with the server passport schema and excludes imported metadata', () => {
  const state = createSeedState();
  const selection: AktauPassportSelection = { datasetId: 'test-release', sourceTitle: 'Test source', sourceUrl: 'https://docs.overturemaps.org/guides/buildings/', dataTimestamp: '2026-11-18T00:00:00Z', feature: { id: building.id, name: null, address: null, kind: building.kind, coordinates: building.coordinates, area: building.area, height: building.height, heightSource: building.heightSource, levels: null, sourceUrl: building.sourceUrl, sourceUpdatedAt: null } };
  const session: WorkspaceSession = { principalId: 'owner', ownerId: 'owner', workspaceId: 'ws_' + 'a'.repeat(32), isOwner: true, actor: 'Владелец', email: 'owner@example.test', membership: null };
  const result = createAktauPassport(state, { featureId: building.id, expectedRevision: state.revision }, selection, session);
  const definition = result.state.types.find(type => type.id === 'geo_building')!;
  for (const field of houseRecordBaseType.fields) assert.deepEqual(field, definition.fields.find(candidate => candidate.key === field.key));
  assert.ok(houseRecordBaseType.fields.every(field => !/^(geo_|public_)/.test(field.key)));
});
