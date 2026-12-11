'use client';

import { useState } from 'react';
import { Download, ExternalLink, FileText, GraduationCap, HeartPulse, Info, Landmark, MapPin, ShieldCheck, ShoppingBag, Trees, Trophy, Truck } from 'lucide-react';
import { date, number } from './ui-helpers';
import HousePassportNavigator, { type HousePassportNavigatorProps } from './HousePassportNavigator';
import { displayDistance, distanceMetres, evidenceScopeLabels, evidenceStatusLabels, placeCategoryLabels, type AktauCityGuide, type EvidenceDocument, type EvidenceFact, type EvidencePlace, type EvidenceSource, type PlaceCategory } from '@/lib/aktau-evidence';

const placeIcons = { school: GraduationCap, health: HeartPulse, shop: ShoppingBag, sport: Trophy, transport: Truck, park: Trees, culture: Landmark };
export function PlaceIcon({ category, size = 20 }: { category: PlaceCategory; size?: number }) { const Icon = placeIcons[category] || MapPin; return <Icon size={size}/>; }

export function SourceLinks({ ids, sources }: { ids: string[]; sources: EvidenceSource[] }) {
  return <span className="evidence-source-links">{ids.map(id => {
    const source = sources.find(item => item.id === id);
    return source ? <a key={id} href={source.url} target="_blank" rel="noreferrer" title={source.title}>{source.publisher}<ExternalLink size={12}/></a> : null;
  })}</span>;
}

export function FactRows({ facts, sources }: { facts: EvidenceFact[]; sources: EvidenceSource[] }) {
  return <dl className="evidence-facts">{facts.map(fact => <div key={fact.id} className={'evidence-fact fact-' + fact.status}>
    <dt>{fact.label}<span className="evidence-scope">{evidenceScopeLabels[fact.scope]}</span></dt>
    <dd>
      <strong>{fact.value}</strong>
      {fact.status === 'conflict' && <div className="evidence-fact-footer"><span className="evidence-status"><Info size={13}/>{evidenceStatusLabels.conflict}</span></div>}
      <details className="aktau-map-detail evidence-detail"><summary>Сведения</summary>
        {fact.note && <p>{fact.note}</p>}
        <div className="evidence-fact-footer">
          {fact.status !== 'conflict' && <span className="evidence-status">{fact.status === 'official' ? <ShieldCheck size={13}/> : <Info size={13}/>} {evidenceStatusLabels[fact.status]}</span>}
          <SourceLinks ids={fact.sourceIds} sources={sources}/>
        </div>
      </details>
    </dd>
  </div>)}</dl>;
}

export function DocumentCards({ documents, sources }: { documents: EvidenceDocument[]; sources: EvidenceSource[] }) {
  return <div className="evidence-documents">{documents.map(document => <article className="evidence-document" key={document.id}>
    <div className="evidence-document-icon"><FileText size={23}/><span>{document.kind === 'page' ? 'WEB' : document.kind.toUpperCase()}</span></div>
    <div>
      <div className="evidence-document-meta"><span className="evidence-scope">{evidenceScopeLabels[document.scope]}</span>{document.documentDate && <span>{date(document.documentDate)}</span>}</div>
      <h3>{document.title}</h3>
      <div className="evidence-document-actions"><a href={document.url} target="_blank" rel="noreferrer"><ExternalLink size={15}/>Открыть документ</a>{document.localPath && <a href={document.localPath} download><Download size={15}/>Скачать</a>}</div>
      <details className="aktau-map-detail evidence-detail"><summary>Сведения</summary><p>{document.description}</p><SourceLinks ids={[document.sourceId]} sources={sources}/></details>
    </div>
  </article>)}</div>;
}

export function PlaceCards({ places, sources, origin, onSelect, compact = false }: { places: EvidencePlace[]; sources: EvidenceSource[]; origin: [number, number]; onSelect: (place: EvidencePlace) => void; compact?: boolean }) {
  const sorted = places.map(place => ({ place, distance: distanceMetres(origin, place.coordinates) })).sort((a, b) => a.distance - b.distance);
  return <div className={'evidence-places ' + (compact ? 'compact' : '')}>{sorted.map(({ place, distance }) => <article className={'evidence-place category-' + place.category} key={place.id}>
    <span className="evidence-place-icon"><PlaceIcon category={place.category}/></span><div><div className="evidence-place-top"><span>{placeCategoryLabels[place.category]}</span><b>{displayDistance(distance)}</b></div><h3>{place.name}</h3>{place.address && <p className="evidence-place-address">{place.address}</p>}{!compact && <><p>{place.description}</p><SourceLinks ids={place.sourceIds} sources={sources}/></>}<button onClick={() => onSelect(place)} className="evidence-map-link"><MapPin size={14}/>Показать на карте</button></div>
  </article>)}</div>;
}

