import type { OperationsCriteria, OperationsSnapshot } from './operations-contracts.ts';
import type { OperationsView, StoredOperationsView, ViewCommand } from './operations-saved-contracts.ts';
import { operationsCriteria } from './operations-query.ts';
import { ApiError } from './api-error.ts';
import { SAVED_OPERATIONS_LIMITS } from './operations-store.ts';

export function commandObject(value: unknown, actions: Record<string, string[]>): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ApiError(422, 'OPERATIONS_COMMAND', 'Ожидается команда рабочего кабинета.');
  const input = value as Record<string, unknown>, allowed = actions[String(input.action)];
  if (!allowed || Object.keys(input).some(key => !allowed.includes(key))) throw new ApiError(422, 'OPERATIONS_COMMAND', 'Проверьте действие и поля команды.');
  if (typeof input.commandId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(input.commandId)) throw new ApiError(422, 'OPERATIONS_COMMAND_ID', 'Укажите устойчивый ключ команды длиной от 8 до 100 символов.');
  if (!Number.isSafeInteger(input.expectedRevision) || Number(input.expectedRevision) < 0) throw new ApiError(422, 'OPERATIONS_REVISION', 'Укажите ожидаемую ревизию сведений.');
  if (input.id !== undefined && input.id !== null) savedId(input.id);
  if (input.version !== undefined && (!Number.isSafeInteger(input.version) || Number(input.version) < 1)) throw new ApiError(422, 'OPERATIONS_VERSION', 'Проверьте версию рабочей записи.');
  return input;
}
export function savedId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^(view|brief)_[a-zA-Z0-9-]{1,100}$/.test(value)) throw new ApiError(404, 'OPERATIONS_RECORD', 'Рабочая запись недоступна.');
}
export function savedName(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 100 || /[\u0000-\u001f\u007f]/u.test(value)) throw new ApiError(422, 'OPERATIONS_NAME', `${label}: укажите от 1 до 100 символов без управляющих знаков.`);
  return value.trim();
}
export function validateViewCommand(value: unknown): ViewCommand {
  const input = commandObject(value, {
    save: ['action', 'commandId', 'expectedRevision', 'id', 'version', 'name', 'filters'],
    delete: ['action', 'commandId', 'expectedRevision', 'id', 'version'],
    default: ['action', 'commandId', 'expectedRevision', 'id', 'version'],
  });
  if ((input.action === 'delete' || input.action === 'save' && input.id || input.action === 'default' && input.id !== null) && (!input.id || !input.version)) throw new ApiError(422, 'OPERATIONS_VERSION', 'Для изменения выберите запись и её текущую версию.');
  if (input.action === 'default' && input.id === undefined) throw new ApiError(422, 'OPERATIONS_RECORD', 'Выберите стартовый вид либо явно снимите его.');
  if (input.action === 'save') return { action: 'save', commandId: String(input.commandId), expectedRevision: Number(input.expectedRevision), ...(input.id ? { id: String(input.id), version: Number(input.version) } : {}), name: savedName(input.name, 'Название вида'), filters: operationsCriteria(input.filters) };
  return input as unknown as ViewCommand;
}
export function viewScopeStamp(snapshot: OperationsSnapshot, filters: OperationsCriteria): string {
  return JSON.stringify(snapshot.portfolio.filter(house => !filters.houseId || house.id === filters.houseId).map(house => [house.id, [...house.sections].sort(), [...house.unknownSources].sort()]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
}
export function assertViewFilters(snapshot: OperationsSnapshot, filters: OperationsCriteria): void {
  if (filters.houseId && !snapshot.portfolio.some(house => house.id === filters.houseId)) throw new ApiError(404, 'OPERATIONS_HOUSE', 'Дом рабочего вида недоступен в выбранном представительстве.');
  // unknownSources denotes incomplete visibility, not total denial. A private
  // request remains a valid filter even when colleagues' requests are hidden.
}
export function projectOperationsViews(stored: StoredOperationsView[], snapshot: OperationsSnapshot): OperationsView[] {
  return stored.filter(view => !view.deletedAt).map(view => {
    const filters = { ...view.filters };
    const unavailableHouse = !!filters.houseId && !snapshot.portfolio.some(house => house.id === filters.houseId);
    if (unavailableHouse) delete filters.houseId;
    const scopeChanged = unavailableHouse || view.scopeStamp !== viewScopeStamp(snapshot, view.filters);
    return { id: view.id, version: view.version, name: scopeChanged ? 'Рабочий вид: охват изменился' : view.name, filters: scopeChanged ? {} : filters, isDefault: view.isDefault, updatedAt: view.updatedAt, scopeChanged, applyBlocked: scopeChanged };
  }).sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name, 'ru') || a.id.localeCompare(b.id));
}
export function applyViewCommand(stored: StoredOperationsView[], snapshot: OperationsSnapshot, scopeKey: string, command: ViewCommand, now: string, createId: () => string = () => 'view_' + crypto.randomUUID()): { records: StoredOperationsView[]; changed: StoredOperationsView[]; id: string | null; version: number; deleted?: boolean } {
  const records = structuredClone(stored), previous = command.id ? records.find(item => item.id === command.id && !item.deletedAt) : undefined;
  if (command.id && !previous) throw new ApiError(404, 'OPERATIONS_VIEW', 'Рабочий вид недоступен.');
  if (previous && previous.version !== command.version) throw new ApiError(409, 'CONFLICT', 'Рабочий вид изменился в другом окне. Введённые фильтры можно сверить с текущей версией.');
  if (command.action === 'save') {
    assertViewFilters(snapshot, command.filters);
    if (!previous && (records.filter(item => !item.deletedAt).length >= SAVED_OPERATIONS_LIMITS.views || records.length >= SAVED_OPERATIONS_LIMITS.storedViews)) throw new ApiError(422, 'OPERATIONS_VIEW_LIMIT', 'Доступно до 20 рабочих видов и 200 сохранённых идентификаторов вместе с удалёнными. Измените существующий вид.');
    const next: StoredOperationsView = { id: previous?.id ?? createId(), scopeKey, version: (previous?.version ?? 0) + 1, name: command.name, filters: command.filters, isDefault: previous?.isDefault ?? false, updatedAt: now, deletedAt: null, scopeStamp: viewScopeStamp(snapshot, command.filters) };
    if (previous) records[records.indexOf(previous)] = next; else records.push(next);
    return { records, changed: [next], id: next.id, version: next.version };
  }
  if (command.action === 'delete') {
    const next = { ...previous!, version: previous!.version + 1, updatedAt: now, deletedAt: now, isDefault: false };
    records[records.indexOf(previous!)] = next;
    return { records, changed: [next], id: next.id, version: next.version, deleted: true };
  }
  const changed = records.filter(item => !item.deletedAt && item.isDefault !== (item.id === command.id)).map(item => ({ ...item, version: item.version + 1, updatedAt: now, isDefault: item.id === command.id }));
  for (const item of changed) records[records.findIndex(record => record.id === item.id)] = item;
  return { records, changed, id: command.id, version: records.find(item => item.id === command.id)?.version ?? 0 };
}
