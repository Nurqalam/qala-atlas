'use client';

import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Building2, Bus, Crosshair, Dumbbell, GraduationCap, HeartPulse, House, Landmark, LoaderCircle, MapPin, Maximize2, Minus, Plus, RotateCcw, ShoppingBag, Trees } from 'lucide-react';
import type * as Three from 'three';
import type { AktauBuilding, AktauDataset, AktauHeightMode, AktauLayers, MapBounds, MapPoint, MapPolygon } from '@/lib/aktau-types';
import { buildingHeight, directionArrow, fitBounds, gableFaces, groundAt, pickCanvasBuilding, pickSceneFeature, polygonBounds, projectPoint, spatialIndex, syntheticDrawElevation, syntheticDrawOrder, triangleOwner, visibleBounds, visibleSyntheticFeature, type SyntheticVisibility, type TriangleRange } from '@/lib/aktau-scene-geometry';
import './aktau-scene.css';
import './district-r13.css';
import { drawSurface, illustrations, isIsland, type Illustration, type Project } from './district-r13';
import { placeDistrictSigns } from './labels-r13';
import { fitDistrictLabels } from './district-labels';
import { isSyntheticBuilding, isSyntheticIndoor, syntheticLayerKey, syntheticLayerStyle, syntheticLineLength, syntheticSceneDataset, type SyntheticLayerKey, type SyntheticMapFeature } from '@/lib/caspian-map';
import { AktauCameraContext, type AktauCameraBookmark } from './aktau-camera-context';

export interface AktauSceneProps {
  dataset: AktauDataset;
  /** Caption for the corner label when the camera is on a place other than the city, e.g. the training district. */
  placeCaption?: string;
  selectedId: string | null;
  onSelect: (id: string) => void;
  mode: '2d' | '3d';
  heightMode: AktauHeightMode;
  layers: AktauLayers;
  showEstimatedHeight?: boolean;
  focusNonce?: number;
  focusTarget?: MapPoint | MapBounds | null;
  points?: AktauScenePoint[];
  onPointSelect?: (id: string) => void;
  featuredIds?: string[];
  onBoundsChange?: (bounds: MapBounds) => void;
  syntheticOverlay?: SyntheticMapFeature[];
  syntheticVisibleIds?: ReadonlySet<string>;
  engineeringVisibility?: Omit<SyntheticVisibility, 'buildings' | 'roads' | 'areas'>;
}
export interface AktauScenePoint { id: string; name: string; position: MapPoint; category: string; geometryTarget?: boolean; badge?: string; tone?: string }
interface ProjectedPoint { id: string; x: number; y: number; label: boolean; caption?: string; capWidth?: number; edge?: boolean; signWidth?: number }
interface SceneViewport { points: ProjectedPoint[]; metresPerPixel: number; northAngle: number; bounds: MapBounds; camera: AktauCameraBookmark }
interface SceneRuntime {
  select: () => void;
  view: () => void;
  appearance: () => void;
  zoom: (factor: number) => void;
  home: (all?: boolean) => void;
  north: () => void;
  rotate: () => void;
  focus: (target?: MapPoint | MapBounds | null) => void;
}
const HEIGHT_COLORS = { height: '#159f9b', levels: '#658bdd', assumed: '#b0bfd0' };
const AREA_COLORS = { water: '#80cbd6', green: '#bfdbb3', industrial: '#dbded9', residential: '#f0efdf', other: '#e8eadf' };
const everyEngineeringLayer = new Set(Object.keys(syntheticLayerStyle) as SyntheticLayerKey[]);
const noOverlay: SyntheticMapFeature[] = [];
function engineeringVisibility(props: AktauSceneProps): SyntheticVisibility {
  return { buildings: props.layers.buildings, roads: props.layers.roads, areas: props.layers.areas,
    ...(props.engineeringVisibility ?? { enabledLayers: everyEngineeringLayer, engineeringDepth: 'all' }) };
}
function candidateOverlay(props: AktauSceneProps) {
  const all = props.syntheticOverlay ?? noOverlay;
  return props.syntheticVisibleIds ? all.filter(feature => props.syntheticVisibleIds!.has(feature.id)) : all;
}
function singleNetworkResource(features: SyntheticMapFeature[]): boolean {
  return new Set(features.filter(feature => feature.kind === 'network' && 'path' in feature).map(syntheticLayerKey)).size === 1;
}
function buildingIsVisible(building: AktauBuilding, props: AktauSceneProps) {
  return props.layers.buildings && (!building.syntheticKind || !props.syntheticVisibleIds || props.syntheticVisibleIds.has(building.id));
}
function featureColor(feature: SyntheticMapFeature) {
  const layer = syntheticLayerKey(feature);
  return layer ? syntheticLayerStyle[layer].color : feature.kind === 'plot' ? AREA_COLORS.green
    : feature.kind === 'territory' ? AREA_COLORS.residential : '#ffffff';
}
const POINT_STYLES: Record<string, { color: string; label: string; icon: typeof MapPin }> = {
  training: { color: '#146bc5', label: 'Учебный район · все сведения вымышлены', icon: Landmark },
  office: { color: '#526a87', label: 'Организация', icon: Landmark },
  utility: { color: '#7658a6', label: 'Инженерный объект', icon: Landmark },
  'operational-passport': { color: '#087d97', label: 'Рабочий паспорт', icon: Building2 },
  'operational-equipment': { color: '#7658a6', label: 'Оборудование / сеть', icon: Landmark },
  'operational-work': { color: '#b87416', label: 'Активная работа', icon: Landmark },
  'operational-incident': { color: '#bd4340', label: 'Инцидент', icon: Crosshair },
  house: { color: '#108b80', label: 'Дом', icon: Building2 },
  school: { color: '#6551c4', label: 'Образование', icon: GraduationCap },
  education: { color: '#6551c4', label: 'Образование', icon: GraduationCap },
  health: { color: '#c24870', label: 'Медицина', icon: HeartPulse },
  shop: { color: '#b96c16', label: 'Магазин', icon: ShoppingBag },
  sport: { color: '#c05d3a', label: 'Спорт', icon: Dumbbell },
  transport: { color: '#526a87', label: 'Транспорт', icon: Bus },
  park: { color: '#208353', label: 'Отдых', icon: Trees },
  culture: { color: '#a35d35', label: 'Культура', icon: Landmark },
};
function projectScenePoints(points: AktauScenePoint[], project: (point: MapPoint) => MapPoint, size: { width: number; height: number }, metresPerPixel: number, projectHeight: Project, props: AktauSceneProps): ProjectedPoint[] {
  const occupied: MapPoint[] = [], result: ProjectedPoint[] = [];
  for (const item of [...points].sort((a, b) => Number(b.category === 'training')*2+Number(b.category === 'house')-Number(a.category === 'training')*2-Number(a.category === 'house'))) {
    const [x, y] = project(item.position);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 24 || y < 90 || x > size.width - 24 || y > size.height - 55) continue;
    if ((!item.geometryTarget || metresPerPixel > 3.5) && occupied.some(p => Math.hypot(p[0] - x, p[1] - y) < 29)) continue;
    occupied.push([x, y]); result.push({ id: item.id, x: Math.round(x), y: Math.round(y), label: ['house','training'].includes(item.category) || metresPerPixel < 2.5 });
    if (result.length >= 80) break;
  }
  const items=new Map(points.map(item=>[item.id,item]));
  const targets=fitDistrictLabels(result,items,size.width,size.height);
  if(!targets.some(p=>items.get(p.id)?.geometryTarget))return targets;
  const buildings=new Map(candidateOverlay(props).filter(isSyntheticBuilding).map(f=>[f.id,f]));
  return placeDistrictSigns(targets,items,buildings,projectHeight,size.width,size.height,props.showEstimatedHeight!==false,props.selectedId);
}
function mapScale(metresPerPixel: number) {
  const metres = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000].find(value => value / metresPerPixel >= 60) || 10000;
  return { label: metres >= 1000 ? `${metres / 1000} км` : `${metres} м`, width: Math.max(16, Math.min(150, metres / metresPerPixel)) };
}
function buildingLabel(b: Pick<AktauBuilding, 'name' | 'address' | 'id'>) { return b.name || b.address || 'Объект · ' + b.id; }
function focusBounds(target: MapPoint | MapBounds | null | undefined, building?: { bounds: MapBounds }): MapBounds | null {
  if (target) return target.length === 4 ? target as MapBounds : [target[0] - 350, target[1] - 350, target[0] + 350, target[1] + 350];
  return building ? [building.bounds[0] - 180, building.bounds[1] - 180, building.bounds[2] + 180, building.bounds[3] + 180] : null;
}
function roadWidth(kind: string) { return /motorway|trunk/.test(kind) ? 20 : /primary|secondary/.test(kind) ? 13 : /tertiary|residential/.test(kind) ? 8 : /footway|path|steps|cycleway/.test(kind) ? 2 : 5; }
function terrainOrder(f:SyntheticMapFeature) {
  return isIsland(f)?-24:f.kind==='territory'?-21:f.kind==='plot'?-18:f.kind==='path'?-12:0;
}
function districtScale(bounds:MapBounds,size:{width:number;height:number},yaw:number,mode:'2d'|'3d'){
  const c=Math.abs(Math.cos(yaw)),s=Math.abs(Math.sin(yaw));
  const w=Math.max(100,bounds[2]-bounds[0]-52),d=Math.max(100,bounds[3]-bounds[1]-52);
  return Math.min(Math.max(65,size.width-88)/(w*c+d*s),Math.max(120,size.height-108)/(w*s+d*c)/(mode==='3d'?.65:1));
}
function districtFocus(bounds:MapBounds,props:AktauSceneProps) {
  return candidateOverlay(props).some(f=>isIsland(f) && f.bounds.every((v,i)=>Math.abs(v-bounds[i])<=45));
}
function clampScale(scale: number, dataset: AktauDataset, width: number, height: number, mode: '2d' | '3d') {
  return Math.max(fitBounds(dataset.bounds, { width, height }, mode).scale * .45, Math.min(5, scale));
}

