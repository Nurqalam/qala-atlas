import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { aktauBuildingTitle, createAktauSearchIndex, normalizeAktauSearch, searchAktau } from '../lib/aktau-search.ts';
import type { AktauBuilding, AktauDataset } from '../lib/aktau-types.ts';

const dataset = JSON.parse(readFileSync(new URL('../public/data/aktau/city.json', import.meta.url), 'utf8')) as AktauDataset;
const index = createAktauSearchIndex(dataset);
const fixtureBuildings: AktauBuilding[] = [
  { id: 'industrial-9-house-17', name: '17', address: 'Промзона 9, 17' },
  { id: 'district-9-house-17', name: '17', address: '9 микрорайон, 17' },
  { id: 'house-89-1', name: '89/1', address: '17 микрорайон, 89/1' },
  { id: 'shygys-179', name: '179', address: 'Шыгыс, 179' },
  { id: 'house-19', name: '19', address: '17 микрорайон, 19' },
  { id: 'green-plaza-9-1', name: '9/1', address: '17 микрорайон, Green Plaza, 9/1' },
  { id: 'green-plaza-9', name: '9', address: '17 микрорайон, Green Plaza, 9' },
].map(item => ({ ...dataset.buildings[0], ...item, sourceUrl: 'https://example.test/buildings/' + item.id }));
const fixtureIndex = createAktauSearchIndex({ ...dataset, labels: [], buildings: fixtureBuildings });

test('microdistrict spelling and punctuation normalize without losing Kazakh letters', () => {
  assert.equal(normalizeAktauSearch('14-й микрорайон'), '14');
  assert.equal(normalizeAktauSearch('мкр. 14'), '14');
  assert.equal(normalizeAktauSearch('Ақтау / Актау'), 'ақтау актау');
});

test('actual Aktau search prioritizes a microdistrict and does not match short numbers inside GERS IDs', () => {
  const results = searchAktau(index, '14 микрорайон');
  assert.equal(results[0].type, 'place');
  assert.equal(normalizeAktauSearch(results[0].item.name || ''), '14');
  assert.ok(results.every(result => result.search.includes('14')));
});

test('actual named footprint is discoverable by name and its original OSM identifier', () => {
  const result = searchAktau(index, 'мечеть Бекет')[0];
  assert.equal(result.type, 'building');
  if (result.type !== 'building') return;
  assert.match(result.item.name || '', /мечеть/);
  assert.equal(searchAktau(index, '327534093')[0].item.id, result.item.id);
  assert.equal(searchAktau(index, result.item.id)[0].item.id, result.item.id);
});

test('empty, unmatched and capped searches remain predictable for the whole city', () => {
  assert.ok(searchAktau(index, '').every(result => result.type === 'place'));
  assert.deepEqual(searchAktau(index, 'Несуществующее здание 9876543210'), []);
  assert.ok(searchAktau(index, '1', 7).length <= 7);
});

test('numeric building names use their address while proper names and fallbacks remain intact', () => {
  for (const building of fixtureBuildings) assert.equal(aktauBuildingTitle(building), building.address);
  const building = fixtureBuildings.find(item => item.id === 'green-plaza-9')!;
  assert.equal(aktauBuildingTitle({ ...building, name: 'Школа Tanym' }), 'Школа Tanym');
  assert.equal(aktauBuildingTitle({ ...building, address: null }), '9');
  assert.equal(aktauBuildingTitle({ ...building, name: null, address: null }), 'Здание без названия');
});

test('whole district and house numbers rank ahead of substring and slash-number matches', () => {
  const results = searchAktau(fixtureIndex, '17 микрорайон 9');
  assert.equal(results[0].item.id, 'green-plaza-9');
  assert.equal(results[1].item.id, 'green-plaza-9-1');
  assert.ok(results.some(result => result.item.id === 'house-89-1'));
  assert.ok(results.some(result => result.item.id === 'shygys-179'));
  assert.equal(searchAktau(fixtureIndex, '17 микрорайон 9', 1)[0].item.id, 'green-plaza-9');
});

test('slash house numbers remain searchable with and without a district', () => {
  for (const query of ['9/1', '17 микрорайон 9/1']) {
    assert.equal(searchAktau(fixtureIndex, query)[0].item.id, 'green-plaza-9-1');
  }
  for (const query of ['89/1', '17 микрорайон 89/1']) {
    assert.equal(searchAktau(fixtureIndex, query)[0].item.id, 'house-89-1');
  }
});
