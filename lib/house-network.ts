import type { Entity, EntityStatus, Relation, WorkspaceState } from './contracts.ts';
import { getHousePassportAssetKind, getHousePassportResource, type HousePassportResource } from './house-passport-navigation.ts';
import type { SyntheticMapFeature } from './caspian-map.ts';
import { syntheticLineLength } from './caspian-map.ts';

export const HOUSE_NETWORK_RESOURCE_LABELS: Record<HousePassportResource | 'other', string> = {
  water: 'Вода', sewer: 'Канализация', heating: 'Отопление', electric: 'Электроснабжение',
  gas: 'Газ', ventilation: 'Вентиляция', telecom: 'Связь', other: 'Прочее',
};
export const HOUSE_NETWORK_RELATION_LABELS: Record<Relation['type'], string> = {
  supplies: 'Снабжает', maintains: 'Обслуживает', owns: 'Владеет', measures: 'Измеряет',
  located: 'Расположен в', adjacent: 'Соседствует с', serves: 'Оказывает услуги',
};
export type HouseNetworkValidity = 'current' | 'future' | 'ended' | 'undated' | 'invalid';
export interface HouseNetworkNode {
  id: string; name: string; typeId: string; typeLabel: string; kind: 'house' | 'facility' | 'equipment' | 'organization';
  scope: 'house' | 'shared' | 'related'; status: EntityStatus; resource: HousePassportResource | null;
  location: string; boundary: string; attributes: Array<{ label: string; value: string }>;
  relatedRecordIds: string[];
  mapId?: string;
}
export interface HouseNetworkEdge extends Relation { validity: HouseNetworkValidity }
export interface HouseNetworkModel {
  nodes: HouseNetworkNode[]; edges: HouseNetworkEdge[]; equipmentIds: string[];
  totalEquipment: number; totalNodes: number; totalEdges: number; truncated: boolean;
}
export interface HouseNetworkOptions {
  resource?: HousePassportResource | 'other'; kind?: 'meters' | 'lifts';
  today?: string; maxNodes?: number; maxEdges?: number;
  mappedFeatures?: ReadonlyMap<string, SyntheticMapFeature>;
}
const engineeringTypes = new Set(['network', 'equipment', 'meter', 'lift', 'hop_network_asset', 'hop_meter_point', 'hop_lift_asset']);
const houseTypes = new Set(['building', 'geo_building']);
const siteTypes = new Set([...houseTypes, 'facility']);
const typeLabels: Record<string, string> = { network: 'Участок сети', equipment: 'Оборудование', meter: 'Прибор учёта', lift: 'Лифт', hop_network_asset: 'Элемент сети', hop_meter_point: 'Узел учёта', hop_lift_asset: 'Досье лифта', building: 'Дом', geo_building: 'Здание', facility: 'Отдельное здание или узел', organization: 'Организация' };
const textValue = (value: unknown): string => typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
const validDate = (value: string | undefined) => !!value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;

export function getHouseNetworkValidity(relation: Pick<Relation, 'validFrom' | 'validTo'>, today?: string): HouseNetworkValidity {
  const from = relation.validFrom, to = relation.validTo;
  if (!from && !to) return 'undated';
  if ((from && !validDate(from)) || (to && !validDate(to)) || (from && to && from > to) || !validDate(today)) return 'invalid';
  if (from && today! < from) return 'future';
  if (to && today! > to) return 'ended';
  return 'current';
}

/** Returns only a projection of engineering data, never finances or arbitrary entity fields. */
function projectNode(entity: Entity, state: Pick<WorkspaceState, 'entities' | 'types'>, scope: HouseNetworkNode['scope'], relatedRecordIds: string[], feature?: SyntheticMapFeature): HouseNetworkNode {
  const kind = houseTypes.has(entity.typeId) ? 'house' : entity.typeId === 'facility' ? 'facility' : entity.typeId === 'organization' ? 'organization' : 'equipment';
  const definition = state.types.find(type => type.id === entity.typeId);
  const attributes: HouseNetworkNode['attributes'] = [];
  if (kind === 'equipment') {
    for (const [key, label, unit] of [['serial', 'Номер', ''], ['model', 'Модель', ''], ['length', 'Длина', 'м'], ['diameter', 'Диаметр', 'мм'], ['material', 'Материал', ''], ['capacity', 'Параметры', '']] as const) {
      const field = definition?.fields.find(item => item.key === key);
      if (field?.section === 'finance') continue;
      if (key === 'length' && feature?.kind === 'network' && 'path' in feature) {
        attributes.push({ label: 'Длина по схеме', value: new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(syntheticLineLength(feature.path)) + ' м' });
        continue;
      }
      const value = textValue(entity.data[key]);
      const valueUnit = field?.unit ?? unit;
      if (value) attributes.push({ label: field?.label || label, value: value + (valueUnit ? ' ' + valueUnit : '') });
    }
  }
  return {
    id: entity.id, name: entity.name, typeId: entity.typeId,
    typeLabel: definition?.label || typeLabels[entity.typeId] || 'Оборудование',
    kind, scope, status: entity.status, resource: kind === 'equipment' ? getHousePassportResource(entity, state) : null,
    location: kind === 'equipment' ? textValue(entity.data.location) : kind === 'house' || kind === 'facility' ? entity.address : '',
    boundary: kind === 'equipment' ? textValue(entity.data.responsibilityBoundary) || textValue(entity.data.boundary) || textValue(entity.data.coverage) : '',
    attributes, relatedRecordIds, ...(feature ? { mapId: feature.id } : {}),
  };
}

