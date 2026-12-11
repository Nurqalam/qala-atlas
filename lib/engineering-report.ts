import { projectSyntheticMap, syntheticLineLength, syntheticKindLabels, syntheticLayerStyle, type SyntheticMapFeature } from './caspian-map.ts';
import type { Entity, SectionKey, WorkspaceMeta, WorkspaceState } from './contracts.ts';
import { getAktauCalendarDate, getHouseAttentionDeadlineFields } from './house-attention.ts';
import { getHouseNetworkValidity } from './house-network.ts';
import { getHousePassportResource } from './house-passport-navigation.ts';
import { isReportDate, reportCalendarDate, validateReportPeriod } from './organization-report.ts';
import { collectExportEntityIds, documentDownloadUrl, encodeCsv, RecordExportError, validateRecordId } from './record-export.ts';
import { formatRecordRoute } from './record-tree.ts';
import { reportDatasetKind, reportDatasetLabels, type ReportDatasetKind } from './report-dataset.ts';

const realtyTypes = new Set(['building', 'geo_building', 'facility']);
const areaTypes = new Set(['city', 'geo_city', 'district', 'geo_district', 'block', 'geo_block', 'hop_property_scope', 'courtyard']);
const engineeringTypes = new Set(['network', 'hop_network_asset', 'equipment', 'meter', 'lift']);
const associationTypes = new Set(['supplies', 'measures', 'located']);

type ObjectKind = SyntheticMapFeature['kind'] | 'facility';
type ObjectRowKind = ObjectKind | 'property_record';
type Resource = NonNullable<ReturnType<typeof getHousePassportResource>> | 'stormwater' | 'unknown';
type ReportAccess = Pick<EngineeringReportOptions, 'permissions' | 'isOwner'>;
type EngineeringSection = 'objects' | 'attention' | 'defects' | 'works' | 'inspections' | 'documents' | 'readings';

export interface EngineeringReportOptions {
  rootIds?: string[];
  workspaceId: string;
  membershipId?: string | null;
  from: string;
  to: string;
  generatedAt?: string;
  permissions?: WorkspaceMeta['permissions'];
  isOwner?: boolean;
  trainingReportRecordIds?: readonly string[];
  /** Server projection from the same policy even when relation labels are restricted. */
  projectedFeatures?: readonly SyntheticMapFeature[];
}

export interface EngineeringReportRow {
  id: string;
  entityId: string;
  title: string;
  section: EngineeringSection;
  route: string;
  openId?: string;
  date?: string;
  detail?: string;
  originalUrl?: string;
  value?: number;
  unit?: string;
  objectKind?: ObjectRowKind;
  resource?: Resource;
  mapped?: boolean;
  area?: number;
  height?: number;
  levels?: number;
  floorArea?: number;
}

interface EngineeringReportGroup {
  kind: ReportDatasetKind;
  label: string;
  counts: {
    house: number; shop: number; office: number; utility: number; facility: number;
    plot: number; territory: number; path: number; network: number; node: number;
    equipment: number; meter: number; lift: number;
    attention: number; defects: number; openWorks: number; overdueWorks: number;
    overdueInspections: number; documents: number; readings: number;
  };
  resources: Array<{
    key: Resource; label: string; mappedTracks: number; tracksWithoutPath: number; nodes: number;
    meters: number; lengthM: number | null;
  }>;
  records: EngineeringReportRow[];
}

export interface EngineeringReport {
  format: 'qala-atlas-engineering-report';
  formatVersion: 1;
  workspaceId: string;
  workspaceRevision: number;
  generatedAt: string;
  asOf: string;
  period: { from: string; to: string; timeZone: 'Asia/Aqtau' };
  roots: Array<{ id: string; name: string; kind: ReportDatasetKind; route: string }>;
  groups: EngineeringReportGroup[];
  notes: string[];
}

export function engineeringObjectKindLabel(kind: ObjectRowKind): string {
  if (kind === 'facility') return 'Отдельное здание или сооружение';
  if (kind === 'property_record') return 'Документальная карточка участка';
  return syntheticKindLabels[kind];
}

const mayRead = (access: ReportAccess, id: string, section: SectionKey) =>
  access.isOwner === true || access.permissions?.[id]?.read.includes(section) === true;