/** A single CPU canvas keeps all footprints available when WebGL is unavailable. */
function CanvasMap({ propsRef, runtimeRef, cameraRef, dataset, reportViewport }: { propsRef: RefObject<AktauSceneProps>; runtimeRef: RefObject<SceneRuntime | null>; cameraRef: RefObject<AktauCameraBookmark | null>; dataset: AktauDataset; reportViewport: (viewport: SceneViewport) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<{ name: string; x: number; y: number } | null>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;
    const parent = canvas.parentElement!;
    const size = { width: Math.max(200, parent.clientWidth), height: Math.max(250, parent.clientHeight) };
    const bookmark = cameraRef.current?.focusNonce === (propsRef.current.focusNonce || 0) ? cameraRef.current : null;
    let view = bookmark ? { center: bookmark.center, scale: 1 / bookmark.metresPerPixel, yaw: bookmark.yaw, mode: propsRef.current.mode }
      : fitBounds(dataset.initialBounds, size, propsRef.current.mode);
    const buildings = spatialIndex(dataset.buildings);
    const areas = spatialIndex(dataset.areas.map(a => ({ ...a, bounds: polygonBounds(a.polygons) })));
    const roads = spatialIndex(dataset.roads.map(r => ({ ...r, bounds: polygonBounds([r.paths]) })));
    const byId = new Map<string, { bounds: MapBounds }>([...dataset.buildings, ...(propsRef.current.syntheticOverlay ?? [])].map(b => [b.id, b]));
    const bySyntheticId = new Map((propsRef.current.syntheticOverlay??[]).map(f=>[f.id,f]));
    const maximumHeight = dataset.buildings.reduce((maximum, building) => Math.max(maximum, Math.min(building.height, 500)), 30);
    let frame = 0, disposed = false;
    const point = (p: MapPoint, height = 0) => projectPoint(p, height, view, size);
    function path(polygons: MapPolygon[], height = 0) {
      ctx!.beginPath();
      for (const polygon of polygons) for (const ring of polygon) {
        ring.forEach((p, i) => { const [x, y] = point(p, height); if (i) ctx!.lineTo(x, y); else ctx!.moveTo(x, y); }); ctx!.closePath();
      }
    }
    function drawSynthetic(feature: SyntheticMapFeature, visibility: SyntheticVisibility, props: AktauSceneProps, showDirections: boolean) {
      if (isSyntheticBuilding(feature)) return;
      const elevation = syntheticDrawElevation(feature, visibility, view.mode);
      const selected = feature.id === props.selectedId;
      const color = selected ? '#065b67' : featureColor(feature);
      ctx!.fillStyle = color; ctx!.strokeStyle = color;
      if ('polygon' in feature) {
        path([[feature.polygon]], elevation);
        ctx!.fill('evenodd');
        if (selected) { ctx!.lineWidth = 2; ctx!.stroke(); }
      } else if ('path' in feature) {
        ctx!.beginPath();
        feature.path.forEach((vertex,i) => {
          const [x,y] = point(vertex,elevation);
          if (i) ctx!.lineTo(x,y); else ctx!.moveTo(x,y);
        });
        ctx!.lineCap = 'round'; ctx!.lineJoin = 'round';
        if (feature.kind === 'network' && feature.elevation < 0) ctx!.setLineDash([7,4]);
        ctx!.lineWidth = (selected ? 2 : 0) + (feature.kind === 'network' ? Math.max(2,1.5*view.scale) : Math.max(2,2.5*view.scale));
        ctx!.stroke(); ctx!.setLineDash([]);
        const arrow = feature.kind === 'network' && feature.endpointIds && (selected || showDirections) ? directionArrow(feature.path) : null;
        if (arrow) { path([[arrow]], elevation); ctx!.fill(); }
      } else {
        const [x,y] = point(feature.point,elevation);
        if (view.mode === '3d' && visibility.interior?.floor === 'all' && feature.insideId && feature.kind === 'lift' && feature.stops && feature.stops > 1) {
          const top = point(feature.point,elevation + (feature.stops-1)*3);
          ctx!.lineWidth = 2;
          ctx!.beginPath(); ctx!.moveTo(x,y); ctx!.lineTo(top[0],top[1]); ctx!.stroke();
          for (let i = 0; i < feature.stops; i++) {
            const stop = point(feature.point,elevation + i*3);
            ctx!.fillRect(stop[0]-2,stop[1]-2,4,4);
          }
        }
        ctx!.beginPath();
        if (feature.kind === 'node') ctx!.arc(x,y,selected?7:5,0,Math.PI*2);
        else {
          ctx!.moveTo(x,y-6); ctx!.lineTo(x+6,y); ctx!.lineTo(x,y+6); ctx!.lineTo(x-6,y); ctx!.closePath();
        }
        ctx!.fill(); ctx!.strokeStyle = '#ffffff'; ctx!.lineWidth = selected ? 2.5 : 1.5; ctx!.stroke();
      }
    }
    function draw() {
      frame = 0; if (disposed) return;
      const props = propsRef.current;
      const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
      ctx!.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx!.fillStyle = '#ebeee6'; ctx!.fillRect(0, 0, size.width, size.height);
      const visible = visibleBounds(view, size, 70 + maximumHeight * view.scale);
      const visibility = engineeringVisibility(props);
      const overlays = candidateOverlay(props).filter(feature => visibleSyntheticFeature(feature, visibility))
        .sort((a,b) => terrainOrder(a) - terrainOrder(b) || syntheticDrawOrder(a) - syntheticDrawOrder(b));
      const showDirections = singleNetworkResource(overlays);
      if (props.layers.areas) for (const area of areas.query(visible)) { path(area.polygons); ctx!.fillStyle = AREA_COLORS[area.kind]; ctx!.fill('evenodd'); }
      if (props.layers.roads) {
        const groups = new Map<number, typeof dataset.roads>();
        for (const road of roads.query(visible)) { const width = roadWidth(road.kind); const group = groups.get(width); if (group) group.push(road); else groups.set(width, [road]); }
        for (const [width, group] of groups) {
          ctx!.beginPath(); for (const road of group) for (const line of road.paths) line.forEach((p, i) => { const [x, y] = point(p); if (i) ctx!.lineTo(x, y); else ctx!.moveTo(x, y); });
          ctx!.lineJoin = 'round'; ctx!.lineCap = 'round'; ctx!.lineWidth = Math.max(.8, width * view.scale) + 1.1; ctx!.strokeStyle = '#b9cbdc'; ctx!.stroke(); ctx!.lineWidth = Math.max(.7, width * view.scale); ctx!.strokeStyle = '#ffffff'; ctx!.stroke();
        }
      }
      if (props.layers.boundary) { path(dataset.boundary); ctx!.setLineDash([8, 6]); ctx!.lineWidth = 1.5; ctx!.strokeStyle = '#6686a9'; ctx!.stroke(); ctx!.setLineDash([]); }
      for (const feature of overlays) if (syntheticDrawOrder(feature) < 3) {
        drawSynthetic(feature, visibility, props, showDirections);
        if(feature.id!==props.selectedId && view.scale>.17)for(const s of illustrations(feature))drawSurface(ctx!,s,point);
      }
      const cos = Math.cos(view.yaw), sin = Math.sin(view.yaw);
      const featuredIds = new Set(props.featuredIds || []);
      const visibleBuildings = props.layers.buildings ? buildings.query(visible).filter(building => buildingIsVisible(building, props)) : [];
      if(view.scale>.22 && props.layers.areas && props.showEstimatedHeight!==false && props.heightMode!=='quality')for(const b of visibleBuildings) {
        const f=b.syntheticKind && bySyntheticId.get(b.id);
        if(f)for(const s of illustrations(f))if(s.layer==='shadow')drawSurface(ctx!,s,point);
      }
      visibleBuildings.sort((a, b) => view.mode === '3d' ? (a.center[0] - b.center[0]) * sin + (a.center[1] - b.center[1]) * cos : 0);
      for (const building of visibleBuildings) {
        const height = buildingHeight(building, props.showEstimatedHeight !== false), bottom = props.showEstimatedHeight === false && building.heightSource === 'assumed' ? 0 : building.minHeight, selected = building.id === props.selectedId, featured = featuredIds.has(building.id);
        const extent = Math.max(building.bounds[2] - building.bounds[0], building.bounds[3] - building.bounds[1]) * view.scale;
        const color = selected ? '#169d9d' : featured ? '#367ed2' : props.heightMode === 'quality' ? HEIGHT_COLORS[building.heightSource] : '#ffffff';
        const pitched = view.mode === '3d' ? gableFaces(building, props.showEstimatedHeight !== false) : [];
        const eave = pitched.length && building.roof ? height - building.roof.rise : height;
        if (extent < 1.5 && !selected && !featured) { const p = point(building.center, view.mode === '3d' ? height : 0); ctx!.fillStyle = props.heightMode === 'quality' ? color : '#8aa3bd'; ctx!.fillRect(p[0], p[1], 1.4, 1.4); continue; }
        if (view.mode === '3d' && height * view.scale > .9) {
          for (const polygon of building.polygons) {
            const ring = polygon[0];
            for (let i = 1; i < ring.length; i++) {
              const a = point(ring[i - 1], bottom), b = point(ring[i], bottom), c = point(ring[i], eave), d = point(ring[i - 1], eave);
              ctx!.beginPath(); ctx!.moveTo(a[0], a[1]); ctx!.lineTo(b[0], b[1]); ctx!.lineTo(c[0], c[1]); ctx!.lineTo(d[0], d[1]); ctx!.closePath(); ctx!.fillStyle = selected ? '#0b727b' : featured ? '#245da3' : props.heightMode === 'quality' ? color : (b[0] > a[0] ? '#9fb5cc' : '#c4d1e0'); ctx!.fill();
            }
          }
        }
        const f=building.syntheticKind&&bySyntheticId.get(building.id);
        const details=f&&extent>=6&&props.heightMode!=='quality'&&props.showEstimatedHeight!==false?illustrations(f):[];
        if(view.mode==='3d')for(const s of details)if(s.layer==='wall'&&s.normal&&s.normal[0]*sin+s.normal[1]*cos>.001)drawSurface(ctx!,s,point);
        if (pitched.length) {
          const ordered = pitched.map(face => ({ ...face,
            depth: face.vertices.reduce((sum,v) => sum + v.point[0] * sin + v.point[1] * cos, 0) / face.vertices.length,
          })).sort((a,b) => a.depth - b.depth);
          for (const face of ordered) {
            ctx!.beginPath();
            face.vertices.forEach((vertex,i) => { const [x,y] = point(vertex.point, vertex.height); if (i) ctx!.lineTo(x,y); else ctx!.moveTo(x,y); });
            ctx!.closePath(); ctx!.fillStyle = face.roof && !selected && !featured && props.heightMode !== 'quality' ? building.roof!.color : color; ctx!.fill();
          }
        } else { path(building.polygons, view.mode === '3d' ? height : 0); ctx!.fillStyle = color; ctx!.fill('evenodd'); }
        for (const s of details)if(s.layer==='roof' && (!s.normal || !building.roof || view.mode==='2d' || s.normal[0]*sin+s.normal[1]*cos>0)) drawSurface(ctx!,s,point);
        if(details.length){
          path(building.polygons,view.mode==='3d'?eave:0);
          if(selected){ctx!.fillStyle='#06b0a132';ctx!.fill();}
        }
        if (extent > 3 || selected || featured) { ctx!.strokeStyle = selected ? '#075a65' : featured ? '#144782' : props.heightMode === 'quality' ? '#52688075' : '#7f9bb8'; ctx!.lineWidth = selected || featured ? 2 : .65; ctx!.stroke(); }
      }
      for (const feature of overlays) if (syntheticDrawOrder(feature) > 3) drawSynthetic(feature, visibility, props, showDirections);
      if (props.layers.labels) {
        const occupied: Array<[number, number, number, number]> = [];
        ctx!.font = '500 14px system-ui, sans-serif'; ctx!.textAlign = 'center'; ctx!.textBaseline = 'middle';
        for (const label of dataset.labels) {
          const [x, y] = point(label.position); if (x < 45 || y < 60 || x > size.width - 45 || y > size.height - 55) continue;
          const width = Math.min(210, ctx!.measureText(label.name).width) + 12;
          if (occupied.some(r => x + width / 2 > r[0] && x - width / 2 < r[2] && y + 13 > r[1] && y - 13 < r[3])) continue;
          occupied.push([x - width / 2, y - 13, x + width / 2, y + 13]); ctx!.lineWidth = 5; ctx!.strokeStyle = '#f8fbffed'; ctx!.strokeText(label.name, x, y, 200); ctx!.fillStyle = '#385e85'; ctx!.fillText(label.name, x, y, 200);
          if (occupied.length >= 24) break;
        }
      }
      const metresPerPixel = 1 / view.scale;
      reportViewport({ points: projectScenePoints(props.points || [], point, size, metresPerPixel,point,props), metresPerPixel, northAngle: Math.atan2(Math.sin(view.yaw), Math.cos(view.yaw) * (view.mode === '3d' ? .65 : 1)) * 180 / Math.PI,
        bounds: visibleBounds(view, size, 0), camera: { center: [...view.center], metresPerPixel, yaw: view.yaw, focusNonce: props.focusNonce || 0 } });
    }
    function schedule() { if (!frame && !disposed) frame = requestAnimationFrame(draw); }
    function resize() {
      size.width = Math.max(200, parent.clientWidth); size.height = Math.max(250, parent.clientHeight);
      const ratio = Math.min(window.devicePixelRatio || 1, 1.5); canvas!.width = Math.round(size.width * ratio); canvas!.height = Math.round(size.height * ratio); schedule();
    }
    function fit(bounds: MapBounds) {
      view = fitBounds(bounds, size, propsRef.current.mode);
      if(districtFocus(bounds,propsRef.current)){
        view.yaw=view.mode==='3d'?.29:0;
        view.scale=districtScale(bounds,size,view.yaw,view.mode);
      }
      setHover(null); schedule();
    }
    function zoom(factor: number, anchor: MapPoint = [size.width / 2, size.height / 2]) {
      const before = groundAt(anchor, view, size); view.scale = clampScale(view.scale * factor, dataset, size.width, size.height, view.mode); const after = groundAt(anchor, view, size); view.center = [view.center[0] + before[0] - after[0], view.center[1] + before[1] - after[1]]; schedule();
    }
    function location(event: MouseEvent | PointerEvent): MapPoint { const rect = canvas!.getBoundingClientRect(); return [event.clientX - rect.left, event.clientY - rect.top]; }
    function hit(screen: MapPoint): AktauBuilding | SyntheticMapFeature | undefined {
      const props = propsRef.current;
      const candidates = { query: (bounds: MapBounds) => buildings.query(bounds).filter(building => buildingIsVisible(building, props)) };
      return pickSceneFeature(screen,candidateOverlay(props),engineeringVisibility(props),view.mode,point,
        () => pickCanvasBuilding(screen,view,size,candidates,maximumHeight,props.showEstimatedHeight !== false));
    }
    const pointers = new Map<number, MapPoint>();
    let gesture: { start: MapPoint; last: MapPoint; moved: boolean; rotate: boolean } | null = null;
    let pinch: { distance: number; scale: number } | null = null;
    function down(event: PointerEvent) { if (event.button !== 0 && event.button !== 2) return; canvas!.focus({ preventScroll: true }); canvas!.setPointerCapture(event.pointerId); const p = location(event); pointers.set(event.pointerId, p); gesture = { start: p, last: p, moved: pointers.size > 1, rotate: event.shiftKey || event.button === 2 }; setHover(null); if (pointers.size === 2) { const values = [...pointers.values()]; pinch = { distance: Math.hypot(values[1][0] - values[0][0], values[1][1] - values[0][1]), scale: view.scale }; } }
    function move(event: PointerEvent) {
      const p = location(event);
      if (pointers.has(event.pointerId)) pointers.set(event.pointerId, p);
      if (pinch && pointers.size === 2) { const values = [...pointers.values()]; const distance = Math.hypot(values[1][0] - values[0][0], values[1][1] - values[0][1]); const scale = pinch.scale * distance / Math.max(1, pinch.distance); zoom(scale / view.scale, [(values[1][0] + values[0][0]) / 2, (values[1][1] + values[0][1]) / 2]); if (gesture) gesture.moved = true; return; }
      if (gesture && pointers.size) {
        const dx = p[0] - gesture.last[0], dy = p[1] - gesture.last[1];
        if (Math.hypot(p[0] - gesture.start[0], p[1] - gesture.start[1]) > 4) gesture.moved = true;
        if (gesture.rotate && view.mode === '3d') view.yaw += dx * .006;
        else { const a = groundAt([0, 0], view, size), b = groundAt([dx, dy], view, size); view.center = [view.center[0] - b[0] + a[0], view.center[1] - b[1] + a[1]]; }
        gesture.last = p; schedule(); return;
      }
      const building = hit(p); canvas!.style.cursor = building ? 'pointer' : 'grab'; setHover(building ? { name: buildingLabel(building), x: Math.min(p[0] + 14, size.width - 260), y: Math.max(40, p[1] - 54) } : null);
    }
    function cancel(event: PointerEvent) { pointers.delete(event.pointerId); if (canvas!.hasPointerCapture(event.pointerId)) canvas!.releasePointerCapture(event.pointerId); pinch = null; gesture = null; }
    function up(event: PointerEvent) { const click = gesture && !gesture.moved && !gesture.rotate && event.button === 0 && pointers.size === 1; cancel(event); if (click) { const building = hit(location(event)); if (building) propsRef.current.onSelect(building.id); } }
    function leave() { if (!pointers.size) setHover(null); }
    function wheel(event: WheelEvent) { event.preventDefault(); zoom(Math.exp(-Math.max(-120, Math.min(120, event.deltaY)) * .0025), location(event)); }
    function contextMenu(event: Event) { event.preventDefault(); }
    function key(event: KeyboardEvent) {
      if (['+', '=', '-', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'r', 'R'].includes(event.key)) event.preventDefault();
      if (event.key === '+' || event.key === '=') zoom(1.4); else if (event.key === '-') zoom(1 / 1.4); else if (event.key === 'Home') fit(dataset.initialBounds); else if (/^r$/i.test(event.key)) { view.yaw += Math.PI / 8; schedule(); }
      else if (event.key.startsWith('Arrow')) { const delta: MapPoint = [event.key === 'ArrowRight' ? 70 : event.key === 'ArrowLeft' ? -70 : 0, event.key === 'ArrowDown' ? 70 : event.key === 'ArrowUp' ? -70 : 0]; const a = groundAt([0, 0], view, size), b = groundAt(delta, view, size); view.center = [view.center[0] + b[0] - a[0], view.center[1] + b[1] - a[1]]; schedule(); }
    }
    runtimeRef.current = {
      select: schedule, appearance: schedule,
      view: () => {
        const p=propsRef.current, b=p.focusTarget;
        const was=view.mode;
        view.mode=p.mode;
        if(was!==p.mode && b?.length===4 && districtFocus(b,p) && Math.abs(view.center[0]-(b[0]+b[2])/2)<.1 && Math.abs(view.center[1]-(b[1]+b[3])/2)<.1){
          const full=districtScale(b,size,view.yaw,was);
          if(Math.abs(view.scale/full-1)<.07)fit(b);
        }
        setHover(null); schedule();
      },
      zoom, home: all => fit(all ? dataset.bounds : dataset.initialBounds),
      north: () => { view.yaw = 0; schedule(); }, rotate: () => { view.yaw += Math.PI / 8; schedule(); },
      focus: target => { const bounds = focusBounds(target, byId.get(propsRef.current.selectedId || '')); if (bounds) fit(bounds); },
    };
    const observer = new ResizeObserver(resize); observer.observe(parent); resize();
    if (!bookmark && ((propsRef.current.focusNonce ?? 0) > 0 || propsRef.current.selectedId)) runtimeRef.current.focus(propsRef.current.focusTarget);
    canvas.addEventListener('pointerdown', down); canvas.addEventListener('pointermove', move); canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', cancel); canvas.addEventListener('pointerleave', leave); canvas.addEventListener('wheel', wheel, { passive: false }); canvas.addEventListener('contextmenu', contextMenu); canvas.addEventListener('keydown', key);
    return () => { disposed = true; cancelAnimationFrame(frame); observer.disconnect(); runtimeRef.current = null; canvas.removeEventListener('pointerdown', down); canvas.removeEventListener('pointermove', move); canvas.removeEventListener('pointerup', up); canvas.removeEventListener('pointercancel', cancel); canvas.removeEventListener('pointerleave', leave); canvas.removeEventListener('wheel', wheel); canvas.removeEventListener('contextmenu', contextMenu); canvas.removeEventListener('keydown', key); };
  }, [dataset, propsRef, runtimeRef, cameraRef, reportViewport]);
  return <><canvas ref={canvasRef} className="aktau-cpu-map" tabIndex={0} aria-label="Карта Актау. Перетаскивание — перемещение, колесо — масштаб. Клавиши стрелок перемещают карту, плюс и минус меняют масштаб, Home возвращает обзор. Объекты и сети также доступны через поиск."/>{hover && <div className="aktau-map-tooltip" style={{ left: Math.max(12, hover.x), top: hover.y }}>{hover.name}</div>}</>;
}

