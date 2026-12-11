import type { Entity, FieldDefinition, ObjectTypeDefinition, WorkspaceResponse, WorkspaceState } from './contracts.ts';
import type { WorkspaceSession } from './membership-contracts.ts';
import { ApiError } from './api-error.ts';
import { applyMutation } from './domain.ts';
import { requireOwner } from './workspace-policy.ts';
import { isAktauFeatureId, validateAktauSelection, type AktauPassportSelection } from './aktau-passport-catalog.ts';

export interface AktauPassportInput {
  featureId: string;
  expectedRevision: number;
}

export interface AktauPassportResponse extends WorkspaceResponse {
  passportId: string;
  existing: boolean;
}

export interface AktauPassportResult {
  state: WorkspaceState;
  passportId: string;
  existing: boolean;
}

export const AKTAU_CITY_KEY = 'kz-aktau';
export const AKTAU_BUILDING_TYPE = 'geo_building';

const field = (key: string, label: string, type: FieldDefinition['type'] = 'text', section: FieldDefinition['section'] = 'overview', unit?: string): FieldDefinition =>
  ({ key, label, type, section, ...(unit ? { unit } : {}) });

const cityFields: FieldDefinition[] = [
  field('geo_city_key', 'Идентификатор городской ветки'),
  field('geo_dataset_id', 'Географический набор'),
  field('geo_source_url', 'Ссылка на географический источник'),
  field('geo_data_timestamp', 'Дата выпуска географического набора'),
];

const buildingFields: FieldDefinition[] = [
  field('geo_source_id', 'Идентификатор контура в источнике'),
  field('geo_dataset_id', 'Географический набор'),
  field('geo_source_url', 'Ссылка на географический источник'),
  field('geo_data_timestamp', 'Дата выпуска географического набора'),
  field('geo_source_updated_at', 'Дата обновления исходной записи'),
  field('geo_kind', 'Назначение по карте'),
  field('geo_longitude', 'Долгота WGS84', 'number', 'technical', '°'),
  field('geo_latitude', 'Широта WGS84', 'number', 'technical', '°'),
  field('geo_footprint_area', 'Площадь контура на карте', 'number', 'technical', 'м²'),
  { ...field('geo_height_source', 'Способ определения высоты на карте', 'select', 'technical'), options: ['height', 'levels', 'assumed'] },
  field('geo_height', 'Высота по картографическому источнику', 'number', 'technical', 'м'),
  field('geo_levels', 'Этажность по картографическому источнику', 'number', 'technical'),
];

const commonBuildingFields: FieldDefinition[] = [
  field('year', 'Год постройки', 'number', 'technical'),
  field('commissioned', 'Ввод в эксплуатацию', 'date', 'technical'),
  field('floors', 'Этажность', 'number', 'technical'),
  field('area', 'Общая площадь', 'number', 'technical', 'м²'),
  field('construction', 'Конструктивная схема', 'text', 'technical'),
  field('walls', 'Материал стен', 'text', 'technical'),
  field('roof', 'Тип кровли', 'text', 'technical'),
  field('inspectionDate', 'Последний осмотр', 'date', 'condition'),
  field('condition', 'Состояние', 'text', 'condition'),
  field('defects', 'Замечания', 'text', 'condition'),
  field('facadeMaterial', 'Материал фасада', 'text', 'facade'),
  field('waterConnection', 'Водоснабжение', 'text', 'utilities'),
  field('heatConnection', 'Отопление', 'text', 'utilities'),
  field('electricCapacity', 'Выделенная мощность', 'number', 'utilities', 'кВт'),
  field('gasConnection', 'Газоснабжение', 'text', 'utilities'),
  field('responsibilityBoundary', 'Граница обслуживания', 'text', 'utilities'),
  field('ownerNote', 'Сведения о принадлежности'),
];