export function engineeringReportRootChoices(state: Pick<WorkspaceState, 'entities'>, access: ReportAccess): Entity[] {
  return state.entities.filter(entity => mayRead(access, entity.id, 'overview')
    && (realtyTypes.has(entity.typeId) || areaTypes.has(entity.typeId) || engineeringTypes.has(entity.typeId)));
}

function mainRoots(entities: Entity[], candidates: Entity[]): Entity[] {
  const eligible = new Set(candidates.map(entity => entity.id));
  const byId = new Map(entities.map(entity => [entity.id, entity]));
  return candidates.filter(entity => {
    const visited = new Set([entity.id]);
    let id = entity.parentId;
    while (id && !visited.has(id)) {
      if (eligible.has(id)) return false;
      visited.add(id);
      id = byId.get(id)?.parentId || null;
    }
    return true;
  });
}

function objectKind(entity: Entity, feature?: SyntheticMapFeature, landIdentifier?: string): ObjectKind | undefined {
  if (feature) return feature.kind;
  if (entity.typeId === 'building' || entity.typeId === 'geo_building') return 'house';
  if (landIdentifier) return 'plot';
  if (entity.typeId === 'hop_network_asset') return 'equipment';
  if (engineeringTypes.has(entity.typeId) || entity.typeId === 'facility') return entity.typeId as ObjectKind;
}

function resourceFor(entity: Entity, state: WorkspaceState, feature?: SyntheticMapFeature): Resource {
  if (feature && 'elevation' in feature) return feature.subtype === 'stormwater' ? 'stormwater' : feature.resource || 'unknown';
  return getHousePassportResource(entity, state) || 'unknown';
}

function newGroup(kind: ReportDatasetKind): EngineeringReportGroup {
  return { kind, label: reportDatasetLabels[kind], counts: {
    house: 0, shop: 0, office: 0, utility: 0, facility: 0, plot: 0, territory: 0, path: 0, network: 0, node: 0,
    equipment: 0, meter: 0, lift: 0, attention: 0, defects: 0, openWorks: 0, overdueWorks: 0, overdueInspections: 0,
    documents: 0, readings: 0,
  }, resources: [], records: [] };
}

