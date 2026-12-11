/* eslint-disable @next/next/no-img-element -- Standalone review uses embedded data URIs without an image server. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Building2, Download, FileText, Focus, Info, Layers, MapPin, Search, ShieldCheck, X } from 'lucide-react';
import { AktauScene } from '../components/AktauScene';
import { CityEvidence, HouseDossier, PlaceCards, PlaceIcon, SourceLinks } from '../components/AktauDossier';
import { aktauBuildingTitle, createAktauSearchIndex, searchAktau } from '../lib/aktau-search';
import { formatAktauRoute, normalizeHousePassportLocation, parseAktauRoute, type AktauRoute } from '../lib/house-passport-route';
import { FEATURED_HOUSE_ID, localPosition, placeCategoryLabels, type AktauCityGuide, type AktauDossier, type AktauPlaces, type AktauView, type EvidencePlace, type EvidenceSource, type PlaceCategory } from '../lib/aktau-evidence';
import type { AktauDataset, AktauLayers, MapBounds, MapPoint } from '../lib/aktau-types';
import './atlas.css';

interface OfflineData {
  city: AktauDataset; dossier: AktauDossier; guide: AktauCityGuide; places: AktauPlaces;
  downloads: Record<string, { uri: string; name: string }>;
}
const block = document.getElementById('atlas-offline-data');
if (!block?.textContent) throw new Error('В файл не включены данные Актау.');
const data = JSON.parse(block.textContent) as OfflineData;
const { city, dossier, guide } = data;
const featured = city.buildings.find(building => building.id === FEATURED_HOUSE_ID);
if (!featured) throw new Error('Здание Green Plaza отсутствует в геоданных.');
const featuredHouse = featured;
const byId = new Map(city.buildings.map(building => [building.id, building]));
const searchIndex = createAktauSearchIndex(city);
const curated = dossier.places.map(place => ({ ...place, position: localPosition(place.coordinates, city.manifest.origin) }));
const curatedFeatures = new Set(curated.map(place => place.featureId).filter(Boolean));
const places = [...curated, ...data.places.places.filter(place => !place.featureId || !curatedFeatures.has(place.featureId))];
const sourcePlaces = places.map(place => ({ ...place, sourceIds: place.sourceIds.includes('osm-places-snapshot') ? [place.id] : place.sourceIds }));
const sources: EvidenceSource[] = [...dossier.sources, ...data.places.places.map(place => ({ id: place.id, title: place.name, publisher: 'OpenStreetMap', url: place.sourceUrl, kind: 'map' as const, checkedAt: data.places.checkedAt }))];
const districtPoints = [...city.buildings.filter(building => /^17\s*(?:микрорайон|мкр)/iu.test(building.address || '')).map(building => building.center), ...curated.map(place => place.position)];
const districtBounds: MapBounds = [Math.min(...districtPoints.map(p => p[0])) - 250, Math.min(...districtPoints.map(p => p[1])) - 250, Math.max(...districtPoints.map(p => p[0])) + 250, Math.max(...districtPoints.map(p => p[1])) + 250];
const number = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 1 });
const nav: Array<{ id: AktauView; title: string; icon: typeof MapPin }> = [
  { id: 'city', title: 'Весь Актау', icon: MapPin }, { id: 'district', title: '17-й микрорайон', icon: Layers },
  { id: 'house', title: 'Green Plaza · дом 8', icon: Building2 }, { id: 'sources', title: 'Документы города', icon: FileText },
];

/** Adapt only static download anchors in this standalone document; no API interception. */
function resolveOfflineDownloads(root: HTMLElement) {
  const uriNames = new Map(Object.values(data.downloads).map(item => [item.uri, item.name]));
  const update = () => {
    for (const anchor of root.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      const href = anchor.getAttribute('href') || '', download = data.downloads[href];
      if (download) { anchor.setAttribute('href', download.uri); anchor.setAttribute('download', download.name); }
      else if (href === '/data/aktau/aktau-city.glb') { anchor.setAttribute('href', 'aktau-city.glb'); anchor.setAttribute('download', 'aktau-city.glb'); anchor.setAttribute('title', 'Отдельный GLB из комплекта должен лежать рядом с HTML'); }
      else if (href.startsWith('data:') && uriNames.has(href)) anchor.setAttribute('download', uriNames.get(href)!);
    }
  };
  const observer = new MutationObserver(update);
  observer.observe(root, { childList: true, subtree: true });
  update();
}

