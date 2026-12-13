'use client';
import { useWorkspaceTransport } from './WorkspaceContext';

import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { AtlasHomeR13 } from './AtlasHomeR13';
import {atlasIndex, atlasThemes, type Theme} from './atlas-r13';
import './atlas-r13.css';
import { Maximize2, Minimize2, Moon, Sun, Building2, Check, ChevronDown, ChevronRight, Download, ExternalLink, FilePlus2, FileText, Focus, Info, Layers, LoaderCircle, MapPin, MessageSquare, Search, ShieldCheck, X } from 'lucide-react';
import { AktauCameraContext, type AktauCameraBookmark } from './aktau-camera-context';
import { CityEvidence, HouseDossier, PlaceCards, PlaceIcon, SourceLinks } from './AktauDossier';
import { Modal, date, number } from './ui-helpers';
import HouseRecordEditor from './HouseRecordEditor';
import { prepareHouseRecordWorkspace } from '@/lib/house-passport-workspace';
import HousePassportNavigator, { type HousePassportEditRequest, type HousePassportModule } from './HousePassportNavigator';
import { normalizeHousePassportLocation, type HousePassportLocation } from '@/lib/house-passport-route';
import { aktauBuildingTitle, createAktauSearchIndex, searchAktau, type AktauSearchResult } from '@/lib/aktau-search';
import { aktauKindLabels } from '@/lib/aktau-labels';
import { aktauDossierFeatures, aktauDossierIdForFeature, FEATURED_HOUSE_ID, localPosition, placeCategoryLabels, type AktauView, type EvidencePlace, type EvidenceSource, type PlaceCategory } from '@/lib/aktau-evidence';
import { getT2DemoRequest, T2_DEMO_LABEL } from '@/lib/caspian-t2-demo';
import type { AktauHeightMode, AktauLayers, MapBounds, MapPoint } from '@/lib/aktau-types';
import type { WorkspaceMeta, WorkspaceResponse, WorkspaceState } from '@/lib/contracts';
import { closeDetailsOnEscape } from '@/lib/disclosure-keyboard';
import './aktau-explorer.css';
import './aktau-evidence.css';
import CityOperationsPanel from './CityOperationsPanel';
import { ObjectMediaGallery } from './DocumentLibrary';
import type { CityRoute } from '@/lib/city-route';
import type { CityObject } from '@/lib/city-query-contracts';
import { recordMapContext, type AktauMapRequest } from '@/lib/aktau-map-navigation';
import { isSyntheticBuilding, isSyntheticIndoor, isSyntheticPoint, syntheticBounds, syntheticBuildings, syntheticKindLabels, syntheticLayerKey, syntheticLayerStyle, type SyntheticLayerKey, type SyntheticMapFeature } from '@/lib/caspian-map';
import { visibleSyntheticFeature, type SyntheticVisibility } from '@/lib/aktau-scene-geometry';
import { isSyntheticMapId, type SyntheticMapSyncStatus } from '@/lib/synthetic-map-sync';
import { approvedAktauFacilityFeature, resolveAktauEditor, type AktauEditorContext } from '@/lib/aktau-synthetic-sync';
import { useSyntheticMap } from './useSyntheticMap';
import { useAktauAssets } from './useAktauAssets';

interface Props {
  workspace: WorkspaceState; meta: WorkspaceMeta; workspaceId: string; initialNodeId?: string; selectedId: string | null;
  location?: HousePassportLocation; onLocationChange?: (location: HousePassportLocation) => void;
  onOpenDocument?: (id:string)=>void; renderHouseActivity?: (section:'publications'|'governance'|'regulatory',entityId:string)=>ReactNode;
  onSelect: (id: string | null) => void; onCommitted: (response: WorkspaceResponse, intent?: 'map-sync') => boolean | void;
  isContextCurrent?: () => boolean;
  cityRoute?: CityRoute; onCityRouteChange?: (route: CityRoute) => void; onRefreshWorkspace?: () => void | Promise<unknown>;
  onOpenPassport: (id: string) => void; onOpenWork?: (id: string) => void; onOpenModule?: (module: HousePassportModule, entityId: string, fund?: 'current' | 'savings') => void; mapRequest?: AktauMapRequest | { cityOverview: true; nonce: number } | null; view: AktauView; onViewChange: (view: AktauView) => void;
  engineeringMode?: boolean;
  toolbarAction?: ReactNode;
  onOpenEngineeringReport?: (rootId?: string) => void;
  onMapFocus?: (featureId: string) => void;
  mapMemory?: RefObject<AktauExplorerMemory | null>;
}
type MapPlace = EvidencePlace & { position: MapPoint };
const layerLabels: Record<keyof AktauLayers, string> = { buildings: 'Здания', roads: 'Улицы и проезды', areas: 'Вода и территории', boundary: 'Граница территории', labels: 'Подписи районов' };
const heightLabels = { height: 'Указана в данных', levels: 'Расчёт по этажности', assumed: 'Условная' };
const emptySynthetic:SyntheticMapFeature[]=[];
const engineeringKeys = Object.keys(syntheticLayerStyle) as SyntheticLayerKey[];
const depthChoices = [
  { id: 'all', label: 'Все уровни' },
  { id: 'above', label: 'Поверхность' },
  { id: 'below', label: 'Подземные' },
] as const;
const floorLabel = (floor: number) => floor === 0 ? 'Подвал / технический уровень' : `Этаж ${floor}`;
const referenceLabels = { supplies:'Подача', serves:'Обслуживает', maintains:'Обслуживание', owns:'Владелец', located:'Расположение', adjacent:'Рядом', measures:'Учёт', part:'В составе' };
const searchable = (value: string) => value.trim().toLocaleLowerCase('ru').replaceAll('ё','е');
const AktauScene = lazy(() => import('./AktauScene').then(module => ({ default: module.AktauScene })));
type MapArea = 'atlas' | 'networks';
type MapFrame = { view: AktauView; scope: string; hasTraining: boolean };
type Interior = { scope: string; entityId: string; floor: number | 'all' };
type Revealed = { scope: string; id: string };
function createCameraSession() {
  let bookmark: AktauCameraBookmark | null = null;
  return { restore: () => bookmark, remember: (camera: AktauCameraBookmark) => { bookmark = camera; } };
}
type CameraSessions = Record<'city' | 'district', ReturnType<typeof createCameraSession>>;

interface MapBookmark {
  theme?: Theme; dusk?: boolean;
  query: string; mode: '2d' | '3d'; heightMode: AktauHeightMode; showEstimatedHeight: boolean; layers: AktauLayers;
  focusNonce: number; focusTarget: MapPoint | MapBounds | null; cameras: CameraSessions; frame: MapFrame | null;
  selectedPlaceId: string | null; category: PlaceCategory | 'all' | 'none'; showSynthetic: boolean; syntheticFilter: string;
  engineeringOpen: boolean; enabledLayers: Set<SyntheticLayerKey>; engineeringDepth: SyntheticVisibility['engineeringDepth'];
  interior: Interior | null; revealed: Revealed | null;
}
export interface AktauExplorerMemory { scope: string; areas: Partial<Record<MapArea, MapBookmark>> }

function readMapMemory(memory: Props['mapMemory'], scope: string, area: MapArea) {
  return memory?.current?.scope === scope ? {scope, bookmark:memory.current.areas[area]} : null;
}
function rememberMap(memory: Props['mapMemory'], scope: string, area: MapArea, bookmark: MapBookmark) {
  if (!memory) return;
  const areas = memory.current?.scope === scope ? memory.current.areas : {};
  memory.current = { scope, areas: { ...areas, [area]:bookmark } };
}

function AktauAssetNotice({phase, retry, subject}: {phase: 'loading' | 'error' | 'ready'; retry: () => void; subject: string}) {
  if (phase === 'ready') return null;
  return <div className="aktau-asset-status" role="status">
    {phase === 'loading' ? <><LoaderCircle size={18} aria-hidden="true" className="spin"/>Загружаем {subject}.</> : <>
      <span>Не удалось загрузить {subject}.</span><button type="button" className="button secondary" onClick={retry}>Повторить</button>
    </>}
  </div>;
}

function SyntheticMapNotice({status,retry}: {status: SyntheticMapSyncStatus; retry: () => void}) {
  if (status.phase === 'ready') return null;
  const label = status.phase === 'denied' ? 'Учебный слой недоступен с текущими правами.'
    : status.phase === 'error' ? status.message
    : status.phase === 'syncing' ? 'Согласовываем карту с рабочим пространством.' : 'Загружаем учебный слой.';
  return <div className="aktau-save-error"><p role="status">{label}</p>
    {status.phase === 'error' && <button type="button" className="button secondary" onClick={retry}>Повторить загрузку учебного слоя</button>}
  </div>;
}

