import { incidentInbox } from './city-incidents';
import { mandateMeta } from './mandates';
import { requestMeta } from './requests';
import { governanceMeta } from './governance';
import { regulatoryMeta } from './regulatory';
import { dataReviewMeta } from './data-review';
import { bankReconciliationMeta } from './bank-reconciliation';
import { DATA_POLICY } from './data-governance';
import { publicationPermissions, publicationCreateEntityIds } from './publications';
import { getChatGPTUser } from '@/app/chatgpt-auth';
import type { WorkspaceMeta, WorkspaceState, WorkspaceResponse } from './contracts';
import { trainingReportRecordIds } from './report-dataset';
import type { WorkspaceMembership, WorkspaceSession } from './membership-contracts';
import { ensureWorkspace, database } from './repository';
import { findMembership, loadParticipantOrganizations, type SqlDatabase } from './membership-store';
import { labelAssignedOrganizations } from './participant-labels';
import { filterWorkspace, organizationReferences, workspacePermissions, recordCreationPermissions, effectiveAssignedEntityIds, workPermissions, documentRevisionPermissions } from './workspace-policy';
import { ApiError } from './api-error';
import { currentParticipantId } from './work-participants';
import { workInbox } from './work-inbox';
import { houseFinancialScopeCoverage } from './house-financial-report';
import { requestContextSelectors } from './membership-context';
import { standaloneRuntime } from './standalone-runtime';
export { ApiError } from './api-error';

export async function getIdentity():Promise<{principalId:string;email:string;actor:string;signedIn:boolean;storage:'cloud'|'preview'|'standalone'}> {
  const standalone=standaloneRuntime();
  if(standalone) {
    const who=standalone.currentIdentity();standalone.auth.assertSession(who);
    if(!who) throw new ApiError(401,'AUTH_REQUIRED','Войдите в аккаунт.');
    return {principalId:who.principalId,email:who.email,actor:who.actor,signedIn:true,storage:'standalone'};
  }
  // This flag is emitted only by the explicitly selected portable dev server.
  // Localhost cookies and incoming auth headers cannot select another owner.
  if(import.meta.env.DEV && import.meta.env.QALA_LOCAL_PROJECT === true) return {principalId:'local-development-owner',email:'owner@qala.test',actor:'Оператор · локальная проверка',signedIn:false,storage:'preview'};
  const user=await getChatGPTUser();
  if(user) return {principalId:user.userId,email:user.email.trim().toLowerCase(),actor:user.displayName.slice(0,180),signedIn:true,storage:'cloud'};
  if(import.meta.env.DEV) return {principalId:'local-development-owner',email:'owner@qala.test',actor:'Оператор · локальная проверка',signedIn:false,storage:'preview'};
  throw new ApiError(401,'AUTH_REQUIRED','Войдите в аккаунт, чтобы открыть своё пространство.');
}
export async function getContext(request?:Request):Promise<WorkspaceSession & {meta:WorkspaceMeta}> {
  const identity=await getIdentity();const standalone=standaloneRuntime();const ownId=standalone?standalone.installation.workspaceId:await ensureWorkspace(identity.principalId);
  const selectors=requestContextSelectors(request);
  const requested=selectors.workspaceId??ownId;
  if(!/^ws_[a-f0-9]{32}$/.test(requested)) throw new ApiError(404,'WORKSPACE','Рабочее пространство не найдено.');
  const header=await database().prepare('SELECT owner_id FROM workspaces WHERE id=? AND initialized=1').bind(requested).first<{owner_id:string}>();
  if(!header) throw new ApiError(404,'WORKSPACE','Рабочее пространство не найдено.');
  const isOwner=standalone?standalone.currentIdentity()?.admin===true:header.owner_id===identity.principalId;
  if(isOwner&&selectors.membershipId!==null) throw new ApiError(403,'MEMBERSHIP_ACCESS','Выбранное представительство не принадлежит этому рабочему контексту. Выберите доступ заново.');
  const membership=isOwner?null:await findMembership(database() as unknown as SqlDatabase,requested,identity.principalId,new Date().toISOString(),selectors.membershipId);
  if(!isOwner&&!membership) throw new ApiError(403,selectors.membershipId?'MEMBERSHIP_ACCESS':standalone?'ACCESS_UNASSIGNED':'WORKSPACE_ACCESS',standalone?'Доступ к объектам ещё не назначен. Обратитесь к администратору.':'Выбранный доступ отсутствует, отозван или закончился. Выберите действующее представительство.');
  const canWrite=isOwner||!!membership&&['operator','manager','lift'].includes(membership.role);
  const participantOrganizations=await loadParticipantOrganizations(database() as unknown as SqlDatabase,requested);
  return {...identity,participantOrganizations,...(standalone&&isOwner?{platformAdmin:true as const}:{}),workspaceId:requested,ownerId:header.owner_id,isOwner,membership,meta:{...(standalone&&isOwner?{platformAdmin:true}:{}),workspaceId:requested,membershipId:membership?.id??null,membershipVersion:membership?.version??0,isOwner,canWrite,storage:identity.storage,signedIn:identity.signedIn,userLabel:isOwner?(standalone?'Администратор установки':'Владелец пространства'):identity.actor,role:isOwner?'owner':canWrite?'member':'viewer',demonstration:standalone?standalone.installation.mode==='test':true}};
}
export function workspaceResponse(context:WorkspaceSession & {meta:WorkspaceMeta},state:WorkspaceState,mandateMembers?:WorkspaceMembership[]):WorkspaceResponse {
  const permissions = workspacePermissions(state, context);
  const createPermissions = recordCreationPermissions(state, context, permissions);
  const canWrite = context.meta.canWrite && (context.isOwner || Object.values(permissions).some(permission => permission.edit.length > 0));
  const organizationRefs = organizationReferences(state,context);
  const filtered = filterWorkspace(state,context,{permissions,createPermissions});
  // Name assigned participants by organizations this reader already receives (entities or references).
  const projected = labelAssignedOrganizations(filtered,context.participantOrganizations,new Map([
    ...filtered.entities.filter(entity=>entity.typeId==='organization').map(entity=>[entity.id,entity.name] as const),
    ...organizationRefs.map(item=>[item.id,item.name] as const),
  ]));
  const trainingIds = trainingReportRecordIds(state.entities, projected.entities);
  return {state:projected,meta:{...context.meta,demonstration:state.mode==='demo',canWrite,permissions,...(trainingIds.length ? { trainingReportRecordIds: trainingIds } : {}),houseFinancialScope:houseFinancialScopeCoverage(state,permissions,context.isOwner),organizationRefs,organizationId:context.membership?.organizationId||null,organizationName:state.entities.find(entity=>entity.id===context.membership?.organizationId&&entity.typeId==='organization')?.name,assignedEntityIds:effectiveAssignedEntityIds(state,context),workPermissions:workPermissions(state,context),documentRevisionPermissions:documentRevisionPermissions(state,context),createPermissions,currentParticipantId:currentParticipantId(context),workInbox:workInbox(state,context),...(state.cityIncidentEvents?.length?{cityIncidents:{inbox:incidentInbox(state,context)}}:{}),governance:governanceMeta(state,context),requests:requestMeta(state,context),mandates:mandateMeta(state,context,undefined,mandateMembers),regulatory:regulatoryMeta(state,context),dataReview:dataReviewMeta(state,context,undefined,permissions),bankReconciliation:bankReconciliationMeta(state,context),dataPolicy:DATA_POLICY,publicationPermissions:publicationPermissions(state,context),publicationCreateEntityIds:publicationCreateEntityIds(state,context)}};
}

