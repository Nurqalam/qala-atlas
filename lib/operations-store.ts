import type { WorkspaceState } from './contracts.ts';
import type { WorkspaceSession } from './membership-contracts.ts';
import type { SqlDatabase, SqlStatement } from './membership-store.ts';
import type { OperationsCommandResult, StoredOperationsBrief, StoredOperationsView } from './operations-saved-contracts.ts';
import { workspaceWriteGuard } from './workspace-write-guard.ts';
import { ApiError } from './api-error.ts';

export const SAVED_OPERATIONS_LIMITS = { views: 20, storedViews: 200, briefs: 200, rows: 500, recordBytes: 600_000, aggregateBytes: 12_000_000, responseBytes: 1_000_000, history: 100 } as const;
export async function operationsDigest(value: unknown): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}
/** Version is intentionally absent: a changed grant retains preference identity,
 * while every use rechecks the current version and current object permissions. */
export function operationsScopeKey(session: WorkspaceSession): Promise<string> {
  return operationsDigest([session.workspaceId, session.principalId, session.membership?.id ?? 'owner']);
}
export interface SavedOperations { scopeKey: string; authorityKey: string; views: StoredOperationsView[]; briefs: StoredOperationsBrief[]; }
export async function loadSavedOperations(db: SqlDatabase, session: WorkspaceSession, mode: 'views' | 'briefs' | 'all' = 'all'): Promise<SavedOperations> {
  const scopeKey = await operationsScopeKey(session);
  const requested = mode === 'all' ? ['operationsViews', 'operationsBriefs'] : [mode === 'views' ? 'operationsViews' : 'operationsBriefs'];
  const size = await db.prepare("SELECT collection,COUNT(*) records,COALESCE(SUM(length(CAST(payload AS BLOB))),0) bytes FROM module_records WHERE workspace_id=? AND entity_id=? AND collection IN (SELECT value FROM json_each(?)) GROUP BY collection").bind(session.workspaceId, scopeKey, JSON.stringify(requested)).all<{ collection: string; records: number; bytes: number }>();
  if (size.results.some(row => row.records > 200) || size.results.reduce((total, row) => total + row.bytes, 0) > SAVED_OPERATIONS_LIMITS.aggregateBytes) throw new ApiError(422, 'OPERATIONS_SAVED_LIMIT', 'Сохранённые рабочие записи превышают 200 идентификаторов или 12 МБ. Частичная история не выдаётся.');
  const result = await db.batch([
    db.prepare("SELECT payload FROM module_records WHERE workspace_id=? AND collection='operationsViews' AND entity_id=? AND ? ORDER BY id LIMIT 201").bind(session.workspaceId, scopeKey, mode !== 'briefs' ? 1 : 0),
    db.prepare("SELECT payload FROM module_records WHERE workspace_id=? AND collection='operationsBriefs' AND entity_id=? AND ? ORDER BY id LIMIT 201").bind(session.workspaceId, scopeKey, mode !== 'views' ? 1 : 0),
  ]);
  if ((result[0].results?.length ?? 0) > SAVED_OPERATIONS_LIMITS.storedViews || (result[1].results?.length ?? 0) > SAVED_OPERATIONS_LIMITS.briefs) throw new ApiError(422, 'OPERATIONS_SAVED_LIMIT', 'Слишком много сохранённых рабочих записей. Частичная история не выдаётся.');
  const parse = <T extends { scopeKey: string }>(index: number): T[] => (result[index].results ?? []).map(row => JSON.parse(String((row as { payload: string }).payload)) as T).filter(item => item.scopeKey === scopeKey);
  return { scopeKey, authorityKey: await operationsDigest([session.isOwner, session.membership]), views: parse<StoredOperationsView>(0), briefs: parse<StoredOperationsBrief>(1) };
}
interface CommandReceipt { id: string; fingerprint: string; result: OperationsCommandResult; }
export async function operationReceipt(db: SqlDatabase, session: WorkspaceSession, namespace: 'views' | 'briefs', commandId: string, command: unknown): Promise<{ id: string; fingerprint: string; result: OperationsCommandResult | null }> {
  const scopeKey = await operationsScopeKey(session), id = await operationsDigest([scopeKey, namespace, commandId]), fingerprint = await operationsDigest(command);
  const row = await db.prepare("SELECT payload FROM module_records WHERE workspace_id=? AND collection='operationsCommands' AND id=? AND entity_id=?").bind(session.workspaceId, id, scopeKey).first<{ payload: string }>();
  if (!row) return { id, fingerprint, result: null };
  const stored = JSON.parse(row.payload) as CommandReceipt;
  if (stored.fingerprint !== fingerprint) throw new ApiError(409, 'OPERATIONS_COMMAND_REUSE', 'Этот ключ уже относится к другой команде. Для повтора используйте исходные параметры и ожидаемую ревизию.');
  return { id, fingerprint, result: { ...stored.result, replayed: true } };
}
export function boundedOperationsJson(value: unknown, limit: number = SAVED_OPERATIONS_LIMITS.responseBytes): string {
  const body = JSON.stringify(value);
  if (new TextEncoder().encode(body).byteLength > limit) throw new ApiError(422, 'OPERATIONS_RESPONSE_LIMIT', 'Сводка или ответ превышает допустимый размер. Сократите период или выберите меньше домов. Частичная запись не сохраняется.');
  return body;
}
/** New collections live in the existing module_records table. Legacy loaders
 * ignore unknown collections and saveWorkspace never deletes those rows. */
