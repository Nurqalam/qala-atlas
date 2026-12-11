import { workspaceApiUrl, workspaceContextHeaders } from './workspace-context.ts';
import type { AktauBuilding } from './aktau-types.ts';
import { canCreateRecord } from './record-tree.ts';
import { FEATURED_HOUSE_ID } from './aktau-evidence.ts';
import type { Entity, FieldDefinition, FieldValue, Mutation, ObjectTypeDefinition, WorkspaceResponse, WorkspaceState } from './contracts.ts';
import { HOUSE_OPERATIONS_CATALOG_VERSION, houseOperationTypes, isHouseOperationsSchemaComplete } from './house-operations-catalog.ts';

type EntityMutation = Extract<Mutation, { action: 'entity.create' | 'entity.update' }>;
interface RequestOptions {
  workspace: WorkspaceResponse;
  workspaceId?: string;
  onCommitted: (response: WorkspaceResponse) => void;
  fetcher?: typeof fetch;
  signal?: AbortSignal;
}
export interface PrepareHouseRecordOptions extends RequestOptions {
  building?: AktauBuilding;
  houseId?: string;
  typeId: string;
  parentId?: string;
}

// Base form keys match the passport schema. The server's registered definition is
// authoritative at save time; imported geography and source notes are not editable here.
const baseField = (key: string, label: string, type: FieldDefinition['type'] = 'text', section: FieldDefinition['section'] = 'technical', unit?: string): FieldDefinition => ({ key, label, type, section, ...(unit ? { unit } : {}) });
export const houseRecordBaseType: ObjectTypeDefinition = {
  id: 'geo_building', label: 'Паспорт дома', plural: 'Паспорта домов', icon: 'Building2', color: '#3b82f6', version: 1, builtIn: false,
  fields: [
    baseField('year', 'Год постройки', 'number'), baseField('commissioned', 'Ввод в эксплуатацию', 'date'),
    baseField('floors', 'Этажность', 'number'), baseField('area', 'Общая площадь', 'number', 'technical', 'м²'),
    baseField('construction', 'Конструктивная схема'), baseField('walls', 'Материал стен'), baseField('roof', 'Тип кровли'),
    baseField('inspectionDate', 'Последний осмотр', 'date', 'condition'), baseField('condition', 'Состояние', 'text', 'condition'),
    baseField('defects', 'Замечания', 'text', 'condition'), baseField('facadeMaterial', 'Материал фасада', 'text', 'facade'),
    baseField('waterConnection', 'Водоснабжение', 'text', 'utilities'), baseField('heatConnection', 'Отопление', 'text', 'utilities'),
    baseField('electricCapacity', 'Выделенная мощность', 'number', 'utilities', 'кВт'), baseField('gasConnection', 'Газоснабжение', 'text', 'utilities'),
    baseField('responsibilityBoundary', 'Граница обслуживания', 'text', 'utilities'), baseField('ownerNote', 'Сведения о принадлежности', 'text', 'overview'),
  ],
};

export class HouseRecordWorkspaceError extends Error {
  status: number;
  code?: string;
  refreshed: boolean;
  constructor(message: string, status: number, code?: string, refreshed = false) {
    super(message);
    this.name = 'HouseRecordWorkspaceError';
    this.status = status;
    this.code = code;
    this.refreshed = refreshed;
  }
}

function headers(options: RequestOptions, json = true): Record<string, string> {
  const workspaceId = options.workspaceId || options.workspace.meta.workspaceId;
  return { ...(json ? { 'Content-Type': 'application/json' } : {}), ...workspaceContextHeaders({ workspaceId, membershipId: options.workspace.meta.membershipId }) };
}

function isWorkspaceResponse(value: unknown): value is WorkspaceResponse {
  if (!value || typeof value !== 'object') return false;
  const response = value as Partial<WorkspaceResponse>;
  return !!response.meta && !!response.state && Number.isSafeInteger(response.state.revision)
    && Array.isArray(response.state.entities) && Array.isArray(response.state.types);
}

async function requestWorkspace(path: string, payload: unknown, options: RequestOptions): Promise<WorkspaceResponse & { passportId?: string }> {
  options.signal?.throwIfAborted();
  const request = options.fetcher || fetch;
  const response = await request(workspaceApiUrl(path, {workspaceId: options.workspaceId || options.workspace.meta.workspaceId, membershipId: options.workspace.meta.membershipId}), { method: 'POST', headers: headers(options), body: JSON.stringify(payload), signal: options.signal });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const errorBody = body && typeof body === 'object' ? body as { error?: unknown; code?: unknown } : {};
    const message = typeof errorBody.error === 'string' ? errorBody.error : 'Не удалось сохранить запись.';
    const code = typeof errorBody.code === 'string' ? errorBody.code : undefined;
    let refreshed = false;
    if (response.status === 409) {
      // Refresh for the next explicit save; never replay a write automatically.
      try {
        const refresh = await request(workspaceApiUrl('/api/workspace', {workspaceId: options.workspaceId || options.workspace.meta.workspaceId, membershipId: options.workspace.meta.membershipId}), { method: 'GET', headers: headers(options, false), cache: 'no-store', signal: options.signal });
        const latest: unknown = await refresh.json();
        if (refresh.ok && isWorkspaceResponse(latest)) { options.onCommitted(latest); refreshed = true; }
      } catch (error) {
        if (options.signal?.aborted) throw error;
      }
    }
    throw new HouseRecordWorkspaceError(message, response.status, code, refreshed);
  }
  if (!isWorkspaceResponse(body)) throw new HouseRecordWorkspaceError('Сервер вернул неполный ответ. Обновите карточку перед повторным сохранением.', 502);
  options.onCommitted(body);
  return body;
}

