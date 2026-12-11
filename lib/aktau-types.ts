import type { SyntheticBuildingKind, SyntheticRoof } from './caspian-map.ts';

/** Open cartography is kept separate from private operational passports. */
export type MapPoint = [number, number]; // local metres: X east, Z south
export type MapRing = MapPoint[];
export type MapPolygon = MapRing[]; // exterior ring followed by holes
export type MapBounds = [number, number, number, number]; // minX,minZ,maxX,maxZ
export type HeightSource = 'height' | 'levels' | 'assumed';

export interface AktauBuilding {
  /** Present only in a transient authorized synthetic overlay. */
  syntheticKind?: SyntheticBuildingKind;
  roof?: SyntheticRoof;
  entityId?: string;
  id: string;
  name: string | null;
  address: string | null;
  kind: string;
  polygons: MapPolygon[];
  center: MapPoint;
  coordinates: [number, number]; // longitude,latitude WGS84
  bounds: MapBounds;
  height: number;
  minHeight: number;
  heightSource: HeightSource;
  levels: number | null;
  area: number; // footprint area, not floor area
  sourceUrl: string;
  sourceUpdatedAt: string | null;
}
export interface AktauRoad {
  id: string;
  name: string | null;
  kind: string;
  paths: MapPoint[][];
}
export interface AktauArea {
  id: string;
  name: string | null;
  kind: 'water' | 'green' | 'industrial' | 'residential' | 'other';
  polygons: MapPolygon[];
}
export interface AktauLabel {
  id: string;
  name: string;
  kind: string;
  position: MapPoint;
}
export interface AktauSource {
  title: string;
  url: string;
  license: string;
  licenseUrl: string;
}
export interface AktauManifest {
  datasetId: string;
  title: string;
  fetchedAt: string;
  dataTimestamp: string | null;
  buildingsRelease?: string;
  layerDates?: Record<string, string>;
  origin: [number, number];
  geoBounds: [number, number, number, number]; // west,south,east,north
  scope: string;
  sources: AktauSource[];
  statistics: {
    buildings: number;
    roads: number;
    areas: number;
    height: number;
    levels: number;
    assumed: number;
  };
  heightRule: string;
  limitations: string[];
}
export interface AktauDataset {
  schemaVersion: 1;
  manifest: AktauManifest;
  bounds: MapBounds;
  initialBounds: MapBounds;
  boundary: MapPolygon[];
  buildings: AktauBuilding[];
  roads: AktauRoad[];
  areas: AktauArea[];
  labels: AktauLabel[];
}
export interface AktauLayers {
  buildings: boolean;
  roads: boolean;
  areas: boolean;
  boundary: boolean;
  labels: boolean;
}
export type AktauHeightMode = 'volume' | 'quality';
