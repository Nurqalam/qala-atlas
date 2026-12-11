'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Crosshair, Minus, Plus, RotateCcw } from 'lucide-react';
import type { Entity, Relation } from '@/lib/contracts';
import './city-scene.css';

export interface CitySceneProps {
  entities: Entity[];
  relations: Relation[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  mode: '3d' | '2d';
  layer: 'all' | 'water' | 'heat' | 'electric';
  focusNonce?: number;
}

type Runtime = {
  select: (id: string | null) => void;
  view: (mode: CitySceneProps['mode']) => void;
  layer: (layer: CitySceneProps['layer']) => void;
  zoom: (factor: number) => void;
  home: () => void;
  focus: (id: string | null) => void;
  dispose: () => void;
};

const NETWORK_COLORS = { water: '#309bc7', heat: '#e7954d', electric: '#9b79c7' };

function networkKind(entity?: Entity): keyof typeof NETWORK_COLORS {
  const value = `${entity?.data.resource ?? ''} ${entity?.name ?? ''}`.toLowerCase();
  if (/heat|тепл|отоп/.test(value)) return 'heat';
  if (/electric|элект/.test(value)) return 'electric';
  return 'water';
}

function positionedAncestor(id: string | null, map: Map<string, Entity>): Entity | undefined {
  const seen = new Set<string>();
  let current = id ? map.get(id) : undefined;
  while (current && !seen.has(current.id)) {
    if (current.position && current.typeId !== 'network') return current;
    seen.add(current.id);
    current = current.parentId ? map.get(current.parentId) : undefined;
  }
  return undefined;
}

function shortLabel(entity: Entity): string {
  if (entity.typeId === 'building') return entity.name.match(/\d+/)?.[0] ?? 'Дом';
  if (entity.typeId === 'park') return 'Сквер';
  if (entity.typeId === 'courtyard') return 'Площадка';
  if (entity.typeId === 'facility') return /школ/i.test(entity.name) ? 'Школа' : 'Объект';
  return entity.name.split(' ').slice(0, 2).join(' ');
}

function FlatFallback({ entities, relations, selectedId, onSelect, layer, zoom }: CitySceneProps & { zoom: number }) {
  const map = useMemo(() => new Map(entities.map(entity => [entity.id, entity])), [entities]);
  const selected = positionedAncestor(selectedId, map)?.id;
  const size = 250 / zoom;
  const objects = entities.filter(entity => entity.position && entity.typeId !== 'network');
  return (
    <svg className="qala-flat-map" viewBox={`${-size / 2} ${-size * .43} ${size} ${size * .86}`} aria-label="План учебного квартала. Выберите объект на карте.">
      <defs>
        <pattern id="qala-map-grid" width="10" height="10" patternUnits="userSpaceOnUse"><path d="M 10 0 L 0 0 0 10" fill="none" stroke="#dce5e8" strokeWidth=".25" /></pattern>
        <filter id="qala-map-shadow"><feDropShadow dx="0" dy="1" stdDeviation="1" floodColor="#324b54" floodOpacity=".13" /></filter>
      </defs>
      <rect x="-160" y="-140" width="320" height="280" fill="#edf3f4" />
      <rect x="-160" y="-140" width="320" height="280" fill="url(#qala-map-grid)" />
      <path d="M -132 0 H 132 M 0 -120 V 120 M -112 -100 H 112 V 100 H -112 Z" fill="none" stroke="#d5dfe2" strokeWidth="10" />
      <path d="M -132 0 H 132 M 0 -120 V 120 M -112 -100 H 112 V 100 H -112 Z" fill="none" stroke="white" strokeWidth=".55" strokeDasharray="3 3" />
      {objects.map(entity => {
        const p = entity.position!;
        const park = entity.typeId === 'park' || entity.typeId === 'courtyard';
        const active = entity.id === selected;
        return <g key={entity.id} role="button" tabIndex={0} aria-label={`Открыть ${entity.name}`} onClick={() => onSelect(entity.id)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(entity.id); } }} className="qala-flat-object" transform={`translate(${p.x} ${p.z}) rotate(${(p.rotation ?? 0) * 180 / Math.PI})`}>
          <title>{entity.name}</title>
          <rect x={-p.width / 2 - 2} y={-p.depth / 2 - 2} width={p.width + 4} height={p.depth + 4} rx="1.5" fill={park ? '#d2e4d4' : '#e5ecee'} />
          <rect x={-p.width / 2} y={-p.depth / 2} width={p.width} height={p.depth} rx="1" fill={park ? '#bad4ba' : active ? '#a9d7c8' : '#f9fbfb'} stroke={active ? '#087f69' : park ? '#a4c6aa' : '#b6c6cd'} strokeWidth={active ? 1.2 : .6} filter="url(#qala-map-shadow)" />
          {park && [-1, 1].flatMap(x => [-1, 1].map(z => <circle key={`${x}${z}`} cx={x * p.width * .27} cy={z * p.depth * .28} r="2.7" fill="#719b7e" />))}
          <text textAnchor="middle" dominantBaseline="central" fill={active ? '#086651' : '#516772'} fontSize={park ? 3.4 : 4.1} fontWeight="650">{shortLabel(entity)}</text>
        </g>;
      })}
      {relations.filter(relation => relation.type === 'supplies').map(relation => {
        const from = map.get(relation.fromId);
        const to = positionedAncestor(relation.toId, map);
        if (!from?.position || !to?.position) return null;
        const kind = networkKind(from);
        if (layer !== 'all' && layer !== kind) return null;
        const a = from.position; const b = to.position;
        return <path key={relation.id} d={`M ${a.x} ${a.z} L ${b.x} ${a.z} L ${b.x} ${b.z}`} fill="none" stroke={NETWORK_COLORS[kind]} strokeWidth={layer === 'all' ? .65 : 1.4} opacity={layer === 'all' ? .45 : .9} strokeLinecap="round" pointerEvents="none" />;
      })}
    </svg>
  );
}

