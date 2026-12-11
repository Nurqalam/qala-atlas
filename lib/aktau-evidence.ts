import type { MapPoint } from './aktau-types.ts';

export type AktauView = 'city' | 'district' | 'house' | 'sources';
export type EvidenceScope = 'building' | 'complex' | 'district' | 'city';
export type EvidenceSection = 'identity' | 'technical' | 'services' | 'management' | 'environment' | 'timeline';
export type PlaceCategory = 'school' | 'health' | 'shop' | 'sport' | 'transport' | 'park' | 'culture';
export interface EvidenceSource {
  id: string; title: string; publisher: string; url: string;
  kind: 'official' | 'registry' | 'map' | 'secondary' | 'promotional';
  publishedAt?: string; checkedAt: string; note?: string;
}
export interface EvidenceFact {
  id: string; label: string; value: string; section: EvidenceSection; scope: EvidenceScope;
  status: 'official' | 'mapped' | 'reported' | 'conflict'; sourceIds: string[]; note?: string;
}
export interface EvidenceDocument {
  id: string; title: string; description: string; scope: EvidenceScope; sourceId: string;
  kind: 'pdf' | 'docx' | 'csv' | 'page'; url: string; localPath?: string; documentDate?: string; sha256?: string;
}
export interface EvidencePlace {
  id: string; name: string; category: PlaceCategory; address: string; coordinates: [number, number];
  sourceIds: string[]; description: string; featureId?: string;
}
export interface AktauDossier {
  schemaVersion: 1; id: string; title: string; address: string; district: string; featureId: string;
  complexFeatureIds: string[]; checkedAt: string; intro: string;
  photo?: { url: string; sourceId: string; caption: string };
  sources: EvidenceSource[]; facts: EvidenceFact[]; documents: EvidenceDocument[]; places: EvidencePlace[];
  gaps: Array<{ title: string; reason: string; requiredFrom: string }>;
}
export interface AktauCityGuide {
  schemaVersion: 1; checkedAt: string; sources: EvidenceSource[]; documents: EvidenceDocument[];
  providers: Array<{ id: string; name: string; service: string; description: string; url: string; sourceIds: string[]; applicability: string }>;
  modelOptions: Array<{ id: string; title: string; url: string; status: string; description: string; sourceIds: string[] }>;
  facts: EvidenceFact[];
}
export interface AktauPlaces {
  schemaVersion: 1; checkedAt: string; sourceTimestamp: string; sourceTitle: string; sourceUrl: string;
  license: string; licenseUrl: string; note: string;
  places: Array<EvidencePlace & { sourceUrl: string; position: MapPoint }>;
}

export const FEATURED_HOUSE_ID = 'overture:ae270f99-39ae-42e9-b53b-ce37373a00ac';
export const aktauDossierFeatures = {
  'green-plaza-8': FEATURED_HOUSE_ID,
  'renion-park-27': 'overture:6e991715-5385-473c-81a0-28e2c12579c7',
  'renion-house-43': 'overture:049a0806-7c15-4417-909e-855f2f57b8d6',
} as const;
export type AktauDossierId = keyof typeof aktauDossierFeatures;

export function isAktauDossierId(id: unknown): id is AktauDossierId {
  return typeof id === 'string' && Object.hasOwn(aktauDossierFeatures, id);
}

export function aktauDossierIdForFeature(featureId: string | null | undefined): AktauDossierId | undefined {
  return (Object.keys(aktauDossierFeatures) as AktauDossierId[]).find(id => aktauDossierFeatures[id] === featureId);
}

export const evidenceScopeLabels: Record<EvidenceScope, string> = {
  building: 'Дом', complex: 'Весь ЖК', district: 'Район', city: 'Город',
};
export const evidenceStatusLabels: Record<EvidenceFact['status'], string> = {
  official: 'Официальный источник', mapped: 'Картографические данные', reported: 'Сведения публикации', conflict: 'Источники расходятся',
};
export const placeCategoryLabels: Record<PlaceCategory, string> = {
  school: 'Образование', health: 'Медицина', shop: 'Магазины', sport: 'Спорт', transport: 'Транспорт', park: 'Парки и отдых', culture: 'Культура и город',
};

/** Distances are straight-line geodesic distances, never pedestrian routes. */
export function distanceMetres(a: [number, number], b: [number, number]): number {
  const rad = Math.PI / 180;
  const phi = (b[1] - a[1]) * rad, lambda = (b[0] - a[0]) * rad;
  const h = Math.sin(phi / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(lambda / 2) ** 2;
  return 6_371_008.8 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}
export function localPosition(coordinates: [number, number], origin: [number, number]): MapPoint {
  const rad = Math.PI / 180;
  return [(coordinates[0] - origin[0]) * rad * 6_378_137 * Math.cos(origin[1] * rad), -(coordinates[1] - origin[1]) * rad * 6_378_137];
}
export function displayDistance(metres: number): string {
  return metres >= 1_000 ? `${(metres / 1_000).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} км` : `${Math.max(10, Math.round(metres / 10) * 10)} м`;
}
export function safeEvidenceUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2_000) return false;
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password; } catch { return false; }
}

/** Public files are versioned, but a broken reference must not produce a falsely sourced fact. */
export function validateEvidenceReferences(bundle: Pick<AktauDossier, 'sources' | 'facts' | 'documents'> & { places?: EvidencePlace[] }): void {
  const ids = new Set<string>();
  for (const source of bundle.sources) {
    if (!source.id || ids.has(source.id) || !safeEvidenceUrl(source.url) || !source.checkedAt) throw new Error('Некорректный реестр источников.');
    ids.add(source.id);
  }
  for (const item of [...bundle.facts, ...(bundle.places || [])]) {
    if (!item.sourceIds.length || item.sourceIds.some(id => !ids.has(id))) throw new Error('Сведения не связаны с источником.');
  }
  for (const document of bundle.documents) {
    if (!ids.has(document.sourceId) || !safeEvidenceUrl(document.url)) throw new Error('Документ не связан с источником.');
    if (document.localPath && !/^\/data\/aktau\/evidence\/[a-z0-9][a-z0-9._-]*$/i.test(document.localPath)) throw new Error('Некорректный путь к документу.');
  }
}
