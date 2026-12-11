import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../lib/api-error.ts';
import { createSeedState } from '../lib/seed.ts';
import { createAktauPassport, validateAktauPassportInput, AKTAU_CITY_KEY, AKTAU_BUILDING_TYPE } from '../lib/aktau-passports.ts';
import { aktauCatalogShard, loadAktauPassportFeature, type AktauPassportSelection, type AktauAssetFetcher } from '../lib/aktau-passport-catalog.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';
import type { FieldDefinition, WorkspaceState } from '../lib/contracts.ts';

const NOW = '2026-11-26T20:00:00.000Z';
const FEATURE = 'overture:3cd44fd9-31ab-4aa7-b889-c0b16bb21d16';
const owner: WorkspaceSession = {
  principalId: 'owner', ownerId: 'owner', workspaceId: 'ws_' + 'a'.repeat(32),
  isOwner: true, actor: 'Владелец', email: 'owner@example.test', membership: null,
};

function selection(patch: Partial<AktauPassportSelection['feature']> = {}): AktauPassportSelection {
  return {
    datasetId: 'test-aktau-release', sourceTitle: 'Test Overture source', sourceUrl: 'https://docs.overturemaps.org/guides/buildings/', dataTimestamp: '2026-11-18T00:00:00Z',
    feature: {
      id: FEATURE, name: null, address: 'Актау, тестовый адрес', kind: 'residential', coordinates: [51.18, 43.65],
      area: 504.27, height: 9, heightSource: 'assumed', levels: null,
      sourceUrl: 'https://www.openstreetmap.org/way/1234567', sourceUpdatedAt: null, ...patch,
    },
  };
}

function create(state = createSeedState(), feature = selection()) {
  return createAktauPassport(state, { featureId: feature.feature.id, expectedRevision: state.revision }, feature, owner, NOW);
}

function apiError(status: number, code?: string) {
  return (error: unknown) => error instanceof ApiError && error.status === status && (!code || error.code === code);
}

function neutralType(state: WorkspaceState, fields: FieldDefinition[] = []) {
  const type = { id: AKTAU_BUILDING_TYPE, label: 'Здание', plural: 'Здания города', icon: 'Building2', color: '#3b82f6', fields, builtIn: false, version: 1 };
  state.types.push(type);
  return type;
}

test('only the feature identifier and a safe revision are accepted from the browser', () => {
  const valid = { featureId: FEATURE, expectedRevision: 1 };
  assert.deepEqual(validateAktauPassportInput(valid), valid);
  for (const candidate of [null, [], {}, { ...valid, height: 99 }, { ...valid, coordinates: [1, 1] }, { ...valid, sourceUrl: 'https://attacker.test/' },
    { ...valid, featureId: '' }, { ...valid, featureId: 'https://attacker.test/?x=1' }, { ...valid, featureId: 'a'.repeat(161) },
    { ...valid, expectedRevision: '1' }, { ...valid, expectedRevision: -1 }, { ...valid, expectedRevision: 1.5 }, { ...valid, expectedRevision: Infinity },
    JSON.parse('{"featureId":"x","expectedRevision":1,"__proto__":{"polluted":true}}')]) {
    assert.throws(() => validateAktauPassportInput(candidate), apiError(422, 'GEO_INPUT'));
  }
});

test('membership and stale revisions cannot prepare any schema or passport changes', () => {
  const state = createSeedState();
  const before = JSON.stringify(state);
  assert.throws(() => createAktauPassport(state, { featureId: FEATURE, expectedRevision: state.revision }, selection(), { ...owner, isOwner: false }, NOW), apiError(403, 'OWNER_REQUIRED'));
  assert.throws(() => createAktauPassport(state, { featureId: FEATURE, expectedRevision: state.revision - 1 }, selection(), owner, NOW), apiError(409, 'CONFLICT'));
  assert.equal(JSON.stringify(state), before);
});

test('a different trusted catalog feature cannot satisfy the requested identifier', () => {
  const state = createSeedState();
  assert.throws(() => createAktauPassport(state, { featureId: 'overture:another', expectedRevision: state.revision }, selection(), owner, NOW), apiError(404, 'GEO_FEATURE_NOT_FOUND'));
});

