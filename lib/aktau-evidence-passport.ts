import { ApiError } from './api-error.ts';
import type { Entity, FieldDefinition, WorkspaceResponse, WorkspaceState } from './contracts.ts';
import { applyMutation } from './domain.ts';
import type { WorkspaceSession } from './membership-contracts.ts';
import { requireOwner } from './workspace-policy.ts';
import { AKTAU_BUILDING_TYPE, createAktauPassport } from './aktau-passports.ts';
import { isAktauFeatureId, type AktauAssetFetcher, type AktauPassportSelection } from './aktau-passport-catalog.ts';
import {
  aktauDossierFeatures, evidenceScopeLabels, evidenceStatusLabels, isAktauDossierId, safeEvidenceUrl,
  validateEvidenceReferences, type AktauDossier, type AktauDossierId, type EvidenceFact,
} from './aktau-evidence.ts';

export const AKTAU_DOSSIER_ID = 'green-plaza-8';
const dossierPath = (id: string) => `/data/aktau/${id}.json`;
export const AKTAU_DOSSIER_PATH = dossierPath(AKTAU_DOSSIER_ID);
const MAX_DOSSIER_BYTES = 256_000;
const MAX_NOTE = 4_000;

export interface AktauEvidencePassportInput { dossierId: AktauDossierId; expectedRevision: number }
export interface AktauEvidencePassportResult { state: WorkspaceState; passportId: string; existing: boolean; enriched: boolean }
export interface AktauEvidencePassportResponse extends WorkspaceResponse { passportId: string; existing: boolean; enriched: boolean }

