import type { FieldDefinition, ObjectTypeDefinition, WorkspaceResponse, WorkspaceState } from './contracts.ts';
import type { WorkspaceSession } from './membership-contracts.ts';
import { ApiError } from './api-error.ts';
import { applyMutation } from './domain.ts';
import { requireOwner } from './workspace-policy.ts';
import { HOUSE_OPERATIONS_CATALOG_VERSION, houseOperationTypes, compatibleHouseOperationField, compatibleHouseOperationType } from './house-operations-catalog.ts';

export interface HouseOperationsSchemaInput { catalogVersion: string; expectedRevision: number }
export interface HouseOperationsAddedField { typeId: string; key: string }
export interface HouseOperationsSchemaResult {
  state: WorkspaceState; catalogVersion: string; installed: boolean;
  addedTypeIds: string[]; addedFields: HouseOperationsAddedField[];
}
export interface HouseOperationsSchemaResponse extends WorkspaceResponse {
  catalogVersion: string; installed: boolean; addedTypeIds: string[]; addedFields: HouseOperationsAddedField[];
}

export function validateHouseOperationsSchemaInput(value: unknown): HouseOperationsSchemaInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    throw new ApiError(422, 'HOUSE_SCHEMA_INPUT', 'Укажите версию каталога и ревизию рабочего пространства.');
  }
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some(key => !['catalogVersion', 'expectedRevision'].includes(key))
    || input.catalogVersion !== HOUSE_OPERATIONS_CATALOG_VERSION
    || !Number.isSafeInteger(input.expectedRevision) || (input.expectedRevision as number) < 0) {
    throw new ApiError(422, 'HOUSE_SCHEMA_INPUT', 'Требуются поддерживаемая версия каталога и целая неотрицательная expectedRevision.');
  }
  return { catalogVersion: HOUSE_OPERATIONS_CATALOG_VERSION, expectedRevision: input.expectedRevision as number };
}

function validateExistingType(actual: ObjectTypeDefinition, expected: ObjectTypeDefinition): FieldDefinition[] {
  if (!compatibleHouseOperationType(actual, expected)) {
    throw new ApiError(409, 'HOUSE_SCHEMA_COLLISION', `Ключ «${expected.id}» уже используется для несовместимого типа. Существующие данные сохранены.`);
  }
  if (!Array.isArray(actual.fields) || new Set(actual.fields.map(field => field.key)).size !== actual.fields.length) {
    throw new ApiError(409, 'HOUSE_SCHEMA_COLLISION', `В типе «${expected.label}» неоднозначные поля. Существующие данные сохранены.`);
  }
  for (const field of expected.fields) {
    const existing = actual.fields.find(item => item.key === field.key);
    if (existing && !compatibleHouseOperationField(existing, field)) {
      throw new ApiError(409, 'HOUSE_SCHEMA_COLLISION', `Поле «${field.label}» типа «${expected.label}» имеет другую схему. Существующие данные сохранены.`);
    }
  }
  const missing = expected.fields.filter(field => !actual.fields.some(item => item.key === field.key));
  if (actual.fields.length + missing.length > 80) {
    throw new ApiError(422, 'HOUSE_SCHEMA_CAPACITY', `В типе «${expected.label}» недостаточно места для полей каталога.`);
  }
  return missing;
}

/** Additive preparation only; the route persists the result in one existing CAS transaction. */
export function installHouseOperationsSchema(
  state: WorkspaceState, inputValue: unknown, session: WorkspaceSession, now = new Date().toISOString(),
): HouseOperationsSchemaResult {
  requireOwner(session);
  const input = validateHouseOperationsSchemaInput(inputValue);
  if (input.expectedRevision !== state.revision) throw new ApiError(409, 'CONFLICT', 'Данные пространства изменились. Обновите страницу и повторите установку.');

  // Complete preflight before preparing any changes, including a collision in the last type.
  const plans = houseOperationTypes.map(expected => {
    const matches = state.types.filter(type => type.id === expected.id);
    if (matches.length > 1) throw new ApiError(409, 'HOUSE_SCHEMA_COLLISION', `Ключ типа «${expected.id}» встречается несколько раз.`);
    const existing = matches[0];
    return { expected, existing, missing: existing ? validateExistingType(existing, expected) : [] };
  });
  const addedTypeIds = plans.filter(plan => !plan.existing).map(plan => plan.expected.id);
  const addedFields = plans.flatMap(plan => plan.missing.map(field => ({ typeId: plan.expected.id, key: field.key })));
  if (!addedTypeIds.length && !addedFields.length) {
    return { state, catalogVersion: HOUSE_OPERATIONS_CATALOG_VERSION, installed: false, addedTypeIds, addedFields };
  }

  let next = state;
  for (const plan of plans) {
    if (!plan.existing) {
      const { version: _version, builtIn: _builtIn, ...definition } = structuredClone(plan.expected);
      next = applyMutation(next, { action: 'type.create', definition }, session.actor, now);
    } else {
      for (const field of plan.missing) {
        next = applyMutation(next, { action: 'type.field.add', typeId: plan.expected.id, field: structuredClone(field) }, session.actor, now);
      }
    }
  }
  next.revision = state.revision + 1;
  next.audit.push({
    id: `audit-${crypto.randomUUID()}`, entityId: null, action: 'house.schema.install', actor: session.actor, at: now,
    description: 'Дополнена структура эксплуатационного паспорта. Фактические объекты, суммы, документы и показания не создавались.',
    current: { catalogVersion: HOUSE_OPERATIONS_CATALOG_VERSION, addedTypeIds: [...addedTypeIds], addedFields: structuredClone(addedFields) },
  });
  return { state: next, catalogVersion: HOUSE_OPERATIONS_CATALOG_VERSION, installed: true, addedTypeIds, addedFields };
}