function TerritoryOverview({ dataset, viewport, selected, onOpen }: { dataset: AktauDataset; viewport: SceneViewport | null; selected?: { center: MapPoint }; onOpen: () => void }) {
  const overview = useMemo(() => {
    const width = dataset.bounds[2] - dataset.bounds[0], height = dataset.bounds[3] - dataset.bounds[1];
    const scale = Math.min(128 / width, 144 / height), ox = (152 - width * scale) / 2, oy = (160 - height * scale) / 2;
    const project = (p: MapPoint): MapPoint => [(p[0] - dataset.bounds[0]) * scale + ox, (p[1] - dataset.bounds[1]) * scale + oy];
    const path = (polygons: MapPolygon[]) => polygons.flatMap(polygon => polygon.map(ring => {
      const step = Math.max(1, Math.ceil(ring.length / 120));
      return ring.filter((_, i) => i % step === 0).map((p, i) => `${i ? 'L' : 'M'}${project(p).map(n => n.toFixed(1)).join(',')}`).join('') + 'Z';
    })).join('');
    const cells = new Set<string>();
    for (const b of dataset.buildings) cells.add(`${Math.floor(b.center[0] / 500)},${Math.floor(b.center[1] / 500)}`);
    const cellWidth = Math.max(1, 500 * scale).toFixed(2);
    const cellsPath = [...cells].map(key => { const p = key.split(',').map(Number), [x, y] = project([p[0] * 500, p[1] * 500]); return `M${x.toFixed(1)},${y.toFixed(1)}h${cellWidth}v${cellWidth}h-${cellWidth}Z`; }).join('');
    return { project, boundary: path(dataset.boundary), water: path(dataset.areas.filter(a => a.kind === 'water').flatMap(a => a.polygons)), cellsPath };
  }, [dataset]);
  const top = viewport ? overview.project([viewport.bounds[0], viewport.bounds[1]]) : null;
  const bottom = viewport ? overview.project([viewport.bounds[2], viewport.bounds[3]]) : null;
  const selection = selected ? overview.project(selected.center) : null;
  return <button className="aktau-territory-overview" type="button" onClick={onOpen} aria-label="Показать всю территорию Актау по обзорной карте" title="Показать всю территорию">
    <span>Обзор территории</span>
    <svg viewBox="0 0 152 160" role="img" aria-label="Граница городской администрации, распределение зданий и текущая область просмотра">
      <path d={overview.water} fill="#add4e9" fillRule="evenodd"/>
      <path d={overview.boundary} fill="none" fillRule="evenodd" stroke="#7a9cb9" strokeWidth=".8"/>
      <path d={overview.cellsPath} fill="#7899bd"/>
      {top && bottom && <rect x={Math.max(0, top[0])} y={Math.max(0, top[1])} width={Math.max(0, Math.min(152, bottom[0]) - Math.max(0, top[0]))} height={Math.max(0, Math.min(160, bottom[1]) - Math.max(0, top[1]))} rx="1" fill="#2173d114" stroke="#2173d1" strokeWidth="1.5"/>}
      {selection && <circle cx={selection[0]} cy={selection[1]} r="3.2" fill="#078a95" stroke="white" strokeWidth="1.3"/>}
      <text x="137" y="16" fill="#587590" fontSize="10" textAnchor="middle">С</text><path d="M137 22l-3 7h6Z" fill="#587590"/>
    </svg>
  </button>;
}