const fields: FieldDefinition[] = [
  { key: 'public_dossier_id', label: 'Открытое досье', type: 'text', section: 'overview' },
  { key: 'public_dossier_checked_at', label: 'Дата проверки открытых источников', type: 'date', section: 'overview' },
  { key: 'public_identity_note', label: 'Дом: открытые сведения и источники', type: 'text', section: 'overview' },
  { key: 'public_technical_note', label: 'Технические сведения из публикаций', type: 'text', section: 'technical' },
  { key: 'public_services_note', label: 'Услуги: сведения из публикаций', type: 'text', section: 'utilities' },
  { key: 'public_management_note', label: 'Управление: сведения из публикаций', type: 'text', section: 'overview' },
  { key: 'public_environment_note', label: 'Двор и окружение: открытые сведения', type: 'text', section: 'facade' },
  { key: 'public_documents_note', label: 'Открытые документы и ссылки', type: 'text', section: 'documents' },
  { key: 'public_sources_note', label: 'Источники и история публикаций', type: 'text', section: 'history' },
];

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}
function keys(value: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(value).every(key => allowed.includes(key));
}
function text(value: unknown, maximum = 2_000): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maximum && !value.includes('\0');
}
function optionalText(value: unknown, maximum = 2_000): boolean { return value === undefined || text(value, maximum); }
function identifier(value: unknown): value is string { return text(value, 120) && /^[a-zA-Z0-9_-]+$/.test(value); }
function date(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value + 'T00:00:00.000Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}
function optionalDate(value: unknown): boolean { return value === undefined || date(value); }
function boundedList(value: unknown, max: number): value is unknown[] { return Array.isArray(value) && value.length <= max; }
function uniqueIds(value: unknown[]): boolean {
  const ids = value.map(item => record(item) ? item.id : null);
  return ids.every(identifier) && new Set(ids).size === ids.length;
}
const scopes = ['building', 'complex', 'district', 'city'];
const sections = ['identity', 'technical', 'services', 'management', 'environment', 'timeline'];
const localEvidencePath = /^\/data\/aktau\/evidence\/[a-z0-9][a-z0-9._-]*$/i;
function invalidDossier(): never {
  throw new ApiError(503, 'GEO_DOSSIER_INVALID', 'Открытое досье не прошло проверку источников. Паспорт не изменён.');
}

export function validateAktauEvidencePassportInput(value: unknown): AktauEvidencePassportInput {
  if (!record(value) || !keys(value, ['dossierId', 'expectedRevision']) || !isAktauDossierId(value.dossierId)
    || !Number.isSafeInteger(value.expectedRevision) || (value.expectedRevision as number) < 0) {
    throw new ApiError(422, 'GEO_DOSSIER_INPUT', 'Укажите ID открытого досье и целую неотрицательную expectedRevision.');
  }
  return { dossierId: value.dossierId, expectedRevision: value.expectedRevision as number };
}

/** Validate the versioned server asset before interpreting any of its facts. */
export function validateAktauDossier(value: unknown, expectedId?: AktauDossierId): AktauDossier {
  if (!record(value) || !keys(value, ['schemaVersion', 'id', 'title', 'address', 'district', 'featureId', 'complexFeatureIds', 'checkedAt', 'intro', 'photo', 'sources', 'facts', 'documents', 'places', 'gaps'])
    || value.schemaVersion !== 1 || !isAktauDossierId(value.id) || (expectedId && value.id !== expectedId)
    || !isAktauFeatureId(value.featureId) || value.featureId !== aktauDossierFeatures[value.id]
    || !text(value.title, 180) || !text(value.address, 350) || !text(value.district, 200) || !text(value.intro, 4_500) || !date(value.checkedAt)
    || !boundedList(value.complexFeatureIds, 50) || !value.complexFeatureIds.every(isAktauFeatureId)
    || new Set(value.complexFeatureIds).size !== value.complexFeatureIds.length || !value.complexFeatureIds.includes(value.featureId)
    || !boundedList(value.sources, 80) || !value.sources.length || !uniqueIds(value.sources)
    || !boundedList(value.facts, 100) || !value.facts.length || !uniqueIds(value.facts)
    || !boundedList(value.documents, 50) || !uniqueIds(value.documents)
    || !boundedList(value.places, 60) || !uniqueIds(value.places)
    || !boundedList(value.gaps, 30)) invalidDossier();
  for (const source of value.sources) {
    if (!record(source) || !keys(source, ['id', 'title', 'publisher', 'url', 'kind', 'publishedAt', 'checkedAt', 'note'])
      || !text(source.title, 500) || !text(source.publisher, 500) || !safeEvidenceUrl(source.url)
      || !['official', 'registry', 'map', 'secondary', 'promotional'].includes(source.kind as string)
      || !date(source.checkedAt) || !optionalDate(source.publishedAt) || !optionalText(source.note)) invalidDossier();
  }
  for (const fact of value.facts) {
    if (!record(fact) || !keys(fact, ['id', 'label', 'value', 'section', 'scope', 'status', 'sourceIds', 'note'])
      || !text(fact.label, 300) || !text(fact.value, 2_500) || !sections.includes(fact.section as string)
      || !scopes.includes(fact.scope as string) || !['official', 'mapped', 'reported', 'conflict'].includes(fact.status as string)
      || !boundedList(fact.sourceIds, 20) || !fact.sourceIds.length || !fact.sourceIds.every(identifier)
      || new Set(fact.sourceIds).size !== fact.sourceIds.length || !optionalText(fact.note)) invalidDossier();
  }
  for (const document of value.documents) {
    if (!record(document) || !keys(document, ['id', 'title', 'description', 'scope', 'sourceId', 'kind', 'url', 'localPath', 'documentDate', 'sha256'])
      || !text(document.title, 500) || !text(document.description) || !scopes.includes(document.scope as string)
      || !identifier(document.sourceId) || !['pdf', 'docx', 'csv', 'page'].includes(document.kind as string)
      || !safeEvidenceUrl(document.url) || !optionalDate(document.documentDate)
      || document.localPath !== undefined && (typeof document.localPath !== 'string' || !localEvidencePath.test(document.localPath))
      || document.sha256 !== undefined && (typeof document.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(document.sha256))) invalidDossier();
  }
  for (const place of value.places) {
    if (!record(place) || !keys(place, ['id', 'name', 'category', 'address', 'coordinates', 'sourceIds', 'description', 'featureId'])
      || !text(place.name, 300) || !text(place.address, 500) || !text(place.description)
      || !['school', 'health', 'shop', 'sport', 'transport', 'park', 'culture'].includes(place.category as string)
      || !boundedList(place.sourceIds, 20) || !place.sourceIds.length || !place.sourceIds.every(identifier)
      || !Array.isArray(place.coordinates) || place.coordinates.length !== 2
      || typeof place.coordinates[0] !== 'number' || !Number.isFinite(place.coordinates[0]) || Math.abs(place.coordinates[0]) > 180
      || typeof place.coordinates[1] !== 'number' || !Number.isFinite(place.coordinates[1]) || Math.abs(place.coordinates[1]) > 90
      || place.featureId !== undefined && !isAktauFeatureId(place.featureId)) invalidDossier();
  }
  for (const gap of value.gaps) {
    if (!record(gap) || !keys(gap, ['title', 'reason', 'requiredFrom']) || !text(gap.title, 500) || !text(gap.reason) || !text(gap.requiredFrom, 500)) invalidDossier();
  }
  if (value.photo !== undefined) {
    const photo = value.photo;
    if (!record(photo) || !keys(photo, ['url', 'sourceId', 'caption']) || !text(photo.url, 2_000)
      || !safeEvidenceUrl(photo.url) && !localEvidencePath.test(photo.url)
      || !identifier(photo.sourceId) || !value.sources.some(source => record(source) && source.id === photo.sourceId)
      || !text(photo.caption, 1_000)) invalidDossier();
  }
  const dossier = value as unknown as AktauDossier;
  try { validateEvidenceReferences(dossier); } catch { invalidDossier(); }
  return dossier;
}

export async function loadAktauDossier(assets: AktauAssetFetcher | undefined, id: AktauDossierId = AKTAU_DOSSIER_ID): Promise<AktauDossier> {
  if (!assets) throw new ApiError(503, 'GEO_DOSSIER_UNAVAILABLE', 'Открытое досье временно недоступно. Паспорт не изменён.');
  let response: Response;
  try { response = await assets.fetch(new Request('http://localhost' + dossierPath(id))); }
  catch { throw new ApiError(503, 'GEO_DOSSIER_UNAVAILABLE', 'Не удалось прочитать открытое досье. Повторите запрос.'); }
  if (!response.ok || !response.body || Number(response.headers.get('content-length') || '0') > MAX_DOSSIER_BYTES) invalidDossier();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > MAX_DOSSIER_BYTES) { await reader.cancel(); invalidDossier(); }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    invalidDossier();
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  let raw: unknown;
  try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { invalidDossier(); }
  return validateAktauDossier(raw, id);
}

