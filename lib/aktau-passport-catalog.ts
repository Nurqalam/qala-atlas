import { ApiError } from './api-error.ts';
import type { AktauBuilding } from './aktau-types.ts';

export type AktauPassportFeature = Pick<AktauBuilding,
  'id' | 'name' | 'address' | 'kind' | 'coordinates' | 'area' | 'height' |
  'heightSource' | 'levels' | 'sourceUrl' | 'sourceUpdatedAt'>;

export interface AktauPassportCatalogHeader {
  datasetId: string;
  sourceTitle: string;
  sourceUrl: string;
  dataTimestamp: string | null;
}

export interface AktauPassportSelection extends AktauPassportCatalogHeader {
  feature: AktauPassportFeature;
}

export interface AktauAssetFetcher {
  fetch(request: Request): Promise<Response>;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- Augment the platform's existing binding interface.
  namespace Cloudflare {
    interface Env {
      ASSETS?: Fetcher;
    }
  }
}

const MAX_SHARD_BYTES = 512_000;
const MAX_SHARD_FEATURES = 2_000;
const MAX_CACHED_SHARDS = 8;
type CatalogShard = AktauPassportCatalogHeader & { features: Map<string, AktauPassportFeature> };
const caches = new WeakMap<AktauAssetFetcher, Map<string, Promise<CatalogShard>>>();

export function isAktauFeatureId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_:./-]{0,159}$/.test(value);
}

/** Fixed local asset path: the client supplies an identifier, never a URL or a filename. */
export function aktauCatalogShard(featureId: string): string {
  if (!isAktauFeatureId(featureId)) throw new ApiError(422, 'GEO_INPUT', 'Некорректный идентификатор здания.');
  let hash = 2166136261;
  for (const byte of new TextEncoder().encode(featureId)) hash = Math.imul(hash ^ byte, 16777619);
  return ((hash >>> 0) % 64).toString(16).padStart(2, '0');
}

function invalidCatalog(): never {
  throw new ApiError(503, 'GEO_CATALOG_INVALID', 'Географический каталог временно недоступен. Паспорт не создан.');
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function text(value: unknown, maximum: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maximum && !value.includes('\0');
}

function optionalText(value: unknown, maximum: number): value is string | null {
  return value === null || text(value, maximum);
}

function sourceUrl(value: unknown): value is string {
  if (!text(value, 1_000)) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch { return false; }
}

function timestamp(value: unknown): value is string | null {
  return value === null || typeof value === 'string' && value.length <= 40
    && /^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value) && Number.isFinite(Date.parse(value));
}

function finite(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= minimum && value <= maximum;
}

function validateHeader(value: unknown): AktauPassportCatalogHeader {
  if (!record(value) || !text(value.datasetId, 160) || !text(value.sourceTitle, 200)
    || !sourceUrl(value.sourceUrl) || !timestamp(value.dataTimestamp)) invalidCatalog();
  return { datasetId: value.datasetId, sourceTitle: value.sourceTitle, sourceUrl: value.sourceUrl, dataTimestamp: value.dataTimestamp };
}

function validateFeature(value: unknown): AktauPassportFeature {
  if (!record(value) || !isAktauFeatureId(value.id) || !optionalText(value.name, 1_000)
    || !optionalText(value.address, 1_000) || !text(value.kind, 100)
    || !Array.isArray(value.coordinates) || value.coordinates.length !== 2
    || !finite(value.coordinates[0], -180, 180) || !finite(value.coordinates[1], -90, 90)
    || !finite(value.area, Number.MIN_VALUE, 1e10) || !finite(value.height, Number.MIN_VALUE, 2_000)
    || !['height', 'levels', 'assumed'].includes(value.heightSource as string)
    || !(value.levels === null || finite(value.levels, Number.MIN_VALUE, 1_000))
    || (value.heightSource === 'levels' && value.levels === null)
    || !sourceUrl(value.sourceUrl) || !timestamp(value.sourceUpdatedAt)) invalidCatalog();
  return {
    id: value.id, name: value.name, address: value.address, kind: value.kind,
    coordinates: [value.coordinates[0], value.coordinates[1]], area: value.area,
    height: value.height, heightSource: value.heightSource as AktauPassportFeature['heightSource'],
    levels: value.levels, sourceUrl: value.sourceUrl, sourceUpdatedAt: value.sourceUpdatedAt,
  };
}

export function validateAktauSelection(value: unknown): AktauPassportSelection {
  const header = validateHeader(value);
  if (!record(value)) invalidCatalog();
  return { ...header, feature: validateFeature(value.feature) };
}

async function readShard(assets: AktauAssetFetcher, shardId: string): Promise<CatalogShard> {
  // This is an ASSETS binding lookup, not a network request. The Vite dev binding
  // forwards through host validation, where localhost is allowed by default.
  const request = new Request(`http://localhost/data/aktau/passport-catalog/${shardId}.json`);
  let response: Response;
  try { response = await assets.fetch(request); }
  catch { throw new ApiError(503, 'GEO_CATALOG_UNAVAILABLE', 'Не удалось прочитать каталог зданий. Повторите запрос.'); }
  if (!response.ok || !response.body || Number(response.headers.get('content-length') || '0') > MAX_SHARD_BYTES) invalidCatalog();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_SHARD_BYTES) { await reader.cancel(); invalidCatalog(); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  let raw: unknown;
  try { raw = JSON.parse(new TextDecoder().decode(bytes)); } catch { invalidCatalog(); }
  const header = validateHeader(raw);
  if (!record(raw) || !Array.isArray(raw.buildings) || raw.buildings.length > MAX_SHARD_FEATURES) invalidCatalog();
  const features = new Map<string, AktauPassportFeature>();
  for (const row of raw.buildings) {
    const feature = validateFeature(row);
    if (features.has(feature.id) || aktauCatalogShard(feature.id) !== shardId) invalidCatalog();
    features.set(feature.id, feature);
  }
  return { ...header, features };
}

export async function loadAktauPassportFeature(assets: AktauAssetFetcher | undefined, featureId: string): Promise<AktauPassportSelection> {
  const shardId = aktauCatalogShard(featureId);
  if (!assets) throw new ApiError(503, 'GEO_CATALOG_UNAVAILABLE', 'Каталог зданий временно недоступен. Изменения не сохранены.');
  let cache = caches.get(assets);
  if (!cache) { cache = new Map(); caches.set(assets, cache); }
  let pending = cache.get(shardId);
  if (pending) { cache.delete(shardId); cache.set(shardId, pending); }
  else {
    pending = readShard(assets, shardId);
    cache.set(shardId, pending);
    while (cache.size > MAX_CACHED_SHARDS) cache.delete(cache.keys().next().value!);
    const current = pending;
    void pending.catch(() => { if (cache!.get(shardId) === current) cache!.delete(shardId); });
  }
  const shard = await pending;
  const feature = shard.features.get(featureId);
  if (!feature) throw new ApiError(404, 'GEO_FEATURE_NOT_FOUND', 'Здание не найдено в текущем географическом каталоге. Обновите карту.');
  return { datasetId: shard.datasetId, sourceTitle: shard.sourceTitle, sourceUrl: shard.sourceUrl, dataTimestamp: shard.dataTimestamp, feature };
}