// CPU/SVG projection keeps the spatial model usable on devices without WebGL.
// The coordinates are the same demonstration coordinates used by the 3D renderer.
function AxonometricFallback({ entities, relations, selectedId, onSelect, layer, zoom }: CitySceneProps & { zoom: number }) {
  const map = useMemo(() => new Map(entities.map(entity => [entity.id, entity])), [entities]);
  const selected = positionedAncestor(selectedId, map)?.id;
  const objects = entities.filter(entity => entity.position && entity.typeId !== 'network')
    .sort((a, b) => (a.position!.x + a.position!.z) - (b.position!.x + b.position!.z));
  const project = (x: number, z: number, height = 0): [number, number] => [(x - z) * .84, (x + z) * .42 - height * .95];
  const points = (vertices: Array<[number, number]>) => vertices.map(vertex => vertex.map(value => value.toFixed(2)).join(',')).join(' ');
  const groundRect = (x: number, z: number, width: number, depth: number, height = 0) => points([
    project(x - width / 2, z - depth / 2, height), project(x + width / 2, z - depth / 2, height),
    project(x + width / 2, z + depth / 2, height), project(x - width / 2, z + depth / 2, height),
  ]);
  const width = 426 / zoom; const height = 258 / zoom;
  const tree = (x: number, z: number, key: string, scale = 1) => {
    const base = project(x, z); const top = project(x, z, 5 * scale);
    return <g key={key} pointerEvents="none">
      <ellipse cx={base[0] + 1.4} cy={base[1] + .6} rx={3.9 * scale} ry={1.8 * scale} fill="#3e6957" opacity=".1" />
      <path d={`M ${base[0]} ${base[1]} L ${top[0]} ${top[1]}`} stroke="#829181" strokeWidth={.75 * scale} />
      <path d={`M ${top[0]} ${top[1] - 3.2 * scale} Q ${top[0] + 4.1 * scale} ${top[1] - 2.2 * scale} ${top[0] + 3.4 * scale} ${top[1] + .9 * scale} Q ${top[0] + 1.1 * scale} ${top[1] + 3.5 * scale} ${top[0] - 2.9 * scale} ${top[1] + 1.5 * scale} Q ${top[0] - 4.3 * scale} ${top[1] - 1.7 * scale} ${top[0]} ${top[1] - 3.2 * scale} Z`} fill="#8bb49b" />
      <path d={`M ${top[0]} ${top[1] - 3.2 * scale} Q ${top[0] + 4.1 * scale} ${top[1] - 2.2 * scale} ${top[0] + 3.4 * scale} ${top[1] + .9 * scale} Q ${top[0] + 1.5 * scale} ${top[1] + 2.9 * scale} ${top[0]} ${top[1] + 2.1 * scale} Z`} fill="#719b83" />
    </g>;
  };

  return <svg className="qala-flat-map qala-axonometric-map" data-projection="axonometric" viewBox={`${-width / 2} ${-height / 2 - 2} ${width} ${height}`} aria-label="Объёмная схема учебного квартала. Выберите здание, территорию или инженерную сеть.">
    <defs>
      <linearGradient id="qala-iso-ground" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#edf3f3" /><stop offset="1" stopColor="#e2ecec" /></linearGradient>
      <linearGradient id="qala-iso-roof" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#ffffff" /><stop offset="1" stopColor="#e7eff1" /></linearGradient>
      <filter id="qala-iso-shadow" x="-30%" y="-30%" width="160%" height="170%"><feGaussianBlur stdDeviation="3.5" /></filter>
    </defs>
    <polygon points={groundRect(5, 7, 254, 222, -7)} fill="#8fa6af" opacity=".15" filter="url(#qala-iso-shadow)" />
    <polygon points={points([project(127, -111), project(127, 111), project(127, 111, -5), project(127, -111, -5)])} fill="#c9d8dd" />
    <polygon points={points([project(-127, 111), project(127, 111), project(127, 111, -5), project(-127, 111, -5)])} fill="#d3e0e2" />
    <polygon points={groundRect(0, 0, 254, 222)} fill="url(#qala-iso-ground)" stroke="#dce6e8" strokeWidth=".6" />
    {Array.from({ length: 13 }, (_, index) => -120 + index * 20).map(n => <g key={`grid-${n}`} stroke="#d4e1e4" strokeWidth=".3" opacity=".55">
      <line x1={project(n, -110)[0]} y1={project(n, -110)[1]} x2={project(n, 110)[0]} y2={project(n, 110)[1]} />
      {Math.abs(n) < 111 && <line x1={project(-126, n)[0]} y1={project(-126, n)[1]} x2={project(126, n)[0]} y2={project(126, n)[1]} />}
    </g>)}
    {[[254, 12, 0, 0], [12, 222, 0, 0], [236, 8, 0, -102], [236, 8, 0, 102], [8, 204, -116, 0], [8, 204, 116, 0]].map(([w, d, x, z], index) => <g key={`road-${index}`}>
      <polygon points={groundRect(x, z, w + 3, d + 3, .15)} fill="#e1e9e9" />
      <polygon points={groundRect(x, z, w, d, .2)} fill="#becdd4" />
    </g>)}
    {[-102, 0, 102].map(z => <line key={`lane-x-${z}`} x1={project(-115, z, .3)[0]} y1={project(-115, z, .3)[1]} x2={project(115, z, .3)[0]} y2={project(115, z, .3)[1]} stroke="#f8fbfc" strokeWidth=".45" strokeDasharray="3 4" />)}
    {[-116, 0, 116].map(x => <line key={`lane-z-${x}`} x1={project(x, -102, .3)[0]} y1={project(x, -102, .3)[1]} x2={project(x, 102, .3)[0]} y2={project(x, 102, .3)[1]} stroke="#f8fbfc" strokeWidth=".45" strokeDasharray="3 4" />)}
    {[-11, 11].flatMap(x => [-4, -2, 0, 2, 4].map(z => <polygon key={`cross-x-${x}-${z}`} points={groundRect(x, z, 3, .7, .4)} fill="#f8fbfa" />))}
    {[-11, 11].flatMap(z => [-4, -2, 0, 2, 4].map(x => <polygon key={`cross-z-${x}-${z}`} points={groundRect(x, z, .7, 3, .4)} fill="#f8fbfa" />))}
    {relations.filter(relation => relation.type === 'supplies').map(relation => {
      const from = map.get(relation.fromId); const to = positionedAncestor(relation.toId, map);
      if (!from?.position || !to?.position) return null;
      const kind = networkKind(from); if (layer !== 'all' && layer !== kind) return null;
      const offset = kind === 'water' ? -2 : kind === 'heat' ? 0 : 2;
      const a = project(from.position.x + offset, from.position.z + offset, .7);
      const b = project(to.position.x + offset, from.position.z + offset, .7);
      const c = project(to.position.x + offset, to.position.z + to.position.depth / 2 + 2, .7);
      const d = `M ${a[0]} ${a[1]} L ${b[0]} ${b[1]} L ${c[0]} ${c[1]}`;
      const active = selectedId === from.id;
      return <g key={relation.id} className="qala-iso-network" role="button" tabIndex={0} aria-label={`Открыть ${from.name}`} onClick={() => onSelect(from.id)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(from.id); } }}>
        <title>{from.name}</title>
        <path d={d} fill="none" stroke="transparent" strokeWidth="5" />
        <path d={d} fill="none" stroke={NETWORK_COLORS[kind]} strokeWidth={active ? 1.6 : layer === 'all' ? .7 : 1.2} opacity={active || layer !== 'all' ? .95 : .33} strokeLinecap="round" strokeLinejoin="round" />
        <circle cx={c[0]} cy={c[1]} r={active ? 1.5 : .85} fill={NETWORK_COLORS[kind]} opacity={layer === 'all' && !active ? .5 : 1} />
      </g>;
    })}
    {objects.map(entity => {
      const p = entity.position!; const active = entity.id === selected;
      const park = entity.typeId === 'park' || entity.typeId === 'courtyard';
      const h = park ? .5 : Math.max(3, p.height);
      const w = p.width / 2; const d = p.depth / 2;
      const angle = p.rotation ?? 0;
      const local = (x: number, z: number, y = 0) => project(p.x + x * Math.cos(angle) - z * Math.sin(angle), p.z + x * Math.sin(angle) + z * Math.cos(angle), y);
      const quad = (vertices: Array<[number, number, number]>) => points(vertices.map(([x, z, y]) => local(x, z, y)));
      const top = quad([[-w,-d,h],[w,-d,h],[w,d,h],[-w,d,h]]);
      const roofCenter = local(0, 0, h + (park ? 7 : 5));
      const labelText = shortLabel(entity);
      const labelWidth = entity.typeId === 'building' ? Math.max(12.8, labelText.length * 3.6 + 5) : Math.max(30, Math.min(72, labelText.length * 3 + 8));
      const wallLight = active ? '#9ecfbd' : entity.typeId === 'business' ? '#bed5cf' : '#d7e2e7';
      const wallDark = active ? '#72b49c' : entity.typeId === 'business' ? '#9dbdb4' : '#b9cdd6';
      const shadow = quad([[-w+5,-d+9,0],[w+5,-d+9,0],[w+5,d+9,0],[-w+5,d+9,0]]);
      const floors = Math.max(1, Math.min(10, Math.floor(h / 4)));
      const colsW = Math.max(2, Math.floor(p.width / 4.5)); const colsD = Math.max(2, Math.floor(p.depth / 4.5));
      const windows = park ? [] : Array.from({length: floors}, (_, floor) => {
        const y = 2.4 + floor * (h - 3.4) / floors;
        return <g key={`floor-${floor}`} fill={active ? '#3d8f79' : '#6f93a5'} opacity={active ? .6 : .47} pointerEvents="none">
          {Array.from({length: colsW}, (_, col) => { const x = -w + (col + .5) * p.width / colsW; return <polygon key={`w-${col}`} points={quad([[x-.7,d+.02,y-.65],[x+.7,d+.02,y-.65],[x+.7,d+.02,y+.65],[x-.7,d+.02,y+.65]])} />; })}
          {Array.from({length: colsD}, (_, col) => { const z = -d + (col + .5) * p.depth / colsD; return <polygon key={`d-${col}`} points={quad([[w+.02,z-.7,y-.65],[w+.02,z+.7,y-.65],[w+.02,z+.7,y+.65],[w+.02,z-.7,y+.65]])} />; })}
        </g>;
      });
      return <g key={entity.id} className={`qala-iso-object ${active ? 'is-selected' : ''}`} role="button" tabIndex={0} aria-label={`Открыть ${entity.name}`} onClick={() => onSelect(entity.id)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(entity.id); } }}>
        <title>{entity.name}</title>
        {!park && <polygon points={shadow} fill="#718d97" opacity=".12" pointerEvents="none" />}
        <polygon className="qala-iso-footprint" points={quad([[-w-2.2,-d-2.2,.2],[w+2.2,-d-2.2,.2],[w+2.2,d+2.2,.2],[-w-2.2,d+2.2,.2]])} fill={active ? '#abd7c9' : park ? '#d1e3d0' : '#e1e9eb'} stroke={active ? '#299a7c' : '#d5e1e4'} strokeWidth={active ? .8 : .35} />
        <polygon points={quad([[w,-d,0],[w,d,0],[w,d,h],[w,-d,h]])} fill={park ? '#a6c5ac' : wallDark} stroke={park ? '#a6c5ac' : active ? '#70b49a' : '#a8bfc9'} strokeWidth=".3" />
        <polygon points={quad([[-w,d,0],[w,d,0],[w,d,h],[-w,d,h]])} fill={park ? '#b5d0b9' : wallLight} stroke={park ? '#b5d0b9' : active ? '#80bfa6' : '#bfd0d7'} strokeWidth=".3" />
        {windows}
        <polygon className="qala-iso-roof" points={top} fill={park ? '#bdd5bd' : active ? '#c9e8da' : 'url(#qala-iso-roof)'} stroke={active ? '#70b49a' : park ? '#a6c5ac' : '#aebfc7'} strokeWidth=".55" />
        {!park && <>
          <polygon points={quad([[-w+1.2,-d+1.2,h+.1],[w-1.2,-d+1.2,h+.1],[w-1.2,d-1.2,h+.1],[-w+1.2,d-1.2,h+.1]])} fill="none" stroke={active ? '#9acdb7' : '#d7e3e6'} strokeWidth=".75" />
          <polygon points={quad([[-2,-2,h+.3],[3,-2,h+.3],[3,2,h+.3],[-2,2,h+.3]])} fill="#9eb5bf" opacity=".45" />
          <polygon points={quad([[-2,-2,h+1.4],[3,-2,h+1.4],[3,2,h+1.4],[-2,2,h+1.4]])} fill="#d9e4e7" stroke="#b8ccd3" strokeWidth=".3" />
          <polygon points={quad([[-1.3,d+.03,.4],[1.3,d+.03,.4],[1.3,d+.03,3.1],[-1.3,d+.03,3.1]])} fill={active ? '#579c85' : '#8ca7b3'} />
        </>}
        {park && <>
          <polygon points={quad([[-w,-.85,h+.05],[w,-.85,h+.05],[w,.85,h+.05],[-w,.85,h+.05]])} fill="#e1e6d8" />
          <polygon points={quad([[-.85,-d,h+.1],[.85,-d,h+.1],[.85,d,h+.1],[-.85,d,h+.1]])} fill="#e1e6d8" />
          {[-1,1].flatMap(ix => [-1,1].map(iz => tree(p.x + ix * w * .56, p.z + iz * d * .55, `tree-${ix}-${iz}`, .85)))}
          {entity.typeId === 'courtyard' && <polygon points={quad([[-2,-2,2.3],[2,-2,2.3],[2,2,2.3],[-2,2,2.3]])} fill="#ddb17f" stroke="#c89c6d" strokeWidth=".5" />}
        </>}
        {(entity.typeId === 'building' || entity.typeId === 'facility' || park || active) && <g className="qala-iso-label" pointerEvents="none">
          <rect x={roofCenter[0] - labelWidth / 2} y={roofCenter[1] - 4.8} width={labelWidth} height="9.6" rx="3.5" fill={active ? '#147b64' : '#ffffff'} fillOpacity={active ? 1 : .94} stroke={active ? '#147b64' : '#dbe6e9'} strokeWidth=".4" />
          <text x={roofCenter[0]} y={roofCenter[1] + .25} textAnchor="middle" dominantBaseline="middle" fill={active ? '#ffffff' : '#5d7c89'} fontSize={entity.typeId === 'building' ? 6 : 4.5} fontWeight="650">{labelText}</text>
        </g>}
      </g>;
    })}
    {[-88,-66,-44,44,66,88].map(n => tree(n, 9, `avenue-${n}`, .7))}
  </svg>;
}

