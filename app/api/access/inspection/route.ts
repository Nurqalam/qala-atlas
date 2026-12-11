import { getContext, checkOrigin, apiFailure, readJson } from '@/lib/server-context';
import { database, loadWorkspace } from '@/lib/repository';
import { requireOwner } from '@/lib/workspace-policy';
import { inspectWorkspaceAccess } from '@/lib/access-inspection-service';
import type { SqlDatabase } from '@/lib/membership-store';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const context = await getContext(request);
    checkOrigin(request);
    requireOwner(context);
    const body = await readJson(request, 30_000);
    const state = await loadWorkspace(context.ownerId);
    const result = await inspectWorkspaceAccess(database() as unknown as SqlDatabase, state, context, body);
    return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return apiFailure(error);
  }
}