test('first real passport creates an independent staff-only city and preserves all training records', () => {
  const state = createSeedState();
  const trainingCity = state.entities.find(entity => entity.id === 'city-1')!;
  trainingCity.name = 'Актау'; // A name match is not a geographic identity.
  const before = structuredClone(state);
  const result = create(state);
  assert.equal(result.existing, false);
  assert.equal(result.state.revision, state.revision + 1);
  assert.deepEqual(state, before);
  const passport = result.state.entities.find(entity => entity.id === result.passportId)!;
  const city = result.state.entities.find(entity => entity.id === passport.parentId)!;
  assert.equal(city.name, 'Актау'); assert.notEqual(city.id, trainingCity.id);
  assert.equal(city.parentId, null); assert.equal(city.data.geo_city_key, AKTAU_CITY_KEY);
  assert.equal(city.visibility, 'staff'); assert.equal(city.verified, false);
  assert.equal(passport.visibility, 'staff'); assert.equal(passport.verified, false);
  assert.equal(passport.updatedAt, NOW); assert.equal(passport.status, 'attention');
  assert.equal(passport.data.geo_source_id, FEATURE);
  assert.equal(passport.data.geo_dataset_id, selection().datasetId);
  assert.equal(passport.data.geo_longitude, 51.18); assert.equal(passport.data.geo_latitude, 43.65);
  assert.equal(passport.data.geo_footprint_area, 504.27);
  assert.equal(passport.data.area, undefined); assert.equal(passport.data.livingArea, undefined);
  assert.equal(passport.data.geo_height, null); assert.equal(passport.position, undefined);
  assert.equal(passport.data.ownerNote, undefined); assert.equal(passport.data.year, undefined);
  for (const key of ['works', 'tariffs', 'ledger', 'readings', 'documents', 'relations'] as const) assert.deepEqual(result.state[key], before[key]);
  for (const entity of before.entities) assert.deepEqual(result.state.entities.find(item => item.id === entity.id), entity);
  assert.equal(passport.typeId, AKTAU_BUILDING_TYPE);
  assert.deepEqual(result.state.types.find(item => item.id === 'building'), before.types.find(item => item.id === 'building'));
  const type = result.state.types.find(item => item.id === AKTAU_BUILDING_TYPE)!;
  for (const key of Object.keys(passport.data)) assert.ok(type.fields.some(item => item.key === key), key);
  assert.equal(result.state.audit.at(-1)!.action, 'geo.passport.create');
  assert.equal(result.state.audit.at(-1)!.entityId, passport.id);
});

test('mosque and unknown footprints receive a neutral building type without residential assumptions', () => {
  for (const kind of ['mosque', 'unknown']) {
    const result = create(createSeedState(), selection({ kind }));
    const passport = result.state.entities.find(entity => entity.id === result.passportId)!;
    const type = result.state.types.find(item => item.id === passport.typeId)!;
    assert.equal(type.id, 'geo_building'); assert.equal(type.label, 'Здание');
    assert.equal(type.plural, 'Здания города'); assert.equal(type.icon, 'Building2');
    assert.equal(passport.data.geo_kind, kind);
    for (const key of ['year', 'commissioned', 'floors', 'area', 'walls', 'roof']) assert.ok(type.fields.some(field => field.key === key), key);
    for (const key of ['apartments', 'entrances', 'livingArea']) assert.equal(type.fields.some(field => field.key === key), false, key);
    assert.equal(result.state.audit.some(entry => entry.action === 'type.create'), true);
  }
});

test('height provenance prevents inferred dimensions being presented as technical measurements', () => {
  for (const heightSource of ['height', 'levels', 'assumed'] as const) {
    const result = create(createSeedState(), selection({ heightSource, height: 27, levels: heightSource === 'assumed' ? null : 9 }));
    const passport = result.state.entities.find(entity => entity.id === result.passportId)!;
    assert.equal(passport.data.geo_height_source, heightSource);
    assert.equal(passport.data.geo_height, heightSource === 'height' ? 27 : null);
    assert.equal(passport.data.geo_levels, heightSource === 'assumed' ? null : 9);
    assert.equal(passport.data.floors, undefined);
    assert.equal(passport.data.height, undefined);
  }
});

test('matching stable source identity returns the existing passport without a write or audit entry', () => {
  const first = create();
  const before = JSON.stringify(first.state);
  const again = create(first.state);
  assert.equal(again.existing, true); assert.equal(again.passportId, first.passportId);
  assert.equal(again.state, first.state); assert.equal(JSON.stringify(again.state), before);
  assert.throws(() => createAktauPassport(first.state, { featureId: FEATURE, expectedRevision: first.state.revision - 1 }, selection(), owner, NOW), apiError(409, 'CONFLICT'));
});