export function AktauScene(props: AktauSceneProps) {
  const { mode, heightMode, layers, selectedId, focusNonce = 0, showEstimatedHeight = true } = props;
  const dataset = useMemo(() => syntheticSceneDataset(props.dataset, props.syntheticOverlay ?? noOverlay), [props.dataset, props.syntheticOverlay]);
  const overlay = props.syntheticOverlay ?? noOverlay;
  const hostRef = useRef<HTMLDivElement>(null), webglRef = useRef<SceneRuntime | null>(null), cpuRef = useRef<SceneRuntime | null>(null);
  const cameraSession = useContext(AktauCameraContext);
  const cameraRef = useRef<AktauCameraBookmark | null>(null);
  useLayoutEffect(() => { cameraRef.current = cameraSession?.restore() || null; }, [cameraSession]);
  const lastFocusNonce = useRef(focusNonce);
  const propsRef = useRef({...props,dataset});
  useLayoutEffect(() => { propsRef.current = {...props,dataset}; });
  const [result, setResult] = useState<{ dataset: AktauDataset; overlay: SyntheticMapFeature[]; state: 'ready' | 'fallback'; limited?: boolean } | null>(null);
  const [progress, setProgress] = useState<{ dataset: AktauDataset; percent: number } | null>(null);
  const [hover, setHover] = useState<{ dataset: AktauDataset; name: string; x: number; y: number } | null>(null);
  const [viewport, setViewport] = useState<SceneViewport | null>(null);
  const viewportKey = useRef('');
  const reportViewport = useCallback((next: SceneViewport) => {
    cameraRef.current = next.camera;
    cameraSession?.remember(next.camera);
    propsRef.current.onBoundsChange?.(next.bounds);
    const key = JSON.stringify([next.points, Math.round(next.metresPerPixel * 100), Math.round(next.northAngle), next.bounds.map(n => Math.round(n))]);
    if (key !== viewportKey.current) { viewportKey.current = key; setViewport(next); }
  }, [cameraSession]);
  const selected = useMemo(() => overlay.find(feature => feature.id === selectedId) ?? dataset.buildings.find(b => b.id === selectedId), [dataset, overlay, selectedId]);
  const pointById = useMemo(() => new Map((props.points || []).map(point => [point.id, point])), [props.points]);
  const renderer = result?.dataset === dataset && result.overlay === overlay ? result.state : 'loading';
  const active = () => renderer === 'ready' ? webglRef.current : cpuRef.current;

  useEffect(() => {
    const host = hostRef.current; if (!host) return;
    let cancelled = false, dispose = () => {};
    async function initialize() {
      try {
        const [THREE, { OrbitControls }, { mergeGeometries }] = await Promise.all([import('three'), import('three/addons/controls/OrbitControls.js'), import('three/addons/utils/BufferGeometryUtils.js')]);
        if (cancelled || !host) return;
        // WebGL is attempted before building geometry. The CPU map remains interactive meanwhile.
        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'low-power' });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5)); renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.setClearColor('#ebeee6'); renderer.domElement.setAttribute('aria-label', 'Объёмная карта Актау. Стрелки перемещают карту, плюс и минус меняют масштаб, Home возвращает обзор. Выбор объекта доступен на карте и через поиск.'); renderer.domElement.tabIndex = 0;
        host.appendChild(renderer.domElement);
        const scene = new THREE.Scene();
        const size = { width: Math.max(200, host.clientWidth), height: Math.max(250, host.clientHeight) };
        let span = 10000, currentMode = propsRef.current.mode, dirty = true, disposed = false, frame = 0, visible = true;
        const camera = new THREE.OrthographicCamera(-5000, 5000, 4000, -4000, 1, 400000);
        const controls = new OrbitControls(camera, renderer.domElement); controls.enableDamping = !window.matchMedia('(prefers-reduced-motion: reduce)').matches; controls.dampingFactor = .12; controls.screenSpacePanning = true; controls.minZoom = .2; controls.maxZoom = 800; controls.maxPolarAngle = Math.PI / 2.2;
        const meshes: Three.Mesh[] = [], groups = { buildings: new THREE.Group(), roads: new THREE.Group(), areas: new THREE.Group(), boundary: new THREE.Group(), labels: new THREE.Group() };
        Object.values(groups).forEach(g => scene.add(g));
        const overlays = new THREE.Group();
        groups.areas.renderOrder=-35;
        groups.roads.renderOrder=-31;
        scene.add(overlays);
        scene.add(new THREE.HemisphereLight('#fffef9', '#9fb5c5', 1.44)); const sunlight = new THREE.DirectionalLight('#ffffff', 1.65); sunlight.position.set(-1000, 3000, 1000); scene.add(sunlight);
        const byId = new Map(dataset.buildings.map(b => [b.id, b]));
        const focusById = new Map([...dataset.buildings, ...overlay].map(b => [b.id, b]));
        const textures: Three.Texture[] = [];
        const geometries = new Set<Three.BufferGeometry>(), materials = new Set<Three.Material>();
        const keepGeometry = <T extends Three.BufferGeometry>(geometry: T): T => { geometries.add(geometry); return geometry; };
        const material = (color: string) => { const m = new THREE.MeshLambertMaterial({ color, flatShading: true, side: THREE.DoubleSide }); materials.add(m); return m; };
        const flatMaterial = (color: string) => { const m = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }); materials.add(m); return m; };
        const buildingMaterials = { height: material('#e4e3dd'), levels: material('#e4e3dd'), assumed: material('#e4e3dd') };
        const roofMaterials: Array<{ material: Three.MeshLambertMaterial; color: string; source: AktauBuilding['heightSource'] }> = [];
        const roofMeshes = new Map<string, Three.Mesh[]>();
        const outlineMaterial = new THREE.LineBasicMaterial({ color: '#077985', depthTest: false }); materials.add(outlineMaterial);
        const featuredOutlineMaterial = new THREE.LineBasicMaterial({ color: '#1559a5', depthTest: false }); materials.add(featuredOutlineMaterial);
        const selectedGlass = new THREE.MeshBasicMaterial({color:'#00a99a',transparent:true,opacity:.2,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-4,side:THREE.DoubleSide});
        materials.add(selectedGlass);
        const selectedMaterial = material('#159ba3'), featuredMaterial = material('#357aca');
        for (const m of [selectedMaterial, featuredMaterial]) { m.polygonOffset = true; m.polygonOffsetFactor = -1; m.polygonOffsetUnits = -1; }
        let selection: Three.Group | null = null;
        let resizeObserver: ResizeObserver | null = null, intersection: IntersectionObserver | null = null;
        const pointerListeners: Array<[string, EventListener]> = [];
        dispose = () => { if (disposed) return; disposed = true; cancelAnimationFrame(frame); controls.dispose(); resizeObserver?.disconnect(); intersection?.disconnect(); for (const [name, handler] of pointerListeners) renderer.domElement.removeEventListener(name, handler); geometries.forEach(g => g.dispose()); materials.forEach(m => m.dispose()); textures.forEach(t => t.dispose()); renderer.dispose(); renderer.domElement.remove(); webglRef.current = null; };
        function shape(polygon: MapPolygon) {
          const outer = polygon[0]; if (!outer || outer.length < 4) return null;
          const s = new THREE.Shape(outer.map(p => new THREE.Vector2(p[0], -p[1])));
          for (const ring of polygon.slice(1)) if (ring.length >= 4) s.holes.push(new THREE.Path(ring.map(p => new THREE.Vector2(p[0], -p[1]))));
          return s;
        }
        function extrude(building: AktauBuilding, estimated = true) {
          const top = buildingHeight(building, estimated) - (estimated ? (building.roof?.rise ?? 0) : 0), bottom = !estimated && building.heightSource === 'assumed' ? 0 : building.minHeight;
          return building.polygons.flatMap(polygon => { const s = shape(polygon); if (!s) return []; const geometry = new THREE.ExtrudeGeometry(s, { depth: Math.max(.2, top - bottom), bevelEnabled: false, curveSegments: 1, steps: 1 }); geometry.rotateX(-Math.PI / 2); geometry.translate(0, bottom, 0); geometry.deleteAttribute('uv'); return [geometry]; });
        }
        function positionGeometry(vertices: number[]) {
          const geometry = keepGeometry(new THREE.BufferGeometry());
          geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices,3));
          geometry.computeVertexNormals();
          return geometry;
        }
        function meshForRoof(building: AktauBuilding) {
          const vertices = { roof: [] as number[], facade: [] as number[] };
          for (const face of gableFaces(building,true)) {
            const points = face.vertices;
            for (let i = 1; i + 1 < points.length; i++) for (const v of [points[0],points[i],points[i+1]]) {
              vertices[face.roof ? 'roof' : 'facade'].push(v.point[0],v.height,v.point[1]);
            }
          }
          for (const [part,coordinates] of Object.entries(vertices)) {
            if (!coordinates.length) continue;
            const appearance = part === 'roof' ? material(building.roof!.color) : buildingMaterials[building.heightSource];
            if (part === 'roof') roofMaterials.push({ material: appearance, color: building.roof!.color, source: building.heightSource });
            const mesh = new THREE.Mesh(positionGeometry(coordinates),appearance);
            mesh.userData = { ranges: [{ id: building.id, end: coordinates.length/9 }], syntheticId: building.syntheticKind ? building.id : undefined, pitchedRoof: true };
            const parts = roofMeshes.get(building.id);
            if (parts) parts.push(mesh); else roofMeshes.set(building.id, [mesh]);
            groups.buildings.add(mesh); meshes.push(mesh);
          }
        }
        const tiles = new Map<string, AktauBuilding[]>();
        for (const b of dataset.buildings) {
          const key = b.syntheticKind ? b.id : `${Math.floor(b.center[0] / 1200)}:${Math.floor(b.center[1] / 1200)}:${b.heightSource}:${b.heightSource === 'assumed' ? b.height : 0}`;
          const group = tiles.get(key); if (group) group.push(b); else tiles.set(key, [b]);
        }
        let done = 0, vertices = 0;
        for (const tile of tiles.values()) {
          const parts: Three.BufferGeometry[] = [], ranges: TriangleRange[] = []; let triangles = 0;
          for (const b of tile) { const pieces = extrude(b); for (const piece of pieces) { triangles += piece.getAttribute('position').count / 3; vertices += piece.getAttribute('position').count; parts.push(piece); } ranges.push({ id: b.id, end: triangles }); }
          // Fail over rather than dropping city objects when a future dataset exceeds a small-device budget.
          if (vertices > 6_000_000) { parts.forEach(p => p.dispose()); dispose(); if (!cancelled) setResult({ dataset, overlay, state: 'fallback', limited: true }); return; }
          if (parts.length) {
            const merged = mergeGeometries(parts,false); parts.forEach(p => p.dispose());
            if (!merged) throw new Error('Building geometry could not be merged');
            keepGeometry(merged); merged.computeBoundingSphere();
            const first = tile[0], mesh = new THREE.Mesh(merged, buildingMaterials[first.heightSource]);
            mesh.userData = { ranges, source: first.heightSource, assumedHeight: first.height - (first.roof?.rise ?? 0), syntheticId: first.syntheticKind ? first.id : undefined };
            groups.buildings.add(mesh); meshes.push(mesh);
            if (first.roof) meshForRoof(first);
          }
          done += tile.length;
          if (done % 250 < tile.length) { setProgress({ dataset, percent: Math.round(done / dataset.buildings.length * 100) }); await new Promise<void>(resolve => window.setTimeout(resolve, 0)); if (cancelled) return; }
        }
        for (const kind of ['water', 'green', 'industrial', 'residential', 'other'] as const) {
          const shapes = dataset.areas.filter(a => a.kind === kind).flatMap(a => a.polygons.map(shape).filter((s): s is Three.Shape => !!s));
          if (shapes.length) { const geometry = keepGeometry(new THREE.ShapeGeometry(shapes, 1)); geometry.rotateX(-Math.PI / 2); const mesh = new THREE.Mesh(geometry, flatMaterial(AREA_COLORS[kind])); mesh.position.y = kind === 'water' ? -.12 : .08; groups.areas.add(mesh); }
        }
        const roadVertices: number[] = [];
        for (const road of dataset.roads) for (const path of road.paths) for (let i = 1; i < path.length; i++) {
          const a = path[i - 1], b = path[i], dx = b[0] - a[0], dz = b[1] - a[1], length = Math.hypot(dx, dz); if (length < .1) continue; const nx = -dz / length * roadWidth(road.kind) / 2, nz = dx / length * roadWidth(road.kind) / 2;
          roadVertices.push(a[0] + nx, .2, a[1] + nz, b[0] + nx, .2, b[1] + nz, b[0] - nx, .2, b[1] - nz, a[0] + nx, .2, a[1] + nz, b[0] - nx, .2, b[1] - nz, a[0] - nx, .2, a[1] - nz);
        }
        if (roadVertices.length) { const geometry = keepGeometry(new THREE.BufferGeometry()); geometry.setAttribute('position', new THREE.Float32BufferAttribute(roadVertices, 3)); geometry.computeVertexNormals(); const mesh = new THREE.Mesh(geometry, flatMaterial('#ffffff')); groups.roads.add(mesh); }
        const overlayObjects = new Map<string, { feature: SyntheticMapFeature; mesh: Three.Group; appearance: Three.MeshBasicMaterial; point?: Three.Mesh; direction?: Three.Mesh }>();
        function lineRibbon(path: MapPoint[], width: number, dashed: boolean) {
          const positions: number[] = [];
          const dashStep = Math.max(7,syntheticLineLength(path)/512);
          for (let i = 1; i < path.length; i++) {
            const a = path[i-1], b = path[i], length = Math.hypot(b[0]-a[0],b[1]-a[1]);
            if (!length) continue;
            const ux = (b[0]-a[0])/length, uz = (b[1]-a[1])/length;
            const nx = -uz*width/2, nz = ux*width/2;
            for (let offset = 0; offset < length; offset += dashed ? dashStep : length) {
              const end = Math.min(length,offset+(dashed ? dashStep * .685 : length));
              const ax = a[0]+ux*offset, az = a[1]+uz*offset, bx = a[0]+ux*end, bz = a[1]+uz*end;
              positions.push(ax+nx,0,az+nz,bx+nx,0,bz+nz,bx-nx,0,bz-nz,ax+nx,0,az+nz,bx-nx,0,bz-nz,ax-nx,0,az-nz);
            }
          }
          return positionGeometry(positions);
        }
        const detailMeshes:Array<{s:Illustration; mesh:Three.Mesh}>=[]; 
        function illustrate(s:Illustration){
          // Four vertices per façade or land surface. Terrain is painter-ordered
          // below the meshes, independent of the GPU's depth buffer precision.
          const {a,b,c}=s;
          const fourth=[b[0]+c[0]-a[0],b[1]+c[1]-a[1],b[2]+c[2]-a[2]];
          const quad=keepGeometry(new THREE.BufferGeometry());
          quad.setAttribute('position',new THREE.Float32BufferAttribute([...a,...b,...c,...fourth],3));
          quad.setAttribute('uv',new THREE.Float32BufferAttribute([0,1,1,1,0,0,1,0],2));
          quad.setIndex([0,1,2,1,3,2]);quad.computeBoundingSphere();
          const map=new THREE.CanvasTexture(s.image);map.colorSpace=THREE.SRGBColorSpace;
          map.anisotropy=Math.min(4,renderer.capabilities.getMaxAnisotropy());textures.push(map);
          const architectural=s.layer==='wall'||s.layer==='roof';
          const mat=new THREE.MeshBasicMaterial({map,side:THREE.DoubleSide,depthTest:architectural,depthWrite:architectural,
            polygonOffset:architectural,polygonOffsetFactor:-1,polygonOffsetUnits:-1,alphaTest:s.layer==='shore'?.2:0});
          if(s.layer==='shadow'){
            // Multiply leaves the existing streets, parcel colours and grass visible.
            mat.blending=THREE.CustomBlending;mat.blendSrc=THREE.SrcAlphaFactor;mat.blendDst=THREE.OneMinusSrcAlphaFactor;
          }
          materials.add(mat);
          const mesh=new THREE.Mesh(quad,mat);
          mesh.renderOrder=architectural?1:s.layer==='shadow'?-14:terrainOrder(s.owner)+1;
          scene.add(mesh);detailMeshes.push({s,mesh});
        }
        for (const feature of overlay) {
          for(const s of illustrations(feature))illustrate(s);
          if (isSyntheticBuilding(feature)) continue;
          const group = new THREE.Group(), overlayMaterial = flatMaterial(featureColor(feature));
          const indoor = isSyntheticIndoor(feature) && !!feature.insideId;
          if (indoor) overlayMaterial.depthTest = false;
          let point: Three.Mesh | undefined, direction: Three.Mesh | undefined;
          if ('polygon' in feature) {
            const plane = shape([feature.polygon]);
            if (!plane) continue;
            const geometry = keepGeometry(new THREE.ShapeGeometry(plane,1)); geometry.rotateX(-Math.PI/2);
            group.add(new THREE.Mesh(geometry,overlayMaterial));
          } else if ('path' in feature) {
            group.add(new THREE.Mesh(lineRibbon(feature.path,feature.kind === 'network' ? 1.5 : 2.5,feature.kind === 'network' && feature.elevation < 0),overlayMaterial));
            const arrow = feature.kind === 'network' && feature.endpointIds ? directionArrow(feature.path) : null;
            if (arrow) {
              direction = new THREE.Mesh(positionGeometry(arrow.flatMap(([x,z]) => [x,.06,z])),overlayMaterial);
              group.add(direction);
            }
          } else {
            const geometry = keepGeometry(feature.kind === 'node' ? new THREE.SphereGeometry(1,10,8) : new THREE.OctahedronGeometry(1));
            point = new THREE.Mesh(geometry,overlayMaterial);
            point.position.set(feature.point[0],0,feature.point[1]);
            point.renderOrder = feature.insideId ? 12 : 0;
            group.add(point);
            if (feature.kind === 'lift' && feature.stops && feature.stops > 1) {
              const shaft = new THREE.Mesh(keepGeometry(new THREE.BoxGeometry(.8,(feature.stops-1)*3,.8)),overlayMaterial);
              shaft.position.set(feature.point[0],(feature.stops-1)*1.5,feature.point[1]);
              shaft.name = 'lift-shaft';
              shaft.renderOrder = 12;
              group.add(shaft);
            }
          }
          const order=terrainOrder(feature);
          if(order<0){
            overlayMaterial.depthTest=false;overlayMaterial.depthWrite=false;
            group.traverse(object=>{object.renderOrder=order;});
          }
          if (indoor) group.traverse(object => { object.renderOrder = 12; });
          overlays.add(group);
          overlayObjects.set(feature.id,{feature,mesh:group,appearance:overlayMaterial,point,direction});
        }
        const boundaryPoints: number[] = [];
        for (const polygon of dataset.boundary) for (const ring of polygon) for (let i = 1; i < ring.length; i++) boundaryPoints.push(ring[i - 1][0], .5, ring[i - 1][1], ring[i][0], .5, ring[i][1]);
        if (boundaryPoints.length) { const geometry = keepGeometry(new THREE.BufferGeometry()); geometry.setAttribute('position', new THREE.Float32BufferAttribute(boundaryPoints, 3)); const m = new THREE.LineDashedMaterial({ color: '#6686a9', dashSize: 50, gapSize: 35 }); materials.add(m); const line = new THREE.LineSegments(geometry, m); line.computeLineDistances(); groups.boundary.add(line); }
        const labelSprites: Array<{ sprite: Three.Sprite; width: number; height: number }> = [];
        for (const label of dataset.labels.slice(0, 150)) {
          const canvas = document.createElement('canvas'), context = canvas.getContext('2d'); if (!context) continue; context.font = '500 28px system-ui, sans-serif'; canvas.width = Math.ceil(Math.min(440, context.measureText(label.name).width + 16)); canvas.height = 48; context.font = '500 28px system-ui, sans-serif'; context.textAlign = 'center'; context.textBaseline = 'middle'; context.lineWidth = 7; context.strokeStyle = '#f8fbff'; context.strokeText(label.name, canvas.width / 2, 24, 420); context.fillStyle = '#385e85'; context.fillText(label.name, canvas.width / 2, 24, 420);
          const texture = new THREE.CanvasTexture(canvas); textures.push(texture); const m = new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true }); materials.add(m); const sprite = new THREE.Sprite(m); sprite.position.set(label.position[0], 4, label.position[1]); sprite.renderOrder = 9; groups.labels.add(sprite); labelSprites.push({ sprite, width: canvas.width / 2, height: 24 });
        }
        function updateLabels() {
          if (!propsRef.current.layers.labels) return;
          const occupied: Array<[number, number, number, number]> = [];
          for (const label of labelSprites) { const p = label.sprite.position.clone().project(camera); const x = (p.x + 1) / 2 * size.width, y = (1 - p.y) / 2 * size.height; const w = label.width; const show = p.z >= -1 && p.z <= 1 && x > 30 && y > 50 && x < size.width - 30 && y < size.height - 40 && !occupied.some(r => x + w / 2 > r[0] && x - w / 2 < r[2] && y + 13 > r[1] && y - 13 < r[3]) && occupied.length < 24; label.sprite.visible = show; if (show) { occupied.push([x - w / 2, y - 13, x + w / 2, y + 13]); const units = span / camera.zoom / size.height; label.sprite.scale.set(label.width * units, label.height * units, 1); } }
        }
        function updateSelection() {
          if (selection) { groups.buildings.remove(selection); selection.traverse(object => { if (object instanceof THREE.Mesh || object instanceof THREE.LineSegments) { object.geometry.dispose(); geometries.delete(object.geometry); } }); selection = null; }
          selection = new THREE.Group();
          const ids = new Set([...(propsRef.current.featuredIds || []).slice(0, 64), ...(propsRef.current.selectedId ? [propsRef.current.selectedId] : [])]);
          for (const id of ids) {
            const building = byId.get(id); if (!building || !buildingIsVisible(building,propsRef.current)) continue;
            const isSelected = id === propsRef.current.selectedId;
            const pieces = extrude(building, propsRef.current.showEstimatedHeight !== false), merged = pieces.length ? mergeGeometries(pieces, false) : null; pieces.forEach(p => p.dispose());
            if (merged) {
              keepGeometry(merged);
              const fill = new THREE.Mesh(merged, isSelected ? building.syntheticKind ? selectedGlass : selectedMaterial : featuredMaterial); fill.renderOrder = 10; selection.add(fill);
              const edges = keepGeometry(new THREE.EdgesGeometry(merged)); const outline = new THREE.LineSegments(edges, isSelected ? outlineMaterial : featuredOutlineMaterial); outline.renderOrder = 11; selection.add(outline);
              if (propsRef.current.showEstimatedHeight !== false) for (const roof of roofMeshes.get(building.id) || []) {
                const geometry = keepGeometry(roof.geometry.clone());
                const roofFill = new THREE.Mesh(geometry, isSelected ? building.syntheticKind ? selectedGlass : selectedMaterial : featuredMaterial); roofFill.renderOrder = 10; selection.add(roofFill);
                const roofEdges = keepGeometry(new THREE.EdgesGeometry(geometry));
                const roofOutline = new THREE.LineSegments(roofEdges, isSelected ? outlineMaterial : featuredOutlineMaterial); roofOutline.renderOrder = 11; selection.add(roofOutline);
              }
            }
          }
          groups.buildings.add(selection);
          updateOverlays();
          dirty = true;
        }
        function updateOverlays() {
          const p = propsRef.current, visibility = engineeringVisibility(p);
          const showDirections = singleNetworkResource(candidateOverlay(p).filter(feature => visibleSyntheticFeature(feature,visibility)));
          const px=camera.zoom*size.height/span;
          for(const {s,mesh} of detailMeshes){
            const f=s.owner;
            mesh.visible=px>.17 && (!p.syntheticVisibleIds||p.syntheticVisibleIds.has(f.id)) && visibleSyntheticFeature(f,visibility)
              && (isSyntheticBuilding(f)
                ? p.heightMode!=='quality' && p.showEstimatedHeight!==false && (s.layer!=='shadow'||p.layers.areas)
                : f.id!==p.selectedId);
          }
          for (const { feature, mesh, appearance, point, direction } of overlayObjects.values()) {
            mesh.visible = (!p.syntheticVisibleIds || p.syntheticVisibleIds.has(feature.id)) && visibleSyntheticFeature(feature,visibility);
            if (!mesh.visible) continue;
            mesh.position.y = syntheticDrawElevation(feature,visibility,currentMode);
            appearance.color.set(feature.id === p.selectedId ? '#065b67' : featureColor(feature));
            if (direction) direction.visible = feature.id === p.selectedId || showDirections;
            if (point) {
              const metresPerPixel = span/camera.zoom/size.height;
              point.scale.setScalar(Math.max(.7,Math.min(16,metresPerPixel * (feature.id === p.selectedId ? 6 : 4))));
              const shaft = mesh.getObjectByName('lift-shaft');
              if (shaft) shaft.visible = currentMode === '3d' && visibility.interior?.floor === 'all';
            }
          }
        }
        function appearance() {
          const p = propsRef.current;
          for (const key of Object.keys(groups) as Array<keyof typeof groups>) groups[key].visible = p.layers[key];
          for (const key of Object.keys(buildingMaterials) as Array<keyof typeof buildingMaterials>) buildingMaterials[key].color.set(p.heightMode === 'quality' ? HEIGHT_COLORS[key] : '#e4e3dd');
          for (const roof of roofMaterials) roof.material.color.set(p.heightMode === 'quality' ? HEIGHT_COLORS[roof.source] : roof.color);
          for (const mesh of meshes) {
            mesh.visible = (!mesh.userData.syntheticId || !p.syntheticVisibleIds || p.syntheticVisibleIds.has(mesh.userData.syntheticId as string))
              && (!mesh.userData.pitchedRoof || p.showEstimatedHeight !== false);
            if (mesh.userData.source === 'assumed') mesh.scale.y = p.showEstimatedHeight === false ? .6 / Math.max(.6, mesh.userData.assumedHeight as number) : 1;
          }
          updateSelection(); dirty = true;
        }
        function resize() { size.width = Math.max(200, host!.clientWidth); size.height = Math.max(250, host!.clientHeight); const aspect = size.width / size.height; camera.left = -span * aspect / 2; camera.right = span * aspect / 2; camera.top = span / 2; camera.bottom = -span / 2; camera.updateProjectionMatrix(); renderer.setSize(size.width, size.height, false); dirty = true; }
        function direction(yaw = 0) { const distance = Math.max(5000, span * 2); camera.position.copy(controls.target).add(currentMode === '2d' ? new THREE.Vector3(0, distance, .001) : new THREE.Vector3(Math.sin(yaw) * distance * .76, distance * .65, Math.cos(yaw) * distance * .76)); camera.up.set(0, 1, 0); camera.lookAt(controls.target); }
        let lastYaw = 0;
        function setMode() {
          const b=propsRef.current.focusTarget;
          const refit=currentMode!==propsRef.current.mode&&b?.length===4&&districtFocus(b,propsRef.current)
            && Math.abs(controls.target.x-(b[0]+b[2])/2)<.1 && Math.abs(controls.target.z-(b[1]+b[3])/2)<.1
            && Math.abs(camera.zoom*size.height/span/districtScale(b,size,currentMode==='2d'?0:controls.getAzimuthalAngle(),currentMode)-1)<.07;
          if (currentMode === '3d') lastYaw = controls.getAzimuthalAngle(); currentMode = propsRef.current.mode; controls.enableRotate = currentMode === '3d'; controls.minPolarAngle = currentMode === '3d' ? .1 : 0; controls.maxPolarAngle = currentMode === '3d' ? Math.PI / 2.2 : .001; controls.mouseButtons.LEFT = currentMode === '3d' ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN; controls.touches.ONE = currentMode === '3d' ? THREE.TOUCH.ROTATE : THREE.TOUCH.PAN; direction(lastYaw); controls.update(); if(refit&&b?.length===4)fit(b);setHover(null); dirty = true; }
        function fit(bounds: MapBounds) { controls.target.set((bounds[0] + bounds[2]) / 2, 0, (bounds[1] + bounds[3]) / 2); span = Math.max(100, (bounds[2] - bounds[0]) / (size.width / size.height), (bounds[3] - bounds[1]) * (currentMode === '3d' ? .65 : 1)) * 1.2; camera.zoom = 1;
          if(districtFocus(bounds,propsRef.current)){
            lastYaw=currentMode==='3d'?.29:0;
            span=size.height/districtScale(bounds,size,lastYaw,currentMode);direction(lastYaw);
          }else direction();
          resize(); controls.update(); dirty = true;
        }
        const raycaster = new THREE.Raycaster();
        function webProject(point: MapPoint, elevation: number): MapPoint {
          const vector = new THREE.Vector3(point[0],elevation,point[1]).project(camera);
          return [(vector.x+1)/2*size.width,(1-vector.y)/2*size.height];
        }
        function pick(event: PointerEvent) {
          const props = propsRef.current, rect = renderer.domElement.getBoundingClientRect();
          const screen: MapPoint = [(event.clientX-rect.left)*size.width/rect.width,(event.clientY-rect.top)*size.height/rect.height];
          const hit = pickSceneFeature(screen,candidateOverlay(props),engineeringVisibility(props),currentMode,webProject,() => {
            raycaster.setFromCamera(new THREE.Vector2(screen[0]/size.width*2-1,1-screen[1]/size.height*2),camera);
            for (const hit of raycaster.intersectObjects(meshes.filter(mesh => mesh.visible),false)) {
              if (hit.faceIndex == null) continue;
              const id = triangleOwner(hit.object.userData.ranges as TriangleRange[],hit.faceIndex);
              if (id) return byId.get(id);
            }
          });
          return hit?.id ?? null;
        }
        const pointers = new Set<number>();
        let pointerStart: { id: number; point: MapPoint; moved: boolean } | null = null;
        const pointerDown = ((event: PointerEvent) => { pointers.add(event.pointerId); pointerStart = pointers.size === 1 && event.button === 0 && !event.shiftKey ? { id: event.pointerId, point: [event.clientX, event.clientY], moved: false } : null; setHover(null); }) as EventListener;
        const pointerUp = ((event: PointerEvent) => { if (pointerStart?.id === event.pointerId && !pointerStart.moved && pointers.size === 1 && Math.hypot(event.clientX - pointerStart.point[0], event.clientY - pointerStart.point[1]) < 5) { const id = pick(event); if (id) propsRef.current.onSelect(id); } pointers.delete(event.pointerId); pointerStart = null; }) as EventListener;
        const pointerCancel = ((event: PointerEvent) => { pointers.delete(event.pointerId); pointerStart = null; }) as EventListener;
        const pointerMove = ((event: PointerEvent) => { if (pointers.size) { if (pointerStart && Math.hypot(event.clientX - pointerStart.point[0], event.clientY - pointerStart.point[1]) >= 5) pointerStart.moved = true; return; } const id = pick(event), feature = id ? focusById.get(id) : null; renderer.domElement.style.cursor = feature ? 'pointer' : 'grab'; const rect = renderer.domElement.getBoundingClientRect(); setHover(feature ? { dataset, name: buildingLabel(feature), x: Math.min(size.width - 260, event.clientX - rect.left + 12), y: Math.max(45, event.clientY - rect.top - 55) } : null); }) as EventListener;
        const keyDown = ((event: KeyboardEvent) => {
          if (!['+', '=', '-', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'r', 'R'].includes(event.key)) return;
          event.preventDefault();
          if (event.key === 'Home') fit(dataset.initialBounds);
          else if (['+', '=', '-'].includes(event.key)) { camera.zoom = Math.max(.2, Math.min(800, camera.zoom * (event.key === '-' ? 1 / 1.4 : 1.4))); camera.updateProjectionMatrix(); }
          else if (/^r$/i.test(event.key)) { if (currentMode === '3d') direction(controls.getAzimuthalAngle() + Math.PI / 8); }
          else { const step = span / camera.zoom * .1, yaw = controls.getAzimuthalAngle(), x = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0, z = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0; const delta = new THREE.Vector3(x * Math.cos(yaw) + z * Math.sin(yaw), 0, -x * Math.sin(yaw) + z * Math.cos(yaw)); camera.position.add(delta); controls.target.add(delta); }
          controls.update(); dirty = true;
        }) as EventListener;
        const lost = ((event: Event) => { event.preventDefault(); dispose(); if (!cancelled) setResult({ dataset, overlay, state: 'fallback' }); }) as EventListener;
        pointerListeners.push(['pointerdown', pointerDown], ['pointerup', pointerUp], ['pointercancel', pointerCancel], ['pointermove', pointerMove], ['pointerleave', () => setHover(null)], ['keydown', keyDown], ['webglcontextlost', lost]); for (const [name, handler] of pointerListeners) renderer.domElement.addEventListener(name, handler);
        controls.addEventListener('change', () => { dirty = true; });
        resizeObserver = new ResizeObserver(resize); resizeObserver.observe(host);
        intersection = new IntersectionObserver(entries => { visible = entries[0]?.isIntersecting ?? true; if (visible) dirty = true; }); intersection.observe(host);
        function reportWebViewport() {
          const project = (point: MapPoint): MapPoint => { const v = new THREE.Vector3(point[0], 3, point[1]).project(camera); return [(v.x + 1) / 2 * size.width, (1 - v.y) / 2 * size.height]; };
          const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), ground: Three.Vector3[] = [];
          const viewportRay = new THREE.Raycaster();
          for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { viewportRay.setFromCamera(new THREE.Vector2(x, y), camera); const p = viewportRay.ray.intersectPlane(plane, new THREE.Vector3()); if (p) ground.push(p); }
          const center = project([controls.target.x, controls.target.z]), north = project([controls.target.x, controls.target.z - 100]);
          const metresPerPixel = span / camera.zoom / size.height;
          reportViewport({ points: projectScenePoints(propsRef.current.points || [], project, size, metresPerPixel,webProject,propsRef.current), metresPerPixel, northAngle: Math.atan2(north[0] - center[0], center[1] - north[1]) * 180 / Math.PI, bounds: ground.length ? [Math.min(...ground.map(p => p.x)), Math.min(...ground.map(p => p.z)), Math.max(...ground.map(p => p.x)), Math.max(...ground.map(p => p.z))] : dataset.bounds,
            camera: { center:[controls.target.x,controls.target.z], metresPerPixel, yaw: currentMode === '3d' ? -controls.getAzimuthalAngle() : -lastYaw, focusNonce: propsRef.current.focusNonce || 0 } });
        }
        function animate() { if (disposed) return; frame = requestAnimationFrame(animate); if (!visible || document.hidden) return; const changed = controls.update(); if (dirty || changed) { updateLabels(); updateOverlays(); renderer.render(scene, camera); reportWebViewport(); dirty = false; } }
        webglRef.current = { select: updateSelection, view: setMode, appearance, zoom: factor => { camera.zoom = Math.max(.2, Math.min(800, camera.zoom * factor)); camera.updateProjectionMatrix(); dirty = true; }, home: all => fit(all ? dataset.bounds : dataset.initialBounds), north: () => { direction(); controls.update(); dirty = true; }, rotate: () => { if (currentMode === '3d') { direction(controls.getAzimuthalAngle() + Math.PI / 8); controls.update(); dirty = true; } }, focus: target => { const bounds = focusBounds(target, focusById.get(propsRef.current.selectedId || '')); if (bounds) fit(bounds); } };
        setMode();
        const bookmark = cameraRef.current;
        if (bookmark && bookmark.focusNonce === (propsRef.current.focusNonce || 0)) {
          controls.target.set(bookmark.center[0],0,bookmark.center[1]);
          span = Math.max(1,bookmark.metresPerPixel*size.height);
          camera.zoom = 1;
          lastYaw = -bookmark.yaw;
          direction(lastYaw); resize(); controls.update();
        } else {
          fit(dataset.initialBounds);
          if ((propsRef.current.focusNonce ?? 0) > 0 || propsRef.current.selectedId) webglRef.current.focus(propsRef.current.focusTarget);
        }
        appearance(); animate();
        if (!cancelled) setResult({ dataset, overlay, state: 'ready' });
      } catch { dispose(); if (!cancelled) setResult({ dataset, overlay, state: 'fallback' }); }
    }
    void initialize();
    return () => { cancelled = true; dispose(); };
  }, [dataset, overlay, reportViewport]);

  useEffect(() => { webglRef.current?.select(); cpuRef.current?.select(); }, [selectedId, props.featuredIds]);
  useEffect(() => { webglRef.current?.view(); cpuRef.current?.view(); }, [mode]);
  useEffect(() => { webglRef.current?.appearance(); cpuRef.current?.appearance(); }, [heightMode, layers, showEstimatedHeight, props.points, props.syntheticVisibleIds, props.engineeringVisibility]);
  useEffect(() => {
    if (focusNonce === lastFocusNonce.current) return;
    lastFocusNonce.current = focusNonce;
    if (focusNonce > 0) { webglRef.current?.focus(propsRef.current.focusTarget); cpuRef.current?.focus(propsRef.current.focusTarget); }
  }, [focusNonce]);

  return <div className="aktau-city-scene" data-renderer={renderer}>
    <div className="aktau-webgl-host" ref={hostRef} style={{ visibility: renderer === 'ready' ? 'visible' : 'hidden' }}/>
    {renderer !== 'ready' && <CanvasMap propsRef={propsRef} runtimeRef={cpuRef} cameraRef={cameraRef} dataset={dataset} reportViewport={reportViewport}/>}
    <div className="aktau-scene-caption"><span>{props.placeCaption ? props.placeCaption + ' · ' + (mode === '3d' ? '3D-модель' : 'схема') : 'Актау · ' + (mode === '3d' ? 'геомодель города' : 'карта города')}</span>{renderer === 'loading' && <span className="aktau-scene-loading"><LoaderCircle size={14} className="spin"/>{progress?.dataset === dataset ? `Подготовка 3D · ${progress.percent}%` : 'Подготовка 3D'}</span>}</div>
    <div className="aktau-scene-presets" aria-label="Масштаб обзора Актау">
      <button type="button" onClick={() => active()?.home()} title="Городская застройка Актау"><House size={15}/>Город</button>
      <button type="button" onClick={() => active()?.home(true)} title="Вся территория городской администрации"><Maximize2 size={15}/>Вся территория</button>
      {selectedId && <button type="button" onClick={() => active()?.focus()}><Crosshair size={15}/>Выбранный объект</button>}
    </div>
    <div className="aktau-point-layer" aria-label="Инфраструктура на карте">{viewport?.points.map(point => {
      const item = pointById.get(point.id); if (!item) return null;
      const style = POINT_STYLES[item.category] || { color: '#456888', label: 'Объект', icon: MapPin }, Icon = style.icon;
      return <button type="button" key={item.id} className={`aktau-map-point ${point.label ? 'with-label' : ''} ${item.category === 'house' ? 'is-house' : ''} ${item.geometryTarget ? 'is-geometry-target' : ''} ${point.edge ? 'r13-district-sign' : ''}`} aria-pressed={point.edge ? item.id===selectedId : undefined} style={{ left: point.x, top: point.y, color: style.color, width: point.signWidth }} onClick={() => props.onPointSelect?.(item.id)} title={`${style.label}: ${item.name}${item.badge ? ' · '+item.badge : ''}`} aria-label={`Открыть объект: ${item.name}`}><span className="aktau-point-marker" style={{ backgroundColor: item.tone || style.color }}><Icon size={item.category === 'house' ? 19 : 16}/></span><span className="aktau-point-label" style={!point.edge && point.label && point.capWidth !== undefined ? {maxWidth:point.capWidth} : undefined}>{point.caption ?? item.name}</span></button>;
    })}</div>
    <button type="button" className="aktau-north-control" onClick={() => active()?.north()} aria-label="Ориентировать карту на север" title="Север наверху"><svg viewBox="0 0 20 28" aria-hidden="true" style={{ transform: `rotate(${viewport?.northAngle || 0}deg)` }}><path d="M10 1L18 24L10 19L2 24Z" fill="#2c638f"/><path d="M10 1V19L2 24Z" fill="#87a9c7"/></svg><span>Север</span></button>
    <div className="aktau-scene-controls" aria-label="Управление картой Актау">
      <button type="button" onClick={() => active()?.zoom(1.5)} aria-label="Приблизить Актау" title="Приблизить"><Plus size={19}/></button>
      <button type="button" onClick={() => active()?.zoom(1 / 1.5)} aria-label="Отдалить Актау" title="Отдалить"><Minus size={19}/></button>
      <span/>
      <button type="button" onClick={() => active()?.focus()} disabled={!selectedId} aria-label="Приблизить выбранное здание" title="К выбранному зданию"><Crosshair size={18}/></button>
      {mode === '3d' && <button type="button" onClick={() => active()?.rotate()} aria-label="Повернуть карту Актау" title="Повернуть модель"><RotateCcw size={18}/></button>}
    </div>
    <TerritoryOverview dataset={dataset} viewport={viewport} selected={selected} onOpen={() => active()?.home(true)}/>
    {viewport && <div className="aktau-map-scale" aria-label={`Масштаб карты: ${mapScale(viewport.metresPerPixel).label}`}><span>{mapScale(viewport.metresPerPixel).label}</span><i style={{ width: mapScale(viewport.metresPerPixel).width }}/></div>}
    {renderer === 'ready' && hover?.dataset === dataset && <div className="aktau-map-tooltip" style={{ left: Math.max(12, hover.x), top: hover.y }}>{hover.name}</div>}
    <div className="aktau-map-help">{renderer === 'ready' && mode === '3d' ? 'Перетаскивание — поворот · правая кнопка — перемещение' : mode === '3d' ? 'Перетаскивание — перемещение · Shift — поворот' : 'Перетаскивание — перемещение'} · колесо — масштаб</div>
    <span className="aktau-map-sr" role="status" aria-live="polite">{selected ? `Выбрано: ${buildingLabel(selected)}` : 'Выберите здание на карте или через поиск'}</span>
  </div>;
}