/** Preserve whole cited entries. Never cut a URL or silently omit an overlong tail. */
function packNotes(entries: string[], path: string): string {
  if (!entries.length) return '';
  const footer = `Полное открытое досье: ${path}`;
  const kept: string[] = []; let omitted = 0;
  for (const entry of entries) {
    const candidate = [...kept, entry].join('\n\n');
    if (candidate.length + footer.length + 100 <= MAX_NOTE) kept.push(entry);
    else omitted += 1;
  }
  return [...kept, ...(omitted ? [`Ещё ${omitted} записей приведены в полном досье.`] : []), footer].join('\n\n');
}

function publicData(dossier: AktauDossier): Record<string, string> {
  const path = dossierPath(dossier.id);
  const sources = new Map(dossier.sources.map(source => [source.id, source]));
  const factLine = (fact: EvidenceFact) => [
    `${evidenceScopeLabels[fact.scope]} · ${evidenceStatusLabels[fact.status]}`,
    `${fact.label}: ${fact.value}`,
    ...(fact.note ? [fact.note] : []),
    ...fact.sourceIds.map(id => `${sources.get(id)!.publisher}: ${sources.get(id)!.url}`),
  ].join('\n');
  const section = (name: EvidenceFact['section'], prefix: string[] = []) => packNotes([...prefix, ...dossier.facts.filter(fact => fact.section === name).map(factLine)], path);
  return {
    public_dossier_id: dossier.id,
    public_dossier_checked_at: dossier.checkedAt,
    public_identity_note: section('identity', [dossier.intro]),
    public_technical_note: section('technical'),
    public_services_note: section('services'),
    public_management_note: section('management'),
    public_environment_note: section('environment'),
    public_documents_note: packNotes(dossier.documents.map(document => [
      `${evidenceScopeLabels[document.scope]} · ${document.title}`,
      document.description,
      ...(document.documentDate ? [`Дата документа: ${document.documentDate}`] : []),
      `Оригинал: ${document.url}`,
    ].join('\n')), path),
    public_sources_note: section('timeline', [
      `Открытые источники проверены ${dossier.checkedAt}. Сведения о доме, комплексе и районе имеют разную область применения. Публикации не заменяют технический паспорт, проверку состояния или текущие договоры.`,
      `В полном реестре досье: ${dossier.sources.length} источников. Даты публикации и проверки сохранены отдельно.`,
    ]),
  };
}

function compatible(actual: FieldDefinition, expected: FieldDefinition): boolean {
  return actual.type === expected.type && actual.section === expected.section && !actual.required
    && (actual.unit ?? '') === '' && (actual.options === undefined || actual.options.length === 0);
}

