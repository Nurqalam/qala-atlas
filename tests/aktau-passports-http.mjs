// Local preview only: dispatch headers create isolated QA identities, never a real user's workspace.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const base = process.env.QALA_TEST_BASE || 'http://127.0.0.1:4173';
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) throw new Error('This smoke test requires a loopback preview.');
const run = crypto.randomUUID();
const identity = suffix => ({
  'oai-authenticated-user-id': `qa-aktau-${suffix}-${run}`,
  'oai-authenticated-user-email': `qa-aktau-${suffix}@qala.test`,
});
const userA = identity('a'), userB = identity('b'), userC = identity('c');
const checks = [];
function check(name, verify) { verify(); checks.push({ name, result: 'PASS' }); console.log('PASS ' + name); }
async function request(path, user = userA, body, extraHeaders = {}) {
  const response = await fetch(base + path, {
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    headers: { ...user, ...(body === undefined ? {} : { 'Content-Type': 'application/json', Origin: base }), ...extraHeaders },
  });
  const content = await response.text();
  let result;
  try { result = JSON.parse(content); } catch { throw new Error(`${path}: ${response.status}: ${content.slice(0, 400)}`); }
  return { status: response.status, headers: response.headers, body: result };
}
const get = (user = userA) => request('/api/workspace', user);
const passport = (featureId, expectedRevision, user = userA, extraHeaders = {}) => request('/api/geo/passports', user, { featureId, expectedRevision }, extraHeaders);
const catalog = JSON.parse(await readFile(new URL('../public/data/aktau/passport-catalog.json', import.meta.url), 'utf8'));
const assumed = catalog.buildings.find(feature => feature.heightSource === 'assumed');
const height = catalog.buildings.find(feature => feature.heightSource === 'height');
const levels = catalog.buildings.find(feature => feature.heightSource === 'levels');
assert.ok(assumed && height && levels, 'The real catalog must provide all three provenance cases for this smoke test.');
const initial = await get();
check('isolated owner workspace loaded through the actual route', () => {
  assert.equal(initial.status, 200); assert.equal(initial.body.meta.isOwner, true);
  assert.notEqual(initial.body.meta.workspaceId, 'ws_84a116859727606038cdc5b8901a434f');
  assert.equal(initial.body.state.entities.some(entity => entity.data.geo_city_key === 'kz-aktau'), false);
});
const initialRevision = initial.body.state.revision;
const malformed = await request('/api/geo/passports', userA, { featureId: assumed.id, expectedRevision: initialRevision, coordinates: [0, 0], verified: true });
const unknown = await passport('overture:qa-absent-' + run, initialRevision);
const crossOrigin = await passport(assumed.id, initialRevision, userA, { Origin: 'https://other.test' });
check('untrusted fields, missing features and cross-origin writes are rejected', () => {
  assert.equal(malformed.status, 422); assert.equal(unknown.status, 404); assert.equal(crossOrigin.status, 403);
});
const afterRejected = await get();
check('rejected requests leave schema, entities and revision unchanged', () => assert.deepEqual(afterRejected.body.state, initial.body.state));

const competing = [assumed, height];
const concurrent = await Promise.all(competing.map(feature => passport(feature.id, initialRevision)));
check('concurrent first imports commit one complete ASSETS-to-D1 transaction', () => {
  assert.deepEqual(concurrent.map(result => result.status).sort(), [201, 409]);
  const success = concurrent.find(result => result.status === 201);
  assert.equal(success.body.existing, false); assert.ok(success.body.passportId);
  assert.equal(success.headers.get('cache-control'), 'no-store');
});
let current = await get();
check('CAS loser leaves no partial city, schema duplicates or second passport', () => {
  assert.equal(current.body.state.revision, initialRevision + 1);
  assert.equal(current.body.state.entities.length, initial.body.state.entities.length + 2);
  assert.equal(current.body.state.entities.filter(entity => entity.data.geo_city_key === 'kz-aktau').length, 1);
  assert.equal(current.body.state.entities.filter(entity => entity.data.geo_dataset_id === catalog.datasetId && entity.typeId === 'geo_building').length, 1);
  for (const definition of current.body.state.types) assert.equal(new Set(definition.fields.map(field => field.key)).size, definition.fields.length);
});
const loserIndex = concurrent.findIndex(result => result.status === 409);
const retry = await passport(competing[loserIndex].id, current.body.state.revision);
check('loser retry uses the committed city and creates only its own passport', () => {
  assert.equal(retry.status, 201);
  assert.equal(retry.body.state.entities.length, initial.body.state.entities.length + 3);
  assert.equal(retry.body.state.entities.filter(entity => entity.data.geo_city_key === 'kz-aktau').length, 1);
});
current = await get();
const replay = await passport(assumed.id, current.body.state.revision);
check('idempotent replay returns the same passport without an extra write', () => {
  assert.equal(replay.status, 200); assert.equal(replay.body.existing, true);
  assert.deepEqual(replay.body.state, current.body.state);
  assert.equal(replay.body.passportId, current.body.state.entities.find(entity => entity.data.geo_source_id === assumed.id).id);
});
const staleReplay = await passport(assumed.id, initialRevision);
check('stale revision remains a conflict even for an existing passport', () => assert.equal(staleReplay.status, 409));
const withLevels = await passport(levels.id, current.body.state.revision);
check('the actual catalog controls coordinates, area and explicit height provenance', () => {
  assert.equal(withLevels.status, 201);
  for (const feature of [assumed, height, levels]) {
    const entity = withLevels.body.state.entities.find(item => item.data.geo_source_id === feature.id);
    assert.ok(entity); assert.equal(entity.verified, false); assert.equal(entity.visibility, 'staff');
    assert.equal(entity.typeId, 'geo_building');
    assert.equal(withLevels.body.state.types.find(type => type.id === entity.typeId).label, 'Здание');
    assert.equal(entity.data.geo_dataset_id, catalog.datasetId);
    assert.equal(entity.data.geo_longitude, feature.coordinates[0]); assert.equal(entity.data.geo_latitude, feature.coordinates[1]);
    assert.equal(entity.data.geo_footprint_area, feature.area); assert.equal(entity.data.area, undefined);
    assert.equal(entity.data.geo_height, feature.heightSource === 'height' ? feature.height : null);
    assert.equal(entity.data.geo_levels, feature.levels); assert.equal(entity.data.floors, undefined);
    assert.equal(entity.data.geo_source_url, feature.sourceUrl); assert.equal(entity.position, undefined);
  }
  for (const field of ['works', 'tariffs', 'ledger', 'readings', 'documents', 'relations']) assert.deepEqual(withLevels.body.state[field], initial.body.state[field]);
});