/** Report exclusively from the authorized workspace, with a second section check for each projected value. */
export function buildEngineeringReport(state: WorkspaceState, options: EngineeringReportOptions): EngineeringReport {
  validateReportPeriod(options.from, options.to);
  const requested = options.rootIds || [];
  if (requested.length > 100) throw new RecordExportError('Выберите не более 100 объектов в одном отчёте.');
  const candidates = engineeringReportRootChoices(state, options);
  const byCandidate = new Map(candidates.map(entity => [entity.id, entity]));
  const roots = requested.length ? [...new Set(requested)].map(id => {
    validateRecordId(id);
    const candidate = byCandidate.get(id);
    if (!candidate) throw new RecordExportError('Объект отчёта не найден.', 'NOT_FOUND');
    return candidate;
  }) : mainRoots(state.entities, candidates);
  const generatedAt = options.generatedAt || new Date().toISOString();
  const asOf = [getAktauCalendarDate(generatedAt), options.to].sort()[0];
  const route = (id: string) => formatRecordRoute(id, options.workspaceId, options.membershipId);
  const byId = new Map(state.entities.map(entity => [entity.id, entity]));
  const trainingIds = new Set(options.trainingReportRecordIds);
  const datasetFor = (entity: Entity) => trainingIds.has(entity.id) ? 'training' : reportDatasetKind(entity);
  const definitions = new Map(state.types.map(type => [type.id, type]));
  const readable = (id: string, section: SectionKey) => mayRead(options, id, section);
  const mapped = new Map((options.projectedFeatures || projectSyntheticMap(state, readable).features).map(feature => [feature.entityId, feature]));
  const owned = new Set(roots.flatMap(root => [...collectExportEntityIds(state, root.id)]));
  const included = new Set(owned);
  const groups = new Map<ReportDatasetKind, EngineeringReportGroup>();
  const resourceMetrics = new Map<ReportDatasetKind, Map<Resource, EngineeringReportGroup['resources'][number]>>();
  function groupFor(entity: Entity) {
    const kind = datasetFor(entity);
    let group = groups.get(kind);
    if (!group) {
      group = newGroup(kind);
      groups.set(kind, group);
      resourceMetrics.set(kind, new Map());
    }
    return group;
  }

  // Keep an explicit one-hop boundary. Only a shared trunk/point can enter
  // from outside the selected subtrees. A neighbouring building and its branch
  // stay outside the report even if both buildings share another record.
  for (const relation of state.relations) {
    if (!associationTypes.has(relation.type) || !['current', 'undated'].includes(getHouseNetworkValidity(relation, asOf))) continue;
    if (!readable(relation.fromId, 'relations') || !readable(relation.toId, 'relations')) continue;
    const fromOwned = owned.has(relation.fromId), toOwned = owned.has(relation.toId);
    if (fromOwned === toOwned) continue;
    const id = fromOwned ? relation.toId : relation.fromId;
    const outside = mapped.get(id);
    const anchor = byId.get(fromOwned ? relation.fromId : relation.toId);
    const candidate = byId.get(id);
    if (!outside || !anchor || !candidate || datasetFor(anchor) !== datasetFor(candidate)) continue;
    if (outside.kind !== 'network' && outside.kind !== 'node') continue;
    let parent = candidate.parentId ? byId.get(candidate.parentId) : undefined;
    const visited = new Set<string>([candidate.id]);
    while (parent && !visited.has(parent.id) && !realtyTypes.has(parent.typeId)) {
      visited.add(parent.id);
      parent = parent.parentId ? byId.get(parent.parentId) : undefined;
    }
    if (!parent || owned.has(parent.id) || mapped.get(parent.id)?.kind === 'utility') included.add(id);
  }

  function enter(entity: Entity, section: EngineeringSection, id: string, title: string, fields: Partial<EngineeringReportRow> = {}) {
    groupFor(entity).records.push({ id, entityId: entity.id, title, section, route: route(id), ...fields });
  }
  function coveredEntity(id: string, section: SectionKey, includeShared = false) {
    return (includeShared ? included : owned).has(id) && readable(id, section) ? byId.get(id) : undefined;
  }
  function countResource(entity: Entity, resource: Resource, kind: 'network' | 'node' | 'meter', length: number | null) {
    const metrics = resourceMetrics.get(datasetFor(entity))!;
    let item = metrics.get(resource);
    if (!item) {
      item = { key: resource, label: resource === 'unknown' ? 'Ресурс не указан' : syntheticLayerStyle[resource].name,
        mappedTracks: 0, tracksWithoutPath: 0, nodes: 0, meters: 0, lengthM: null };
      metrics.set(resource, item);
    }
    if (kind === 'network' && length === null) item.tracksWithoutPath++;
    if (kind === 'network' && length !== null) {
      item.mappedTracks++;
      item.lengthM = (item.lengthM || 0) + length;
    }
    if (kind === 'node') item.nodes++;
    if (kind === 'meter') item.meters++;
  }

  const identifierField = definitions.get('hop_property_scope')?.fields.find(field => field.key === 'landIdentifier' && field.type === 'text');
  const records = [...included].sort().flatMap(id => {
    const entity = coveredEntity(id, 'overview', true);
    if (!entity || entity.status === 'archived') return [];
    const feature = mapped.get(id);
    const landIdentifier = entity.typeId === 'hop_property_scope' && identifierField && readable(id, identifierField.section)
      && typeof entity.data.landIdentifier === 'string' ? entity.data.landIdentifier.trim() : undefined;
    const kind = objectKind(entity, feature, landIdentifier);
    const parcelKey = kind === 'plot' && landIdentifier ? datasetFor(entity) + ':' + landIdentifier : undefined;
    return [{ entity, feature, kind, parcelKey }];
  });
  // One registered parcel can have several readable records. Prefer the mapped
  // representative when present. An unmapped record carries the count otherwise.
  const parcelRepresentatives = new Map<string, typeof records[number]>();
  for (const record of records) {
    if (!record.parcelKey) continue;
    const current = parcelRepresentatives.get(record.parcelKey);
    if (!current || record.feature && !current.feature) parcelRepresentatives.set(record.parcelKey, record);
  }

  const obligations = new Map<string, { entity: Entity; record: Entity; date: string; label: string }>();
  for (const { entity, feature, kind, parcelKey } of records) {
    const id = entity.id;
    const group = groupFor(entity);
    if (kind && (realtyTypes.has(entity.typeId) || areaTypes.has(entity.typeId) || readable(id, 'technical'))) {
      const alternateParcel = parcelKey !== undefined && parcelRepresentatives.get(parcelKey)?.entity.id !== id;
      if (!alternateParcel) group.counts[kind]++;
      const length = feature?.kind === 'network' && 'path' in feature ? syntheticLineLength(feature.path) : null;
      const resource = ['network', 'node', 'meter'].includes(kind) ? resourceFor(entity, state, feature) : undefined;
      if (resource && (kind === 'network' || kind === 'node' || kind === 'meter')) countResource(entity, resource, kind, length);
      enter(entity, 'objects', id, entity.name, { objectKind: alternateParcel ? 'property_record' : kind, mapped: Boolean(feature), ...(resource ? { resource } : {}),
        ...(length !== null ? { value: length, unit: 'м' } : {}),
        ...(feature?.area ? { area: feature.area } : {}),
        ...(feature?.height ? { height: feature.height } : {}),
        ...(feature?.levels != null ? { levels: feature.levels } : {}),
        ...(feature?.floorArea ? { floorArea: feature.floorArea } : {}),
      });
    }
    if (entity.status === 'attention' && readable(id, 'condition')) {
      group.counts.attention++;
      enter(entity, 'attention', id, entity.name, { detail: 'Требует внимания' });
    }
    if (entity.typeId === 'hop_defect' && (readable(id, 'condition') || readable(id, 'works'))) {
      group.counts.defects++;
      const date = reportCalendarDate(entity.data.reportedAt);
      const status = typeof entity.data.caseStatus === 'string' ? entity.data.caseStatus : '';
      enter(entity, 'defects', id, entity.name, { ...(date ? { date } : {}), ...(status ? { detail: status } : {}) });
    }

    const inspectionFields = getHouseAttentionDeadlineFields(entity.typeId)
      .filter(field => field.category === 'inspection' || field.category === 'verification' || field.category === 'safety');
    if (entity.typeId === 'hop_facility_asset' || engineeringTypes.has(entity.typeId) && !inspectionFields.length) {
      inspectionFields.push({ key: 'nextInspection', category: 'inspection', label: 'Следующий осмотр' });
    }
    const reference = entity.typeId === 'hop_meter_point' ? entity.data.meterReference :
      entity.typeId === 'hop_lift_asset' ? entity.data.liftReference || entity.parentId : null;
    const physicalType = entity.typeId === 'hop_meter_point' ? 'meter' : 'lift';
    const physical = typeof reference === 'string' ? coveredEntity(reference, 'overview', true) : undefined;
    const subject = physical?.typeId === physicalType && datasetFor(physical) === group.kind ? physical : entity;
    for (const field of inspectionFields) {
      const definition = definitions.get(entity.typeId)?.fields.find(item => item.key === field.key);
      const date = entity.data[field.key];
      if (!definition || definition.type !== 'date' || !readable(id, definition.section) || !isReportDate(date)) continue;
      const key = subject.id + ':' + field.category;
      const previous = obligations.get(key);
      if (!previous || id === subject.id || previous.record.id !== subject.id && date < previous.date) {
        obligations.set(key, { entity: subject, record: entity, date, label: field.label });
      }
    }
  }
  for (const { entity, record, date, label } of obligations.values()) {
    if (date >= asOf) continue;
    groupFor(entity).counts.overdueInspections++;
    enter(entity, 'inspections', record.id, entity.name, { date, detail: label });
  }
  for (const work of state.works) {
    const entity = coveredEntity(work.entityId, 'works');
    if (!entity) continue;
    const group = groupFor(entity);
    const completed = work.status === 'completed';
    if (!completed) group.counts.openWorks++;
    if (!completed && isReportDate(work.dueDate) && work.dueDate < asOf) group.counts.overdueWorks++;
    const inPeriod = [reportCalendarDate(work.dueDate), reportCalendarDate(work.acceptedAt)]
      .some(date => date !== null && date >= options.from && date <= options.to);
    if (!completed || inPeriod) enter(entity, 'works', work.id, work.title, { date: work.dueDate, detail: { planned:'Запланировано',in_progress:'В работе',acceptance:'На приёмке',completed:'Принято' }[work.status] });
  }
  for (const document of state.documents) {
    const entity = coveredEntity(document.entityId, 'documents');
    const date = reportCalendarDate(document.uploadedAt);
    if (!entity || !date || date < options.from || date > options.to) continue;
    groupFor(entity).counts.documents++;
    enter(entity, 'documents', document.id, document.title, { date, detail: document.category, originalUrl: documentDownloadUrl(document.id, options.workspaceId, options.membershipId) });
  }
  for (const reading of state.readings || []) {
    const entity = coveredEntity(reading.entityId, 'utilities');
    const meter = coveredEntity(reading.meterId, 'utilities');
    if (!entity || !meter || datasetFor(entity) !== datasetFor(meter)
      || reading.voidedAt || !isReportDate(reading.date) || reading.date < options.from || reading.date > options.to) continue;
    groupFor(entity).counts.readings++;
    const unitField = definitions.get(meter.typeId)?.fields.find(field => field.key === 'unit');
    const unit = unitField && readable(meter.id, unitField.section) && typeof meter.data.unit === 'string' ? meter.data.unit : '';
    enter(entity, 'readings', reading.id, meter.name, { openId: meter.id, route: route(meter.id), date: reading.date, value: reading.value, unit });
  }
  const finalGroups = [...groups.values()].sort((a,b) => a.kind.localeCompare(b.kind));
  for (const group of finalGroups) {
    group.resources = [...resourceMetrics.get(group.kind)!.values()].sort((a,b) => a.key.localeCompare(b.key));
    group.records.sort((a,b) => a.section.localeCompare(b.section) || a.id.localeCompare(b.id));
  }
  return {
    format: 'qala-atlas-engineering-report', formatVersion: 1, workspaceId: options.workspaceId,
    workspaceRevision: state.revision, generatedAt, asOf, period: { from: options.from, to: options.to, timeZone: 'Asia/Aqtau' },
    roots: roots.map(entity => ({ id: entity.id, name: entity.name, kind: datasetFor(entity), route: route(entity.id) })),
    groups: finalGroups,
    notes: [
      'Состав и состояние показаны по текущим доступным записям. Просрочка считается до указанной контрольной даты.',
      'Документы и показания отобраны за выбранный период. Закрытые работы показаны за период, открытые — в текущем состоянии.',
      'Участок с одним идентификатором учитывается один раз в пределах набора данных. Доступные документальные карточки перечислены отдельно.',
      'Длины вычислены по линиям схемы в метрах. Объект без линии не прибавляет длину. Учебные размеры условны.',
    ],
  };
}

