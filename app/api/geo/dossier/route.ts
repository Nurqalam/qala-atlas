import { env } from 'cloudflare:workers';
import { getContext, checkOrigin, apiFailure, readJson, workspaceResponse } from '@/lib/server-context';
import { loadWorkspace, saveWorkspace } from '@/lib/repository';
import { requireOwner } from '@/lib/workspace-policy';
import { loadAktauPassportFeature } from '@/lib/aktau-passport-catalog';
import {
  enrichAktauEvidencePassport, loadAktauDossier, validateAktauEvidencePassportInput,
  type AktauEvidencePassportResponse,
} from '@/lib/aktau-evidence-passport';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const context = await getContext(request);
    checkOrigin(request);
    requireOwner(context);
    const input = validateAktauEvidencePassportInput(await readJson(request, 4_096));
    const dossier = await loadAktauDossier(env.ASSETS, input.dossierId);
    const selection = await loadAktauPassportFeature(env.ASSETS, dossier.featureId);
    const previous = await loadWorkspace(context.ownerId);
    const result = enrichAktauEvidencePassport(previous, input, dossier, selection, context);
    if (result.state !== previous) await saveWorkspace(context.ownerId, previous, result.state, context);
    const body: AktauEvidencePassportResponse = {
      ...workspaceResponse(context, result.state), passportId: result.passportId, existing: result.existing, enriched: result.enriched,
    };
    return Response.json(body, { status: result.existing ? 200 : 201, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return apiFailure(error); }
}
