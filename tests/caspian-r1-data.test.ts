import test from 'node:test';
import assert from 'node:assert/strict';
import { createCaspianState } from '../lib/caspian-seed.ts';
import { projectSyntheticMap } from '../lib/caspian-map.ts';
import { correctionFields, planEntityCorrection } from '../scripts/caspian-r1-patch.mjs';

const fixture = () => createCaspianState('2026-12-08T10:00:00.000Z');

test('R1 shop agrees across registered passports and map without changing footprint, height or plot', () => {
  const state = fixture(), shop = state.entities.find(entity => entity.id === 'CS28-SHOP')!, technical = state.entities.find(entity => entity.id === 'FACILITY-SHOP')!;
  const map = projectSyntheticMap(state, () => true).features.find(feature => feature.entityId === shop.id)!;
  assert.equal(map.levels, 2); assert.equal(map.height, 7); assert.equal(map.area, 660);
  assert.equal(map.bounds[2] - map.bounds[0], 30); assert.equal(map.bounds[3] - map.bounds[1], 22);
  assert.equal(shop.data.area, 1320); assert.match(shop.description, /двухэтажное/u);
  assert.equal(technical.data.area, 1320); assert.equal(technical.data.dimensions, '30 × 22 м; 2 этажа');
  assert.equal(state.entities.find(entity => entity.id === 'CS28-PLOT-SHOP')!.data.landArea, 64 * 52);
});

test('R1 H4 uses the approved gabled roof and preserves the five-storey no-lift model', () => {
  const state = fixture(), home = state.entities.find(entity => entity.id === 'CS28-H4')!;
  assert.equal(home.data.roof, 'Двускатная, зелёное покрытие');
  assert.equal(home.data.floors, 5); assert.equal(home.data.apartments, 40); assert.equal(home.data.entrances, 2);
  assert.equal(state.entities.some(entity => entity.typeId === 'lift' && entity.parentId === home.id), false);
  assert.equal(JSON.parse(String(home.data.geo_synthetic_geometry)).height, 15);
  assert.equal(state.entities.find(entity => entity.id === 'CS28-H3')!.data.roof, 'Плоская мембранная');
  const roof = state.entities.find(entity => entity.id === 'ROOF-H4-01')!;
  assert.equal(roof.data.roofType, 'Двускатная'); assert.equal(roof.data.covering, 'Учебное зелёное металлическое покрытие');
  assert.equal(roof.data.drainage, 'Наружные желоба и водосточные трубы'); assert.equal(roof.data.slope, 40);
  assert.equal(roof.data.location, 'Всё пятно здания; площадь дана в горизонтальной проекции'); assert.equal(roof.data.measuredArea, 1040);
  assert.equal(state.entities.find(entity => entity.id === 'ROOF-H3-01')!.data.roofType, 'Плоская, мембранная');
});

test('R1 correction distinguishes old, already-applied and unknown user fields without mutating inputs', () => {
  const state = fixture();
  for (const id of ['CS28-SHOP', 'FACILITY-SHOP', 'CS28-H4', 'ROOF-H4-01'] as const) {
    const entity = structuredClone(state.entities.find(item => item.id === id)!);
    assert.equal(planEntityCorrection(entity).status, 'NO_OP');
    const fields = correctionFields[id];
    for (const [key, [old]] of Object.entries(fields)) {
      if (key.startsWith('data.')) entity.data[key.slice(5)] = old as string | number;
      else if (key === 'description') entity.description = String(old);
    }
    const before = structuredClone(entity), plan = planEntityCorrection(entity);
    assert.equal(plan.status, 'READY'); assert.deepEqual(entity, before);
    assert.ok(plan.fields.every(field => field.status === 'READY'));
    const first = Object.keys(fields)[0];
    if (first.startsWith('data.')) entity.data[first.slice(5)] = 'Пользовательское уточнение';
    else entity.description = 'Пользовательское уточнение';
    const conflict = planEntityCorrection(entity);
    assert.equal(conflict.status, 'CONFLICT'); assert.deepEqual(conflict.patch, {});
    assert.equal(conflict.fields.find(field => field.field === first)!.actual, 'Пользовательское уточнение');
  }
});

test('R1 partial field correction completes only known old values and preserves unrelated properties', () => {
  const shop = fixture().entities.find(entity => entity.id === 'CS28-SHOP')!;
  shop.data.area = 660; shop.data.ownership = 'Пользовательское уточнение основания';
  const plan = planEntityCorrection(shop);
  assert.equal(plan.status, 'READY'); assert.deepEqual(plan.patch, { data: { area: 1320 } });
  assert.equal(shop.data.ownership, 'Пользовательское уточнение основания');
  assert.equal(shop.data.area, 660);
  delete shop.data.area;
  const missing = planEntityCorrection(shop);
  assert.equal(missing.status, 'CONFLICT'); assert.deepEqual(missing.patch, {});
});
