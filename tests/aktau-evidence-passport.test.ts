import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../lib/api-error.ts';
import { createSeedState } from '../lib/seed.ts';
import { FEATURED_HOUSE_ID, type AktauDossier } from '../lib/aktau-evidence.ts';
import {
  AKTAU_DOSSIER_PATH, enrichAktauEvidencePassport, loadAktauDossier,
  validateAktauDossier, validateAktauEvidencePassportInput,
} from '../lib/aktau-evidence-passport.ts';
import type { AktauPassportSelection, AktauAssetFetcher } from '../lib/aktau-passport-catalog.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';
import type { WorkspaceState } from '../lib/contracts.ts';

const NOW = '2026-11-26T21:00:00.000Z';
const owner: WorkspaceSession = {
  principalId: 'owner', ownerId: 'owner', workspaceId: 'ws_' + 'a'.repeat(32),
  isOwner: true, actor: 'Владелец', email: 'owner@example.test', membership: null,
};
function dossier(): AktauDossier {
  return {
    schemaVersion: 1, id: 'green-plaza-8', title: 'ЖК Green Plaza · дом 8', address: 'Актау, 17 микрорайон, 8',
    district: '17 микрорайон', featureId: FEATURED_HOUSE_ID, complexFeatureIds: [FEATURED_HOUSE_ID], checkedAt: '2026-11-26',
    intro: 'Адрес дома установлен по открытому официальному перечню. Характеристики комплекса отделены от сведений дома.',
    sources: [{ id: 'official', title: 'Официальный перечень', publisher: 'Государственный орган', url: 'https://example.test/official', kind: 'official', checkedAt: '2026-11-26', publishedAt: '2024-09-10' },
      { id: 'catalog', title: 'Каталог комплекса', publisher: 'Каталог', url: 'https://example.test/catalog', kind: 'secondary', checkedAt: '2026-11-26' }],
    facts: [
      { id: 'address', label: 'Адрес', value: '17 микрорайон, дом 8', section: 'identity', scope: 'building', status: 'official', sourceIds: ['official'] },
      { id: 'material', label: 'Конструкции комплекса', value: 'Сведения из каталога', section: 'technical', scope: 'complex', status: 'reported', sourceIds: ['catalog'], note: 'Это не обследование дома 8.' },
      { id: 'service', label: 'Услуга', value: 'Историческая публикация о комплексе', section: 'services', scope: 'complex', status: 'reported', sourceIds: ['catalog'] },
      { id: 'management', label: 'Организация в перечне', value: 'ОСИ из исторической записи', section: 'management', scope: 'building', status: 'official', sourceIds: ['official'] },
      { id: 'yard', label: 'Двор', value: 'Озеленение опубликовано', section: 'environment', scope: 'complex', status: 'official', sourceIds: ['official'] },
      { id: 'history', label: 'Публикация', value: 'Адрес указан в 2024 году', section: 'timeline', scope: 'building', status: 'official', sourceIds: ['official'] },
    ],
    documents: [{ id: 'official-document', title: 'Перечень адресов', description: 'Оригинальный публичный перечень; не технический паспорт.', scope: 'building', sourceId: 'official', kind: 'page', url: 'https://example.test/document', documentDate: '2024-09-10' }],
    places: [{ id: 'school', name: 'Школа', category: 'school', address: 'Учебный адрес', coordinates: [51.14, 43.67], sourceIds: ['official'], description: 'Соседний объект из источника.' }],
    gaps: [{ title: 'Технический паспорт', reason: 'Файл не получен', requiredFrom: 'Управляющая организация' }],
  };
}
function selection(): AktauPassportSelection {
  return {
    datasetId: 'test-aktau-release', sourceTitle: 'Открытая картография', sourceUrl: 'https://example.test/geodata', dataTimestamp: '2026-11-18',
    feature: { id: FEATURED_HOUSE_ID, name: null, address: '17 микрорайон, 8', kind: 'apartments', coordinates: [51.14, 43.67], area: 520,
      height: 42, heightSource: 'levels', levels: 14, sourceUrl: 'https://www.openstreetmap.org/way/1465429542', sourceUpdatedAt: '2026-02-07' },
  };
}
function run(state = createSeedState(), bundle: unknown = dossier()) {
  return enrichAktauEvidencePassport(state, { dossierId: 'green-plaza-8', expectedRevision: state.revision }, bundle, selection(), owner, NOW);
}
function error(status: number, code?: string) { return (e: unknown) => e instanceof ApiError && e.status === status && (!code || e.code === code); }