const geoBuildingDefinition: Omit<ObjectTypeDefinition, 'version' | 'builtIn'> = {
  id: AKTAU_BUILDING_TYPE, label: 'Здание', plural: 'Здания города', icon: 'Building2', color: '#3b82f6', fields: commonBuildingFields,
};
const passportSchemas = [['city', cityFields], [AKTAU_BUILDING_TYPE, [...commonBuildingFields, ...buildingFields]]] as const;

export function validateAktauPassportInput(value: unknown): AktauPassportInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    throw new ApiError(422, 'GEO_INPUT', 'Укажите идентификатор здания и ревизию пространства.');
  }
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some(key => !['featureId', 'expectedRevision'].includes(key))
    || !isAktauFeatureId(input.featureId) || !Number.isSafeInteger(input.expectedRevision)
    || (input.expectedRevision as number) < 0) {
    throw new ApiError(422, 'GEO_INPUT', 'Укажите только featureId и целую неотрицательную expectedRevision.');
  }
  return { featureId: input.featureId, expectedRevision: input.expectedRevision as number };
}

function compatible(actual: FieldDefinition, expected: FieldDefinition): boolean {
  return actual.type === expected.type && actual.section === expected.section
    && (actual.unit ?? '') === (expected.unit ?? '') && !actual.required
    && JSON.stringify(actual.options ?? []) === JSON.stringify(expected.options ?? []);
}

function checkGeoSchema(state: WorkspaceState): void {
  for (const [typeId, fields] of passportSchemas) {
    const type = state.types.find(item => item.id === typeId);
    if (!type) {
      if (typeId === AKTAU_BUILDING_TYPE) continue;
      throw new ApiError(422, 'GEO_SCHEMA', `Тип «${typeId}» отсутствует в пространстве.`);
    }
    if (typeId === AKTAU_BUILDING_TYPE && (type.label !== geoBuildingDefinition.label || type.plural !== geoBuildingDefinition.plural)) {
      throw new ApiError(422, 'GEO_SCHEMA', 'Тип geo_building должен обозначать нейтральное здание. Проверьте схему типа.');
    }
    for (const expected of fields) {
      const matches = type.fields.filter(item => item.key === expected.key);
      if (matches.length > 1 || matches.length === 1 && !compatible(matches[0], expected)) {
        throw new ApiError(422, 'GEO_SCHEMA', `Поле «${expected.key}» имеет несовместимую схему. Паспорт не создан.`);
      }
    }
    const missing = fields.filter(expected => !type.fields.some(item => item.key === expected.key));
    if (type.fields.length + missing.length > 80) throw new ApiError(422, 'GEO_SCHEMA', `В типе «${typeId}» недостаточно места для географических полей.`);
  }
}

function realCity(state: WorkspaceState): Entity | undefined {
  const cities = state.entities.filter(entity => entity.typeId === 'city' && entity.data.geo_city_key === AKTAU_CITY_KEY);
  if (cities.length > 1 || cities[0] && (cities[0].parentId !== null || cities[0].status === 'archived')) {
    throw new ApiError(409, 'GEO_CITY_CONFLICT', 'Городская ветка Актау неоднозначна или архивирована. Проверьте структуру пространства.');
  }
  return cities[0];
}