test('an earlier geographic passport with the legacy building type is returned without automatic migration', () => {
  const first = create();
  const passport = first.state.entities.find(entity => entity.id === first.passportId)!;
  const geographicFields = first.state.types.find(type => type.id === AKTAU_BUILDING_TYPE)!.fields.filter(field => field.key.startsWith('geo_'));
  first.state.types = first.state.types.filter(type => type.id !== AKTAU_BUILDING_TYPE);
  first.state.types.find(type => type.id === 'building')!.fields.push(...geographicFields);
  passport.typeId = 'building';
  const before = JSON.stringify(first.state);
  const again = create(first.state);
  assert.equal(again.existing, true); assert.equal(again.passportId, first.passportId);
  assert.equal(JSON.stringify(again.state), before);
  assert.equal(again.state.types.some(type => type.id === AKTAU_BUILDING_TYPE), false);
  assert.equal(passport.typeId, 'building');
});

test('a newer release with the same GERS preserves the original source and user-filled technical data', () => {
  const first = create();
  const passport = first.state.entities.find(entity => entity.id === first.passportId)!;
  passport.data.area = 6500;
  passport.data.ownerNote = 'Сведения внесены оператором по отдельному документу.';
  passport.name = 'Заполненный эксплуатационный паспорт';
  const before = JSON.stringify(first.state);
  const newerRelease = {
    ...selection({ height: 100, heightSource: 'height', name: 'Новое картографическое имя' }),
    datasetId: 'test-aktau-next-release', dataTimestamp: '2027-01-20',
  };
  const result = create(first.state, newerRelease);
  assert.equal(result.existing, true); assert.equal(result.passportId, first.passportId);
  assert.equal(result.state, first.state); assert.equal(JSON.stringify(result.state), before);
  assert.equal(passport.data.geo_dataset_id, selection().datasetId);
  assert.equal(passport.data.geo_data_timestamp, selection().dataTimestamp);
  assert.equal(passport.data.geo_height, null);
  assert.equal(result.state.entities.filter(entity => entity.data.geo_source_id === FEATURE).length, 1);
});

test('a second catalog object reuses the real city and increments the revision only once', () => {
  const first = create();
  const second = create(first.state, selection({ id: 'overture:second-feature' }));
  assert.equal(second.state.entities.length, first.state.entities.length + 1);
  assert.equal(second.state.entities.filter(entity => entity.data.geo_city_key === AKTAU_CITY_KEY).length, 1);
  assert.equal(second.state.revision, first.state.revision + 1);
  assert.deepEqual(second.state.types, first.state.types);
});

test('ambiguous geographic identities and a passport reparented to the training city fail safely', () => {
  for (const scenario of ['duplicate', 'reparented', 'archived-city'] as const) {
    const first = create();
    const state = structuredClone(first.state);
    const passport = state.entities.find(entity => entity.id === first.passportId)!;
    if (scenario === 'duplicate') state.entities.push({ ...passport, id: 'duplicate-geographic-passport' });
    if (scenario === 'reparented') passport.parentId = 'city-1';
    if (scenario === 'archived-city') state.entities.find(entity => entity.id === passport.parentId)!.status = 'archived';
    const before = JSON.stringify(state);
    assert.throws(() => create(state), apiError(409));
    assert.equal(JSON.stringify(state), before);
  }
});

test('existing geographic fields with incompatible type, scope, unit, required flag or options reject atomically', () => {
  const incompatible: FieldDefinition[] = [
    { key: 'geo_footprint_area', label: 'Wrong type', type: 'text', section: 'technical', unit: 'м²' },
    { key: 'geo_footprint_area', label: 'Wrong unit', type: 'number', section: 'technical', unit: 'га' },
    { key: 'geo_source_id', label: 'Wrong scope', type: 'text', section: 'finance' },
    { key: 'geo_source_id', label: 'Required', type: 'text', section: 'overview', required: true },
    { key: 'geo_height_source', label: 'Wrong options', type: 'select', section: 'technical', options: ['measured', 'estimated'] },
  ];
  for (const field of incompatible) {
    const state = createSeedState(); neutralType(state, [field]);
    const before = JSON.stringify(state);
    assert.throws(() => create(state), apiError(422, 'GEO_SCHEMA'));
    assert.equal(JSON.stringify(state), before);
  }
});

