import { getContext, checkOrigin, apiFailure, readJson, ApiError } from '@/lib/server-context';
import { database, loadWorkspace } from '@/lib/repository';
import { createInvitation, listAccess, listAccessPage, revokeAccess, updateMembership, publicMembership, type SqlDatabase } from '@/lib/membership-store';
import type { AccessRegistryKind } from '@/lib/access-registry-contracts';
import { requireOwner } from '@/lib/workspace-policy';
import type { InviteInput, MemberGrantInput } from '@/lib/membership-contracts';
export const dynamic='force-dynamic';
export async function GET(request:Request) {
  try {
    const ctx=await getContext(request);requireOwner(ctx);
    const params=new URL(request.url).searchParams;
    for(const key of params.keys()) {
      if(!['workspaceId','membershipId','kind','organizationId','search','cursor','limit'].includes(key)||params.getAll(key).length!==1) throw new ApiError(422,'VALIDATION','Некорректные параметры реестра доступа.');
    }
    const db=database() as unknown as SqlDatabase;
    if(!params.has('kind')) {
      if([...params.keys()].some(key=>!['workspaceId','membershipId'].includes(key))) throw new ApiError(422,'VALIDATION','Укажите вид реестра доступа.');
      const access=await listAccess(db,ctx.workspaceId);
      return Response.json({...access,members:access.members.map(publicMembership)},{headers:{'Cache-Control':'no-store'}});
    }
    const limit=params.get('limit');
    if(limit!==null&&!/^[1-9]\d{0,2}$/.test(limit)) throw new ApiError(422,'VALIDATION','Некорректный размер страницы.');
    const result=await listAccessPage(db,ctx.workspaceId,{
      kind:params.get('kind') as AccessRegistryKind,
      ...(params.has('organizationId')?{organizationId:params.get('organizationId')!}:{}),
      ...(params.has('search')?{search:params.get('search')!}:{}),
      ...(params.has('cursor')?{cursor:params.get('cursor')!}:{}),
      ...(limit!==null?{limit:Number(limit)}:{}),
    });
    return Response.json(result.kind==='members'?{...result,items:result.items.map(publicMembership)}:result,{headers:{'Cache-Control':'no-store'}});
  } catch(error) {return apiFailure(error);}
}
export async function POST(request:Request) {
  try{
    const ctx=await getContext(request);checkOrigin(request);requireOwner(ctx);
    const body=await readJson(request,30_000) as {action?:string;invitation?:InviteInput;id?:string;expectedVersion?:number;grant?:MemberGrantInput};const db=database() as unknown as SqlDatabase;
    if(body?.action==='invitation.create') {
      const state=await loadWorkspace(ctx.ownerId);
      if(typeof body.invitation?.email==='string'&&body.invitation.email.trim().toLowerCase()===ctx.email) throw new ApiError(422,'SELF_INVITE','Владелец уже имеет полный доступ.');
      const result=await createInvitation(db,ctx.workspaceId,ctx.ownerId,state,body.invitation!,new Date().toISOString());
      return Response.json(result,{headers:{'Cache-Control':'no-store'}});
    }
    if(body?.action==='member.update') {
      if(Array.isArray(body)||Object.keys(body).some(key=>!['action','id','expectedVersion','grant'].includes(key))) throw new ApiError(422,'VALIDATION','Неизвестный параметр изменения полномочий.');
      const state=await loadWorkspace(ctx.ownerId);
      const member=await updateMembership(db,ctx.workspaceId,ctx.ownerId,state,body.id!,body.expectedVersion!,body.grant!);
      return Response.json({member:publicMembership(member)},{headers:{'Cache-Control':'no-store'}});
    }
    if(body?.action==='member.revoke'||body?.action==='invitation.revoke') {
      await revokeAccess(db,ctx.workspaceId,ctx.ownerId,body.action==='member.revoke'?'member':'invitation',body.id!,new Date().toISOString(),body.expectedVersion);
      return Response.json({ok:true},{headers:{'Cache-Control':'no-store'}});
    }
    throw new ApiError(422,'ACTION','Неизвестное действие доступа.');
  }catch(error){return apiFailure(error);}
}
