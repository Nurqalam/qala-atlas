import test from 'node:test';
import assert from 'node:assert/strict';
import { DATA_POLICY, DOCUMENT_DATA_CLASSES, dataReadinessChecks, validateDocumentDataClass } from '../lib/data-governance.ts';
import { regulatoryRules } from '../lib/regulatory-rules.ts';

test('a new upload requires an explicit supported declaration', () => {
  for (const dataClass of [undefined, null, '', '   ']) assert.throws(() => validateDocumentDataClass({ dataClass }, 'staff'), { status: 422, code: 'DATA_CLASS_REQUIRED' });
  for (const dataClass of ['private', 'PUBLIC_SOURCE', 'operational ', false, 7, {}, ['operational']]) assert.throws(() => validateDocumentDataClass({ dataClass }, 'staff'), { status: 422, code: 'DATA_CLASS_INVALID' });
});

test('declared personal content cannot pass through any document visibility', () => {
  for (const visibility of ['public', 'members', 'staff']) assert.throws(() => validateDocumentDataClass({ dataClass: 'personal', source: 'Согласие получено' }, visibility), { status: 422, code: 'PERSONAL_DATA_DISABLED' });
  assert.equal(DATA_POLICY.personalDataUploadsAllowed, false);
  assert.equal(DATA_POLICY.classificationMethod, 'uploader_declaration');
});

test('public visibility requires a public source declaration and its stated basis', () => {
  assert.throws(() => validateDocumentDataClass({ dataClass: 'operational', source: 'Рабочий файл' }, 'public'), { code: 'PUBLIC_DATA_CLASS_REQUIRED' });
  for (const visibility of ['public', 'members', 'staff']) {
    for (const source of [undefined, null, '', '\n\t ', {}, 9]) assert.throws(() => validateDocumentDataClass({ dataClass: 'public_source', source }, visibility), { code: 'SOURCE_BASIS_REQUIRED' });
    assert.equal(validateDocumentDataClass({ dataClass: 'public_source', source: '  Постановление № 7, опубликовано на сайте органа  ' }, visibility), 'public_source');
  }
});

test('operational records stay available under restricted visibility without a public source requirement', () => {
  for (const visibility of ['members', 'staff']) assert.equal(validateDocumentDataClass({ dataClass: 'operational' }, visibility), 'operational');
  assert.equal(DATA_POLICY.existingDocumentsClassified, false);
  assert.equal(DATA_POLICY.storageJurisdictionConfirmed, false);
  assert.ok(Object.isFrozen(DATA_POLICY));
});

test('every readiness action opens an existing rule and does not claim verified readiness', () => {
  const ruleIds = new Set(regulatoryRules.map(rule => rule.id));
  assert.equal(new Set(dataReadinessChecks.map(check => check.id)).size, dataReadinessChecks.length);
  for (const check of dataReadinessChecks) {
    assert.ok(ruleIds.has(check.ruleId), `Unknown readiness rule ${check.ruleId}`);
    assert.ok(['unconfirmed', 'not_connected'].includes(check.status));
    assert.ok(check.evidence.length > 0);
  }
  assert.deepEqual(DOCUMENT_DATA_CLASSES.map(option => option.value), ['public_source', 'operational', 'personal']);
});
