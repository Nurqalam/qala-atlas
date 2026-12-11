import { env } from 'cloudflare:workers';
import { getContext, checkOrigin, apiFailure, readJson, workspaceResponse } from '@/lib/server-context';
import { loadWorkspace, saveWorkspace } from '@/lib/repository';
import { requireOwner } from '@/lib/workspace-policy';
import { createAktauPassport, validateAktauPassportInput, type AktauPassportResponse } from '@/lib/aktau-passports';
import { loadAktauPassportFeature } from '@/lib/aktau-passport-catalog';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const context = await getContext(request);
    checkOrigin(request);
    requireOwner(context);
    const input = validateAktauPassportInput(await readJson(request, 4_096));
    const selection = await loadAktauPassportFeature(env.ASSETS, input.featureId);
    const previous = await loadWorkspace(context.ownerId);
    const result = createAktauPassport(previous, input, selection, context);
    if (!result.existing) await saveWorkspace(context.ownerId, previous, result.state, context);
    const body: AktauPassportResponse = {
      ...workspaceResponse(context, result.state), passportId: result.passportId, existing: result.existing,
    };
    return Response.json(body, { status: result.existing ? 200 : 201, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return apiFailure(error); }
}
