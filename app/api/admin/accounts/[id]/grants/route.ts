import { apiFailure, getContext, readJson, ApiError } from '@/lib/server-context';
import { requireStandalone } from '@/lib/standalone-runtime';
import { loadWorkspace } from '@/lib/repository';
import { validateMemberGrant, membership, publicMembership } from '@/lib/membership-store';
import { assignmentForOrganization, isOrganizationAssignmentActive } from '@/lib/organization-assignments';
import { isAccessPeriodActive } from '@/lib/access';
import type { MemberGrantInput } from '@/lib/membership-contracts';
export const dynamic='force-dynamic';
function subject(request:Request):string {
  const match=/\/accounts\/([^/]+)\/grants$/.exec(new URL(request.url).pathname);
  if(!match) throw new ApiError(404,'ACCOUNT','Аккаунт не найден.');
  return decodeURIComponent(match[1]);
}
export async function GET(request:Request) {
  try {
    const runtime=requireStandalone();runtime.auth.checkRequest(request);runtime.auth.assertAdmin(runtime.currentIdentity());
    const id=subject(request);if(!runtime.auth.account(id)) throw new ApiError(404,'ACCOUNT','Аккаунт не найден.');
    const context=await getContext(request),state=await loadWorkspace(context.ownerId);
    const rows=runtime.db.raw.prepare('SELECT * FROM workspace_members WHERE principal_id=? AND workspace_id=? ORDER BY id').all(id,context.workspaceId);
    return Response.json({members:rows.map(row=>publicMembership(membership(row))),entities:state.entities.filter(entity=>entity.status!=='archived').map(({id,name,typeId})=>({id,name,typeId})),assignments:state.organizationAssignments??[],revision:state.revision},{headers:{'Cache-Control':'no-store'}});
  } catch(error){return apiFailure(error);}
}
export async function POST(request:Request) {
  try {
    const runtime=requireStandalone();runtime.auth.checkRequest(request);const actor=runtime.currentIdentity();runtime.auth.assertAdmin(actor);
    const id=subject(request),account=runtime.auth.account(id);if(!account) throw new ApiError(404,'ACCOUNT','Аккаунт не найден.');
    const body=await readJson(request,30000) as {action:string;id?:string;expectedVersion?:number;grant?:MemberGrantInput};
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!['action','id','expectedVersion','grant'].includes(key))||!['create','update','revoke'].includes(body.action)) throw new ApiError(422,'ACTION','Некорректное действие полномочий.');
    const context=await getContext(request),state=await loadWorkspace(context.ownerId),now=new Date().toISOString();
    const grant=body.action==='revoke'?null:validateMemberGrant(state,body.grant!,now);
    if(grant?.organizationId) {
      const assignment=assignmentForOrganization(state,grant.organizationId);
      if(!assignment||!isOrganizationAssignmentActive(assignment,now)) throw new ApiError(422,'ASSIGNMENT_REQUIRED','Сначала сохраните действующее закрепление домов и разделов за организацией в кабинете организации.');
    }
    const result=runtime.auth.transaction(actor,()=>{
      const raw=runtime.db.raw,ws=context.workspaceId;
      const header=raw.prepare('SELECT revision FROM workspaces WHERE id=? AND owner_id=? AND initialized=1').get(ws,context.ownerId);
      if(header?.revision!==state.revision) throw new ApiError(409,'CONFLICT','Объекты или закрепления уже изменились. Обновите форму.');
      const accountNow=runtime.auth.account(id);if(!accountNow||accountNow.version!==account.version) throw new ApiError(409,'CONFLICT','Аккаунт изменён. Обновите форму.');
      let row:Record<string,unknown>|undefined;
      if(body.action==='create') {
        row=raw.prepare('SELECT * FROM workspace_members WHERE workspace_id=? AND principal_id=? AND organization_id IS ?').get(ws,id,grant!.organizationId);
        if(row&&!row.revoked_at&&isAccessPeriodActive(String(row.valid_from),row.valid_to?String(row.valid_to):null,now)) throw new ApiError(409,'MEMBERSHIP_EXISTS','Действующее представительство уже существует. Измените его полномочия.');
        if(row) raw.prepare('UPDATE workspace_members SET email=?,role=?,entity_ids=?,modules=?,valid_to=?,revoked_at=NULL,version=version+1 WHERE id=?').run(account.email,grant!.role,JSON.stringify(grant!.entityIds),JSON.stringify(grant!.modules),grant!.validTo,row.id);
        else {const memberId='member-'+crypto.randomUUID();raw.prepare('INSERT INTO workspace_members (id,workspace_id,principal_id,email,organization_id,role,entity_ids,modules,valid_from,valid_to,revoked_at,version,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,NULL,1,?)').run(memberId,ws,id,account.email,grant!.organizationId,grant!.role,JSON.stringify(grant!.entityIds),JSON.stringify(grant!.modules),now,grant!.validTo,actor!.principalId);row={id:memberId};}
      } else {
        row=raw.prepare('SELECT * FROM workspace_members WHERE workspace_id=? AND principal_id=? AND id=?').get(ws,id,body.id);
        if(!row||row.version!==body.expectedVersion||row.revoked_at||!isAccessPeriodActive(String(row.valid_from),row.valid_to?String(row.valid_to):null,now)) throw new ApiError(409,'CONFLICT','Представительство изменено или отозвано. Обновите форму.');
        if(body.action==='revoke') raw.prepare('UPDATE workspace_members SET revoked_at=?,version=version+1 WHERE id=?').run(now,row.id);
        else {if(grant!.organizationId!==row.organization_id) throw new ApiError(422,'MEMBERSHIP_ORGANIZATION','Для другой организации создайте отдельное представительство.');raw.prepare('UPDATE workspace_members SET role=?,entity_ids=?,modules=?,valid_to=?,version=version+1 WHERE id=?').run(grant!.role,JSON.stringify(grant!.entityIds),JSON.stringify(grant!.modules),grant!.validTo,row.id);}
      }
      const current=raw.prepare('SELECT * FROM workspace_members WHERE id=?').get(row!.id)!;
      raw.prepare('INSERT INTO auth_audit VALUES (?,?,?,?,?,?)').run(crypto.randomUUID(),now,actor!.principalId,'membership.'+body.action,id,JSON.stringify({membershipId:current.id,version:current.version}));
      return publicMembership(membership(current));
    },true);
    return Response.json({member:result},{headers:{'Cache-Control':'no-store'}});
  } catch(error){return apiFailure(error);}
}
