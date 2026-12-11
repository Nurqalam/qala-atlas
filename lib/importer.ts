import type { Entity, FieldDefinition, FieldValue, Mutation, WorkspaceState } from './contracts.ts';
import { applyMutation, DomainError } from './domain.ts';
import { reportDatasetField } from './report-dataset.ts';

export const MAX_IMPORT_ROWS = 200;
export const MAX_IMPORT_BYTES = 750_000;
export type ImportFormat = 'csv' | 'json';
export interface ImportRowPreview {
  row: number;
  action: 'create' | 'update' | 'invalid';
  name: string;
  typeId: string;
  id?: string;
  errors: string[];
  changes: string[];
}
export interface ImportPreview {
  revision: number;
  total: number;
  createCount: number;
  updateCount: number;
  valid: boolean;
  errors: string[];
  rows: ImportRowPreview[];
}
export interface ImportSummary { created: number; updated: number; total: number }
type InputRow = { row: number; values: Record<string, unknown> };
type Plan = { preview: ImportPreview; next: WorkspaceState };
const baseColumns = new Set(['id', 'typeId', 'name', 'parentId', 'address', 'description', 'status', 'visibility', 'source', 'x', 'z', 'width', 'depth', 'height', 'rotation']);
const unsafeKeys = new Set(['__proto__', 'prototype', 'constructor']);
const geometryKeys = ['x', 'z', 'width', 'depth', 'height', 'rotation'] as const;
const own = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key);
const fail = (message: string): never => { throw new DomainError(message); };

