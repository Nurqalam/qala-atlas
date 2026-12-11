import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { FEATURED_HOUSE_ID } from '../lib/aktau-evidence.ts';
import { createAktauSearchIndex, searchAktau } from '../lib/aktau-search.ts';
import type { AktauDataset } from '../lib/aktau-types.ts';
import { formatAktauRoute, parseAktauRoute } from '../lib/house-passport-route.ts';
import { evaluate, expression, readSources } from './caspian-r1-navigation-harness.ts';

const read = (name: string) => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const city: AktauDataset = JSON.parse(read('public/data/aktau/city.json'));
const dossier: { featureId:string; complexFeatureIds:string[]; documents:unknown[] } =
  JSON.parse(read('public/data/aktau/green-plaza-8.json'));
const index = createAktauSearchIndex(city);
const findBuildings = (query: string) => searchAktau(index, query).filter(entry => entry.type === 'building').map(entry => entry.item.id);

test('R14 city and district routes start without a selected building and existing house links still work', () => {
  for (const hash of ['', '#aktau/city', '#aktau/district']) assert.equal(parseAktauRoute(hash)?.featureId, null);
  assert.equal(parseAktauRoute('#aktau/house')?.featureId, FEATURED_HOUSE_ID);
  for (const view of ['city', 'district', 'house']) {
    const route = parseAktauRoute('#aktau/' + view + '?building=' + encodeURIComponent(FEATURED_HOUSE_ID));
    assert.ok(route);
    assert.equal(route.view, view);
    assert.equal(route.featureId, dossier.featureId);
    assert.deepEqual(parseAktauRoute(formatAktauRoute(route)), route);
  }
  assert.ok(dossier.documents.length > 0);
});

test('R14 address and alternate spellings find the real buildings only on request', () => {
  assert.equal(dossier.featureId, FEATURED_HOUSE_ID);
  assert.deepEqual(findBuildings(''), []);
  for (const q of ['17 микрорайон 8', '17-й микрорайон, дом № 8', 'ЖК Грин Плаза дом 8', 'Green Plaza 8']) {
    assert.ok(findBuildings(q).includes(FEATURED_HOUSE_ID), q);
  }
  for (const q of ['Green Plaza', 'Грин Плаза', 'ГринПлаза', 'Глимплаза']) {
    const matches = new Set(findBuildings(q));
    for (const id of dossier.complexFeatureIds) assert.ok(matches.has(id), q + ' / ' + id);
  }
});

test('R14 standard city navigation has no pinned address or unsolicited highlight of an entire complex', () => {
  const app = read('components/CityApp.tsx'), explorer = read('components/AktauExplorer.tsx');
  const publicNav = app.match(/const publicNav\s*=\s*\[[\s\S]*?\];/u)?.[0];
  assert.ok(publicNav);
  assert.match(publicNav, /Карта всего города/u);
  assert.doesNotMatch(publicNav, /Green Plaza|17-й микрорайон|дом 8/iu);
  assert.doesNotMatch(explorer, /featuredIds=\{dossier|aktau-return-featured|Паспорт дома 8|ОКРУЖЕНИЕ GREEN PLAZA/u);
  assert.match(explorer, /openHouse\(selected\.id\)/u);
});

test('R14 a late training overlay never moves the city camera offshore, and explicit overview recentres it', async () => {
  const { explorer } = readSources();
  const effect = expression(explorer, node => ts.isArrowFunction(node)
    && node.getText().includes('Resolve the viewport once the current dataset') && ts.isBlock(node.body));
  const views: unknown[] = [];
  const noop = () => {};
  const env = {
    operationalScope: 'city-preview', currentScope: { current: 'city-preview' },
    isContextCurrent: () => true, view: 'city', engineeringMode: false, queueMicrotask,
    dataset: { initialBounds: city.initialBounds }, byId: new Map(), selectedIdRef: { current:null },
    initialFrame: { current:null }, pendingFocus: { current:null }, handledMapRequest: { current:null },
    setFocusTarget: (v:unknown) => views.push(v), setFocusNonce: noop, setSelectedPlaceId: noop,
    setSearchOpen: noop, setQuery: noop, setOverviewOpen: noop,
    onSelect: () => assert.fail('No automatic address selection'),
  };
  async function run(trainingBounds:number[]|null, mapRequest: { cityOverview: true; nonce: number } | null) {
    (evaluate(effect, { ...env, trainingBounds, mapRequest }) as () => unknown)();
    await new Promise<void>(resolve => queueMicrotask(resolve));
  }
  const overlay = [-9500, 1300, -9000, 1900];
  await run(null, null);
  await run(overlay, null);
  assert.deepEqual(views, [city.initialBounds]);
  await run(overlay, { cityOverview:true, nonce:1 });
  await run(overlay, { cityOverview:true, nonce:1 });
  assert.deepEqual(views, [city.initialBounds, city.initialBounds]);
});
