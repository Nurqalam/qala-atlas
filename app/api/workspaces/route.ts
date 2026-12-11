import { getIdentity, apiFailure } from '@/lib/server-context';
import { database, ensureWorkspace } from '@/lib/repository';
import { ownWorkspaceChoices, type SqlDatabase } from '@/lib/membership-store';
import { requestContextSelectors } from '@/lib/membership-context';
import { standaloneRuntime } from '@/lib/standalone-runtime';
import { standaloneWorkspaceChoices, standaloneDefaultWorkspace } from '@/lib/standalone-workspaces';
export const dynamic='force-dynamic';
export async function GET(request:Request) {
  try {
    requestContextSelectors(request);
    const who=await getIdentity();const standalone=standaloneRuntime();
    if(standalone) {
      const choices=await standaloneWorkspaceChoices(database() as unknown as SqlDatabase,{principalId:who.principalId,admin:standalone.currentIdentity()?.admin===true});
      return Response.json({workspaces:choices,defaultWorkspaceId:standaloneDefaultWorkspace(choices),...(!choices.length?{message:'Доступ к объектам ещё не назначен'}:{})},{headers:{'Cache-Control':'no-store'}});
    }
    const own=await ensureWorkspace(who.principalId);
    const workspaces=await ownWorkspaceChoices(database() as unknown as SqlDatabase,who.principalId);
    return Response.json({workspaces,defaultWorkspaceId:own},{headers:{'Cache-Control':'no-store'}});
  }catch(error){return apiFailure(error);}
}
