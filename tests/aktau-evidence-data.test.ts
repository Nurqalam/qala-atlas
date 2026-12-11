import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  aktauDossierFeatures, FEATURED_HOUSE_ID, localPosition, safeEvidenceUrl, validateEvidenceReferences,
  type AktauCityGuide, type AktauPlaces,
} from '../lib/aktau-evidence.ts';
import { loadAktauDossier, validateAktauDossier } from '../lib/aktau-evidence-passport.ts';
import { loadAktauPassportFeature } from '../lib/aktau-passport-catalog.ts';
import type { AktauDataset } from '../lib/aktau-types.ts';

function readJson<T>(name: string): T {
  return JSON.parse(readFileSync(new URL(`../public/data/aktau/${name}`, import.meta.url), 'utf8')) as T;
}
function validDate(value: string): void {
  assert.match(value, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(new Date(value).toISOString().slice(0, 10), value);
}

test('published Aktau evidence resolves to real sources, original local documents and the same catalog building', async () => {
  const dossier = validateAktauDossier(readJson<unknown>('green-plaza-8.json'));
  const guide = readJson<AktauCityGuide>('city-guide.json');
  const places = readJson<AktauPlaces>('places.json');
  const city = readJson<AktauDataset>('city.json');
  const buildings = new Map(city.buildings.map(building => [building.id, building]));

  for (const bundle of [dossier, guide]) {
    validateEvidenceReferences(bundle);
    validDate(bundle.checkedAt);
    for (const source of bundle.sources) {
      validDate(source.checkedAt);
      assert.ok(source.checkedAt <= bundle.checkedAt, source.id);
      if (source.publishedAt) { validDate(source.publishedAt); assert.ok(source.publishedAt <= source.checkedAt, source.id); }
    }
    assert.equal(new Set(bundle.facts.map(fact => fact.id)).size, bundle.facts.length);
    assert.equal(new Set(bundle.documents.map(document => document.id)).size, bundle.documents.length);
    for (const document of bundle.documents) {
      if (document.documentDate) validDate(document.documentDate);
      if (!document.localPath) continue;
      const bytes = readFileSync(new URL(`../public${document.localPath}`, import.meta.url));
      assert.ok(bytes.length > 100, document.id);
      assert.match(document.sha256 || '', /^[a-f0-9]{64}$/);
      assert.equal(createHash('sha256').update(bytes).digest('hex'), document.sha256, document.id);
      if (document.kind === 'pdf') assert.equal(bytes.subarray(0, 5).toString(), '%PDF-', document.id);
      if (document.kind === 'docx') assert.equal(bytes.subarray(0, 4).toString('hex'), '504b0304', document.id);
    }
  }

  const guideSourceIds = new Set(guide.sources.map(source => source.id));
  for (const item of [...guide.providers, ...guide.modelOptions]) {
    assert.ok(safeEvidenceUrl(item.url), item.id);
    assert.ok(item.sourceIds.length > 0 && item.sourceIds.every(id => guideSourceIds.has(id)), item.id);
  }
  assert.ok(dossier.photo);
  assert.ok(dossier.sources.some(source => source.id === dossier.photo!.sourceId));
  const photo = readFileSync(new URL(`../public${dossier.photo.url}`, import.meta.url));
  assert.equal(photo.subarray(0, 3).toString('hex'), 'ffd8ff');

  assert.equal(dossier.featureId, FEATURED_HOUSE_ID);
  const house = buildings.get(dossier.featureId);
  assert.ok(house);
  assert.ok(dossier.complexFeatureIds.includes(house.id));
  for (const id of dossier.complexFeatureIds) assert.ok(buildings.has(id), id);
  assert.ok(dossier.sources.some(source => source.kind === 'map' && source.url === house.sourceUrl));
  const selection = await loadAktauPassportFeature({ async fetch(request) {
    const path = new URL(request.url).pathname;
    assert.match(path, /^\/data\/aktau\/passport-catalog\/[a-f0-9]{2}\.json$/);
    return new Response(readFileSync(new URL(`../public${path}`, import.meta.url), 'utf8'));
  } }, dossier.featureId);
  assert.equal(selection.datasetId, city.manifest.datasetId);
  for (const [key, value] of Object.entries(selection.feature)) assert.deepEqual(value, house[key as keyof typeof house], key);

  assert.equal(new Set(places.places.map(place => place.id)).size, places.places.length);
  assert.ok(safeEvidenceUrl(places.sourceUrl) && safeEvidenceUrl(places.licenseUrl));
  assert.ok(Number.isFinite(Date.parse(places.sourceTimestamp)));
  for (const place of places.places) {
    assert.ok(safeEvidenceUrl(place.sourceUrl), place.id);
    assert.ok(place.sourceIds.length > 0 && place.sourceIds.every(id => id === 'osm-places-snapshot'), place.id);
    if (place.featureId) assert.equal(buildings.get(place.featureId)?.sourceUrl, place.sourceUrl, place.id);
    const position = localPosition(place.coordinates, city.manifest.origin);
    assert.ok(position.every((coordinate, axis) => Math.abs(coordinate - place.position[axis]) < 0.1), place.id);
  }
  for (const place of dossier.places) {
    if (!place.featureId) continue;
    const building = buildings.get(place.featureId);
    assert.ok(building, place.id);
    const position = localPosition(place.coordinates, city.manifest.origin);
    assert.ok(position.every((coordinate, axis) => Math.abs(coordinate - building.center[axis]) < 1), place.id);
    const mapped = places.places.find(item => item.featureId === place.featureId);
    if (mapped) assert.equal(mapped.category, place.category, place.id);
  }
});

test('new pilot dossiers cite the address and match the same building in the passport catalog', async () => {
  const readAsset = { async fetch(request: Request) {
    return new Response(readFileSync(new URL(`../public${new URL(request.url).pathname}`, import.meta.url), 'utf8'));
  } };
  for (const id of ['renion-park-27', 'renion-house-43'] as const) {
    const dossier = await loadAktauDossier(readAsset, id);
    const { feature } = await loadAktauPassportFeature(readAsset, dossier.featureId);
    const houseNumber = id.split('-').at(-1);
    assert.equal(dossier.featureId, aktauDossierFeatures[id]);
    assert.equal(dossier.address, `Актау, 19-й микрорайон, дом ${houseNumber}`);
    assert.equal(feature.address, `19 микрорайон, ${houseNumber}`);
    assert.equal(dossier.facts.find(fact => fact.id === 'address')?.status, 'official');
    assert.equal(dossier.facts.find(fact => fact.id === 'levels')?.value, `${feature.levels} этажей`);
    assert.equal(dossier.facts.find(fact => fact.id === 'footprint')?.value, `${feature.area.toFixed(1).replace('.', ',')} м²`);
    assert.ok(dossier.sources.some(source => source.kind === 'map' && source.url === feature.sourceUrl));
  }
});
