import { assertExpectedWorkspaceRevision } from '@/lib/workspace-write-guard';
import type { WorkspaceMembership } from '@/lib/membership-contracts';
import { apiFailure, checkOrigin, getContext, readJson, ApiError } from '@/lib/server-context';
import { database, loadWorkspace, saveWorkspace } from '@/lib/repository';
import { calendarQuery, occurrenceLink } from '@/lib/working-calendar';
import { accessiblePlanInput, calendarResponse, planMembers, validateCalendarCommand } from '@/lib/calendar-server';
import { generatePlan, recurrenceDates, savePlan, validatePlanInput, validatePlanParticipants, GENERATION_LIMIT } from '@/lib/recurring-plans';
import type { CalendarResponse } from '@/lib/calendar-contracts';
import type { SqlDatabase } from '@/lib/membership-store';
import { findMembershipById } from '@/lib/membership-store';
export const dynamic='force-dynamic';
export async function GET(request:Request){
  try {const context=await getContext(request),state=await loadWorkspace(context.ownerId),now=new Date().toISOString(),params=new URL(request.url).searchParams;return boundedCalendarResponse(await calendarResponse(state,context,calendarQuery(params,now),params,now));}catch(error){return apiFailure(error);}
}
export async function POST(request:Request){
  try{
    checkOrigin(request);const command=validateCalendarCommand(await readJson(request,30_000));
    // A generation CAS loser reloads the authoritative occurrence map. IDs are plan/date, never request IDs.
    for(let attempt=0;attempt<5;attempt++){
      const context=await getContext(request),previous=await loadWorkspace(context.ownerId),now=new Date().toISOString();
    assertExpectedWorkspaceRevision(request,previous.revision);
      const params=new URL(request.url).searchParams;
      if('from' in command){params.set('from',command.from);params.set('to',command.to);}
      const query=calendarQuery(params,now);
      let state=previous;let targets:WorkspaceMembership[]=[];let result:CalendarResponse['result'];let savedPlanId:string|undefined;
      if(command.action==='preview'){
        const input=validatePlanInput(command.input),members=await planMembers(previous,context,input,now);
        // Preview checks the same exact participant identities as a save/generation.
        validatePlanParticipants(previous,context,input,members,now);
        const dates=recurrenceDates(input,command.from,command.to);
        if(command.id){accessiblePlanInput(previous,context,command.id,now);const plan=previous.recurringPlans!.find(item=>item.id===command.id)!;if(command.version!==plan.version)throw new ApiError(409,'CONFLICT','План изменился. Обновите предпросмотр.');}
        result={dates,created:[],existing:command.id?(previous.planOccurrences||[]).filter(item=>item.planId===command.id&&dates.includes(item.date)).map(occurrenceLink):[],processedFrom:command.from,processedTo:command.to,limit:GENERATION_LIMIT};
      }else if(command.action==='generate'){
        const input=accessiblePlanInput(previous,context,command.id,now),members=await planMembers(previous,context,input,now),generated=generatePlan(previous,context,command.id,command.version,command.from,command.to,members,now);
        state=generated.state;targets=generated.targets;result={dates:generated.dates,created:generated.created.map(occurrenceLink),existing:generated.existing.map(occurrenceLink),processedFrom:command.from,processedTo:command.to,limit:GENERATION_LIMIT};
      }else{
        const input=command.action==='save'?validatePlanInput(command.input):accessiblePlanInput(previous,context,command.id,now);
        const members=command.action==='status'&&command.status!=='active'?[]:await planMembers(previous,context,input,now);
        const saved=savePlan(previous,context,command,members,now);state=saved.state;targets=saved.targets;savedPlanId=command.id||state.recurringPlans!.at(-1)!.id;params.set('planId',savedPlanId);
      }
      // Presentation is part of accepting a command: build and serialize its truthful
      // prospective revision before CAS. A limit/scope/page failure must write nothing.
      const response=await calendarResponse(state,context,query,params,now);if(result)response.result=result;if(savedPlanId)response.savedPlanId=savedPlanId;
      const acceptedResponse=boundedCalendarResponse(response);
      try{if(state!==previous)await saveWorkspace(context.ownerId,previous,state,context,targets);}catch(error){
        if(command.action==='generate'&&error instanceof ApiError&&error.code==='CONFLICT'&&attempt<4){
          // Fail closed on a stale or revoked exact selected membership before another generation stage.
          if(context.membership&&!await findMembershipById(database() as unknown as SqlDatabase,context.workspaceId,context.principalId,context.membership.id,new Date().toISOString()))throw new ApiError(403,'MEMBERSHIP_ACCESS','Выбранный доступ отозван или истёк.');
          continue;
        }throw error;
      }
      return acceptedResponse;
    }
    throw new ApiError(409,'CONFLICT','Параллельные изменения. Повторите формирование: сохранённые даты не будут созданы повторно.');
  }catch(error){return apiFailure(error);}
}

function boundedCalendarResponse(response:CalendarResponse):Response {
  const json=JSON.stringify(response);
  if(new TextEncoder().encode(json).byteLength>16_000_000)throw new ApiError(422,'RESPONSE_LIMIT','Ответ календаря превышает 16 МБ. Выберите дом/организацию, сократите период или откройте следующую страницу планов. Если велика сама разрешённая проекция пространства, уточните область доступа.');
  return new Response(json,{headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store'}});
}
