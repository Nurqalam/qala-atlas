import { getContext, apiFailure } from '@/lib/server-context';
import { filterWorkspace } from '@/lib/workspace-policy';
import { loadWorkspace } from '@/lib/repository';
export const dynamic='force-dynamic';
export async function GET(request:Request) {
  try {
    const ctx=await getContext(request); const state=filterWorkspace(await loadWorkspace(ctx.ownerId),ctx);
    const payload={format:'qala-atlas-json',formatVersion:1,scope:ctx.isOwner?'full':'permitted',exportedAt:new Date().toISOString(),containsDemoData:state.mode==='demo',binaryFilesIncluded:false,state};
    return new Response(JSON.stringify(payload,null,2),{headers:{'Content-Type':'application/json; charset=utf-8','Content-Disposition':'attachment; filename="qala-atlas-data.json"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
  }catch(error){return apiFailure(error);}
}
