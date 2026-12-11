import type {WorkspaceChoice,WorkspaceMembership} from './membership-contracts.ts';
import type {SqlDatabase} from './membership-store.ts';
import {workspaceIdForPrincipal} from './workspace-identity.ts';
import {ApiError} from './api-error.ts';

type Row=Record<string,unknown>;
/** Imported workspaces keep their historical owner mapping; this never seeds. */
export async function existingStandaloneOwnerWorkspace(db:SqlDatabase,principalId:string):Promise<string> {
 const id=await workspaceIdForPrincipal(principalId);
 const row=await db.prepare('SELECT id FROM workspaces WHERE id=? AND owner_id=? AND initialized=1').bind(id,principalId).first<Row>();
 if(!row)throw new ApiError(403,'WORKSPACE_ACCESS','Для этой сохранённой личности нет подготовленного рабочего пространства.');
 return id;
}

/** Platform administration is trusted account state, independent of old ownership. */
export async function standaloneWorkspaceChoices(db:SqlDatabase,identity:{principalId:string;admin:boolean},now=new Date().toISOString()):Promise<WorkspaceChoice[]> {
 if(identity.admin) {
  const rows=await db.prepare('SELECT id,name FROM workspaces WHERE initialized=1 ORDER BY id').all<Row>();
  return rows.results.map(row=>({id:String(row.id),name:String(row.name),role:'owner',contexts:[{membershipId:null,organizationId:null,role:'owner'}]}));
 }
 // Do not derive an ordinary grant from owner_id, matching email, primary
 // workspace or another account's context. Every choice has a live membership.
 const rows=await db.prepare("SELECT w.id AS workspace_id,w.name,m.id,m.organization_id,m.role,m.valid_from,m.valid_to,m.version,e.name AS organization_name FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id LEFT JOIN entities e ON e.workspace_id=m.workspace_id AND e.id=m.organization_id AND e.type_id='organization' WHERE m.principal_id=? AND w.initialized=1 AND m.revoked_at IS NULL AND m.valid_from<=? AND (m.valid_to IS NULL OR m.valid_to>?) ORDER BY w.id,m.valid_from DESC,m.id").bind(identity.principalId,now,now).all<Row>();
 const grouped=new Map<string,WorkspaceChoice>();
 for(const row of rows.results) {
  const id=String(row.workspace_id);let choice=grouped.get(id);
  if(!choice){choice={id,name:String(row.name),role:'member',contexts:[]};grouped.set(id,choice);}
  choice.contexts!.push({membershipId:String(row.id),organizationId:row.organization_id===null?null:String(row.organization_id),...(row.organization_name?{organizationName:String(row.organization_name)}:{}),role:row.role as WorkspaceMembership['role'],validFrom:String(row.valid_from),validTo:row.valid_to===null?null:String(row.valid_to),version:Number(row.version)});
 }
 return [...grouped.values()];
}

export function standaloneDefaultWorkspace(choices:WorkspaceChoice[]):string|null {
 return choices.length===1?choices[0].id:null;
}