test('dossier mutation accepts only registered dossier identities and safe revisions', () => {
  const valid = { dossierId: 'green-plaza-8', expectedRevision: 7 };
  assert.deepEqual(validateAktauEvidencePassportInput(valid), valid);
  assert.deepEqual(validateAktauEvidencePassportInput({ ...valid, dossierId: 'renion-park-27' }), { ...valid, dossierId: 'renion-park-27' });
  for (const value of [null, [], {}, { ...valid, featureId: FEATURED_HOUSE_ID }, { ...valid, dossierId: '../private' },
    { ...valid, dossierId: 'https://attacker.test/x' }, { ...valid, dossierId: '__proto__' }, { ...valid, expectedRevision: '7' }, { ...valid, expectedRevision: -1 },
    { ...valid, expectedRevision: 1.5 }, { ...valid, expectedRevision: Number.MAX_SAFE_INTEGER + 1 }]) {
    assert.throws(() => validateAktauEvidencePassportInput(value), error(422, 'GEO_DOSSIER_INPUT'));
  }
});

test('non-owners and stale requests cannot prepare any dossier, schema or entity changes', () => {
  const state = createSeedState(), before = structuredClone(state);
  const input = { dossierId: 'green-plaza-8', expectedRevision: state.revision };
  assert.throws(() => enrichAktauEvidencePassport(state, input, dossier(), selection(), { ...owner, isOwner: false }, NOW), error(403, 'OWNER_REQUIRED'));
  assert.throws(() => enrichAktauEvidencePassport(state, { ...input, expectedRevision: state.revision - 1 }, dossier(), selection(), owner, NOW), error(409, 'CONFLICT'));
  assert.deepEqual(state, before);
});

test('a dossier for another footprint or a mismatched trusted catalog selection is rejected', () => {
  const state = createSeedState(), before = structuredClone(state);
  const changed = dossier(); changed.featureId = 'overture:another';
  assert.throws(() => run(state, changed), error(503, 'GEO_DOSSIER_INVALID'));
  const different = selection(); different.feature.id = 'overture:another';
  assert.throws(() => enrichAktauEvidencePassport(state, { dossierId: 'green-plaza-8', expectedRevision: state.revision }, dossier(), different, owner, NOW), error(409, 'GEO_DOSSIER_FEATURE_MISMATCH'));
  assert.deepEqual(state, before);
});

test('strict schema rejects missing, duplicate, unsafe or dangling source references before changes', () => {
  const mutations: Array<(d: AktauDossier) => void> = [
    d => { d.sources = []; },
    d => { d.sources[0].url = 'javascript:alert(1)'; },
    d => { const url = new URL('https://example.test/'); url.username = 'user'; url.password = 'password'; d.sources[0].url = url.href; },
    d => { d.sources[0].checkedAt = '2026-02-31'; },
    d => { d.sources.push({ ...d.sources[0] }); },
    d => { d.sources[0].title = ''; },
    d => { d.facts[0].sourceIds = ['missing']; },
    d => { d.documents[0].sourceId = 'missing'; },
    d => { d.places[0].sourceIds = []; },
    d => { d.documents[0].localPath = '/api/private/download'; },
    d => { d.documents[0].sha256 = 'not-a-hash'; },
    d => { d.photo = { url: '/data/aktau/evidence/../private.jpg', caption: 'Фото', sourceId: 'official' }; },
    d => { (d.facts[0] as unknown as Record<string, unknown>).verified = true; },
  ];
  for (const change of mutations) {
    const state = createSeedState(), before = structuredClone(state), changed = dossier(); change(changed);
    assert.throws(() => run(state, changed), error(503, 'GEO_DOSSIER_INVALID'));
    assert.deepEqual(state, before);
  }
  assert.equal(validateAktauDossier(dossier()).featureId, FEATURED_HOUSE_ID);
});

