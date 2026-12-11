import type { Entity, FieldDefinition, FieldValue } from './contracts.ts';

export type ReportDatasetKind = 'training' | 'operational';

export const reportDatasetField: FieldDefinition = {
  key: 'geo_dataset_kind', label: 'Класс данных', type: 'text', section: 'overview',
};

export const reportDatasetLabels: Record<ReportDatasetKind, string> = {
  training: 'Учебные данные · сведения вымышлены',
  operational: 'Рабочие данные',
};

export function declaredDatasetKind(value: FieldValue | undefined): ReportDatasetKind | undefined {
  return value === 'training' || value === 'operational' ? value : undefined;
}

/** Classification belongs to the record. Reports never infer it by following a link. */
export function reportDatasetKind(entity: Pick<Entity, 'data'>): ReportDatasetKind {
  return declaredDatasetKind(entity.data.geo_dataset_kind) ?? 'operational';
}

/** Label already authorized report records even when the overview field was omitted. */
export function trainingReportRecordIds(original: readonly Entity[], projected: readonly Entity[]): string[] {
  const present = new Set(projected.filter(entity => reportDatasetKind(entity) === 'operational').map(entity => entity.id));
  return original.filter(entity => present.has(entity.id) && reportDatasetKind(entity) === 'training').map(entity => entity.id);
}
