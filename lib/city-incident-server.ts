import { env } from 'cloudflare:workers';
import type { WorkspaceState, WorkOrder } from './contracts';
import type { WorkspaceMembership, WorkspaceSession } from './membership-contracts';
import type { CityIncident, IncidentResponse } from './city-incident-contracts';
import { database } from './repository';
import type { SqlDatabase } from './membership-store';
import { loadWorkTeamMemberships } from './work-team-store';
import { loadCityGraph } from './city-query-store';
import { createCityAccess } from './city-access';
import { buildCityQuery } from './city-query';
import { ApiError } from './api-error';
import { canReadIncident, INCIDENT_LIMITS, incidentInbox, incidentInput, incidentObjectIds, incidentParticipants, incidentPermissions, projectIncident } from './city-incidents';
import { currentParticipantId } from './work-participants';
import { aktauCalendarDay } from './work-inbox';
import { permitted } from './workspace-policy';
import { SERVICE_TYPE_IDS } from './service-workflow';
import { encodeCsv } from './record-export';

export async function incidentMembers(state:WorkspaceState,session:WorkspaceSession,entityId:string,now:string):Promise<WorkspaceMembership[]>{
  const work:WorkOrder={id:'incident-roster',entityId,title:'Участники случая',description:'',status:'planned',priority:'normal',contractorId:null,dueDate:'',plannedAmount:null,actualAmount:0,acceptedAt:null,source:'',version:1};
  return loadWorkTeamMemberships(database() as unknown as SqlDatabase,{...state,works:[work]},session,work.id,now);
}
/** One narrow read attempt: the GET brackets this entire load and its response
 * with consistentIncidentRead. A changed revision/authority discards all of it.
 * No unrelated correspondence, bank module or R2 body is loaded. */
