import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import { applyImport, parseImportCsv, previewImport, IMPORT_SAMPLE, MAX_IMPORT_ROWS } from '../lib/importer.ts';
import { qualityIssues } from '../lib/quality.ts';

const row = (name = 'Новый учебный дом') => ({ typeId: 'building', name, parentId: 'block-samal', address: 'Учебный адрес', source: 'Тестовый реестр', data: { year: 2021, floors: 5, area: 1000 } });
const stamp = '2026-11-26T10:00:00.000Z';

test('CSV handles BOM, semicolon, quoted delimiters, escaped quotes and multiline values', () => {
  const parsed = parseImportCsv('\uFEFFtypeId;name;source\r\nbuilding;"Дом; \"\"Первый\"\"";"Реестр\nстрока 2"\r\n');
  assert.equal(parsed.length, 1); assert.equal(parsed[0].row, 2);
  assert.equal(parsed[0].values.name, 'Дом; "Первый"'); assert.equal(parsed[0].values.source, 'Реестр\nстрока 2');
});
test('CSV supports commas and tab delimiters', () => {
  assert.equal(parseImportCsv('name,typeId,source\nA,building,test')[0].values.name, 'A');
  assert.equal(parseImportCsv('name\ttypeId\tsource\nB\tbuilding\ttest')[0].values.name, 'B');
});
test('CSV rejects malformed quotes, duplicate headers, missing headers and inconsistent widths', () => {
  for (const text of ['name;typeId\n"open;building', 'name;name\nA;A', ';typeId\nA;building', 'name;typeId\nA;building;extra', 'name;typeId\n"A"oops;building', 'name;typeId\nA"oops;building']) assert.throws(() => parseImportCsv(text));
});
test('preview is read-only and displays an explicit create plan', () => {
  const seed = createSeedState(); const before = JSON.stringify(seed);
  const result = previewImport(seed, IMPORT_SAMPLE, 'csv');
  assert.equal(result.valid, true); assert.equal(result.createCount, 1); assert.equal(result.updateCount, 0);
  assert.equal(result.rows[0].row, 2); assert.equal(result.revision, seed.revision); assert.equal(JSON.stringify(seed), before);
});
test('commit persists a whole import with one workspace revision and row histories', () => {
  const seed = createSeedState(); const result = applyImport(seed, JSON.stringify([row('А'), row('Б')]), 'json', seed.revision, 'Импортёр', stamp);
  assert.equal(result.state.entities.length, seed.entities.length + 2); assert.equal(result.state.revision, seed.revision + 1);
  assert.deepEqual(result.summary, { created: 2, updated: 0, total: 2 });
  assert.equal(result.state.audit.length, seed.audit.length + 3); assert.equal(result.state.audit.at(-1)!.action, 'import.commit');
  assert.equal(result.state.entities.at(-1)!.verified, false); assert.equal(result.state.entities.at(-1)!.updatedAt, stamp);
  assert.equal(seed.entities.length, 54);
});
test('one invalid row prevents all rows from being committed', () => {
  const seed = createSeedState(); const before = JSON.stringify(seed);
  const input = JSON.stringify([row('Valid row'), { ...row('Invalid row'), data: { floors: 'NaN' } }]);
  const preview = previewImport(seed, input, 'json'); assert.equal(preview.createCount, 1); assert.equal(preview.valid, false);
  assert.throws(() => applyImport(seed, input, 'json', seed.revision, 'Importer'), /Импорт не сохранён/);
  assert.equal(JSON.stringify(seed), before);
});
test('stale workspace revision rejects commit even if rows still validate', () => {
  const seed = createSeedState();
  assert.throws(() => applyImport(seed, IMPORT_SAMPLE, 'csv', seed.revision - 1, 'Importer'), error => (error as { code: string }).code === 'CONFLICT');
  assert.throws(() => applyImport(seed, IMPORT_SAMPLE, 'csv', Number.NaN, 'Importer'));
});
test('duplicate natural identity never implicitly overwrites an existing passport', () => {
  const seed = createSeedState(); const house = seed.entities.find(entity => entity.id === 'building-18')!;
  const preview = previewImport(seed, JSON.stringify([{ ...row(), name: house.name.toUpperCase(), parentId: house.parentId }]), 'json');
  assert.equal(preview.valid, false); assert.match(preview.rows[0].errors[0], /уже есть/);
});
test('duplicate new objects within the file are reported before commit', () => {
  const preview = previewImport(createSeedState(), JSON.stringify([row('A'), row('  a ')]), 'json');
  assert.equal(preview.valid, false); assert.equal(preview.rows[1].action, 'invalid');
});
test('explicit id updates preserve unspecified fields and reject a repeated id', () => {
  const seed = createSeedState(); const old = seed.entities.find(entity => entity.id === 'building-18')!;
  const input = JSON.stringify([{ id: old.id, name: 'Дом 18 с уточнением', data: { area: 5800 } }]);
  const result = applyImport(seed, input, 'json', seed.revision, 'Importer', stamp);
  const updated = result.state.entities.find(entity => entity.id === old.id)!;
  assert.equal(updated.name, 'Дом 18 с уточнением'); assert.equal(updated.data.area, 5800); assert.equal(updated.data.floors, old.data.floors);
  assert.equal(updated.address, old.address); assert.equal(updated.version, old.version + 1); assert.equal(result.summary.updated, 1);
  const duplicate = previewImport(seed, JSON.stringify([{ id: old.id, name: 'A' }, { id: old.id, name: 'B' }]), 'json');
  assert.equal(duplicate.valid, false); assert.match(duplicate.rows[1].errors[0], /повторяется/);
});
test('unknown ids, unknown type and changed types reject with no writes', () => {
  const seed = createSeedState();
  for (const candidate of [{ ...row(), id: 'unknown-id' }, { ...row(), typeId: 'unknown-type' }, { id: 'building-18', typeId: 'lift', name: 'Lift' }]) {
    const preview = previewImport(seed, JSON.stringify([candidate]), 'json'); assert.equal(preview.valid, false);
  }
});
test('parents must already exist and reparenting cycles are rejected', () => {
  const seed = createSeedState();
  assert.equal(previewImport(seed, JSON.stringify([{ ...row(), parentId: 'not-yet-imported' }]), 'json').valid, false);
  const cycle = previewImport(seed, JSON.stringify([{ id: 'building-18', parentId: 'entrance-18-1' }]), 'json');
  assert.equal(cycle.valid, false);
});
test('a cycle formed by two otherwise valid rows rejects the complete batch', () => {
  const seed = createSeedState();
  const template = seed.entities.find(entity => entity.id === 'roof-18')!;
  seed.entities.push(...['a', 'b'].map(suffix => ({ ...structuredClone(template), id: 'cycle-part-' + suffix, name: 'Участок для проверки цикла ' + suffix, parentId: 'building-19', source: 'Изолированная проверка импорта' })));
  const before = JSON.stringify(seed);
  const rows = [{ id: 'cycle-part-a', parentId: 'cycle-part-b' }, { id: 'cycle-part-b', parentId: 'cycle-part-a' }];
  for (const candidate of rows) assert.equal(previewImport(seed, JSON.stringify([candidate]), 'json').valid, true);
  const input = JSON.stringify(rows);
  const preview = previewImport(seed, input, 'json'); assert.equal(preview.valid, false); assert.equal(preview.rows[0].action, 'update');
  assert.match(preview.rows[1].errors[0], /цикл/);
  assert.throws(() => applyImport(seed, input, 'json', seed.revision, 'Importer')); assert.equal(JSON.stringify(seed), before);
});
test('CSV converts typed registered fields and empty cells explicitly clear optional fields', () => {
  const seed = createSeedState();
  const result = applyImport(seed, 'id;data.area;data.commissioned\nbuilding-18;5724,25;\n', 'csv', seed.revision, 'Importer');
  const house = result.state.entities.find(entity => entity.id === 'building-18')!;
  assert.equal(house.data.area, 5724.25); assert.equal(house.data.commissioned, null);
});
test('dates, custom field types and unknown columns are checked by the schema', () => {
  const seed = createSeedState();
  for (const input of ['id;data.commissioned\nbuilding-18;2026-02-30', 'id;data.floors\nbuilding-18;many', 'id;data.secret\nbuilding-18;payload', 'id;verified\nbuilding-18;true']) assert.equal(previewImport(seed, input, 'csv').valid, false);
});
test('prototype fields are rejected in CSV and nested JSON', () => {
  const seed = createSeedState();
  for (const input of ['[{"typeId":"building","name":"A","source":"x","__proto__":{"polluted":true}}]', '[{"id":"building-18","data":{"constructor":"x"}}]', '[{"id":"building-18","position":{"__proto__":{"x":2}}}]']) assert.equal(previewImport(seed, input, 'json').valid, false);
  assert.equal(previewImport(seed, 'id;data.constructor\nbuilding-18;x', 'csv').valid, false);
  assert.equal((Object.prototype as { polluted?: boolean }).polluted, undefined);
});
test('partial new geometry rejects and complete geometry is validated', () => {
  const seed = createSeedState();
  assert.equal(previewImport(seed, JSON.stringify([{ ...row(), x: 1, z: 2 }]), 'json').valid, false);
  const input = JSON.stringify([{ ...row(), x: 3, z: 4, width: 12, depth: 8, height: 15 }]);
  const created = applyImport(seed, input, 'json', seed.revision, 'Importer').state.entities.at(-1)!;
  assert.deepEqual(created.position, { x: 3, z: 4, width: 12, depth: 8, height: 15 });
  assert.equal(previewImport(seed, JSON.stringify([{ ...row(), x: 3, z: 4, width: -12, depth: 8, height: 15 }]), 'json').valid, false);
});
test('row and file size limits and empty JSON are enforced', () => {
  const seed = createSeedState();
  assert.equal(previewImport(seed, JSON.stringify(Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, index) => row(String(index)))), 'json').valid, false);
  assert.equal(previewImport(seed, 'x'.repeat(750_001), 'csv').valid, false);
  for (const input of ['[]', '{}', 'null', '[1]', 'not json']) assert.equal(previewImport(seed, input, 'json').valid, false);
});
test('quality deadlines distinguish today, overdue and the 30-day horizon', () => {
  const seed = createSeedState();
  const lift = seed.entities.find(entity => entity.id === 'lift-18-1')!; lift.data.nextInspection = '2026-11-25';
  const meter = seed.entities.find(entity => entity.id === 'meter-water-18')!; meter.data.verificationDate = '2026-11-26';
  const report = qualityIssues(seed, '2026-11-26');
  assert.equal(report.issues.find(issue => issue.id === 'inspection:' + lift.id)!.severity, 'critical');
  assert.equal(report.issues.find(issue => issue.id === 'inspection:' + meter.id)!.severity, 'warning');
  assert.equal(report.issues.some(issue => issue.id === 'inspection:meter-water-19'), false);
});
test('quality source status remains explicit and unknown expiry is not reported expired', () => {
  const seed = createSeedState(); const report = qualityIssues(seed, '2026-11-26');
  assert.equal(report.counts.sources, 54);
  assert.equal(report.issues.some(issue => issue.id.startsWith('document:')), false);
  assert.equal(report.checkedObjects, 54);
});
test('quality rules respect section visibility and exclude archived passports', () => {
  const seed = createSeedState(); const house = seed.entities.find(entity => entity.id === 'building-18')!;
  house.data.area = null; house.status = 'archived';
  const report = qualityIssues(seed, '2026-11-26', (_id, section) => section === 'overview');
  assert.equal(report.issues.some(issue => issue.category === 'deadlines' || issue.category === 'condition' || issue.category === 'finance'), false);
  assert.equal(report.issues.some(issue => issue.id === 'source:building-18'), false);
  assert.equal(report.issues.some(issue => issue.id === 'fields:building-18'), false);
});
test('quality does not invent normative inspection dates from historical observations', () => {
  const seed = createSeedState(); const lift = seed.entities.find(entity => entity.id === 'lift-18-1')!;
  lift.data.lastInspection = '2000-01-01'; lift.data.nextInspection = null;
  const report = qualityIssues(seed, '2026-11-26');
  assert.equal(report.issues.some(issue => issue.id === 'inspection:' + lift.id), false);
  assert.match(report.issues.find(issue => issue.id === 'fields:' + lift.id)!.detail, /Следующий осмотр/);
});
test('quality does not flag a permission-filtered parent as broken city data', () => {
  const seed = createSeedState(); seed.entities = seed.entities.filter(entity => entity.id === 'lift-18-1');
  const report = qualityIssues(seed, '2026-11-26', id => id === 'lift-18-1');
  assert.equal(report.issues.some(issue => issue.category === 'integrity'), false);
});