function plainRecord(value: unknown, title: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${title}: требуется объект.`);
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) fail(`${title}: недопустимый объект.`);
  for (const key of Object.keys(value as object)) if (unsafeKeys.has(key)) fail(`${title}: недопустимое поле «${key}».`);
}
function stringValue(value: unknown, name: string): string {
  if (typeof value !== 'string') fail(`${name}: требуется текст.`);
  return (value as string).trim();
}
function numericValue(value: unknown, name: string): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !/^[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(value.trim())) fail(`${name}: требуется число без разделителей тысяч.`);
  const parsed = Number((value as string).trim().replace(',', '.'));
  if (!Number.isFinite(parsed)) fail(`${name}: некорректное число.`);
  return parsed;
}
function csvField(value: unknown, field: FieldDefinition): FieldValue {
  const text = stringValue(value, field.label);
  if (text === '') return null;
  if (field.type === 'number') return numericValue(text, field.label);
  if (field.type === 'boolean') {
    if (['true', '1', 'да'].includes(text.toLowerCase())) return true;
    if (['false', '0', 'нет'].includes(text.toLowerCase())) return false;
    return fail(`${field.label}: используйте true/false, 1/0 или да/нет.`);
  }
  return text;
}

function delimiterFor(text: string): string {
  let quoted = false;
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0 };
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '"') {
      if (quoted && text[index + 1] === '"') { index++; continue; }
      quoted = !quoted;
    } else if (!quoted) {
      if (char === '\n' || char === '\r') break;
      if (own(counts, char)) counts[char]++;
    }
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
}

/** Strict CSV parser. Row numbers point to the first physical line of a record. */
export function parseImportCsv(input: string): InputRow[] {
  const text = input.replace(/^\uFEFF/, '');
  const delimiter = delimiterFor(text);
  const records: { row: number; cells: string[] }[] = [];
  let cells: string[] = [], value = '', quoted = false, closedQuote = false, line = 1, recordLine = 1;
  function endRecord() {
    cells.push(value);
    if (cells.some(cell => cell.trim() !== '')) records.push({ row: recordLine, cells });
    cells = []; value = ''; closedQuote = false;
  }
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') { value += '"'; index++; }
        else { quoted = false; closedQuote = true; }
      } else {
        value += char;
        if (char === '\n') line++;
      }
      continue;
    }
    if (closedQuote && char !== delimiter && char !== '\r' && char !== '\n') fail(`Строка ${line}: после закрывающей кавычки ожидается разделитель.`);
    if (char === '"') {
      if (value !== '') fail(`Строка ${line}: кавычка внутри неэкранированного значения.`);
      quoted = true;
    } else if (char === delimiter) { cells.push(value); value = ''; closedQuote = false; }
    else if (char === '\r' || char === '\n') {
      endRecord();
      if (char === '\r' && text[index + 1] === '\n') index++;
      line++; recordLine = line;
    } else value += char;
  }
  if (quoted) fail(`Строка ${recordLine}: незакрытая кавычка.`);
  if (value !== '' || cells.length || closedQuote) endRecord();
  if (!records.length) fail('Файл пустой. Добавьте заголовок и строки объектов.');
  const header = records.shift()!.cells.map(cell => cell.trim());
  if (header.length > 120) fail('В файле слишком много колонок. Максимум — 120.');
  if (header.some(name => !name)) fail('Каждая колонка должна иметь название.');
  if (new Set(header).size !== header.length) fail('Заголовки колонок не должны повторяться.');
  for (const name of header) {
    if (!baseColumns.has(name) && !/^data\.[a-z][a-zA-Z0-9_]*$/.test(name)) fail(`Неизвестная колонка «${name}».`);
    if (unsafeKeys.has(name) || unsafeKeys.has(name.slice(5))) fail(`Недопустимая колонка «${name}».`);
  }
  return records.map(record => {
    if (record.cells.length !== header.length) fail(`Строка ${record.row}: ${record.cells.length} значений при ${header.length} колонках. Проверьте разделители и кавычки.`);
    return { row: record.row, values: Object.fromEntries(header.map((key, index) => [key, record.cells[index]])) };
  });
}

function parseInput(input: string, format: ImportFormat): InputRow[] {
  if (typeof input !== 'string') fail('Передайте содержимое файла текстом.');
  if (new TextEncoder().encode(input).byteLength > MAX_IMPORT_BYTES) fail('Файл превышает лимит 750 КБ. Разделите его на несколько частей.');
  let rows: InputRow[];
  if (format === 'csv') rows = parseImportCsv(input);
  else if (format === 'json') {
    let parsed: unknown;
    try { parsed = JSON.parse(input.replace(/^\uFEFF/, '')); } catch { fail('Некорректный JSON. Ожидается массив объектов.'); }
    if (!Array.isArray(parsed)) fail('JSON должен содержать массив объектов.');
    rows = (parsed as unknown[]).map((value, index) => {
      plainRecord(value, `Запись ${index + 1}`);
      return { row: index + 1, values: value };
    });
  } else return fail('Поддерживаются форматы CSV и JSON.');
  if (!rows.length) fail('Нет строк объектов для импорта.');
  if (rows.length > MAX_IMPORT_ROWS) fail(`За один импорт допускается не более ${MAX_IMPORT_ROWS} объектов.`);
  return rows;
}

const identity = (entity: Pick<Entity, 'typeId' | 'name' | 'parentId'>) => `${entity.typeId}\u0001${entity.parentId ?? ''}\u0001${entity.name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('ru-RU')}`;

function rowMutation(state: WorkspaceState, original: WorkspaceState, values: Record<string, unknown>, format: ImportFormat): { mutation: Mutation; changes: string[]; name: string; typeId: string; id?: string } {
  plainRecord(values, 'Строка');
  for (const key of Object.keys(values)) {
    if (!baseColumns.has(key) && key !== 'data' && key !== 'position' && !key.startsWith('data.')) fail(`Неизвестное поле «${key}».`);
    if ((format === 'csv' && ['data', 'position'].includes(key)) || unsafeKeys.has(key) || unsafeKeys.has(key.slice(5))) fail(`Недопустимое поле «${key}».`);
  }
  const inputId = own(values, 'id') ? stringValue(values.id, 'id') : '';
  const old = inputId ? state.entities.find(entity => entity.id === inputId) : undefined;
  if (inputId && !old) fail(`Объект с id «${inputId}» не найден. Для создания оставьте id пустым.`);
  const typeId = own(values, 'typeId') && values.typeId !== '' ? stringValue(values.typeId, 'typeId') : old?.typeId ?? '';
  const definition = state.types.find(type => type.id === typeId) ?? fail(`Тип «${typeId || 'не указан'}» отсутствует в конструкторе.`);
  const fieldFor = (key: string) => definition.fields.find(field => field.key === key) ?? (key === reportDatasetField.key ? reportDatasetField : undefined);
  if (old && old.typeId !== typeId) fail('Импорт не меняет тип существующего объекта. Создайте отдельный объект нужного типа.');
  const name = own(values, 'name') ? stringValue(values.name, 'Название') : old?.name ?? '';
  const parentId = own(values, 'parentId') ? values.parentId === null ? null : stringValue(values.parentId, 'parentId') || null : old?.parentId ?? null;
  if (parentId && !original.entities.some(entity => entity.id === parentId)) fail('Родитель должен существовать до импорта. Сначала загрузите верхний уровень.');
  const data: Record<string, FieldValue> = {};
  if (own(values, 'data')) {
    plainRecord(values.data, 'Характеристики');
    for (const [key, value] of Object.entries(values.data)) {
      if (!fieldFor(key)) fail(`Поле «${key}» отсутствует в схеме типа «${definition.label}».`);
      data[key] = value as FieldValue;
    }
  }
  for (const [key, value] of Object.entries(values)) {
    if (!key.startsWith('data.')) continue;
    const fieldKey = key.slice(5);
    if (own(data, fieldKey)) fail(`Характеристика «${fieldKey}» указана дважды.`);
    const field = fieldFor(fieldKey) ?? fail(`Поле «${fieldKey}» отсутствует в схеме типа «${definition.label}».`);
    data[fieldKey] = format === 'csv' ? csvField(value, field) : value as FieldValue;
  }
  let position = old?.position;
  if (own(values, 'position')) {
    plainRecord(values.position, 'Положение');
    position = values.position as unknown as Entity['position'];
  }
  const providedGeometry = geometryKeys.filter(key => own(values, key) && values[key] !== '' && values[key] !== null);
  if (providedGeometry.length) {
    if (own(values, 'position')) fail('Укажите положение одним способом: position или отдельные координаты.');
    if (!position && ['x', 'z', 'width', 'depth', 'height'].some(key => !providedGeometry.includes(key as typeof geometryKeys[number]))) fail('Для нового положения нужны x, z, width, depth и height.');
    const coordinates = { ...position } as Record<string, number>;
    for (const key of providedGeometry) coordinates[key] = numericValue(values[key], key);
    position = coordinates as unknown as Entity['position'];
  }
  const property = (key: 'address' | 'description' | 'source', fallback: string) => own(values, key) ? stringValue(values[key], key) : fallback;
  const entity = {
    typeId, name, parentId,
    address: property('address', old?.address ?? ''), description: property('description', old?.description ?? ''),
    source: property('source', old?.source ?? ''),
    status: own(values, 'status') && values.status !== '' ? stringValue(values.status, 'Состояние') as Entity['status'] : old?.status ?? 'planned',
    visibility: own(values, 'visibility') && values.visibility !== '' ? stringValue(values.visibility, 'Видимость') as Entity['visibility'] : old?.visibility ?? 'staff',
    data,
    ...(position ? { position } : {}),
  };
  if (state.entities.some(item => item.id !== inputId && identity(item) === identity(entity))) fail('Объект с таким типом, названием и родителем уже есть. Для обновления укажите его id.');
  const changes = Object.keys(values).filter(key => key !== 'id').map(key => key.startsWith('data.') ? fieldFor(key.slice(5))?.label ?? key : key);
  return { mutation: old ? { action: 'entity.update', id: old.id, version: old.version, patch: entity } : { action: 'entity.create', entity }, changes, name, typeId, ...(inputId ? { id: inputId } : {}) };
}

function makePlan(state: WorkspaceState, input: string, format: ImportFormat, actor: string, now: string): Plan {
  const preview: ImportPreview = { revision: state.revision, total: 0, createCount: 0, updateCount: 0, valid: false, errors: [], rows: [] };
  let rows: InputRow[];
  try { rows = parseInput(input, format); }
  catch (error) { preview.errors.push(error instanceof Error ? error.message : 'Не удалось прочитать файл.'); return { preview, next: state }; }
  let next = state;
  const seenIds = new Set<string>();
  for (const row of rows) {
    const shown: ImportRowPreview = { row: row.row, action: 'invalid', name: typeof row.values.name === 'string' ? row.values.name : '', typeId: typeof row.values.typeId === 'string' ? row.values.typeId : '', errors: [], changes: [] };
    try {
      const id = typeof row.values.id === 'string' ? row.values.id.trim() : '';
      if (id && seenIds.has(id)) fail(`id «${id}» повторяется в файле. Один объект можно изменить один раз за импорт.`);
      if (id) seenIds.add(id);
      const planned = rowMutation(next, state, row.values, format);
      next = applyMutation(next, planned.mutation, actor, now);
      shown.action = planned.mutation.action === 'entity.create' ? 'create' : 'update';
      shown.name = planned.name; shown.typeId = planned.typeId; shown.id = planned.id; shown.changes = planned.changes;
      if (shown.action === 'create') preview.createCount++; else preview.updateCount++;
    } catch (error) { shown.errors.push(error instanceof Error ? error.message : 'Не удалось проверить строку.'); }
    preview.rows.push(shown);
  }
  preview.total = rows.length;
  preview.valid = preview.errors.length === 0 && preview.rows.every(row => row.errors.length === 0) && preview.total > 0;
  return { preview, next };
}

export function previewImport(state: WorkspaceState, input: string, format: ImportFormat): ImportPreview {
  return makePlan(state, input, format, 'Предпросмотр импорта', new Date().toISOString()).preview;
}

export function applyImport(state: WorkspaceState, input: string, format: ImportFormat, expectedRevision: number, actor: string, now = new Date().toISOString()): { state: WorkspaceState; summary: ImportSummary } {
  if (!Number.isSafeInteger(expectedRevision) || state.revision !== expectedRevision) throw new DomainError('Пространство изменилось после предпросмотра. Выполните проверку файла заново.', 'CONFLICT');
  const { preview, next } = makePlan(state, input, format, actor, now);
  if (!preview.valid) {
    const first = preview.errors[0] ?? preview.rows.find(row => row.errors.length)?.errors[0] ?? 'Нет подходящих строк.';
    throw new DomainError(`Импорт не сохранён. ${first}`);
  }
  next.revision = state.revision + 1;
  const summary = { created: preview.createCount, updated: preview.updateCount, total: preview.total };
  next.audit.push({ id: `audit-${crypto.randomUUID()}`, entityId: null, action: 'import.commit', actor, at: now, description: `Импорт: создано ${summary.created}, обновлено ${summary.updated}.`, current: summary });
  return { state: next, summary };
}

export const IMPORT_SAMPLE = 'typeId;name;parentId;address;status;visibility;source;data.year;data.floors;data.area\nbuilding;Учебный дом 101;block-samal;Учебный квартал, дом 101;planned;staff;Учебный шаблон, замените своими сведениями;2020;5;2400\n';
