import type { WorkspaceSession } from './membership-contracts.ts';
import type { SqlDatabase } from './membership-store.ts';
import { membership } from './membership-store.ts';
import { isAccessPeriodActive } from './access.ts';
import { ApiError } from './api-error.ts';

export interface IncidentReadStamp {revision:number;key:string;matchesContext:boolean}
/** This stamp stays on the server. It includes exact selected authority and its
 * organization's period, because those can change without a data revision. */
export async function incidentReadStamp(db:SqlDatabase,context:WorkspaceSession,now=new Date().toISOString()):Promise<IncidentReadStamp>{
  const rows=await db.batch([
    db.prepare('SELECT revision,owner_id FROM workspaces WHERE id=? AND initialized=1').bind(context.workspaceId),
    db.prepare('SELECT * FROM workspace_members WHERE workspace_id=? AND id=? AND principal_id=?').bind(context.workspaceId,context.membership?.id||'',context.principalId),
    db.prepare("SELECT payload FROM module_records WHERE workspace_id=? AND collection='organizationAssignments' AND json_extract(payload,'$.organizationId')=? ORDER BY id LIMIT 2").bind(context.workspaceId,context.membership?.organizationId||''),
  ]);
  const header=rows[0].results?.[0] as {revision:number;owner_id:string}|undefined;
  if(!header)throw new ApiError(404,'WORKSPACE','Рабочее пространство недоступно.');
  const memberRow=rows[1].results?.[0] as Record<string,unknown>|undefined,current=memberRow?membership(memberRow):null;
  const assignments=(rows[2].results||[]).map(row=>{
    const item=JSON.parse(String((row as {payload:string}).payload)) as {validFrom:string;validTo:string|null;revokedAt:string|null};
    return {item,active:!item.revokedAt&&isAccessPeriodActive(item.validFrom,item.validTo,now)};
  });
  const matchesContext=header.owner_id===context.ownerId&&(context.isOwner?(header.owner_id===context.principalId||context.platformAdmin===true):!!current&&!current.revokedAt&&isAccessPeriodActive(current.validFrom,current.validTo,now)&&JSON.stringify(current)===JSON.stringify(context.membership));
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify({header,current,assignments})));
  return{revision:header.revision,key:Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join(''),matchesContext};
}

/** Optimistic, bounded read snapshot for a multi-query projection. Every retry
 * reloads the entire narrow graph and selected dependencies with a fresh context.
 * Neither a mixed result nor an error from a superseded read is returned. */
export async function consistentIncidentRead<Context,State extends {revision:number},Result>(source:{
  context:()=>Promise<Context>;
  stamp:(context:Context)=>Promise<IncidentReadStamp>;
  read:(context:Context)=>Promise<State>;
  response:(state:State,context:Context)=>Promise<Result>;
}):Promise<Result>{
  for(let attempt=0;attempt<3;attempt++){
    const context=await source.context(),before=await source.stamp(context);
    if(!before.matchesContext)continue;
    let state:State|undefined,result:Result|undefined,failure:unknown,failed=false;
    try{state=await source.read(context);if(state.revision!==before.revision)continue;result=await source.response(state,context);}
    catch(error){failure=error;failed=true;}
    const after=await source.stamp(context);
    if(!after.matchesContext||before.revision!==after.revision||before.key!==after.key)continue;
    if(failed)throw failure;
    return result as Result;
  }
  throw new ApiError(409,'INCIDENT_SNAPSHOT','Сведения или доступ изменились во время чтения. Повторите загрузку; смешанный снимок не выдан.');
}