function OfflineAtlas() {
  const [route, setRoute] = useState<AktauRoute>(() => parseAktauRoute(window.location.hash) || { view: 'city', featureId: null, location: normalizeHousePassportLocation() });
  const routeRef = useRef(route);
  const view = route.view;
  const [mode, setMode] = useState<'2d' | '3d'>('3d');
  const selectedId = route.featureId;
  function setSelectedId(featureId: string | null) { const next = { ...routeRef.current, featureId }; routeRef.current = next; setRoute(next); }
  const [selectedPlaceId, setSelectedPlaceId] = useState<string | null>(null);
  const [category, setCategory] = useState<PlaceCategory | 'all'>('all');
  const [query, setQuery] = useState(''); const [searchOpen, setSearchOpen] = useState(false);
  const [quality, setQuality] = useState(false); const [estimated, setEstimated] = useState(true);
  const [layers, setLayers] = useState<AktauLayers>({ buildings: true, roads: true, areas: true, boundary: false, labels: true });
  const [focus, setFocus] = useState<{ nonce: number; target: MapPoint | MapBounds | null }>({ nonce: 0, target: city.initialBounds });
  const mainRef = useRef<HTMLElement>(null);
  const selected = selectedId ? byId.get(selectedId) : null;
  const selectedPlace = sourcePlaces.find(place => place.id === selectedPlaceId);
  const shownPlaces = useMemo(() => sourcePlaces.filter(place => category === 'all' || category === place.category), [category]);
  const matches = useMemo(() => searchAktau(searchIndex, query).slice(0, 10), [query]);
  const poiMatches = useMemo(() => query.trim() ? sourcePlaces.filter(place => `${place.name} ${place.address}`.toLocaleLowerCase('ru').includes(query.toLocaleLowerCase('ru'))).slice(0, 5) : [], [query]);
  const zoom = (target: MapPoint | MapBounds | null) => setFocus(current => ({ nonce: current.nonce + 1, target }));
  function writeRoute(next: AktauRoute) {
    const normalized = { ...next, location: normalizeHousePassportLocation(next.location) };
    routeRef.current = normalized; setRoute(normalized);
    const hash = formatAktauRoute(normalized);
    if (window.location.hash !== hash) window.history.pushState(window.history.state, '', hash);
  }
  useEffect(() => {
    const sync = () => {
      const next = parseAktauRoute(window.location.hash); if (!next) return;
      routeRef.current = next; setRoute(next); setQuery(''); setSearchOpen(false); setSelectedPlaceId(null);
      const target = byId.get(next.featureId || '');
      const bounds: MapBounds = target ? [target.bounds[0] - 260, target.bounds[1] - 260, target.bounds[2] + 260, target.bounds[3] + 260] : city.initialBounds;
      if (next.view === 'city' || next.view === 'district') setFocus(current => ({ nonce: current.nonce + 1, target: next.view === 'district' ? districtBounds : bounds }));
    };
    sync(); window.addEventListener('hashchange', sync); window.addEventListener('popstate', sync);
    return () => { window.removeEventListener('hashchange', sync); window.removeEventListener('popstate', sync); };
  }, []);
  function navigate(next: AktauView) {
    writeRoute({ view: next, featureId: next === 'district' || next === 'house' ? FEATURED_HOUSE_ID : null, location: normalizeHousePassportLocation() });
    setQuery(''); setSearchOpen(false); setSelectedPlaceId(null);
    if (next === 'city' || next === 'district') zoom(next === 'district' ? districtBounds : city.initialBounds);
    mainRef.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }
  function showHouse(featureId: string = selected?.id || FEATURED_HOUSE_ID) {
    const building = byId.get(featureId);
    if (!building) return;
    writeRoute({ view: 'city', featureId, location: normalizeHousePassportLocation() }); setSelectedPlaceId(null); setSearchOpen(false);
    zoom([building.bounds[0] - 260, building.bounds[1] - 260, building.bounds[2] + 260, building.bounds[3] + 260]);
    mainRef.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }
  function choosePlace(place: EvidencePlace) {
    const p = localPosition(place.coordinates, city.manifest.origin);
    const current = routeRef.current;
    writeRoute({ view: current.view === 'house' || current.view === 'sources' ? 'district' : current.view, featureId: place.featureId || null, location: normalizeHousePassportLocation() });
    setSelectedPlaceId(place.id); setCategory('all'); setQuery(''); setSearchOpen(false);
    zoom([p[0] - 260, p[1] - 260, p[0] + 260, p[1] + 260]);
    mainRef.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }
  const selectBuilding = (id: string) => { writeRoute({ view: 'house', featureId: id, location: normalizeHousePassportLocation() }); setSelectedPlaceId(null); setSearchOpen(false); setQuery(''); mainRef.current?.scrollIntoView({ block: 'start', behavior: 'instant' }); };
  const houseBuilding = selected || featuredHouse;
  const houseDossier = houseBuilding.id === FEATURED_HOUSE_ID ? dossier : null;
  return <div className="offline-atlas public-atlas">
    <header className="offline-header"><button className="offline-brand" onClick={() => navigate('city')}><Layers size={25}/><span>QALA<span>.</span> ATLAS<small>АКТАУ · МАНГИСТАУСКАЯ ОБЛАСТЬ</small></span></button><div><strong>Автономный просмотр</strong><span>Версия 0.8</span></div></header>
    <nav className="offline-nav" aria-label="Разделы атласа">{nav.map(item => <button key={item.id} className={view === item.id ? 'active' : ''} aria-pressed={view === item.id} onClick={() => navigate(item.id)}><item.icon size={19}/>{item.title}</button>)}</nav>
    <div className="offline-notice"><Info size={18}/><p>Просмотр карты, паспортов и документов. Ссылки на публикации открываются при подключении к интернету.</p></div>
    <main ref={mainRef} className="offline-content aktau-explorer aktau-v4 aktau-v6">
      {view === 'house' && selectedId && !selected ? <section className="aktau-loading panel"><h1>Здание не найдено</h1><p>Выберите дом на карте или найдите его по адресу.</p><button className="button primary" onClick={() => navigate('city')}>Карта Актау</button></section> : view === 'house' ? <HouseDossier key={houseBuilding.id} location={route.location} onLocationChange={location => writeRoute({ view: 'house', featureId: houseBuilding.id, location })} dossier={houseDossier} guide={guide} building={houseBuilding} onMap={() => showHouse(houseBuilding.id)} onPlace={choosePlace} action={<div className="offline-readonly"><ShieldCheck size={19}/><span>Редактирование доступно в рабочем кабинете.</span></div>}/> : view === 'sources' ? <CityEvidence guide={guide}/> : <>
        <header className="aktau-heading"><div><div className="aktau-kicker">АКТАУ · МАНГИСТАУСКАЯ ОБЛАСТЬ</div><h1>{view === 'district' ? '17-й микрорайон' : 'Актау'}</h1><p>{view === 'district' ? 'Green Plaza, школы, медицина, спорт и магазины.' : 'Нажмите на здание, чтобы открыть его паспорт.'}</p></div><button className="button primary" onClick={() => navigate('house')}><FileText size={18}/>Green Plaza · дом 8</button></header>
        <div className="aktau-city-stats"><span><Building2 size={19}/><strong>{number(city.buildings.length)}</strong>контуров зданий</span><span><MapPin size={19}/><strong>{number(sourcePlaces.length)}</strong>объектов инфраструктуры</span><span><FileText size={19}/><strong>{dossier.documents.length + guide.documents.length}</strong>документов и публикаций</span><a href="aktau-city.glb" download="aktau-city.glb" title="GLB должен лежать рядом с HTML в распакованном комплекте"><Download size={17}/>Скачать 3D · GLB</a></div>
        <div className="aktau-layout"><section className="aktau-map-panel" aria-label="Карта Актау">
          <div className="aktau-map-toolbar"><div className="aktau-search"><Search size={18}/><input aria-label="Поиск по карте Актау" placeholder="Дом, микрорайон, школа, магазин…" value={query} onFocus={() => setSearchOpen(true)} onChange={event => { setQuery(event.target.value); setSearchOpen(true); }}/>{query && <button className="icon-button" aria-label="Очистить поиск" onClick={() => setQuery('')}><X size={16}/></button>}{searchOpen && <div className="aktau-search-results"><div className="offline-search-heading"><strong>Объекты и адреса</strong><button className="icon-button" aria-label="Закрыть поиск" onClick={() => setSearchOpen(false)}><X size={16}/></button></div><button onClick={() => navigate('house')}><Building2 size={18}/><span><strong>Green Plaza · дом 8</strong><small>Разделы и документы дома</small></span></button>{poiMatches.map(place => <button key={place.id} onClick={() => choosePlace(place)}><PlaceIcon category={place.category} size={18}/><span><strong>{place.name}</strong><small>{place.address}</small></span></button>)}{matches.map(result => <button key={result.type + result.item.id} onClick={() => { setQuery(''); setSearchOpen(false); setSelectedPlaceId(null); if (result.type === 'building') { selectBuilding(result.item.id); zoom([result.item.bounds[0] - 180, result.item.bounds[1] - 180, result.item.bounds[2] + 180, result.item.bounds[3] + 180]); } else { setSelectedId(null); zoom(result.item.position); } }}><MapPin size={18}/><span><strong>{result.type === 'building' ? aktauBuildingTitle(result.item) : result.item.name}</strong><small>{result.type === 'building' ? result.item.address : 'Район / ориентир'}</small></span></button>)}</div>}</div><div className="segmented"><button aria-pressed={mode === '2d'} className={mode === '2d' ? 'active' : ''} onClick={() => setMode('2d')}>2D</button><button aria-pressed={mode === '3d'} className={mode === '3d' ? 'active' : ''} onClick={() => setMode('3d')}>3D</button></div></div>
          <div className="aktau-map-categories"><span>На карте</span><button className={category === 'all' ? 'active' : ''} onClick={() => setCategory('all')}>Все объекты</button>{(['school', 'health', 'shop', 'sport'] as const).map(key => <button key={key} className={category === key ? 'active' : ''} onClick={() => setCategory(category === key ? 'all' : key)}><PlaceIcon category={key} size={16}/>{placeCategoryLabels[key]}</button>)}</div>
          <AktauScene dataset={city} selectedId={selectedId} onSelect={selectBuilding} mode={mode} heightMode={quality ? 'quality' : 'volume'} layers={layers} showEstimatedHeight={estimated} focusNonce={focus.nonce} focusTarget={focus.target} featuredIds={dossier.complexFeatureIds} points={shownPlaces} onPointSelect={id => { const place = sourcePlaces.find(item => item.id === id); if (place) { setSelectedPlaceId(id); setSelectedId(place.featureId || null); } }}/>
          <div className="offline-map-options"><label><input type="checkbox" checked={quality} onChange={event => setQuality(event.target.checked)}/>Классификация высоты</label><label><input type="checkbox" checked={estimated} onChange={event => setEstimated(event.target.checked)}/>Условная высота</label><label><input type="checkbox" checked={layers.boundary} onChange={event => setLayers(current => ({ ...current, boundary: event.target.checked }))}/>Граница территории</label></div>
          <div className="aktau-map-bottom"><span>Данные карты · 18.11.2026</span><span className="aktau-attribution">Overture Maps Foundation · © OpenStreetMap contributors · Microsoft · TomTom · <a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noreferrer">ODbL</a></span></div>
        </section><aside className="aktau-card">{selectedPlace ? <><div className="aktau-card-kicker"><span>{placeCategoryLabels[selectedPlace.category]}</span><button className="icon-button" aria-label="Закрыть карточку объекта" onClick={() => { setSelectedId(null); setSelectedPlaceId(null); }}><X size={17}/></button></div><PlaceIcon category={selectedPlace.category} size={30}/><h2>{selectedPlace.name}</h2><p className="aktau-object-address">{selectedPlace.address}</p><p>{selectedPlace.description}</p><SourceLinks ids={selectedPlace.sourceIds} sources={sources}/><button className="button secondary full" onClick={() => choosePlace(selectedPlace)}><Focus size={17}/>Приблизить объект</button></> : selected && selected.id !== FEATURED_HOUSE_ID ? <><div className="aktau-card-kicker"><span>ВЫБРАННОЕ ЗДАНИЕ</span><button className="icon-button" aria-label="Закрыть карточку здания" onClick={() => setSelectedId(null)}><X size={17}/></button></div><h2>{aktauBuildingTitle(selected)}</h2><p>{selected.address || 'Адрес не указан'}</p><dl className="aktau-facts"><div><dt>Площадь контура</dt><dd>{number(selected.area)} м²<small>Площадь застройки</small></dd></div><div><dt>Этажность</dt><dd>{selected.levels ?? 'Не указано'}</dd></div><div><dt>Высота</dt><dd>{selected.heightSource === 'assumed' ? 'Условная' : `${number(selected.height)} м`}<small>{selected.heightSource === 'height' ? 'Указана в данных' : selected.heightSource === 'levels' ? 'Расчёт по этажности' : 'Условная'}</small></dd></div></dl><button className="button primary full" onClick={() => selectBuilding(selected.id)}><FileText size={17}/>Открыть паспорт дома</button><button className="button secondary full" onClick={() => zoom([selected.bounds[0] - 180, selected.bounds[1] - 180, selected.bounds[2] + 180, selected.bounds[3] + 180])}><Focus size={17}/>Приблизить здание</button><a className="aktau-source-link" href={selected.sourceUrl} target="_blank" rel="noreferrer">Картографические сведения</a></> : <><div className="aktau-card-kicker"><span>ПАСПОРТ ДОМА</span></div>{dossier.photo && <img className="aktau-card-photo" src={dossier.photo.url} alt={dossier.photo.caption}/>}<span className="aktau-photo-note">Двор ЖК · 2025</span><h2>Green Plaza<br/>17-й микрорайон, дом 8</h2><p>Конструкции, сети, услуги, счета и документы дома.</p><div className="aktau-featured-tags"><span>{dossier.facts.length} сведений</span><span>{dossier.documents.length} материалов</span><span>{dossier.places.length} объектов рядом</span></div><button className="button primary full" onClick={() => navigate('house')}><FileText size={17}/>Открыть паспорт дома</button><button className="button secondary full" onClick={() => showHouse(FEATURED_HOUSE_ID)}><MapPin size={17}/>Показать дом в 3D</button></>}<button className="offline-back-house" onClick={() => navigate('house')}>Green Plaza · дом 8</button></aside></div>
        {view === 'district' && <section className="aktau-district-content"><div className="evidence-section-heading"><h2>Повседневная инфраструктура</h2><span>Адреса и режим работы</span></div><PlaceCards places={dossier.places} sources={dossier.sources} origin={featuredHouse.coordinates} onSelect={choosePlace}/></section>}
        <details className="aktau-map-detail offline-model-note"><summary>Сведения о карте</summary><p>Выпуск геометрии: 18.11.2026. Высота зданий: указанная в данных, расчётная по этажности или условная. Объёмная геометрия без фасадных текстур и рельефа. GLB открывается из файла рядом с HTML.</p></details>
      </>}
    </main><footer className="offline-footer">QALA Atlas · Актау · Автономный просмотр 0.8 · 27 ноября 2026 года</footer>
  </div>;
}

const root = document.getElementById('root');
if (!root) throw new Error('Нет контейнера приложения.');
resolveOfflineDownloads(root);
createRoot(root).render(<OfflineAtlas/>);