export function engineeringReportCsv(report: EngineeringReport): string {
  const rows: unknown[][] = [['workspace_id', 'generated_at', 'as_of', 'period_from', 'period_to', 'dataset', 'dataset_label', 'section', 'record_id', 'entity_id', 'title', 'metric', 'value', 'unit', 'link']];
  for (const group of report.groups) {
    const append = (section: string, id: string, entityId: string, title: string, metric: string, value: unknown, unit = '', link = '') =>
      rows.push([report.workspaceId, report.generatedAt, report.asOf, report.period.from, report.period.to, group.kind, group.label, section, id, entityId, title, metric, value, unit, link]);
    for (const root of report.roots.filter(root => root.kind === group.kind)) append('scope',root.id,root.id,root.name,'root','', '',root.route);
    for (const [metric,value] of Object.entries(group.counts)) append('summary','','','',metric,value,'шт.');
    for (const resource of group.resources) {
      for (const metric of ['mappedTracks','tracksWithoutPath','nodes','meters','lengthM'] as const) append('resources','','',resource.label,metric,resource[metric],metric === 'lengthM' ? 'м' : 'шт.');
    }
    for (const item of group.records) {
      append(item.section,item.id,item.entityId,item.title,item.objectKind || 'record',item.value ?? item.detail ?? item.date ?? '',item.unit,item.route);
      if (item.date && item.detail) append(item.section,item.id,item.entityId,item.title,'date',item.date,'',item.route);
      if (item.resource) append(item.section,item.id,item.entityId,item.title,'resource',item.resource,'',item.route);
      if (item.mapped !== undefined) append(item.section,item.id,item.entityId,item.title,'mapped',item.mapped,'',item.route);
      for (const [key,unit] of [['area','м²'],['floorArea','м²'],['height','м'],['levels','этаж']] as const) {
        if (item[key] !== undefined) append(item.section,item.id,item.entityId,item.title,key,item[key],unit,item.route);
      }
      if (item.originalUrl) append(item.section,item.id,item.entityId,item.title,'original','','',item.originalUrl);
    }
    for (const note of report.notes) append('notes','','','','note',note);
  }
  return encodeCsv(rows);
}
