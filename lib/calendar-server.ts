import type { CalendarCommand, CalendarQuery, CalendarResponse, RecurringPlanInput } from './calendar-contracts';
import type { WorkspaceState } from './contracts';
import type { WorkspaceMembership } from './membership-contracts';
import { getContext, workspaceResponse, ApiError } from './server-context';
import { database } from './repository';
import type { SqlDatabase } from './membership-store';
import { loadWorkTeamMemberships } from './work-team-store';
import { workTeamResponse } from './work-responsibility';
import { loadMandateProjectionMemberships } from './mandate-server';
import { assertPlanScope, canReadPlan, planInput, planWork } from './recurring-plans';
import { permitted } from './workspace-policy';
import { SERVICE_TYPE_IDS } from './service-workflow';
import { buildWorkingCalendar, occurrenceLink } from './working-calendar';

export type CalendarContext=Awaited<ReturnType<typeof getContext>>;
export async function planMembers(state:WorkspaceState,context:CalendarContext,input:RecurringPlanInput,now:string):Promise<WorkspaceMembership[]> {
  assertPlanScope(state,context,input,now);
  const work={...planWork(input,input.startDate),id:'plan-validation',version:1,acceptedAt:null};
  return loadWorkTeamMemberships(database() as unknown as SqlDatabase,{...state,works:[work]},context,work.id,now);
}
export async function calendarResponse(state:WorkspaceState,context:CalendarContext,query:CalendarQuery,params:URLSearchParams,now:string):Promise<CalendarResponse> {
  const members=await loadMandateProjectionMemberships(database() as unknown as SqlDatabase,state,context);
  const workspace=workspaceResponse(context,state,members);
  const permissions=workspace.meta.permissions||{};
  const byEntityId=new Map(state.entities.map(entity=>[entity.id,entity])),houses=new Map<string,string|null>();
  const houseFor=(id:string):string|null=>{if(houses.has(id))return houses.get(id)!;const trail:string[]=[];let entity=byEntityId.get(id),house:string|null=null;while(entity&&!trail.includes(entity.id)){if(houses.has(entity.id)){house=houses.get(entity.id)!;break;}trail.push(entity.id);if(['building','geo_building'].includes(entity.typeId)){house=entity.id;break;}entity=entity.parentId?byEntityId.get(entity.parentId):undefined;}for(const key of trail)houses.set(key,house);return house;};
  const selectedId=params.get('planId')||'',organizationFilter=params.get('organizationId')||'',planStatus=params.get('planStatus')||'';
  if(planStatus&&!['draft','active','paused','archived'].includes(planStatus))throw new ApiError(422,'PLAN_STATUS','Проверьте фильтр состояний плана.');
  const offsetText=params.get('plansOffset')||'0';
  if(!/^(0|[1-9]\d*)$/.test(offsetText)||!Number.isSafeInteger(Number(offsetText))||Number(offsetText)>1_000_000)throw new ApiError(422,'PLAN_PAGE','Проверьте страницу планов.');
  const offset=Number(offsetText),limit=25;
  const readablePlans=(state.recurringPlans||[]).filter(plan=>(context.isOwner||plan.organizationId===context.membership?.organizationId)&&permissions[plan.entityId]?.read.includes('works')&&permissions[plan.templateId]?.read.includes('utilities'));
  const scopePlans=readablePlans.filter(plan=>(!organizationFilter||plan.organizationId===organizationFilter)&&(!query.entityId||plan.entityId===query.entityId||houseFor(plan.entityId)===query.entityId));
  const eligible=scopePlans.filter(plan=>!planStatus||plan.status===planStatus).sort((a,b)=>a.id.localeCompare(b.id));
  const selected=selectedId?readablePlans.find(plan=>plan.id===selectedId):undefined;
  if(selectedId&&!selected)throw new ApiError(404,'PLAN_ACCESS','Выбранный план недоступен в этой области.');
  const page=eligible.slice(offset,offset+limit);if(selected&&!page.some(plan=>plan.id===selected.id))page.push(selected);
  const plans=page.map(plan=>{const canEdit=plan.status!=='archived'&&permitted(state,context,plan.entityId,'works','edit',now)&&(context.isOwner||['operator','manager'].includes(context.membership?.role||''));return {...plan,canEdit,historyTotal:plan.history.length,history:plan.id===selectedId?plan.history:[]};});
  const planIds=new Set([...eligible,...(selected?[selected]:[])].map(plan=>plan.id));
  const occurrences=(state.planOccurrences||[]).filter(item=>planIds.has(item.planId)&&item.date>=query.from&&item.date<=query.to).map(occurrenceLink);
  if(occurrences.length>10_000)throw new ApiError(422,'CALENDAR_LIMIT','Сократите период списка повторений; доступно до 10000 ссылок за запрос.');
  const mayManagePlans=context.isOwner||['operator','manager'].includes(context.membership?.role||'');
  const entityIds=mayManagePlans?workspace.state.entities.filter(entity=>entity.status!=='archived'&&permissions[entity.id]?.edit.includes('works')).map(entity=>entity.id):[];
  const organizationIds=workspace.state.entities.filter(entity=>entity.typeId==='organization'&&entity.status!=='archived'&&(context.isOwner||entity.id===context.membership?.organizationId)).map(entity=>entity.id);
  // Assigned organization references may be readable without its overview card.
  if(context.membership?.organizationId&&!organizationIds.includes(context.membership.organizationId))organizationIds.push(context.membership.organizationId);
  const templates=workspace.state.entities.filter(entity=>{const creator=byEntityId.get(entity.id)?.createdByOrganizationId;return SERVICE_TYPE_IDS.has(entity.typeId)&&entity.status!=='archived'&&permissions[entity.id]?.read.includes('utilities')&&(context.isOwner||!creator||creator===context.membership?.organizationId);}).map(entity=>({...entity,data:{},description:'',source:''}));
  if(entityIds.length>10_000||templates.length>5000)throw new ApiError(422,'PLAN_OPTIONS_LIMIT','Уточните область назначенного доступа: слишком много объектов или шаблонов плана.');
  let participants:CalendarResponse['options']['participants']=[];
  const entityId=params.get('entityId'),templateId=params.get('templateId'),organizationId=params.get('organizationId')||context.membership?.organizationId;
  if(entityId&&templateId&&organizationId){
    const input:RecurringPlanInput={entityId,templateId,organizationId,title:'Предпросмотр участников',description:'',frequency:'daily',interval:1,startDate:query.from,endDate:null,weekdays:[],monthDay:1,executorId:null,reviewerId:null,reviewerDeputyId:null};
    const eligible=await planMembers(state,context,input,now),work={...planWork(input,query.from),id:'plan-validation',version:1,acceptedAt:null};
    participants=workTeamResponse({...state,works:[work]},context,work.id,eligible,now).participants;
  }
  const calendar=buildWorkingCalendar(workspace.state,context,query,now);
  return {workspace,calendar,plans,occurrences,planPage:{offset,limit,total:eligible.length,nextOffset:offset+limit<eligible.length?offset+limit:null},options:{entityIds,organizationIds,templates,participants}};
}
export function validateCalendarCommand(value:unknown):CalendarCommand {
  if(!value||typeof value!=='object'||Array.isArray(value))throw new ApiError(422,'VALIDATION','Ожидается команда календаря.');
  const command=value as CalendarCommand;
  const keys:Record<string,string[]>={save:['action','revision','id','version','input'],status:['action','revision','id','version','status','reason'],preview:['action','input','from','to','id','version'],generate:['action','id','version','from','to']};
  if(!keys[command.action]||Object.keys(command).some(key=>!keys[command.action].includes(key)))throw new ApiError(422,'ACTION','Неизвестная команда или параметры календаря.');
  if('id' in command&&command.id!==undefined&&(typeof command.id!=='string'||!command.id||command.id.length>180))throw new ApiError(422,'PLAN_ID','Проверьте идентификатор плана.');
  if(['status','generate'].includes(command.action)&&(!('id' in command)||!command.id))throw new ApiError(422,'PLAN_ID','Выберите существующий план.');
  return command;
}
export function accessiblePlanInput(state:WorkspaceState,context:CalendarContext,id:string,now:string):RecurringPlanInput {
  const plan=state.recurringPlans?.find(item=>item.id===id);
  if(!plan||!canReadPlan(state,context,plan,now))throw new ApiError(404,'PLAN_ACCESS','План недоступен.');
  return planInput(plan);
}
