import type { Entity, ObjectTypeDefinition, Relation, SectionKey, WorkspaceState } from './contracts.ts';
import type { AktauBuilding, AktauDataset, MapBounds, MapPoint } from './aktau-types.ts';
import { cityGeography } from './city-geography.ts';

export const syntheticResources = ['water', 'sewer', 'heating', 'electric', 'gas', 'ventilation', 'telecom'] as const;
export type SyntheticResource = typeof syntheticResources[number];
export type SyntheticBuildingKind = 'house' | 'shop' | 'office' | 'utility';
export type SyntheticPointKind = 'node' | 'meter' | 'lift' | 'equipment';
export type SyntheticLayerKey = SyntheticResource | 'stormwater' | 'equipment' | 'meter' | 'lift' | 'unclassified';
export type SyntheticMapKind = SyntheticBuildingKind | SyntheticPointKind | 'plot' | 'territory' | 'path' | 'network';
export interface SyntheticRoof {
  kind: 'gable';
  rise: number;
  axis: 'x' | 'z';
  color: string;
}
interface RelatedRecord {
  entityId: string;
  relation: Relation['type'] | 'part';
  direction: 'incoming' | 'outgoing';
}
interface FeatureIdentity {
  id: string;
  entityId: string;
  name: string;
  address: string;
  description: string;
  center: MapPoint;
  bounds: MapBounds;
  coordinates: [number, number];
  height: number;
  levels: number | null;
  area: number;
  floorArea?: number;
  updatedAt: string;
  datasetKind: 'training' | 'legacy-training';
  links: RelatedRecord[];
}
interface EngineeringGeometry {
  resource?: SyntheticResource;
  subtype?: 'stormwater';
  elevation: number;
}
interface IndoorGeometry {
  floor?: number;
  insideId?: string;
}
type BuildingShape = { kind: SyntheticBuildingKind; polygon: MapPoint[]; roof?: SyntheticRoof };
type AreaShape = { kind: 'plot' | 'territory'; polygon: MapPoint[] };
type RoadShape = { kind: 'path'; polygon: MapPoint[] } | { kind: 'path'; path: MapPoint[]; length: number };
type NetworkShape = (
  { kind: 'network'; path: MapPoint[]; length: number; endpointIds?: [string, string] } & IndoorGeometry
  | { kind: 'network'; polygon: MapPoint[] }
) & EngineeringGeometry;
type PointShape = { kind: SyntheticPointKind; point: MapPoint; stops?: number } & EngineeringGeometry & IndoorGeometry;
type FeatureShape = BuildingShape | AreaShape | RoadShape | NetworkShape | PointShape;
export type SyntheticMapFeature = FeatureIdentity & FeatureShape;
export interface SyntheticMapResponse { schemaVersion: 1; revision: number; features: SyntheticMapFeature[] }

