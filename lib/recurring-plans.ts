import type { WorkOrder, WorkspaceState, StoredRecordVisitor } from './contracts.ts';
import type { WorkspaceMembership, WorkspaceSession } from './membership-contracts.ts';
import type { CalendarCommand, PlanOccurrence, PlanStatus, RecurringPlan, RecurringPlanInput } from './calendar-contracts.ts';
import { ApiError } from './api-error.ts';
import { authorizeMutation, mayAssignWork, permitted } from './workspace-policy.ts';
import { applyMutation } from './domain.ts';
import { applyWorkAssignment } from './work-responsibility.ts';
import { SERVICE_TYPE_IDS, serviceForWork } from './service-workflow.ts';

export const GENERATION_DAYS = 93;
export const GENERATION_LIMIT = 100;
export const MONTH_END_RULE = 'Если в месяце нет выбранного числа, используется последний календарный день месяца. Следующий месяц снова использует исходное число. Праздники и рабочие дни не учитываются.';
const DAY = 86_400_000;
const inputKeys = ['organizationId','entityId','templateId','title','description','frequency','interval','startDate','endDate','weekdays','monthDay','executorId','reviewerId','reviewerDeputyId'];
export function validCalendarDate(value: unknown): value is string {
  return typeof value === 'string' && /^(19|20|21)\d{2}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value+'T00:00:00Z')) && new Date(value+'T00:00:00Z').toISOString().slice(0,10) === value;
}
export function boundedPeriod(from: unknown, to: unknown, maxDays = GENERATION_DAYS): { from: string; to: string } {
  if (!validCalendarDate(from) || !validCalendarDate(to) || to < from) throw new ApiError(422,'PERIOD','Укажите существующие даты и конец не раньше начала периода.');
  if ((Date.parse(to)-Date.parse(from))/DAY+1 > maxDays) throw new ApiError(422,'PERIOD_LIMIT',`Выберите период не более ${maxDays} календарных дней. Продолжите следующим периодом; данные не обрезаются.`);
  return {from,to};
}
function object(value: unknown, keys: string[], label: string): asserts value is Record<string,unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key=>!keys.includes(key))) throw new ApiError(422,'VALIDATION',`${label}: проверьте состав параметров.`);
}
export function validatePlanInput(value: unknown): RecurringPlanInput {
  object(value,inputKeys,'План');
  const p = value as unknown as RecurringPlanInput;
  for(const key of ['organizationId','entityId','templateId','title','description'] as const) if(typeof p[key]!=='string'||(key!=='description'&&!p[key].trim())||p[key].length>(key==='description'?5000:180)||p[key].includes('\0')) throw new ApiError(422,'VALIDATION',`Проверьте поле ${key}.`);
  if(!['daily','weekly','monthly'].includes(p.frequency)||!Number.isSafeInteger(p.interval)||p.interval<1||p.interval>12) throw new ApiError(422,'RECURRENCE','Повторение: ежедневно, еженедельно или ежемесячно с интервалом 1–12.');
  if(!validCalendarDate(p.startDate)||(p.endDate!==null&&!validCalendarDate(p.endDate))||(p.endDate!==null&&p.endDate<p.startDate)) throw new ApiError(422,'DATE','Проверьте начало и окончание плана.');
  if(!Array.isArray(p.weekdays)||p.weekdays.length>7||new Set(p.weekdays).size!==p.weekdays.length||p.weekdays.some(day=>!Number.isInteger(day)||day<1||day>7)||(p.frequency==='weekly'&&!p.weekdays.length)) throw new ApiError(422,'WEEKDAYS','Выберите дни недели, от понедельника (1) до воскресенья (7).');
  if(!Number.isInteger(p.monthDay)||p.monthDay<1||p.monthDay>31) throw new ApiError(422,'MONTH_DAY','Выберите число месяца от 1 до 31.');
  for(const key of ['executorId','reviewerId','reviewerDeputyId'] as const) if(p[key]!==null&&(typeof p[key]!=='string'||!p[key]||p[key]!.length>180)) throw new ApiError(422,'PARTICIPANT','Выберите существующего участника или снимите назначение.');
  return {...p,title:p.title.trim(),description:p.description.trim(),weekdays:[...p.weekdays].sort((a,b)=>a-b)};
}
/** Bounded by the requested interval, never by the age of a plan. Civil days are timezone-independent. */
export function recurrenceDates(input: RecurringPlanInput, from: string, to: string): string[] {
  const p=validatePlanInput(input);boundedPeriod(from,to);
  const start=Date.parse(p.startDate), first=Math.max(start,Date.parse(from)), last=Math.min(Date.parse(to),p.endDate?Date.parse(p.endDate):Infinity);
  const anchor=new Date(start);const startMonday=start-((anchor.getUTCDay()+6)%7)*DAY;
  const dates:string[]=[];
  for(let tick=first;tick<=last;tick+=DAY){
    const date=new Date(tick);let match=false;
    if(p.frequency==='daily') match=((tick-start)/DAY)%p.interval===0;
    else if(p.frequency==='weekly') match=Math.floor((tick-startMonday)/(7*DAY))%p.interval===0&&p.weekdays.includes((date.getUTCDay()+6)%7+1);
    else { const months=(date.getUTCFullYear()-anchor.getUTCFullYear())*12+date.getUTCMonth()-anchor.getUTCMonth();const days=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).getUTCDate();match=months%p.interval===0&&date.getUTCDate()===Math.min(p.monthDay,days); }
    if(match) dates.push(date.toISOString().slice(0,10));
  }
  if(dates.length>GENERATION_LIMIT) throw new ApiError(422,'GENERATION_LIMIT',`За команду допустимо до ${GENERATION_LIMIT} дат. Сократите период и продолжите следующим.`);
  return dates;
}
export function canReadPlan(state: WorkspaceState, session: WorkspaceSession, plan: Pick<RecurringPlan,'organizationId'|'entityId'|'templateId'>, now=new Date().toISOString()):boolean {
  return (session.isOwner||plan.organizationId===session.membership?.organizationId)&&permitted(state,session,plan.entityId,'works','read',now)&&permitted(state,session,plan.templateId,'utilities','read',now);
}
export function planWork(input:RecurringPlanInput,date:string): Omit<WorkOrder,'id'|'version'|'acceptedAt'> {
  return {entityId:input.entityId,title:input.title,description:input.description,status:'planned',priority:'normal',contractorId:input.organizationId,dueDate:date,plannedAmount:null,actualAmount:0,source:'Повторяемый пользовательский план; календарные дни, без расчёта юридического срока.',serviceId:input.templateId};
}
export function assertPlanScope(state:WorkspaceState,session:WorkspaceSession,p:RecurringPlanInput,now:string):void {
  if(!session.isOwner&&(session.membership?.organizationId!==p.organizationId||!['manager','operator'].includes(session.membership?.role||''))) throw new ApiError(403,'PLAN_ACCESS','План ведёт руководитель выбранной организации или владелец пространства.');
  const organization=state.entities.find(entity=>entity.id===p.organizationId&&entity.typeId==='organization'&&entity.status!=='archived');
  const entity=state.entities.find(entity=>entity.id===p.entityId&&entity.status!=='archived');
  const template=state.entities.find(entity=>entity.id===p.templateId&&SERVICE_TYPE_IDS.has(entity.typeId)&&entity.status!=='archived');
  if(!organization||!entity||!template||!canReadPlan(state,session,p,now)) throw new ApiError(403,'PLAN_SCOPE','Организация, объект или шаблон больше недоступны.');
  const work={...planWork(p,p.startDate),id:'plan-validation',version:1,acceptedAt:null};
  serviceForWork(state,work);
  authorizeMutation(state,session,{action:'work.create',work:planWork(p,p.startDate)});
  if(!mayAssignWork(state,session,work,now)) throw new ApiError(403,'PLAN_ASSIGN','Нет действующих прав на назначение работы.');
}
export function validatePlanParticipants(state:WorkspaceState,session:WorkspaceSession,p:RecurringPlanInput,members:WorkspaceMembership[],now:string):{responsibility:WorkOrder['responsibility'];targets:WorkspaceMembership[]} {
  assertPlanScope(state,session,p,now);
  const work:WorkOrder={...planWork(p,p.startDate),id:'plan-validation',version:1,acceptedAt:null};
  const result=applyWorkAssignment({...state,works:[work],workReports:[],audit:[]},session,{action:'work.assign',id:work.id,version:1,responsibility:{executorId:p.executorId,reviewerId:p.reviewerId,reviewerDeputyId:p.reviewerDeputyId,reviewDueDate:null},reason:'Назначения повторяемого плана.'},members,now);
  return {responsibility:result.state.works[0].responsibility,targets:result.targetMemberships};
}
function checkVersion(actual:number,expected:unknown):void {if(!Number.isSafeInteger(expected)||actual!==expected)throw new ApiError(409,'CONFLICT','План или пространство уже изменены. Обновите данные и сверьте введённые значения.');}
export function savePlan(state:WorkspaceState,session:WorkspaceSession,command:Extract<CalendarCommand,{action:'save'|'status'}>,members:WorkspaceMembership[],now:string):{state:WorkspaceState;targets:WorkspaceMembership[]} {
  checkVersion(state.revision,command.revision);
  const old=command.id?state.recurringPlans?.find(plan=>plan.id===command.id):undefined;
  if(command.id&&(!old||!canReadPlan(state,session,old,now)))throw new ApiError(404,'PLAN_ACCESS','План недоступен.');
  checkVersion(old?.version||0,command.version);
  if(old?.status==='archived')throw new ApiError(422,'PLAN_ARCHIVED','Архивный план сохранён для истории. Создайте новый план.');
  const input=command.action==='save'?validatePlanInput(command.input):validatePlanInput(planInput(old!));
  // Scope is stable. Historical snapshots cannot reveal another house after a move.
  if(old&&['organizationId','entityId','templateId'].some(key=>old[key as keyof RecurringPlan]!==input[key as keyof RecurringPlanInput]))throw new ApiError(422,'PLAN_SCOPE_IMMUTABLE','Для другой организации, объекта или шаблона создайте новый план.');
  const stopping=command.action==='status'&&command.status!=='active';
  if(stopping&&(!canReadPlan(state,session,input,now)||!permitted(state,session,input.entityId,'works','edit',now)||!session.isOwner&&!['operator','manager'].includes(session.membership?.role||'')))throw new ApiError(403,'PLAN_ACCESS','Нет действующих прав управления этим планом.');
  const validated=stopping?{targets:[]}:validatePlanParticipants(state,session,input,members,now);
  let status:PlanStatus=old?.status||'draft';let reason='';
  if(command.action==='status') {
    if(!old||!['draft','active','paused','archived'].includes(command.status)||command.status===old.status)throw new ApiError(422,'PLAN_STATUS','Выберите новое состояние существующего плана.');
    if(typeof command.reason!=='string'||!command.reason.trim()||command.reason.length>1000||command.reason.includes('\0'))throw new ApiError(422,'REASON','Укажите причину изменения состояния до 1000 символов.');
    status=command.status;reason=command.reason.trim();
  }
  if(!old&&(state.recurringPlans||[]).filter(plan=>plan.organizationId===input.organizationId&&plan.status!=='archived').length>=100)throw new ApiError(422,'PLAN_LIMIT','Для организации допустимо до 100 неархивных планов. Архивируйте завершённые планы; история сохранится.');
  if(old&&old.history.length>=100&&!(command.action==='status'&&command.status==='archived'))throw new ApiError(422,'PLAN_HISTORY_LIMIT','Достигнут предел 100 редакций. Архивируйте план и создайте следующий.');
  const plan:RecurringPlan={...input,id:old?.id||`plan-${crypto.randomUUID()}`,version:(old?.version||0)+1,status,createdAt:old?.createdAt||now,updatedAt:now,history:[...(old?.history||[])]};
  plan.history.push({id:`plan-history-${crypto.randomUUID()}`,at:now,actorLabel:session.actor,action:command.action==='status'?'status':old?'updated':'created',version:plan.version,status,reason,input:structuredClone(input)});
  const next={...state,revision:state.revision+1,recurringPlans:old?(state.recurringPlans||[]).map(item=>item.id===old.id?plan:item):[...(state.recurringPlans||[]),plan]};
  return {state:next,targets:validated.targets};
}
export function generatePlan(state:WorkspaceState,session:WorkspaceSession,id:string,version:number,from:string,to:string,members:WorkspaceMembership[],now:string):{state:WorkspaceState;targets:WorkspaceMembership[];dates:string[];created:PlanOccurrence[];existing:PlanOccurrence[]} {
  const plan=state.recurringPlans?.find(item=>item.id===id);
  if(!plan||!canReadPlan(state,session,plan,now))throw new ApiError(404,'PLAN_ACCESS','План недоступен.');
  checkVersion(plan.version,version);
  if(plan.status!=='active')throw new ApiError(422,'PLAN_INACTIVE','Формирование доступно только для активного плана. Приостановленные и архивные планы сохраняют прежние работы.');
  const input=planInput(plan);const dates=recurrenceDates(input,from,to);
  const {responsibility,targets}=validatePlanParticipants(state,session,input,members,now);
  const byDate=new Map((state.planOccurrences||[]).filter(item=>item.planId===id).map(item=>[item.date,item]));
  const existing=dates.flatMap(date=>byDate.has(date)?[byDate.get(date)!]:[]),missing=dates.filter(date=>!byDate.has(date));
  if(!missing.length)return {state,targets,dates,created:[],existing};
  // Run the accepted work factory once, then vary only server-generated ID and validated civil date.
  const prototype=applyMutation({...state,works:[],audit:[],planOccurrences:[],recurringPlans:[]},{action:'work.create',work:planWork(input,missing[0])},session.actor,now,{organizationId:input.organizationId,principalId:session.principalId,isOwner:session.isOwner}).works[0];
  const works:WorkOrder[]=[],created:PlanOccurrence[]=[];
  for(const date of missing){
    const occurrenceId=`occ:${plan.id}:${date}`,workId=`work-${crypto.randomUUID()}`;
    works.push({...prototype,id:workId,dueDate:date,responsibility:structuredClone(responsibility),recurrence:{planId:plan.id,date,planVersion:plan.version}});
    created.push({id:occurrenceId,entityId:plan.entityId,planId:plan.id,date,planVersion:plan.version,workId,createdAt:now,snapshot:structuredClone(input)});
  }
  const recipients=[...new Set([input.executorId,input.reviewerId,input.reviewerDeputyId].filter((value):value is string=>!!value))];if(!recipients.length)recipients.push('owner');
  const events=works.flatMap(work=>recipients.length?[{id:`notice:${work.id}:assigned`,entityId:work.entityId,workId:work.id,kind:'assigned' as const,recipientIds:recipients,at:now,workVersion:work.version}]:[]);
  const audit=works.map(work=>({id:`audit:${work.id}:created`,entityId:work.entityId,action:'work.create',description:`Сформирована работа «${work.title}» на ${work.dueDate} из повторяемого плана.`,actor:session.actor,at:now,current:{id:work.id,version:work.version}}));
  return {state:{...state,revision:state.revision+1,works:[...state.works,...works],planOccurrences:[...(state.planOccurrences||[]),...created],workEvents:[...(state.workEvents||[]),...events],audit:[...state.audit,...audit]},targets,dates,created,existing};
}
export function planInput(plan:RecurringPlan):RecurringPlanInput {return Object.fromEntries(inputKeys.map(key=>[key,plan[key as keyof RecurringPlan]])) as unknown as RecurringPlanInput;}
export function validateStoredPlans(state:WorkspaceState, visit?:StoredRecordVisitor):void {
  const plans=new Map<string,RecurringPlan>();
  for(const plan of state.recurringPlans||[]){
    visit?.('recurringPlans',plan?.id);
    validatePlanInput(planInput(plan));
    if(plans.has(plan.id)||!Number.isSafeInteger(plan.version)||plan.version<1||!Array.isArray(plan.history)||plan.history.length!==plan.version||!['draft','active','paused','archived'].includes(plan.status))throw new ApiError(503,'PLAN_STORAGE','Нарушена структура сохранённого плана.');
    for(let index=0;index<plan.history.length;index++){
      const entry=plan.history[index];validatePlanInput(entry.input);
      if(entry.version!==index+1||entry.input.organizationId!==plan.organizationId||entry.input.entityId!==plan.entityId||entry.input.templateId!==plan.templateId)throw new ApiError(503,'PLAN_STORAGE','Нарушена последовательность истории плана.');
    }
    const latest=plan.history.at(-1)!;
    if(latest.status!==plan.status||JSON.stringify(inputKeys.map(key=>latest.input[key as keyof RecurringPlanInput]))!==JSON.stringify(inputKeys.map(key=>plan[key as keyof RecurringPlan])))throw new ApiError(503,'PLAN_STORAGE','Редакция плана не соответствует последнему снимку истории.');
    plans.set(plan.id,plan);
  }
  const works=new Map(state.works.map(work=>[work.id,work])),seen=new Set<string>(),linkedWorks=new Set<string>();
  for(const item of state.planOccurrences||[]){
    visit?.('planOccurrences',item?.id);
    const key=item.planId+':'+item.date,plan=plans.get(item.planId),work=works.get(item.workId);
    validatePlanInput(item.snapshot);
    if(seen.has(key)||linkedWorks.has(item.workId)||!plan||!validCalendarDate(item.date)||!work||item.id!=='occ:'+item.planId+':'+item.date||!Number.isSafeInteger(item.planVersion)||item.planVersion<1||item.planVersion>plan.version||item.entityId!==item.snapshot.entityId||item.entityId!==plan.entityId||item.snapshot.organizationId!==plan.organizationId||work.entityId!==item.entityId||work.recurrence?.planId!==item.planId||work.recurrence?.date!==item.date||work.recurrence?.planVersion!==item.planVersion)throw new ApiError(503,'PLAN_STORAGE','Нарушена связь повторения с сохранённой работой.');
    seen.add(key);linkedWorks.add(item.workId);
  }
}
export function assertPlansAppendOnly(previous:WorkspaceState,next:WorkspaceState):void {
  const plans=new Map((next.recurringPlans||[]).map(plan=>[plan.id,plan]));
  for(const old of previous.recurringPlans||[]){const plan=plans.get(old.id);if(!plan||plan.version<old.version||plan.version>old.version+1||plan.version===old.version&&JSON.stringify(plan)!==JSON.stringify(old)||JSON.stringify(plan.history.slice(0,old.history.length))!==JSON.stringify(old.history)||old.status==='archived'&&JSON.stringify(plan)!==JSON.stringify(old))throw new ApiError(422,'PLAN_HISTORY','Историю плана нельзя переписывать или удалять.');}
  const occurrences=new Map((next.planOccurrences||[]).map(item=>[item.id,JSON.stringify(item)]));
  for(const old of previous.planOccurrences||[])if(occurrences.get(old.id)!==JSON.stringify(old))throw new ApiError(422,'PLAN_HISTORY','Сформированные повторения и снимки плана неизменяемы.');
}
