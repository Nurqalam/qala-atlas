import { apiFailure, getContext, ApiError } from '@/lib/server-context';
import { database, loadWorkspace } from '@/lib/repository';
import { workTeamResponse } from '@/lib/work-responsibility';
import { loadWorkTeamMemberships } from '@/lib/work-team-store';
import { mayAssignWork } from '@/lib/workspace-policy';
import type { SqlDatabase } from '@/lib/membership-store';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const context = await getContext(request);
    const state = await loadWorkspace(context.ownerId);
    const workId = new URL(request.url).searchParams.get('workId') || '';
    const work = state.works.find(item => item.id === workId);
    if (!work || !mayAssignWork(state, context, work)) throw new ApiError(403, 'WORK_ASSIGN', 'Назначение сотрудников недоступно для этой работы.');
    const now = new Date().toISOString();
    const members = await loadWorkTeamMemberships(database() as unknown as SqlDatabase, state, context, work.id, now);
    return Response.json(workTeamResponse(state, context, work.id, members, now), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return apiFailure(error); }
}