export const syntheticKindLabels: Record<SyntheticMapKind, string> = {
  house: 'Жилой дом', shop: 'Магазин', office: 'Офис юрлица', utility: 'Технический узел',
  plot: 'Участок', territory: 'Общая территория', path: 'Проезд или маршрут', network: 'Трасса',
  node: 'Инженерный узел', meter: 'Прибор учёта', lift: 'Лифт', equipment: 'Оборудование',
};
export const syntheticLayerStyle: Record<SyntheticLayerKey, { name: string; color: string }> = {
  water: { name: 'Водоснабжение', color: '#197ac1' },
  sewer: { name: 'Канализация', color: '#9c5840' },
  stormwater: { name: 'Ливневое водоотведение', color: '#167a76' },
  heating: { name: 'Теплоснабжение', color: '#bd4547' },
  electric: { name: 'Электроснабжение', color: '#986116' },
  gas: { name: 'Газоснабжение', color: '#8c8521' },
  telecom: { name: 'Связь', color: '#7354b0' },
  ventilation: { name: 'Вентиляция и HVAC', color: '#1d8270' },
  meter: { name: 'Приборы учёта', color: '#33588c' },
  lift: { name: 'Лифты', color: '#883986' },
  equipment: { name: 'Узлы и оборудование', color: '#515f79' },
  unclassified: { name: 'Прежняя схемная сеть', color: '#407481' },
};
const buildingKinds = new Set<string>(['house', 'shop', 'office', 'utility']);
const pointKinds = new Set<string>(['node', 'meter', 'lift', 'equipment']);
const knownResources = new Set<string>(syntheticResources);
const origin: [number, number] = [51.17, 43.65];
export function syntheticCoordinates(point: MapPoint): [number, number] {
  const rad = Math.PI / 180, radius = 6_378_137;
  return [origin[0] + point[0] / (rad * radius * Math.cos(origin[1] * rad)), origin[1] - point[1] / (rad * radius)];
}
export function syntheticArea(ring: MapPoint[]): number {
  return Math.abs(ring.reduce((sum, p, i) => {
    const next = ring[(i + 1) % ring.length];
    return sum + p[0] * next[1] - next[0] * p[1];
  }, 0)) / 2;
}
export function syntheticLineLength(path: MapPoint[]): number {
  return path.slice(1).reduce((sum, point, i) => sum + Math.hypot(point[0] - path[i][0], point[1] - path[i][1]), 0);
}
function coordinatePoint(value: unknown): value is MapPoint {
  return Array.isArray(value) && value.length === 2 && value.every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 100_000);
}
function distance(a: MapPoint, b: MapPoint) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}
function points(value: unknown, closed: boolean): value is MapPoint[] {
  return Array.isArray(value) && value.length >= (closed ? 4 : 2)
    && value.length <= 256 && value.every(coordinatePoint)
    && (!closed || distance(value[0], value[value.length - 1]) === 0);
}
function roofShape(value: unknown, height: number, polygon: MapPoint[]): SyntheticRoof | undefined {
  if (!value || typeof value !== 'object') return;
  const { kind, rise, axis, color } = value as Record<string, unknown>;
  if (kind !== 'gable' || typeof rise !== 'number' || !Number.isFinite(rise) || rise <= 0 || rise >= height
      || axis !== 'x' && axis !== 'z' || typeof color !== 'string' || !/^#[0-9a-f]{6}$/iu.test(color)) return;
  const corners = polygon.slice(0, -1);
  if (corners.length !== 4 || new Set(corners.map(p => p[0])).size !== 2 || new Set(corners.map(p => p[1])).size !== 2
      || !corners.every((p, i) => p[0] === polygon[i + 1][0] || p[1] === polygon[i + 1][1])) return;
  return { kind, rise, axis, color };
}
function shapeFromRecord(value: Record<string, unknown>, height: number, legacy: boolean): FeatureShape | null {
  const { kind, polygon, path, point, resource, elevation, subtype, floor } = value;
  if (typeof kind !== 'string') return null;
  if (floor !== undefined && (typeof floor !== 'number' || !Number.isInteger(floor) || floor < 0 || floor > 49)) return null;
  const indoor = typeof floor === 'number' ? { floor } : {};
  const engineering: EngineeringGeometry = {
    resource: typeof resource === 'string' && knownResources.has(resource) ? resource as SyntheticResource : undefined,
    elevation: typeof elevation === 'number' && Number.isFinite(elevation) && Math.abs(elevation) <= 150 ? elevation : 0,
    subtype: resource === 'sewer' && subtype === 'stormwater' ? 'stormwater' : undefined,
  };
  if (pointKinds.has(kind) && coordinatePoint(point)) {
    const stops = kind === 'lift' && typeof value.stops === 'number' && Number.isInteger(value.stops) && value.stops >= 1 && value.stops <= 50 ? value.stops : undefined;
    return { kind: kind as SyntheticPointKind, point, stops, ...indoor, ...engineering };
  }
  if ((kind === 'path' || kind === 'network') && points(path, false)) {
    const length = syntheticLineLength(path);
    if (length <= 0) return null;
    if (kind === 'network') return engineering.resource || legacy ? { kind, path, length, ...indoor, ...engineering } : null;
    return { kind, path, length };
  }
  if (!points(polygon, true) || syntheticArea(polygon) <= 0) return null;
  if (buildingKinds.has(kind)) {
    const roof = roofShape(value.roof, height, polygon);
    return { kind: kind as SyntheticBuildingKind, polygon, ...(roof ? { roof } : {}) };
  }
  if (kind === 'plot' || kind === 'territory') return { kind, polygon };
  if (kind === 'path') return { kind, polygon };
  return kind === 'network' && legacy ? { kind, polygon, ...engineering } : null;
}
function registered(type: ObjectTypeDefinition, key: string, read: (id: string, section: SectionKey) => boolean, entity: Entity): boolean {
  const fields = type.fields.filter(f => f.key === key);
  return fields.length === 1 && fields[0].type === 'text' && read(entity.id, fields[0].section);
}
export function hasTrainingClassification(entity: Entity, type: ObjectTypeDefinition | undefined, read: (id: string, section: SectionKey) => boolean): boolean {
  return entity.data.geo_dataset_kind === 'training' && !!type && registered(type,'geo_dataset_kind',read,entity);
}
const canReadFeature = (read: (id: string, section: SectionKey) => boolean, id: string) => read(id, 'overview') && read(id, 'technical');
function relationActive(relation: Relation, now: string) {
  const day = now.slice(0, 10);
  return (!relation.validFrom || relation.validFrom.slice(0, 10) <= day)
    && (!relation.validTo || relation.validTo.slice(0, 10) >= day);
}
export function isSyntheticBuilding(feature: SyntheticMapFeature): feature is FeatureIdentity & BuildingShape {
  return buildingKinds.has(feature.kind);
}
export const isSyntheticPoint = (feature: SyntheticMapFeature): feature is FeatureIdentity & PointShape => 'point' in feature;
export function isSyntheticIndoor(feature: SyntheticMapFeature): feature is SyntheticMapFeature & IndoorGeometry {
  return 'floor' in feature && typeof feature.floor === 'number';
}

export function syntheticLayerKey(feature: SyntheticMapFeature): SyntheticLayerKey | undefined {
  if (feature.kind === 'meter' || feature.kind === 'lift') return feature.kind;
  if (!('elevation' in feature)) return;
  return feature.subtype ?? feature.resource ?? (feature.kind === 'network' ? 'unclassified' : 'equipment');
}

/** The overlay is assembled from the same authorized records and relationships as the
 * workspace, with a second field-level and topology boundary for actual coordinates. */
export function projectSyntheticMap(state: WorkspaceState, read: (id: string, section: SectionKey) => boolean, now = new Date().toISOString()): SyntheticMapResponse {
  const types = new Map(state.types.map(t => [t.id, t])), entities = new Map(state.entities.map(entity => [entity.id, entity]));
  const candidates = new Map<string, SyntheticMapFeature>();
  for (const entity of state.entities) {
    if (!canReadFeature(read, entity.id)) continue;
    const type = types.get(entity.typeId);
    if (!type || !registered(type, 'geo_synthetic_geometry', read, entity) || !registered(type, 'geo_source_id', read, entity)) continue;
    const source = entity.data.geo_source_id, raw = entity.data.geo_synthetic_geometry;
    if (source !== `synthetic:caspian-v028:${entity.id}` || typeof raw !== 'string' || raw.length > 30_000) continue;
    const legacy = entity.data.geo_dataset_kind === undefined;
    if (!legacy && !hasTrainingClassification(entity,type,read)) continue;
    const geography = cityGeography(entity, type, read);
    if (!geography.coordinates) continue;
    let geometry: Record<string, unknown>;
    try { geometry = JSON.parse(raw); } catch { continue; }
    if (!geometry || typeof geometry !== 'object') continue;
    const { height, levels } = geometry;
    if (typeof height !== 'number' || !Number.isFinite(height) || height < 0 || height > 150
      || levels !== null && (typeof levels !== 'number' || !Number.isInteger(levels) || levels < 0 || levels > 50)) continue;
    const shape = shapeFromRecord(geometry, height, legacy);
    if (!shape) continue;
    const vertices = 'point' in shape ? [shape.point] : 'path' in shape ? shape.path : shape.polygon;
    const bounds: MapBounds = [
      Math.min(...vertices.map(p => p[0])), Math.min(...vertices.map(p => p[1])),
      Math.max(...vertices.map(p => p[0])), Math.max(...vertices.map(p => p[1])),
    ];
    const center: MapPoint = [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
    const coordinates = syntheticCoordinates(center);
    if (geography.coordinates.some((n, i) => Math.abs(n - coordinates[i]) > 0.00001)) continue;
    const area = 'polygon' in shape ? syntheticArea(shape.polygon) : 0;
    const floorAreaField = type.fields.find(field => field.key === 'area' && field.type === 'number');
    const candidateFloorArea = floorAreaField && read(entity.id, floorAreaField.section) ? entity.data.area : undefined;
    const floorArea = buildingKinds.has(shape.kind) && typeof candidateFloorArea === 'number'
      && Number.isFinite(candidateFloorArea) && candidateFloorArea > 0 ? candidateFloorArea : undefined;
    candidates.set(entity.id, {
      ...shape, id: source, entityId: entity.id, name: entity.name, address: entity.address, description: entity.description.slice(0,600), center, bounds,
      coordinates: geography.coordinates, height, levels, area, floorArea, updatedAt: entity.updatedAt,
      datasetKind: legacy ? 'legacy-training' : 'training', links: [],
    });
  }
  const active = state.relations.filter(relation => relationActive(relation, now));
  const incoming = new Map<string, string[]>(), outgoing = new Map<string, string[]>();
  const add = (index: Map<string, string[]>, key: string, id: string) => {
    const matches = index.get(key);
    if (matches) matches.push(id);
    else index.set(key, [id]);
  };
  for (const relation of active) {
    if (relation.type !== 'supplies') continue;
    add(incoming, relation.toId, relation.fromId);
    add(outgoing, relation.fromId, relation.toId);
  }
  for (const feature of candidates.values()) {
    if (feature.kind !== 'network' || feature.datasetKind !== 'training' || !('path' in feature)) continue;
    const resource = feature.resource, subtype = feature.subtype;
    const matchingPoint = (ids: string[], at: MapPoint) => ids.flatMap(id => {
      const endpoint = candidates.get(id);
      return endpoint && isSyntheticPoint(endpoint) && endpoint.resource === resource
        && endpoint.subtype === subtype && distance(endpoint.point, at) <= 0.05 ? [endpoint] : [];
    });
    const starts = matchingPoint(incoming.get(feature.entityId) ?? [], feature.path[0]);
    const ends = matchingPoint(outgoing.get(feature.entityId) ?? [], feature.path.at(-1)!);
    if (starts.length !== 1 || ends.length !== 1 || starts[0].entityId === ends[0].entityId) {
      candidates.delete(feature.entityId);
    } else if (read(feature.entityId,'relations') && read(starts[0].entityId,'relations') && read(ends[0].entityId,'relations')) {
      feature.endpointIds = [starts[0].entityId, ends[0].entityId];
    }
  }
  for (const feature of candidates.values()) {
    if (isSyntheticIndoor(feature)) {
      const visited = new Set([feature.entityId]);
      let parentId = entities.get(feature.entityId)?.parentId;
      while (parentId && !visited.has(parentId)) {
        const candidate = candidates.get(parentId);
        if (candidate && isSyntheticBuilding(candidate)) { feature.insideId = parentId; break; }
        visited.add(parentId);
        parentId = entities.get(parentId)?.parentId;
      }
      if (!feature.insideId) delete feature.floor;
    }
  }
  for (const relation of active) {
    if (!read(relation.fromId, 'relations') || !read(relation.toId, 'relations')
        || !read(relation.fromId, 'overview') || !read(relation.toId, 'overview')) continue;
    candidates.get(relation.fromId)?.links.push({ entityId: relation.toId, direction: 'outgoing', relation: relation.type });
    candidates.get(relation.toId)?.links.push({ entityId: relation.fromId, direction: 'incoming', relation: relation.type });
  }
  for (const child of entities.values()) {
    const parent = child.parentId;
    if (!parent || !read(parent, 'overview') || !read(child.id, 'overview')) continue;
    candidates.get(child.id)?.links.push({ entityId: parent, relation: 'part', direction: 'outgoing' });
    candidates.get(parent)?.links.push({ entityId: child.id, relation: 'part', direction: 'incoming' });
  }
  return { schemaVersion: 1, revision: state.revision, features: [...candidates.values()] };
}

/** Only the four building uses are passed into the existing building extrusion
 * pipeline. Plots, paths and utilities have separate render and pick geometry. */
export function syntheticBuildings(features: SyntheticMapFeature[]): AktauBuilding[] {
  return features.filter(isSyntheticBuilding).map(feature => ({
    id: feature.id, entityId: feature.entityId, syntheticKind: feature.kind, kind: feature.kind,
    name: feature.name, address: feature.address, polygons: [[feature.polygon]], center: feature.center,
    bounds: feature.bounds, coordinates: feature.coordinates, height: Math.max(feature.height, .32), minHeight: .22,
    heightSource: 'assumed', levels: feature.levels, area: feature.area, roof: feature.roof,
    sourceUrl: '', sourceUpdatedAt: feature.updatedAt,
  }));
}
/** Transient renderer view. The attributed city dataset and statistics stay intact. */
export function syntheticSceneDataset(dataset: AktauDataset, features: SyntheticMapFeature[]): AktauDataset {
  const buildings = syntheticBuildings(features);
  return buildings.length ? { ...dataset, buildings: [...dataset.buildings, ...buildings] } : dataset;
}
export function syntheticBounds(features: SyntheticMapFeature[], padding = 35): MapBounds | null {
  if (!features.length) return null;
  return [
    Math.min(...features.map(f => f.bounds[0])) - padding, Math.min(...features.map(f => f.bounds[1])) - padding,
    Math.max(...features.map(f => f.bounds[2])) + padding, Math.max(...features.map(f => f.bounds[3])) + padding,
  ];
}

