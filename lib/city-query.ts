import type { Entity, WorkspaceState } from './contracts.ts';
import type { WorkspaceSession } from './membership-contracts.ts';
import type { CityCriteria, CityFacets, CityObject, CityQueryResponse, CitySummary } from './city-query-contracts.ts';
import { createCityAccess } from './city-access.ts';
import { projectCityRelation } from './city-relations.ts';
import { getHouseNetworkValidity } from './house-network.ts';
import { aktauCalendarDay } from './work-inbox.ts';
import { ApiError } from './api-error.ts';
import { encodeCsv } from './record-export.ts';
import { createDataReviewIndex } from './data-review-status.ts';
import { cityGeography } from './city-geography.ts';
import { hasTrainingClassification, projectSyntheticMap } from './caspian-map.ts';

export const CITY_LIMITS={page:100,map:200,export:10_000,graphObjects:25_000,graphRecords:50_000,depth:4,nodes:200,edges:500,responseBytes:4_000_000};
const fields=['q','typeId','status','organizationId','hasWork','hasIncident','priority','incidentStatus','geo','bbox','workStatus','needsReview','incidentDue','layer'] as const;
const kinds=['objects','map','summary','object','relations','works'];
export function parseCityQuery(params:URLSearchParams) {
  const allowed=new Set(['kind','objectId','cursor','limit','format','expectedRevision','workspaceId','membershipId',...fields]);
  for(const key of params.keys())if(params.getAll(key).length!==1||!allowed.has(key))throw new ApiError(422,'CITY_QUERY','Проверьте параметры городской выборки.');
  const kind=params.get('kind')||'objects';if(!kinds.includes(kind))throw new ApiError(422,'CITY_QUERY','Неизвестный вид городской выборки.');
  const criteria:CityCriteria={};
  for(const key of fields){const value=params.get(key);if(value){if(value.length>(key==='q'?200:256)||/[\u0000-\u001f]/.test(value))throw new ApiError(422,'CITY_QUERY','Слишком длинный или недопустимый фильтр.');Object.assign(criteria,{[key]:value});}}
  if(criteria.status&&!['active','attention','planned','archived'].includes(criteria.status)||criteria.hasWork&&criteria.hasWork!=='1'||criteria.hasIncident&&criteria.hasIncident!=='1'||criteria.geo&&!['all','located','missing'].includes(criteria.geo))throw new ApiError(422,'CITY_QUERY','Недопустимый фильтр.');
  if(criteria.workStatus&&!['planned','in_progress','acceptance','completed'].includes(criteria.workStatus)||criteria.needsReview&&criteria.needsReview!=='1'||criteria.incidentDue&&!['overdue','soon'].includes(criteria.incidentDue)||criteria.layer&&!['passports','equipment'].includes(criteria.layer))throw new ApiError(422,'CITY_QUERY','Недопустимый фильтр рабочих сведений.');
  let bbox:number[]|null=null;
  if(criteria.bbox){bbox=criteria.bbox.split(',').map(Number);if(bbox.length!==4||bbox.some(n=>!Number.isFinite(n))||bbox[0]<-180||bbox[2]>180||bbox[1]<-90||bbox[3]>90||bbox[0]>=bbox[2]||bbox[1]>=bbox[3])throw new ApiError(422,'CITY_BOUNDS','Укажите запад, юг, восток, север WGS84.');}
  const max=kind==='map'?CITY_LIMITS.map:CITY_LIMITS.page,raw=params.get('limit'),limit=raw===null?(kind==='map'?200:25):Number(raw);
  if(!Number.isInteger(limit)||limit<1||limit>max||raw!==null&&!/^\d+$/.test(raw))throw new ApiError(422,'CITY_LIMIT',`Размер страницы от 1 до ${max}.`);
  const format=params.get('format')||'';if(format&&!['json','csv'].includes(format))throw new ApiError(422,'CITY_FORMAT','Формат JSON или CSV.');
  if(format&&(!['objects','map'].includes(kind)||params.has('cursor')))throw new ApiError(422,'CITY_FORMAT','Полная выгрузка поддерживает реестр объектов без курсора.');
  const objectId=params.get('objectId')||'';if(objectId.length>256)throw new ApiError(422,'CITY_QUERY','Объект недоступен.');
  const expected=params.get('expectedRevision'),expectedRevision=expected===null?null:Number(expected);
  if(expected!==null&&(!/^\d+$/.test(expected)||!Number.isSafeInteger(expectedRevision)))throw new ApiError(422,'CITY_QUERY','Некорректная ревизия выгрузки.');
  return {kind,criteria,bbox,limit,format,objectId,cursor:params.get('cursor')||'',expectedRevision};
}
async function digest(value:unknown):Promise<string>{return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value))))).map(v=>v.toString(16).padStart(2,'0')).join('');}
const order=(a:{id:string},b:{id:string})=>a.id<b.id?-1:a.id>b.id?1:0;
function cursorRead(cursor:string,key:string):number {
  if(!cursor)return 0;
  try{if(cursor.length>600)throw Error();const c=JSON.parse(atob(cursor.replace(/-/g,'+').replace(/_/g,'/')));if(c.v!==1||c.key!==key||!Number.isSafeInteger(c.offset)||c.offset<1||c.offset>50_000)throw Error();return c.offset;}catch{throw new ApiError(409,'CITY_CURSOR','Страница устарела или относится к другому контексту, фильтру либо ревизии. Начните реестр заново.');}
}
function cursorWrite(offset:number,key:string):string{return btoa(JSON.stringify({v:1,key,offset})).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');}
export async function buildCityQuery(state:WorkspaceState,session:WorkspaceSession,params:URLSearchParams,now=new Date().toISOString(),onSelection?:(ids:Set<string>)=>void):Promise<CityQueryResponse> {
  const query=parseCityQuery(params),read=createCityAccess(state,session,now),today=aktauCalendarDay(now),soon=new Date(Date.parse(today)+7*86400000).toISOString().slice(0,10);
  if(query.expectedRevision!==null&&query.expectedRevision!==state.revision)throw new ApiError(409,'CONFLICT','Сведения изменились. Обновите городскую выборку перед выгрузкой.');
  const byId=new Map(state.entities.map(e=>[e.id,e])),types=new Map(state.types.map(t=>[t.id,t]));
  const works=state.works.filter(w=>read(w.entityId,'works'));
  const activeWorks=new Map<string,number>();for(const w of works)if(w.status!=='completed')activeWorks.set(w.entityId,(activeWorks.get(w.entityId)||0)+1);
  const incidents=(state.cityIncidents||[]).filter(i=>
    (session.isOwner||i.organizationId===(session.membership?.organizationId||null))&&[i.entityId,...i.affectedEntityIds].every(id=>read(id,'works')));
  const activeIncidents=incidents.filter(i=>!['closed','cancelled'].includes(i.status));
  const incidentCounts=new Map<string,number>();for(const i of activeIncidents)for(const id of new Set([i.entityId,...i.affectedEntityIds]))incidentCounts.set(id,(incidentCounts.get(id)||0)+1);
  const organization=(e:Entity)=>{const id=e.createdByOrganizationId||null,org=id?byId.get(id):null;return org&&org.typeId==='organization'&&(read(org.id)||id===session.membership?.organizationId)?org:null;};
  const trainingFeatures = new Map(projectSyntheticMap(state,read,now).features.map(feature => [feature.entityId,feature]));
  const all=state.entities.filter(e=>read(e.id)).map((e):CityObject=>{
    const org=organization(e),type=types.get(e.typeId),geo=cityGeography(e,type,read),feature=trainingFeatures.get(e.id);
    const syntheticSource=geo.source?.startsWith('synthetic:') === true;
    const datasetKind=hasTrainingClassification(e,type,read)?'training':feature?.datasetKind;
    return {
      id:e.id,name:e.name,typeId:e.typeId,typeLabel:type?.label||e.typeId,status:e.status,address:e.address,source:e.source,updatedAt:e.updatedAt,
      coordinates:syntheticSource || datasetKind === 'training' ? feature?.coordinates ?? null : geo.coordinates,
      geoSource:syntheticSource || datasetKind === 'training' ? feature?.id ?? null : geo.source,
      ...(datasetKind?{datasetKind}:{}),
      activeWorkCount:activeWorks.get(e.id)||0,activeIncidentCount:incidentCounts.get(e.id)||0,organizationId:org?.id||null,organizationName:org?.name||null,
    };
  });
  // Organization filtering uses explicit authorized facts, never geographic
  // proximity or the union of technical memberships. A creator is labelled as
  // such in the card; maintenance remains a dated relation with its own basis.
  const organizationObjects=new Map<string,Set<string>>(),organizationNames=new Map<string,string>();
  const addOrganization=(entityId:string,id:string|null|undefined)=>{const org=id?byId.get(id):null;if(!org||org.typeId!=='organization'||!read(org.id)&&id!==session.membership?.organizationId)return;const set=organizationObjects.get(id!)||new Set<string>();set.add(entityId);organizationObjects.set(id!,set);organizationNames.set(id!,org.name);};
  for(const e of all)addOrganization(e.id,e.organizationId);
  for(const w of works)addOrganization(w.entityId,w.contractorId);
  for(const i of incidents)for(const id of [i.entityId,...i.affectedEntityIds])addOrganization(id,i.organizationId);
  for(const r of state.relations)if(r.type==='maintains'&&projectCityRelation(r,read)&&['current','undated'].includes(getHouseNetworkValidity(r,today))){if(byId.get(r.fromId)?.typeId==='organization')addOrganization(r.toId,r.fromId);if(byId.get(r.toId)?.typeId==='organization')addOrganization(r.fromId,r.toId);}
  const facets:CityFacets={types:[],statuses:[],organizations:[],incidentStatuses:[...new Set(incidents.map(i=>i.status))].sort(),priorities:[...new Set(incidents.map(i=>i.priority))].sort()};
  facets.types=[...new Map(all.map(e=>[e.typeId,{id:e.typeId,label:e.typeLabel}])).values()].sort(order);
  facets.statuses=[...new Set(all.map(e=>e.status))].sort();facets.organizations=[...organizationNames].map(([id,name])=>({id,name})).sort(order);
  const c=query.criteria;
  const countedWorks=works.filter(w=>!c.organizationId||w.contractorId===c.organizationId);
  const matchedActiveWorks=new Set(countedWorks.filter(w=>w.status!=='completed').map(w=>w.entityId));
  const workIds=new Set(countedWorks.filter(w=>!c.workStatus||w.status===c.workStatus).map(w=>w.entityId));
  const reviews=createDataReviewIndex(state),needsReview=new Set<string>();
  for(const e of all)for(const section of reviews.sectionsFor(e.id))if(read(e.id,section)&&['changed','overdue','needs_update','unavailable'].includes(reviews.freshnessFor(e.id,section,now).status))needsReview.add(e.id);
  // Unknown IDs never produce a revealing validation error, count or label.
  const incidentMatches=(i:typeof incidents[number])=>(!c.organizationId||i.organizationId===c.organizationId)&&(!c.priority||i.priority===c.priority)&&(!c.incidentStatus||i.status===c.incidentStatus)&&(!c.incidentDue||!['closed','cancelled'].includes(i.status)&&!!i.dueDate&&(c.incidentDue==='overdue'?i.dueDate<today:i.dueDate>=today&&i.dueDate<=soon));
  const matchedActiveIncidents=new Set(activeIncidents.filter(incidentMatches).flatMap(i=>[i.entityId,...i.affectedEntityIds]));
  const selectedIncidents=new Set(incidents.filter(incidentMatches).flatMap(i=>[i.entityId,...i.affectedEntityIds]));
  const selected=all.filter(e=>(!c.q||`${e.name} ${e.address} ${e.typeLabel} ${e.source}`.toLocaleLowerCase('ru').includes(c.q.toLocaleLowerCase('ru')))&&(!c.typeId||e.typeId===c.typeId)&&(!c.status||e.status===c.status)&&(!c.organizationId||organizationObjects.get(c.organizationId)?.has(e.id))&&(!c.hasWork||matchedActiveWorks.has(e.id))&&(!c.hasIncident||matchedActiveIncidents.has(e.id))&&(!c.priority&&!c.incidentStatus&&!c.incidentDue||selectedIncidents.has(e.id))&&(!c.workStatus||workIds.has(e.id))&&(!c.needsReview||needsReview.has(e.id))&&(!c.layer||(c.layer==='passports'?['building','geo_building'].includes(e.typeId):['network','equipment','meter','lift','hop_network_asset','hop_meter_point','hop_lift_asset'].includes(e.typeId)))&&(c.geo!=='located'||!!e.coordinates)&&(c.geo!=='missing'||!e.coordinates)&&(!query.bbox||!!e.coordinates&&e.coordinates[0]>=query.bbox[0]&&e.coordinates[1]>=query.bbox[1]&&e.coordinates[0]<=query.bbox[2]&&e.coordinates[1]<=query.bbox[3]));
  const ids=new Set(selected.map(e=>e.id)),filteredIncidents=activeIncidents.filter(i=>[i.entityId,...i.affectedEntityIds].some(id=>ids.has(id))&&incidentMatches(i));
  onSelection?.(ids);
  const byStatus:Record<string,number>={},byPriority:Record<string,number>={};for(const i of filteredIncidents){byStatus[i.status]=(byStatus[i.status]||0)+1;byPriority[i.priority]=(byPriority[i.priority]||0)+1;}
  const summary:CitySummary={visibleObjects:selected.length,locatedObjects:selected.filter(e=>e.coordinates).length,missingObjects:selected.filter(e=>!e.coordinates).length,activeIncidents:filteredIncidents.length,overdueIncidents:filteredIncidents.filter(i=>i.dueDate&&i.dueDate<today).length,soonIncidents:filteredIncidents.filter(i=>i.dueDate&&i.dueDate>=today&&i.dueDate<=soon).length,inProgressWorks:countedWorks.filter(w=>ids.has(w.entityId)&&(!c.workStatus||w.status===c.workStatus)&&w.status==='in_progress').length,awaitingReview:countedWorks.filter(w=>ids.has(w.entityId)&&(!c.workStatus||w.status===c.workStatus)&&w.status==='acceptance').length,objectsWithIncidents:selected.filter(e=>matchedActiveIncidents.has(e.id)).length,needsReview:selected.filter(e=>needsReview.has(e.id)).length,byStatus,byPriority};
  const trainingObjects=selected.filter(item=>item.datasetKind).length;
  if(trainingObjects){summary.trainingObjects=trainingObjects;summary.operationalObjects=selected.length-trainingObjects;}
  const workItems=countedWorks.filter(w=>ids.has(w.entityId)&&(!c.workStatus||w.status===c.workStatus)).sort(order).map(w=>({id:w.id,entityId:w.entityId,title:w.title,status:w.status,dueDate:w.dueDate}));
  const key=await digest({workspace:session.workspaceId,principal:session.principalId,membership:session.membership,revision:state.revision,today,kind:query.kind,criteria:c,limit:query.limit,objectId:query.objectId}),offset=cursorRead(query.cursor,key);
  const ordered=(query.kind==='map'?selected.filter(e=>e.coordinates):selected).sort(order);
  if(offset>(query.kind==='works'?workItems.length:ordered.length))throw new ApiError(409,'CITY_CURSOR','Страница устарела. Начните реестр заново.');
  if(query.format&&ordered.length>CITY_LIMITS.export)throw new ApiError(422,'CITY_EXPORT_LIMIT','Полная выгрузка превышает 10000 объектов. Сузьте фильтры и выгрузите отдельные непересекающиеся наборы.');
  const response:CityQueryResponse={revision:state.revision,today,timeZone:'Asia/Oral',scope:'Доступная часть пространства; отсутствие сведений не означает исправность',criteria:c,items:query.kind==='summary'?[]:ordered.slice(query.format?0:offset,query.format?undefined:offset+query.limit),nextCursor:!query.format&&query.kind!=='summary'&&offset+query.limit<ordered.length?cursorWrite(offset+query.limit,key):null,facets,summary,limits:CITY_LIMITS};
  if(query.kind==='works'){response.items=[];response.workItems=workItems.slice(offset,offset+query.limit);response.nextCursor=offset+query.limit<workItems.length?cursorWrite(offset+query.limit,key):null;}
  if(['object','relations'].includes(query.kind)){
    const item=all.find(e=>e.id===query.objectId);if(!item)throw new ApiError(404,'CITY_OBJECT','Объект недоступен.');
    response.item=item;response.items=[];response.nextCursor=null;
    response.works=works.filter(w=>w.entityId===item.id).sort(order).map(w=>({id:w.id,title:w.title,status:w.status,dueDate:w.dueDate}));
    response.incidents=incidents.filter(i=>i.entityId===item.id||i.affectedEntityIds.includes(item.id)).sort(order).map(i=>({id:i.id,title:i.title,status:i.status,priority:i.priority}));
    if(response.works.length>200||response.incidents.length>200)throw new ApiError(422,'CITY_DETAIL_LIMIT','У объекта более 200 дел. Откройте отфильтрованный реестр.');
    const relations=state.relations.flatMap(r=>{const projected=projectCityRelation(r,read);return projected?[{...projected,validity:getHouseNetworkValidity(projected,today)}]:[];});
    const adjacency=new Map<string,typeof relations>();for(const r of relations)for(const id of [r.fromId,r.toId]){const list=adjacency.get(id)||[];list.push(r);adjacency.set(id,list);}
    const found=new Map<string,typeof relations[number]>(),visited=new Set([item.id]),queue=[{id:item.id,depth:0}];let truncated=false;
    for(let index=0;index<queue.length;index++){
      const node=queue[index];for(const edge of adjacency.get(node.id)||[]){
        if(found.has(edge.id))continue;if(found.size>=CITY_LIMITS.edges){truncated=true;continue;}
        const other=edge.fromId===node.id?edge.toId:edge.fromId;
        if(!visited.has(other)){if(visited.size>=CITY_LIMITS.nodes){truncated=true;continue;}visited.add(other);if(query.kind==='relations'&&node.depth<CITY_LIMITS.depth-1)queue.push({id:other,depth:node.depth+1});else if(query.kind==='relations'&&(adjacency.get(other)||[]).some(r=>r.id!==edge.id))truncated=true;}
        found.set(edge.id,edge);
      }
    }
    response.relations=[...found.values()].sort(order);response.nodes=all.filter(e=>visited.has(e.id));response.truncated=truncated;
  }
  return response;
}
export function cityResponse(value:CityQueryResponse,params:URLSearchParams):Response {
  const format=params.get('format');let body:string,contentType='application/json; charset=utf-8';
  if(format==='csv'){
    const includesTraining=value.items.some(item=>item.datasetKind);
    const trainingHeader=includesTraining?['datasetKind','datasetLabel']:[];
    body=encodeCsv([['revision','calendarDate','timeZone','scope','criteria','id','name','type','status','longitude','latitude','source','updatedAt','activeWorks','activeIncidents',...trainingHeader],...value.items.map(e=>[String(value.revision),value.today,value.timeZone,value.scope,JSON.stringify(value.criteria),e.id,e.name,e.typeLabel,e.status,e.coordinates?.[0]??'',e.coordinates?.[1]??'',e.source,e.updatedAt,e.activeWorkCount,e.activeIncidentCount,...(includesTraining?[e.datasetKind??'operational',e.datasetKind?'Учебные данные':'Рабочие данные']:[])])]);contentType='text/csv; charset=utf-8';
  }else body=JSON.stringify(value);
  if(new TextEncoder().encode(body).byteLength>CITY_LIMITS.responseBytes)throw new ApiError(422,'CITY_RESPONSE_LIMIT','Ответ превышает 4 МБ. Сузьте фильтры или размер страницы; результат не обрезается.');
  return new Response(body,{headers:{'Content-Type':contentType,'Cache-Control':'private, no-store','X-Qala-Revision':String(value.revision),...(format?{'Content-Disposition':`attachment; filename="qala-city-r${value.revision}.${format}"`}:{})}});
}
