import { apiFailure, checkOrigin, getContext, readJson, ApiError } from '@/lib/server-context';
import { database } from '@/lib/repository';
import type { SqlDatabase } from '@/lib/membership-store';
import { loadOperationsState } from '@/lib/operations-server';
import { applyViewCommand, validateViewCommand } from '@/lib/operations-preferences';
import { commitOperations, loadSavedOperations, operationReceipt } from '@/lib/operations-store';
import { readSavedOperations, savedOperationsParams, savedOperationsResponse, savedSnapshot, viewsResponse } from '@/lib/operations-saved-server';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) { try { return await readSavedOperations(request, 'views'); } catch (error) { return apiFailure(error); } }
export async function POST(request: Request) {
  try {
    checkOrigin(request); const command = validateViewCommand(await readJson(request, 12_000)), params = savedOperationsParams(request), db = database() as unknown as SqlDatabase;
    for (let attempt = 0; attempt < 2; attempt++) {
      const context = await getContext(request), state = await loadOperationsState(context), now = new Date().toISOString(), saved = await loadSavedOperations(db, context, 'views');
      const receipt = await operationReceipt(db, context, 'views', command.commandId, command);
      if (receipt.result) return readSavedOperations(request, 'views', receipt.result);
      if (command.expectedRevision !== state.revision) throw new ApiError(409, 'CONFLICT', 'Сведения изменились. Сверьте текущую версию; исходная команда не изменена.');
      if (command.action === 'save' && params.has('organizationId') && params.get('organizationId') !== command.filters.organizationId) throw new ApiError(422, 'OPERATIONS_SCOPE', 'Организация вида должна совпадать с явно выбранным охватом.');
      const organizationId = command.action === 'save' ? command.filters.organizationId : params.get('organizationId') || undefined;
      const snapshot = savedSnapshot(state, context, now, organizationId), applied = applyViewCommand(saved.views, snapshot, saved.scopeKey, command, now);
      const result = { id: applied.id, version: applied.version, appliedRevision: state.revision + 1, ...(applied.deleted ? { deleted: true } : {}) };
      const response = savedOperationsResponse(viewsResponse({ ...state, revision: state.revision + 1 }, context, { ...saved, views: applied.records }, now, new URLSearchParams(), result));
      try { await commitOperations(db, state, context, command.expectedRevision, applied.changed.map(record => ({ collection: 'operationsViews', record })), receipt, result, now); }
      catch (error) { if (error instanceof ApiError && error.code === 'CONFLICT' && attempt === 0) continue; throw error; }
      return response;
    }
    throw new ApiError(409, 'CONFLICT', 'Параллельное изменение. Повторите исходную команду с прежним ключом.');
  } catch (error) { return apiFailure(error); }
}
