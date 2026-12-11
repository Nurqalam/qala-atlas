import type { WorkspaceState } from './contracts.ts';
import type { WorkspaceMembership, WorkspaceSession } from './membership-contracts.ts';
import type { GovernanceInstruction, GovernanceInstructionInput, GovernanceMeeting, GovernanceMeetingInput, GovernanceMeta, GovernanceMutation, GovernanceParticipant, GovernanceTeamResponse } from './governance-contracts.ts';
import { ApiError } from './api-error.ts';
import { canReadDocument, permitted } from './workspace-policy.ts';
import { isAccessPeriodActive } from './access.ts';
import { currentParticipantId } from './work-participants.ts';
import { getHouseScopeId, isHouseEntity } from './house-scope.ts';

const instructionKeys = ['entityId','title','kind','description','expectedResult','assigneeId','dueDate','reviewDueDate','remindDays','basis','documentIds','meetingId','workId','authorityName','authorityNumber','authorityDate','authorityDueDate'];
const meetingKeys = ['entityId','title','initiator','initiatorName','basis','format','scheduledAt','votingEndsAt','location','agenda','noticeDate','noticeMethod','noticeDocumentIds','protocolDocumentId','protocolNumber','protocolDate','chair','secretary','decisions','publicationNote'];
const meetingResultKeys = ['protocolDocumentId','protocolNumber','protocolDate','chair','secretary','decisions','publicationNote'];
function invalid(message: string, code = 'GOVERNANCE_VALIDATION'): never { throw new ApiError(422, code, message); }
function denied(message = 'Нет полномочий для этого действия.'): never { throw new ApiError(403, 'GOVERNANCE_ACCESS', message); }
function object(value: unknown, keys: string[], label: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Object.keys(value).some(key => !keys.includes(key))) invalid(`${label}: проверьте поля записи.`);
}
function string(value: unknown, label: string, max = 2000, required = false): string {
  if (typeof value !== 'string' || value.length > max || value.includes('\0') || required && !value.trim()) invalid(`${label}: ${required ? 'заполните поле, ' : ''}не более ${max} символов.`);
  return value.trim();
}
function id(value: unknown, nullable = false): string | null {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || !/^[\p{L}\p{N}_.:/-]{1,256}$/u.test(value)) invalid('Некорректная ссылка на запись.');
  return value;
}
export function governanceCalendarDay(now: string): string { return new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Aqtau',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now)); }
function day(value: unknown, nullable = false): string | null {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value+'T00:00:00Z')) || new Date(value+'T00:00:00Z').toISOString().slice(0,10)!==value) invalid('Укажите существующую календарную дату.');
  return value;
}
function instant(value: unknown, nullable = false): string | null {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) invalid('Дата и время должны содержать часовой пояс.');
  day(value.slice(0,10)); if(!Number.isFinite(Date.parse(value))) invalid('Проверьте дату и время.');
  return new Date(value).toISOString();
}
function remind(value: unknown): number { if(!Number.isInteger(value)||Number(value)<0||Number(value)>90) invalid('Напоминание: от 0 до 90 дней до срока.'); return Number(value); }
function ids(value: unknown): string[] { if(!Array.isArray(value)||value.length>24||new Set(value).size!==value.length) invalid('Выберите до 24 разных документов.'); return value.map(item=>id(item)!); }
function sameHouse(state:WorkspaceState,a:string,b:string):boolean { const ah=getHouseScopeId(state,a),bh=getHouseScopeId(state,b); return a===b||!!ah&&ah===bh; }
function documents(state:WorkspaceState,session:WorkspaceSession,entityId:string,values:string[],now:string,requireFile=false):void {
  for(const value of values){const doc=state.documents.find(item=>item.id===value);if(!doc||!canReadDocument(state,session,doc,now)||!sameHouse(state,entityId,doc.entityId)) denied('Документ недоступен или относится к другому объекту.');if(requireFile&&(doc.demo||!doc.fileKey))invalid('Для основания нужен загруженный исходный файл.', 'GOVERNANCE_ORIGINAL_REQUIRED');}
}
function staff(session:WorkspaceSession):boolean{return session.isOwner||['operator','manager','lift'].includes(session.membership?.role||'');}
export function canPrepareGovernance(state:WorkspaceState,session:WorkspaceSession,entityId:string,now=new Date().toISOString()):boolean{
 const entity=state.entities.find(item=>item.id===entityId);if(!entity||entity.status==='archived'||entity.typeId==='organization')return false;
 return session.isOwner||['operator','manager'].includes(session.membership?.role||'')&&!!session.membership?.organizationId&&permitted(state,session,entityId,'works','edit',now)&&permitted(state,session,entityId,'overview','edit',now);
}
function controls(state:WorkspaceState,session:WorkspaceSession,record:GovernanceInstruction|GovernanceMeeting,now:string):boolean{return canPrepareGovernance(state,session,record.entityId,now)&&(session.isOwner||!!record.createdByOrganizationId&&record.createdByOrganizationId===session.membership?.organizationId);}
export function canReadGovernanceInstruction(state:WorkspaceState,session:WorkspaceSession,record:GovernanceInstruction,now=new Date().toISOString()):boolean{
 if(!staff(session)||!permitted(state,session,record.entityId,'works','read',now))return false;
 if(session.isOwner)return true;
 const sameOrg=!!record.createdByOrganizationId&&record.createdByOrganizationId===session.membership?.organizationId;
 return record.status==='draft'?sameOrg&&canPrepareGovernance(state,session,record.entityId,now):sameOrg||record.assigneeId===currentParticipantId(session);
}
export function canReadGovernanceMeeting(state:WorkspaceState,session:WorkspaceSession,record:GovernanceMeeting,now=new Date().toISOString()):boolean{
 if(!session.isOwner&&session.membership?.role==='public'||!permitted(state,session,record.entityId,'overview','read',now))return false;
 return record.status==='draft'?controls(state,session,record,now):true;
}
function memberSession(session:WorkspaceSession,member:WorkspaceMembership):WorkspaceSession{return{...session,isOwner:false,principalId:member.principalId,email:member.email,actor:member.email,membership:member};}
function eligibleMember(state:WorkspaceState,session:WorkspaceSession,entityId:string,member:WorkspaceMembership,now:string):boolean{
 if(member.workspaceId!==session.workspaceId||member.revokedAt||!isAccessPeriodActive(member.validFrom,member.validTo,now)||!['operator','manager','lift'].includes(member.role))return false;
 if(!session.isOwner&&(!session.membership?.organizationId||member.organizationId!==session.membership.organizationId))return false;
 const candidate=memberSession(session,member);return permitted(state,candidate,entityId,'works','edit',now);
}
export function governanceTeamResponse(state:WorkspaceState,session:WorkspaceSession,entityId:string,members:WorkspaceMembership[],now=new Date().toISOString()):GovernanceTeamResponse{
 if(!canPrepareGovernance(state,session,entityId,now))denied('Назначение исполнителей доступно руководителю в пределах закреплённых объектов.');
 const output:GovernanceParticipant[]=session.isOwner?[{id:'owner',label:'Владелец пространства',organizationId:null,organizationName:''}]:[];
 for(const member of members){if(member.principalId===session.ownerId||output.some(item=>item.id===member.id)||!eligibleMember(state,session,entityId,member,now))continue;output.push({id:member.id,label:member.email,organizationId:member.organizationId,organizationName:state.entities.find(item=>item.id===member.organizationId)?.name||''});}
 return{entityId,participants:output.sort((a,b)=>a.label.localeCompare(b.label,'ru'))};
}
function assignee(state:WorkspaceState,session:WorkspaceSession,entityId:string,selected:string|null,members:WorkspaceMembership[],now:string):{label:string|null;members:WorkspaceMembership[];context:WorkspaceSession|null}{
 if(selected===null)return{label:null,members:[],context:null};
 const person=governanceTeamResponse(state,session,entityId,members,now).participants.find(item=>item.id===selected);if(!person)invalid('Исполнитель больше не имеет действующих полномочий на объект. Обновите список.', 'GOVERNANCE_ASSIGNEE');
 if(selected==='owner')return{label:person.label,members:[],context:{...session,isOwner:true,principalId:session.ownerId,membership:null}};
 const member=members.find(item=>item.id===selected)!;return{label:person.label,members:[member],context:memberSession(session,member)};
}
function instructionInput(state:WorkspaceState,session:WorkspaceSession,value:GovernanceInstructionInput,now:string):GovernanceInstructionInput{
 object(value,instructionKeys,'Поручение');const entityId=id(value.entityId)!;if(!canPrepareGovernance(state,session,entityId,now))denied();
 if(!['internal','owners_decision','received_order'].includes(value.kind))invalid('Выберите вид основания.');
 const dueDate=day(value.dueDate)!,reviewDueDate=day(value.reviewDueDate,true);if(reviewDueDate&&reviewDueDate<dueDate)invalid('Срок проверки не может предшествовать сроку ответа.');
 const docIds=ids(value.documentIds);documents(state,session,entityId,docIds,now);
 const meetingId=id(value.meetingId,true),workId=id(value.workId,true);
 if(meetingId){const meeting=state.governanceMeetings?.find(item=>item.id===meetingId);if(!meeting||!canReadGovernanceMeeting(state,session,meeting,now)||!sameHouse(state,entityId,meeting.entityId))denied('Собрание недоступно или относится к другому дому.');}
 if(workId){const work=state.works.find(item=>item.id===workId);if(!work||!permitted(state,session,work.entityId,'works','read',now)||!sameHouse(state,entityId,work.entityId))denied('Связанная работа недоступна или относится к другому объекту.');}
 return{entityId,title:string(value.title,'Название',180,true),kind:value.kind,description:string(value.description,'Содержание',5000,true),expectedResult:string(value.expectedResult,'Ожидаемый результат',3000,true),assigneeId:id(value.assigneeId,true),dueDate,reviewDueDate,remindDays:remind(value.remindDays),basis:string(value.basis,'Основание',2000,true),documentIds:docIds,meetingId,workId,authorityName:string(value.authorityName,'Орган',300),authorityNumber:string(value.authorityNumber,'Номер документа',180),authorityDate:day(value.authorityDate,true),authorityDueDate:day(value.authorityDueDate,true)};
}
function meetingInput(state:WorkspaceState,session:WorkspaceSession,value:GovernanceMeetingInput,now:string):GovernanceMeetingInput{
 object(value,meetingKeys,'Собрание');const entityId=id(value.entityId)!;if(!canPrepareGovernance(state,session,entityId,now)||!isHouseEntity(state.entities.find(item=>item.id===entityId)!))denied('Собрание создаётся для дома в пределах полномочий.');
 if(!['chair','management','council','revisor','owners_group','parking_storage_group','inspectorate'].includes(value.initiator))invalid('Укажите инициатора собрания.');
 if(!['in_person','written','electronic'].includes(value.format))invalid('Укажите форму собрания.');
 const scheduledAt=instant(value.scheduledAt)!,votingEndsAt=instant(value.votingEndsAt,true),noticeDate=day(value.noticeDate,true),protocolDate=day(value.protocolDate,true);
 if(votingEndsAt&&votingEndsAt<scheduledAt)invalid('Окончание голосования должно быть после начала.');
 if(noticeDate&&noticeDate>governanceCalendarDay(scheduledAt))invalid('Уведомление не может быть датировано позже начала собрания.');
 const noticeDocumentIds=ids(value.noticeDocumentIds),protocolDocumentId=id(value.protocolDocumentId,true);documents(state,session,entityId,[...noticeDocumentIds,...(protocolDocumentId?[protocolDocumentId]:[])],now);
 return{entityId,title:string(value.title,'Название собрания',180,true),initiator:value.initiator,initiatorName:string(value.initiatorName,'Инициатор',300,true),basis:string(value.basis,'Основание инициативы',2000,true),format:value.format,scheduledAt,votingEndsAt,location:string(value.location,'Место и доступ к материалам',1000,true),agenda:string(value.agenda,'Повестка',6000,true),noticeDate,noticeMethod:string(value.noticeMethod,'Способ уведомления',1500),noticeDocumentIds,protocolDocumentId,protocolNumber:string(value.protocolNumber,'Номер протокола',180),protocolDate,chair:string(value.chair,'Председатель собрания',300),secretary:string(value.secretary,'Секретарь',300),decisions:string(value.decisions,'Принятые решения',8000),publicationNote:string(value.publicationNote,'Доведение решений до собственников',2000)};
}
function checkVersion(version:number,record:{version:number}):void{if(!Number.isSafeInteger(version)||version!==record.version)throw new ApiError(409,'CONFLICT','Запись уже изменена. Сверьте текущую версию; введённый текст можно сохранить в форме.');}
function mutationRecord(state:WorkspaceState,session:WorkspaceSession,mutation:{id:string;version:number},kind:'instruction'|'meeting',now:string):GovernanceInstruction|GovernanceMeeting{
 const record=kind==='instruction'?state.governanceInstructions?.find(item=>item.id===mutation.id):state.governanceMeetings?.find(item=>item.id===mutation.id);
 if(!record||(kind==='instruction'?!canReadGovernanceInstruction(state,session,record as GovernanceInstruction,now):!canReadGovernanceMeeting(state,session,record as GovernanceMeeting,now)))throw new ApiError(404,'GOVERNANCE_NOT_FOUND','Запись недоступна.');checkVersion(mutation.version,record);return record;
}
function responseAllowed(state:WorkspaceState,session:WorkspaceSession,record:GovernanceInstruction,now:string):boolean{return['issued','returned'].includes(record.status)&&record.assigneeId===currentParticipantId(session)&&permitted(state,session,record.entityId,'works','edit',now);}
function reviewAllowed(state:WorkspaceState,session:WorkspaceSession,record:GovernanceInstruction,now:string):boolean{
 const last=record.responses.at(-1);return record.status==='answered'&&!!last&&!last.decision&&controls(state,session,record,now)&&permitted(state,session,record.entityId,'works','accept',now)&&(session.isOwner||last.submittedByPrincipalId!==session.principalId)&&last.documentIds.every(value=>{const doc=state.documents.find(item=>item.id===value);return !!doc&&canReadDocument(state,session,doc,now);});
}
function auditSummary(record:GovernanceInstruction|GovernanceMeeting):Record<string,unknown>{
 const base={id:record.id,status:record.status,version:record.version};
 return 'dueDate' in record?{...base,assigneeLabel:record.assigneeLabel,dueDate:record.dueDate,reviewDueDate:record.reviewDueDate,remindDays:record.remindDays,changeReason:record.changeReason}:{...base,scheduledAt:record.scheduledAt,noticeDate:record.noticeDate,protocolNumber:record.protocolNumber,protocolDate:record.protocolDate,cancelReason:record.cancelReason};
}
function audit(next:WorkspaceState,session:WorkspaceSession,record:GovernanceInstruction|GovernanceMeeting,action:string,description:string,now:string,previous?:GovernanceInstruction|GovernanceMeeting|null):void{
 next.revision++;next.audit.push({id:`audit-${crypto.randomUUID()}`,entityId:record.entityId,action,description,actor:session.actor,at:now,previous:previous?auditSummary(previous):null,current:auditSummary(record)});
}
export function applyGovernanceMutation(state:WorkspaceState,session:WorkspaceSession,mutation:GovernanceMutation,members:WorkspaceMembership[]=[],now=new Date().toISOString()):{state:WorkspaceState;targetMemberships:WorkspaceMembership[]}{
 if(!mutation||typeof mutation!=='object'||Array.isArray(mutation)||typeof mutation.action!=='string')invalid('Проверьте действие.');
 if(mutation.action==='governance.inbox.read'){
  object(mutation,['action','id','read'],'Уведомление');if(typeof mutation.id!=='string'||mutation.id.length>500||typeof mutation.read!=='boolean')invalid('Проверьте отметку уведомления.');
  const notice=governanceMeta(state,session,now).inbox.items.find(item=>item.id===mutation.id);if(!notice)throw new ApiError(404,'GOVERNANCE_NOTICE','Уведомление больше не доступно.');
  const participant=currentParticipantId(session),old=state.governanceReceipts?.find(item=>item.notificationId===notice.id&&item.participantId===participant);if(!!old?.readAt===mutation.read)return{state,targetMemberships:[]};
  const next=structuredClone(state);next.governanceReceipts=(next.governanceReceipts||[]).filter(item=>item.id!==old?.id);next.governanceReceipts.push({id:old?.id||`gov-receipt-${crypto.randomUUID()}`,entityId:notice.entityId,participantId:participant,notificationId:notice.id,readAt:mutation.read?now:null});next.revision++;return{state:next,targetMemberships:[]};
 }
 const next=structuredClone(state);let targets:WorkspaceMembership[]=[];
 if(mutation.action==='governance.instruction.save'){
  object(mutation,['action','id','version','input'],'Поручение');const old=mutation.id?mutationRecord(state,session,{id:mutation.id,version:mutation.version},'instruction',now) as GovernanceInstruction:null;
  if(old&&(!controls(state,session,old,now)||old.status!=='draft'))denied('После направления содержание поручения сохраняется; сроки меняются отдельно.');
  if(!old&&mutation.version!==0)throw new ApiError(409,'CONFLICT','Для новой записи используйте начальную версию.');
  const input=instructionInput(state,session,mutation.input,now);if(old&&input.entityId!==old.entityId)invalid('Объект созданного поручения не меняется.');
  const selected=assignee(state,session,input.entityId,input.assigneeId,members,now);targets=selected.members;
  const record:GovernanceInstruction={...input,id:old?.id||`instruction-${crypto.randomUUID()}`,version:(old?.version||0)+1,status:'draft',assigneeLabel:selected.label,createdAt:old?.createdAt||now,updatedAt:now,createdBy:old?.createdBy||session.actor,createdByParticipantId:old?.createdByParticipantId||currentParticipantId(session),createdByPrincipalId:old?.createdByPrincipalId||session.principalId,createdByOrganizationId:old?.createdByOrganizationId??(session.isOwner?null:session.membership?.organizationId||null),issuedAt:null,closedAt:null,responses:[],changeReason:''};
  next.governanceInstructions=[...(next.governanceInstructions||[]).filter(item=>item.id!==record.id),record];audit(next,session,record,mutation.action,old?'Уточнён проект поручения.':'Подготовлен проект поручения.',now,old);return{state:next,targetMemberships:targets};
 }
 if(mutation.action==='governance.meeting.save'){
  object(mutation,['action','id','version','input'],'Собрание');const old=mutation.id?mutationRecord(state,session,{id:mutation.id,version:mutation.version},'meeting',now) as GovernanceMeeting:null;
  if(old&&(!controls(state,session,old,now)||!['draft','announced'].includes(old.status)))denied('Зарегистрированный протокол или отменённое собрание не изменяется этой формой.');
  if(!old&&mutation.version!==0)throw new ApiError(409,'CONFLICT','Для новой записи используйте начальную версию.');
  const input=meetingInput(state,session,mutation.input,now);if(old&&input.entityId!==old.entityId)invalid('Дом собрания не меняется.');
  if(old?.status==='announced'&&meetingKeys.filter(key=>!meetingResultKeys.includes(key)).some(key=>JSON.stringify(input[key as keyof GovernanceMeetingInput])!==JSON.stringify(old[key as keyof GovernanceMeetingInput])))invalid('После регистрации уведомления повестка, сроки и уведомление сохраняются. Для переноса отмените запись и подготовьте новое собрание.','GOVERNANCE_MEETING_FROZEN');
  const record:GovernanceMeeting={...input,id:old?.id||`meeting-${crypto.randomUUID()}`,status:old?.status||'draft',version:(old?.version||0)+1,createdAt:old?.createdAt||now,updatedAt:now,createdBy:old?.createdBy||session.actor,createdByParticipantId:old?.createdByParticipantId||currentParticipantId(session),createdByPrincipalId:old?.createdByPrincipalId||session.principalId,createdByOrganizationId:old?.createdByOrganizationId??(session.isOwner?null:session.membership?.organizationId||null),announcedAt:old?.announcedAt||null,recordedAt:null,cancelReason:''};
  next.governanceMeetings=[...(next.governanceMeetings||[]).filter(item=>item.id!==record.id),record];audit(next,session,record,mutation.action,old?'Уточнена запись собрания.':'Подготовлена запись собрания.',now,old);return{state:next,targetMemberships:[]};
 }
 if(mutation.action.startsWith('governance.instruction.')){
  const allowed:Record<string,string[]>={issue:['action','id','version'],respond:['action','id','version','text','documentIds'],review:['action','id','version','responseId','decision','comment'],reschedule:['action','id','version','assigneeId','dueDate','reviewDueDate','remindDays','reason'],withdraw:['action','id','version','reason']};
  const operation=mutation.action.split('.').at(-1)!;if(!allowed[operation])invalid('Неизвестное действие.');object(mutation,allowed[operation],'Поручение');
  const previous=mutationRecord(state,session,mutation as {id:string;version:number},'instruction',now) as GovernanceInstruction;
  const record=next.governanceInstructions!.find(item=>item.id===previous.id)!;
  if(mutation.action==='governance.instruction.issue'){
   if(!controls(state,session,previous,now)||previous.status!=='draft')denied();if(!previous.assigneeId)invalid('Назначьте исполнителя до направления поручения.');
   const selected=assignee(state,session,previous.entityId,previous.assigneeId,members,now);if(!session.isOwner&&selected.context?.principalId===previous.createdByPrincipalId)invalid('Для поручения выберите другого исполнителя; ответ должен иметь независимую проверку.');
   documents(state,session,previous.entityId,previous.documentIds,now,previous.kind!=='internal');
   if(selected.context)documents(state,selected.context,previous.entityId,previous.documentIds,now);
   if(previous.kind==='received_order'&&(!previous.authorityName||!previous.authorityNumber||!previous.authorityDate||!previous.documentIds.length))invalid('Для полученного предписания укажите орган, номер, дату и исходный файл.','GOVERNANCE_ORDER_BASIS');
   if(previous.kind==='owners_decision'){
    const meeting=state.governanceMeetings?.find(item=>item.id===previous.meetingId&&item.status==='recorded');
    if(!meeting&&!previous.documentIds.length)invalid('Укажите зарегистрированный протокол собрания или приложите исходный протокол решения.','GOVERNANCE_DECISION_BASIS');
    if(meeting){if(!canReadGovernanceMeeting(state,session,meeting,now)||!meeting.protocolDocumentId)denied('Протокол собрания недоступен.');documents(state,session,previous.entityId,[meeting.protocolDocumentId],now,true);if(selected.context)documents(state,selected.context,previous.entityId,[meeting.protocolDocumentId],now,true);}
   }
   targets=selected.members;record.assigneeLabel=selected.label;record.status='issued';record.issuedAt=now;
  }else if(mutation.action==='governance.instruction.respond'){
   if(!responseAllowed(state,session,previous,now))denied('Ответ направляет назначенный исполнитель с действующими правами.');
   const text=string(mutation.text,'Ответ',8000,true),documentIds=ids(mutation.documentIds);documents(state,session,previous.entityId,documentIds,now);
   record.responses.push({id:`response-${crypto.randomUUID()}`,number:record.responses.length+1,text,documentIds,submittedAt:now,submittedBy:session.actor,submittedByParticipantId:currentParticipantId(session),submittedByPrincipalId:session.principalId,decision:null,comment:'',reviewedAt:null,reviewedBy:null});record.status='answered';
  }else if(mutation.action==='governance.instruction.review'){
   if(!reviewAllowed(state,session,previous,now))denied('Проверку выполняет уполномоченный руководитель; собственный ответ сотрудник не принимает.');
   if(!['accept','return'].includes(mutation.decision))invalid('Выберите решение по ответу.');const response=record.responses.at(-1)!;if(response.id!==mutation.responseId)throw new ApiError(409,'CONFLICT','Представлен другой ответ. Сверьте текущую подачу.');
   response.comment=string(mutation.comment,'Основание решения',3000,true);response.decision=mutation.decision==='accept'?'accepted':'returned';response.reviewedAt=now;response.reviewedBy=session.actor;record.status=mutation.decision==='accept'?'closed':'returned';if(mutation.decision==='accept')record.closedAt=now;
  }else if(mutation.action==='governance.instruction.reschedule'){
   if(!controls(state,session,previous,now)||!['issued','returned'].includes(previous.status))denied('Сроки и исполнителя меняют до подачи ответа.');
   const dueDate=day(mutation.dueDate)!,reviewDueDate=day(mutation.reviewDueDate,true);if(reviewDueDate&&reviewDueDate<dueDate)invalid('Срок проверки не может предшествовать сроку ответа.');const selected=assignee(state,session,previous.entityId,id(mutation.assigneeId)!,members,now);if(!session.isOwner&&selected.context?.principalId===previous.createdByPrincipalId)invalid('Выберите другого исполнителя.');if(selected.context){documents(state,selected.context,previous.entityId,previous.documentIds,now);if(previous.kind==='owners_decision'&&previous.meetingId){const meeting=state.governanceMeetings?.find(item=>item.id===previous.meetingId&&item.status==='recorded');if(!meeting||!meeting.protocolDocumentId||!canReadGovernanceMeeting(state,selected.context,meeting,now))denied('Основание решения недоступно новому исполнителю.');documents(state,selected.context,previous.entityId,[meeting.protocolDocumentId],now,true);}}targets=selected.members;
   record.assigneeId=mutation.assigneeId;record.assigneeLabel=selected.label;record.dueDate=dueDate;record.reviewDueDate=reviewDueDate;record.remindDays=remind(mutation.remindDays);record.changeReason=string(mutation.reason,'Причина изменения',2000,true);
  }else if(mutation.action==='governance.instruction.withdraw'){
   if(!controls(state,session,previous,now)||['closed','withdrawn'].includes(previous.status))denied();record.status='withdrawn';record.changeReason=string(mutation.reason,'Причина отзыва',2000,true);record.closedAt=now;
  }
  record.version++;record.updatedAt=now;audit(next,session,record,mutation.action,({issue:'Поручение направлено исполнителю.',respond:'Получен ответ на поручение.',review:record.status==='closed'?'Ответ принят для внутреннего контроля; поручение закрыто.':'Ответ возвращён с замечаниями.',reschedule:'Уточнены сроки или исполнитель поручения.',withdraw:'Внутреннее поручение отозвано с основанием.'} as Record<string,string>)[operation],now,previous);return{state:next,targetMemberships:targets};
 }
 if(mutation.action.startsWith('governance.meeting.')){
  object(mutation,mutation.action==='governance.meeting.cancel'?['action','id','version','reason']:['action','id','version'],'Собрание');
  const previous=mutationRecord(state,session,mutation as {id:string;version:number},'meeting',now) as GovernanceMeeting;if(!controls(state,session,previous,now))denied();const record=next.governanceMeetings!.find(item=>item.id===previous.id)!;
  if(mutation.action==='governance.meeting.announce'){
   if(previous.status!=='draft')invalid('Уведомление уже зарегистрировано или собрание завершено.');if(!previous.noticeDate||!previous.noticeMethod)invalid('Укажите дату и способ фактически выполненного уведомления.');if(previous.noticeDate>governanceCalendarDay(now))invalid('Зарегистрируйте уведомление после фактической даты его выполнения.');if(previous.format!=='in_person'&&!previous.votingEndsAt)invalid('Укажите окончание письменного или электронного голосования.');documents(state,session,previous.entityId,previous.noticeDocumentIds,now);record.status='announced';record.announcedAt=now;
  }else if(mutation.action==='governance.meeting.record'){
   if(previous.status!=='announced')invalid('Сначала зарегистрируйте уведомление о собрании.');if(!previous.protocolDocumentId||!previous.protocolDate||!previous.protocolNumber||!previous.chair||!previous.secretary||!previous.decisions)invalid('Для протокола нужны файл, номер, дата, председатель, секретарь и решения.');
   if(previous.protocolDate>governanceCalendarDay(now)||Date.parse(previous.votingEndsAt||previous.scheduledAt)>Date.parse(now))invalid('Протокол регистрируется по завершённому собранию или голосованию.');if(previous.protocolDate<governanceCalendarDay(previous.votingEndsAt||previous.scheduledAt))invalid('Дата протокола не может предшествовать окончанию собрания или голосования.');documents(state,session,previous.entityId,[previous.protocolDocumentId],now,true);record.status='recorded';record.recordedAt=now;
  }else if(mutation.action==='governance.meeting.cancel'){
   if(!['draft','announced'].includes(previous.status))invalid('Завершённое собрание сохраняется в истории.');record.cancelReason=string(mutation.reason,'Причина отмены',2000,true);record.status='cancelled';
  }else invalid('Неизвестное действие.');
  record.version++;record.updatedAt=now;audit(next,session,record,mutation.action,record.status==='announced'?'Зарегистрированы сведения об уведомлении о собрании.':record.status==='recorded'?'Зарегистрирован протокол и решения собрания.':'Собрание отменено с основанием.',now,previous);return{state:next,targetMemberships:[]};
 }
 invalid('Неизвестное действие управления.');
}

