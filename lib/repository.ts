import { WORKSPACE_COLLECTIONS, validateWorkspaceStorage, type WorkspaceCollection } from './workspace-storage-validation';
import { workspaceIdForPrincipal } from './workspace-identity';
import { validateStoredDocuments, assertDocumentsAppendOnly } from './document-revisions';
import { validateStoredIncidents, assertIncidentsAppendOnly } from './city-incidents';
import { validateStoredPlans, assertPlansAppendOnly } from './recurring-plans';
import { validateStoredMandates, assertMandatesAppendOnly } from './mandates';
import { validateStoredRequests, assertRequestsAppendOnly } from './requests';
import { env } from 'cloudflare:workers';
import type { WorkspaceState, Entity, Relation, ObjectTypeDefinition } from './contracts';
import { createSeedState } from './seed';
import { ApiError } from './api-error';
import { standaloneRuntime } from './standalone-runtime';
import { existingStandaloneOwnerWorkspace } from './standalone-workspaces';
import type { WorkspaceMembership, WorkspaceSession } from './membership-contracts';
import { workspaceWriteGuard } from './workspace-write-guard';
import { assertDataReviewsAppendOnly, validateStoredDataReviews } from './data-review-validation';
import { assertBankReconciliationAppendOnly, validateStoredBankReconciliation } from './bank-reconciliation-validation';

