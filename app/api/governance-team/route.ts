import { apiFailure, getContext } from '@/lib/server-context';
import { database, loadWorkspace } from '@/lib/repository';
import { governanceTeamResponse } from '@/lib/governance';
import { loadGovernanceMemberships } from '@/lib/governance-store';
import type { SqlDatabase } from '@/lib/membership-store';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  try {
    const context = await getContext(request), state = await loadWorkspace(context.ownerId);
    const entityId = new URL(request.url).searchParams.get('entityId') || '', now = new Date().toISOString();
    const members = await loadGovernanceMemberships(database() as unknown as SqlDatabase, state, context, entityId, now);
    return Response.json(governanceTeamResponse(state, context, entityId, members, now), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return apiFailure(error); }
}