/** Pure preparation; the caller persists all schema/entity/audit changes in one CAS transaction. */
export function createAktauPassport(
  state: WorkspaceState,
  inputValue: unknown,
  selectionValue: AktauPassportSelection,
  session: WorkspaceSession,
  now = new Date().toISOString(),
): AktauPassportResult {
  requireOwner(session);
  const input = validateAktauPassportInput(inputValue);
  if (input.expectedRevision !== state.revision) throw new ApiError(409, 'CONFLICT', 'Данные пространства изменились. Обновите карту и повторите действие.');
  const selection = validateAktauSelection(selectionValue);
  const { feature } = selection;
  if (feature.id !== input.featureId) throw new ApiError(404, 'GEO_FEATURE_NOT_FOUND', 'Здание не найдено в географическом каталоге.');
  checkGeoSchema(state);
  let city = realCity(state);
  // GERS identifies the feature across releases; datasetId records the initial import's provenance.
  const matching = state.entities.filter(entity => entity.data.geo_source_id === feature.id);
  if (matching.length > 1 || matching[0] && (!['building', AKTAU_BUILDING_TYPE].includes(matching[0].typeId) || matching[0].parentId !== city?.id)) {
    throw new ApiError(409, 'GEO_PASSPORT_CONFLICT', 'Для этого контура уже есть неоднозначная связь с паспортом. Проверьте реестр.');
  }
  if (matching[0]) return { state, passportId: matching[0].id, existing: true };

  let next = state;
  if (!next.types.some(type => type.id === AKTAU_BUILDING_TYPE)) {
    next = applyMutation(next, { action: 'type.create', definition: geoBuildingDefinition }, session.actor, now);
  }
  for (const [typeId, fields] of passportSchemas) {
    for (const definition of fields) {
      if (!next.types.find(type => type.id === typeId)!.fields.some(item => item.key === definition.key)) {
        next = applyMutation(next, { action: 'type.field.add', typeId, field: definition }, session.actor, now);
      }
    }
  }
  if (!city) {
    next = applyMutation(next, { action: 'entity.create', entity: {
      typeId: 'city', name: 'Актау', parentId: null,
      description: 'Реальная городская ветка для эксплуатационных паспортов объектов Актау. Картографические сведения поступают из открытого географического слоя; эксплуатационные сведения требуют отдельного заполнения.',
      address: 'Актау, Мангистауская область, Казахстан', status: 'active', visibility: 'staff',
      source: `${selection.sourceTitle}: ${selection.sourceUrl}`.slice(0, 1_000),
      data: { geo_city_key: AKTAU_CITY_KEY, geo_dataset_id: selection.datasetId, geo_source_url: selection.sourceUrl, geo_data_timestamp: selection.dataTimestamp },
    } }, session.actor, now);
    city = next.entities.at(-1)!;
  }
  const name = (feature.name || feature.address || `Здание · ${feature.id}`).slice(0, 180);
  next = applyMutation(next, { action: 'entity.create', entity: {
    typeId: AKTAU_BUILDING_TYPE, name, parentId: city.id, address: (feature.address ?? '').slice(0, 350),
    description: 'Паспорт создан из реального картографического контура Актау. Площадь относится к контуру на карте. Сведения о владельце, состоянии, инженерных системах и финансах ещё не внесены. Условная или рассчитанная по этажности высота 3D вида не является техническим измерением.',
    status: 'attention', visibility: 'staff', source: `${selection.sourceTitle}: ${feature.sourceUrl}`.slice(0, 1_000),
    data: {
      geo_source_id: feature.id, geo_dataset_id: selection.datasetId, geo_source_url: feature.sourceUrl,
      geo_data_timestamp: selection.dataTimestamp, geo_source_updated_at: feature.sourceUpdatedAt,
      geo_kind: feature.kind, geo_longitude: feature.coordinates[0], geo_latitude: feature.coordinates[1],
      geo_footprint_area: feature.area, geo_height_source: feature.heightSource,
      geo_height: feature.heightSource === 'height' ? feature.height : null,
      geo_levels: feature.levels,
    },
  } }, session.actor, now);
  const passportId = next.entities.at(-1)!.id;
  next.revision = state.revision + 1;
  next.audit.push({
    id: `audit-${crypto.randomUUID()}`, entityId: passportId, action: 'geo.passport.create', actor: session.actor, at: now,
    description: 'Создан эксплуатационный паспорт из географического контура Актау. Технические и правовые сведения требуют проверки.',
    current: { featureId: feature.id, datasetId: selection.datasetId, sourceUrl: feature.sourceUrl, passportId },
  });
  return { state: next, passportId, existing: false };
}