export function CityScene(props: CitySceneProps) {
  const { entities, relations, selectedId, mode, layer, focusNonce = 0 } = props;
  const hostRef = useRef<HTMLDivElement>(null);
  const runtimeRef = useRef<Runtime | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const [renderResult, setRenderResult] = useState<{ modelKey: string; status: 'ready' | 'fallback' } | null>(null);
  const [hover, setHover] = useState<{ modelKey: string; mode: CitySceneProps['mode']; name: string; x: number; y: number } | null>(null);
  const [fallbackZoom, setFallbackZoom] = useState(1);
  const modelKey = useMemo(() => JSON.stringify({ entities: entities.map(({ id, typeId, name, parentId, position, status, data }) => ({ id, typeId, name, parentId, position, status, resource: data.resource })), relations: relations.filter(r => r.type === 'supplies') }), [entities, relations]);
  const renderState = renderResult?.modelKey === modelKey ? renderResult.status : 'loading';
  const visibleHover = hover?.modelKey === modelKey && hover.mode === mode ? hover : null;

  useEffect(() => {
    let cancelled = false;
    let cleanup: (() => void) | undefined;
    const host = hostRef.current;
    if (!host) return;

    async function initialize() {
      try {
        const [THREE, { OrbitControls }] = await Promise.all([
          import('three'),
          import('three/addons/controls/OrbitControls.js'),
        ]);
        if (cancelled || !host) return;
        const entityMap = new Map(propsRef.current.entities.map(entity => [entity.id, entity]));
        const mapped = propsRef.current.entities.filter(entity => entity.position && entity.typeId !== 'network');
        const scene = new THREE.Scene();
        scene.background = new THREE.Color('#edf3f5');
        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'low-power' });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.22;
        renderer.domElement.setAttribute('aria-label', 'Интерактивная 3D-модель учебного квартала. Для выбора объекта используйте карту или реестр.');
        renderer.domElement.setAttribute('role', 'img');
        renderer.domElement.style.touchAction = 'none';
        host.appendChild(renderer.domElement);

        const camera = new THREE.OrthographicCamera(-140, 140, 100, -100, .1, 1500);
        const controls = new OrbitControls(camera, renderer.domElement);
        const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        controls.enableDamping = !reducedMotion;
        controls.dampingFactor = .12;
        controls.enablePan = true;
        controls.screenSpacePanning = true;
        controls.minZoom = .5;
        controls.maxZoom = 4;
        controls.minPolarAngle = .15;
        controls.maxPolarAngle = Math.PI / 2.16;
        controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
        controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
        const hemi = new THREE.HemisphereLight('#faffff', '#9daeb8', 2.1);
        scene.add(hemi);
        const sun = new THREE.DirectionalLight('#fffaf0', 3.5);
        sun.position.set(-90, 180, 95);
        sun.castShadow = true;
        sun.shadow.mapSize.set(1536, 1536);
        sun.shadow.camera.left = -170; sun.shadow.camera.right = 170;
        sun.shadow.camera.top = 160; sun.shadow.camera.bottom = -160;
        sun.shadow.camera.near = 10; sun.shadow.camera.far = 500;
        sun.shadow.normalBias = .5;
        sun.shadow.bias = -.0002;
        sun.shadow.radius = 3;
        scene.add(sun);

        const materials: InstanceType<typeof THREE.Material>[] = [];
        const geometries: InstanceType<typeof THREE.BufferGeometry>[] = [];
        const textures: InstanceType<typeof THREE.Texture>[] = [];
        const mat = (color: string, extra: Record<string, unknown> = {}) => {
          const material = new THREE.MeshStandardMaterial({ color, roughness: .88, metalness: 0, ...extra });
          materials.push(material); return material;
        };
        const boxGeo = new THREE.BoxGeometry(1, 1, 1); geometries.push(boxGeo);
        const box = (parent: InstanceType<typeof THREE.Object3D>, width: number, height: number, depth: number, x: number, y: number, z: number, material: InstanceType<typeof THREE.Material>) => {
          const mesh = new THREE.Mesh(boxGeo, material);
          mesh.scale.set(width, height, depth); mesh.position.set(x, y, z);
          mesh.castShadow = true; mesh.receiveShadow = true; parent.add(mesh); return mesh;
        };
        const groundMaterial = mat('#e0e9e9');
        const streetMaterial = mat('#b9c7cf');
        const sidewalkMaterial = mat('#e2e9e9');
        const roadMarkMaterial = mat('#f7faf9');
        const curbMaterial = mat('#d6e0e1');
        const roofMaterial = mat('#f1f5f3');
        const roofEquipmentMaterial = mat('#aebec3');
        const trunkMaterial = mat('#8b8d7b');
        const leafMaterial = mat('#6e9e8b');
        const paleLeafMaterial = mat('#8db39d');
        const ground = box(scene, 254, 3, 222, 0, -2.1, 0, groundMaterial);
        ground.castShadow = false;
        const grid = new THREE.GridHelper(250, 25, '#d2dfe1', '#dae4e5');
        grid.position.y = -.54;
        const gridMat = grid.material as InstanceType<typeof THREE.Material>;
        gridMat.transparent = true; gridMat.opacity = .28;
        materials.push(gridMat); geometries.push(grid.geometry); scene.add(grid);
        // Road geometry is intentionally schematic: the demonstration has no real geodata.
        for (const [w, d, x, z] of [[254, 12, 0, 0], [12, 222, 0, 0], [236, 8, 0, -102], [236, 8, 0, 102], [8, 204, -116, 0], [8, 204, 116, 0]]) {
          box(scene, w + 3, .16, d + 3, x, -.2, z, curbMaterial);
          box(scene, w, .18, d, x, -.08, z, streetMaterial);
        }
        for (let p = -106; p <= 106; p += 11) {
          if (Math.abs(p) < 8) continue;
          box(scene, 4, .04, .35, p, .03, 0, roadMarkMaterial);
          if (Math.abs(p) < 96) box(scene, .35, .04, 4, 0, .03, p, roadMarkMaterial);
        }
        for (const x of [-11, 11]) for (let z = -4; z < 5; z += 1.5) box(scene, 3.5, .05, .75, x, .04, z, roadMarkMaterial);
        for (const z of [-11, 11]) for (let x = -4; x < 5; x += 1.5) box(scene, .75, .05, 3.5, x, .04, z, roadMarkMaterial);

        const treeGeometry = new THREE.IcosahedronGeometry(1, 1); geometries.push(treeGeometry);
        const trunkGeometry = new THREE.CylinderGeometry(.22, .34, 2.4, 5); geometries.push(trunkGeometry);
        function tree(parent: InstanceType<typeof THREE.Object3D>, x: number, z: number, size = 1, pale = false) {
          const trunk = new THREE.Mesh(trunkGeometry, trunkMaterial); trunk.position.set(x, 1.35 * size, z); trunk.scale.setScalar(size); parent.add(trunk);
          const crown = new THREE.Mesh(treeGeometry, pale ? paleLeafMaterial : leafMaterial); crown.position.set(x, 3.4 * size, z); crown.scale.set(1.8 * size, 2.3 * size, 1.8 * size); crown.castShadow = true; parent.add(crown);
        }
        for (let n = -96; n <= 96; n += 16) {
          if (Math.abs(n) < 18) continue;
          tree(scene, n, 9, .83, n % 32 === 0);
          tree(scene, 9, n, .85, n % 32 !== 0);
        }

        const pickable: InstanceType<typeof THREE.Object3D>[] = [];
        const highlights = new Map<string, { wall: InstanceType<typeof THREE.MeshStandardMaterial>; roof: InstanceType<typeof THREE.MeshStandardMaterial>; marker: InstanceType<typeof THREE.Mesh>; wallColor: string; roofColor: string }>();

        function addLabel(group: InstanceType<typeof THREE.Group>, text: string, height: number, width = 11) {
          const canvas = document.createElement('canvas'); canvas.width = 256; canvas.height = 80;
          const context = canvas.getContext('2d');
          if (!context) return;
          context.fillStyle = 'rgba(255,255,255,.94)';
          context.beginPath(); context.roundRect(3, 3, 250, 74, 24); context.fill();
          context.fillStyle = '#3a5a67'; context.font = '600 39px system-ui,sans-serif'; context.textAlign = 'center'; context.textBaseline = 'middle'; context.fillText(text, 128, 40, 230);
          const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace; textures.push(texture);
          const material = new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true, opacity: .98 }); materials.push(material);
          const sprite = new THREE.Sprite(material); sprite.scale.set(width, width * 80 / 256, 1); sprite.position.set(0, height + 5, 0); sprite.renderOrder = 8; group.add(sprite);
        }

        for (const entity of mapped) {
          const p = entity.position!;
          const group = new THREE.Group(); group.position.set(p.x, 0, p.z); group.rotation.y = p.rotation ?? 0; group.userData.entityId = entity.id; scene.add(group);
          const selectedMarker = box(group, p.width + 5.5, .25, p.depth + 5.5, 0, .17, 0, mat('#55a992', { transparent: true, opacity: .75 }));
          selectedMarker.visible = false;
          if (entity.typeId === 'park' || entity.typeId === 'courtyard') {
            const isCourtyard = entity.typeId === 'courtyard';
            const parkColor = isCourtyard ? '#b9d4cb' : '#b7d0b6';
            const parkMaterial = mat(parkColor);
            const park = box(group, p.width, .5, p.depth, 0, .1, 0, parkMaterial); park.userData.entityId = entity.id; pickable.push(park);
            box(group, p.width, .1, 2, 0, .4, 0, sidewalkMaterial);
            box(group, 2, .1, p.depth, 0, .41, 0, sidewalkMaterial);
            for (let ix = -1; ix <= 1; ix += 2) for (let iz = -1; iz <= 1; iz += 2) {
              tree(group, ix * p.width * .28, iz * p.depth * .28, 1.1, ix > 0);
              if (!isCourtyard) tree(group, ix * p.width * .16, iz * p.depth * .36, .8, iz > 0);
            }
            if (isCourtyard) {
              const playMaterial = mat('#d5a16d');
              box(group, 4, .3, 4, 0, 2.3, 0, playMaterial);
              for (const x of [-1.6,1.6]) for (const z of [-1.6,1.6]) box(group, .35, 2.3, .35, x, 1.3, z, roofEquipmentMaterial);
              const slide = box(group, 1.8, .22, 5, 0, 1.4, 3.2, mat('#9eb7ca')); slide.rotation.x = -.48;
            }
            highlights.set(entity.id, { wall: parkMaterial, roof: parkMaterial, marker: selectedMarker, wallColor: parkColor, roofColor: parkColor });
            addLabel(group, isCourtyard ? 'Площадка' : 'Сквер', 4, isCourtyard ? 15 : 13); continue;
          }

          box(group, p.width + 4, .4, p.depth + 4, 0, .26, 0, sidewalkMaterial);
          const wallColor = entity.typeId === 'facility' ? '#cad7de' : entity.typeId === 'business' ? '#c5d6d4' : '#d8e2e7';
          const wallMaterial = mat(wallColor);
          const roofColor = '#eaf0ef'; const ownRoof = mat(roofColor);
          const h = Math.max(p.height, 3);
          const main = box(group, p.width, h, p.depth, 0, h / 2 + .5, 0, wallMaterial); main.userData.entityId = entity.id; pickable.push(main);
          const roof = box(group, p.width + .6, .65, p.depth + .6, 0, h + .7, 0, ownRoof); roof.userData.entityId = entity.id; pickable.push(roof);
          box(group, p.width - 2, .3, p.depth - 2, 0, h + 1.15, 0, roofMaterial);
          box(group, Math.min(5, p.width / 4), 1.6, Math.min(4, p.depth / 4), p.width * .2, h + 1.7, -p.depth * .17, roofEquipmentMaterial);
          if (p.width > 22) box(group, 3, 1.2, 4, -p.width * .25, h + 1.5, p.depth * .2, roofEquipmentMaterial);
          // All façade windows for a building share one instanced draw call.
          const floors = Math.max(1, Math.min(13, Math.floor(h / 3.8)));
          const colsX = Math.max(2, Math.floor(p.width / 3.5));
          const colsZ = Math.max(2, Math.floor(p.depth / 3.5));
          const count = floors * (colsX + colsZ) * 2;
          const windowMaterial = mat('#8ca6b4', { roughness: .52, metalness: .05 });
          const windows = new THREE.InstancedMesh(boxGeo, windowMaterial, count);
          const matrix = new THREE.Matrix4(); const quaternion = new THREE.Quaternion(); const scale = new THREE.Vector3(); const pos = new THREE.Vector3();
          let index = 0;
          for (let floor = 0; floor < floors; floor++) {
            const y = 2.5 + floor * (h - 2) / floors;
            for (const side of [-1, 1]) {
              for (let col = 0; col < colsX; col++) {
                pos.set(-p.width / 2 + (col + .5) * p.width / colsX, y, side * (p.depth / 2 + .03)); scale.set(Math.min(1.5, p.width / colsX * .45), 1.3, .08); matrix.compose(pos, quaternion, scale); windows.setMatrixAt(index++, matrix);
              }
              for (let col = 0; col < colsZ; col++) {
                pos.set(side * (p.width / 2 + .03), y, -p.depth / 2 + (col + .5) * p.depth / colsZ); scale.set(.08, 1.3, Math.min(1.5, p.depth / colsZ * .45)); matrix.compose(pos, quaternion, scale); windows.setMatrixAt(index++, matrix);
              }
            }
          }
          windows.instanceMatrix.needsUpdate = true; group.add(windows);
          box(group, 2.8, 2.8, .3, 0, 1.9, p.depth / 2 + .16, roofEquipmentMaterial);
          box(group, 4.2, .22, 2, 0, 3.5, p.depth / 2 + .9, ownRoof);
          highlights.set(entity.id, { wall: wallMaterial, roof: ownRoof, marker: selectedMarker, wallColor, roofColor });
          addLabel(group, shortLabel(entity), h, entity.typeId === 'building' ? 8 : 14);
        }

        const networkGroups = new Map<keyof typeof NETWORK_COLORS, InstanceType<typeof THREE.Group>>();
        const networkMats = new Map<keyof typeof NETWORK_COLORS, InstanceType<typeof THREE.MeshStandardMaterial>>();
        for (const key of Object.keys(NETWORK_COLORS) as Array<keyof typeof NETWORK_COLORS>) {
          const group = new THREE.Group(); scene.add(group); networkGroups.set(key, group);
          networkMats.set(key, mat(NETWORK_COLORS[key], { transparent: true, opacity: .85, emissive: NETWORK_COLORS[key], emissiveIntensity: .14 }));
        }
        const pipeGeometry = new THREE.CylinderGeometry(.38, .38, 1, 7); geometries.push(pipeGeometry);
        const jointGeometry = new THREE.SphereGeometry(.65, 8, 6); geometries.push(jointGeometry);
        function pipeSegment(group: InstanceType<typeof THREE.Group>, a: InstanceType<typeof THREE.Vector3>, b: InstanceType<typeof THREE.Vector3>, material: InstanceType<typeof THREE.MeshStandardMaterial>, entityId: string) {
          const length = a.distanceTo(b); if (length < .05) return;
          const mesh = new THREE.Mesh(pipeGeometry, material);
          mesh.position.copy(a).add(b).multiplyScalar(.5); mesh.scale.set(1, length, 1);
          mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize()); mesh.userData.entityId = entityId; group.add(mesh); pickable.push(mesh);
        }
        for (const relation of propsRef.current.relations.filter(relation => relation.type === 'supplies')) {
          const from = entityMap.get(relation.fromId); const to = positionedAncestor(relation.toId, entityMap);
          if (!from?.position || !to?.position) continue;
          const kind = networkKind(from); const group = networkGroups.get(kind)!; const material = networkMats.get(kind)!;
          const offset = kind === 'water' ? -2 : kind === 'heat' ? 0 : 2;
          const a = new THREE.Vector3(from.position.x + offset, .9, from.position.z + offset);
          const b = new THREE.Vector3(to.position.x + offset, .9, from.position.z + offset);
          const c = new THREE.Vector3(to.position.x + offset, .9, to.position.z + to.position.depth / 2 + 2);
          pipeSegment(group, a, b, material, from.id); pipeSegment(group, b, c, material, from.id);
          const joint = new THREE.Mesh(jointGeometry, material); joint.position.copy(c); group.add(joint);
          joint.userData.entityId = from.id; pickable.push(joint);
        }

        const raycaster = new THREE.Raycaster();
        const pointer = new THREE.Vector2();
        let down: { x: number; y: number } | null = null;
        let dragged = false;
        let hoveredId: string | null = null;
        const rayHit = (event: PointerEvent) => {
          const rect = renderer.domElement.getBoundingClientRect();
          pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1);
          raycaster.setFromCamera(pointer, camera);
          return raycaster.intersectObjects(pickable, false).find(hit => hit.object.visible && hit.object.parent?.visible)?.object.userData.entityId as string | undefined;
        };
        const pointerDown = (event: PointerEvent) => { down = { x: event.clientX, y: event.clientY }; dragged = false; };
        const pointerMove = (event: PointerEvent) => {
          if (down && Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4) dragged = true;
          if (dragged) { if (hoveredId) { hoveredId = null; setHover(null); } return; }
          const hit = rayHit(event); const entity = hit ? entityMap.get(hit) : undefined;
          renderer.domElement.style.cursor = entity ? 'pointer' : 'grab';
          const rect = host.getBoundingClientRect();
          if (entity) { hoveredId = entity.id; setHover({ modelKey, mode: currentMode, name: entity.name, x: Math.min(event.clientX - rect.left + 14, rect.width - 245), y: Math.max(12, event.clientY - rect.top - 45) }); }
          else if (hoveredId) { hoveredId = null; setHover(null); }
        };
        const pointerUp = (event: PointerEvent) => { if (down && !dragged && event.button === 0) { const id = rayHit(event); if (id) propsRef.current.onSelect(id); } down = null; dragged = false; };
        const pointerLeave = () => { down = null; dragged = false; hoveredId = null; setHover(null); };
        const contextMenu = (event: Event) => event.preventDefault();
        renderer.domElement.addEventListener('pointerdown', pointerDown);
        renderer.domElement.addEventListener('pointermove', pointerMove);
        renderer.domElement.addEventListener('pointerup', pointerUp);
        renderer.domElement.addEventListener('pointerleave', pointerLeave);
        renderer.domElement.addEventListener('contextmenu', contextMenu);
        let disposed = false; let visible = true; let frame = 0; let currentMode: '3d' | '2d' = propsRef.current.mode;
        function resize() {
          if (!host || disposed) return;
          const width = Math.max(1, host.clientWidth); const height = Math.max(1, host.clientHeight); const aspect = width / height;
          const halfHeight = aspect < 1.25 ? 138 / aspect : 105;
          camera.left = -halfHeight * aspect; camera.right = halfHeight * aspect; camera.top = halfHeight; camera.bottom = -halfHeight; camera.updateProjectionMatrix(); renderer.setSize(width, height, false);
        }
        function setView(next: '3d' | '2d') {
          currentMode = next; controls.target.set(0, 0, 0); camera.zoom = 1;
          controls.enableRotate = next === '3d';
          controls.minPolarAngle = next === '3d' ? .15 : 0;
          controls.maxPolarAngle = next === '3d' ? Math.PI / 2.16 : .001;
          if (next === '2d') { camera.position.set(0, 280, .01); camera.up.set(0, 1, 0); controls.mouseButtons.LEFT = THREE.MOUSE.PAN; controls.touches.ONE = THREE.TOUCH.PAN; }
          else { camera.position.set(176, 168, 200); camera.up.set(0, 1, 0); controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE; controls.touches.ONE = THREE.TOUCH.ROTATE; }
          camera.lookAt(controls.target); camera.updateProjectionMatrix(); controls.update();
        }
        function setSelection(id: string | null) {
          const selected = positionedAncestor(id, entityMap)?.id;
          for (const [key, object] of highlights) {
            const active = selected === key; object.wall.color.set(active ? '#8fc7b6' : object.wallColor); object.roof.color.set(active ? '#b9ddcd' : object.roofColor); object.marker.visible = active;
          }
        }
        function setLayer(next: CitySceneProps['layer']) {
          for (const [key, group] of networkGroups) { group.visible = next === 'all' || next === key; networkMats.get(key)!.opacity = next === 'all' ? .24 : .98; }
        }
        function zoom(factor: number) { camera.zoom = Math.max(.5, Math.min(4, camera.zoom * factor)); camera.updateProjectionMatrix(); }
        function focus(id: string | null) {
          const entity = positionedAncestor(id, entityMap); if (!entity?.position) return;
          const target = new THREE.Vector3(entity.position.x, 0, entity.position.z); const delta = target.clone().sub(controls.target); camera.position.add(delta); controls.target.copy(target); camera.zoom = 1.5; camera.updateProjectionMatrix(); controls.update();
        }
        const observer = new ResizeObserver(resize); observer.observe(host);
        const intersection = new IntersectionObserver(entries => { visible = entries[0]?.isIntersecting ?? true; }); intersection.observe(host);
        function animate() { if (disposed) return; frame = requestAnimationFrame(animate); if (!visible || document.hidden) return; controls.update(); renderer.render(scene, camera); }
        function onContextLost(event: Event) { event.preventDefault(); cleanup?.(); runtimeRef.current = null; if (!cancelled) setRenderResult({ modelKey, status: 'fallback' }); }
        renderer.domElement.addEventListener('webglcontextlost', onContextLost);
        setView(propsRef.current.mode); setSelection(propsRef.current.selectedId); setLayer(propsRef.current.layer); resize(); animate();
        cleanup = () => {
          if (disposed) return; disposed = true; cancelAnimationFrame(frame); observer.disconnect(); intersection.disconnect(); controls.dispose();
          renderer.domElement.removeEventListener('pointerdown', pointerDown); renderer.domElement.removeEventListener('pointermove', pointerMove); renderer.domElement.removeEventListener('pointerup', pointerUp); renderer.domElement.removeEventListener('pointerleave', pointerLeave); renderer.domElement.removeEventListener('contextmenu', contextMenu); renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
          scene.traverse(object => { if (object instanceof THREE.InstancedMesh) object.dispose(); });
          geometries.forEach(geometry => geometry.dispose()); materials.forEach(material => material.dispose()); textures.forEach(texture => texture.dispose()); renderer.dispose(); renderer.domElement.remove();
        };
        const runtime: Runtime = { select: setSelection, view: setView, layer: setLayer, zoom, home: () => setView(currentMode), focus, dispose: cleanup };
        runtimeRef.current = runtime;
        if (!cancelled) setRenderResult({ modelKey, status: 'ready' });
      } catch {
        cleanup?.();
        if (!cancelled) { runtimeRef.current = null; setRenderResult({ modelKey, status: 'fallback' }); }
      }
    }
    initialize();
    return () => { cancelled = true; cleanup?.(); runtimeRef.current = null; };
  }, [modelKey]);

  useEffect(() => { runtimeRef.current?.select(selectedId); }, [selectedId]);
  useEffect(() => { runtimeRef.current?.view(mode); }, [mode]);
  useEffect(() => { runtimeRef.current?.layer(layer); }, [layer]);
  useEffect(() => { if (focusNonce > 0) runtimeRef.current?.focus(propsRef.current.selectedId); }, [focusNonce]);

  const zoom = (factor: number) => { if (renderState === 'ready') runtimeRef.current?.zoom(factor); else setFallbackZoom(value => Math.max(.65, Math.min(3, value * factor))); };
  const home = () => { runtimeRef.current?.home(); setFallbackZoom(1); };
  const selected = entities.find(entity => entity.id === selectedId);
  return (
    <div className={`qala-city-scene ${mode === '2d' ? 'is-plan' : ''}`} data-renderer={renderState}>
      <div ref={hostRef} className="qala-webgl-host" style={{ visibility: renderState === 'ready' ? 'visible' : 'hidden' }} />
      {renderState !== 'ready' && (mode === '3d' ? <AxonometricFallback {...props} zoom={fallbackZoom} /> : <FlatFallback {...props} zoom={fallbackZoom} />)}
      <div className="qala-scene-caption"><span className="qala-scene-caption-icon"><span /><span /><span /></span>{mode === '3d' ? renderState === 'ready' ? 'Пространственная модель' : 'Объёмная схема' : 'План квартала'}<span className="qala-scene-demo">Учебные данные</span></div>
      <div className="qala-scene-compass" aria-label="Условное направление севера"><span>С</span><i /></div>
      <div className="qala-scene-controls" aria-label="Управление картой">
        <button type="button" onClick={() => zoom(1.22)} title="Приблизить" aria-label="Приблизить карту"><Plus size={18} /></button>
        <button type="button" onClick={() => zoom(1 / 1.22)} title="Отдалить" aria-label="Отдалить карту"><Minus size={18} /></button>
        <span />
        <button type="button" onClick={home} title="Весь квартал" aria-label="Показать весь квартал"><RotateCcw size={16} /></button>
        <button type="button" onClick={() => runtimeRef.current?.focus(selectedId)} disabled={!selectedId || renderState !== 'ready'} title="К выбранному объекту" aria-label="Приблизить выбранный объект"><Crosshair size={17} /></button>
      </div>
      {visibleHover && renderState === 'ready' && <div className="qala-scene-tooltip" style={{ left: Math.max(12, visibleHover.x), top: visibleHover.y }}>{visibleHover.name}<span>Открыть паспорт объекта</span></div>}
      <div className="qala-scene-footnote">{mode === '3d' && renderState === 'ready' ? 'Поворот — перетаскивание · масштаб — колесо' : 'Нажмите на объект, чтобы открыть паспорт'}</div>
      <div className="qala-scene-scale"><span />Условная геометрия</div>
      <span className="qala-scene-sr" role="status" aria-live="polite">{selected ? `Выбран объект: ${selected.name}` : 'Выберите объект на карте'}</span>
    </div>
  );
}

export default CityScene;
