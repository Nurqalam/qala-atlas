import { apiFailure, getContext } from '@/lib/server-context';
import { database } from '@/lib/repository';
import type { SqlDatabase } from '@/lib/membership-store';
import { consistentIncidentRead, incidentReadStamp } from '@/lib/city-read-snapshot';
import { loadOperationsState } from '@/lib/operations-server';
import { boundedOperationsResponse, buildOperationsQuery } from '@/lib/operations-query';

export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  try {
    return await consistentIncidentRead({ context: () => getContext(request), stamp: context => incidentReadStamp(database() as unknown as SqlDatabase, context), read: loadOperationsState,
      response: async (state, context) => boundedOperationsResponse(await buildOperationsQuery(state, context, new URL(request.url).searchParams, 'portfolio')) });
  } catch (error) { return apiFailure(error); }
}
