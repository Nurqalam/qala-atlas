import type { WorkspaceState } from './contracts.ts';
import type { WorkspaceSession } from './membership-contracts.ts';
import type { CalendarItem, CalendarQuery, CalendarResponse, CalendarStatus, PlanOccurrence, PlanOccurrenceLink } from './calendar-contracts.ts';
import { ApiError } from './api-error.ts';
import { aktauCalendarDay } from './work-inbox.ts';
import { boundedPeriod, canReadPlan, validCalendarDate } from './recurring-plans.ts';
import { formatRecordRoute } from './record-tree.ts';
import { formatWorkspaceRoute } from './workspace-route.ts';
import { encodeCsv } from './record-export.ts';

export const CALENDAR_LIMIT=10_000;
export const calendarKinds=['work','acceptance','request','data-review','regulatory','mandate','access'] as const;
export const calendarStatuses=['today','soon','overdue','upcoming','completed','historical'] as const;
export function calendarQuery(params:URLSearchParams,now:string):CalendarQuery {
  for(const key of params.keys())if(params.getAll(key).length!==1)throw new ApiError(422,'QUERY','Укажите каждый параметр календаря один раз.');
  const today=aktauCalendarDay(now),from=params.get('from')??today,to=params.get('to')??new Date(Date.parse(today)+30*86_400_000).toISOString().slice(0,10);
  boundedPeriod(from,to,366);
  const kind=params.get('kind')||'',status=params.get('status')||'',search=params.get('search')||'',entityId=params.get('entityId')||'';
  if(kind&&!calendarKinds.includes(kind as typeof calendarKinds[number])||status&&!calendarStatuses.includes(status as CalendarStatus)||search.length>200||entityId.length>256)throw new ApiError(422,'FILTER','Проверьте фильтры календаря.');
  return {from,to,...(kind?{kind}:{}),...(status?{status}:{}),...(search?{search}:{}),...(entityId?{entityId}:{})};
}
export function occurrenceLink(item:PlanOccurrence):PlanOccurrenceLink {return {id:item.id,planId:item.planId,date:item.date,planVersion:item.planVersion,workId:item.workId,createdAt:item.createdAt};}

