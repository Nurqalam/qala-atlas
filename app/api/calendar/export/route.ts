import { apiFailure, ApiError, getContext, workspaceResponse } from '@/lib/server-context';
import { database, loadWorkspace } from '@/lib/repository';
import { buildWorkingCalendar, calendarCsv, calendarQuery } from '@/lib/working-calendar';
import { loadMandateProjectionMemberships } from '@/lib/mandate-server';
import type { SqlDatabase } from '@/lib/membership-store';
export const dynamic='force-dynamic';
export async function GET(request:Request){
  try{
    const context=await getContext(request),params=new URL(request.url).searchParams,now=new Date().toISOString(),query=calendarQuery(params,now),format=params.get('format')||'json';
    if(!['json','csv'].includes(format))throw new ApiError(422,'FORMAT','Выберите JSON или CSV.');
    const state=await loadWorkspace(context.ownerId),expected=params.get('expectedRevision');
    if(expected!==null&&(!/^(0|[1-9]\d*)$/.test(expected)||Number(expected)!==state.revision))throw new ApiError(409,'CONFLICT','Данные изменились. Обновите календарь перед выгрузкой.');
    const members=await loadMandateProjectionMemberships(database() as unknown as SqlDatabase,state,context),visible=workspaceResponse(context,state,members).state,calendar=buildWorkingCalendar(visible,context,query,now);
    const exported={format:'qala-atlas-calendar',formatVersion:1,workspaceId:context.workspaceId,membershipId:context.membership?.id||null,exportedAt:now,workspaceRevision:state.revision,period:{from:query.from,to:query.to,timeZone:calendar.timeZone},filters:{entityId:query.entityId||null,kind:query.kind||null,status:query.status||null,search:query.search||null},calendar,binaryFilesIncluded:false};
    return new Response(format==='csv'?calendarCsv(calendar,context.workspaceId,context.membership?.id||null,now):JSON.stringify(exported,null,2),{headers:{'Content-Type':format==='csv'?'text/csv; charset=utf-8':'application/json; charset=utf-8','Content-Disposition':`attachment; filename="qala-calendar-${query.from}-${query.to}-r${state.revision}.${format}"`,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','X-Qala-Revision':String(state.revision)}});
  }catch(error){return apiFailure(error);}
}
