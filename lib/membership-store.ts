import type { InviteInput, MemberGrantInput, WorkspaceChoice, WorkspaceInvitation, WorkspaceMembership, PublicWorkspaceMembership } from './membership-contracts.ts';
import type { AccessRegistryKind, AccessRegistryOptions, AccessRegistryPage } from './access-registry-contracts.ts';
import type { SectionKey, WorkspaceState } from './contracts.ts';
import { ApiError } from './api-error.ts';
import { inScope, isAccessPeriodActive } from './access.ts';
import { assignmentForOrganization, isOrganizationAssignmentActive } from './organization-assignments.ts';

export interface SqlStatement {bind(...values:unknown[]):SqlStatement;first<T=Record<string,unknown>>():Promise<T|null>;all<T=Record<string,unknown>>():Promise<{results:T[]}>;run():Promise<{meta:{changes:number}}>}
export interface SqlDatabase {prepare(sql:string):SqlStatement;batch(statements:SqlStatement[]):Promise<Array<{meta:{changes:number};results?:unknown[]}>>}
type Row=Record<string,unknown>;
/** Organization of each membership of a workspace, used only to name assigned participants. */
export async function loadParticipantOrganizations(db:SqlDatabase,workspaceId:string):Promise<Record<string,string>>{
  const rows=await db.prepare('SELECT id,organization_id FROM workspace_members WHERE workspace_id=? AND organization_id IS NOT NULL').bind(workspaceId).all<Row>();
  return Object.fromEntries(rows.results.map(row=>[String(row.id),String(row.organization_id)]));
}
const invitationColumns = 'id,workspace_id,email,organization_id,role,entity_ids,modules,valid_to,expires_at,created_at,accepted_at,revoked_at';
const sections:SectionKey[]=['overview','technical','utilities','condition','facade','finance','works','documents','relations','history'];
const roleSections:Record<string,SectionKey[]>={operator:sections,manager:sections,lift:['overview','technical','utilities','condition','works','documents','history'],resident:['overview','technical','utilities','condition','facade','finance','works','documents'],public:['overview','utilities','condition']};
export const roleModules=roleSections;
export function normalizeEmail(value:unknown):string {
  if(typeof value!=='string'||value.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())) throw new ApiError(422,'EMAIL','Укажите корректный email участника.');
  return value.trim().toLowerCase();
}
function ids(value:unknown,label:string,allowed:Set<string>):string[] {
  if(!Array.isArray(value)||!value.length||value.length>100||value.some(v=>typeof v!=='string'||!allowed.has(v))||new Set(value).size!==value.length) throw new ApiError(422,'SCOPE',`Проверьте ${label}.`);
  return [...value] as string[];
}
export function validateMemberGrant(state:WorkspaceState,input:MemberGrantInput,now:string):MemberGrantInput {
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['organizationId','role','entityIds','modules','validTo'].includes(k))) throw new ApiError(422,'VALIDATION','Некорректные параметры полномочий.');
  if(!isAccessPeriodActive(now,null,now)) throw new ApiError(422,'VALIDATION','Некорректное время проверки полномочий.');
  if(typeof input.role!=='string'||!Object.hasOwn(roleSections,input.role)) throw new ApiError(422,'ROLE','Выберите допустимую роль.');
  const entityIds=ids(input.entityIds,'область действующих объектов',new Set(state.entities.filter(e=>e.status!=='archived').map(e=>e.id)));
  const modules=ids(input.modules,'разделы доступа',new Set(roleSections[input.role])) as SectionKey[];
  if(!modules.includes('overview')) throw new ApiError(422,'MODULES','Обзор нужен для идентификации доступных объектов.');
  if(input.organizationId!==null&&!state.entities.some(e=>e.id===input.organizationId&&e.typeId==='organization'&&e.status!=='archived')) throw new ApiError(422,'ORGANIZATION','Выберите действующую организацию.');
  const assignment = input.organizationId ? assignmentForOrganization(state, input.organizationId) : undefined;
  if (assignment && (!isOrganizationAssignmentActive(assignment, now) || entityIds.some(id => !inScope(state, id, assignment.entityIds)) || modules.some(section => !assignment.modules.includes(section)))) throw new ApiError(422, 'ORGANIZATION_SCOPE', 'Полномочия должны соответствовать действующему закреплению организации.');
  let validTo:string|null=null;
  if(input.validTo!==null) {
    if(typeof input.validTo!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(input.validTo)||!Number.isFinite(Date.parse(input.validTo))||Date.parse(input.validTo)<=Date.parse(now)) throw new ApiError(422,'EXPIRY','Срок полномочий должен быть в будущем.');
    validTo=new Date(input.validTo).toISOString();
    if(validTo.replace('.000Z','Z')!==input.validTo.replace('.000Z','Z')) throw new ApiError(422,'EXPIRY','Дата окончания полномочий не существует.');
  }
  if(assignment?.validTo) {
    const limit=new Date(assignment.validTo).toISOString();
    if(validTo!==null&&Date.parse(validTo)>Date.parse(limit)) throw new ApiError(422,'ORGANIZATION_PERIOD','Срок участника не может превышать срок закрепления организации.');
    if(validTo===null) validTo=limit;
  }
  return {organizationId:input.organizationId,role:input.role,entityIds,modules,validTo};
}
export function validateInvitation(state:WorkspaceState,input:InviteInput,now:string):InviteInput {
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['email','organizationId','role','entityIds','modules','validTo'].includes(k))) throw new ApiError(422,'VALIDATION','Некорректные параметры приглашения.');
  const {email,...grant}=input;
  return {email:normalizeEmail(email),...validateMemberGrant(state,grant,now)};
}
export async function hashInvitationToken(token:string):Promise<string> {
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token));return Array.from(new Uint8Array(hash)).map(v=>v.toString(16).padStart(2,'0')).join('');
}
function invitation(row:Row):WorkspaceInvitation {
  return {id:String(row.id),workspaceId:String(row.workspace_id),email:String(row.email),organizationId:row.organization_id?String(row.organization_id):null,role:row.role as WorkspaceInvitation['role'],entityIds:JSON.parse(String(row.entity_ids)),modules:JSON.parse(String(row.modules)),validTo:row.valid_to?String(row.valid_to):null,expiresAt:String(row.expires_at),createdAt:String(row.created_at),acceptedAt:row.accepted_at?String(row.accepted_at):null,revokedAt:row.revoked_at?String(row.revoked_at):null};
}
export function membership(row:Row):WorkspaceMembership {
  return {id:String(row.id),workspaceId:String(row.workspace_id),principalId:String(row.principal_id),email:String(row.email),organizationId:row.organization_id?String(row.organization_id):null,role:row.role as WorkspaceMembership['role'],entityIds:JSON.parse(String(row.entity_ids)),modules:JSON.parse(String(row.modules)),validFrom:String(row.valid_from),validTo:row.valid_to?String(row.valid_to):null,revokedAt:row.revoked_at?String(row.revoked_at):null,version:Number(row.version),createdBy:String(row.created_by)};
}
export function publicMembership(value:WorkspaceMembership):PublicWorkspaceMembership {
  const {principalId,createdBy,...visible}=value;
  void principalId;void createdBy;
  return visible;
}
/** Enumerate the signed-in person's contexts without a JOIN row limit that can hide workspaces. */
export async function ownWorkspaceChoices(db:SqlDatabase,principalId:string,now=new Date().toISOString()):Promise<WorkspaceChoice[]> {
  const [owned,shared]=await Promise.all([
    db.prepare('SELECT id,name FROM workspaces WHERE owner_id=? AND initialized=1 ORDER BY id').bind(principalId).all<Row>(),
    db.prepare('SELECT w.id AS workspace_id,w.name,m.id,m.organization_id,m.role,m.valid_from,m.valid_to,m.version,e.name AS organization_name FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id LEFT JOIN entities e ON e.workspace_id=m.workspace_id AND e.id=m.organization_id AND e.type_id=\'organization\' WHERE m.principal_id=? AND w.owner_id<>? AND w.initialized=1 AND m.revoked_at IS NULL AND m.valid_from<=? AND (m.valid_to IS NULL OR m.valid_to>?) ORDER BY w.id,m.valid_from DESC,m.id').bind(principalId,principalId,now,now).all<Row>(),
  ]);
  const choices:WorkspaceChoice[]=owned.results.map(row=>({id:String(row.id),name:String(row.name),role:'owner',contexts:[{membershipId:null,organizationId:null,role:'owner'}]}));
  const grouped=new Map<string,WorkspaceChoice>();
  for(const row of shared.results) {
    const workspaceId=String(row.workspace_id);
    let choice=grouped.get(workspaceId);
    if(!choice) {choice={id:workspaceId,name:String(row.name),role:'member',contexts:[]};grouped.set(workspaceId,choice);choices.push(choice);}
    choice.contexts!.push({membershipId:String(row.id),organizationId:row.organization_id===null?null:String(row.organization_id),...(row.organization_name?{organizationName:String(row.organization_name)}:{}),role:row.role as WorkspaceMembership['role'],validFrom:String(row.valid_from),validTo:row.valid_to===null?null:String(row.valid_to),version:Number(row.version)});
  }
  return choices;
}
export async function createInvitation(db:SqlDatabase,workspaceId:string,ownerId:string,state:WorkspaceState,input:InviteInput,now=new Date().toISOString()) {
  const value=validateInvitation(state,input,now);
  const rawToken=Array.from(crypto.getRandomValues(new Uint8Array(32))).map(v=>v.toString(16).padStart(2,'0')).join('');
  const tokenHash=await hashInvitationToken(rawToken);const id='invite-'+crypto.randomUUID();
  const expiresAt=new Date(Math.min(Date.parse(now)+7*24*60*60*1000,value.validTo?Date.parse(value.validTo):Infinity)).toISOString();
  const result=await db.prepare('INSERT INTO workspace_invitations (id,workspace_id,email,organization_id,role,entity_ids,modules,valid_to,token_hash,expires_at,created_at,created_by) SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM workspaces WHERE id=? AND owner_id=?)').bind(id,workspaceId,value.email,value.organizationId,value.role,JSON.stringify(value.entityIds),JSON.stringify(value.modules),value.validTo,tokenHash,expiresAt,now,ownerId,workspaceId,ownerId).run();
  if(result.meta.changes!==1) throw new ApiError(403,'FORBIDDEN','Нет доступа к управлению пространством.');
  return {invitation:{id,workspaceId,...value,expiresAt,createdAt:now,acceptedAt:null,revokedAt:null},token:rawToken};
}
export async function listAccess(db:SqlDatabase,workspaceId:string) {
  const [members,invites]=await Promise.all([
    db.prepare('SELECT * FROM workspace_members WHERE workspace_id=? ORDER BY valid_from DESC,id DESC LIMIT 201').bind(workspaceId).all<Row>(),
    db.prepare(`SELECT ${invitationColumns} FROM workspace_invitations WHERE workspace_id=? ORDER BY created_at DESC,id DESC LIMIT 201`).bind(workspaceId).all<Row>(),
  ]);
  return {members:members.results.slice(0,200).map(membership),invitations:invites.results.slice(0,200).map(invitation),hasMore:{members:members.results.length>200,invitations:invites.results.length>200}};
}