export async function commitOperations(db: SqlDatabase, previous: WorkspaceState, session: WorkspaceSession, expectedRevision: number, updates: Array<{ collection: 'operationsViews' | 'operationsBriefs'; record: StoredOperationsView | StoredOperationsBrief }>, receipt: { id: string; fingerprint: string }, result: OperationsCommandResult, now: string): Promise<void> {
  if (expectedRevision !== previous.revision) throw new ApiError(409, 'CONFLICT', 'Сведения изменились. Сверьте текущую ревизию; исходная команда не изменена.');
  const scopeKey = await operationsScopeKey(session), token = crypto.randomUUID();
  const authorization = workspaceWriteGuard(previous, session.workspaceId, session, now);
  const payloads = updates.map(update => {
    if (update.record.scopeKey !== scopeKey) throw new ApiError(404, 'OPERATIONS_SCOPE', 'Рабочая запись недоступна.');
    return { ...update, payload: boundedOperationsJson(update.record, SAVED_OPERATIONS_LIMITS.recordBytes) };
  });
  const commandPayload = boundedOperationsJson({ ...receipt, result }, 10_000);
  const statements: SqlStatement[] = [db.prepare('UPDATE workspaces SET revision=revision+1,write_token=? WHERE id=? AND owner_id=? AND revision=?' + authorization.sql).bind(token, session.workspaceId, session.ownerId, expectedRevision, ...authorization.values)];
  const guard = 'EXISTS (SELECT 1 FROM workspaces WHERE id=? AND owner_id=? AND write_token=?)';
  for (const update of payloads) statements.push(db.prepare(`INSERT INTO module_records(workspace_id,collection,id,entity_id,payload) SELECT ?,?,?,?,? WHERE ${guard} ON CONFLICT(workspace_id,collection,id) DO UPDATE SET entity_id=excluded.entity_id,payload=excluded.payload`).bind(session.workspaceId, update.collection, update.record.id, scopeKey, update.payload, session.workspaceId, session.ownerId, token));
  statements.push(db.prepare(`INSERT INTO module_records(workspace_id,collection,id,entity_id,payload) SELECT ?,'operationsCommands',?,?,? WHERE ${guard}`).bind(session.workspaceId, receipt.id, scopeKey, commandPayload, session.workspaceId, session.ownerId, token));
  const committed = await db.batch(statements);
  if (committed[0].meta.changes !== 1) throw new ApiError(409, 'CONFLICT', 'Сведения или выбранный доступ изменились в другом окне. Повторите исходную команду после сверки.');
}