/** The sole input is an authorized workspace projection. Counts/search/export never see hidden records. */
export function buildWorkingCalendar(visible:WorkspaceState,session:WorkspaceSession,query:CalendarQuery,now:string):CalendarResponse['calendar'] {
  boundedPeriod(query.from,query.to,366);
  const today=aktauCalendarDay(now),soon=new Date(Date.parse(today)+7*86_400_000).toISOString().slice(0,10),entities=new Map(visible.entities.map(entity=>[entity.id,entity]));
  if(query.entityId&&!entities.has(query.entityId))throw new ApiError(404,'CALENDAR_SCOPE','Объект календаря недоступен.');
  const houses=new Map<string,string|null>();
  const house=(id:string):string|null=>{if(houses.has(id))return houses.get(id)!;const visited:string[]=[];let current=entities.get(id),result:string|null=null;while(current&&!visited.includes(current.id)){if(houses.has(current.id)){result=houses.get(current.id)!;break;}visited.push(current.id);if(['building','geo_building'].includes(current.typeId)){result=current.id;break;}current=current.parentId?entities.get(current.parentId):undefined;}for(const key of visited)houses.set(key,result);return result;};
  const items:CalendarItem[]=[];
  type Add=Omit<CalendarItem,'id'|'status'|'houseId'|'url'> & {suffix?:string;completed?:boolean;historical?:boolean;url?:string};
  const add=(input:Add)=>{
    if(!validCalendarDate(input.date)||input.date<query.from||input.date>query.to)return;
    const houseId=house(input.entityId);
    if(query.entityId&&input.entityId!==query.entityId&&houseId!==query.entityId)return;
    const status:CalendarStatus=input.historical?'historical':input.completed?'completed':input.date<today?'overdue':input.date===today?'today':input.date<=soon?'soon':'upcoming';
    if(query.kind&&input.kind!==query.kind||query.status&&status!==query.status||query.search&&!`${input.title} ${input.origin}`.toLocaleLowerCase('ru').includes(query.search.toLocaleLowerCase('ru')))return;
    const safe={...input};delete safe.suffix;delete safe.completed;delete safe.historical;delete safe.url;const {suffix,url}=input;
    items.push({...safe,id:`${input.kind}:${input.sourceId}:${suffix||input.date}`,houseId,status,url:url||formatRecordRoute(input.sourceId,session.workspaceId,session.membership?.id)});
    if(items.length>CALENDAR_LIMIT)throw new ApiError(422,'CALENDAR_LIMIT',`Найдено более ${CALENDAR_LIMIT} доступных событий. Сократите период или выберите дом и тип. Выдача не обрезается.`);
  };
  for(const work of visible.works){
    add({sourceId:work.id,entityId:work.entityId,title:work.title,kind:'work',date:work.dueDate,sourceStatus:work.status,dateKind:'user-plan',origin:'Плановая дата выполнения, сохранённая в карточке работы (dueDate).',completed:work.status==='completed'});
    if(work.responsibility?.reviewDueDate)add({sourceId:work.id,entityId:work.entityId,title:work.title,kind:'acceptance',date:work.responsibility.reviewDueDate,sourceStatus:work.status,dateKind:'user-plan',origin:'Отдельный срок проверки результата из назначения ответственных (reviewDueDate).',completed:work.status==='completed'});
  }
  for(const request of visible.requests||[])if(request.dueDate)add({sourceId:request.id,entityId:request.entityId,title:request.title,kind:'request',date:request.dueDate,sourceStatus:request.status,dateKind:'user-plan',origin:`Сохранённая контрольная дата обращения (dueDate). Расчёт ответственного: ${request.deadlineBasis}`,completed:['answered','closed'].includes(request.status)});
  const reviews=new Map<string,NonNullable<WorkspaceState['dataReviews']>[number]>();
  for(const review of visible.dataReviews||[]){const key=`${review.entityId}:${review.section}`,old=reviews.get(key);if(!old||old.createdAt<=review.createdAt)reviews.set(key,review);}
  for(const review of reviews.values())if(review.nextReviewOn)add({sourceId:review.id,entityId:review.entityId,title:`Проверка актуальности: ${entities.get(review.entityId)?.name||'объект'} · ${review.section}`,kind:'data-review',date:review.nextReviewOn,sourceStatus:review.status,dateKind:'user-plan',origin:'Следующая проверка, явно заданная в последней сохранённой оценке раздела (nextReviewOn).'});
  for(const record of visible.regulatoryCases||[]){
    const completed=['closed','not_applicable'].includes(record.status);
    add({sourceId:record.id,entityId:record.entityId,title:record.title,kind:'regulatory',date:record.dueDate,sourceStatus:record.status,dateKind:'normative',origin:`Сохранённая нормативная/контрольная дата дела (dueDate); ${record.deadlineBasis}`,suffix:'control',completed});
    if(record.internalDueDate)add({sourceId:record.id,entityId:record.entityId,title:record.title,kind:'regulatory',date:record.internalDueDate,sourceStatus:record.status,dateKind:'user-plan',origin:'Отдельная внутренняя плановая дата регуляторного дела (internalDueDate); нормативную дату не заменяет.',suffix:'internal',completed});
  }
  for(const mandate of visible.mandates||[])for(const entityId of mandate.houseIds){
    const base={sourceId:mandate.id,entityId,title:`Документированные полномочия: ${mandate.subjectLabel}`,kind:'mandate' as const,sourceStatus:mandate.status,dateKind:'documented-period' as const};
    // A recorded period boundary is not an unfinished task. Once the period has
    // ended, its original future boundaries remain visible without active alerts.
    const ended=!!mandate.termination&&mandate.termination.date<=today||!!mandate.validTo&&mandate.validTo<today||!!mandate.parentPowerEndsOn&&mandate.parentPowerEndsOn<today;
    add({...base,date:mandate.validFrom,origin:'Начало периода из сохранённых материалов (validFrom); не технический доступ.',suffix:`${entityId}:from`,historical:ended||mandate.validFrom<=today});
    if(mandate.validTo)add({...base,date:mandate.validTo,origin:'Окончание документированного периода (validTo); не оценка юридической действительности.',suffix:`${entityId}:to`,historical:ended||mandate.validTo<today});
    if(mandate.parentPowerEndsOn)add({...base,date:mandate.parentPowerEndsOn,origin:'Записанный предел исходной доверенности (parentPowerEndsOn).',suffix:`${entityId}:parent`,historical:ended||mandate.parentPowerEndsOn<today});
    if(mandate.termination)add({...base,date:mandate.termination.date,origin:'Явно сохранённая дата прекращения документированных полномочий.',suffix:`${entityId}:termination`,historical:mandate.termination.date<=today});
  }
  const member=session.membership;
  if(member?.validTo){const date=aktauCalendarDay(member.validTo);for(const entityId of member.entityIds.filter(id=>entities.has(id)))add({sourceId:member.id,entityId,title:'Окончание выбранного технического доступа',kind:'access',date,sourceStatus:'current',dateKind:'technical-access',origin:`Точный срок технического доступа выбранного представительства: ${member.validTo}. Документированные полномочия не продлевает.`,suffix:entityId,url:formatWorkspaceRoute({page:'access',workspaceId:session.workspaceId,membershipId:member.id,objectId:entityId})});}
  items.sort((a,b)=>a.date.localeCompare(b.date)||a.kind.localeCompare(b.kind)||a.id.localeCompare(b.id));
  const counts:Record<string,number>={total:items.length,today:0,soon:0,overdue:0,upcoming:0,completed:0,historical:0};for(const item of items)counts[item.status]++;
  return {items,counts,from:query.from,to:query.to,revision:visible.revision,today,timeZone:'Asia/Aqtau',limit:CALENDAR_LIMIT};
}
export function visiblePlanRecords(state:WorkspaceState,session:WorkspaceSession,now:string) {return (state.recurringPlans||[]).filter(plan=>canReadPlan(state,session,plan,now));}
export function calendarCsv(calendar:CalendarResponse['calendar'],workspaceId:string,membershipId:string|null,exportedAt:string):string {
  return encodeCsv([['workspaceId','membershipId','revision','from','to','exportedAt','timeZone','id','kind','sourceId','entityId','houseId','title','date','status','sourceStatus','dateKind','origin','url'],...calendar.items.map(item=>[workspaceId,membershipId,calendar.revision,calendar.from,calendar.to,exportedAt,calendar.timeZone,item.id,item.kind,item.sourceId,item.entityId,item.houseId,item.title,item.date,item.status,item.sourceStatus,item.dateKind,item.origin,item.url])]);
}
