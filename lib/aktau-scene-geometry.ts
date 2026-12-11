import type { AktauBuilding, MapBounds, MapPoint, MapPolygon } from './aktau-types.ts';
import { isSyntheticBuilding, isSyntheticIndoor, isSyntheticPoint, syntheticLayerKey, type SyntheticLayerKey, type SyntheticMapFeature } from './caspian-map.ts';

export interface MapView { center: MapPoint; scale: number; yaw: number; mode: '2d' | '3d' }
export interface ScreenSize { width: number; height: number }
export interface TriangleRange { end: number; id: string }

export function boundsIntersect(a: MapBounds, b: MapBounds): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}
export function polygonBounds(polygons: MapPolygon[]): MapBounds {
  const bounds: MapBounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const polygon of polygons) for (const ring of polygon) for (const [x, z] of ring) {
    bounds[0] = Math.min(bounds[0], x); bounds[1] = Math.min(bounds[1], z);
    bounds[2] = Math.max(bounds[2], x); bounds[3] = Math.max(bounds[3], z);
  }
  return bounds;
}
export function pointInRing(point: MapPoint, ring: MapPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[j], b = ring[i];
    const cross = (point[0] - a[0]) * (b[1] - a[1]) - (point[1] - a[1]) * (b[0] - a[0]);
    if (Math.abs(cross) < 1e-7 && point[0] >= Math.min(a[0], b[0]) - 1e-7 && point[0] <= Math.max(a[0], b[0]) + 1e-7 && point[1] >= Math.min(a[1], b[1]) - 1e-7 && point[1] <= Math.max(a[1], b[1]) + 1e-7) return true;
    if ((a[1] > point[1]) !== (b[1] > point[1]) && point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}
export function pointInPolygon(point: MapPoint, polygon: MapPolygon): boolean {
  return !!polygon[0] && pointInRing(point, polygon[0]) && !polygon.slice(1).some(hole => pointInRing(point, hole));
}
export function buildingHeight(building: AktauBuilding, showEstimated: boolean): number {
  return !showEstimated && building.heightSource === 'assumed' ? .6 : building.height;
}
export interface RoofVertex { point: MapPoint; height: number }
export function gableFaces(building: AktauBuilding, showEstimated: boolean): Array<{ vertices: RoofVertex[]; roof: boolean }> {
  if (!building.roof || !showEstimated && building.heightSource === 'assumed') return [];
  const [x0,z0,x1,z1] = building.bounds, top = building.height, eave = top - building.roof.rise;
  const vertex = (x: number, z: number, height = eave): RoofVertex => ({ point: [x,z], height });
  const a = vertex(x0,z0), b = vertex(x1,z0), c = vertex(x1,z1), d = vertex(x0,z1);
  const alongX = building.roof.axis === 'x';
  const middleX = (x0+x1)/2, middleZ = (z0+z1)/2;
  const p = alongX ? vertex(x0,middleZ,top) : vertex(middleX,z0,top);
  const q = alongX ? vertex(x1,middleZ,top) : vertex(middleX,z1,top);
  return alongX
    ? [{ vertices:[a,b,q,p], roof:true }, { vertices:[p,q,c,d], roof:true }, { vertices:[a,p,d], roof:false }, { vertices:[b,c,q], roof:false }]
    : [{ vertices:[a,p,q,d], roof:true }, { vertices:[p,b,c,q], roof:true }, { vertices:[a,b,p], roof:false }, { vertices:[d,q,c], roof:false }];
}

export interface SyntheticVisibility {
  buildings: boolean;
  roads: boolean;
  areas: boolean;
  enabledLayers: ReadonlySet<SyntheticLayerKey>;
  engineeringDepth: 'all' | 'above' | 'below';
  interior?: { entityId: string; floor: number | 'all' };
  explicitlyRevealedId?: string;
}

export function visibleSyntheticFeature(feature: SyntheticMapFeature, view: SyntheticVisibility): boolean {
  if (isSyntheticBuilding(feature)) return view.buildings;
  if (feature.kind === 'plot' || feature.kind === 'territory') return view.areas;
  if (feature.kind === 'path') return view.roads;
  const layer = syntheticLayerKey(feature);
  if (layer && !view.enabledLayers.has(layer)) return false;
  if (isSyntheticIndoor(feature) && feature.insideId) {
    const inside = view.interior;
    return !!inside && inside.entityId === feature.insideId
      && (inside.floor === 'all' || feature.floor === inside.floor
        || isSyntheticPoint(feature) && feature.kind === 'lift' && !!feature.stops && inside.floor >= (feature.floor ?? 0) && inside.floor < (feature.floor ?? 0) + feature.stops);
  }
  return feature.id === view.explicitlyRevealedId || view.engineeringDepth === 'all'
    || ('elevation' in feature && (feature.elevation < 0 ? view.engineeringDepth === 'below' : view.engineeringDepth === 'above'));
}

/** A negative schematic elevation is drawn above the map surface as a dash rather
 * than occluded by land/water. The signed value remains available in the card. */
export function syntheticDrawElevation(feature: SyntheticMapFeature, view: SyntheticVisibility, mode: '2d' | '3d'): number {
  // Separate nested land surfaces in both renderers without changing their stored elevations.
  if (feature.kind === 'plot') return .14;
  if (feature.kind === 'territory') return .1;
  if (mode === '2d') return .35;
  if (isSyntheticIndoor(feature) && feature.insideId) {
    const active = view.interior?.floor;
    const floor = feature.kind === 'lift' && typeof active === 'number' ? active : feature.floor ?? 0;
    return .8 + floor * 3;
  }
  return 'elevation' in feature ? .45 + Math.max(0, feature.elevation) : feature.kind === 'path' ? .3 : .1;
}

function pointSegmentDistance(point: MapPoint, from: MapPoint, to: MapPoint): number {
  const dx = to[0] - from[0], dy = to[1] - from[1];
  const lengthSquared = dx * dx + dy * dy;
  const at = lengthSquared ? Math.max(0, Math.min(1, ((point[0] - from[0]) * dx + (point[1] - from[1]) * dy) / lengthSquared)) : 0;
  return Math.hypot(point[0] - from[0] - at * dx, point[1] - from[1] - at * dy);
}

export function syntheticDrawOrder(feature: SyntheticMapFeature): number {
  if (isSyntheticIndoor(feature) && feature.insideId) return 6;
  if (isSyntheticPoint(feature)) return feature.insideId ? 6 : 5;
  return feature.kind === 'network' ? 4 : isSyntheticBuilding(feature) ? 3 : feature.kind === 'path' ? 2 : 1;
}

/** Both renderers use screen distance, so zoom and camera bearing cannot turn a
 * valid line or equipment target into a hit on a parcel underneath it. */
export function pickProjectedSynthetic(
  screen: MapPoint, features: readonly SyntheticMapFeature[], visibility: SyntheticVisibility, mode: '2d' | '3d',
  project: (point: MapPoint, elevation: number) => MapPoint,
): SyntheticMapFeature | undefined {
  let best: SyntheticMapFeature | undefined, priority = -1, score = Infinity;
  for (const feature of features) {
    if (isSyntheticBuilding(feature) || !visibleSyntheticFeature(feature, visibility)) continue;
    const projectAt = (point: MapPoint) => project(point, syntheticDrawElevation(feature, visibility, mode));
    let distance = Infinity;
    if ('point' in feature) {
      const point = projectAt(feature.point);
      let delta = Math.hypot(screen[0] - point[0], screen[1] - point[1]);
      if (mode === '3d' && feature.kind === 'lift' && feature.insideId && feature.stops && visibility.interior?.floor === 'all') {
        const roof = syntheticDrawElevation(feature, visibility, mode) + (feature.stops-1)*3;
        delta = pointSegmentDistance(screen,point,project(feature.point,roof));
      }
      if (delta <= 9) distance = delta;
    } else if ('path' in feature) {
      const points = feature.path.map(projectAt);
      for (let i = 1; i < points.length; i++) {
        const delta = pointSegmentDistance(screen, points[i - 1], points[i]);
        if (delta <= 6) distance = Math.min(distance, delta);
      }
    } else if (pointInRing(screen, feature.polygon.map(projectAt))) distance = 0;
    const order = syntheticDrawOrder(feature);
    if (Number.isFinite(distance) && (order > priority || order === priority && (distance < score || distance === score && (!best || feature.id < best.id)))) {
      best = feature;
      priority = order;
      score = distance;
    }
  }
  return best;
}

export function pickSceneFeature<T>(
  screen: MapPoint, features: readonly SyntheticMapFeature[], visibility: SyntheticVisibility, mode: '2d' | '3d',
  project: (point: MapPoint, elevation: number) => MapPoint, pickBuilding: () => T | undefined,
): SyntheticMapFeature | T | undefined {
  const overlayHit = pickProjectedSynthetic(screen,features,visibility,mode,project);
  if (overlayHit && syntheticDrawOrder(overlayHit) > 3) return overlayHit;
  return visibility.buildings ? pickBuilding() ?? overlayHit : overlayHit;
}

/** Draw a direction once on the longest run, without making crossings into links. */
export function directionArrow(path: MapPoint[]): MapPoint[] | null {
  let start: MapPoint | undefined, end: MapPoint | undefined, length = 0;
  for (let i = 1; i < path.length; i++) {
    const candidate = Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
    if (candidate > length) { start = path[i - 1]; end = path[i]; length = candidate; }
  }
  if (!start || !end || length < 6) return null;
  const mx = (start[0] + end[0]) / 2, mz = (start[1] + end[1]) / 2;
  const ux = (end[0] - start[0]) / length, uz = (end[1] - start[1]) / length;
  const size = Math.min(4, length * .23);
  return [[mx + ux * size, mz + uz * size], [mx - ux * size - uz * size * .65, mz - uz * size + ux * size * .65],
    [mx - ux * size + uz * size * .65, mz - uz * size - ux * size * .65]];
}
export function projectPoint(point: MapPoint, height: number, view: MapView, size: ScreenSize): MapPoint {
  const x = point[0] - view.center[0], z = point[1] - view.center[1];
  const cos = Math.cos(view.yaw), sin = Math.sin(view.yaw);
  return [size.width / 2 + (x * cos - z * sin) * view.scale, size.height / 2 + (x * sin + z * cos) * view.scale * (view.mode === '3d' ? .65 : 1) - height * view.scale * (view.mode === '3d' ? .8 : 0)];
}
export function groundAt(screen: MapPoint, view: MapView, size: ScreenSize): MapPoint {
  const x = (screen[0] - size.width / 2) / view.scale, z = (screen[1] - size.height / 2) / view.scale / (view.mode === '3d' ? .65 : 1);
  const cos = Math.cos(view.yaw), sin = Math.sin(view.yaw);
  return [view.center[0] + x * cos + z * sin, view.center[1] - x * sin + z * cos];
}
export function fitBounds(bounds: MapBounds, size: ScreenSize, mode: MapView['mode']): MapView {
  const center: MapPoint = [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
  const width = Math.max(100, bounds[2] - bounds[0]), depth = Math.max(100, bounds[3] - bounds[1]);
  return { center, scale: Math.min((size.width - 70) / width, (size.height - 110) / depth / (mode === '3d' ? .65 : 1)) * .9, yaw: 0, mode };
}
export function visibleBounds(view: MapView, size: ScreenSize, heightPadding = 250): MapBounds {
  const points = [[-heightPadding, -heightPadding], [size.width + heightPadding, -heightPadding], [size.width + heightPadding, size.height + heightPadding], [-heightPadding, size.height + heightPadding]].map(p => groundAt(p as MapPoint, view, size));
  return [Math.min(...points.map(p => p[0])), Math.min(...points.map(p => p[1])), Math.max(...points.map(p => p[0])), Math.max(...points.map(p => p[1]))];
}
/** Pick the same roof projection used by the CPU renderer, preserving courtyard holes. */
export function pickCanvasBuilding(screen: MapPoint, view: MapView, size: ScreenSize, buildings: { query: (bounds: MapBounds) => AktauBuilding[] }, maximumHeight: number, showEstimated = true): AktauBuilding | undefined {
  const ground = groundAt(screen, view, size), radius = maximumHeight * 1.6 + 7 / view.scale;
  const nearby = buildings.query([ground[0] - radius, ground[1] - radius, ground[0] + radius, ground[1] + radius]);
  const cos = Math.cos(view.yaw), sin = Math.sin(view.yaw);
  nearby.sort((a, b) => (b.center[0] - a.center[0]) * sin + (b.center[1] - a.center[1]) * cos);
  for (const building of nearby) {
    const height = view.mode === '3d' ? buildingHeight(building, showEstimated) : 0;
    const gables = view.mode === '3d' ? gableFaces(building, showEstimated) : [];
    if (gables.length
      ? gables.some(face => pointInRing(screen, face.vertices.map(v => projectPoint(v.point, v.height, view, size))))
      : building.polygons.some(polygon => pointInPolygon(screen, polygon.map(ring => ring.map(p => projectPoint(p, height, view, size))))))
      return building;
  }
  // Pixel-sized footprints get a small target; larger courtyards must remain empty.
  let nearest: AktauBuilding | undefined, distance = 5;
  for (const building of nearby) {
    if (Math.max(building.bounds[2] - building.bounds[0], building.bounds[3] - building.bounds[1]) * view.scale >= 6) continue;
    const point = projectPoint(building.center, view.mode === '3d' ? buildingHeight(building, showEstimated) : 0, view, size);
    const candidate = Math.hypot(screen[0] - point[0], screen[1] - point[1]);
    if (candidate < distance) { nearest = building; distance = candidate; }
  }
  return nearest;
}
export function triangleOwner(ranges: TriangleRange[], face: number): string | null {
  if (!Number.isInteger(face) || face < 0) return null;
  let low = 0, high = ranges.length - 1;
  while (low <= high) { const middle = (low + high) >>> 1; if (face < ranges[middle].end) high = middle - 1; else low = middle + 1; }
  return ranges[low]?.id ?? null;
}

/** Index bounds, rather than centres, so wide buildings remain pickable at tile edges. */
export function spatialIndex<T extends { bounds: MapBounds }>(items: T[], cellSize = 800) {
  const grid = new Map<string, number[]>();
  const broad: number[] = [];
  const valid = (bounds: MapBounds) => bounds.every(Number.isFinite) && bounds[0] <= bounds[2] && bounds[1] <= bounds[3];
  if (!Number.isFinite(cellSize) || cellSize <= 0) throw new RangeError('Spatial index cell size must be positive');
  items.forEach((item, index) => {
    if (!valid(item.bounds)) return;
    const x0 = Math.floor(item.bounds[0] / cellSize), x1 = Math.floor(item.bounds[2] / cellSize), z0 = Math.floor(item.bounds[1] / cellSize), z1 = Math.floor(item.bounds[3] / cellSize);
    if ((x1 - x0 + 1) * (z1 - z0 + 1) > 100) { broad.push(index); return; }
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) { const key = x + ',' + z; const values = grid.get(key); if (values) values.push(index); else grid.set(key, [index]); }
  });
  return { query(bounds: MapBounds): T[] {
    if (!valid(bounds)) return [];
    const x0 = Math.floor(bounds[0] / cellSize), x1 = Math.floor(bounds[2] / cellSize), z0 = Math.floor(bounds[1] / cellSize), z1 = Math.floor(bounds[3] / cellSize);
    if ((x1 - x0 + 1) * (z1 - z0 + 1) > grid.size * 2) return items.filter(item => valid(item.bounds) && boundsIntersect(item.bounds, bounds));
    const indexes = new Set(broad);
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) for (const index of grid.get(x + ',' + z) ?? []) indexes.add(index);
    return Array.from(indexes).map(index => items[index]).filter(item => boundsIntersect(item.bounds, bounds));
  } };
}
