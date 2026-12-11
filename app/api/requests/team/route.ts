import { getContext, apiFailure, ApiError } from '@/lib/server-context';
import { database, loadWorkspace } from '@/lib/repository';
import type { SqlDatabase } from '@/lib/membership-store';
import { loadRequestMemberships } from '@/lib/request-store';
import { requestTeamResponse } from '@/lib/requests';

export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  try {
    const context = await getContext(request), query = new URL(request.url).searchParams;
    if ([...query.keys()].some(key => !['entityId', 'workspaceId', 'membershipId'].includes(key) || query.getAll(key).length !== 1)) throw new ApiError(422, 'REQUEST_VALIDATION', 'Проверьте параметры списка обработчиков.');
    const entityId = query.get('entityId');
    if (!entityId || !/^[\p{L}\p{N}_.:/-]{1,256}$/u.test(entityId)) throw new ApiError(422, 'REQUEST_VALIDATION', 'Выберите дом.');
    const state = await loadWorkspace(context.ownerId), now = new Date().toISOString();
    const members = await loadRequestMemberships(database() as unknown as SqlDatabase, state, context, entityId, now);
    return Response.json(requestTeamResponse(state, context, entityId, members, now), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return apiFailure(error); }
}
