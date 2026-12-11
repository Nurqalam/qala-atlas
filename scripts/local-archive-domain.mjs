// Uses the exact ordinary Worker read validators, without seed or normalization.
import { STORED_WORKSPACE_CHECKS, WORKSPACE_COLLECTIONS } from '../lib/workspace-storage-validation.ts';
import { roleModules } from '../lib/membership-store.ts';
import { isAccessPeriodActive } from '../lib/access.ts';
import { workspaceIdForPrincipal } from '../lib/workspace-identity.ts';

const key = (...parts) => JSON.stringify(parts);
const safeId = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/u.test(value) ? value : '[record]';
const fail = message => { throw new Error(message); };

export function archivedWorkspaceStates(tables, payloads) {
  const states = new Map();
  for (const row of tables.workspaces) states.set(row.id, {
    schemaVersion: row.schema_version, revision: row.revision, name: row.name, mode: row.mode,
    entities: [], relations: [], types: [], ...Object.fromEntries(WORKSPACE_COLLECTIONS.map(name => [name, []])),
  });
  for (const [table, collection] of [['entities','entities'], ['relations','relations'], ['object_types','types']]) {
    for (const row of tables[table]) states.get(row.workspace_id)[collection].push(payloads.get(key(row.workspace_id, table, '', row.id)));
  }
  for (const row of tables.module_records) if (WORKSPACE_COLLECTIONS.includes(row.collection)) states.get(row.workspace_id)[row.collection].push(payloads.get(key(row.workspace_id, 'module_records', row.collection, row.id)));
  return states;
}

export async function validateArchivedWorkspaceDomain(tables, payloads) {
  // The ordinary repository derives its workspace from this identity before
  // loading. A mismatch would create a different seeded workspace on first read.
  for (const row of tables.workspaces) if (row.id !== await workspaceIdForPrincipal(row.owner_id)) fail(`workspaces/${safeId(row.id)}.owner_id: идентичность пространства не соответствует сохранённому владельцу.`);
  const states = archivedWorkspaceStates(tables, payloads);
  for (const state of states.values()) for (const check of STORED_WORKSPACE_CHECKS) {
    let collection = check.collection, id = '[collection]';
    try { check.validate(state, (current, recordId) => { collection = current; id = safeId(recordId); }); }
    catch (error) {
      const code = typeof error?.code === 'string' && /^[A-Z0-9_]{1,60}$/u.test(error.code) ? error.code : 'STORAGE_INVALID';
      fail(`module_records/${collection}/${id}: ${code}; ${check.reason}`);
    }
  }
  return states;
}

/** Historical grants may be expired; validate their structure, never activate them. */
export function validateArchivedAccessRows(tables, parseJson, entityExists) {
  for (const row of tables.access_grants) {
    const label = 'access_grants/' + safeId(row.id);
    if (row.entity_id !== null && !entityExists(row.workspace_id, row.entity_id)) fail(label + '.entity_id: исходный объект отсутствует.');
    if (!Object.hasOwn(roleModules, row.role)) fail(label + '.role: неизвестная техническая роль.');
    const modules = parseJson(Buffer.from(row.modules), label + '.modules');
    if (!Array.isArray(modules) || new Set(modules).size !== modules.length || modules.some(module => typeof module !== 'string' || !roleModules[row.role].includes(module))) fail(label + '.modules: требуется массив допустимых разделов роли без повторов.');
    if (!isAccessPeriodActive(row.valid_from, null, row.valid_from) || row.valid_to !== null && !isAccessPeriodActive(row.valid_from, row.valid_to, row.valid_from)) fail(label + '.valid_from/valid_to: некорректный сохранённый период.');
  }
}
