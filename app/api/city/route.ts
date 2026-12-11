import { apiFailure, getContext } from '@/lib/server-context';
import { loadCityGraph } from '@/lib/city-query-store';
import { buildCityQuery, cityResponse, parseCityQuery } from '@/lib/city-query';
export const dynamic='force-dynamic';
export async function GET(request:Request){
  try{const params=new URL(request.url).searchParams;parseCityQuery(params);const context=await getContext(request),state=await loadCityGraph(context.workspaceId);return cityResponse(await buildCityQuery(state,context,params),params);}catch(error){return apiFailure(error);}
}