interface AccessCursor {
  version: 1;
  workspaceId: string;
  kind: AccessRegistryKind;
  organizationId: string | null;
  search: string;
  at: string;
  id: string;
}

function accessInputError(): never {
  throw new ApiError(422, 'VALIDATION', 'Некорректные параметры реестра доступа.');
}

function validAccessId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 100 && !/[\s\u0000-\u001f\u007f]/u.test(value);
}

function validateAccessWorkspace(workspaceId: string): void {
  if (typeof workspaceId !== 'string' || !/^ws_[a-f0-9]{32}$/.test(workspaceId)) accessInputError();
}

function encodeAccessCursor(value: AccessCursor): string {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeAccessCursor(value: string, context: Omit<AccessCursor, 'version' | 'at' | 'id'>): AccessCursor {
  try {
    if (value.length === 0 || value.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(value)) return accessInputError();
    const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
    const decoded: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, character => character.charCodeAt(0))));
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return accessInputError();
    const cursor = decoded as AccessCursor;
    const keys = ['version', 'workspaceId', 'kind', 'organizationId', 'search', 'at', 'id'];
    if (Object.keys(cursor).length !== keys.length || Object.keys(cursor).some(key => !keys.includes(key))
      || cursor.version !== 1 || cursor.workspaceId !== context.workspaceId || cursor.kind !== context.kind
      || cursor.organizationId !== context.organizationId || cursor.search !== context.search
      || typeof cursor.at !== 'string' || cursor.at.length > 40
      || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(cursor.at)
      || !isAccessPeriodActive(cursor.at, null, cursor.at) || !validAccessId(cursor.id)
      || encodeAccessCursor(cursor) !== value) return accessInputError();
    return cursor;
  } catch {
    return accessInputError();
  }
}

