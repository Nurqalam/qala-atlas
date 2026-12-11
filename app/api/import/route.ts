import { getContext, checkOrigin, apiFailure, readJson, workspaceResponse, ApiError } from '@/lib/server-context';
import { loadWorkspace, saveWorkspace } from '@/lib/repository';
import { requireOwner } from '@/lib/workspace-policy';
import { previewImport, applyImport, type ImportFormat } from '@/lib/importer';
export const dynamic='force-dynamic';
export async function POST(request:Request) {
  try {
    const ctx=await getContext(request);checkOrigin(request);requireOwner(ctx);
    const body=await readJson(request,1_000_000) as {phase:string;format:ImportFormat;text:string;revision:number};
    const previous=await loadWorkspace(ctx.ownerId);
    if(body?.phase==='preview') return Response.json({preview:previewImport(previous,body.text,body.format)},{headers:{'Cache-Control':'no-store'}});
    if(body?.phase!=='commit') throw new ApiError(422,'PHASE','Сначала выполните предварительную проверку импорта.');
    const {state,summary}=applyImport(previous,body.text,body.format,body.revision,ctx.actor);
    await saveWorkspace(ctx.ownerId,previous,state,ctx);
    return Response.json({...workspaceResponse(ctx,state),summary},{headers:{'Cache-Control':'no-store'}});
  }catch(error){return apiFailure(error);}
}