test('new researched passport is one revision with scope and provenance, without fabricated operations', () => {
  const state = createSeedState(), before = structuredClone(state), result = run(state);
  assert.deepEqual(state, before);
  assert.equal(result.existing, false); assert.equal(result.enriched, true);
  assert.equal(result.state.revision, state.revision + 1);
  const entity = result.state.entities.find(e => e.id === result.passportId)!;
  assert.equal(entity.name, 'ЖК Green Plaza · дом 8');
  assert.match(entity.description, /открытому официальному перечню/);
  assert.equal(entity.typeId, 'geo_building'); assert.equal(entity.verified, false);
  assert.equal(entity.data.public_dossier_id, 'green-plaza-8'); assert.equal(entity.data.public_dossier_checked_at, '2026-11-26');
  assert.match(String(entity.data.public_technical_note), /Весь ЖК/);
  assert.match(String(entity.data.public_technical_note), /Сведения публикации/);
  assert.match(String(entity.data.public_technical_note), /https:\/\/example.test\/catalog/);
  assert.match(String(entity.data.public_documents_note), /Оригинал: https:\/\/example.test\/document/);
  assert.equal(entity.data.floors, undefined); assert.equal(entity.data.area, undefined); assert.equal(entity.data.ownerNote, undefined);
  assert.equal(entity.data.geo_height, null); assert.equal(entity.data.geo_levels, 14);
  for (const key of ['documents', 'ledger', 'tariffs', 'works', 'relations', 'readings'] as const) assert.deepEqual(result.state[key], before[key]);
  for (const old of before.entities) assert.deepEqual(result.state.entities.find(e => e.id === old.id), old);
  for (const value of Object.values(entity.data)) if (typeof value === 'string') assert.ok(value.length <= 4_000);
  assert.equal(result.state.audit.at(-1)!.action, 'geo.dossier.enrich');
});

test('same dossier returns the same state without extra schema, revision, versions or audit', () => {
  const first = run(), before = structuredClone(first.state), again = run(first.state);
  assert.equal(again.state, first.state); assert.equal(again.passportId, first.passportId);
  assert.equal(again.existing, true); assert.equal(again.enriched, false);
  assert.deepEqual(first.state, before);
});

test('manual passport content and explicitly cleared fields are preserved while one absent note is added', () => {
  const first = run();
  const entity = first.state.entities.find(e => e.id === first.passportId)!;
  entity.name = 'Ручное название'; entity.description = 'Проверенный оператором текст'; entity.source = 'Акт оператора';
  entity.verified = true; entity.data.area = 9500; entity.data.floors = 15; entity.data.ownerNote = 'Ручные сведения';
  entity.data.public_identity_note = 'Ручная правка открытого описания';
  entity.data.public_services_note = ''; entity.data.public_environment_note = null;
  delete entity.data.public_management_note;
  const before = structuredClone(first.state), again = run(first.state);
  const changed = again.state.entities.find(e => e.id === first.passportId)!;
  assert.equal(again.existing, true); assert.equal(again.enriched, true);
  assert.equal(again.state.revision, first.state.revision + 1); assert.deepEqual(first.state, before);
  for (const key of ['name', 'description', 'source', 'verified', 'parentId', 'status', 'visibility'] as const) assert.deepEqual(changed[key], entity[key]);
  for (const [key, value] of Object.entries(entity.data)) assert.deepEqual(changed.data[key], value, key);
  assert.ok(changed.data.public_management_note);
  const event = again.state.audit.at(-1)!;
  assert.equal((event.current as { passport: { verified: boolean } }).passport.verified, true);
  const third = run(again.state); assert.equal(third.state, again.state); assert.equal(third.enriched, false);
});

test('an incompatible public schema rejects atomically and does not change the existing type', () => {
  const first = run(), state = structuredClone(first.state);
  const type = state.types.find(t => t.id === 'geo_building')!;
  type.fields.find(f => f.key === 'public_technical_note')!.section = 'finance';
  const before = structuredClone(state);
  assert.throws(() => run(state), error(422, 'GEO_DOSSIER_SCHEMA')); assert.deepEqual(state, before);
});