/** The route must authorize the owner before calling this workspace-scoped registry read. */
export async function listAccessPage(db: SqlDatabase, workspaceId: string, options: AccessRegistryOptions): Promise<AccessRegistryPage> {
  validateAccessWorkspace(workspaceId);
  if (!options || typeof options !== 'object' || Array.isArray(options)
    || Object.keys(options).some(key => !['kind', 'organizationId', 'search', 'cursor', 'limit'].includes(key))
    || !['members', 'invitations'].includes(options.kind)) accessInputError();
  const { kind } = options;
  if (options.organizationId !== undefined && !validAccessId(options.organizationId)) accessInputError();
  const organizationId = options.organizationId === undefined ? null : options.organizationId;
  if (options.search !== undefined && (typeof options.search !== 'string' || options.search.length > 254)) accessInputError();
  const search = (options.search ?? '').trim().toLowerCase();
  if (search.length > 254 || /[\u0000-\u001f\u007f]/u.test(search)) accessInputError();
  const limit = options.limit === undefined ? 40 : options.limit;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) accessInputError();
  if (options.cursor !== undefined && typeof options.cursor !== 'string') accessInputError();
  const cursorContext = { workspaceId, kind, organizationId, search };
  const cursor = options.cursor === undefined ? null : decodeAccessCursor(options.cursor, cursorContext);
  const table = kind === 'members' ? 'workspace_members' : 'workspace_invitations';
  const timeColumn = kind === 'members' ? 'valid_from' : 'created_at';
  const columns = kind === 'members' ? '*' : invitationColumns;
  let where = 'workspace_id=?';
  const values: unknown[] = [workspaceId];
  if (organizationId === 'none') where += ' AND organization_id IS NULL';
  else if (organizationId !== null) { where += ' AND organization_id=?'; values.push(organizationId); }
  if (search) {
    where += " AND lower(email) LIKE ? ESCAPE '\\'";
    values.push('%' + search.replace(/[\\%_]/g, '\\$&') + '%');
  }
  if (cursor) {
    where += ` AND (${timeColumn}<? OR (${timeColumn}=? AND id<?))`;
    values.push(cursor.at, cursor.at, cursor.id);
  }
  const rows = (await db.prepare(`SELECT ${columns} FROM ${table} WHERE ${where} ORDER BY ${timeColumn} DESC,id DESC LIMIT ?`).bind(...values, limit + 1).all<Row>()).results;
  const hasMore = rows.length > limit;
  const visible = rows.slice(0, limit);
  const last = visible.at(-1);
  const nextCursor = hasMore && last ? encodeAccessCursor({ version: 1, ...cursorContext, at: String(last[timeColumn]), id: String(last.id) }) : null;
  return kind === 'members'
    ? { kind, items: visible.map(membership), nextCursor, hasMore }
    : { kind, items: visible.map(invitation), nextCursor, hasMore };
}

