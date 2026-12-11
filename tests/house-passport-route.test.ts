import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FEATURED_HOUSE_ID } from '../lib/aktau-evidence.ts';
import { formatAktauRoute, normalizeHousePassportLocation, parseAktauRoute, sameHousePassportLocation } from '../lib/house-passport-route.ts';

test('passport deep links round-trip the exact building, nested section, record and tab', () => {
  const route = { view: 'house' as const, featureId: 'overture:other-house-9', location: { nodeId: 'networks.water.pipes', recordId: 'entity-pipe_01', recordTab: 'documents' as const } };
  const hash = formatAktauRoute(route);
  assert.equal(hash, '#aktau/house?building=overture%3Aother-house-9&section=networks.water.pipes&record=entity-pipe_01&tab=documents');
  assert.deepEqual(parseAktauRoute(hash), route);
});

test('legacy city URLs and an empty entry preserve their navigation meaning', () => {
  assert.equal(parseAktauRoute('')?.view, 'city');
  assert.equal(parseAktauRoute('#aktau/city')?.featureId, null);
  assert.equal(parseAktauRoute('#aktau/house')?.featureId, FEATURED_HOUSE_ID);
  assert.equal(parseAktauRoute('#aktau/district')?.featureId, null);
  assert.equal(parseAktauRoute('#aktau/district?building='+encodeURIComponent(FEATURED_HOUSE_ID))?.featureId, FEATURED_HOUSE_ID);
  assert.equal(parseAktauRoute('#aktau/sources')?.view, 'sources');
  assert.equal(parseAktauRoute('#invite=secret-code'), null);
  assert.equal(parseAktauRoute('#unrelated-path'), null);
});

test('selected map buildings persist while record details stay inside the passport route', () => {
  const location = { nodeId: 'savings-account', recordId: 'account_1', recordTab: 'history' as const };
  const map = parseAktauRoute(formatAktauRoute({ view: 'city', featureId: 'overture:house-9', location }));
  assert.equal(map?.featureId, 'overture:house-9');
  assert.deepEqual(map?.location, normalizeHousePassportLocation());
  const sources = formatAktauRoute({ view: 'sources', featureId: 'overture:house-9', location });
  assert.equal(sources, '#aktau/sources');
});

test('invalid sections clear stale record selection and unknown tabs fall back safely', () => {
  const unknownSection = parseAktauRoute('#aktau/house?section=does.not.exist&record=entity_1&tab=documents');
  assert.deepEqual(unknownSection?.location, normalizeHousePassportLocation());
  const unknownTab = parseAktauRoute('#aktau/house?section=meters.water&record=meter_1&tab=admin');
  assert.equal(unknownTab?.location.nodeId, 'meters.water');
  assert.equal(unknownTab?.location.recordTab, 'properties');
  assert.equal(parseAktauRoute('#aktau/house?section=meters.water&tab=documents')?.location.recordTab, 'properties');
});

test('an explicit missing building is never replaced with the featured house', () => {
  assert.equal(parseAktauRoute('#aktau/house?building=missing-building')?.featureId, 'missing-building');
  for (const query of ['building=', 'building=%00', 'building=%3Cscript%3E', 'building=%E0%A4%A', 'building=first&building=second']) {
    const route = parseAktauRoute('#aktau/house?' + query);
    assert.equal(route?.view, 'city');
    assert.equal(route?.featureId, null);
  }
  assert.equal(parseAktauRoute('#aktau/house?' + 'a'.repeat(2048)), null);
});

test('address bars contain no user-provided names, notes or arbitrary extra query content', () => {
  const parsed = parseAktauRoute('#aktau/house?building=house-9&section=networks.water&name=Private%20name&token=secret&record=%3Cscript%3E');
  assert.ok(parsed);
  const formatted = formatAktauRoute(parsed);
  assert.equal(formatted, '#aktau/house?building=house-9&section=networks.water');
  assert.doesNotMatch(formatted, /Private|secret|script|token|name=/);
});

test('equivalent defaults do not create distinct section locations', () => {
  assert.equal(sameHousePassportLocation({ nodeId: 'passport' }, { nodeId: 'passport', recordId: null, recordTab: 'properties' }), true);
  assert.equal(sameHousePassportLocation({ nodeId: 'meters.water', recordId: 'a', recordTab: 'documents' }, { nodeId: 'meters.water', recordId: 'a', recordTab: 'works' }), false);
  assert.equal(sameHousePassportLocation({ nodeId: 'meters.water', recordId: 'a' }, { nodeId: 'meters.water', recordId: 'b' }), false);
});

test('city, district, passport and sources retain the selected shared workspace on reload', () => {
  const workspaceId = 'ws_' + 'a'.repeat(32);
  for (const view of ['city', 'district', 'house', 'sources'] as const) {
    const route = { view, featureId: 'house-22', workspaceId, location: { nodeId: 'networks.water', recordId: 'pipe-22', recordTab: 'documents' as const } };
    const parsed = parseAktauRoute(formatAktauRoute(route));
    assert.equal(parsed?.workspaceId, workspaceId);
    assert.equal(parsed?.view, view);
    assert.equal(parsed?.featureId, view === 'sources' ? null : 'house-22');
    assert.equal(parsed?.location.recordId, view === 'house' ? 'pipe-22' : null);
  }
});

test('invalid or duplicate workspace IDs cannot replace the selected shared workspace', () => {
  const workspaceId = 'ws_' + 'b'.repeat(32);
  for (const value of ['', 'not-a-workspace', 'ws_' + 'A'.repeat(32), workspaceId + '&workspace=' + workspaceId, '%00']) {
    assert.equal(parseAktauRoute('#aktau/house?building=house-22&workspace=' + value), null);
  }
  assert.equal(parseAktauRoute('#aktau/house?building=%00&workspace=' + workspaceId)?.workspaceId, workspaceId);
  assert.doesNotMatch(formatAktauRoute({ view: 'city', featureId: null, workspaceId: 'secret-token', location: normalizeHousePassportLocation() }), /secret|workspace/);
});
