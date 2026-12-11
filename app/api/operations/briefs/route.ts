import { apiFailure, checkOrigin, getContext, readJson, ApiError } from '@/lib/server-context';
import { database } from '@/lib/repository';
import type { SqlDatabase } from '@/lib/membership-store';
import { loadOperationsState } from '@/lib/operations-server';
import { applyBriefCommand, validateBriefCommand } from '@/lib/operations-briefs';
import { commitOperations, loadSavedOperations, operationReceipt } from '@/lib/operations-store';
import { assertSavedAggregate, briefsResponse, readSavedOperations, savedOperationsParams, savedOperationsResponse, savedSnapshot } from '@/lib/operations-saved-server';
import { createOperationsBriefSourceAccess } from '@/lib/operations-brief-sources';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) { try { return await readSavedOperations(request, 'briefs'); } catch (error) { return apiFailure(error); } }
export async function POST(request: Request) {
  try {
    checkOrigin(request); const command = validateBriefCommand(await readJson(request, 25_000)), params = savedOperationsParams(request), db = database() as unknown as SqlDatabase;
    for (let attempt = 0; attempt < 2; attempt++) {
      const context = await getContext(request), state = await loadOperationsState(context), now = new Date().toISOString(), saved = await loadSavedOperations(db, context, 'briefs');
      const receipt = await operationReceipt(db, context, 'briefs', command.commandId, command), snapshot = savedSnapshot(state, context, now, params.get('organizationId') || undefined);
      if (receipt.result) return readSavedOperations(request, 'briefs', receipt.result);
      if (command.expectedRevision !== state.revision) throw new ApiError(409, 'CONFLICT', 'Сведения изменились. Сверьте текущую версию; исходная команда не изменена.');
      const sourceAccess = createOperationsBriefSourceAccess(state, context, snapshot, now);
      const record = applyBriefCommand(saved.briefs, snapshot, context, saved.scopeKey, command, now, undefined, sourceAccess), records = [...saved.briefs.filter(item => item.id !== record.id), record];
      assertSavedAggregate(records);
      const result = { id: record.id, version: record.version, appliedRevision: state.revision + 1 }, next = { ...snapshot, revision: state.revision + 1 };
      const response = savedOperationsResponse(await briefsResponse(next, { ...saved, briefs: records }, new URLSearchParams({ id: record.id }), result, sourceAccess));
      try { await commitOperations(db, state, context, command.expectedRevision, [{ collection: 'operationsBriefs', record }], receipt, result, now); }
      catch (error) { if (error instanceof ApiError && error.code === 'CONFLICT' && attempt === 0) continue; throw error; }
      return response;
    }
    throw new ApiError(409, 'CONFLICT', 'Параллельное изменение. Повторите исходную команду с прежним ключом.');
  } catch (error) { return apiFailure(error); }
}