test('a full type and unrelated required fields cannot leave partial schemas or a real city behind', () => {
  const full = createSeedState();
  const building = neutralType(full);
  while (building.fields.length < 80) building.fields.push({ key: 'custom' + building.fields.length, label: 'Custom', type: 'text', section: 'overview' });
  const fullBefore = JSON.stringify(full);
  assert.throws(() => create(full), apiError(422, 'GEO_SCHEMA'));
  assert.equal(JSON.stringify(full), fullBefore);
  const required = createSeedState();
  neutralType(required, [{ key: 'permit', label: 'Разрешение', type: 'text', section: 'technical', required: true }]);
  const requiredBefore = JSON.stringify(required);
  assert.throws(() => create(required), /Разрешение/);
  assert.equal(JSON.stringify(required), requiredBefore);
});

function assetFixture(feature = selection()): { assets: AktauAssetFetcher; requests: Request[] } {
  const requests: Request[] = [];
  const { feature: building, ...header } = feature;
  return {
    requests,
    assets: { async fetch(request) { requests.push(request); return Response.json({ ...header, buildings: [building] }); } },
  };
}

test('server lookup fetches only a fixed small shard and reuses its bounded cache', async () => {
  const { assets, requests } = assetFixture();
  const result = await loadAktauPassportFeature(assets, FEATURE);
  assert.deepEqual(result, selection());
  assert.equal(requests.length, 1);
  assert.equal(new URL(requests[0].url).origin, 'http://localhost');
  assert.equal(new URL(requests[0].url).pathname, `/data/aktau/passport-catalog/${aktauCatalogShard(FEATURE)}.json`);
  assert.match(aktauCatalogShard(FEATURE), /^[0-3][0-9a-f]$/);
  assert.deepEqual(await loadAktauPassportFeature(assets, FEATURE), selection());
  assert.equal(requests.length, 1);
});

test('the catalog cannot resolve an identifier that is absent even when its shard exists', async () => {
  const source = selection();
  const header = { datasetId: source.datasetId, sourceTitle: source.sourceTitle, sourceUrl: source.sourceUrl, dataTimestamp: source.dataTimestamp };
  const assets: AktauAssetFetcher = { async fetch() { return Response.json({ ...header, buildings: [] }); } };
  await assert.rejects(loadAktauPassportFeature(assets, FEATURE), apiError(404, 'GEO_FEATURE_NOT_FOUND'));
  await assert.rejects(loadAktauPassportFeature(undefined, FEATURE), apiError(503, 'GEO_CATALOG_UNAVAILABLE'));
});

test('corrupt catalog data, oversized responses, unsafe sources and duplicate IDs fail closed', async () => {
  const { feature, ...header } = selection();
  const invalidBodies: unknown[] = [
    { ...header, buildings: [{ ...feature, coordinates: [181, 43] }] },
    { ...header, buildings: [{ ...feature, heightSource: 'measured' }] },
    { ...header, buildings: [{ ...feature, heightSource: 'levels', levels: null }] },
    { ...header, buildings: [{ ...feature, sourceUrl: 'javascript:alert(1)' }] },
    { ...header, buildings: [{ ...feature, area: -1 }] },
    { ...header, buildings: [feature, feature] },
    { ...header, buildings: [], padding: 'x'.repeat(512_001) },
    { ...header, buildings: null },
  ];
  for (const body of invalidBodies) {
    const assets: AktauAssetFetcher = { async fetch() { return Response.json(body); } };
    await assert.rejects(loadAktauPassportFeature(assets, FEATURE), apiError(503, 'GEO_CATALOG_INVALID'));
  }
  const assets: AktauAssetFetcher = { async fetch() { return new Response('missing', { status: 404 }); } };
  await assert.rejects(loadAktauPassportFeature(assets, FEATURE), apiError(503, 'GEO_CATALOG_INVALID'));
});

test('a failed asset request is not retained as a permanently broken cached promise', async () => {
  const { feature, ...header } = selection(); let calls = 0;
  const assets: AktauAssetFetcher = { async fetch() {
    if (++calls === 1) throw new Error('Temporary asset failure');
    return Response.json({ ...header, buildings: [feature] });
  } };
  await assert.rejects(loadAktauPassportFeature(assets, FEATURE), apiError(503, 'GEO_CATALOG_UNAVAILABLE'));
  assert.deepEqual(await loadAktauPassportFeature(assets, FEATURE), selection());
  assert.equal(calls, 2);
});