const foreign = await passport(assumed.id, withLevels.body.state.revision, userB, { 'x-qala-workspace': initial.body.meta.workspaceId });
check('another account cannot write to the owner workspace', () => assert.equal(foreign.status, 403));
const city = withLevels.body.state.entities.find(entity => entity.data.geo_city_key === 'kz-aktau');
const invitation = await request('/api/access', userA, { action: 'invitation.create', invitation: {
  email: userB['oai-authenticated-user-email'], organizationId: null, role: 'operator', entityIds: [city.id], modules: ['overview', 'technical'], validTo: null,
} });
assert.equal(invitation.status, 200);
const acceptance = await request('/api/invitations/accept', userB, { token: invitation.body.token });
assert.equal(acceptance.status, 200);
const nonOwner = await passport(assumed.id, withLevels.body.state.revision, userB, { 'x-qala-workspace': initial.body.meta.workspaceId });
check('an authorized operator member still cannot create geographic passports', () => {
  assert.equal(nonOwner.status, 403); assert.equal(nonOwner.body.code, 'OWNER_REQUIRED');
});
const ownerAfterMember = await get();
check('membership rejection leaves the owner workspace untouched', () => assert.deepEqual(ownerAfterMember.body.state, withLevels.body.state));

const initialB = await get(userB);
const sameFeatureRace = await Promise.all([passport(assumed.id, initialB.body.state.revision, userB), passport(assumed.id, initialB.body.state.revision, userB)]);
const afterB = await get(userB);
check('same-feature concurrent requests create one passport in an independent workspace', () => {
  assert.deepEqual(sameFeatureRace.map(result => result.status).sort(), [201, 409]);
  const ownPassports = afterB.body.state.entities.filter(entity => entity.data.geo_source_id === assumed.id);
  assert.equal(ownPassports.length, 1); assert.notEqual(ownPassports[0].id, replay.body.passportId);
  assert.equal(afterB.body.state.entities.some(entity => entity.id === replay.body.passportId), false);
});

const initialC = await get(userC);
const incompatible = await request('/api/workspace', userC, { action: 'type.create', definition: {
  id: 'geo_building', label: 'Здание', plural: 'Здания города', icon: 'Building2', color: '#3b82f6',
  fields: [{ key: 'geo_source_id', label: 'Incompatible QA field', type: 'number', section: 'technical' }],
} });
assert.equal(incompatible.status, 200);
const badSchema = await passport(assumed.id, incompatible.body.state.revision, userC);
const afterC = await get(userC);
check('an incompatible registered field rejects with no partial D1 schema or city writes', () => {
  assert.equal(badSchema.status, 422); assert.equal(badSchema.body.code, 'GEO_SCHEMA');
  assert.deepEqual(afterC.body.state, incompatible.body.state);
  assert.equal(afterC.body.state.entities.length, initialC.body.state.entities.length);
});

const report = {
  suite: 'aktau-passports-actual-local-http-assets-d1', at: new Date().toISOString(),
  datasetId: catalog.datasetId, checks, passed: checks.length, failed: 0,
  environment: 'Loopback Sites preview, three fresh simulated dispatch identities; the UI workspace was not modified.',
};
await mkdir(new URL('../outputs/', import.meta.url), { recursive: true });
await writeFile(new URL('../outputs/aktau-passports-http-report.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ passed: report.passed, failed: report.failed, report: 'outputs/aktau-passports-http-report.json' }));
