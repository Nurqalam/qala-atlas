import { getContext, checkOrigin, readJson, apiFailure, workspaceResponse } from '@/lib/server-context';
import { loadWorkspace, saveWorkspace } from '@/lib/repository';
import { requireOwner } from '@/lib/workspace-policy';
import { installHouseOperationsSchema, validateHouseOperationsSchemaInput, type HouseOperationsSchemaResponse } from '@/lib/house-operations-schema';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const context = await getContext(request);
    checkOrigin(request);
    requireOwner(context);
    const input = validateHouseOperationsSchemaInput(await readJson(request, 4_096));
    const previous = await loadWorkspace(context.ownerId);
    const result = installHouseOperationsSchema(previous, input, context);
    if (result.state !== previous) await saveWorkspace(context.ownerId, previous, result.state, context);
    const body: HouseOperationsSchemaResponse = {
      ...workspaceResponse(context, result.state), catalogVersion: result.catalogVersion,
      installed: result.installed, addedTypeIds: result.addedTypeIds, addedFields: result.addedFields,
    };
    return Response.json(body, { status: 200, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return apiFailure(error); }
}
