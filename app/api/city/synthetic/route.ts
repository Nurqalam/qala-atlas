import { apiFailure, getContext } from '@/lib/server-context';
import { database } from '@/lib/repository';
import { loadCityGraph } from '@/lib/city-query-store';
import { createCityAccess } from '@/lib/city-access';
import { consistentIncidentRead, incidentReadStamp } from '@/lib/city-read-snapshot';
import { projectSyntheticMap } from '@/lib/caspian-map';
import { ApiError } from '@/lib/api-error';
export const dynamic='force-dynamic';
export async function GET(request:Request) {
  try {
    const result=await consistentIncidentRead({context:()=>getContext(request),stamp:context=>incidentReadStamp(database(),context),read:context=>loadCityGraph(context.workspaceId),response:async(state,context)=>{
      const now=new Date().toISOString();
      return projectSyntheticMap(state,createCityAccess(state,context,now),now);
    }});
    const json=JSON.stringify(result);
    if(result.features.length>256||new TextEncoder().encode(json).length>524_288)throw new ApiError(422,'SYNTHETIC_MAP_LIMIT','Слой превышает проверенный предел. Частичный результат не выдан.');
    return new Response(json,{headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store'}});
  }catch(error){return apiFailure(error);}
}
