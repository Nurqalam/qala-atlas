import type { WorkspaceState, WorkOrder, WorkTeamParticipant, StoredRecordVisitor } from './contracts.ts';
import type { WorkspaceMembership, WorkspaceSession } from './membership-contracts.ts';
import type { CityIncident, IncidentClosure, IncidentCommand, IncidentInput, IncidentPermissions, IncidentNotice, IncidentStatus, IncidentInbox, IncidentInboxQuery } from './city-incident-contracts.ts';
import { ApiError } from './api-error.ts';
import { authorizeMutation, canReadDocument, canReadWorkReport, permitted } from './workspace-policy.ts';
import { applyMutation } from './domain.ts';
import { applyWorkAssignment, isCurrentTeamMember, participantSession } from './work-responsibility.ts';
import { currentParticipantId } from './work-participants.ts';
import { canReadRequest } from './requests.ts';
import { validCalendarDate } from './recurring-plans.ts';
import { SERVICE_TYPE_IDS } from './service-workflow.ts';
import { createCityAccess } from './city-access.ts';
import { aktauCalendarDay } from './work-inbox.ts';
import { participantLabel } from './participant-labels.ts';

export const INCIDENT_LIMITS = Object.freeze({affected:50,documents:24,history:100,works:100,incidents:10_000,commands:100_000,responseBytes:4_000_000,bodyBytes:64_000,storageBytes:900_000,page:25,team:1000});
const inputKeys=['organizationId','entityId','affectedEntityIds','category','priority','title','description','discoveredAt','dueDate','source','documentIds'] as const;
const statuses:IncidentStatus[]=['registered','assigned','in_progress','review','closed','cancelled'];
function invalid(message:string,code='INCIDENT_VALIDATION'):never {throw new ApiError(422,code,message);}
function text(value:unknown,max:number,label:string,min=1):string {if(typeof value!=='string'||value.trim().length<min||value.length>max||value.includes('\0'))invalid(`${label}: от ${min} до ${max} символов.`);return value.trim();}
function object(value:unknown,keys:readonly string[]):asserts value is Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value))||Object.keys(value).some(key=>!keys.includes(key)))invalid('Неизвестные параметры команды.');}
function ids(value:unknown,max:number,label:string):string[]{if(!Array.isArray(value)||value.length>max||new Set(value).size!==value.length)invalid(`${label}: до ${max} различных записей.`);return value.map(id=>text(id,180,label));}
export function incidentInput(value:unknown):IncidentInput {
  object(value,inputKeys);const p=value as unknown as IncidentInput;
  const result:IncidentInput={organizationId:text(p.organizationId,180,'Организация'),entityId:text(p.entityId,180,'Основной объект'),affectedEntityIds:ids(p.affectedEntityIds,INCIDENT_LIMITS.affected,'Затронутые объекты'),category:text(p.category,100,'Категория'),priority:p.priority,title:text(p.title,180,'Название'),description:text(p.description,5000,'Описание'),discoveredAt:text(p.discoveredAt,40,'Дата обнаружения'),dueDate:p.dueDate,source:text(p.source,1500,'Источник / основание'),documentIds:ids(p.documentIds,INCIDENT_LIMITS.documents,'Документы')};
  if(!['low','normal','high','critical'].includes(result.priority))invalid('Выберите приоритет.');
  if(result.affectedEntityIds.includes(result.entityId))invalid('Основной объект уже включён в охват случая. Не дублируйте его в затронутых.');
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.test(result.discoveredAt)||!validCalendarDate(result.discoveredAt.slice(0,10))||!Number.isFinite(Date.parse(result.discoveredAt)))invalid('Укажите существующую дату обнаружения с часовым поясом.');
  result.discoveredAt=new Date(result.discoveredAt).toISOString();
  if(result.dueDate!==null&&!validCalendarDate(result.dueDate))invalid('Проверьте внутренний плановый срок.');
  return result;
}
export function validateIncidentCommand(value:unknown):IncidentCommand {
  if(!value||typeof value!=='object'||Array.isArray(value))invalid('Ожидается команда случая.');
  const common=['action','key','revision','id','version'];
  const keys:Record<string,string[]>={register:['action','key','revision','input','sourceRequestId'],update:[...common,'input'],assign:[...common,'responsibleId','reviewerId','reason'],start:[...common,'reason'],review:[...common,'reason'],return:[...common,'reason'],close:[...common,'reason','confirmation','documentIds'],reopen:[...common,'reason'],cancel:[...common,'reason'],'create-work':[...common,'templateId','title','description','dueDate','executorId','reviewerId','required','reason'],read:['action','id','read']};
  const action=String((value as {action?:unknown}).action);if(!keys[action])invalid('Неизвестное действие случая.');object(value,keys[action]);
  const c=value as unknown as IncidentCommand;
  if(c.action==='read'){text(c.id,220,'Уведомление');if(typeof c.read!=='boolean')invalid('Проверьте отметку прочтения.');return c;}
  text(c.key,180,'Ключ команды',8);if(!Number.isSafeInteger(c.revision)||c.revision<0)invalid('Проверьте ревизию.');
  if(c.action==='register'||c.action==='update')incidentInput(c.input);
  if(c.action==='register'){if(c.sourceRequestId!==undefined)text(c.sourceRequestId,180,'Обращение');}
  else {text(c.id,180,'Случай');if(!Number.isSafeInteger(c.version)||c.version<1)invalid('Проверьте версию случая.');}
  // These transitions are decisions by a person. Missing input must not be
  // replaced with a generic history label, even when a caller omits the key.
  if(['assign','start','review','return','close','reopen','cancel','create-work'].includes(c.action))text((c as {reason?:unknown}).reason,1500,'Основание',3);
  if(c.action==='assign'){text(c.responsibleId,180,'Ответственный');if(c.reviewerId!==null)text(c.reviewerId,180,'Проверяющий');}
  if(c.action==='close'){text(c.reason,1500,'Основание завершения',10);text(c.confirmation,1500,'Подтверждение результата',10);ids(c.documentIds,INCIDENT_LIMITS.documents,'Документы');}
  if(c.action==='create-work'){text(c.templateId,180,'Шаблон');text(c.title,180,'Название');text(c.description,5000,'Описание');text(c.executorId,180,'Исполнитель');text(c.reviewerId,180,'Проверяющий');if(!validCalendarDate(c.dueDate)||typeof c.required!=='boolean')invalid('Проверьте срок и обязательность работы.');}
  return c;
}
export function incidentObjectIds(record:Pick<IncidentInput,'entityId'|'affectedEntityIds'>):string[]{return [record.entityId,...record.affectedEntityIds];}
/** A single selected membership must read the entire case. No cross-organization union. */
export function canReadIncident(state:WorkspaceState,session:WorkspaceSession,record:Pick<IncidentInput,'organizationId'|'entityId'|'affectedEntityIds'>,now=new Date().toISOString()):boolean {
  return (session.isOwner||record.organizationId===session.membership?.organizationId)&&incidentObjectIds(record).every(id=>permitted(state,session,id,'works','read',now));
}
function canManage(state:WorkspaceState,session:WorkspaceSession,record:IncidentInput,now:string):boolean {
  return canReadIncident(state,session,record,now)&&(session.isOwner||['manager','operator'].includes(session.membership?.role||''))&&incidentObjectIds(record).every(id=>permitted(state,session,id,'works','edit',now));
}
function isResponsible(session:WorkspaceSession,record:CityIncident):boolean {return session.isOwner||record.responsibleId===currentParticipantId(session);}
function canClose(state:WorkspaceState,session:WorkspaceSession,record:CityIncident,now:string):boolean {return canManage(state,session,record,now)&&(session.isOwner||record.reviewerId===currentParticipantId(session))&&incidentObjectIds(record).every(id=>permitted(state,session,id,'works','accept',now));}
export function incidentPermissions(state:WorkspaceState,session:WorkspaceSession,record:CityIncident,now=new Date().toISOString()):IncidentPermissions {
  const manage=canManage(state,session,record,now),live=!['closed','cancelled'].includes(record.status),act=canReadIncident(state,session,record,now)&&isResponsible(session,record)&&incidentObjectIds(record).every(id=>permitted(state,session,id,'works','edit',now));
  return {update:manage&&live,assign:manage&&['registered','assigned','in_progress','review'].includes(record.status),start:act&&record.status==='assigned',review:act&&record.status==='in_progress',return:canClose(state,session,record,now)&&record.status==='review',close:canClose(state,session,record,now)&&record.status==='review',reopen:manage&&record.status==='closed',cancel:manage&&live,'create-work':manage&&['assigned','in_progress'].includes(record.status)};
}
function assertObjects(state:WorkspaceState,session:WorkspaceSession,input:IncidentInput,now:string,manage=true):void {
  if(!(manage?canManage(state,session,input,now):canReadIncident(state,session,input,now)&&incidentObjectIds(input).every(id=>permitted(state,session,id,'works','edit',now))))throw new ApiError(403,'INCIDENT_SCOPE','Нет действующих прав выбранного представительства на весь случай.');
  if(incidentObjectIds(input).some(id=>!state.entities.some(entity=>entity.id===id&&entity.status!=='archived')))invalid('Выберите действующие доступные объекты.','INCIDENT_OBJECT');
  if(!state.entities.some(entity=>entity.id===input.organizationId&&entity.typeId==='organization'&&entity.status!=='archived'))invalid('Организация недоступна.');
}
function checkVersion(actual:number,expected:number):void{if(actual!==expected)throw new ApiError(409,'CONFLICT','Сведения изменились. Введённое сохраните в форме, обновите и явно сверьте версии.');}
function assertDocuments(state:WorkspaceState,session:WorkspaceSession,input:IncidentInput,documentIds:string[],targets:WorkspaceSession[],now:string):void {
  const scope=new Set(incidentObjectIds(input));
  for(const id of documentIds){const document=state.documents.find(item=>item.id===id);if(!document||!document.fileKey||document.demo||document.bankStatementId||!scope.has(document.entityId)||!canReadDocument(state,session,document,now)||incidentObjectIds(input).some(entityId=>!permitted(state,session,entityId,'documents','read',now))||targets.some(target=>!canReadDocument(state,target,document,now)))throw new ApiError(403,'INCIDENT_DOCUMENT','Документ недоступен в требуемой области или выбранной аудитории. Выбор файла не меняет права на оригинал.');}
}
function ownerSession(session:WorkspaceSession):WorkspaceSession{return {...session,principalId:session.ownerId,isOwner:true,membership:null,actor:'Владелец пространства'};}
function principal(session:WorkspaceSession,id:string,members:WorkspaceMembership[]):string|undefined{return id==='owner'?session.ownerId:members.find(member=>member.id===id)?.principalId;}
function participant(state:WorkspaceState,session:WorkspaceSession,input:IncidentInput,id:string,members:WorkspaceMembership[],now:string,review=false):{label:string;member?:WorkspaceMembership;session:WorkspaceSession} {
  if(id==='owner')return{label:'Владелец пространства',session:ownerSession(session)};
  const member=members.find(member=>member.id===id),candidate=member?participantSession(session,member):null;
  if(!member||!candidate||!isCurrentTeamMember(member,session,now)||!canReadIncident(state,candidate,input,now)||!['operator','manager','lift'].includes(member.role)||incidentObjectIds(input).some(entityId=>!permitted(state,candidate,entityId,'works',review?'accept':'edit',now)))throw new ApiError(422,'INCIDENT_PARTICIPANT','Участник больше не имеет требуемого доступа ко всем объектам.');
  assertDocuments(state,candidate,input,input.documentIds,[],now);return{label:member.email,member,session:candidate};
}
export function incidentParticipants(state:WorkspaceState,session:WorkspaceSession,input:IncidentInput,members:WorkspaceMembership[],now=new Date().toISOString()):WorkTeamParticipant[]{
  if(!canManage(state,session,input,now))return [];
  const result:WorkTeamParticipant[]=[{id:'owner',label:'Владелец пространства',organizationId:null,organizationName:'',role:'owner',canExecute:true,canReview:true}];
  for(const member of members){let canExecute=false,canReview=false;try{participant(state,session,input,member.id,members,now);canExecute=true;}catch{}try{participant(state,session,input,member.id,members,now,true);canReview=true;}catch{}if(canExecute||canReview)result.push({id:member.id,label:member.email,organizationId:member.organizationId,organizationName:state.entities.find(entity=>entity.id===member.organizationId)?.name||'',role:member.role,canExecute,canReview});}
  return result;
}
function canonical(value:unknown):string {if(Array.isArray(value))return'['+value.map(canonical).join(',')+']';if(value&&typeof value==='object')return'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical((value as Record<string,unknown>)[key])).join(',')+'}';return JSON.stringify(value);}
export async function incidentFingerprint(command:IncidentCommand):Promise<string>{const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical(command)));return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');}
function inputOf(record:IncidentInput):IncidentInput{return Object.fromEntries(inputKeys.map(key=>[key,structuredClone(record[key])])) as unknown as IncidentInput;}
export interface AppliedIncident {state:WorkspaceState;targets:WorkspaceMembership[];result:{incidentId:string;workId?:string;replayed:boolean}}
/** All facts, work, event and command receipt are returned as one prospective CAS state. */
export function applyIncidentCommand(state:WorkspaceState,session:WorkspaceSession,command:Exclude<IncidentCommand,{action:'read'}>,fingerprint:string,members:WorkspaceMembership[],now=new Date().toISOString()):AppliedIncident {
  validateIncidentCommand(command);
  const saved=(state.cityIncidentCommands||[]).find(item=>item.key===command.key&&item.participantId===currentParticipantId(session)&&item.principalId===session.principalId);
  if(saved){if(saved.fingerprint!==fingerprint)throw new ApiError(409,'IDEMPOTENCY_MISMATCH','Ключ уже использован с другим содержимым.');const record=state.cityIncidents?.find(item=>item.id===saved.incidentId);if(!record||!canReadIncident(state,session,record,now))throw new ApiError(404,'INCIDENT_ACCESS','Случай недоступен.');return{state,targets:[],result:{incidentId:record.id,...(saved.workId?{workId:saved.workId}:{}),replayed:true}};}
  checkVersion(state.revision,command.revision);
  if((state.cityIncidentCommands||[]).length>=INCIDENT_LIMITS.commands)invalid('Достигнут предел журнала команд пространства.','INCIDENT_COMMAND_LIMIT');
  const old=command.action==='register'?undefined:state.cityIncidents?.find(item=>item.id===command.id);
  if(command.action!=='register'&&(!old||!canReadIncident(state,session,old,now)))throw new ApiError(404,'INCIDENT_ACCESS','Случай недоступен.');
  if(old){checkVersion(old.version,(command as Exclude<typeof command,{action:'register'}>).version);if(!incidentPermissions(state,session,old,now)[command.action as keyof IncidentPermissions])throw new ApiError(403,'INCIDENT_ACTION','Действие недоступно в текущем состоянии или представительстве.');if(old.history.length>=INCIDENT_LIMITS.history)invalid('Достигнут предел 100 редакций случая. История не обрезается.','INCIDENT_HISTORY_LIMIT');}
  const input=command.action==='register'||command.action==='update'?incidentInput(command.input):inputOf(old!);
  assertObjects(state,session,input,now,!['start','review'].includes(command.action));
  if(old&&(input.organizationId!==old.organizationId||input.entityId!==old.entityId||canonical([...input.affectedEntityIds].sort())!==canonical([...old.affectedEntityIds].sort())))invalid('Организация и охват сохраняются для истории. Для другого набора объектов зарегистрируйте отдельный случай.','INCIDENT_SCOPE_IMMUTABLE');
  if(command.action==='register'&&(state.cityIncidents||[]).length>=INCIDENT_LIMITS.incidents)invalid('Достигнут предел 10000 случаев пространства.','INCIDENT_LIMIT');
  const record:CityIncident=old?structuredClone(old):{...input,id:`incident-${crypto.randomUUID()}`,number:`ИНЦ-${String((state.cityIncidents||[]).length+1).padStart(6,'0')}`,workspaceId:session.workspaceId,status:'registered',version:0,registeredAt:now,updatedAt:now,responsibleId:null,responsibleLabel:null,reviewerId:null,reviewerLabel:null,works:[],history:[],closures:[]};
  Object.assign(record,input);record.version++;record.updatedAt=now;
  if(command.action==='register'&&command.sourceRequestId){const request=state.requests?.find(item=>item.id===command.sourceRequestId);if(!request||request.entityId!==input.entityId||!canReadRequest(state,session,request,now))throw new ApiError(404,'REQUEST_ACCESS','Исходное приватное обращение недоступно.');record.sourceRequestId=request.id;}
  const targets:WorkspaceMembership[]=[];const targetSessions:WorkspaceSession[]=[];
  if(command.action==='assign'){
    const responsible=participant(state,session,input,command.responsibleId,members,now),reviewer=command.reviewerId?participant(state,session,input,command.reviewerId,members,now,true):null;
    if(command.reviewerId&&command.responsibleId!=='owner'&&principal(session,command.responsibleId,members)===principal(session,command.reviewerId,members))invalid('Исполнитель и проверяющий должны быть разными людьми, включая разные представительства.','SELF_REVIEW');
    // Administrative recovery validates the replacement participants only.
    // Revoked predecessors remain immutable history, not prerequisites for
    // recovery. A pending review stays a review and does not imply acceptance.
    record.responsibleId=command.responsibleId;record.responsibleLabel=responsible.label;record.reviewerId=command.reviewerId;record.reviewerLabel=reviewer?.label||null;record.status=['in_progress','review'].includes(old!.status)?old!.status:'assigned';
    for(const person of [responsible,reviewer])if(person){if(person.member)targets.push(person.member);targetSessions.push(person.session);}
  }else{
    for(const [id,review] of [[record.responsibleId,false],[record.reviewerId,true]] as const)if(id){
      try{const person=participant(state,session,input,id,members,now,review);if(person.member)targets.push(person.member);targetSessions.push(person.session);}
      catch(error){if(command.action!=='reopen')throw error;if(review){record.reviewerId=null;record.reviewerLabel=null;}else{record.responsibleId=null;record.responsibleLabel=null;}}
    }
  }
  assertDocuments(state,session,input,input.documentIds,targetSessions,now);
  let next=state,workId:string|undefined;
  if(command.action==='start')record.status='in_progress';
  if(command.action==='review')record.status='review';
  if(command.action==='return')record.status='in_progress';
  if(command.action==='reopen')record.status=record.responsibleId?'assigned':'registered';
  if(command.action==='cancel'){
    if(record.works.some(link=>state.works.find(work=>work.id===link.workId)?.status!=='completed'))invalid('У случая остались незавершённые задания. Завершите их существующим процессом, затем отмените ошибочный случай.','INCIDENT_OPEN_WORK');
    record.status='cancelled';
  }
  if(command.action==='create-work'){
    if(record.works.length>=INCIDENT_LIMITS.works)invalid('У случая допустимо до 100 связанных заданий.','INCIDENT_WORK_LIMIT');
    const template=state.entities.find(entity=>entity.id===command.templateId&&entity.status!=='archived'&&SERVICE_TYPE_IDS.has(entity.typeId));
    if(!template||!permitted(state,session,template.id,'utilities','read',now))throw new ApiError(403,'INCIDENT_TEMPLATE','Выберите доступный действующий шаблон работы.');
    const workInput:Omit<WorkOrder,'id'|'version'|'acceptedAt'>={entityId:record.entityId,title:command.title.trim(),description:command.description.trim(),dueDate:command.dueDate,status:'planned',priority:['high','critical'].includes(record.priority)?'high':'normal',contractorId:record.organizationId,serviceId:template.id,plannedAmount:null,actualAmount:0,source:command.reason.trim()};
    authorizeMutation(state,session,{action:'work.create',work:workInput});
    next=applyMutation(state,{action:'work.create',work:workInput},session.actor,now,{organizationId:record.organizationId,principalId:session.principalId,isOwner:session.isOwner});workId=next.works.at(-1)!.id;
    const assigned=applyWorkAssignment(next,session,{action:'work.assign',id:workId,version:1,responsibility:{executorId:command.executorId,reviewerId:command.reviewerId,reviewerDeputyId:null,reviewDueDate:null},reason:command.reason},members,now);next=assigned.state;targets.push(...assigned.targetMemberships);
    record.works.push({workId,required:command.required,createdAt:now,incidentVersion:record.version,title:workInput.title,dueDate:workInput.dueDate,templateId:template.id});
    next={...next,workEvents:[...(next.workEvents||[]),{id:`notice:${workId}:assigned`,workId,entityId:record.entityId,kind:'assigned',recipientIds:[...new Set([command.executorId,command.reviewerId])],at:now,workVersion:next.works.at(-1)!.version}]};
  }
  if(command.action==='close'){
    const works:IncidentClosure['works']=[];
    for(const link of record.works.filter(link=>link.required)){
      const work=state.works.find(work=>work.id===link.workId),report=state.workReports?.find(item=>item.id===work?.acceptedReportId);
      if(!work||work.status!=='completed'||!work.acceptedAt||!report||report.status!=='accepted'||!report.rounds.at(-1)?.reviewedAt)invalid('Все обязательные работы должны иметь принятый отчёт существующего процесса.','INCIDENT_REQUIRED_WORK');
      works.push({workId:work.id,workVersion:work.version,acceptedAt:work.acceptedAt,reportId:report.id,reportVersion:report.version});
    }
    // Optional unfinished work is also inconsistent with declaring the case complete.
    if(record.works.some(link=>state.works.find(work=>work.id===link.workId)?.status!=='completed'))invalid('До завершения случая завершите все связанные задания.','INCIDENT_OPEN_WORK');
    assertDocuments(state,session,input,command.documentIds,targetSessions,now);
    const closure:IncidentClosure={at:now,actorLabel:session.actor,reason:command.reason.trim(),confirmation:command.confirmation.trim(),works,documentIds:[...command.documentIds]};record.closures.push(closure);record.status='closed';
  }
  const reason='reason' in command?command.reason.trim():command.action==='register'?'Регистрация по указанному источнику.':'Уточнение сведений случая.';
  record.history.push({id:`incident-history-${crypto.randomUUID()}`,at:now,actorLabel:session.actor,action:command.action,version:record.version,status:record.status,reason,input:inputOf(record),responsibleId:record.responsibleId,responsibleLabel:record.responsibleLabel,reviewerId:record.reviewerId,reviewerLabel:record.reviewerLabel,...(command.action==='close'?{closure:structuredClone(record.closures.at(-1)!)}:{})});
  // A history with individually valid fields can reach D1's single-value limit
  // before the number-of-edits limit. Reject the complete UTF-8 record before
  // preparing SQL, preserving all old facts and the command's retryability.
  if(new TextEncoder().encode(JSON.stringify(record)).byteLength>INCIDENT_LIMITS.storageBytes)invalid('Случай вместе с историей превышает 900000 байт. История не обрезана, изменения не сохранены.','INCIDENT_STORAGE_LIMIT');
  const recipients=[...new Set(['owner',record.responsibleId,record.reviewerId].filter((id):id is string=>!!id))];
  const incidentCommand={id:`incident-command-${crypto.randomUUID()}`,entityId:record.entityId,participantId:currentParticipantId(session),principalId:session.principalId,key:command.key,fingerprint,incidentId:record.id,...(workId?{workId}:{}),at:now};
  return{state:{...next,revision:state.revision+1,cityIncidents:old?(state.cityIncidents||[]).map(item=>item.id===record.id?record:item):[...(state.cityIncidents||[]),record],cityIncidentCommands:[...(state.cityIncidentCommands||[]),incidentCommand],cityIncidentEvents:[...(state.cityIncidentEvents||[]),{id:`incident-notice:${record.id}:${record.version}`,entityId:record.entityId,incidentId:record.id,version:record.version,kind:command.action,recipientIds:recipients,at:now}]},targets:[...new Map(targets.map(member=>[member.id,member])).values()],result:{incidentId:record.id,...(workId?{workId}:{}),replayed:false}};
}
/** Redact inaccessible original files and private correspondence pointers in every old snapshot. */
export function projectIncident(state:WorkspaceState,session:WorkspaceSession,record:CityIncident,now=new Date().toISOString()):CityIncident {
  if(!canReadIncident(state,session,record,now))throw new ApiError(404,'INCIDENT_ACCESS','Случай недоступен.');
  const result=structuredClone(record),readable=new Set(state.documents.filter(document=>canReadDocument(state,session,document,now)).map(document=>document.id));
  const filter=(documentIds:string[])=>{const allowed=documentIds.filter(id=>readable.has(id));if(allowed.length!==documentIds.length)result.documentsRestricted=true;return allowed;};
  result.documentIds=filter(result.documentIds);result.closures=result.closures.map(closure=>({...closure,documentIds:filter(closure.documentIds)}));
  result.history=result.history.map(entry=>({...entry,input:{...entry.input,documentIds:filter(entry.input.documentIds)},...(entry.closure?{closure:{...entry.closure,documentIds:filter(entry.closure.documentIds)}}:{})}));
  result.works=result.works.map(link=>{const work=state.works.find(work=>work.id===link.workId);return{...link,templateId:permitted(state,session,link.templateId,'utilities','read',now)?link.templateId:'',...(work?{current:{status:work.status,version:work.version,acceptedAt:work.acceptedAt}}:{})};});
  const safeClosure=(closure:IncidentClosure):IncidentClosure=>({...closure,works:closure.works.map(work=>{const report=state.workReports?.find(report=>report.id===work.reportId);return report&&canReadWorkReport(state,session,report,now)?work:{...work,reportId:null,reportVersion:null};})});
  result.closures=result.closures.map(safeClosure);result.history=result.history.map(entry=>entry.closure?{...entry,closure:safeClosure(entry.closure)}:entry);
  if(result.sourceRequestId){const request=state.requests?.find(item=>item.id===result.sourceRequestId);if(!request||!canReadRequest(state,session,request,now))delete result.sourceRequestId;}
  if(!session.isOwner&&!['operator','manager','lift'].includes(session.membership?.role||'')){
    const author='Участник рабочего пространства';
    result.responsibleId=null;result.responsibleLabel=null;result.reviewerId=null;result.reviewerLabel=null;
    result.closures=result.closures.map(closure=>({...closure,actorLabel:author}));
    result.history=result.history.map(entry=>({...entry,responsibleId:null,responsibleLabel:null,reviewerId:null,reviewerLabel:null,actorLabel:author,...(entry.closure?{closure:{...entry.closure,actorLabel:author}}:{})}));
  }else if(session.participantOrganizations){
    // Name assigned participants by an organization this reader can read, not by the account email.
    const names=new Map(state.entities.filter(entity=>entity.typeId==='organization'&&(session.isOwner||entity.id===session.membership?.organizationId||permitted(state,session,entity.id,'overview','read',now))).map(entity=>[entity.id,entity.name] as const));
    const label=(id:string|null,stored:string|null)=>participantLabel(id,stored,session.participantOrganizations,names);
    result.responsibleLabel=label(result.responsibleId,result.responsibleLabel);result.reviewerLabel=label(result.reviewerId,result.reviewerLabel);
    result.history=result.history.map(entry=>({...entry,responsibleLabel:label(entry.responsibleId,entry.responsibleLabel),reviewerLabel:label(entry.reviewerId,entry.reviewerLabel)}));
  }
  return result;
}
function authorizedIncidentNotices(state:WorkspaceState,session:WorkspaceSession,now:string):IncidentNotice[]{
  const participantId=currentParticipantId(session),read=createCityAccess(state,session,now),visible=new Map((state.cityIncidents||[]).filter(record=>(session.isOwner||record.organizationId===session.membership?.organizationId)&&incidentObjectIds(record).every(id=>read(id,'works'))).map(record=>[record.id,record]));
  const receipts=new Map((state.cityIncidentReceipts||[]).filter(receipt=>receipt.participantId===participantId).map(receipt=>[receipt.notificationId,receipt.readAt]));
  const labels:Record<string,string>={register:'зарегистрирован',update:'сведения обновлены',assign:'обновлено назначение',start:'начато выполнение',review:'ожидает проверки результата',return:'возвращён на доработку',close:'завершён',reopen:'повторно открыт',cancel:'отменён','create-work':'сформирована работа'};
  const items:IncidentNotice[]=(state.cityIncidentEvents||[]).filter(event=>event.recipientIds.includes(participantId)&&visible.has(event.incidentId)).map(event=>({id:event.id,incidentId:event.incidentId,entityId:event.entityId,title:visible.get(event.incidentId)!.title,detail:`Случай ${visible.get(event.incidentId)!.number}: ${labels[event.kind]||'сохранено изменение'}.`,at:event.at,readAt:receipts.get(event.id)||null,actionable:!['closed','cancelled'].includes(visible.get(event.incidentId)!.status),severity:visible.get(event.incidentId)!.status==='closed'?'success':event.kind==='return'?'warning':'info'}));
  if(items.length>100_000)throw new ApiError(422,'INCIDENT_NOTICE_LIMIT','Доступная очередь превышает 100000 уведомлений. Частичная очередь не выдаётся.');
  items.sort((a,b)=>b.at.localeCompare(a.at)||a.id.localeCompare(b.id));return items;
}
/** Non-secret checksum of a cursor's context, never an authorization capability.
 * Every page first reconstructs its currently authorized queue. The token only
 * selects a position in that queue; it cannot introduce an event or permission. */