export function checkOrigin(request:Request):void {
  const standalone=standaloneRuntime();if(standalone){standalone.auth.checkRequest(request);return;}
  const origin=request.headers.get('origin');
  if(origin&&origin!==new URL(request.url).origin) throw new ApiError(403,'ORIGIN','Запрос с другого сайта отклонён.');
  if(request.headers.get('sec-fetch-site')==='cross-site') throw new ApiError(403,'ORIGIN','Запрос с другого сайта отклонён.');
}
export async function readJson(request:Request,maxBytes=200_000):Promise<unknown> {
  if(!request.headers.get('content-type')?.includes('application/json')) throw new ApiError(415,'CONTENT_TYPE','Требуется JSON.');
  if(Number(request.headers.get('content-length')||'0')>maxBytes) throw new ApiError(413,'TOO_LARGE','Слишком большой запрос.');
  const raw=await request.text();if(new TextEncoder().encode(raw).byteLength>maxBytes) throw new ApiError(413,'TOO_LARGE','Слишком большой запрос.');
  try{return JSON.parse(raw)}catch{throw new ApiError(400,'INVALID_JSON','Некорректный JSON.');}
}
export function apiFailure(error:unknown):Response {
  if(error instanceof ApiError) return Response.json({error:error.message,code:error.code},{status:error.status,headers:{'Cache-Control':'no-store'}});
  if(standaloneRuntime()&&error&&typeof error==='object'&&'status' in error&&'code' in error&&Number.isInteger(error.status)&&Number(error.status)>=400&&Number(error.status)<500) return Response.json({error:'Доступ отклонён. Обновите вход и полномочия.',code:error.code},{status:Number(error.status),headers:{'Cache-Control':'no-store'}});
  const e=error as {code?:string;message?:string};
  if(e?.code==='VALIDATION'||e?.code==='NOT_FOUND'||e?.code==='CONFLICT') return Response.json({error:e.message,code:e.code},{status:e.code==='CONFLICT'?409:e.code==='NOT_FOUND'?404:422,headers:{'Cache-Control':'no-store'}});
  console.error('QALA request failed',error instanceof Error?error.message:'unknown');
  return Response.json({error:'Не удалось сохранить или загрузить данные. Повторите запрос.',code:'SERVER_ERROR'},{status:500,headers:{'Cache-Control':'no-store'}});
}
