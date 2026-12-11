import { apiFailure, checkOrigin, getContext, readJson, ApiError } from '@/lib/server-context';
import { database, loadWorkspace, saveWorkspace } from '@/lib/repository';
import type { SqlDatabase } from '@/lib/membership-store';
import { consistentIncidentRead,incidentReadStamp } from '@/lib/city-read-snapshot';
import { applyIncidentCommand, applyIncidentRead, incidentFingerprint, INCIDENT_LIMITS, validateIncidentCommand } from '@/lib/city-incidents';
import { assertIncidentOriginals, boundedIncidentResponse, incidentMembers, incidentResponse, loadIncidentReadState } from '@/lib/city-incident-server';
export const dynamic='force-dynamic';
export async function GET(request:Request){
  try{const params=new URL(request.url).searchParams;return await consistentIncidentRead({context:()=>getContext(request),stamp:context=>incidentReadStamp(database() as unknown as SqlDatabase,context),read:context=>loadIncidentReadState(context,params.get('id')||''),response:async(state,context)=>boundedIncidentResponse(await incidentResponse(state,context,params),params)});}catch(error){return apiFailure(error);}
}
export async function POST(request:Request){
  try{
    checkOrigin(request);const command=validateIncidentCommand(await readJson(request,INCIDENT_LIMITS.bodyBytes));
    const fingerprint=command.action==='read'?'':await incidentFingerprint(command);
    for(let attempt=0;attempt<5;attempt++){
      const context=await getContext(request),previous=await loadWorkspace(context.ownerId),now=new Date().toISOString(),params=new URLSearchParams();
      const entityId=command.action==='register'?command.input.entityId:command.action==='read'?undefined:previous.cityIncidents?.find(record=>record.id===command.id)?.entityId;
      const members=entityId?await incidentMembers(previous,context,entityId,now):[];
      const applied=command.action==='read'?{state:applyIncidentRead(previous,context,command,now),targets:[],result:undefined}:applyIncidentCommand(previous,context,command,fingerprint,members,now);
      if(applied.result)params.set('id',applied.result.incidentId);
      const documents=command.action==='register'||command.action==='update'?command.input.documentIds:command.action==='close'?command.documentIds:[];
      if(applied.state!==previous)await assertIncidentOriginals(previous,documents);
      const response=await incidentResponse(applied.state,context,params,now,members);if(applied.result)response.result=applied.result;
      // Entire response is serialized and bounded before CAS. A CAS loser discards
      // all prospective IDs and reloads the saved command receipt on retry.
      const accepted=boundedIncidentResponse(response);
      try{if(applied.state!==previous)await saveWorkspace(context.ownerId,previous,applied.state,context,applied.targets);}
      catch(error){if(error instanceof ApiError&&error.code==='CONFLICT'&&attempt<4)continue;throw error;}
      return accepted;
    }
    throw new ApiError(409,'CONFLICT','Параллельные изменения. Повторите ту же команду с прежним ключом.');
  }catch(error){return apiFailure(error);}
}