function inboxBinding(value:unknown):string {
  const bytes=new TextEncoder().encode(canonical(value)),words=[0x811c9dc5,0x9e3779b9,0x85ebca6b,0xc2b2ae35];
  for(const byte of bytes)for(let i=0;i<words.length;i++)words[i]=Math.imul(words[i]^(byte+i*17),0x01000193);
  return words.map(word=>(word>>>0).toString(16).padStart(8,'0')).join('');
}
export function incidentInbox(state:WorkspaceState,session:WorkspaceSession,now=new Date().toISOString(),query:IncidentInboxQuery={}):IncidentInbox{
  const limit=query.limit??200,read=query.read??'all';
  if(!Number.isSafeInteger(limit)||limit<1||limit>200||!['all','read','unread'].includes(read)||query.cursor!==undefined&&(typeof query.cursor!=='string'||query.cursor.length>600))throw new ApiError(422,'INCIDENT_INBOX_QUERY','Укажите страницу от 1 до 200 и допустимый фильтр прочтения.');
  const all=authorizedIncidentNotices(state,session,now),items=all.filter(item=>read==='all'||(read==='read')===!!item.readAt);
  // Bind both issued authority and the actual authorized queue. The latter also
  // catches expirations without a workspace write and safe synthetic scope
  // changes used by domain callers. No root IDs, principal or email are encoded.
  const assignments=(state.organizationAssignments||[]).filter(a=>a.organizationId===session.membership?.organizationId).map(a=>({id:a.id,version:a.version,entityIds:a.entityIds,modules:a.modules,validFrom:a.validFrom,validTo:a.validTo,revokedAt:a.revokedAt})).sort((a,b)=>a.id.localeCompare(b.id));
  const key=inboxBinding({workspaceId:session.workspaceId,participantId:currentParticipantId(session),membership:session.membership,revision:state.revision,day:aktauCalendarDay(now),limit,read,queue:all.map(item=>item.id),assignments});
  let offset=0;
  if(query.cursor){try{const cursor=JSON.parse(atob(query.cursor.replace(/-/g,'+').replace(/_/g,'/')));if(Object.keys(cursor).sort().join(',')!=='key,offset,v'||cursor.v!==1||cursor.key!==key||!Number.isSafeInteger(cursor.offset)||cursor.offset<1||cursor.offset>items.length)throw Error();offset=cursor.offset;}catch{throw new ApiError(409,'INCIDENT_INBOX_CURSOR','Очередь или доступ изменились. Начните просмотр личных уведомлений с первой страницы.');}}
  const next=offset+limit<items.length?btoa(JSON.stringify({v:1,key,offset:offset+limit})).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_'):null;
  return{items:items.slice(offset,offset+limit),unreadCount:all.filter(item=>!item.readAt).length,generatedAt:now,limit,total:items.length,totalAll:all.length,revision:state.revision,cursor:query.cursor||null,nextCursor:next,read};
}
export function applyIncidentRead(state:WorkspaceState,session:WorkspaceSession,command:Extract<IncidentCommand,{action:'read'}>,now=new Date().toISOString()):WorkspaceState {
  validateIncidentCommand(command);
  const participantId=currentParticipantId(session),event=state.cityIncidentEvents?.find(event=>event.id===command.id&&event.recipientIds.includes(participantId)),record=event&&state.cityIncidents?.find(record=>record.id===event.incidentId);
  // A concrete notice is authorized independently of the currently displayed
  // page. Knowing an ID never substitutes current membership + whole-case read.
  if(!event||!record||event.entityId!==record.entityId||!canReadIncident(state,session,record,now))throw new ApiError(404,'INCIDENT_NOTICE','Уведомление недоступно.');
  const old=(state.cityIncidentReceipts||[]).find(receipt=>receipt.participantId===participantId&&receipt.notificationId===command.id);if(!!old?.readAt===command.read)return state;
  const receipt={id:old?.id||`incident-receipt-${crypto.randomUUID()}`,entityId:event.entityId,participantId,notificationId:event.id,readAt:command.read?now:null};return{...state,revision:state.revision+1,cityIncidentReceipts:old?(state.cityIncidentReceipts||[]).map(item=>item.id===old.id?receipt:item):[...(state.cityIncidentReceipts||[]),receipt]};
}
/** Stored snapshots must stay coherent, and old history/command receipts are append-only. */
export function validateStoredIncidents(state:WorkspaceState, visit?:StoredRecordVisitor):void {
  const incidents=new Map<string,CityIncident>(),workIds=new Set<string>();
  for(const record of state.cityIncidents||[]){visit?.('cityIncidents',record?.id);incidentInput(inputOf(record));if(incidents.has(record.id)||!statuses.includes(record.status)||!Number.isSafeInteger(record.version)||record.version<1||record.history.length!==record.version||record.history.length>INCIDENT_LIMITS.history||record.works.length>INCIDENT_LIMITS.works||!Array.isArray(record.closures))throw new ApiError(503,'INCIDENT_STORAGE','Нарушена структура сохранённого случая.');
    for(const [index,entry] of record.history.entries()){incidentInput(entry.input);if(entry.version!==index+1||entry.input.entityId!==record.entityId||entry.input.organizationId!==record.organizationId||canonical([...entry.input.affectedEntityIds].sort())!==canonical([...record.affectedEntityIds].sort()))throw new ApiError(503,'INCIDENT_STORAGE','Нарушена история области случая.');}
    const latest=record.history.at(-1)!;if(latest.status!==record.status||canonical(latest.input)!==canonical(inputOf(record)))throw new ApiError(503,'INCIDENT_STORAGE','Сведения не соответствуют последней истории случая.');
    for(const link of record.works){if(workIds.has(link.workId)||!state.works.some(work=>work.id===link.workId&&work.entityId===record.entityId))throw new ApiError(503,'INCIDENT_STORAGE','Нарушена связь случая с работой.');workIds.add(link.workId);}incidents.set(record.id,record);
  }
  const commands=new Set<string>();for(const command of state.cityIncidentCommands||[]){visit?.('cityIncidentCommands',command?.id);const key=canonical([command.principalId,command.participantId,command.key]);if(commands.has(key)||!incidents.has(command.incidentId)||command.workId&&!workIds.has(command.workId))throw new ApiError(503,'INCIDENT_STORAGE','Нарушен журнал повторов команд.');commands.add(key);}
  const events=new Set<string>();for(const event of state.cityIncidentEvents||[]){visit?.('cityIncidentEvents',event?.id);const record=incidents.get(event.incidentId);if(events.has(event.id)||!record||event.entityId!==record.entityId||event.version>record.version)throw new ApiError(503,'INCIDENT_STORAGE','Нарушен журнал событий случая.');events.add(event.id);}
}
export function assertIncidentsAppendOnly(previous:WorkspaceState,next:WorkspaceState):void {
  for(const old of previous.cityIncidents||[]){const record=next.cityIncidents?.find(item=>item.id===old.id);if(!record||record.version<old.version||record.version>old.version+1||record.version===old.version&&canonical(record)!==canonical(old)||canonical(record.history.slice(0,old.history.length))!==canonical(old.history)||canonical(record.closures.slice(0,old.closures.length))!==canonical(old.closures)||canonical(record.works.slice(0,old.works.length))!==canonical(old.works))invalid('Историю, прежние приёмки и связи случая нельзя переписывать.','INCIDENT_HISTORY');}
  for(const name of ['cityIncidentCommands','cityIncidentEvents'] as const){const saved=new Map((next[name]||[]).map(item=>[item.id,canonical(item)]));for(const old of previous[name]||[])if(saved.get(old.id)!==canonical(old))invalid('Журнал команд и событий нельзя переписывать.','INCIDENT_HISTORY');}
}