export async function loadIncidentReadState(session:WorkspaceSession,selectedId:string):Promise<WorkspaceState>{
  const state=await loadCityGraph(session.workspaceId),db=database(),participantId=currentParticipantId(session);
  const events=await db.batch<{payload:string;collection:string}>([
    db.prepare("SELECT payload,'cityIncidentEvents' collection FROM module_records WHERE workspace_id=? AND collection='cityIncidentEvents' AND EXISTS (SELECT 1 FROM json_each(json_extract(payload,'$.recipientIds')) WHERE value=?) ORDER BY id LIMIT 100001").bind(session.workspaceId,participantId),
    db.prepare("SELECT payload,'cityIncidentReceipts' collection FROM module_records WHERE workspace_id=? AND collection='cityIncidentReceipts' AND json_extract(payload,'$.participantId')=? ORDER BY id LIMIT 100001").bind(session.workspaceId,participantId),
  ]);
  if(events.some(result=>result.results.length>100_000))throw new ApiError(422,'INCIDENT_NOTICE_LIMIT','Журнал уведомлений превышает 100000 записей. Частичная выдача не используется.');
  for(const result of events)for(const row of result.results){const key=row.collection as 'cityIncidentEvents';((state[key]||=[]) as unknown[]).push(JSON.parse(row.payload));}
  if(selectedId){
    const raw=await db.prepare("SELECT payload FROM module_records WHERE workspace_id=? AND collection='cityIncidents' AND id=?").bind(session.workspaceId,selectedId).first<{payload:string}>();
    if(!raw)throw new ApiError(404,'INCIDENT_ACCESS','Случай недоступен.');
    const selected=JSON.parse(raw.payload) as CityIncident;
    if(!canReadIncident(state,session,selected))throw new ApiError(404,'INCIDENT_ACCESS','Случай недоступен.');
    state.cityIncidents=(state.cityIncidents||[]).map(record=>record.id===selected.id?selected:record);
    const reportIds=selected.closures.flatMap(closure=>closure.works.flatMap(work=>work.reportId?[work.reportId]:[]));
    const reports=await db.prepare("SELECT payload FROM module_records WHERE workspace_id=? AND collection='workReports' AND id IN (SELECT value FROM json_each(?)) LIMIT 10001").bind(session.workspaceId,JSON.stringify(reportIds)).all<{payload:string}>();
    if(reports.results.length>10_000)throw new ApiError(422,'INCIDENT_DETAIL_LIMIT','Слишком много связанных отчётов.');
    state.workReports=reports.results.map(row=>JSON.parse(row.payload));
    const documentIds=[...new Set([...selected.documentIds,...selected.history.flatMap(entry=>entry.input.documentIds),...selected.closures.flatMap(closure=>closure.documentIds),...(state.workReports||[]).flatMap(report=>[...report.documentIds,...report.rounds.flatMap(round=>[...round.snapshot.documentIds,...(round.acceptanceDocumentId?[round.acceptanceDocumentId]:[])])])])];
    if(documentIds.length>10_000)throw new ApiError(422,'INCIDENT_DETAIL_LIMIT','Слишком много исторических документов.');
    const rows=await db.prepare("SELECT payload FROM module_records WHERE workspace_id=? AND collection='documents' AND id IN (SELECT value FROM json_each(?)) LIMIT 10001").bind(session.workspaceId,JSON.stringify(documentIds)).all<{payload:string}>();state.documents=rows.results.map(row=>JSON.parse(row.payload));
    if(selected.sourceRequestId){const request=await db.prepare("SELECT payload FROM module_records WHERE workspace_id=? AND collection='requests' AND id=?").bind(session.workspaceId,selected.sourceRequestId).first<{payload:string}>();if(request)state.requests=[JSON.parse(request.payload)];}
  }
  return state;
}
const cityFields=['q','typeId','status','organizationId','hasWork','hasIncident','priority','incidentStatus','geo','bbox','workStatus','needsReview','incidentDue','layer'];
async function digest(value:unknown):Promise<string>{return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value))))).map(n=>n.toString(16).padStart(2,'0')).join('');}
function readCursor(value:string,key:string):number{if(!value)return 0;try{if(value.length>600)throw Error();const c=JSON.parse(atob(value.replace(/-/g,'+').replace(/_/g,'/')));if(c.v!==1||c.key!==key||!Number.isSafeInteger(c.offset)||c.offset<1||c.offset>INCIDENT_LIMITS.incidents)throw Error();return c.offset;}catch{throw new ApiError(409,'INCIDENT_CURSOR','Страница устарела или относится к другому контексту, области, фильтрам либо ревизии. Начните реестр заново.');}}
function cursor(offset:number,key:string):string{return btoa(JSON.stringify({v:1,offset,key})).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');}
export async function incidentResponse(state:WorkspaceState,session:WorkspaceSession,params:URLSearchParams,now=new Date().toISOString(),members?:WorkspaceMembership[]):Promise<IncidentResponse>{
  const allowed=new Set(['id','entityId','objectId','search','active','due','cursor','limit','format','expectedRevision','workspaceId','membershipId','inboxCursor','inboxLimit','inboxRead',...cityFields]);
  for(const key of params.keys())if(params.getAll(key).length!==1||!allowed.has(key)||String(params.get(key)).length>600)throw new ApiError(422,'INCIDENT_QUERY','Проверьте параметры реестра случаев.');
  const status=params.get('incidentStatus')||(params.get('status')&&['registered','assigned','in_progress','review','closed','cancelled'].includes(params.get('status')!)?params.get('status')!:''),priority=params.get('priority')||'',search=params.get('search')||'',entityId=params.get('entityId')||params.get('objectId')||'',organizationId=params.get('organizationId')||'',active=params.get('active')||'',due=params.get('incidentDue')||params.get('due')||'';
  if(status&&!['registered','assigned','in_progress','review','closed','cancelled'].includes(status)||priority&&!['low','normal','high','critical'].includes(priority)||active&&active!=='1'||due&&!['overdue','soon'].includes(due)||search.length>200)throw new ApiError(422,'INCIDENT_QUERY','Проверьте состояние, приоритет и поиск.');
  const rawLimit=params.get('limit'),limit=rawLimit===null?25:Number(rawLimit);if(!Number.isInteger(limit)||limit<1||limit>100||rawLimit!==null&&!/^\d+$/.test(rawLimit))throw new ApiError(422,'INCIDENT_LIMIT','Размер страницы от 1 до 100.');
  const inboxLimit=params.get('inboxLimit');if(inboxLimit!==null&&!/^[1-9]\d{0,2}$/.test(inboxLimit))throw new ApiError(422,'INCIDENT_INBOX_QUERY','Проверьте размер страницы личных уведомлений.');
  const expected=params.get('expectedRevision');if(expected!==null&&(!/^\d+$/.test(expected)||!Number.isSafeInteger(Number(expected))))throw new ApiError(422,'INCIDENT_QUERY','Некорректная ревизия выгрузки.');
  if(expected!==null&&Number(expected)!==state.revision)throw new ApiError(409,'CONFLICT','Сведения изменились. Обновите реестр перед выгрузкой.');
  const selectedId=params.get('id')||'',read=createCityAccess(state,session,now),today=aktauCalendarDay(now),soon=new Date(Date.parse(today)+7*86400000).toISOString().slice(0,10);
  const readable=(state.cityIncidents||[]).filter(record=>(session.isOwner||record.organizationId===session.membership?.organizationId)&&incidentObjectIds(record).every(id=>read(id,'works')));
  const selected=selectedId?readable.find(record=>record.id===selectedId):undefined;if(selectedId&&!selected)throw new ApiError(404,'INCIDENT_ACCESS','Случай недоступен.');
  let selectedObjects:Set<string>|undefined;
  if(cityFields.some(key=>params.has(key)&&!(key==='status'&&status))){const cityParams=new URLSearchParams({kind:'summary'});for(const field of cityFields){const value=params.get(field);if(value&&!(field==='status'&&status))cityParams.set(field,value);}await buildCityQuery(state,session,cityParams,now,ids=>{selectedObjects=ids;});}
  const filtered=readable.filter(record=>(!entityId||incidentObjectIds(record).includes(entityId))&&(!organizationId||record.organizationId===organizationId)&&(!status||record.status===status)&&(!priority||record.priority===priority)&&(!(active||params.get('hasIncident')==='1')||!['closed','cancelled'].includes(record.status))&&(!search||`${record.number} ${record.title} ${record.description} ${record.category}`.toLocaleLowerCase('ru').includes(search.toLocaleLowerCase('ru')))&&(!due||!['closed','cancelled'].includes(record.status)&&!!record.dueDate&&(due==='overdue'?record.dueDate<today:record.dueDate>=today&&record.dueDate<=soon))&&(!selectedObjects||incidentObjectIds(record).some(id=>selectedObjects!.has(id)))).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  const format=params.get('format');if(format&&!['json','csv'].includes(format)||format&&params.has('cursor'))throw new ApiError(422,'INCIDENT_FORMAT','Полная выгрузка JSON/CSV не принимает курсор.');
  if(format&&filtered.length>INCIDENT_LIMITS.incidents)throw new ApiError(422,'INCIDENT_EXPORT_LIMIT','Выгрузка превышает 10000 случаев. Сузьте фильтры.');
  const key=await digest({workspace:session.workspaceId,principal:session.principalId,membership:session.membership,revision:state.revision,today,params:[...params].filter(([name])=>!['cursor','id','inboxCursor','inboxLimit','inboxRead'].includes(name)).sort(),limit}),offset=readCursor(params.get('cursor')||'',key);
  if(offset>filtered.length)throw new ApiError(409,'INCIDENT_CURSOR','Страница больше не соответствует снимку.');
  const page=format?filtered:filtered.slice(offset,offset+limit),items=page.map(record=>({...projectIncident(state,session,record,now),history:[],closures:[]}));
  const main=selected?.entityId||entityId,optionsInput=selected||(main&&read(main,'works')?incidentInput({organizationId:organizationId||session.membership?.organizationId||state.entities.find(entity=>entity.typeId==='organization'&&entity.status!=='archived')?.id||'',entityId:main,affectedEntityIds:[],category:'Обслуживание',priority:'normal',title:'Новый случай',description:'Подготовка регистрации',discoveredAt:now,dueDate:null,source:'Ручная регистрация',documentIds:[]}):undefined);
  let participants:IncidentResponse['options']['participants']=[];
  if(optionsInput&&incidentPermissions(state,session,{...optionsInput,id:'options',number:'',workspaceId:session.workspaceId,version:1,status:'registered',registeredAt:now,updatedAt:now,responsibleId:null,responsibleLabel:null,reviewerId:null,reviewerLabel:null,works:[],history:[],closures:[]},now).assign)participants=incidentParticipants(state,session,optionsInput,members||await incidentMembers(state,session,optionsInput.entityId,now),now);
  const organizations=state.entities.filter(entity=>entity.typeId==='organization'&&entity.status!=='archived'&&(session.isOwner||entity.id===session.membership?.organizationId)).map(entity=>entity.id);
  if(organizations.length>1000)throw new ApiError(422,'INCIDENT_OPTIONS_LIMIT','Уточните набор организаций.');
  const byId=new Map(state.entities.map(entity=>[entity.id,entity]));
  const house=(id:string):string|null=>{let entity=byId.get(id);const seen=new Set<string>();while(entity&&!seen.has(entity.id)){if(['building','geo_building'].includes(entity.typeId))return entity.id;seen.add(entity.id);entity=entity.parentId?byId.get(entity.parentId):undefined;}return null;};
  const mainHouse=main?house(main):null;
  const templateInScope=(id:string):boolean=>{if(mainHouse)return house(id)===mainHouse;if(house(id))return false;const seen=new Set<string>();let entity=byId.get(id);while(entity&&!seen.has(entity.id)){if(entity.id===main)return true;seen.add(entity.id);entity=entity.parentId?byId.get(entity.parentId):undefined;}return false;};
  const templates=main?state.entities.filter(entity=>entity.status!=='archived'&&SERVICE_TYPE_IDS.has(entity.typeId)&&read(entity.id,'utilities')&&templateInScope(entity.id)&&(session.isOwner||!entity.createdByOrganizationId||entity.createdByOrganizationId===session.membership?.organizationId)).map(entity=>({id:entity.id,name:entity.name})):[];
  if(templates.length>1000)throw new ApiError(422,'INCIDENT_OPTIONS_LIMIT','В области более 1000 шаблонов. Уточните закрепление доступа.');
  return{revision:state.revision,generatedAt:now,date:today,scope:'Доступная часть пространства; случай виден только при доступе ко всем его объектам. Отсутствие сведений не означает исправность.',items,selected:selected?projectIncident(state,session,selected,now):null,page:{limit,total:filtered.length,nextCursor:!format&&offset+limit<filtered.length?cursor(offset+limit,key):null},permissions:Object.fromEntries([...page,...(selected?[selected]:[])].map(record=>[record.id,incidentPermissions(state,session,record,now)])),options:{entityIds:main&&permitted(state,session,main,'works','edit',now)?[main]:[],organizationIds:organizations,templates,participants},inbox:incidentInbox(state,session,now,{cursor:params.get('inboxCursor')||'',limit:Number(params.get('inboxLimit')||200),read:(params.get('inboxRead')||'all') as 'all'|'read'|'unread'})};
}
/** Verify originals exist before any CAS. The link never changes R2 visibility. */
export async function assertIncidentOriginals(state:WorkspaceState,documentIds:string[]):Promise<void>{
  for(const id of new Set(documentIds)){const document=state.documents.find(document=>document.id===id);if(!env.BUCKET||!document?.fileKey||!await env.BUCKET.head(document.fileKey))throw new ApiError(422,'INCIDENT_ORIGINAL','Выбранный оригинал отсутствует. Загрузите доступный файл через «Документы».');}
}
export function boundedIncidentResponse(value:IncidentResponse,params=new URLSearchParams()):Response{
  const format=params.get('format');let body:string,contentType='application/json; charset=utf-8';
  const criteria=Object.fromEntries([...params].filter(([key])=>!['workspaceId','membershipId','format','id','cursor','limit','expectedRevision'].includes(key)&&!key.startsWith('inbox')));
  if(format==='csv'){body=encodeCsv([['revision','calendarDate','scope','criteria','id','number','organizationId','entityId','affectedEntityIds','category','priority','title','description','discoveredAt','dueDate','status','version','source'],...value.items.map(record=>[value.revision,value.date,value.scope,JSON.stringify(criteria),record.id,record.number,record.organizationId,record.entityId,record.affectedEntityIds.join('|'),record.category,record.priority,record.title,record.description,record.discoveredAt,record.dueDate||'',record.status,record.version,record.source])]);contentType='text/csv; charset=utf-8';}
  else body=JSON.stringify(format?{revision:value.revision,date:value.date,scope:value.scope,criteria,items:value.items,selected:value.selected}:value);
  if(new TextEncoder().encode(body).byteLength>INCIDENT_LIMITS.responseBytes)throw new ApiError(422,'INCIDENT_RESPONSE_LIMIT','Ответ превышает 4 МБ. Сузьте фильтры или размер страницы; изменения не сохранены, частичный результат не выдаётся.');
  return new Response(body,{headers:{'Content-Type':contentType,'Cache-Control':'private, no-store','X-Qala-Revision':String(value.revision),...(format?{'Content-Disposition':`attachment; filename="qala-incidents-r${value.revision}.${format}"`}:{})}});
}
