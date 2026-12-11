import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { HOUSE_OPERATIONS_CATALOG_VERSION, houseOperationGroups, houseOperationModules, houseOperationTypes } from '../lib/house-operations-catalog.ts';
import { houseServiceLibrary, houseMoneyConcepts } from '../lib/house-service-library.ts';
import { houseManagementRules, houseManagementSources } from '../lib/house-management-rules.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = resolve(root, `public/data/house-operations/catalog-${HOUSE_OPERATIONS_CATALOG_VERSION}.json`);
const bundle = {
  schemaVersion: 1, catalogVersion: HOUSE_OPERATIONS_CATALOG_VERSION, generatedAt: '2026-11-30', checkedAt: '2026-11-26',
  city: 'Актау, Мангистауская область, Казахстан',
  purpose: 'Структура эксплуатационного паспорта. Не содержит фактических характеристик, счетов или сумм какого-либо дома.',
  groups: houseOperationGroups, modules: houseOperationModules, types: houseOperationTypes,
  services: houseServiceLibrary, moneyConcepts: houseMoneyConcepts, rules: houseManagementRules, sources: houseManagementSources,
};
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, JSON.stringify(bundle, null, 2) + '\n');
console.log(JSON.stringify({ output, modules: bundle.modules.length, types: bundle.types.length, fields: bundle.types.reduce((sum, type) => sum + type.fields.length, 0) }));