export function governanceProjection(state:WorkspaceState,session:WorkspaceSession,now=new Date().toISOString()):Pick<WorkspaceState,'governanceInstructions'|'governanceMeetings'>{
 const visibleDocuments=new Set(state.documents.filter(doc=>canReadDocument(state,session,doc,now)).map(doc=>doc.id));
 const meetings=(state.governanceMeetings||[]).filter(item=>canReadGovernanceMeeting(state,session,item,now)).map(item=>{const result=structuredClone(item);delete result.createdByPrincipalId;if(!controls(state,session,item,now)){result.createdBy='';result.createdByParticipantId='';if(result.createdByOrganizationId!==session.membership?.organizationId)result.createdByOrganizationId=null;if(item.status!=='recorded'){result.protocolDocumentId=null;result.protocolNumber='';result.protocolDate=null;result.chair='';result.secretary='';result.decisions='';result.publicationNote='';}}result.noticeDocumentIds=item.noticeDocumentIds.filter(value=>visibleDocuments.has(value));if(result.protocolDocumentId&&!visibleDocuments.has(result.protocolDocumentId)){result.protocolDocumentId=null;result.documentsRestricted=true;}if(result.noticeDocumentIds.length!==item.noticeDocumentIds.length)result.documentsRestricted=true;return result;});
 const meetingIds=new Set(meetings.map(item=>item.id));
 const instructions=(state.governanceInstructions||[]).filter(item=>canReadGovernanceInstruction(state,session,item,now)).map(item=>{const result=structuredClone(item);delete result.createdByPrincipalId;if(!session.isOwner){result.createdBy='Уполномоченный участник';result.createdByParticipantId='';if(result.createdByOrganizationId!==session.membership?.organizationId)result.createdByOrganizationId=null;}result.documentIds=item.documentIds.filter(value=>visibleDocuments.has(value));if(result.documentIds.length!==item.documentIds.length)result.documentsRestricted=true;result.responses=result.responses.map(response=>{delete response.submittedByPrincipalId;if(!session.isOwner){response.submittedByParticipantId='';response.submittedBy='Исполнитель';response.reviewedBy=response.reviewedBy?'Уполномоченный участник':null;}const original=response.documentIds;response.documentIds=original.filter(value=>visibleDocuments.has(value));if(original.length!==response.documentIds.length)result.documentsRestricted=true;return response;});if(result.meetingId&&!meetingIds.has(result.meetingId)){result.meetingId=null;result.linksRestricted=true;}if(result.workId&&!state.works.some(work=>work.id===result.workId&&permitted(state,session,work.entityId,'works','read',now))){result.workId=null;result.linksRestricted=true;}return result;});
 return{governanceInstructions:instructions,governanceMeetings:meetings};
}
export function governanceMeta(state:WorkspaceState,session:WorkspaceSession,now=new Date().toISOString()):GovernanceMeta{
 const result:GovernanceMeta={createEntityIds:state.entities.filter(item=>canPrepareGovernance(state,session,item.id,now)).map(item=>item.id),instructions:{},meetings:{},inbox:{items:[],unreadCount:0,generatedAt:now}};
 const participant=currentParticipantId(session),today=governanceCalendarDay(now);const receipts=new Map((state.governanceReceipts||[]).filter(item=>item.participantId===participant).map(item=>[item.notificationId,item.readAt]));
 for(const item of state.governanceInstructions||[]){if(!canReadGovernanceInstruction(state,session,item,now))continue;const manage=controls(state,session,item,now);const respond=responseAllowed(state,session,item,now),review=reviewAllowed(state,session,item,now);result.instructions[item.id]={edit:manage&&item.status==='draft',issue:manage&&item.status==='draft',respond,review,reschedule:manage&&['issued','returned'].includes(item.status),withdraw:manage&&!['closed','withdrawn'].includes(item.status)};
  if(item.kind==='received_order'&&item.status!=='draft'&&item.authorityDueDate&&item.authorityDueDate<today&&(manage||item.assigneeId===participant)){
   const sourceNoticeId=`governance-source:${item.id}:${item.authorityDueDate}`;
   result.inbox.items.push({id:sourceNoticeId,instructionId:item.id,entityId:item.entityId,title:item.title,detail:'Срок, указанный в исходном документе органа, прошёл. Внутренний перенос его не изменяет; исполнение проверяется по подтверждающим документам.',dueDate:item.authorityDueDate,severity:['closed','withdrawn'].includes(item.status)?'warning':'danger',readAt:receipts.get(sourceNoticeId)||null,at:item.issuedAt||item.updatedAt});
  }
  if(!['issued','returned','answered'].includes(item.status)||!(manage||item.assigneeId===participant))continue;
  const reviewing=item.status==='answered';const dueDate=reviewing?manage?item.reviewDueDate:null:item.dueDate;if(reviewing&&!manage)continue;
  const distance=dueDate?(Date.parse(dueDate+'T00:00:00Z')-Date.parse(today+'T00:00:00Z'))/86400000:null;
  const overdue=distance!==null&&distance<0,soon=distance!==null&&distance>=0&&distance<=item.remindDays;
  const kind=overdue?'overdue':soon?'due':reviewing?'answer':item.status==='returned'?'returned':'issued';
  const noticeId=`governance:${item.id}:${item.version}:${kind}:${dueDate||''}`;
  result.inbox.items.push({id:noticeId,instructionId:item.id,entityId:item.entityId,title:item.title,detail:overdue?(reviewing?'Срок проверки ответа прошёл.':'Срок ответа на поручение прошёл.'):soon?(reviewing?'Приближается срок проверки ответа.':'Приближается срок ответа на поручение.'):reviewing?'Получен ответ. Требуется решение по представленным материалам.':item.status==='returned'?'Ответ возвращён с замечаниями. Требуется новая подача.':'Поручение направлено исполнителю.',dueDate,severity:overdue?'danger':soon||item.status==='returned'?'warning':'info',readAt:receipts.get(noticeId)||null,at:item.updatedAt});
 }
 for(const item of state.governanceMeetings||[]){if(!canReadGovernanceMeeting(state,session,item,now))continue;const manage=controls(state,session,item,now);result.meetings[item.id]={edit:manage&&['draft','announced'].includes(item.status),announce:manage&&item.status==='draft',record:manage&&item.status==='announced',cancel:manage&&['draft','announced'].includes(item.status)};}
 const rank={danger:0,warning:1,info:2};result.inbox.items.sort((a,b)=>Number(!!a.readAt)-Number(!!b.readAt)||rank[a.severity]-rank[b.severity]||b.at.localeCompare(a.at));result.inbox.unreadCount=result.inbox.items.filter(item=>!item.readAt).length;return result;
}