/**
 * One site, its descendants and one explicit engineering hop define the boundary.
 * Related sites and organizations are endpoints. They never expand the graph.
 * The caller supplies its permission-filtered workspace; missing endpoints stay absent.
 */
export function getHouseNetwork(state?: Pick<WorkspaceState, 'entities' | 'relations' | 'types'>, houseId?: string, options: HouseNetworkOptions = {}): HouseNetworkModel {
  const empty: HouseNetworkModel = { nodes: [], edges: [], equipmentIds: [], totalEquipment: 0, totalNodes: 0, totalEdges: 0, truncated: false };
  if (!state || !houseId) return empty;
  const byId = new Map(state.entities.map(entity => [entity.id, entity]));
  const house = byId.get(houseId);
  if (!house || !siteTypes.has(house.typeId)) return empty;
  const children = new Map<string, Entity[]>();
  for (const entity of state.entities) if (entity.parentId) { const list = children.get(entity.parentId) || []; list.push(entity); children.set(entity.parentId, list); }
  const owned = new Set<string>([houseId]), queue = [houseId];
  for (let index = 0; index < queue.length; index++) for (const child of children.get(queue[index]) || []) if (!owned.has(child.id) && !siteTypes.has(child.typeId)) { owned.add(child.id); queue.push(child.id); }
  const aliases = new Map<string, string>(), related = new Map<string, string[]>();
  for (const entity of state.entities) {
    if (!owned.has(entity.id)) continue;
    const type = entity.typeId === 'hop_lift_asset' ? 'lift' : entity.typeId === 'hop_meter_point' ? 'meter' : null;
    if (!type) continue;
    const reference = type === 'lift' ? entity.data.liftReference || entity.parentId : entity.data.meterReference;
    if (typeof reference !== 'string' || !owned.has(reference) || byId.get(reference)?.typeId !== type) continue;
    aliases.set(entity.id, reference);
    const links = related.get(reference) || [];
    links.push(entity.id);
    related.set(reference, links);
  }
  const houseEquipment = new Set(state.entities.filter(entity => owned.has(entity.id) && engineeringTypes.has(entity.typeId) && !aliases.has(entity.id)).map(entity => entity.id));
  const anchors = new Set([houseId, ...houseEquipment]);
  const equipment = new Set(houseEquipment);
  const validRelations = state.relations.flatMap(relation => {
    const fromId = aliases.get(relation.fromId) || relation.fromId, toId = aliases.get(relation.toId) || relation.toId;
    return fromId !== toId && byId.has(fromId) && byId.has(toId) ? [{ ...relation, fromId, toId }] : [];
  });
  for (const relation of validRelations) {
    const other = anchors.has(relation.fromId) ? byId.get(relation.toId) : anchors.has(relation.toId) ? byId.get(relation.fromId) : undefined;
    if (other && engineeringTypes.has(other.typeId)) equipment.add(other.id);
  }
  const matches = (entity: Entity) => {
    if (options.resource) { const resource = getHousePassportResource(entity, state); if (options.resource === 'other' ? resource !== null : resource !== options.resource) return false; }
    const kind = getHousePassportAssetKind(entity);
    return !options.kind || (options.kind === 'meters' ? kind === 'meter' : kind === 'lift');
  };
  const selectedEquipment = [...equipment].filter(id => matches(byId.get(id)!));
  const equipmentSet = new Set(selectedEquipment);
  const included = new Set<string>([houseId, ...selectedEquipment]);
  for (const relation of validRelations) {
    const other = equipmentSet.has(relation.fromId) ? byId.get(relation.toId) : equipmentSet.has(relation.toId) ? byId.get(relation.fromId) : undefined;
    if (other && (siteTypes.has(other.typeId) || other.typeId === 'organization')) included.add(other.id);
  }
  const entities = [...included].map(id => byId.get(id)!).sort((a, b) => (a.id === houseId ? -1 : b.id === houseId ? 1 : Number(!owned.has(a.id)) - Number(!owned.has(b.id)) || a.name.localeCompare(b.name, 'ru') || a.id.localeCompare(b.id)));
  const maxNodes = Math.min(1000, Math.max(8, options.maxNodes ?? 240));
  const maxEdges = Math.min(2000, Math.max(8, options.maxEdges ?? 500));
  const kept = entities.slice(0, maxNodes), keptIds = new Set(kept.map(entity => entity.id));
  const edges = validRelations.filter(relation => included.has(relation.fromId) && included.has(relation.toId) && (equipmentSet.has(relation.fromId) || equipmentSet.has(relation.toId)));
  const keptEdges = edges.filter(edge => keptIds.has(edge.fromId) && keptIds.has(edge.toId)).slice(0, maxEdges);
  return {
    nodes: kept.map(entity => projectNode(entity, state, owned.has(entity.id) ? 'house' : engineeringTypes.has(entity.typeId) ? 'shared' : 'related',
      related.get(entity.id) || [], options.mappedFeatures?.get(entity.id))),
    edges: keptEdges.map(edge => ({ ...edge, validity: getHouseNetworkValidity(edge, options.today) })),
    equipmentIds: selectedEquipment.filter(id => keptIds.has(id)), totalEquipment: selectedEquipment.length,
    totalNodes: entities.length, totalEdges: edges.length, truncated: kept.length !== entities.length || keptEdges.length !== edges.length,
  };
}

export function getHouseNetworkConnections(model: HouseNetworkModel, nodeId: string) {
  return { incoming: model.edges.filter(edge => edge.toId === nodeId), outgoing: model.edges.filter(edge => edge.fromId === nodeId) };
}
