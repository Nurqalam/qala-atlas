import { workspaceReadResponse, workspaceReplyJson, WORKSPACE_REPLY_LIMIT } from '@/lib/workspace-view';
import { assertExpectedWorkspaceRevision } from '@/lib/workspace-write-guard';
import { env } from 'cloudflare:workers';
import { applyMandateMutation } from '@/lib/mandates';
import { loadMandateSubjectMembership } from '@/lib/mandate-store';
import { assertMandateOriginals, loadMandateProjectionMemberships } from '@/lib/mandate-server';
import type { MandateMutation } from '@/lib/mandate-contracts';
import { applyRequestMutation } from '@/lib/requests';
import { loadRequestMemberships, loadRequestApplicantMembership } from '@/lib/request-store';
import type { RequestMutation } from '@/lib/request-contracts';
import { applyMediaMutation } from '@/lib/publications';
import type { MediaMutation } from '@/lib/media-contracts';
import { applyGovernanceMutation } from '@/lib/governance';
import type { GovernanceMutation } from '@/lib/governance-contracts';
import { loadGovernanceMemberships } from '@/lib/governance-store';
import { applyRegulatoryMutation } from '@/lib/regulatory';
import { applyDataReviewMutation } from '@/lib/data-review';
import { applyBankReconciliationMutation } from '@/lib/bank-reconciliation';
import type { BankReconciliationMutation } from '@/lib/bank-reconciliation-contracts';
import type { DataReviewMutation } from '@/lib/data-review-contracts';
import type { RegulatoryMutation } from '@/lib/regulatory-contracts';
import { applyMutation } from '@/lib/domain';
import { applyR10Batch } from '@/lib/training-r10-batch';
import type { Mutation } from '@/lib/contracts';
import { getContext, checkOrigin, apiFailure, ApiError, readJson, workspaceResponse } from '@/lib/server-context';
import { database, loadWorkspace, saveWorkspace } from '@/lib/repository';
import { authorizeMutation } from '@/lib/workspace-policy';
import { applyWorkAssignment } from '@/lib/work-responsibility';
import { appendWorkEvent, applyInboxRead } from '@/lib/work-inbox';
import { loadWorkTeamMemberships } from '@/lib/work-team-store';
import type { SqlDatabase } from '@/lib/membership-store';
import type { WorkspaceMembership } from '@/lib/membership-contracts';
export const dynamic='force-dynamic';
export async function GET(request:Request) {
  try{const ctx=await getContext(request);const state=await loadWorkspace(ctx.ownerId);const members=await loadMandateProjectionMemberships(database() as unknown as SqlDatabase,state,ctx);return await workspaceReadResponse(request,workspaceResponse(ctx,state,members),ctx.principalId);}catch(error){return apiFailure(error);}
}
export async function POST(request:Request) {
  try {
    const ctx=await getContext(request);checkOrigin(request);
    const mutation=await readJson(request) as Mutation;
    if(mutation?.action==='document.add') throw new ApiError(403,'UPLOAD_REQUIRED','Добавьте документ через загрузку файла.');
    const previous=await loadWorkspace(ctx.ownerId);
    assertExpectedWorkspaceRevision(request,previous.revision);
    const now=new Date().toISOString();
    let state;let targets:WorkspaceMembership[]=[];
    if ((mutation as {action?: string})?.action==='training.r10.batch') {
      state=applyR10Batch(previous,ctx,mutation,now);
    } else if(typeof mutation?.action==='string'&&mutation.action.startsWith('mandate.')) {
      const input=mutation as MandateMutation;
      const member=await loadMandateSubjectMembership(database() as unknown as SqlDatabase,ctx,previous,input);
      const result=applyMandateMutation(previous,ctx,input,member,now);state=result.state;targets=result.targetMemberships;
      await assertMandateOriginals(state,input,env.BUCKET);
    } else if(typeof mutation?.action==='string'&&mutation.action.startsWith('request.')) {
      const input=mutation as RequestMutation;
      const entityId=input.action==='request.assign'?previous.requests?.find(item=>item.id===input.id)?.entityId:undefined;
      const members=entityId?await loadRequestMemberships(database() as unknown as SqlDatabase,previous,ctx,entityId,now):[];
      const record=input.action==='request.respond'?previous.requests?.find(item=>item.id===input.id):undefined;
      const applicant=input.action==='request.respond'&&Array.isArray(input.documentIds)&&input.documentIds.length&&record?await loadRequestApplicantMembership(database() as unknown as SqlDatabase,ctx,record,now):null;
      const result=applyRequestMutation(previous,ctx,input,members,now,applicant);state=result.state;targets=result.targetMemberships;
    } else if(typeof mutation?.action==='string'&&mutation.action.startsWith('bank-statement.')) {
      state=applyBankReconciliationMutation(previous,ctx,mutation as BankReconciliationMutation,now);
    } else if(typeof mutation?.action==='string'&&mutation.action.startsWith('data-review.')) {
      state=applyDataReviewMutation(previous,ctx,mutation as DataReviewMutation,now);
    } else if(typeof mutation?.action==='string'&&mutation.action.startsWith('regulatory.')) {
      state=applyRegulatoryMutation(previous,ctx,mutation as RegulatoryMutation,now);
    } else if(typeof mutation?.action==='string'&&mutation.action.startsWith('governance.')) {
      const input=mutation as GovernanceMutation;
      const assigning=['governance.instruction.save','governance.instruction.issue','governance.instruction.reschedule'].includes(input.action);
      const entityId=input.action==='governance.instruction.save'?input.input?.entityId:'id' in input?previous.governanceInstructions?.find(item=>item.id===input.id)?.entityId:undefined;
      const members=assigning&&entityId?await loadGovernanceMemberships(database() as unknown as SqlDatabase,previous,ctx,entityId,now):[];
      const result=applyGovernanceMutation(previous,ctx,input,members,now);state=result.state;targets=result.targetMemberships;
    } else if(['publication.save','publication.status','document.links'].includes(mutation?.action)) {
      state=applyMediaMutation(previous,ctx,mutation as MediaMutation,now);
    } else {
      authorizeMutation(previous,ctx,mutation);
    if(mutation.action==='work.assign') {
      const members=await loadWorkTeamMemberships(database() as unknown as SqlDatabase,previous,ctx,mutation.id,now);
      const result=applyWorkAssignment(previous,ctx,mutation,members,now);state=result.state;targets=result.targetMemberships;
    } else if(mutation.action==='inbox.read') state=applyInboxRead(previous,ctx,mutation,now);
    else state=applyMutation(previous,mutation,ctx.actor,now,{organizationId:ctx.isOwner?null:ctx.membership?.organizationId||null,principalId:ctx.principalId,isOwner:ctx.isOwner});
    }
    if(state!==previous)state=appendWorkEvent(previous,state,mutation,now);
    const mandateMembers=await loadMandateProjectionMemberships(database() as unknown as SqlDatabase,state,ctx);
    // Projection and serialization belong to accepting a command. In particular
    // relation edits must not commit and then fail while preparing their reply.
    const json=workspaceReplyJson(workspaceResponse(ctx,state,mandateMembers));
    if(new TextEncoder().encode(json).byteLength>WORKSPACE_REPLY_LIMIT)throw new ApiError(422,'RESPONSE_LIMIT','Ответ пространства превышает 16 МБ. Изменения не сохранены; используйте предметный городской запрос или уточните область доступа.');
    if(state!==previous)await saveWorkspace(ctx.ownerId,previous,state,ctx,targets);
    return new Response(json,{headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});
  }catch(error){return apiFailure(error);}
}