type Collection = WorkspaceCollection;
const collections = WORKSPACE_COLLECTIONS;
export function database(): D1Database {
  if(!env.DB) throw new ApiError(503,'STORAGE_UNAVAILABLE','Хранилище временно недоступно. Изменения не сохранены.');
  return env.DB;
}
export async function workspaceId(principalId: string): Promise<string> {
  return workspaceIdForPrincipal(principalId);
}
function recordEntries(state:WorkspaceState) {
  return collections.flatMap(collection => (state[collection]??[]).map(record=>({collection,id:record.id,entityId:'organizationId' in record ? record.organizationId : record.entityId,payload:JSON.stringify(record)})));
}
export async function ensureWorkspace(principalId: string): Promise<string> {
  const standalone=standaloneRuntime();
  if(standalone) {
    return existingStandaloneOwnerWorkspace(database() as unknown as import('./membership-store').SqlDatabase,principalId);
  }
  const db=database(); const id=await workspaceId(principalId);
  const row=await db.prepare('SELECT id, owner_id, initialized FROM workspaces WHERE id=?').bind(id).first<{id:string;owner_id:string;initialized:number}>();
  if(row?.owner_id && row.owner_id!==principalId) throw new ApiError(403,'FORBIDDEN','Доступ к пространству ограничен.');
  if(row?.initialized===1) return id;
  const seed=createSeedState(); const now=new Date().toISOString();
  const guard='EXISTS (SELECT 1 FROM workspaces WHERE id=? AND owner_id=? AND initialized=0)';
  const statements: D1PreparedStatement[]=[db.prepare('INSERT OR IGNORE INTO workspaces (id,owner_id,name,mode,schema_version,revision,initialized,created_at) VALUES (?,?,?,?,?,?,0,?)').bind(id,principalId,seed.name,seed.mode,seed.schemaVersion,seed.revision,now)];
  for(const type of seed.types) statements.push(db.prepare(`INSERT OR IGNORE INTO object_types (workspace_id,id,payload) SELECT ?,?,? WHERE ${guard}`).bind(id,type.id,JSON.stringify(type),id,principalId));
  for(const entity of seed.entities) statements.push(db.prepare(`INSERT OR IGNORE INTO entities (workspace_id,id,type_id,parent_id,name,status,visibility,version,payload) SELECT ?,?,?,?,?,?,?,?,? WHERE ${guard}`).bind(id,entity.id,entity.typeId,entity.parentId,entity.name,entity.status,entity.visibility,entity.version,JSON.stringify(entity),id,principalId));
  for(const relation of seed.relations) statements.push(db.prepare(`INSERT OR IGNORE INTO relations (workspace_id,id,from_id,to_id,type,payload) SELECT ?,?,?,?,?,? WHERE ${guard}`).bind(id,relation.id,relation.fromId,relation.toId,relation.type,JSON.stringify(relation),id,principalId));
  for(const r of recordEntries(seed)) statements.push(db.prepare(`INSERT OR IGNORE INTO module_records (workspace_id,collection,id,entity_id,payload) SELECT ?,?,?,?,? WHERE ${guard}`).bind(id,r.collection,r.id,r.entityId,r.payload,id,principalId));
  statements.push(db.prepare(`INSERT OR IGNORE INTO access_grants (workspace_id,id,principal_id,role,entity_id,modules,valid_from) SELECT ?,?,?,?,?,?,? WHERE ${guard}`).bind(id,'owner',principalId,'operator','city-1',JSON.stringify(['overview','technical','utilities','condition','facade','finance','works','documents','relations','history']),now,id,principalId));
  statements.push(db.prepare('UPDATE workspaces SET initialized=1 WHERE id=? AND owner_id=? AND initialized=0').bind(id,principalId));
  await db.batch(statements);
  return id;
}
export async function loadWorkspace(principalId: string): Promise<WorkspaceState> {
  const id=await ensureWorkspace(principalId); const db=database();
  const results=await db.batch([
    db.prepare('SELECT name,mode,schema_version,revision FROM workspaces WHERE id=? AND owner_id=?').bind(id,principalId),
    db.prepare('SELECT payload FROM entities WHERE workspace_id=? ORDER BY rowid').bind(id),
    db.prepare('SELECT payload FROM relations WHERE workspace_id=? ORDER BY rowid').bind(id),
    db.prepare('SELECT payload FROM object_types WHERE workspace_id=? ORDER BY rowid').bind(id),
    db.prepare('SELECT collection,payload FROM module_records WHERE workspace_id=? ORDER BY rowid').bind(id),
  ]);
  const header=results[0].results[0] as {name:string;mode:WorkspaceState['mode'];schema_version:1;revision:number}|undefined;
  if(!header) throw new ApiError(403,'FORBIDDEN','Доступ к пространству ограничен.');
  const parse=<T>(index:number)=>results[index].results.map(raw=>JSON.parse((raw as {payload:string}).payload) as T);
  const state: WorkspaceState={schemaVersion:header.schema_version,revision:header.revision,name:header.name,mode:header.mode,entities:parse<Entity>(1),relations:parse<Relation>(2),types:parse<ObjectTypeDefinition>(3),works:[],documents:[],tariffs:[],ledger:[],audit:[],readings:[],organizationAssignments:[],workReports:[],workEvents:[],inboxReceipts:[],publications:[],governanceInstructions:[],governanceMeetings:[],governanceReceipts:[],regulatoryCases:[],dataReviews:[],bankStatements:[],bankReconciliationEvents:[],requests:[],requestEvents:[],requestReceipts:[]};
  for(const raw of results[4].results) {
    const row=raw as {collection:string;payload:string};
    const collection=row.collection as Collection;
    if(collections.includes(collection)) {
      if (!state[collection]) (state as unknown as Record<Collection, unknown[]>)[collection] = [];
      (state[collection] as unknown[]).push(JSON.parse(row.payload as string));
    }
  }
  validateWorkspaceStorage(state);
  return state;
}
export async function saveWorkspace(principalId: string, previous: WorkspaceState, next: WorkspaceState, session?:WorkspaceSession, targetMemberships:WorkspaceMembership[]=[]): Promise<void> {
  const id=await workspaceId(principalId); const token=crypto.randomUUID(); const db=database();
  if(next.revision!==previous.revision+1) throw new ApiError(422,'REVISION','Некорректная версия данных.');
  validateStoredDocuments(next);
  assertDocumentsAppendOnly(previous,next);
  validateStoredIncidents(next);
  assertIncidentsAppendOnly(previous,next);
  validateStoredPlans(next);
  assertPlansAppendOnly(previous,next);
  validateStoredMandates(next);
  assertMandatesAppendOnly(previous,next);
  validateStoredRequests(next);
  assertRequestsAppendOnly(previous,next);
  validateStoredDataReviews(next);
  assertDataReviewsAppendOnly(previous,next);
  assertBankReconciliationAppendOnly(previous,next);
  validateStoredBankReconciliation(next);
  const guard='EXISTS (SELECT 1 FROM workspaces WHERE id=? AND owner_id=? AND write_token=?)';
  const now=new Date().toISOString();
  if(session&&(session.workspaceId!==id||session.ownerId!==principalId)) throw new ApiError(403,'FORBIDDEN','Несовпадение пространства.');
  const authorization = workspaceWriteGuard(previous, id, session, now, targetMemberships);
  const statements: D1PreparedStatement[]=[db.prepare('UPDATE workspaces SET revision=?,write_token=? WHERE id=? AND owner_id=? AND revision=?'+authorization.sql).bind(next.revision,token,id,principalId,previous.revision,...authorization.values)];
  const changed=<T extends {id:string}>(before:T[],after:T[])=>{const prior=new Map(before.map(item=>[item.id,JSON.stringify(item)]));return after.filter(item=>prior.get(item.id)!==JSON.stringify(item));};
  for(const type of changed(previous.types,next.types)) statements.push(db.prepare(`INSERT INTO object_types (workspace_id,id,payload) SELECT ?,?,? WHERE ${guard} ON CONFLICT(workspace_id,id) DO UPDATE SET payload=excluded.payload`).bind(id,type.id,JSON.stringify(type),id,principalId,token));
  for(const entity of changed(previous.entities,next.entities)) statements.push(db.prepare(`INSERT INTO entities (workspace_id,id,type_id,parent_id,name,status,visibility,version,payload) SELECT ?,?,?,?,?,?,?,?,? WHERE ${guard} ON CONFLICT(workspace_id,id) DO UPDATE SET type_id=excluded.type_id,parent_id=excluded.parent_id,name=excluded.name,status=excluded.status,visibility=excluded.visibility,version=excluded.version,payload=excluded.payload`).bind(id,entity.id,entity.typeId,entity.parentId,entity.name,entity.status,entity.visibility,entity.version,JSON.stringify(entity),id,principalId,token));
  for(const relation of changed(previous.relations,next.relations)) statements.push(db.prepare(`INSERT INTO relations (workspace_id,id,from_id,to_id,type,payload) SELECT ?,?,?,?,?,? WHERE ${guard} ON CONFLICT(workspace_id,id) DO UPDATE SET from_id=excluded.from_id,to_id=excluded.to_id,type=excluded.type,payload=excluded.payload`).bind(id,relation.id,relation.fromId,relation.toId,relation.type,JSON.stringify(relation),id,principalId,token));
  for(const relation of previous.relations.filter(r=>!next.relations.some(n=>n.id===r.id))) statements.push(db.prepare(`DELETE FROM relations WHERE workspace_id=? AND id=? AND ${guard}`).bind(id,relation.id,id,principalId,token));
  const priorRecords=new Map(recordEntries(previous).map(record=>[JSON.stringify([record.collection,record.id]),record.payload]));
  for(const r of recordEntries(next).filter(record=>priorRecords.get(JSON.stringify([record.collection,record.id]))!==record.payload)) statements.push(db.prepare(`INSERT INTO module_records (workspace_id,collection,id,entity_id,payload) SELECT ?,?,?,?,? WHERE ${guard} ON CONFLICT(workspace_id,collection,id) DO UPDATE SET entity_id=excluded.entity_id,payload=excluded.payload`).bind(id,r.collection,r.id,r.entityId,r.payload,id,principalId,token));
  const result=await db.batch(statements);
  if(result[0].meta.changes!==1) throw new ApiError(409,'CONFLICT','Данные уже изменились в другом окне. Обновите карточку и повторите действие.');
}
export async function documentKey(principalId: string, filename: string): Promise<string> {
  return `${await workspaceId(principalId)}/documents/${crypto.randomUUID()}/${filename}`;
}