/** Prepares one CAS write. Public research never fills operational, financial or ownership fields. */
export function enrichAktauEvidencePassport(
  state: WorkspaceState, inputValue: unknown, dossierValue: unknown, selection: AktauPassportSelection,
  session: WorkspaceSession, now = new Date().toISOString(),
): AktauEvidencePassportResult {
  requireOwner(session);
  const input = validateAktauEvidencePassportInput(inputValue);
  if (input.expectedRevision !== state.revision) throw new ApiError(409, 'CONFLICT', 'Данные пространства изменились. Обновите страницу и повторите действие.');
  const dossier = validateAktauDossier(dossierValue, input.dossierId);
  if (selection.feature.id !== dossier.featureId) throw new ApiError(409, 'GEO_DOSSIER_FEATURE_MISMATCH', 'Досье не соответствует выбранному контуру. Паспорт не изменён.');
  const prepared = createAktauPassport(state, { featureId: dossier.featureId, expectedRevision: state.revision }, selection, session, now);
  let next = prepared.state;
  const old = next.entities.find(entity => entity.id === prepared.passportId)!;
  if (old.typeId !== AKTAU_BUILDING_TYPE || old.status === 'archived') {
    throw new ApiError(409, 'GEO_DOSSIER_PASSPORT_CONFLICT', 'Открытое досье можно добавить в активный географический паспорт здания. Проверьте тип и состояние паспорта.');
  }
  if (old.data.public_dossier_id && old.data.public_dossier_id !== dossier.id) {
    throw new ApiError(409, 'GEO_DOSSIER_PASSPORT_CONFLICT', 'Паспорт уже связан с другим открытым досье. Существующие сведения сохранены.');
  }
  const type = next.types.find(type => type.id === old.typeId)!;
  for (const expected of fields) {
    const matches = type.fields.filter(field => field.key === expected.key);
    if (matches.length > 1 || matches.length === 1 && !compatible(matches[0], expected)) {
      throw new ApiError(422, 'GEO_DOSSIER_SCHEMA', `Поле «${expected.key}» имеет несовместимую схему. Паспорт не изменён.`);
    }
  }
  const missing = fields.filter(field => !type.fields.some(existing => existing.key === field.key));
  if (type.fields.length + missing.length > 80) throw new ApiError(422, 'GEO_DOSSIER_SCHEMA', 'В типе здания недостаточно места для полей открытого досье.');
  const values = publicData(dossier);
  // Explicitly empty values also belong to the user; only absent properties are added.
  const data = Object.fromEntries(Object.entries(values).filter(([key, value]) => value && !Object.hasOwn(old.data, key)));
  if (prepared.existing && !missing.length && !Object.keys(data).length) {
    return { state, passportId: prepared.passportId, existing: true, enriched: false };
  }
  for (const definition of missing) next = applyMutation(next, { action: 'type.field.add', typeId: old.typeId, field: definition }, session.actor, now);
  const patch: Partial<Omit<Entity, 'id' | 'version' | 'updatedAt' | 'verified'>> = { data };
  if (!prepared.existing) {
    patch.name = dossier.title;
    patch.address = dossier.address;
    patch.description = `${dossier.intro}\n\nОткрытые сведения проверены ${dossier.checkedAt}. Их область действия и источники сохранены в отдельных справочных полях. Операционные сведения и финансы заполняются по документам дома.`;
  }
  const changes = Object.keys(data);
  if (changes.length || !prepared.existing) {
    next = applyMutation(next, { action: 'entity.update', id: old.id, version: old.version, patch }, session.actor, now);
    const updated = next.entities.find(entity => entity.id === old.id)!;
    // A metadata-only enrichment does not change an operator's existing verification flag.
    // New geographic passports retain false; the public facts carry their own evidence status.
    updated.verified = old.verified;
    const event = next.audit.at(-1)!;
    event.action = 'geo.dossier.enrich';
    event.description = 'Добавлены отсутствующие справочные сведения из открытого досье с областью применения и ссылками. Ручные сведения и финансы сохранены.';
    event.current = { dossierId: dossier.id, checkedAt: dossier.checkedAt, featureId: dossier.featureId, addedFields: changes, passport: updated };
  }
  next.revision = state.revision + 1;
  return { state: next, passportId: prepared.passportId, existing: prepared.existing, enriched: true };
}