test('changed parent, archived passport and another dossier identity cannot redirect enrichment', () => {
  for (const mode of ['parent', 'archived', 'dossier'] as const) {
    const first = run(), state = structuredClone(first.state), entity = state.entities.find(e => e.id === first.passportId)!;
    if (mode === 'parent') entity.parentId = 'city-1';
    if (mode === 'archived') entity.status = 'archived';
    if (mode === 'dossier') entity.data.public_dossier_id = 'different-house';
    const before = structuredClone(state);
    assert.throws(() => run(state), error(409)); assert.deepEqual(state, before);
  }
});

test('long public notes remain within domain limits and disclose omitted complete entries', () => {
  const bundle = dossier();
  bundle.facts = Array.from({ length: 12 }, (_, i) => ({ ...bundle.facts[1], id: `long-${i}`, value: 'Сведения '.repeat(220) }));
  const result = run(createSeedState(), bundle), entity = result.state.entities.find(e => e.id === result.passportId)!;
  const note = String(entity.data.public_technical_note);
  assert.ok(note.length <= 4_000); assert.match(note, /Ещё \d+ записей/);
  assert.match(note, /https:\/\/example.test\/catalog/); assert.ok(note.endsWith(AKTAU_DOSSIER_PATH));
});

test('dossier loader requests only the fixed internal asset and validates its body', async () => {
  const calls: string[] = [];
  const assets: AktauAssetFetcher = { async fetch(request) { calls.push(request.url); return Response.json(dossier()); } };
  const result = await loadAktauDossier(assets);
  assert.equal(result.id, 'green-plaza-8'); assert.deepEqual(calls, ['http://localhost/data/aktau/green-plaza-8.json']);
  await assert.rejects(loadAktauDossier(undefined), error(503, 'GEO_DOSSIER_UNAVAILABLE'));
  await assert.rejects(loadAktauDossier({ async fetch() { throw new Error('unavailable'); } }), error(503, 'GEO_DOSSIER_UNAVAILABLE'));
  await assert.rejects(loadAktauDossier({ async fetch() { return new Response('missing', { status: 404 }); } }), error(503, 'GEO_DOSSIER_INVALID'));
  await assert.rejects(loadAktauDossier({ async fetch() { return new Response('{invalid'); } }), error(503, 'GEO_DOSSIER_INVALID'));
  const malformed = dossier(); malformed.sources[0].url = 'javascript:bad';
  await assert.rejects(loadAktauDossier({ async fetch() { return Response.json(malformed); } }), error(503, 'GEO_DOSSIER_INVALID'));
});

test('dossier byte cap applies to advertised length and unadvertised streaming bodies', async () => {
  await assert.rejects(loadAktauDossier({ async fetch() { return new Response('{}', { headers: { 'Content-Length': '256001' } }); } }), error(503, 'GEO_DOSSIER_INVALID'));
  let cancelled = false;
  const assets: AktauAssetFetcher = { async fetch() { return new Response(new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array(200_000)); controller.enqueue(new Uint8Array(60_000)); },
    cancel() { cancelled = true; },
  })); } };
  await assert.rejects(loadAktauDossier(assets), error(503, 'GEO_DOSSIER_INVALID'));
  assert.equal(cancelled, true);
});

test('a filled geographic type cannot leave partial dossier schema behind', () => {
  const first = run(), state: WorkspaceState = structuredClone(first.state);
  const type = state.types.find(t => t.id === 'geo_building')!;
  type.fields = type.fields.filter(f => !f.key.startsWith('public_'));
  const entity = state.entities.find(e => e.id === first.passportId)!;
  for (const key of Object.keys(entity.data)) if (key.startsWith('public_')) delete entity.data[key];
  while (type.fields.length < 80) type.fields.push({ key: `extra${type.fields.length}`, label: 'Дополнительное', type: 'text', section: 'overview' });
  const before = structuredClone(state);
  assert.throws(() => run(state), error(422, 'GEO_DOSSIER_SCHEMA')); assert.deepEqual(state, before);
});
