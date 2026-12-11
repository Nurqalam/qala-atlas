import { getContext, apiFailure } from '@/lib/server-context';
import { database } from '@/lib/repository';
import { getAccessSubject, type SqlDatabase } from '@/lib/membership-store';
import { requireOwner } from '@/lib/workspace-policy';

export const dynamic='force-dynamic';

export async function GET(request:Request,{params}:{params:Promise<{id:string}>}) {
  try {
    const ctx=await getContext(request);requireOwner(ctx);
    const {id}=await params;
    const member=await getAccessSubject(database() as unknown as SqlDatabase,ctx.workspaceId,'member',id);
    return Response.json({member},{headers:{'Cache-Control':'no-store'}});
  }catch(error){return apiFailure(error);}
}