export default function AktauExplorer({ workspace, meta, workspaceId, initialNodeId, location, onLocationChange, selectedId, onSelect, onCommitted, isContextCurrent, onOpenPassport, onOpenModule, onOpenWork, onOpenDocument, renderHouseActivity, mapRequest, view, onViewChange, cityRoute, onCityRouteChange, onRefreshWorkspace, engineeringMode = false, toolbarAction, onOpenEngineeringReport, onMapFocus, mapMemory }: Props) {
  const transport=useWorkspaceTransport();
  const participantContext = [workspaceId, meta.workspaceId, meta.membershipId, meta.membershipVersion,
    meta.signedIn, meta.currentParticipantId, meta.userLabel, meta.role, meta.isOwner, meta.organizationId];
  const participantScope = JSON.stringify(participantContext);
  const operationalScope = JSON.stringify([...participantContext, meta.assignedEntityIds, meta.permissions]);
  const mapArea: MapArea = engineeringMode ? 'networks' : 'atlas';
  const [boot] = useState(() => readMapMemory(mapMemory,operationalScope,mapArea));
  const restored = boot?.scope === operationalScope ? boot.bookmark : undefined;
  const [editorDraft, setEditorDraft] = useState<{context: AktauEditorContext; request: Omit<HousePassportEditRequest, 'record'> & {recordId?: string}; access: string} | null>(null);
  const closeRecordEditor = useCallback(() => setEditorDraft(null), []);
  const assets = useAktauAssets(view, selectedId);
  const { city: {data:dataset}, dossier: {data:dossier}, guide: {data:guide}, places: {data:cityPlaces} } = assets;
  const mapView = view === 'city' || view === 'district';
  const [search, setSearch] = useState({ scope:participantScope, query:restored?.query || '' });
  const query = search.scope === participantScope ? search.query : '';
  const setQuery = useCallback((query: string) => setSearch({scope:participantScope,query}), [participantScope]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [mode, setMode] = useState<'2d' | '3d'>(restored?.mode || '3d'); const [heightMode, setHeightMode] = useState<AktauHeightMode>(restored?.heightMode || 'volume');
  const [showEstimatedHeight, setShowEstimatedHeight] = useState(restored?.showEstimatedHeight ?? true);
  const [layers, setLayers] = useState<AktauLayers>(restored?.layers || { buildings: true, roads: true, areas: true, boundary: false, labels: true });
  const layerButton = useRef<HTMLButtonElement>(null);
  const [theme,setTheme]=useState<Theme>(restored?.theme??'standard');
  const [dusk,setDusk]=useState(restored?.dusk??false);
  const [expanded,setExpanded]=useState(false);
  const [overviewOpen,setOverviewOpen]=useState(false);
  const [filters,setFilters]=useState(false);
  const [favorites,setFavorites]=useState<{scope:string;ids:string[]}>({scope:operationalScope,ids:[]});
  useEffect(()=>{
    if(!expanded||!mapView)return;
    const close=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!e.defaultPrevented&&!document.querySelector('[role=dialog]'))setExpanded(false)};
    window.addEventListener('keydown',close);
    return ()=>window.removeEventListener('keydown',close);
  },[expanded,mapView]);
  const [layersOpen, setLayersOpen] = useState(false); const [sourcesOpen, setSourcesOpen] = useState(false);
  const [focusNonce, setFocusNonce] = useState(restored?.focusNonce || 0); const [focusTarget, setFocusTarget] = useState<MapPoint | MapBounds | null>(restored?.focusTarget || null);
  const initialFrame = useRef<MapFrame | null>(restored?.frame || null);
  const [mapContext, setMapContext] = useState<{ scope: string; training: boolean } | null>(null);
  const [creating, setCreating] = useState<string | null>(null); const [saveError, setSaveError] = useState('');
  const [selectedPlaceId, setSelectedPlaceId] = useState<string | null>(restored?.selectedPlaceId || null);
  const [category, setCategory] = useState<PlaceCategory | 'all' | 'none'>(restored?.category || 'all');
  const searchRef = useRef<HTMLDivElement>(null); const pendingFocus = useRef<MapPoint | MapBounds | null>(null);
  const handledMapRequest = useRef<{ scope: string; nonce: number } | null>(null);
  const selectedIdRef = useRef(selectedId);
  useLayoutEffect(() => { selectedIdRef.current = selectedId; }, [selectedId]);
  const preparingModule = useRef(false);
  const explorerMounted = useRef(true);
  const explorerRequests = useRef(new Set<AbortController>());
  useEffect(() => { const requests = explorerRequests.current; explorerMounted.current = true; return () => { explorerMounted.current = false; for (const controller of requests) controller.abort(); requests.clear(); }; }, []);
  const closeSources = useCallback(() => setSourcesOpen(false), []);
  const mapCameras = useMemo<CameraSessions>(() => (boot?.scope === operationalScope ? boot.bookmark?.cameras : undefined) || {
    city:createCameraSession(), district:createCameraSession(),
  }, [boot,operationalScope]);
  const [workingLayer, setWorkingLayer] = useState<{ scope: string; revision: number; items: CityObject[] } | null>(null);
  const [workingBbox, setWorkingBbox] = useState('');
  const {status:syntheticStatus, retry:retrySynthetic} = useSyntheticMap({scope:operationalScope, workspaceId,
    membershipId:meta.membershipId, revision:workspace.revision, transport, isContextCurrent,
    onWorkspaceSync:response => onCommitted(response,'map-sync')});
  const [showSynthetic,setShowSynthetic]=useState(restored?.showSynthetic ?? true);
  const [syntheticFilter,setSyntheticFilter]=useState(restored?.syntheticFilter || 'all');
  const [engineeringOpen,setEngineeringOpen]=useState(restored?.engineeringOpen ?? engineeringMode);
  const [enabledLayers,setEnabledLayers]=useState(() => restored?.enabledLayers || new Set<SyntheticLayerKey>(engineeringMode ? engineeringKeys : []));
  const [engineeringDepth,setEngineeringDepth]=useState<SyntheticVisibility['engineeringDepth']>(restored?.engineeringDepth || 'all');
  const [interiorState,setInterior]=useState<Interior | null>(restored?.interior || null);
  const [revealedFeature,setRevealedFeature]=useState<Revealed | null>(restored?.revealed || null);
  useLayoutEffect(() => {
    if (isContextCurrent?.() === false || syntheticStatus.phase === 'denied') return;
    rememberMap(mapMemory, operationalScope, mapArea, {
      theme, dusk, query, mode, heightMode, showEstimatedHeight, layers, focusNonce, focusTarget, cameras:mapCameras, frame:initialFrame.current,
      selectedPlaceId, category, showSynthetic, syntheticFilter, engineeringOpen, enabledLayers, engineeringDepth, interior:interiorState, revealed:revealedFeature,
    });
  });
  const currentScope=useRef(operationalScope);
  useLayoutEffect(()=>{currentScope.current=operationalScope;},[operationalScope]);
  const syntheticFeatures=syntheticStatus.phase==='ready' ? syntheticStatus.data.features : emptySynthetic;
  const syntheticById=useMemo(()=>new Map(syntheticFeatures.map(feature=>[feature.id,feature])),[syntheticFeatures]);
  const syntheticByEntity = useMemo(() => new Map(syntheticFeatures.map(feature => [feature.entityId, feature])), [syntheticFeatures]);
  const interior = interiorState?.scope === operationalScope && syntheticByEntity.has(interiorState.entityId) ? interiorState : undefined;
  const explicitFeature = revealedFeature?.scope === operationalScope && revealedFeature.id === selectedId ? syntheticById.get(revealedFeature.id) : undefined;
  const explicitlyRevealedId = explicitFeature?.id;
  const explicitlyRevealedBuilding = explicitFeature && isSyntheticIndoor(explicitFeature) ? explicitFeature.insideId : undefined;
  const visibility = useMemo(() => ({ ...layers, enabledLayers, engineeringDepth, interior, explicitlyRevealedId }), [layers, enabledLayers, engineeringDepth, interior, explicitlyRevealedId]);
  const activeLayerKeys = useMemo(() => new Set(syntheticFeatures.map(syntheticLayerKey)), [syntheticFeatures]);
  const filteredSynthetic = useMemo(() => showSynthetic ? syntheticFeatures.filter(feature => feature.id === explicitlyRevealedId
    || feature.entityId === explicitlyRevealedBuilding || syntheticFilter === 'all'
    || syntheticFilter === 'commercial' && (feature.kind === 'shop' || feature.kind === 'office')
    || syntheticFilter === 'infrastructure' && (!isSyntheticBuilding(feature) && feature.kind !== 'plot' || feature.kind === 'utility')
    || feature.kind === syntheticFilter) : emptySynthetic, [syntheticFeatures, showSynthetic, syntheticFilter, explicitlyRevealedId, explicitlyRevealedBuilding]);
  const filteredIds = useMemo(() => new Set(filteredSynthetic.map(feature => feature.id)), [filteredSynthetic]);
  const visibleSynthetic = useMemo(() => filteredSynthetic.filter(feature => visibleSyntheticFeature(feature,visibility)),[filteredSynthetic,visibility]);
  const thematic=useMemo(()=>mapView?atlasIndex(workspace,meta,syntheticFeatures.filter(isSyntheticBuilding).map(b=>b.entityId)):new Map<string,never>(),[workspace,meta,syntheticFeatures,mapView]);
  const trainingBounds=useMemo(()=>syntheticBounds(syntheticFeatures),[syntheticFeatures]);
  const bboxTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), bboxRef = useRef('');
  const receiveWorkingItems = useCallback((items: CityObject[]) => { if (isContextCurrent?.() !== false) setWorkingLayer({ scope: operationalScope, revision: workspace.revision, items }); }, [operationalScope, workspace.revision, isContextCurrent]);
  const reportBounds = useCallback((bounds: MapBounds) => {
    if (!dataset || isContextCurrent?.() === false) return;
    const centerX = (bounds[0] + bounds[2]) / 2, centerZ = (bounds[1] + bounds[3]) / 2;
    const training = !!trainingBounds && centerX >= trainingBounds[0] && centerX <= trainingBounds[2]
      && centerZ >= trainingBounds[1] && centerZ <= trainingBounds[3];
    setMapContext(current => current?.scope === operationalScope && current.training === training ? current : { scope: operationalScope, training });
    const rad = Math.PI / 180, [longitude, latitude] = dataset.manifest.origin, radius = 6_378_137;
    const lon = (x: number) => longitude + x / (rad * radius * Math.cos(latitude * rad));
    const lat = (z: number) => latitude - z / (rad * radius);
    const value = [lon(bounds[0]), lat(bounds[3]), lon(bounds[2]), lat(bounds[1])].map(number => number.toFixed(5)).join(',');
    if (value === bboxRef.current) return;
    bboxRef.current = value; if (bboxTimer.current) clearTimeout(bboxTimer.current);
    bboxTimer.current = setTimeout(() => { if (isContextCurrent?.() !== false) setWorkingBbox(value); }, 350);
  }, [dataset, isContextCurrent, trainingBounds, operationalScope]);
  useEffect(() => () => { if (bboxTimer.current) clearTimeout(bboxTimer.current); }, []);

  useEffect(() => {
    if (!searchOpen) return;
    const close = (event: PointerEvent) => { if (!searchRef.current?.contains(event.target as Node)) setSearchOpen(false); };
    document.addEventListener('pointerdown', close); return () => document.removeEventListener('pointerdown', close);
  }, [searchOpen]);

  const index = useMemo(() => dataset ? createAktauSearchIndex(dataset) : [], [dataset]);
  const results = useMemo(() => mapView ? searchAktau(index, query) : [], [index, query, mapView]);
  const publicBuildingsById = useMemo(() => new Map(dataset?.buildings.map(building => [building.id, building])), [dataset]);
  const trainingBuildingsById = useMemo(() => new Map(syntheticBuildings(syntheticFeatures).map(building => [building.id, building])), [syntheticFeatures]);
  const buildingById = useMemo(() => ({
    get: (id: string) => trainingBuildingsById.get(id) || publicBuildingsById.get(id),
    has: (id: string) => trainingBuildingsById.has(id) || publicBuildingsById.has(id),
  }), [publicBuildingsById, trainingBuildingsById]);
  const byId = useMemo(() => ({
    get: (id: string) => syntheticById.get(id) || buildingById.get(id),
    has: (id: string) => syntheticById.has(id) || buildingById.has(id),
  }), [buildingById, syntheticById]);
  const sourceByEntity = useMemo(() => new Map(workspace.entities.flatMap(entity => typeof entity.data.geo_source_id === 'string'
    ? [[entity.id,entity.data.geo_source_id] as const] : [])), [workspace.entities]);
  const featured = buildingById.get(FEATURED_HOUSE_ID);
  const districtBuildings = useMemo(() => dataset?.buildings.filter(building => /^17\s*(?:микрорайон|мкр)/iu.test(building.address || '')) || [], [dataset]);
  const places = useMemo<MapPlace[]>(() => {
    if (!dataset) return [];
    const curated = (dossier?.places || []).map(place => ({ ...place, position: localPosition(place.coordinates, dataset.manifest.origin) }));
    const curatedFeatures = new Set(curated.map(place => place.featureId).filter(Boolean));
    return [...curated, ...(cityPlaces?.places || []).filter(place => !place.featureId || !curatedFeatures.has(place.featureId))];
  }, [dataset, dossier, cityPlaces]);
  const placeSources = useMemo<EvidenceSource[]>(() => [...(dossier?.sources || []), ...(cityPlaces?.places.map(place => ({ id: place.id, title: place.name, publisher: 'OpenStreetMap', url: place.sourceUrl, kind: 'map' as const, checkedAt: cityPlaces.checkedAt })) || [])], [dossier, cityPlaces]);
  const sourcePlaces = useMemo(() => places.map(place => ({ ...place, sourceIds: place.sourceIds.includes('osm-places-snapshot') ? [place.id] : place.sourceIds })), [places]);
  const selected = selectedId ? buildingById.get(selectedId) : null;
  const selectedSynthetic=selectedId?syntheticById.get(selectedId):null;
  const trainingSelectionRequested = isSyntheticMapId(selectedId);
  const trainingSelectionMissing = trainingSelectionRequested && !selectedSynthetic;
  const editorFeatureId = selectedId || FEATURED_HOUSE_ID;
  const editorContext: AktauEditorContext = {
    participant: JSON.stringify([workspaceId, meta.workspaceId, meta.signedIn, meta.membershipId, meta.membershipVersion,
      meta.currentParticipantId, meta.userLabel, meta.role, meta.isOwner, meta.organizationId]),
    featureId: editorFeatureId,
    houseId: workspace.entities.find(entity => entity.data.geo_source_id === editorFeatureId)?.id,
    location: normalizeHousePassportLocation(location || {nodeId: initialNodeId}),
  };
  const editorValid = view === 'house' && syntheticStatus.phase !== 'denied' && isContextCurrent?.() !== false &&
    !(trainingSelectionMissing && syntheticStatus.phase === 'ready');
  const activeEditor = editorDraft && editorValid ? resolveAktauEditor(workspace, meta, editorDraft.context, editorContext, editorDraft.request) : null;
  const retainEditor = activeEditor?.access === editorDraft?.access;
  if (editorDraft && !retainEditor) setEditorDraft(null);
  function setRecordEditor({record, ...request}: HousePassportEditRequest) {
    if (!editorValid || isContextCurrent?.() === false) return;
    const target = {...request, recordId: record?.id};
    const active = resolveAktauEditor(workspace, meta, editorContext, editorContext, target);
    if (active) setEditorDraft({context: editorContext, request: target, access: active.access});
  }
  const editor = editorDraft && activeEditor && retainEditor && <HouseRecordEditor
    key={[editorDraft.context.featureId, editorDraft.request.typeId, editorDraft.request.recordId || 'new'].join(':')}
    {...editorDraft.request} record={activeEditor.record} state={workspace} meta={meta} workspaceId={workspaceId}
    building={trainingSelectionRequested ? undefined : selected || featured} houseId={editorContext.houseId}
    onCommitted={onCommitted} onClose={closeRecordEditor}/>;
  const searchedSynthetic = useMemo(() => {
    const terms = searchable(query).split(/\s+/u).filter(Boolean);
    if (!terms.length) return [];
    const matching = syntheticFeatures.filter(feature => {
      const layer = syntheticLayerKey(feature);
      const index = searchable(`${feature.name} ${feature.address} ${feature.entityId} ${feature.id} ${syntheticKindLabels[feature.kind]} ${layer ? syntheticLayerStyle[layer].name : ''}`);
      return terms.every(term => index.includes(term));
    });
    return matching.sort((a,b) => Number(searchable(b.entityId) === terms[0]) - Number(searchable(a.entityId) === terms[0])).slice(0,24);
  }, [query, syntheticFeatures]);
  const selectedPlace = sourcePlaces.find(place => place.id === selectedPlaceId);
  const shownPlaces = useMemo(() => sourcePlaces.filter(place => category === 'all' || category === place.category), [sourcePlaces, category]);
  const searchedPlaces = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase('ru').replace(/ё/g, 'е');
    return normalized ? sourcePlaces.filter(place => (place.name + ' ' + place.address).toLocaleLowerCase('ru').replace(/ё/g, 'е').includes(normalized)).slice(0, 6) : [];
  }, [sourcePlaces, query]);
  const passport = selected ? workspace.entities.find(entity => entity.data.geo_source_id === selected.id) : null;
  const linkedState = useMemo(() => new Map(workspace.entities.map(entity => [entity.id,entity])), [workspace.entities]);
  const isOwner = meta.isOwner === true || meta.role === 'owner';
  const workingItems = syntheticStatus.phase !== 'denied' && workingLayer?.scope === operationalScope && workingLayer.revision === workspace.revision ? workingLayer.items : [];
  const workingPoints = dataset ? workingItems.flatMap(item => item.coordinates && !item.geoSource?.startsWith('synthetic:') ? [{ id: 'city-object:' + item.id, name: item.name, position: localPosition(item.coordinates, dataset.manifest.origin), category: item.activeIncidentCount ? 'operational-incident' : item.activeWorkCount ? 'operational-work' : ['building', 'geo_building'].includes(item.typeId) ? 'operational-passport' : 'operational-equipment' }] : []) : [];
  const openWorkingObject = (id: string) => { if (isContextCurrent?.() !== false) onCityRouteChange?.({ ...(cityRoute || { tab: 'objects' }), tab: 'objects', objectId: id }); };
  const selectMapBuilding = (featureId: string) => {
    if (isContextCurrent?.() === false) return;
    const feature = syntheticById.get(featureId);
    if (feature) {
      onSelect(featureId);
      setSelectedPlaceId(null);
      if (onCityRouteChange) openWorkingObject(feature.entityId);
      return;
    }
    const object = workspace.entities.find(entity => entity.data.geo_source_id === featureId);
    if (buildingById.has(featureId) && (engineeringMode || object && onCityRouteChange)) {
      onSelect(featureId); setSelectedPlaceId(null);
      if (object) openWorkingObject(object.id);
    }
    else openHouse(featureId);
  };
  const applySyntheticReveal = useCallback((feature: SyntheticMapFeature) => {
    setShowSynthetic(true);
    setRevealedFeature({ scope: operationalScope, id: feature.id });
    const layer = syntheticLayerKey(feature);
    if (layer) setEnabledLayers(current => current.has(layer) ? current : new Set([...current,layer]));
    const indoor = isSyntheticIndoor(feature) && feature.insideId ? feature : undefined;
    if (indoor?.insideId) {
      setInterior({ scope: operationalScope, entityId: indoor.insideId, floor: indoor.floor ?? 'all' });
      setEngineeringOpen(true);
    }
    if (indoor || isSyntheticBuilding(feature)) setLayers(current => current.buildings ? current : { ...current, buildings:true });
    else if (feature.kind === 'path') setLayers(current => ({ ...current, roads:true }));
    else if (feature.kind === 'plot' || feature.kind === 'territory') setLayers(current => ({ ...current, areas:true }));
  }, [operationalScope]);
  function revealSynthetic(feature: SyntheticMapFeature) {
    if (isContextCurrent?.() === false || syntheticById.get(feature.id) !== feature) return;
    applySyntheticReveal(feature); setSearchOpen(false);
    selectMapBuilding(feature.id); focus(syntheticBounds([feature],55));
  }

  function focus(target: MapPoint | MapBounds | null) { setFocusTarget(target); setFocusNonce(value => value + 1); }
  const districtBounds = useMemo<MapBounds | null>(() => {
    if (!featured) return null;
    const points = [...districtBuildings.map(building => building.center), ...sourcePlaces.filter(place => dossier?.places.some(item => item.id === place.id)).map(place => place.position)];
    if (!points.length) return [featured.center[0] - 1000, featured.center[1] - 1000, featured.center[0] + 1000, featured.center[1] + 1000];
    return [Math.min(...points.map(p => p[0])) - 250, Math.min(...points.map(p => p[1])) - 250, Math.max(...points.map(p => p[0])) + 250, Math.max(...points.map(p => p[1])) + 250];
  }, [featured, districtBuildings, dossier, sourcePlaces]);

  useEffect(() => {
    if ((view !== 'city' && view !== 'district') || !dataset) return;
    let cancelled = false;
    // Resolve the viewport once the current dataset and projected route are committed.
    queueMicrotask(() => {
      if (cancelled || currentScope.current !== operationalScope || isContextCurrent?.() === false) return;
      let requested = pendingFocus.current; pendingFocus.current = null;
      const handled = handledMapRequest.current;
      if (mapRequest && (handled?.scope !== operationalScope || handled.nonce !== mapRequest.nonce) && (view === 'city' || view === 'district')) {
        if ('cityOverview' in mapRequest) {
          handledMapRequest.current = { scope: operationalScope, nonce: mapRequest.nonce };
          requested = dataset.initialBounds;
          setSelectedPlaceId(null); setQuery(''); setOverviewOpen(false);
        } else {
          const targetId = 'featureId' in mapRequest ? mapRequest.featureId : sourceByEntity.get(mapRequest.entityId);
          const target = targetId ? byId.get(targetId) : undefined;
          if (target) {
            handledMapRequest.current = { scope: operationalScope, nonce: mapRequest.nonce };
            const synthetic = syntheticById.get(target.id);
            if (synthetic) applySyntheticReveal(synthetic);
            requested = [target.bounds[0] - 120, target.bounds[1] - 120, target.bounds[2] + 120, target.bounds[3] + 120];
            if (selectedIdRef.current !== target.id) onSelect(target.id);
            setSelectedPlaceId(null);
          }
        }
      }
      const routeBuilding = byId.get(selectedIdRef.current || '');
      const previous = initialFrame.current, hasTraining = !!trainingBounds;
      const newFrame = !previous || previous.view !== view || previous.scope !== operationalScope
        || !previous.hasTraining && hasTraining && (routeBuilding?.id.startsWith('synthetic:') || !selectedIdRef.current && engineeringMode);
      if (!requested && !newFrame) return;
      initialFrame.current = { view, scope: operationalScope, hasTraining };
      if (!requested && view === 'city' && routeBuilding) requested = [routeBuilding.bounds[0] - 260, routeBuilding.bounds[1] - 260, routeBuilding.bounds[2] + 260, routeBuilding.bounds[3] + 260];
      // The public city view must not move offshore when the optional overlay finishes loading.
      setFocusTarget(requested || (view === 'district' ? districtBounds : engineeringMode && trainingBounds ? trainingBounds : dataset.initialBounds));
      setFocusNonce(value => value + 1); setSearchOpen(false);
      if (!requested) setSelectedPlaceId(null);
    });
    return () => { cancelled = true; };
  }, [view, dataset, districtBounds, onSelect, mapRequest, byId, trainingBounds, operationalScope, isContextCurrent, sourceByEntity, syntheticById, applySyntheticReveal, engineeringMode, setQuery]);

  // Real pilot houses with source dossiers: one click from the map header instead of a search
  // that lists five Green Plaza buildings in a row.
  const pilotHouses = [
    { id: aktauDossierFeatures['green-plaza-8'], title: 'ЖК Green Plaza · дом 8', place: '17-й микрорайон' },
    { id: aktauDossierFeatures['renion-park-27'], title: 'ЖК Renion Park · дом 27', place: '19-й микрорайон' },
    { id: aktauDossierFeatures['renion-house-43'], title: 'ЖК Renion House · дом 43', place: '19-й микрорайон' },
  ].filter(house => byId.has(house.id));
  const showPilotMenu = mapView && !engineeringMode && !!pilotHouses.length;
  function openHouse(featureId = FEATURED_HOUSE_ID) {
    if (!byId.has(featureId) && featureId !== FEATURED_HOUSE_ID) return;
    const synthetic=syntheticById.get(featureId);
    if(synthetic){onSelect(featureId);onOpenPassport(synthetic.entityId);return;}
    onSelect(featureId); setSelectedPlaceId(null); setSearchOpen(false); setSaveError('');
    onViewChange('house');
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function choose(result: AktauSearchResult) {
    setSearchOpen(false); setSaveError(''); setSelectedPlaceId(null);
    if (result.type === 'building') {
      if (!engineeringMode) { openHouse(result.item.id); return; }
      selectMapBuilding(result.item.id); focus(result.item.bounds);
    }
    else { onSelect(null); focus(result.item.position); }
  }
  function showPlace(place: EvidencePlace) {
    if (!dataset) return;
    const p = localPosition(place.coordinates, dataset.manifest.origin);
    const bounds: MapBounds = [p[0] - 260, p[1] - 260, p[0] + 260, p[1] + 260];
    setSelectedPlaceId(place.id); onSelect(place.featureId || null); setSearchOpen(false); setCategory('all');
    if (view === 'house' || view === 'sources') { pendingFocus.current = bounds; onViewChange('district'); } else focus(bounds);
  }
  function showHouseOnMap(featureId: string = selected?.id || FEATURED_HOUSE_ID) {
    if (isContextCurrent?.() === false) return;
    const building = byId.get(featureId);
    if (!building) return;
    if (onMapFocus) { onMapFocus(featureId); return; }
    const synthetic = syntheticById.get(featureId);
    if (synthetic) applySyntheticReveal(synthetic);
    const bounds: MapBounds = [building.bounds[0] - 260, building.bounds[1] - 260, building.bounds[2] + 260, building.bounds[3] + 260];
    onSelect(featureId); setSelectedPlaceId(null);
    if (view !== 'city') { pendingFocus.current = bounds; onViewChange('city'); } else focus(bounds);
  }
  function showHouseRecordOnMap(recordId?: string) {
    if (!recordId) { showHouseOnMap(); return; }
    const target = recordMapContext(workspace, recordId, syntheticByEntity,
      (id, section) => meta.isOwner === true || meta.role === 'owner' || !!meta.permissions?.[id]?.read.includes(section));
    if (target) showHouseOnMap(target.featureId);
  }
  const createPassport = useCallback(async (featureId: string) => {
    if (!explorerMounted.current || isContextCurrent?.() === false || !isOwner || creating) return;
    const controller = new AbortController(); explorerRequests.current.add(controller);
    const current = () => explorerMounted.current && !controller.signal.aborted && isContextCurrent?.() !== false;
    setCreating(featureId); setSaveError('');
    const headers = { 'Content-Type': 'application/json', ...(workspaceId ? { 'X-Qala-Workspace': workspaceId } : {}) };
    try {
      const dossierId = aktauDossierIdForFeature(featureId);
      const response = await transport.fetch(dossierId ? '/api/geo/dossier' : '/api/geo/passports', {
        method: 'POST', headers, signal: controller.signal,
        body: JSON.stringify({ ...(dossierId ? { dossierId } : { featureId }), expectedRevision: workspace.revision }),
      });
      if (!current()) return;
      const body = await response.json() as WorkspaceResponse & { passportId?: string; error?: string };
      if (!current()) return;
      if (!response.ok) {
        if (response.status === 409) {
          const refresh = await transport.fetch('/api/workspace', { headers, cache: 'no-store', signal: controller.signal });
          if (!current()) return;
          const latest = await refresh.json() as WorkspaceResponse;
          if (!current()) return;
          if (refresh.ok && onCommitted(latest) === false) return;
          if (!current()) return;
          throw new Error('Пространство обновилось. Повторите сохранение — актуальные сведения уже загружены.');
        }
        throw new Error(body.error || 'Паспорт не сохранён.');
      }
      if (onCommitted(body) === false || !current()) return;
      if (body.passportId) onOpenPassport(body.passportId);
    } catch (cause) { if (current()) setSaveError(cause instanceof Error ? cause.message : 'Не удалось сохранить паспорт.'); }
    finally { explorerRequests.current.delete(controller); if (current()) setCreating(null); }
  }, [isContextCurrent, isOwner, creating, workspaceId, workspace.revision, transport, onCommitted, onOpenPassport]);
  const workspaceAction = (featureId: string) => {
    const dossierId = aktauDossierIdForFeature(featureId);
    const existing = workspace.entities.find(entity => entity.data.geo_source_id === featureId);
    const hasDossier = existing?.data.public_dossier_id === dossierId;
    return <div className="aktau-save-actions">{existing && (!dossierId || hasDossier) ? <><span className="aktau-saved-note"><Check size={15}/>Паспорт сохранён</span><button className="button secondary full" onClick={() => onOpenPassport(existing.id)}>Открыть паспорт</button></> : isOwner ? <button className="button primary full" disabled={!!creating} onClick={() => void createPassport(featureId)}>{creating === featureId ? <LoaderCircle size={16} className="spin"/> : <FilePlus2 size={16}/>} {dossierId ? existing ? 'Дополнить паспорт' : 'Добавить дом в кабинет' : 'Вести паспорт дома'}</button> : <p className="evidence-small-note">Добавление паспорта доступно владельцу.</p>}{saveError && <p className="aktau-save-error" role="alert">{saveError}</p>}</div>;
  };

  // Map geometry can disappear during synchronization while the authorized,
  // version-checked draft stays mounted as the same sibling in both branches.
  if (syntheticStatus.phase !== 'ready' && trainingSelectionMissing && view === 'house') return <><section className="aktau-loading panel"><Building2 size={34}/><h1>Учебный паспорт</h1><SyntheticMapNotice status={syntheticStatus} retry={retrySynthetic}/></section>{editor}</>;
  if (view === 'house' && !trainingSelectionRequested && !dataset) return <><section className="aktau-loading panel"><Building2 size={34}/><h1>Паспорт здания</h1><AktauAssetNotice {...assets.city} subject="сведения о здании"/></section>{editor}</>;
  if (view === 'house' && !selected && !selectedSynthetic && (selectedId || !featured)) return <section className="aktau-loading panel"><Building2 size={34}/><h1>Здание не найдено</h1><p>Выберите дом на карте или найдите его по адресу.</p><button className="button primary" onClick={() => { onSelect(null); onViewChange('city'); }}>Карта Актау</button></section>;
  const stats = dataset?.manifest.statistics;
  const neighborhoods = dataset?.labels.filter(label => /микрорайон|мкр|шағын/iu.test(label.name)).sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true })) || [];

  const houseBuilding = selected || featured;
  const houseDossier = dossier?.featureId === houseBuilding?.id ? dossier : null;
  const demoBuilding = view === 'house' ? houseBuilding : selected;
  const t2DemoRequest = demoBuilding?.id === FEATURED_HOUSE_ID ? getT2DemoRequest(workspace) : undefined;
  const openHouseModule = async (module: HousePassportModule, entityId: string, fund?: 'current' | 'savings') => {
    if (!explorerMounted.current || isContextCurrent?.() === false || !onOpenModule || preparingModule.current) return;
    if (entityId) { onOpenModule(module, entityId, fund); return; }
    if (!houseBuilding) return;
    const controller = new AbortController(); explorerRequests.current.add(controller);
    const current = () => explorerMounted.current && !controller.signal.aborted && isContextCurrent?.() !== false;
    preparingModule.current = true; setSaveError('');
    try {
      const commit = (response: WorkspaceResponse) => { if (!current() || onCommitted(response) === false) controller.abort(); };
      const prepared = await prepareHouseRecordWorkspace({ workspace: { state: workspace, meta }, workspaceId, building: houseBuilding, typeId: 'geo_building', onCommitted: commit, signal: controller.signal });
      if (current()) onOpenModule(module, prepared.houseId, fund);
    } catch (cause) { if (current()) setSaveError(cause instanceof Error ? cause.message : 'Не удалось открыть форму.'); }
    finally { explorerRequests.current.delete(controller); if (current()) preparingModule.current = false; }
  };
  const selectedEntity = selectedSynthetic ? linkedState.get(selectedSynthetic.entityId) : undefined;
  const selectedLayer = selectedSynthetic ? syntheticLayerKey(selectedSynthetic) : undefined;
  const selectedOwner = selectedSynthetic && isSyntheticIndoor(selectedSynthetic) && selectedSynthetic.insideId
    ? syntheticByEntity.get(selectedSynthetic.insideId) : undefined;
  const interiorEntity = interior ? syntheticByEntity.get(interior.entityId) : undefined;
  const inside = interior ? syntheticFeatures.filter(feature => isSyntheticIndoor(feature) && feature.insideId === interior.entityId) : [];
  const availableFloors = [...new Set(inside.flatMap(feature => {
    if (!isSyntheticIndoor(feature) || feature.floor === undefined) return [];
    const floor = feature.floor;
    return Array.from({ length: isSyntheticPoint(feature) && feature.kind === 'lift' ? feature.stops ?? 1 : 1 }, (_,index) => floor + index);
  }))].sort((a,b) => a-b);
  const hasInterior = selectedSynthetic && isSyntheticBuilding(selectedSynthetic) && syntheticFeatures.some(feature => isSyntheticIndoor(feature) && feature.insideId === selectedSynthetic.entityId);
  const selectedLinks = selectedSynthetic
    ? [...new Map(selectedSynthetic.links.filter(link => linkedState.has(link.entityId)).map(link => [link.entityId,link])).values()]
    : [];
  const linkedWorks = selectedSynthetic ? workspace.works.filter(work => work.entityId === selectedSynthetic.entityId) : [];
  const toggleLayer = (key: SyntheticLayerKey, checked: boolean) => setEnabledLayers(current => {
    const next = new Set(current);
    if (checked) next.add(key); else next.delete(key);
    return next;
  });
  const showDistrict = () => {
    setShowSynthetic(true); setSyntheticFilter('all'); setEngineeringDepth('all'); setInterior(null);
    onSelect(null); setSelectedPlaceId(null);
    if (view === 'house' || view === 'sources') { pendingFocus.current = trainingBounds; onViewChange('city'); }
    else focus(trainingBounds);
  };
  const trainingInView = showSynthetic && !!trainingBounds && (!dataset || (mapContext?.scope === operationalScope ? mapContext.training : engineeringMode));
  const trainingBuildings = syntheticFeatures.filter(isSyntheticBuilding);
  const homeFacts=selectedSynthetic?thematic.get(selectedSynthetic.entityId):undefined;
  const favoritesHere=favorites.scope===operationalScope?trainingBuildings.filter(b=>favorites.ids.includes(b.id)):[];
  const favorite=!!selectedSynthetic&&favoritesHere.some(b=>b.id===selectedSynthetic.id);
  const hasCard=!!(selectedPlace||selected||selectedSynthetic||trainingSelectionMissing);
  const branch=homeFacts&&syntheticFeatures.find(f=>f.kind==='network'&&syntheticLayerKey(f)==='water'&&homeFacts.records.some(e=>e.id===f.entityId&&e.parentId===homeFacts.home.id));
  const quickLayer=(key?:SyntheticLayerKey)=>{
    setRevealedFeature(null);setInterior(null);setEngineeringDepth('all');setEngineeringOpen(false);
    setEnabledLayers(new Set(key?[key]:[]));setTheme('standard');
    if(key){setShowSynthetic(true);setSyntheticFilter('all');if(!trainingInView)showDistrict()}
    if(selectedSynthetic&&!isSyntheticBuilding(selectedSynthetic))onSelect(null);
  };
  const trainingOverview = <>
    <div className="aktau-card-kicker"><span>Учебный район · Каспий</span></div>
    <h2>Выберите объект на карте</h2>
    <p>Откройте дом, участок или коммуникацию, чтобы посмотреть паспорт, документы и связанные работы.</p>
    <dl className="aktau-facts">
      <div><dt>Жилые дома</dt><dd>{number(trainingBuildings.filter(feature => feature.kind === 'house').length)}</dd></div>
      <div><dt>Другие здания</dt><dd>{number(trainingBuildings.filter(feature => feature.kind !== 'house').length)}</dd></div>
      <div><dt>Земельные участки</dt><dd>{number(syntheticFeatures.filter(feature => feature.kind === 'plot').length)}</dd></div>
      <div><dt>Участки сетей</dt><dd>{number(syntheticFeatures.filter(feature => feature.kind === 'network').length)}</dd></div>
    </dl>
    {!!trainingBuildings.length && <div className="caspian-card-links"><h3>Здания района</h3>
      {trainingBuildings.map(feature => <button type="button" key={feature.id} onClick={() => revealSynthetic(feature)}>{feature.name}</button>)}
    </div>}
    <button type="button" className="button secondary full" onClick={showDistrict}><Focus size={16}/>Показать весь район</button>
    {engineeringKeys.some(key => activeLayerKeys.has(key)) && <button type="button" className="button secondary full" onClick={() => setEngineeringOpen(value => !value)} aria-expanded={engineeringOpen} aria-controls="caspian-engineering"><Layers size={16}/>Настроить коммуникации</button>}
  </>;
  const incidentRequestIds = new Set(workspace.caseNavigationReferences?.map(incident => incident.sourceRequestId));
  const trainingRequests = selectedSynthetic ? (workspace.requests ?? []).filter(request =>
    request.entityId === selectedSynthetic.entityId && incidentRequestIds.has(request.id)) : [];
  const trainingSelection = selectedSynthetic && <>
    <div className="aktau-card-kicker"><span>Учебный · {syntheticKindLabels[selectedSynthetic.kind]}</span>
      <button className="icon-button" aria-label="Закрыть учебный объект" onClick={() => onSelect(null)}><X size={17}/></button></div>
    <h2>{selectedSynthetic.name}</h2>
    {selectedSynthetic.address && <p className="aktau-object-address"><MapPin size={15}/>{selectedSynthetic.address}</p>}
    <div className="aktau-card-primary">
    <button type="button" className="button primary full" onClick={() => onOpenPassport(selectedSynthetic.entityId)}><FileText size={17}/>Открыть рабочий паспорт</button>
    {trainingRequests.map(request => <button type="button" className="button secondary full" key={request.id} aria-label={`Открыть обращение «${request.title}»`} onClick={() => onOpenPassport(request.id)}><MessageSquare size={17}/>{request.title}</button>)}
    </div>
    {homeFacts&&<><button type="button" className="qa-save" aria-pressed={favorite} onClick={()=>setFavorites({scope:operationalScope,ids:favorite?favoritesHere.filter(b=>b.id!==selectedSynthetic.id).map(b=>b.id):[...favoritesHere.map(b=>b.id),selectedSynthetic.id]})}>{favorite?'★ В избранном':'☆ В избранное'}</button>
    <AtlasHomeR13 key={selectedSynthetic.id} facts={homeFacts} theme={theme} branch={branch} open={onOpenPassport} openWork={onOpenWork} openLine={f=>{quickLayer('water');revealSynthetic(f)}}/></>}
    {selectedSynthetic.description && <p>{selectedSynthetic.description}</p>}
    <dl className="aktau-facts">
      {'polygon' in selectedSynthetic && <div><dt>Площадь контура</dt><dd>{number(selectedSynthetic.area)} м²</dd></div>}
      {selectedSynthetic.floorArea !== undefined && <div><dt>Площадь этажей</dt><dd>{number(selectedSynthetic.floorArea)} м²</dd></div>}
      {!!selectedSynthetic.levels && <div><dt>Этажей</dt><dd>{selectedSynthetic.levels}</dd></div>}
      {selectedSynthetic.height > 1 && <div><dt>Проектная высота</dt><dd>{selectedSynthetic.height} м<small>Условное учебное значение</small></dd></div>}
      {isSyntheticBuilding(selectedSynthetic) && selectedSynthetic.roof && <div><dt>Крыша</dt><dd>Двускатная</dd></div>}
      {selectedLayer && <div><dt>Слой</dt><dd>{syntheticLayerStyle[selectedLayer].name}</dd></div>}
      {'length' in selectedSynthetic && <div><dt>Длина по схеме</dt><dd>{number(Math.round(selectedSynthetic.length * 10) / 10)} м</dd></div>}
      {'elevation' in selectedSynthetic && selectedSynthetic.elevation !== 0 && <div><dt>Условная отметка</dt><dd>{selectedSynthetic.elevation} м</dd></div>}
      {isSyntheticIndoor(selectedSynthetic) && selectedSynthetic.floor !== undefined && <div><dt>Внутри объекта</dt><dd>{floorLabel(selectedSynthetic.floor)}{isSyntheticPoint(selectedSynthetic) && selectedSynthetic.stops ? ` · остановок: ${selectedSynthetic.stops}` : ''}</dd></div>}
      {selectedEntity?.status === 'attention' && <div><dt>Состояние</dt><dd>Требует внимания</dd></div>}
    </dl>
    {onOpenDocument && <ObjectMediaGallery state={workspace} workspaceId={workspaceId} recordId={selectedSynthetic.entityId} onOpenDocument={onOpenDocument} max={1}/>}
    {selectedSynthetic.kind === 'network' && 'path' in selectedSynthetic && selectedSynthetic.endpointIds && <details className="caspian-card-links" onKeyDown={closeDetailsOnEscape}>
      <summary>Направление трассы</summary>
      {selectedSynthetic.endpointIds.map((id,index) => { const point = syntheticByEntity.get(id); return point && <button key={id} type="button" onClick={() => revealSynthetic(point)}>{index === 0 ? 'От · ' : 'К · '}{point.name}</button>; })}
    </details>}
    {!!selectedLinks.length && <details className="caspian-card-links" onKeyDown={closeDetailsOnEscape}><summary>Связанные объекты</summary>
      {selectedLinks.slice(0,12).map(link => { const feature = syntheticByEntity.get(link.entityId), record = linkedState.get(link.entityId)!;
        return <button type="button" key={link.entityId} onClick={() => feature ? revealSynthetic(feature) : onOpenPassport(record.id)}>{referenceLabels[link.relation]} · {record.name}{!feature && <small>На схеме не задано</small>}</button>;
      })}
    </details>}
    {!!linkedWorks.length && onOpenWork && <details className="caspian-card-links" onKeyDown={closeDetailsOnEscape}><summary>Работы</summary>
      {linkedWorks.slice(0,6).map(work => <button type="button" key={work.id} onClick={() => onOpenWork(work.id)}>{work.title}</button>)}
    </details>}
    <div className="aktau-card-actions">
    {hasInterior && <button type="button" className="button secondary full" onClick={() => { setInterior({ scope:operationalScope, entityId:selectedSynthetic.entityId, floor:'all' }); setEngineeringOpen(true); setEnabledLayers(new Set(engineeringKeys)); focus(syntheticBounds([selectedSynthetic],30)); }}>Внутренние системы</button>}
    {selectedOwner && <button type="button" className="button secondary full" onClick={() => revealSynthetic(selectedOwner)}>Показать здание</button>}
    {onOpenEngineeringReport && <button type="button" className="button secondary full" onClick={() => onOpenEngineeringReport(selectedSynthetic.entityId)}>Инженерный отчёт</button>}
    <button type="button" className="button secondary full" onClick={() => focus(syntheticBounds([selectedSynthetic],55))}><Focus size={16}/>Приблизить объект</button>
    </div>
  </>;

  return <><div className="aktau-explorer aktau-v4 aktau-v6" data-qa-map={mapView?'yes':undefined}>
    {!trainingSelectionMissing && view !== 'sources' && (meta.demonstration || workspace.mode === 'demo' || trainingSelectionRequested) && <SyntheticMapNotice status={syntheticStatus} retry={retrySynthetic}/>}
    {view !== 'city' && <nav className="aktau-place-trail" aria-label="Навигация по городу"><button onClick={() => onViewChange('city')}>Актау</button>{view === 'district' && <><ChevronRight size={14}/><span>17-й микрорайон</span></>}{view === 'house' && <><ChevronRight size={14}/><span>{selectedSynthetic?.name || houseDossier?.title || (houseBuilding ? aktauBuildingTitle(houseBuilding) : 'Паспорт здания')}</span></>}{view === 'sources' && <><ChevronRight size={14}/><span>Документы города</span></>}</nav>}
    {view === 'house' && saveError && <p className="aktau-save-error" role="alert">{saveError}</p>}
    {view === 'house' && !trainingSelectionRequested && <>
      {aktauDossierIdForFeature(houseBuilding?.id) && <AktauAssetNotice {...assets.dossier} subject="материалы дома"/>}
      <AktauAssetNotice {...assets.guide} subject="городскую справку"/>
    </>}
    {view === 'house' && selectedSynthetic && (selectedSynthetic.kind === 'house' || (['shop', 'office', 'utility'].includes(selectedSynthetic.kind) && approvedAktauFacilityFeature(workspace.entities.find(entity => entity.id === selectedSynthetic.entityId), workspace, meta) === selectedSynthetic.id)) ? <HousePassportNavigator key={selectedSynthetic.entityId} houseId={selectedSynthetic.entityId} initialNodeId={initialNodeId} location={location} onLocationChange={onLocationChange} workspace={workspace} meta={meta} workspaceId={workspaceId} onCommitted={onCommitted} onMap={showHouseRecordOnMap} mappedFeatures={syntheticByEntity} onMapFeature={showHouseOnMap} onOpenRecord={onOpenPassport} onOpenDocument={onOpenDocument} renderHouseActivity={renderHouseActivity} onEditRecord={setRecordEditor} onOpenModule={openHouseModule} onOpenWork={onOpenWork} getDocumentUrl={document=>transport.url('/api/documents/'+encodeURIComponent(document.id))}/> : view === 'house' && selectedSynthetic ? <section className='aktau-card caspian-direct-card'>{trainingSelection}<button className='button secondary' onClick={()=>showHouseOnMap(selectedSynthetic.id)}>На карте</button></section> : view === 'house' ? houseBuilding && <HouseDossier key={houseBuilding.id} initialNodeId={initialNodeId} location={location} onLocationChange={onLocationChange} dossier={houseDossier} guide={guide} building={houseBuilding} onMap={recordId => recordId ? showHouseRecordOnMap(recordId) : showHouseOnMap(houseBuilding.id)} onPlace={showPlace} headerAction={t2DemoRequest && <button type="button" className="button primary" onClick={() => onOpenPassport(t2DemoRequest.id)}><MessageSquare size={16}/>{T2_DEMO_LABEL} Т-2</button>} workspace={workspace} meta={meta} workspaceId={workspaceId} onCommitted={onCommitted} onOpenRecord={onOpenPassport} onOpenDocument={onOpenDocument} renderHouseActivity={renderHouseActivity} onEditRecord={setRecordEditor} onOpenModule={openHouseModule} onOpenWork={onOpenWork} getDocumentUrl={document => transport.url('/api/documents/' + encodeURIComponent(document.id))}/> : view === 'sources' ? (guide ? <CityEvidence guide={guide}/> : <section className="aktau-loading panel"><FileText size={34}/><h1>Документы города</h1><AktauAssetNotice {...assets.guide} subject="документы города"/></section>) : <>
      <header className="aktau-heading">
        <div>
          <h1>{engineeringMode ? 'Инженерные сети' : view === 'district' ? '17-й микрорайон' : 'Карта Актау'}</h1>
          <p>{engineeringMode ? 'Трассы, точки подключения и оборудование.' : view === 'district'
            ? 'Дома, инфраструктура и документы 17-го микрорайона.' : 'Найдите адрес или выберите объект на карте.'}</p>
        </div>
        <div className="aktau-heading-actions">
          {/* Pilot houses are the way into the demo, so they get the main button; «Учебный район» stays primary where there is no pilot menu. */}
          {showPilotMenu && <details className="aktau-pilot-menu" onKeyDown={closeDetailsOnEscape}>
            <summary className="button primary"><Building2 size={17} />Пилотные дома<ChevronDown size={15} /></summary>
            <div>{pilotHouses.map(house => <button type="button" key={house.id} onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); openHouse(house.id); }}>
              <strong>{house.title}</strong><small>{house.place}</small>
            </button>)}</div>
          </details>}
          {!!syntheticFeatures.length && <button type="button" className={showPilotMenu ? 'button secondary' : 'button primary'} onClick={showDistrict}><MapPin size={17} />Учебный район</button>}
          {!!syntheticFeatures.length && onOpenEngineeringReport && <button type="button" className="button secondary" onClick={() => onOpenEngineeringReport()}><FileText size={17} />Инженерный отчёт</button>}
          {toolbarAction}
          <button type="button" className="button secondary" onClick={() => setSourcesOpen(true)}><Info size={17} />О карте</button>
        </div>
      </header>
      <div className="aktau-layout" data-expand={expanded} data-card={!!(hasCard||overviewOpen)} data-light={dusk?'night':'day'}>
        <section className="aktau-map-panel" aria-label="Интерактивная карта Актау">
          <div className="aktau-map-toolbar">
            <div className="aktau-search" ref={searchRef}>
              <Search size={18}/>
              <input aria-label="Поиск по карте Актау" placeholder="Название, адрес или ID объекта" value={query}
                onFocus={() => setSearchOpen(true)} onChange={event => { setQuery(event.target.value); setSearchOpen(true); }}
                onKeyDown={event => {
                  if (event.key === 'Escape' && searchOpen) { event.stopPropagation(); setSearchOpen(false); }
                  if (event.key === 'Enter' && query.trim()) {
                    if (searchedSynthetic[0]) revealSynthetic(searchedSynthetic[0]);
                    else if (searchedPlaces[0]) showPlace(searchedPlaces[0]);
                    else if (results[0]) choose(results[0]);
                  }
                }}/>
              {query && <button type="button" className="icon-button" aria-label="Очистить поиск Актау" onClick={() => setQuery('')}><X size={15}/></button>}
              {searchOpen && <div className="aktau-search-results">
                <div className="aktau-search-caption">{query.trim() ? 'Объекты и адреса' : 'Микрорайоны и ориентиры'}</div>
                {searchedSynthetic.map(feature => <button type="button" key={feature.id} onClick={() => revealSynthetic(feature)}>
                  <MapPin size={18}/><span><strong>{feature.name}</strong><small>Учебный объект · {syntheticKindLabels[feature.kind]}</small></span>
                </button>)}
                {searchedPlaces.map(place => <button type="button" key={place.id} onClick={() => showPlace(place)}><PlaceIcon category={place.category} size={18}/><span><strong>{place.name}</strong><small>{place.address || placeCategoryLabels[place.category]}</small></span></button>)}
                {results.map(result => <button type="button" key={result.type + result.item.id} onClick={() => choose(result)}>{result.type === 'place' ? <MapPin size={17}/> : <Building2 size={17}/>}<span><strong>{result.type === 'building' ? aktauBuildingTitle(result.item) : result.item.name}</strong><small>{result.type === 'place' ? 'Район / ориентир' : result.item.address || 'Здание на карте'}</small></span></button>)}
                {!results.length && !searchedPlaces.length && !searchedSynthetic.length && <p>Совпадений нет.</p>}
              </div>}
            </div>
            <div className="segmented" aria-label="Режим карты Актау" role="group">
              <button type="button" aria-pressed={mode === '2d'} className={mode === '2d' ? 'active' : ''} onClick={() => setMode('2d')}>2D</button>
              <button type="button" aria-pressed={mode === '3d'} className={mode === '3d' ? 'active' : ''} onClick={() => setMode('3d')}>3D</button>
            </div>
            <div className="aktau-layer-control" onKeyDown={event => {
              if (event.key === 'Escape' && layersOpen) {
                event.stopPropagation(); setLayersOpen(false); layerButton.current?.focus();
              }
            }}>
              <button ref={layerButton} type="button" className="button secondary small" aria-expanded={layersOpen}
                aria-controls="aktau-base-layers" onClick={() => setLayersOpen(value => !value)}><Layers size={17} />Слои</button>
              <div id="aktau-base-layers" className="aktau-layers" hidden={!layersOpen}>
                <strong>Слои карты</strong>
                {Object.entries(layerLabels).map(([key, label]) => <label key={key}>
                  <input type="checkbox" checked={layers[key as keyof AktauLayers]} onChange={event => setLayers(current => ({ ...current, [key]: event.target.checked }))} />{label}
                </label>)}
                <label><input type="checkbox" checked={showEstimatedHeight} onChange={event => setShowEstimatedHeight(event.target.checked)} />Условная высота</label>
                <button type="button" className="button secondary full" onClick={() => setHeightMode(value => value === 'volume' ? 'quality' : 'volume')}>
                  <ShieldCheck size={15} />{heightMode === 'quality' ? 'Обычный вид' : 'Качество высот'}
                </button>
              </div>
            </div>
            <button type="button" className="qa-icon" title={dusk?'Дневной вид':'Вечерний вид'} aria-label={dusk?'Дневной вид':'Вечерний вид'} aria-pressed={dusk} onClick={()=>setDusk(v=>!v)}>{dusk?<Sun size={18}/>:<Moon size={18}/>}</button>
            <button type="button" className="qa-icon" aria-label={expanded?'Свернуть карту':'Развернуть карту'} title={expanded?'Свернуть карту (Esc)':'Развернуть карту'} onClick={()=>setExpanded(v=>!v)}>{expanded?<Minimize2 size={18}/>:<Maximize2 size={18}/>}</button>
          </div>
          <div className="qa-ribbon">
           {!!trainingBuildings.length&&<>
            <select aria-label="Тема учебной карты" value={theme} onChange={event=>{quickLayer();setTheme(event.currentTarget.value as Theme);if(!trainingInView)showDistrict()}}>
             {Object.entries(atlasThemes).map(([id,text])=><option key={id} value={id}>{text}</option>)}
            </select>
            <button type="button" aria-pressed={enabledLayers.size===1&&enabledLayers.has('water')} hidden={!activeLayerKeys.has('water')} onClick={()=>quickLayer(enabledLayers.size===1&&enabledLayers.has('water')?undefined:'water')}>Вода</button>
            <button type="button" aria-pressed={theme==='works'} onClick={()=>{quickLayer();setTheme(theme==='works'?'standard':'works');if(!trainingInView)showDistrict()}}>Работы</button>
            {engineeringKeys.some(k=>activeLayerKeys.has(k))&&<button type="button" aria-expanded={engineeringOpen} aria-controls="caspian-engineering" onClick={()=>setEngineeringOpen(v=>!v)}>Сети{enabledLayers.size?' · '+enabledLayers.size:''}</button>}
            <select className="qa-list-select" aria-label="Здание на карте" value={trainingBuildings.some(b=>b.id===selectedId)?selectedId??'':''} onChange={event=>{const f=trainingBuildings.find(b=>b.id===event.target.value);if(f)revealSynthetic(f);else showDistrict()}}>
             <option value="">Весь район</option>
             {[...favoritesHere,...trainingBuildings.filter(b=>!favoritesHere.includes(b))].map(b=><option key={b.id} value={b.id}>{favoritesHere.includes(b)?'★ ':''}{b.name.split(' · ')[0]}</option>)}
            </select>
           </>}
           <button type="button" aria-expanded={filters} onClick={()=>setFilters(v=>!v)}>Фильтры</button>
           {!hasCard&&<button type="button" aria-expanded={overviewOpen} onClick={()=>setOverviewOpen(v=>!v)}>Сводка</button>}
          </div>
          <div className="qa-filters" hidden={!filters}>
          <details className="aktau-object-filters" onKeyDown={closeDetailsOnEscape}>
            <summary>Фильтры объектов<ChevronDown size={15} /></summary>
          <div className="aktau-map-categories"><button type="button" aria-pressed={category === 'all'} className={category === 'all' ? 'active' : ''} onClick={() => setCategory(category === 'all' ? 'none' : 'all')}>Все объекты</button>{(['school', 'health', 'shop', 'sport'] as const).map(key => <button key={key} type="button" aria-pressed={category === key} className={category === key ? 'active' : ''} onClick={() => setCategory(category === key ? 'all' : key)}><PlaceIcon category={key} size={15}/>{placeCategoryLabels[key]}</button>)}</div>
          </details>
          <div className="caspian-map-filters">
            <label><input type="checkbox" checked={showSynthetic} onChange={event => setShowSynthetic(event.target.checked)}/>Учебный слой</label>
            {!!syntheticFeatures.length && <select aria-label="Объекты учебного слоя" value={syntheticFilter} onChange={event => { setRevealedFeature(null); setSyntheticFilter(event.target.value); }}>
              <option value="all">Все доступные учебные объекты</option>
              <option value="house">Жилые дома</option>
              <option value="commercial">Магазин и офис</option>
              <option value="plot">Участки</option>
              <option value="infrastructure">Территория и инфраструктура</option>
            </select>}
            {engineeringKeys.some(key => activeLayerKeys.has(key)) && <button type="button" className="button secondary" aria-expanded={engineeringOpen} aria-controls="caspian-engineering" onClick={() => setEngineeringOpen(value => !value)}><Layers size={16}/>Коммуникации</button>}
          </div>
          </div>
          {engineeringOpen && engineeringKeys.some(key => activeLayerKeys.has(key)) && <fieldset className="caspian-engineering" id="caspian-engineering">
            <legend>Инженерные слои</legend>
            <div className="caspian-map-filters">
              <button type="button" className="button secondary small" onClick={() => setEnabledLayers(new Set(engineeringKeys))}>Показать всё</button>
              <button type="button" className="button secondary small" onClick={() => { setEnabledLayers(new Set()); setRevealedFeature(null); }}>Скрыть всё</button>
            </div>
            <div className="caspian-layer-list">
              {engineeringKeys.filter(key => activeLayerKeys.has(key)).map(key => <label key={key}>
                <input type="checkbox" checked={enabledLayers.has(key)} onChange={event => toggleLayer(key,event.target.checked)}/>
                <span className="caspian-layer-swatch" style={{backgroundColor:syntheticLayerStyle[key].color}} aria-hidden="true"/>
                {syntheticLayerStyle[key].name}
              </label>)}
            </div>
            <div className="caspian-depth-control" role="group" aria-label="Глубина наружных сетей">
              <strong>Наружные сети</strong>
              <div className="segmented">
                {depthChoices.map(depth => <button key={depth.id} type="button" aria-pressed={engineeringDepth === depth.id}
                  className={engineeringDepth === depth.id ? 'active' : ''} onClick={() => {
                    if (engineeringDepth !== depth.id) { setRevealedFeature(null); setEngineeringDepth(depth.id); }
                  }}>{depth.label}</button>)}
              </div>
            </div>
          </fieldset>}
          {interiorEntity && interior && <section className="caspian-interior" aria-label="Внутренние системы выбранного здания">
            <div><strong>{interiorEntity.name}</strong><span>Внутренние системы</span></div>
            <label>Уровень <select value={interior.floor} onChange={event => setInterior({ ...interior, floor: event.target.value === 'all' ? 'all' : Number(event.target.value) })}>
              <option value="all">Все уровни</option>{availableFloors.map(floor => <option key={floor} value={floor}>{floorLabel(floor)}</option>)}
            </select></label>
            <button type="button" className="button secondary" onClick={() => { setInterior(null); revealSynthetic(interiorEntity); }}>Наружная схема</button>
            <ul>{inside.filter(feature => visibleSyntheticFeature(feature,visibility)).map(feature => <li key={feature.id}><button type="button" onClick={() => selectMapBuilding(feature.id)}>{feature.name}</button></li>)}</ul>
          </section>}
          {dataset ? <Suspense fallback={<div className="aktau-city-scene aktau-map-pending"><AktauAssetNotice phase="loading" retry={assets.city.retry} subject="интерактивную карту"/></div>}>
          <AktauCameraContext.Provider value={mapCameras[view]}>
          <AktauScene placeCaption={trainingInView ? 'Учебный район' : undefined} syntheticOverlay={syntheticFeatures} syntheticVisibleIds={filteredIds} engineeringVisibility={visibility}
            dataset={dataset} selectedId={selectedSynthetic?.id || selected?.id || null} onSelect={selectMapBuilding} mode={mode} heightMode={heightMode}
            layers={layers} showEstimatedHeight={showEstimatedHeight} focusNonce={focusNonce} focusTarget={focusTarget}
            points={[...(showSynthetic && trainingBounds ? [{ id:'synthetic-district-marker',name:'Учебный район',position:[trainingBounds[0],trainingBounds[1]] as MapPoint,category:'training' }] : []),
              ...visibleSynthetic.filter(isSyntheticBuilding).map(feature => {
                const stat=thematic.get(feature.entityId)?.info[theme];
                return {id:feature.id,name:feature.name,position:feature.center,category:feature.kind,geometryTarget:true,badge:stat?.[0],tone:stat?.[2]};
              }),
              ...workingPoints, ...shownPlaces]}
            onBoundsChange={reportBounds}
            onPointSelect={id => {
              if (id === 'synthetic-district-marker') { showDistrict(); return; }
              if (syntheticById.has(id)) { selectMapBuilding(id); return; }
              if (id.startsWith('city-object:')) { openWorkingObject(id.slice('city-object:'.length)); return; }
              const place = sourcePlaces.find(item => item.id === id);
              if (place) { setSelectedPlaceId(id); onSelect(place.featureId || null); }
            }}/></AktauCameraContext.Provider></Suspense> : <div className="aktau-city-scene aktau-map-pending"><AktauAssetNotice {...assets.city} subject="карту города"/></div>}
          <div className="aktau-map-bottom">
            <details className="aktau-map-legend" onKeyDown={closeDetailsOnEscape}>
              <summary>Легенда и данные<ChevronDown size={15} /></summary>
              <div>
                {heightMode === 'quality' ? <div className="aktau-height-legend">{Object.entries(heightLabels).map(([key, label]) => <span key={key}><i className={'height-' + key}/>{label}</span>)}</div> : <span>Данные карты · 18.11.2026</span>}
                {!!syntheticFeatures.length && <p>Пунктир показывает подземные участки инженерных сетей. Размеры схемы, фасады и благоустройство условны.</p>}
      <div className="aktau-city-stats">{stats && <span><Building2 size={19}/><strong>{number(stats.buildings)}</strong>контуров зданий</span>}{cityPlaces && <span><MapPin size={19}/><strong>{number(sourcePlaces.length)}</strong>объектов инфраструктуры</span>}<a href="/data/aktau/aktau-city.glb" download><Download size={17}/>Скачать 3D · GLB</a></div>
                <AktauAssetNotice {...assets.places} subject="справочник объектов"/>
              </div>
            </details>
            <span className="aktau-attribution"><a href="https://overturemaps.org/" target="_blank" rel="noreferrer">Overture Maps Foundation</a> · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a> · Microsoft · TomTom · <a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noreferrer">ODbL</a></span>
          </div>
        </section>
        <aside key={selectedSynthetic?.id||selectedPlace?.id||selected?.id||'summary'} className="aktau-card" aria-label={selectedSynthetic || trainingSelectionMissing ? 'Карточка учебного объекта' : selectedPlace ? 'Карточка инфраструктуры' : selected ? 'Карточка здания Актау' : trainingInView ? 'Обзор учебного района' : 'Начать изучение Актау'}>
          {!hasCard&&<button type="button" className="qa-summary-close" aria-label="Закрыть сводку" onClick={()=>setOverviewOpen(false)}><X size={16}/></button>}
          {selectedSynthetic ? trainingSelection : trainingSelectionMissing ? <>
            <h2>Учебный объект</h2>
            {syntheticStatus.phase === 'ready' ? <p role="status">Объект отсутствует в доступном учебном слое.</p> : <SyntheticMapNotice status={syntheticStatus} retry={retrySynthetic}/>}
          </> : selectedPlace ? <><div className="aktau-card-kicker"><span>{placeCategoryLabels[selectedPlace.category]}</span><button className="icon-button" aria-label="Закрыть карточку инфраструктуры" onClick={() => { setSelectedPlaceId(null); onSelect(null); }}><X size={17}/></button></div><span className={'evidence-place-icon category-' + selectedPlace.category}><PlaceIcon category={selectedPlace.category} size={27}/></span><h2>{selectedPlace.name}</h2><p className="aktau-object-address"><MapPin size={15}/>{selectedPlace.address || 'Адрес не указан'}</p><p>{selectedPlace.description}</p><SourceLinks ids={selectedPlace.sourceIds} sources={placeSources}/><button className="button secondary full" onClick={() => showPlace(selectedPlace)}><Focus size={16}/>Приблизить объект</button></> : selected ? <><div className="aktau-card-kicker"><span>{selected.id === FEATURED_HOUSE_ID ? 'ПАСПОРТ ДОМА' : 'ВЫБРАННОЕ ЗДАНИЕ'}</span><button className="icon-button" aria-label="Закрыть карточку здания" onClick={() => { onSelect(null); setSaveError(''); }}><X size={17}/></button></div>{selected.id === FEATURED_HOUSE_ID && dossier?.photo && <img className="aktau-card-photo" src={dossier?.photo.url} alt="Двор ЖК Green Plaza, фото акимата 2025 года"/>}<h2>{selected.id === FEATURED_HOUSE_ID && dossier ? dossier.title : aktauBuildingTitle(selected)}</h2><p className="aktau-object-address"><MapPin size={15}/>{selected.address || 'Адрес не указан'}</p>
            {t2DemoRequest && <div className="aktau-passport-link">
              <h3>{T2_DEMO_LABEL}</h3>
              <button type="button" className="button primary full" onClick={() => onOpenPassport(t2DemoRequest.id)}>
                <MessageSquare size={17}/>Открыть Т-2
              </button>
            </div>}
            <button className={'button ' + (t2DemoRequest ? 'secondary' : 'primary') + ' full aktau-open-passport'} onClick={() => openHouse(selected.id)}><FileText size={17}/>Открыть паспорт дома</button>{selected.id === FEATURED_HOUSE_ID ? <><p>Конструкции, инженерные системы, услуги, счета и документы.</p>{dossier ? <div className="aktau-featured-tags"><span>{dossier.facts.length} сведений</span><span>{dossier.documents.length} материалов</span><span>{dossier.places.length} объектов рядом</span></div> : <AktauAssetNotice {...assets.dossier} subject="материалы дома"/>}</> : <dl className="aktau-facts"><div><dt>Назначение</dt><dd>{aktauKindLabels[selected.kind] || selected.kind}</dd></div><div><dt>Площадь контура</dt><dd>{number(Math.round(selected.area))} м²<small>Площадь застройки</small></dd></div><div><dt>Этажность</dt><dd>{selected.levels === null ? 'Не указана' : number(selected.levels)}</dd></div><div><dt>Высота</dt><dd>{selected.heightSource === 'assumed' ? 'Условная' : `${selected.heightSource === 'levels' ? '≈ ' : ''}${number(selected.height)} м`}<small>{heightLabels[selected.heightSource]}</small></dd></div></dl>}<button className="button secondary full" onClick={() => focus([selected.bounds[0] - 180, selected.bounds[1] - 180, selected.bounds[2] + 180, selected.bounds[3] + 180])}><Focus size={16}/>Приблизить здание</button><div className="aktau-passport-link"><h3>{passport ? 'Рабочий паспорт' : 'Ведение объекта'}</h3>{workspaceAction(selected.id)}</div><a className="aktau-source-link" href={selected.sourceUrl} target="_blank" rel="noreferrer">Картографические сведения<ExternalLink size={14}/></a></> : trainingInView ? trainingOverview : <>
            <div className="aktau-card-kicker"><span>Карта Актау</span></div>
            <h2>Выберите объект</h2>
            <p>Найдите дом по адресу или нажмите на здание на карте, чтобы открыть его паспорт.</p>
            <div className="aktau-neighborhoods"><h3>Микрорайоны</h3><select aria-label="Перейти к микрорайону Актау" value="" onChange={event => { const label = neighborhoods.find(item => item.id === event.target.value); if (label) choose({ type: 'place', item: label, search: '' }); }}><option value="">Выбрать микрорайон</option>{neighborhoods.map(label => <option key={label.id} value={label.id}>{label.name}</option>)}</select></div></>}
        </aside>
      </div>
      {onCityRouteChange && <CityOperationsPanel key={operationalScope} workspace={workspace} meta={meta} route={cityRoute} onRouteChange={onCityRouteChange} isContextCurrent={isContextCurrent || (() => true)} onOpenRecord={onOpenPassport} onOpenWork={onOpenWork} onOpenDocument={onOpenDocument} onRefreshWorkspace={onRefreshWorkspace} onMapItems={receiveWorkingItems} bbox={workingBbox} onFocus={object => {
        if (isContextCurrent?.() === false) return;
        const feature = syntheticByEntity.get(object.id);
        if (feature) revealSynthetic(feature);
        else if (dataset && object.coordinates && !object.geoSource?.startsWith('synthetic:')) {
          const source = sourceByEntity.get(object.id);
          if (source && buildingById.has(source)) onSelect(source);
          focus(localPosition(object.coordinates, dataset.manifest.origin));
        }
      }}/>}
      {view === 'district' && selected && houseDossier ? <section className="aktau-district-content">
        <div className="evidence-section-heading"><h2>Инфраструктура рядом с домом</h2>
          <button className="button secondary" onClick={() => openHouse(selected.id)}>Паспорт дома</button>
        </div>
        <p className="evidence-section-intro">Расстояния указаны по прямой от выбранного дома.</p>
        <PlaceCards places={houseDossier.places} sources={houseDossier.sources} origin={selected.coordinates} onSelect={showPlace}/>
      </section> : <div className="aktau-next-layer"><div><FileText size={26}/><div><h3>Документы города</h3><p>Генплан, коммунальные службы и тарифы.</p></div></div><button className="button secondary" onClick={() => onViewChange('sources')}>Открыть библиотеку</button></div>}
    </>}
    {mapView && sourcesOpen && <Modal title="Карта Актау" onClose={closeSources} wide><div className="aktau-source-dialog"><dl className="aktau-map-metadata"><div><dt>Территория</dt><dd>Актау</dd></div><div><dt>Выпуск геометрии</dt><dd>18.11.2026</dd></div>{cityPlaces && <div><dt>Справочник объектов</dt><dd>{date(cityPlaces.sourceTimestamp)}</dd></div>}<div><dt>Представление</dt><dd>Здания, дороги, территории. Объёмная геометрия без фасадных текстур и рельефа.</dd></div></dl>{stats ? <div className="aktau-source-grid"><div><small>Здания</small><strong>{number(stats.buildings)}</strong></div><div><small>Дорожные сегменты</small><strong>{number(stats.roads)}</strong></div><div><small>Высота указана</small><strong>{number(stats.height)}</strong></div><div><small>Расчёт по этажности / условная</small><strong>{number(stats.levels)} / {number(stats.assumed)}</strong></div></div> : <AktauAssetNotice {...assets.city} subject="карту города"/>}<h3>Навигация</h3><p>Нажмите на здание, чтобы открыть его паспорт. Поиск находит адрес, микрорайон или организацию. Кнопка «На карте» в паспорте возвращает к выбранному зданию.</p><details className="aktau-map-detail"><summary>Даты, охват и измерения</summary><p>{dataset?.manifest.scope}</p><p>18.11.2026 — дата выпуска геометрии. Даты отдельных объектов могут различаться. Площадь контура соответствует пятну застройки. Высота указана отдельно как полученная из данных, рассчитанная по этажности или условная.</p><p>{cityPlaces?.note}</p></details><div className="aktau-source-downloads"><a className="button primary" href="/data/aktau/aktau-city.glb" download><Download size={16}/>3D · GLB</a><a className="button secondary" href="/data/aktau/city.json" download><Download size={16}/>Геоданные · JSON</a><a className="button secondary" href="/data/aktau/manifest.json" download><Download size={16}/>Сведения о данных</a></div><button className="button secondary" onClick={() => { setSourcesOpen(false); onViewChange('sources'); }}>Документы города</button><p className="aktau-license-note">Overture Maps Foundation · © OpenStreetMap contributors · Microsoft · TomTom. Фотографии и документы: авторство указано у материала.</p></div></Modal>}
  </div>{editor}</>;
}