export function getAccessSubject(db: SqlDatabase, workspaceId: string, kind: 'member', id: string): Promise<WorkspaceMembership>;
export function getAccessSubject(db: SqlDatabase, workspaceId: string, kind: 'invitation', id: string): Promise<WorkspaceInvitation>;
export function getAccessSubject(db: SqlDatabase, workspaceId: string, kind: 'member' | 'invitation', id: string): Promise<WorkspaceMembership | WorkspaceInvitation>;
/** Exact lookup remains independent of pagination; the caller must require the workspace owner. */
export async function getAccessSubject(db: SqlDatabase, workspaceId: string, kind: 'member' | 'invitation', id: string): Promise<WorkspaceMembership | WorkspaceInvitation> {
  validateAccessWorkspace(workspaceId);
  if (!['member', 'invitation'].includes(kind) || !validAccessId(id)) accessInputError();
  const table = kind === 'member' ? 'workspace_members' : 'workspace_invitations';
  const columns = kind === 'member' ? '*' : invitationColumns;
  const row = await db.prepare(`SELECT ${columns} FROM ${table} WHERE workspace_id=? AND id=? LIMIT 1`).bind(workspaceId, id).first<Row>();
  if (!row) throw new ApiError(404, 'NOT_FOUND', 'Запись доступа не найдена.');
  return kind === 'member' ? membership(row) : invitation(row);
}
export async function findMembershipById(db:SqlDatabase,workspaceId:string,principalId:string,membershipId:string,now=new Date().toISOString()):Promise<WorkspaceMembership|null> {
  if(!validAccessId(membershipId)) return null;
  const row=await db.prepare('SELECT * FROM workspace_members WHERE workspace_id=? AND principal_id=? AND id=? AND revoked_at IS NULL AND valid_from<=? AND (valid_to IS NULL OR valid_to>?)').bind(workspaceId,principalId,membershipId,now,now).first<Row>();
  return row?membership(row):null;
}
/** Legacy callers may omit a selector only when the person has exactly one current representation. */
export async function findMembership(db:SqlDatabase,workspaceId:string,principalId:string,now=new Date().toISOString(),membershipId?:string|null):Promise<WorkspaceMembership|null> {
  if(membershipId!==undefined&&membershipId!==null) return findMembershipById(db,workspaceId,principalId,membershipId,now);
  const rows=(await db.prepare('SELECT * FROM workspace_members WHERE workspace_id=? AND principal_id=? AND revoked_at IS NULL AND valid_from<=? AND (valid_to IS NULL OR valid_to>?) ORDER BY id LIMIT 2').bind(workspaceId,principalId,now,now).all<Row>()).results;
  if(rows.length>1) throw new ApiError(409,'MEMBERSHIP_REQUIRED','Выберите организацию, от имени которой будете работать.');
  return rows[0]?membership(rows[0]):null;
}
/** Keep the account stable while binding the replacement grant to the state that was validated. */
export async function updateMembership(db:SqlDatabase,workspaceId:string,ownerId:string,state:WorkspaceState,id:string,expectedVersion:number,grant:MemberGrantInput,now=new Date().toISOString()):Promise<WorkspaceMembership> {
  validateAccessWorkspace(workspaceId);
  if(!validAccessId(id)) throw new ApiError(422,'VALIDATION','Не указан участник.');
  if(!Number.isSafeInteger(expectedVersion)||expectedVersion<1||expectedVersion>=Number.MAX_SAFE_INTEGER) throw new ApiError(422,'VERSION','Укажите текущую версию участника перед изменением полномочий.');
  const header=await db.prepare('SELECT revision FROM workspaces WHERE id=? AND owner_id=? AND initialized=1').bind(workspaceId,ownerId).first<{revision:number}>();
  if(!header) throw new ApiError(403,'OWNER_REQUIRED','Полномочия участника меняет владелец рабочего пространства.');
  if(header.revision!==state.revision) throw new ApiError(409,'CONFLICT','Объекты или закрепления уже изменились. Обновите данные и проверьте полномочия.');
  const current=await getAccessSubject(db,workspaceId,'member',id);
  if(current.version!==expectedVersion) throw new ApiError(409,'CONFLICT','Полномочия участника уже изменились. Загрузите текущую версию и проверьте форму.');
  if(current.revokedAt||!isAccessPeriodActive(current.validFrom,current.validTo,now)) throw new ApiError(409,'CONFLICT','Доступ участника не действует. Для повторного подключения создайте новое приглашение.');
  const value=validateMemberGrant(state,grant,now);
  if(value.organizationId!==current.organizationId) throw new ApiError(422,'MEMBERSHIP_ORGANIZATION','Представительство связано с этой организацией. Для другой организации создайте отдельное приглашение тому же email.');
  const result=await db.prepare('UPDATE workspace_members SET organization_id=?,role=?,entity_ids=?,modules=?,valid_to=?,version=version+1 WHERE workspace_id=? AND id=? AND principal_id=? AND version=? AND revoked_at IS NULL AND valid_from<=? AND (valid_to IS NULL OR valid_to>?) AND EXISTS (SELECT 1 FROM workspaces WHERE id=? AND owner_id=? AND initialized=1 AND revision=?)').bind(value.organizationId,value.role,JSON.stringify(value.entityIds),JSON.stringify(value.modules),value.validTo,workspaceId,id,current.principalId,expectedVersion,now,now,workspaceId,ownerId,state.revision).run();
  if(result.meta.changes!==1) throw new ApiError(409,'CONFLICT','Участник, объекты или закрепления уже изменились. Обновите данные и проверьте полномочия.');
  // Return this write's version, not a later read that could observe another owner's edit.
  return {...current,...value,version:current.version+1};
}
export async function acceptInvitation(db:SqlDatabase,token:string,principalId:string,email:string,now=new Date().toISOString()) {
  if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token)) throw new ApiError(404,'INVITATION','Приглашение недействительно или уже использовано.');
  const normalized=normalizeEmail(email);const hash=await hashInvitationToken(token);const claim=crypto.randomUUID();
  const pending=await db.prepare('SELECT i.*,w.owner_id FROM workspace_invitations i JOIN workspaces w ON w.id=i.workspace_id WHERE token_hash=? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>? AND (valid_to IS NULL OR valid_to>?)').bind(hash,now,now).first<Row>();
  if(!pending||pending.email!==normalized||pending.owner_id===principalId) throw new ApiError(403,'INVITATION','Приглашение недоступно для текущего аккаунта, истекло или уже использовано.');
  const id='member-'+crypto.randomUUID();
  const reactivate='email=excluded.email,role=excluded.role,entity_ids=excluded.entity_ids,modules=excluded.modules,valid_to=excluded.valid_to,revoked_at=NULL,version=workspace_members.version+1';
  const statements=[
    db.prepare('UPDATE workspace_invitations SET accepted_at=?,accepted_by=?,claim_token=? WHERE token_hash=? AND email=? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>? AND (valid_to IS NULL OR valid_to>?) AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id=workspace_invitations.workspace_id AND m.principal_id=? AND m.organization_id IS workspace_invitations.organization_id AND m.revoked_at IS NULL AND (m.valid_to IS NULL OR m.valid_to>?))').bind(now,principalId,claim,hash,normalized,now,now,principalId,now),
    // D1 batch is atomic: the claim's exact-organization guard and this write serialize together.
    // Target both organization keys explicitly: even an ID collision must abort rather than edit another representation.
    db.prepare('INSERT INTO workspace_members (id,workspace_id,principal_id,email,organization_id,role,entity_ids,modules,valid_from,valid_to,revoked_at,version,created_by) SELECT ?,workspace_id,?,email,organization_id,role,entity_ids,modules,?,valid_to,NULL,1,created_by FROM workspace_invitations WHERE token_hash=? AND claim_token=? AND accepted_by=? ON CONFLICT(workspace_id,principal_id,organization_id) WHERE organization_id IS NOT NULL DO UPDATE SET '+reactivate+' ON CONFLICT(workspace_id,principal_id) WHERE organization_id IS NULL DO UPDATE SET '+reactivate).bind(id,principalId,now,hash,claim,principalId),
    db.prepare('SELECT m.id FROM workspace_members m JOIN workspace_invitations i ON m.workspace_id=i.workspace_id AND m.principal_id=i.accepted_by AND m.organization_id IS i.organization_id WHERE i.token_hash=? AND i.claim_token=? AND i.accepted_by=?').bind(hash,claim,principalId),
  ];
  const results=await db.batch(statements);
  if(results[0].meta.changes!==1||results[1].meta.changes!==1) throw new ApiError(409,'INVITATION_USED','Приглашение уже использовано либо у аккаунта есть действующий доступ.');
  const accepted=results[2].results?.[0] as {id:string}|undefined;
  if(!accepted) throw new ApiError(409,'INVITATION_USED','Не удалось определить принятое представительство.');
  return {workspaceId:String(pending.workspace_id),membershipId:String(accepted.id)};
}
export async function revokeAccess(db:SqlDatabase,workspaceId:string,ownerId:string,kind:'member'|'invitation',id:string,now=new Date().toISOString(),expectedVersion?:number) {
  if(!validAccessId(id)||!['member','invitation'].includes(kind)) throw new ApiError(422,'VALIDATION','Не указана запись доступа.');
  if(kind==='member'&&(!Number.isSafeInteger(expectedVersion)||(expectedVersion??0)<1)) throw new ApiError(422,'VERSION','Укажите текущую версию участника перед отзывом доступа.');
  const sql=kind==='member'
    ?'UPDATE workspace_members SET revoked_at=?,version=version+1 WHERE workspace_id=? AND id=? AND version=? AND revoked_at IS NULL AND EXISTS (SELECT 1 FROM workspaces WHERE id=? AND owner_id=?)'
    :'UPDATE workspace_invitations SET revoked_at=? WHERE workspace_id=? AND id=? AND revoked_at IS NULL AND accepted_at IS NULL AND EXISTS (SELECT 1 FROM workspaces WHERE id=? AND owner_id=?)';
  const values=kind==='member'?[now,workspaceId,id,expectedVersion,workspaceId,ownerId]:[now,workspaceId,id,workspaceId,ownerId];
  const result=await db.prepare(sql).bind(...values).run();
  if(result.meta.changes!==1) throw new ApiError(409,'CONFLICT','Запись доступа не найдена или уже изменена.');
}