function SourcesList({ sources }: { sources: EvidenceSource[] }) {
  const kindLabels = { official: 'Официальная публикация', registry: 'Реестр', map: 'Картография', secondary: 'Каталог / публикация', promotional: 'Заявление о проекте' };
  return <div className="evidence-sources-list">{sources.map(source => <article key={source.id}>
    <span>{kindLabels[source.kind]}</span>
    <h3><a href={source.url} target="_blank" rel="noreferrer">{source.title}<ExternalLink size={16}/></a></h3>
    <p>{source.publisher}</p>
    <details className="aktau-map-detail evidence-detail"><summary>Сведения</summary>
      {source.publishedAt && <p>Дата публикации: {date(source.publishedAt)}</p>}
      <p>Проверено: {date(source.checkedAt)}</p>
      {source.note && <p>{source.note}</p>}
    </details>
  </article>)}</div>;
}

export function CityEvidence({ guide }: { guide: AktauCityGuide }) {
  const [section, setSection] = useState<'documents' | 'services' | 'models' | 'sources'>('documents');
  return <section className="city-evidence">
    <div className="evidence-intro"><h2>Документы города</h2></div>
    <div className="evidence-tabs" aria-label="Разделы городских документов">{([{ id: 'documents', label: 'Документы' }, { id: 'services', label: 'Коммунальные службы' }, { id: 'models', label: 'Карты и 3D' }, { id: 'sources', label: 'Источники' }] as const).map(item => <button key={item.id} aria-pressed={section === item.id} className={section === item.id ? 'active' : ''} onClick={() => setSection(item.id)}>{item.label}</button>)}</div>
    {section === 'documents' && <>
      <DocumentCards documents={guide.documents} sources={guide.sources}/>
      <details className="aktau-map-detail evidence-detail"><summary>Сведения</summary><p>Генплан содержит перспективные решения. Наличие дороги или сети в плане не подтверждает её ввод в эксплуатацию. Условия обслуживания конкретного дома определяются его договором.</p></details>
    </>}
    {section === 'services' && <>
      <div className="evidence-providers">{guide.providers.map(provider => <article key={provider.id}>
        <span className="evidence-eyebrow">{provider.service}</span><h3>{provider.name}</h3><span className="evidence-scope">Город</span>
        <a href={provider.url} target="_blank" rel="noreferrer">Сайт организации<ExternalLink size={14}/></a>
        <details className="aktau-map-detail evidence-detail"><summary>Сведения</summary><p>{provider.description}</p><p>{provider.applicability}</p><SourceLinks ids={provider.sourceIds} sources={guide.sources}/></details>
      </article>)}</div>
      <FactRows facts={guide.facts.filter(f => f.section === 'services')} sources={guide.sources}/>
      <details className="aktau-map-detail evidence-detail"><summary>Сведения</summary><p>Подключение дома и применимый тариф определяются договором, категорией потребителя и периодом расчёта.</p></details>
    </>}
    {section === 'models' && <div className="evidence-models">
      <article><span className="evidence-scope">GLB</span><h3>Актау</h3><p>{number(17529)} контуров зданий · 18.11.2026</p>
        <a href="/data/aktau/aktau-city.glb" download><Download size={17}/>Скачать 3D · GLB</a>
        <details className="aktau-map-detail evidence-detail"><summary>Сведения</summary><p>Геометрия зданий, дорог и территорий без фасадных текстур и рельефа. Высота: указанная в данных, расчётная по этажности или условная.</p></details>
      </article>
      {guide.modelOptions.map(model => <article key={model.id}><h3>{model.title}</h3><a href={model.url} target="_blank" rel="noreferrer">Открыть<ExternalLink size={14}/></a>
        <details className="aktau-map-detail evidence-detail"><summary>Сведения</summary><p>{model.status.replace(/^Найден /, '')}</p><p>{model.description}</p><SourceLinks ids={model.sourceIds} sources={guide.sources}/></details>
      </article>)}
    </div>}
    {section === 'sources' && <><FactRows facts={guide.facts.filter(f => f.section !== 'services')} sources={guide.sources}/><SourcesList sources={guide.sources}/></>}
  </section>;
}

export function HouseDossier(props: HousePassportNavigatorProps) {
  return <HousePassportNavigator {...props}/>;
}