/** Finds the persisted house without copying geometric estimates into technical fields. */
export function resolveHouseRecordHouseId(state: Pick<WorkspaceState, 'entities'>, houseId?: string, building?: AktauBuilding): string | undefined {
  if (houseId && state.entities.some(entity => entity.id === houseId)) return houseId;
  return building ? state.entities.find(entity => entity.data.geo_source_id === building.id)?.id : undefined;
}

/** Only descendants of this house may become the parent of a newly entered record. */
export function getHouseRecordParents(state: Pick<WorkspaceState, 'entities'>, houseId: string | undefined, typeId: string): Entity[] {
  if (!houseId || !state.entities.some(entity => entity.id === houseId)) return [];
  const ids = new Set([houseId]);
  for (let changed = true; changed;) {
    changed = false;
    for (const entity of state.entities) if (entity.parentId && ids.has(entity.parentId) && !ids.has(entity.id) && !['building', 'geo_building'].includes(entity.typeId)) { ids.add(entity.id); changed = true; }
  }
  return state.entities.filter(entity => ids.has(entity.id) && (typeId !== 'hop_estimate_line' || entity.typeId === 'hop_estimate'));
}

/** Retain explicit null, zero and false while dropping keys outside the selected schema. */
export function filterHouseRecordData(data: Record<string, FieldValue> | undefined, definition: ObjectTypeDefinition | undefined): Record<string, FieldValue> {
  if (!data || !definition) return {};
  const result: Record<string, FieldValue> = {};
  for (const field of definition.fields) if (Object.prototype.hasOwnProperty.call(data, field.key)) result[field.key] = data[field.key];
  return result;
}

/** Prepares a submitted record or an explicitly requested house module. Each successful step is published immediately. */
export async function prepareHouseRecordWorkspace(options: PrepareHouseRecordOptions): Promise<{ workspace: WorkspaceResponse; houseId: string }> {
  let workspace = options.workspace;
  if (!workspace.meta.canWrite) throw new HouseRecordWorkspaceError('Нет полномочий на добавление записи.', 403);
  if (!(workspace.meta.isOwner || workspace.meta.role === 'owner')) {
    const rootId = resolveHouseRecordHouseId(workspace.state, options.houseId, options.building);
    const parentId = options.parentId || rootId;
    if (!rootId || !parentId || !canCreateRecord(workspace.meta, parentId, options.typeId)
      || !getHouseRecordParents(workspace.state, rootId, options.typeId).some(entity => entity.id === parentId)
      || !workspace.state.types.some(type => type.id === options.typeId)) {
      throw new HouseRecordWorkspaceError('Добавление этой записи недоступно для выбранного объекта.', 403);
    }
    return { workspace, houseId: rootId };
  }
  const knownType = workspace.state.types.find(type => type.id === options.typeId) || houseOperationTypes.find(type => type.id === options.typeId)
    || (options.building && ['building', 'geo_building'].includes(options.typeId) ? houseRecordBaseType : undefined);
  if (!knownType) throw new HouseRecordWorkspaceError('Форма этого объекта недоступна.', 422);
  const commit = (next: WorkspaceResponse) => { workspace = next; options.onCommitted(next); };
  let houseId = resolveHouseRecordHouseId(workspace.state, options.houseId, options.building);
  if (!houseId) {
    if (!options.building) throw new HouseRecordWorkspaceError('Не выбран дом для этой записи.', 422);
    const featured = options.building.id === FEATURED_HOUSE_ID;
    const next = await requestWorkspace(featured ? '/api/geo/dossier' : '/api/geo/passports', {
      ...(featured ? { dossierId: 'green-plaza-8' } : { featureId: options.building.id }),
      expectedRevision: workspace.state.revision,
    }, { ...options, workspace, onCommitted: commit });
    houseId = next.passportId || resolveHouseRecordHouseId(workspace.state, undefined, options.building);
    if (!houseId || !workspace.state.entities.some(entity => entity.id === houseId)) throw new HouseRecordWorkspaceError('Не удалось определить дом. Обновите карточку.', 502);
  }
  if (houseOperationTypes.some(type => type.id === options.typeId) && !isHouseOperationsSchemaComplete(workspace.state.types)) {
    await requestWorkspace('/api/house/schema', {
      catalogVersion: HOUSE_OPERATIONS_CATALOG_VERSION, expectedRevision: workspace.state.revision,
    }, { ...options, workspace, onCommitted: commit });
  }
  return { workspace, houseId };
}

export async function submitHouseRecordMutation(mutation: EntityMutation, options: RequestOptions): Promise<WorkspaceResponse> {
  return requestWorkspace('/api/workspace', mutation, options);
}
