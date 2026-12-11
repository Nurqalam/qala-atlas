import { projectCityRelation } from './city-relations.ts';
import { projectMediaWorkspace } from './publications.ts';
import { mandateProjection, canReadMandate } from './mandates.ts';
import { requestProjection, canReadRequest } from './requests.ts';
import { documentAncestors, documentAccessAnchors, documentFamilyId } from './document-revisions.ts';
import { governanceProjection } from './governance.ts';
import { regulatoryProjection } from './regulatory.ts';
import { dataReviewProjection } from './data-review.ts';
import { canReadIncident } from './city-incidents.ts';
import type { Entity, Mutation, SectionKey, WorkspaceMeta, WorkspaceState, DocumentRecord, DocumentAccessAnchor, WorkOrder, WorkReport, WorkPermissions, WorkPlanRecordSnapshot } from './contracts.ts';
import type { WorkspaceSession } from './membership-contracts.ts';
import { canAccess, inScope, isAccessPeriodActive, type AccessGrant } from './access.ts';
import { assignmentForOrganization, organizationAssignmentAllows } from './organization-assignments.ts';
import { DELEGATED_RECORD_SECTIONS } from './record-creation.ts';
import { sanitizeRecordReferences } from './record-references.ts';
import { validateHouseOperationParent } from './house-operations-catalog.ts';
import { ApiError } from './api-error.ts';
import { validateDocumentDataClass } from './data-governance.ts';
import { executionParticipantAllowed, reviewParticipantAllowed, projectResponsibility } from './work-participants.ts';
import { isHouseEntity } from './house-scope.ts';
import { projectSyntheticMap } from './caspian-map.ts';
import { reportDatasetField } from './report-dataset.ts';
import type { BankLedgerSnapshot, BankReconciliationEvent, BankStatement } from './bank-reconciliation-contracts.ts';

export const ALL_SECTIONS: SectionKey[]=['overview','technical','utilities','condition','facade','finance','works','documents','relations','history'];

function grants(session:WorkspaceSession):AccessGrant[] {
  const m=session.membership;
  return m&&!m.revokedAt&&m.workspaceId===session.workspaceId&&m.principalId===session.principalId?[{principalId:m.principalId,role:m.role,entityIds:m.entityIds,modules:m.modules,validFrom:m.validFrom,validTo:m.validTo}]:[];
}
export function permitted(state:WorkspaceState,session:WorkspaceSession,entityId:string,section:SectionKey,action:'read'|'edit'|'accept'='read',now=new Date().toISOString()):boolean {
  if(session.isOwner) return state.entities.some(e=>e.id===entityId);
  if (!canAccess(state,grants(session),session.principalId,entityId,section,action,now)) return false;
  const memberOrganizationId = session.membership?.organizationId || null;
  if (!organizationAssignmentAllows(state,memberOrganizationId,entityId,section,now)) return false;
  const entity = state.entities.find(item => item.id === entityId);
  if (action !== 'read' && entity?.createdByOrganizationId && entity.createdByOrganizationId !== memberOrganizationId) return false;
  return true;
}
export function requireOwner(session:WorkspaceSession):void {
  if(!session.isOwner) throw new ApiError(403,'OWNER_REQUIRED','Это действие доступно владельцу рабочего пространства.');
}
function requirePermission(state:WorkspaceState,session:WorkspaceSession,id:unknown,section:SectionKey,action:'edit'|'accept'='edit'):void {
  if(typeof id!=='string'||!state.entities.some(e=>e.id===id)) throw new ApiError(404,'NOT_FOUND','Объект не найден.');
  if(!permitted(state,session,id,section,action)) throw new ApiError(403,'FORBIDDEN','Нет полномочий на изменение этого раздела объекта.');
}
function requireReadableReference(state:WorkspaceState,session:WorkspaceSession,id:unknown,section:SectionKey):void {
  if(typeof id!=='string'||!state.entities.some(entity=>entity.id===id)) throw new ApiError(404,'REFERENCE_NOT_FOUND','Связанная запись недоступна.');
  if(!permitted(state,session,id,section)) throw new ApiError(403,'REFERENCE_ACCESS','Нет доступа к связанному разделу объекта.');
}
function organizationReadable(state:WorkspaceState,session:WorkspaceSession,id:string):boolean {
  return state.entities.some(entity=>entity.id===id&&entity.typeId==='organization') &&
    (permitted(state,session,id,'overview')||organizationReferences(state,session).some(organization=>organization.id===id));
}
function requireOrganizationReference(state:WorkspaceState,session:WorkspaceSession,id:unknown,unchangedId?:string|null):void {
  if(id===null||id===undefined||id===unchangedId) return;
  if(typeof id!=='string'||!organizationReadable(state,session,id)) throw new ApiError(403,'ORGANIZATION_ACCESS','Выберите доступную организацию.');
}
const workReferenceSections = { defectId:'condition', estimateId:'finance', contractId:'overview', serviceId:'utilities' } as const;
function authorizeWorkReferences(state:WorkspaceState,session:WorkspaceSession,input:Partial<WorkOrder>,previous?:WorkOrder):void {
  for(const [key,section] of Object.entries(workReferenceSections) as Array<[keyof typeof workReferenceSections, SectionKey]>) {
    if(!Object.hasOwn(input,key)||input[key]===previous?.[key]) continue;
    if(key==='estimateId'&&(input[key]||previous?.[key])) requirePermission(state,session,previous?.entityId||input.entityId,'finance');
    if(previous?.[key]) requireReadableReference(state,session,previous[key],section);
    if(input[key]) requireReadableReference(state,session,input[key],section);
    if(key==='serviceId'&&input[key]) {
      const service=state.entities.find(entity=>entity.id===input[key]);
      if(service?.createdByOrganizationId&&service.createdByOrganizationId!==session.membership?.organizationId) throw new ApiError(403,'SERVICE_AUTHOR','Задание по этой услуге создаёт её организация или владелец пространства.');
    }
  }
  if(Object.hasOwn(input,'contractorId')) requireOrganizationReference(state,session,input.contractorId,previous?.contractorId);
}
function authorizeAcceptanceDocument(state:WorkspaceState,session:WorkspaceSession,id:unknown):void {
  if(id===null||id===undefined||id==='') return;
  const document=state.documents.find(item=>item.id===id);
  if(!document||!canReadDocument(state,session,document)) throw new ApiError(403,'DOCUMENT_ACCESS','Документ приёмки недоступен.');
}

/** Assignment to a contractor is an execution boundary even when two firms share a house. */
export function mayOperateWorkForOrganization(state: WorkspaceState, session: WorkspaceSession, work: WorkOrder, now = new Date().toISOString(), enforceContractor = true): boolean {
  if (session.isOwner) return true;
  if (!permitted(state, session, work.entityId, 'works', 'edit', now)) return false;
  if (!work.serviceId) {
    const executor = (enforceContractor ? work.contractorId : null) || work.createdByOrganizationId;
    return !executor || executor === session.membership?.organizationId;
  }
  const service = state.entities.find(entity => entity.id === work.serviceId);
  if (!service || !permitted(state, session, service.id, 'utilities', 'read', now)) return false;
  const executor = work.contractorId || work.createdByOrganizationId || service.createdByOrganizationId;
  return !!session.membership?.organizationId && (!executor || executor === session.membership.organizationId);
}
export function mayOperateWork(state: WorkspaceState, session: WorkspaceSession, work: WorkOrder, now = new Date().toISOString()): boolean {
  return executionParticipantAllowed(session, work) && mayOperateWorkForOrganization(state, session, work, now, !!work.responsibility);
}
export function mayAssignWork(state: WorkspaceState, session: WorkspaceSession, work: WorkOrder, now = new Date().toISOString()): boolean {
  if (work.status === 'completed') return false;
  return session.isOwner || ['operator', 'manager'].includes(session.membership?.role || '') && mayOperateWorkForOrganization(state, session, work, now);
}
export function mayReviseWork(state: WorkspaceState, session: WorkspaceSession, work: WorkOrder, now = new Date().toISOString()): boolean {
  if (work.status === 'completed' || work.serviceId && work.status !== 'planned') return false;
  if (mayOperateWork(state, session, work, now)) return true;
  const cleared = !!work.responsibility && ![work.responsibility.executorId, work.responsibility.reviewerId, work.responsibility.reviewerDeputyId].some(Boolean);
  return work.status === 'planned' && cleared && mayAssignWork(state, session, work, now);
}
export function mayReviewWork(state: WorkspaceState, session: WorkspaceSession, work: WorkOrder, now = new Date().toISOString()): boolean {
  return reviewParticipantAllowed(session, work) && permitted(state, session, work.entityId, 'works', 'accept', now) && (!work.serviceId || permitted(state, session, work.serviceId, 'utilities', 'read', now));
}
export function canReadWorkReport(state: WorkspaceState, session: WorkspaceSession, report: WorkReport, now = new Date().toISOString()): boolean {
  const work = state.works.find(item => item.id === report.workId);
  return !!work && work.entityId === report.entityId && work.serviceId === report.serviceId &&
    permitted(state, session, work.entityId, 'works', 'read', now) && permitted(state, session, report.serviceId, 'utilities', 'read', now);
}
export function workPermissions(state: WorkspaceState, session: WorkspaceSession, now = new Date().toISOString()): NonNullable<WorkspaceMeta['workPermissions']> {
  const result: Record<string, WorkPermissions> = {};
  for (const work of state.works) {
    if (!permitted(state, session, work.entityId, 'works', 'read', now)) continue;
    const report = state.workReports?.find(item => item.workId === work.id);
    const canOperate = mayOperateWork(state, session, work, now);
    const readable = !report || canReadWorkReport(state, session, report, now);
    const allEvidenceReadable = !report || report.documentIds.every(id => {const document=state.documents.find(item=>item.id===id);return !!document&&canReadDocument(state,session,document,now);});
    const ownReport = !report || session.isOwner || !report.createdByOrganizationId || report.createdByOrganizationId === session.membership?.organizationId;
    const draft = work.status === 'in_progress' && !!work.serviceId && !!work.planSnapshot && readable && allEvidenceReadable && ownReport && (!report || ['draft', 'returned'].includes(report.status));
    const currentRound = report?.rounds.at(-1);
    const otherReviewer = session.isOwner || !!report && report.createdByPrincipalId !== session.principalId && currentRound?.submittedByPrincipalId !== session.principalId;
    result[work.id] = {
      edit: canOperate && work.status !== 'completed' && (!work.serviceId || work.status === 'planned'),
      report: canOperate && draft,
      submit: canOperate && draft && !!report,
      review: work.serviceId ? !!report && readable && allEvidenceReadable && report.status === 'submitted' && work.status === 'acceptance' && otherReviewer && mayReviewWork(state, session, work, now) : work.status === 'acceptance' && mayReviewWork(state, session, work, now),
      assign: mayAssignWork(state, session, work, now),
      revise: mayReviseWork(state, session, work, now),
      documentUpload: permitted(state, session, work.entityId, 'documents', 'edit', now) && (!work.responsibility || canOperate || mayReviewWork(state, session, work, now)),
    };
  }
  return result;
}
function requireWorkOperator(state: WorkspaceState, session: WorkspaceSession, work: WorkOrder | undefined): void {
  if (!work) throw new ApiError(404, 'WORK_ACCESS', 'Работа недоступна.');
  if (!mayOperateWork(state, session, work)) throw new ApiError(403, 'WORK_EXECUTOR', 'Изменение задания доступно назначенной организации и владельцу пространства.');
}
function authorizeReportDocuments(state: WorkspaceState, session: WorkspaceSession, ids: unknown): void {
  if (!Array.isArray(ids)) throw new ApiError(422, 'VALIDATION', 'Укажите список документов отчёта.');
  for (const id of ids) authorizeAcceptanceDocument(state, session, id);
}
function authorizeDocumentWork(state:WorkspaceState,session:WorkspaceSession,entityId:string,workId?:string|null):void {
  if(!workId) return;
  const work=state.works.find(item=>item.id===workId);
  if(!work||work.entityId!==entityId||!permitted(state,session,work.entityId,'works')) throw new ApiError(403,'WORK_ACCESS','Работа недоступна для этого документа.');
  if (work.responsibility && !mayOperateWork(state,session,work) && !mayReviewWork(state,session,work)) throw new ApiError(403,'WORK_PARTICIPANT','Документ работы добавляет назначенный исполнитель или проверяющий.');
}
/** Use the original hierarchy: a filtered child list cannot prove full financial coverage. */
export function canReadHouseFinanceScope(state:WorkspaceState,session:WorkspaceSession,houseId:string,now=new Date().toISOString()):boolean {
  const house=state.entities.find(entity=>entity.id===houseId);
  if(!house||(!isHouseEntity(house)&&house.typeId!=='facility')) return false;
  const children=new Map<string,Entity[]>();
  for(const entity of state.entities) if(entity.parentId) {
    const values=children.get(entity.parentId)||[];values.push(entity);children.set(entity.parentId,values);
  }
  const seen=new Set<string>(),queue=[houseId];
  for(let index=0;index<queue.length;index++) {
    const id=queue[index];if(seen.has(id)) continue;seen.add(id);
    if(!permitted(state,session,id,'finance','read',now)) return false;
    for(const child of children.get(id)||[]) if(!isHouseEntity(child)&&child.typeId!=='facility') queue.push(child.id);
  }
  return true;
}
function canReadDocumentBase(state:WorkspaceState,session:WorkspaceSession,doc:DocumentRecord,now:string):boolean {
  if(!permitted(state,session,doc.entityId,'documents','read',now)) return false;
  if(doc.bankStatementId!==undefined) {
    const statement=state.bankStatements?.find(item=>item.id===doc.bankStatementId);
    // The original is finance-bound from its first write, independently of editable backlinks.
    if(!statement||statement.sourceDocumentId!==doc.id||statement.entityId!==doc.entityId||doc.visibility!=='staff'||!canReadHouseFinanceScope(state,session,statement.entityId,now)) return false;
  }
  if(session.isOwner) return true;
  const role=session.membership?.role;
  return role==='public'?doc.visibility==='public':role==='resident'?doc.visibility!=='staff':true;
}
function canReadDocumentAnchor(state:WorkspaceState,session:WorkspaceSession,anchor:DocumentAccessAnchor,now:string):boolean {
  if(anchor.kind==='work'){
    const work=state.works.find(item=>item.id===anchor.id);
    return !!work&&permitted(state,session,work.entityId,'works','read',now)&&(!work.responsibility||session.isOwner||mayOperateWork(state,session,work,now)||mayReviewWork(state,session,work,now));
  }
  if(anchor.kind==='workReport'){
    const report=state.workReports?.find(item=>item.id===anchor.id);
    if(!report||!canReadWorkReport(state,session,report,now))return false;
    const work=state.works.find(item=>item.id===report.workId);
    return !!work&&(!work.responsibility||session.isOwner||mayOperateWork(state,session,work,now)||mayReviewWork(state,session,work,now));
  }
  if(anchor.kind==='request'){const request=state.requests?.find(item=>item.id===anchor.id);return !!request&&canReadRequest(state,session,request,now);}
  if(anchor.kind==='mandate'){const mandate=state.mandates?.find(item=>item.id===anchor.id);return !!mandate&&canReadMandate(state,session,mandate,now);}
  return false;
}
export function canReadDocument(state:WorkspaceState,session:WorkspaceSession,doc:DocumentRecord,now=new Date().toISOString()):boolean {
  if(!canReadDocumentBase(state,session,doc,now))return false;
  // Existing originals retain their accepted access contract. A separate child
  // cannot shed the private associations of any ancestor merely by having a new ID.
  if(!doc.revision?.parentId)return (doc.revision?.accessAnchors??[]).every(anchor=>canReadDocumentAnchor(state,session,anchor,now));
  try{
    const ancestors=documentAncestors(state,doc);
    return ancestors.every(item=>canReadDocumentBase(state,session,item,now))&&documentAccessAnchors(state,ancestors).every(anchor=>canReadDocumentAnchor(state,session,anchor,now));
  }catch{return false;}
}
export function authorizeDocumentRevision(state:WorkspaceState,session:WorkspaceSession,source:DocumentRecord,now=new Date().toISOString()):void {
  if(!canReadDocument(state,session,source,now))throw new ApiError(404,'NOT_FOUND','Документ не найден.');
  if(source.bankStatementId)throw new ApiError(422,'BANK_SOURCE_IMMUTABLE','Оригинал банковской выписки сохраняется без редакций.');
  if(source.demo)throw new ApiError(422,'DOCUMENT_DEMO','Для учебной записи нельзя добавить редакцию оригинала.');
  if(!source.fileKey)throw new ApiError(422,'FILE_MISSING','Для этой записи нет локального оригинала.');
  if(source.dataClass===undefined)throw new ApiError(422,'DATA_CLASS_REQUIRED','У исходного документа не указан состав данных. Загрузите отдельный документ с указанным составом данных.');
  validateDocumentDataClass({dataClass:source.dataClass,source:source.source},source.visibility);
  const ancestors=documentAncestors(state,source);
  if(!ancestors.every(item=>canReadDocumentBase(state,session,item,now))||!documentAccessAnchors(state,ancestors).every(anchor=>canReadDocumentAnchor(state,session,anchor,now)))throw new ApiError(404,'NOT_FOUND','Документ не найден.');
  authorizeUpload(state,session,source.entityId,source.visibility,source.workId);
}
export function documentRevisionPermissions(state:WorkspaceState,session:WorkspaceSession,now=new Date().toISOString()):NonNullable<WorkspaceMeta['documentRevisionPermissions']>{
  const result:NonNullable<WorkspaceMeta['documentRevisionPermissions']>={};
  for(const document of state.documents){
    if(!canReadDocument(state,session,document,now))continue;
    try{
      authorizeDocumentRevision(state,session,document,now);
      const familyId=documentFamilyId(document),hasChild=state.documents.some(item=>item.revision?.parentId===document.id&&documentFamilyId(item)===familyId);
      result[document.id]=hasChild?{append:false,reason:'Добавление редакции недоступно из этой карточки.'}:{append:true};
    }catch(error){
      const reason=error instanceof ApiError&&['BANK_SOURCE_IMMUTABLE','DOCUMENT_DEMO','FILE_MISSING','DATA_CLASS_REQUIRED','DATA_CLASS_INVALID','PERSONAL_DATA_DISABLED','PUBLIC_DATA_CLASS_REQUIRED','SOURCE_BASIS_REQUIRED'].includes(error.code)?error.message:'Добавление редакции недоступно в текущем представительстве.';
      result[document.id]={append:false,reason};
    }
  }
  return result;
}
function projectDocumentRevisions(raw:WorkspaceState,session:WorkspaceSession,visible:WorkspaceState):WorkspaceState {
  if(!Object.hasOwn(visible,'documentCommands')&&!visible.documents.some(document=>document.revision)&&!visible.audit.some(item=>item.action==='document.revision'))return visible;
  const ids=new Set(visible.documents.map(item=>item.id));
  const documents=visible.documents.map(document=>{
    if(!document.revision)return document;
    const result={...document};
    if(documentAncestors(raw,document).some(item=>!ids.has(item.id))){delete result.revision;result.revisionRestricted=true;return result;}
    const {familyId,parentId,number,reason,createdBy}=document.revision;
    result.revision={familyId,parentId,number,reason,createdBy:session.isOwner?createdBy:'Участник рабочего пространства'};
    return result;
  });
  const rawAudit=new Map(raw.audit.map(item=>[item.id,item]));
  const audit=visible.audit.filter(item=>{
    if(item.action!=='document.revision')return true;
    const current=rawAudit.get(item.id)?.current;
    return !!current&&typeof current==='object'&&'documentId'in current&&typeof current.documentId==='string'&&ids.has(current.documentId);
  });
  const result={...visible,documents,audit};delete result.documentCommands;return result;
}
export function canReadBankStatement(state:WorkspaceState,session:WorkspaceSession,statement:{id:string;entityId:string;sourceDocumentId:string},now=new Date().toISOString()):boolean {
  const document=state.documents.find(item=>item.id===statement.sourceDocumentId);
  return !!document&&document.bankStatementId===statement.id&&document.entityId===statement.entityId&&canReadDocument(state,session,document,now);
}
export function canEditBankStatement(state:WorkspaceState,session:WorkspaceSession,statement:{id:string;entityId:string;sourceDocumentId:string},now=new Date().toISOString()):boolean {
  return state.entities.some(entity=>entity.id===statement.entityId&&entity.status!=='archived')&&canReadBankStatement(state,session,statement,now)&&permitted(state,session,statement.entityId,'finance','edit',now);
}

/** Saved matches are history, not permission grants to their former ledger or document references. */
export function bankReconciliationProjection(raw:WorkspaceState,session:WorkspaceSession,projected:WorkspaceState,now=new Date().toISOString()):Pick<WorkspaceState,'bankStatements'|'bankReconciliationEvents'> {
  const entities=new Set(projected.entities.map(entity=>entity.id)),documents=new Set(projected.documents.map(document=>document.id));
  const ledger=new Map(projected.ledger.map(entry=>[entry.id,entry]));
  const works=new Set(projected.works.map(work=>work.id)),reports=new Set((projected.workReports||[]).map(report=>report.id));
  const readable=(raw.bankStatements||[]).filter(statement=>entities.has(statement.entityId)&&documents.has(statement.sourceDocumentId)&&canReadBankStatement(raw,session,statement,now));
  const statementIds=new Set(readable.map(statement=>statement.id));
  const statements=new Map(readable.map(statement=>[statement.id,statement]));
  const restrictedStatements=new Set<string>();
  function snapshot(value:BankLedgerSnapshot|null):{value:BankLedgerSnapshot|null;restricted:boolean} {
    if(!value) return {value:null,restricted:false};
    if(!ledger.has(value.id)||!entities.has(value.entityId)||!permitted(raw,session,value.entityId,'finance','read',now)) return {value:null,restricted:true};
    const workId=value.workId&&works.has(value.workId)?value.workId:null;
    const commitmentId=value.commitmentId&&ledger.has(value.commitmentId)?value.commitmentId:null;
    const acceptedReportId=value.acceptedReportId&&reports.has(value.acceptedReportId)?value.acceptedReportId:null;
    // Optional work/report links do not change the financial row's amount, direction or version.
    // The current ledger projection drops the same links; a finance reader can still reconcile it.
    return {value:{...value,workId,commitmentId,acceptedReportId,acceptedReportVersion:acceptedReportId?value.acceptedReportVersion:null},restricted:false};
  }
  const bankReconciliationEvents=(raw.bankReconciliationEvents||[]).flatMap(event=>{
    const statement=statements.get(event.statementId);
    if(!statement||event.entityId!==statement.entityId) return [];
    const projectedSnapshot=snapshot(event.ledgerSnapshot);
    const hiddenLedger=event.ledgerEntryId!==null&&!ledger.has(event.ledgerEntryId)||event.ledgerSnapshot!==null&&projectedSnapshot.value===null;
    let restricted=projectedSnapshot.restricted||hiddenLedger;
    let close=event.snapshot;
    if(close) {
      let hiddenCloseLedger=false;
      const rows=close.rows.map(row=>{
        const result=snapshot(row.ledgerSnapshot);
        if(row.ledgerEntryId!==null&&!ledger.has(row.ledgerEntryId)||row.ledgerSnapshot!==null&&result.value===null) hiddenCloseLedger=true;
        if(result.restricted) restricted=true;
        return {...row,ledgerSnapshot:result.value};
      });
      const unmatchedLedger=close.unmatchedLedger.flatMap(value=>{
        const result=snapshot(value);
        if(!result.value) hiddenCloseLedger=true;
        if(result.restricted) restricted=true;
        return result.value?[result.value]:[];
      });
      // Aggregates and free-text explanations can describe a now-hidden ledger row too.
      close=hiddenCloseLedger?null:{...close,rows,unmatchedLedger,totals:{...close.totals}};
      if(hiddenCloseLedger) restricted=true;
    }
    if(restricted) restrictedStatements.add(statement.id);
    const result:BankReconciliationEvent={
      id:event.id,statementId:event.statementId,entityId:event.entityId,statementVersion:event.statementVersion,kind:event.kind,
      lineId:event.lineId,ledgerEntryId:hiddenLedger?null:event.ledgerEntryId,ledgerSnapshot:hiddenLedger?null:projectedSnapshot.value,
      reason:hiddenLedger||event.snapshot&&!close?'':event.reason,snapshot:close,createdAt:event.createdAt,
      createdBy:session.isOwner?event.createdBy:'Участник рабочего пространства',...(restricted?{linksRestricted:true}:{}),
    };
    return [result];
  });
  const bankStatements:BankStatement[]=readable.map(statement=>{
    const overlapStatementIds=statement.overlapStatementIds.filter(id=>statementIds.has(id));
    const hiddenOverlap=overlapStatementIds.length!==statement.overlapStatementIds.length;
    return {...statement,overlapStatementIds,overlapReason:hiddenOverlap?'':statement.overlapReason,
      createdBy:session.isOwner?statement.createdBy:'Участник рабочего пространства',
      ...(hiddenOverlap||restrictedStatements.has(statement.id)?{linksRestricted:true}:{}),
    };
  });
  return {bankStatements,bankReconciliationEvents};
}
export function authorizeUpload(state:WorkspaceState,session:WorkspaceSession,entityId:string,visibility:string,workId?:string|null):void {
  requirePermission(state,session,entityId,'documents');
  if(!session.isOwner&&visibility!=='staff') throw new ApiError(403,'VISIBILITY','Участник может загрузить документ для специалистов. Публикацию для других групп выполняет владелец.');
  authorizeDocumentWork(state,session,entityId,workId);
}

export function canCreateEntityRecord(state: WorkspaceState, session: WorkspaceSession, parentId: string, typeId: string, now = new Date().toISOString()): boolean {
  const parent = state.entities.find(entity => entity.id === parentId);
  const definition = state.types.find(type => type.id === typeId);
  if (!parent || parent.status === 'archived' || !definition || validateHouseOperationParent(state, typeId, parentId)) return false;
  if (session.isOwner) return true;
  const section = DELEGATED_RECORD_SECTIONS[typeId];
  const organizationId = session.membership?.organizationId;
  if (!organizationId || !state.entities.some(entity => entity.id === organizationId && entity.typeId === 'organization' && entity.status !== 'archived') || !section) return false;
  if (!permitted(state, session, parentId, 'overview', 'edit', now) || !permitted(state, session, parentId, section, 'edit', now)) return false;
  return definition.fields.filter(field => field.required).every(field => permitted(state, session, parentId, field.section, 'edit', now));
}

export function recordCreationPermissions(state: WorkspaceState, session: WorkspaceSession, permissions = workspacePermissions(state, session)): NonNullable<WorkspaceMeta['createPermissions']> {
  const result: NonNullable<WorkspaceMeta['createPermissions']> = {};
  if (!session.isOwner && !state.entities.some(entity => entity.id === session.membership?.organizationId && entity.typeId === 'organization' && entity.status !== 'archived')) return result;
  const candidates = state.types.filter(type => session.isOwner || Object.hasOwn(DELEGATED_RECORD_SECTIONS, type.id));
  for (const entity of state.entities) {
    const edit = permissions[entity.id]?.edit || [];
    if (entity.status === 'archived' || !edit.includes('overview')) continue;
    const ids = candidates.filter(type => (session.isOwner || edit.includes(DELEGATED_RECORD_SECTIONS[type.id])) && type.fields.filter(field => field.required).every(field => edit.includes(field.section)) && !validateHouseOperationParent(state, type.id, entity.id)).map(type => type.id);
    if (ids.length) result[entity.id] = ids;
  }
  return result;
}

export function effectiveAssignedEntityIds(state: WorkspaceState, session: WorkspaceSession): string[] {
  if (session.isOwner || !session.membership) return [];
  const member = session.membership;
  const assignment = member.organizationId ? assignmentForOrganization(state, member.organizationId) : undefined;
  const ids = assignment ? [...new Set(member.entityIds.flatMap(memberId => assignment.entityIds.flatMap(assignedId => inScope(state, assignedId, [memberId]) ? [assignedId] : inScope(state, memberId, [assignedId]) ? [memberId] : [])))] : member.entityIds;
  return ids.filter(id => permitted(state, session, id, 'overview'));
}

function authorizeEntityCreation(state: WorkspaceState, session: WorkspaceSession, mutation: Extract<Mutation, { action: 'entity.create' }>): void {
  const input = mutation.entity;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ApiError(422, 'VALIDATION', 'Укажите параметры записи.');
  if (typeof input.parentId !== 'string' || !canCreateEntityRecord(state, session, input.parentId, input.typeId)) throw new ApiError(403, 'CREATE_SCOPE', 'Создание этой записи не разрешено в выбранном объекте.');
  if (input.visibility !== 'staff' || input.position !== undefined) throw new ApiError(403, 'CREATE_STRUCTURE', 'Новая запись организации доступна специалистам; положение объекта задаёт владелец.');
  if (!input.data || typeof input.data !== 'object' || Array.isArray(input.data)) throw new ApiError(422, 'VALIDATION', 'Некорректные поля записи.');
  if ('geo_dataset_kind' in input.data) requireOwner(session);
  const definition = state.types.find(type => type.id === input.typeId)!;
  for (const key of Object.keys(input.data)) {
    const field = definition.fields.find(field => field.key === key);
    if (!field) throw new ApiError(422, 'VALIDATION', 'Поле не зарегистрировано в схеме записи.');
    requirePermission(state, session, input.parentId, field.section);
  }
}

export function authorizeMutation(state:WorkspaceState,session:WorkspaceSession,mutation:Mutation):void {
  if(!mutation||typeof mutation!=='object') throw new ApiError(422,'VALIDATION','Не указано изменение.');
  if(session.isOwner) return;
  if ((mutation.action === 'entity.create' || mutation.action === 'relation.create' || mutation.action === 'reading.create' || mutation.action === 'tariff.create' || mutation.action === 'ledger.create')
    && mutation.provisionedId !== undefined) requireOwner(session);
  const lookup=(collection:'works'|'ledger'|'tariffs'|'readings',id:string)=>{
    const records=state[collection]??[];
    return records.find(r=>r.id===id);
  };
  switch(mutation.action) {
    case 'inbox.read': return; // The personal inbox handler validates visibility and recipient identity.
    case 'work.assign': {
      const work=state.works.find(item=>item.id===mutation.id);
      if(!work||!mayAssignWork(state,session,work)) throw new ApiError(403,'WORK_ASSIGN','Назначение сотрудников доступно руководителю обслуживающей организации и владельцу.');
      return;
    }
    case 'organization.assign': case 'organization.revoke': case 'type.create': case 'type.field.add': requireOwner(session);return;
    case 'entity.create': authorizeEntityCreation(state,session,mutation);return;
    case 'entity.update': {
      const entity=state.entities.find(e=>e.id===mutation.id);
      if(!entity) throw new ApiError(404,'NOT_FOUND','Объект не найден.');
      const patch=mutation.patch;
      if(!patch||typeof patch!=='object'||Array.isArray(patch)) throw new ApiError(422,'VALIDATION','Некорректные изменения паспорта.');
      if(['typeId','parentId','visibility','position'].some(key=>key in patch)) throw new ApiError(403,'STRUCTURE','Структуру и видимость объекта меняет владелец.');
      if(Object.keys(patch).some(key=>key!=='data')) requirePermission(state,session,entity.id,'overview');
      if(patch.data) {
        if ('geo_dataset_kind' in patch.data
          && (patch.data.geo_dataset_kind ?? null) !== (entity.data.geo_dataset_kind ?? null)) requireOwner(session);
        const definition=state.types.find(t=>t.id===entity.typeId);
        for(const key of Object.keys(patch.data)) {
          const field=definition?.fields.find(f=>f.key===key) ?? (key===reportDatasetField.key ? reportDatasetField : undefined);
          if(!field) throw new ApiError(422,'VALIDATION','Поле не зарегистрировано в паспорте.');
          requirePermission(state,session,entity.id,field.section);
        }
      }
      if(!patch.data||!Object.keys(patch.data).length) requirePermission(state,session,entity.id,'overview');
      return;
    }
    case 'relation.create': requirePermission(state,session,mutation.relation?.fromId,'relations');requirePermission(state,session,mutation.relation?.toId,'relations');return;
    case 'relation.update': {
      const relation=state.relations.find(r=>r.id===mutation.id);
      requirePermission(state,session,relation?.fromId,'relations');requirePermission(state,session,relation?.toId,'relations');
      requirePermission(state,session,mutation.relation?.fromId,'relations');requirePermission(state,session,mutation.relation?.toId,'relations');return;
    }
    case 'relation.delete': {
      const relation=state.relations.find(r=>r.id===mutation.id);
      requirePermission(state,session,relation?.fromId,'relations');requirePermission(state,session,relation?.toId,'relations');return;
    }
    case 'work.create': {
      requirePermission(state,session,mutation.work?.entityId,'works');
      if(mutation.work?.plannedAmount) requirePermission(state,session,mutation.work.entityId,'finance');
      authorizeWorkReferences(state,session,mutation.work);
      if (mutation.work?.serviceId) {
        const service = state.entities.find(entity => entity.id === mutation.work.serviceId);
        if (service?.createdByOrganizationId && service.createdByOrganizationId !== session.membership?.organizationId) throw new ApiError(403,'SERVICE_AUTHOR','Задание по этой услуге создаёт её организация или владелец пространства.');
      }
      return;
    }
    case 'work.revise': {
      const work=state.works.find(item=>item.id===mutation.id);
      requirePermission(state,session,work?.entityId,'works');
      if (!work || !mayReviseWork(state,session,work)) throw new ApiError(403,'WORK_EXECUTOR','Уточнение работы доступно назначенному исполнителю; план без назначений уточняет руководитель обслуживающей организации.');
      if(!mutation.patch||typeof mutation.patch!=='object'||Array.isArray(mutation.patch)) throw new ApiError(422,'VALIDATION','Некорректные изменения работы.');
      if(Object.hasOwn(mutation.patch,'plannedAmount')) requirePermission(state,session,work!.entityId,'finance');
      authorizeWorkReferences(state,session,mutation.patch,work);return;
    }
    case 'work.update': {
      const work = state.works.find(w=>w.id===mutation.id);
      requirePermission(state,session,work?.entityId,'works',mutation.status==='completed'?'accept':'edit');
      if (mutation.status !== 'completed') requireWorkOperator(state,session,work);
      else if (!work || !mayReviewWork(state,session,work)) throw new ApiError(403,'WORK_REVIEWER','Приёмку выполняет назначенный проверяющий или его заместитель.');
      authorizeAcceptanceDocument(state,session,mutation.acceptanceDocumentId);return;
    }
    case 'work-report.save': {
      const work = state.works.find(item => item.id === mutation.workId);
      requireWorkOperator(state,session,work);
      if (!workPermissions(state,session)[work!.id]?.report) throw new ApiError(403,'REPORT_ACCESS','Редактирование отчёта недоступно.');
      if (mutation.id) {
        const report = state.workReports?.find(item=>item.id===mutation.id);
        if (!report || report.workId !== work!.id || !canReadWorkReport(state,session,report)) throw new ApiError(404,'REPORT_ACCESS','Отчёт недоступен.');
        authorizeReportDocuments(state,session,report.documentIds);
      }
      authorizeReportDocuments(state,session,mutation.report?.documentIds);return;
    }
    case 'work-report.submit': case 'work-report.review': {
      const report = state.workReports?.find(item=>item.id===mutation.id);
      if (!report || !canReadWorkReport(state,session,report)) throw new ApiError(404,'REPORT_ACCESS','Отчёт недоступен.');
      const permission = workPermissions(state,session)[report.workId];
      if (!permission?.[mutation.action==='work-report.submit'?'submit':'review']) throw new ApiError(403,'REPORT_ACCESS',mutation.action==='work-report.review'?'Проверку выполняет другой сотрудник с правом приёмки.':'Подача отчёта недоступна.');
      if (mutation.action === 'work-report.submit') authorizeReportDocuments(state,session,report.documentIds);
      else {authorizeReportDocuments(state,session,report.documentIds);authorizeAcceptanceDocument(state,session,mutation.acceptanceDocumentId);}
      return;
    }
    case 'tariff.create': requirePermission(state,session,mutation.tariff?.entityId,'utilities');requireOrganizationReference(state,session,mutation.tariff?.providerId);return;
    case 'tariff.update': {
      requirePermission(state,session,state.tariffs.find(t=>t.id===mutation.id)?.entityId,'utilities');
      if(mutation.patch?.entityId) requirePermission(state,session,mutation.patch.entityId,'utilities');
      if(Object.hasOwn(mutation.patch||{},'providerId')) requireOrganizationReference(state,session,mutation.patch.providerId,state.tariffs.find(t=>t.id===mutation.id)?.providerId);return;
    }
    case 'reading.create': requirePermission(state,session,mutation.reading?.meterId,'utilities');return;
    case 'reading.void': requirePermission(state,session,lookup('readings',mutation.id)?.entityId,'utilities');return;
    case 'ledger.create': {
      requirePermission(state,session,mutation.entry?.entityId,'finance');
      if(mutation.entry?.workId) requireReadableReference(state,session,state.works.find(work=>work.id===mutation.entry.workId)?.entityId,'works');
      if(mutation.entry?.commitmentId) requirePermission(state,session,state.ledger.find(entry=>entry.id===mutation.entry.commitmentId)?.entityId,'finance');return;
    }
    case 'ledger.void': requirePermission(state,session,lookup('ledger',mutation.id)?.entityId,'finance');return;
    case 'document.add': requirePermission(state,session,mutation.document?.entityId,'documents');authorizeDocumentWork(state,session,mutation.document.entityId,mutation.document.workId);return;
    default: throw new ApiError(403,'FORBIDDEN','Действие не разрешено для участника.');
  }
}

export function workspacePermissions(state:WorkspaceState,session:WorkspaceSession):NonNullable<WorkspaceMeta['permissions']> {
  return Object.fromEntries(state.entities.flatMap(entity=>{
    const read=ALL_SECTIONS.filter(section=>permitted(state,session,entity.id,section));
    if(!read.length) return [];
    const edit=ALL_SECTIONS.filter(section=>permitted(state,session,entity.id,section,'edit'));
    return [[entity.id,{read,edit,accept:permitted(state,session,entity.id,'works','accept')}]];
  }));
}

export function organizationReferences(state:WorkspaceState,session:WorkspaceSession,now=new Date().toISOString()):NonNullable<WorkspaceMeta['organizationRefs']> {
  const organizations=state.entities.filter(entity=>entity.typeId==='organization');
  if(session.isOwner) return organizations.map(({id,name})=>({id,name}));
  const member=session.membership;
  if(!member||!grants(session).length) return [];
  if(!isAccessPeriodActive(member.validFrom,member.validTo,now)) return [];
  return organizations.filter(entity=>entity.id===member.organizationId).map(({id,name})=>({id,name}));
}

/** Internal account identifiers are not needed to display work authorship, including in owner history. */
function ownerWorkProjection(state: WorkspaceState): WorkspaceState {
  const works = state.works.map(work => {
    if (!Object.hasOwn(work, 'createdByPrincipalId')) return work;
    const result = { ...work }; delete result.createdByPrincipalId; return result;
  });
  const workReports = state.workReports?.map(report => {
    if (!report.createdByPrincipalId && report.rounds.every(round => !round.submittedByPrincipalId && !round.reviewedByPrincipalId)) return report;
    return { ...report, createdByPrincipalId: '', rounds: report.rounds.map(round => ({ ...round, submittedByPrincipalId: '', reviewedByPrincipalId: null })) };
  });
  const snapshot = (value: unknown, report: boolean): unknown => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const original = value as Record<string, unknown>, result = { ...original };
    let changed = Object.hasOwn(original, 'createdByPrincipalId'); delete result.createdByPrincipalId;
    if (report && Array.isArray(original.rounds)) {
      const rounds = original.rounds.map(round => {
        if (!round || typeof round !== 'object' || Array.isArray(round)) return round;
        const projected = { ...round };
        if (Object.hasOwn(projected, 'submittedByPrincipalId') || Object.hasOwn(projected, 'reviewedByPrincipalId')) changed = true;
        delete projected.submittedByPrincipalId; delete projected.reviewedByPrincipalId;
        return projected;
      });
      if (changed) result.rounds = rounds;
    }
    return changed ? result : value;
  };
  const audit = state.audit.map(entry => {
    if (!entry.action.startsWith('work.') && !entry.action.startsWith('work-report.')) return entry;
    const previous = snapshot(entry.previous, entry.action.startsWith('work-report.')), current = snapshot(entry.current, entry.action.startsWith('work-report.'));
    return previous === entry.previous && current === entry.current ? entry : { ...entry, ...(entry.previous !== undefined ? { previous } : {}), ...(entry.current !== undefined ? { current } : {}) };
  });
  return works.some((work, index) => work !== state.works[index]) || workReports?.some((report, index) => report !== state.workReports![index]) || audit.some((entry, index) => entry !== state.audit[index])
    ? { ...state, works, audit, ...(workReports ? { workReports } : {}) } : state;
}

function filterWorkspaceCore(state:WorkspaceState,session:WorkspaceSession,projection?: { permissions: NonNullable<WorkspaceMeta['permissions']>; createPermissions: NonNullable<WorkspaceMeta['createPermissions']> }):WorkspaceState {
  // Event recipients and personal receipts never leave the server, including owner exports.
  if(session.isOwner&&!Object.hasOwn(state,'workEvents')&&!Object.hasOwn(state,'inboxReceipts')) return ownerWorkProjection(state);
  const publicState={...state};
  delete publicState.workEvents;delete publicState.inboxReceipts;
  if(session.isOwner) return ownerWorkProjection(publicState);
  const permissions=projection?.permissions || workspacePermissions(state,session);
  const readable=(id:string,section:SectionKey)=>permissions[id]?.read.includes(section)??false;
  const readableOrganizations=new Set([
    ...state.entities.filter(entity=>entity.typeId==='organization'&&readable(entity.id,'overview')).map(entity=>entity.id),
    ...organizationReferences(state,session).map(organization=>organization.id),
  ]);
  const visibleEntities=state.entities.filter(e=>permissions[e.id]);
  const visible=new Set(visibleEntities.map(entity=>entity.id));
  const entities:Entity[]=visibleEntities.map(entity=>{
    const type=state.types.find(t=>t.id===entity.typeId);
    const data=Object.fromEntries(Object.entries(entity.data).filter(([key])=>{
      const field=type?.fields.find(f=>f.key===key) ?? (key===reportDatasetField.key ? reportDatasetField : undefined);
      return field&&readable(entity.id,field.section);
    }));
    const result = {...entity,data,parentId:entity.parentId&&visible.has(entity.parentId)?entity.parentId:null};
    if (result.createdBy) result.createdBy = 'Участник рабочего пространства';
    if (result.createdByOrganizationId && !readableOrganizations.has(result.createdByOrganizationId)) delete result.createdByOrganizationId;
    return result;
  });
  const trainingGeometry=entities.filter(entity=>entity.data.geo_dataset_kind==='training'&&typeof entity.data.geo_synthetic_geometry==='string');
  if(trainingGeometry.length){
    const allowedMaps=new Map(projectSyntheticMap(state,readable).features.map(feature=>[feature.entityId,feature]));
    for(const entity of trainingGeometry){
      const feature=allowedMaps.get(entity.id);
      if(!feature){
        for(const key of ['geo_synthetic_geometry','geo_source_id','geo_longitude','geo_latitude'])delete entity.data[key];
        if(['network','hop_network_asset'].includes(entity.typeId))delete entity.data.length;
        delete entity.position;
        continue;
      }
      // Rebuild from validated shape properties. Raw form input may carry
      // additional keys or references that this representation must not see.
      const geometry={kind:feature.kind,height:feature.height,levels:feature.levels,
        ...('polygon' in feature?{polygon:feature.polygon}:{}),
        ...('path' in feature?{path:feature.path}:{}),
        ...('point' in feature?{point:feature.point}:{}),
        ...('roof' in feature?{roof:feature.roof}:{}),
        ...('floor' in feature?{floor:feature.floor}:{}),
        ...('stops' in feature?{stops:feature.stops}:{}),
        ...('elevation' in feature?{elevation:feature.elevation,resource:feature.resource,subtype:feature.subtype}:{}),
      };
      entity.data.geo_synthetic_geometry=JSON.stringify(geometry);
      if(feature.kind==='network'&&'length' in feature&&Object.hasOwn(entity.data,'length'))entity.data.length=feature.length;
    }
  }
  const creatableTypes = new Set(Object.values(projection?.createPermissions || recordCreationPermissions(state, session, permissions)).flat());
  const permittedActionSection=(action:string):SectionKey=>action.startsWith('ledger.')||action.startsWith('bank-statement.')?'finance':action.startsWith('reading.')||action.startsWith('tariff.')?'utilities':action.startsWith('work.')||action.startsWith('work-report.')||action.startsWith('governance.instruction.')?'works':action.startsWith('document.')?'documents':action.startsWith('relation.')?'relations':'overview';
  const documents=state.documents.filter(doc=>canReadDocument(state,session,doc)).map(doc=>{
    const result={...doc,fileKey:null};
    if(result.workId&&!state.works.some(work=>work.id===result.workId&&readable(work.entityId,'works'))) delete result.workId;
    return result;
  });
  const readableDocumentIds=new Set(documents.map(document=>document.id));
  const capabilities=workPermissions(state,session);
  const workReports=(state.workReports||[]).filter(report=>canReadWorkReport(state,session,report)).map(report=>({
    ...report, createdBy:'Сотрудник организации', createdByPrincipalId:'',
    createdByOrganizationId:report.createdByOrganizationId&&readableOrganizations.has(report.createdByOrganizationId)?report.createdByOrganizationId:null,
    documentIds:report.documentIds.filter(id=>readableDocumentIds.has(id)),
    canEdit:capabilities[report.workId]?.report||false,canReview:capabilities[report.workId]?.review||false,
    rounds:report.rounds.map(round=>({...round,
      submittedBy:'Сотрудник организации',submittedByPrincipalId:'',
      reviewedBy:round.reviewedBy?'Уполномоченный сотрудник':null,reviewedByPrincipalId:null,
      acceptanceDocumentId:round.acceptanceDocumentId&&readableDocumentIds.has(round.acceptanceDocumentId)?round.acceptanceDocumentId:null,
      snapshot:{...round.snapshot,documentIds:round.snapshot.documentIds.filter(id=>readableDocumentIds.has(id))},
    })),
  }));
  const readableReportIds=new Set(workReports.map(report=>report.id));
  const projectPlanRecord=(snapshot:WorkPlanRecordSnapshot|null,finance:boolean):WorkPlanRecordSnapshot|null=>{
    if(!snapshot||!visible.has(snapshot.id)) return null;
    const currentType=state.types.find(type=>type.id===state.entities.find(entity=>entity.id===snapshot.id)?.typeId);
    const fields=snapshot.fields.filter(field=>{
      const currentField=currentType?.fields.find(item=>item.key===field.key);
      return !!currentField&&readable(snapshot.id,field.section)&&readable(snapshot.id,currentField.section)&&(finance||(field.section!=='finance'&&currentField.section!=='finance'));
    });
    const allowed=new Set(fields.map(field=>field.key));
    return {...snapshot,description:readable(snapshot.id,'overview')?snapshot.description:'',source:readable(snapshot.id,'overview')?snapshot.source:'',fields,data:Object.fromEntries(Object.entries(snapshot.data).filter(([key])=>allowed.has(key)))};
  };
  const works=state.works.filter(work=>readable(work.entityId,'works')).map(work=>{
    const result=readable(work.entityId,'finance')?{...work}:{...work,plannedAmount:0,actualAmount:0,costsRestricted:true};
    if(work.responsibility) result.responsibility=projectResponsibility(work.responsibility,session);
    if(work.serviceId) result.serviceProcess=true;
    for(const [key,section] of Object.entries(workReferenceSections) as Array<[keyof typeof workReferenceSections, SectionKey]>) {
      if(result[key]&&(!readable(result[key]!,section)||(key==='estimateId'&&!readable(work.entityId,'finance')))) delete result[key];
    }
    if(result.acceptedReportId&&!readableReportIds.has(result.acceptedReportId)) delete result.acceptedReportId;
    if(result.acceptanceDocumentId&&!readableDocumentIds.has(result.acceptanceDocumentId)) delete result.acceptanceDocumentId;
    if(result.contractorId&&!readableOrganizations.has(result.contractorId)) { result.contractorId=null;result.contractorRestricted=true; }
    if(result.createdBy) result.createdBy='Участник рабочего пространства';
    delete result.createdByPrincipalId;
    if(result.createdByOrganizationId&&!readableOrganizations.has(result.createdByOrganizationId)) delete result.createdByOrganizationId;
    if(work.planSnapshot) {
      const finance=readable(work.entityId,'finance');
      result.planSnapshot={...work.planSnapshot,
        contractorId:work.planSnapshot.contractorId&&readableOrganizations.has(work.planSnapshot.contractorId)?work.planSnapshot.contractorId:null,
        service:result.serviceId?projectPlanRecord(work.planSnapshot.service,finance):null,
        estimate:finance&&result.estimateId?projectPlanRecord(work.planSnapshot.estimate,finance):null,
        estimateLines:finance&&result.estimateId?work.planSnapshot.estimateLines.flatMap(line=>{const projected=projectPlanRecord(line,finance);return projected?[projected]:[];}):[],
        contract:result.contractId?projectPlanRecord(work.planSnapshot.contract,finance):null,
      };
      if(!finance) {delete result.planSnapshot.plannedAmount;result.planSnapshot.costsRestricted=true;}
    }
    return result;
  });
  const readableWorkIds=new Set(works.map(work=>work.id));
  const relations=state.relations.filter(r=>visible.has(r.fromId)&&visible.has(r.toId)&&readable(r.fromId,'relations')&&readable(r.toId,'relations')).flatMap(r=>{const projected=projectCityRelation(r,readable);return projected?[projected]:[]});
  const tariffs=state.tariffs.filter(t=>readable(t.entityId,'utilities')).map(t=>readableOrganizations.has(t.providerId)?{...t}:{...t,providerId:'',providerRestricted:true});
  const ledger=state.ledger.filter(e=>readable(e.entityId,'finance')).map(entry=>{
    const result={...entry};
    if(result.workId&&!readableWorkIds.has(result.workId)) result.workId=null;
    if(result.acceptedReportId&&!readableReportIds.has(result.acceptedReportId)) {delete result.acceptedReportId;delete result.acceptedReportVersion;}
    return result;
  });
  const readings=(state.readings??[]).filter(r=>readable(r.meterId,'utilities')&&readable(r.entityId,'utilities'));
  const audit=state.audit.filter(a=>a.entityId&&readable(a.entityId,'history')&&readable(a.entityId,permittedActionSection(a.action))).map(a=>({id:a.id,entityId:a.entityId,action:a.action,description:'Обновлены сведения в доступном разделе объекта.',actor:'Участник рабочего пространства',at:a.at}));
  const knownIds=new Set([...visible,...readableOrganizations,...[relations,works,workReports,documents,tariffs,ledger,readings,audit].flatMap(records=>records.map(record=>record.id))]);
  for(const entity of entities) entity.data=sanitizeRecordReferences(entity.data,knownIds);
  for(const work of works) if(work.planSnapshot) for(const snapshot of [work.planSnapshot.service,work.planSnapshot.estimate,work.planSnapshot.contract,...work.planSnapshot.estimateLines]) if(snapshot) snapshot.data=sanitizeRecordReferences(snapshot.data,knownIds);
  return {
    ...publicState,entities,
    types:state.types.filter(t=>entities.some(e=>e.typeId===t.id)||creatableTypes.has(t.id)),
    ...(state.organizationAssignments ? { organizationAssignments: state.organizationAssignments.filter(assignment => grants(session).length > 0 && !!session.membership && isAccessPeriodActive(session.membership.validFrom, session.membership.validTo) && assignment.organizationId === session.membership.organizationId).map(assignment => ({ ...assignment, entityIds: effectiveAssignedEntityIds(state, session), modules: assignment.modules.filter(section => session.membership?.modules.includes(section)), source: 'Основание закрепления хранится у владельца пространства.', createdBy: 'Владелец пространства', updatedBy: 'Владелец пространства', ...(assignment.revokeReason ? {revokeReason: 'Полномочия организации отозваны.'} : {}) })) } : {}),
    relations,works,workReports,documents,tariffs,ledger,readings,audit,
    ...(Object.hasOwn(state,'bankStatements')?{bankStatements:[]}:{}),
    ...(Object.hasOwn(state,'bankReconciliationEvents')?{bankReconciliationEvents:[]}:{}),
  };
}

/** Extended collections use their own scoped projections; file links never widen access. */
export function filterWorkspace(state:WorkspaceState, session:WorkspaceSession, projection?: {permissions:NonNullable<WorkspaceMeta['permissions']>;createPermissions:NonNullable<WorkspaceMeta['createPermissions']>}):WorkspaceState {
  let base=filterWorkspaceCore(state,session,projection);
  // Incidents are served only by the bounded all-object endpoint. Never spread raw
  // command keys, event recipients, private source pointers or hidden histories.
  if(['cityIncidents','cityIncidentCommands','cityIncidentEvents','cityIncidentReceipts'].some(key=>Object.hasOwn(base,key))){base={...base};delete base.cityIncidents;delete base.cityIncidentCommands;delete base.cityIncidentEvents;delete base.cityIncidentReceipts;}
  // Client navigation metadata is always recomputed, never trusted from storage.
  if(Object.hasOwn(base,'caseNavigationReferences')){base={...base};delete base.caseNavigationReferences;}

  const hasGovernance=['governanceInstructions','governanceMeetings','governanceReceipts'].some(key=>Object.hasOwn(state,key));
  const hasBank=Object.hasOwn(state,'bankStatements')||Object.hasOwn(state,'bankReconciliationEvents');
  let visible=base;
  if(hasGovernance){visible={...base,...governanceProjection(state,session)};delete visible.governanceReceipts;}
  if(['requests','requestEvents','requestReceipts'].some(key=>Object.hasOwn(state,key))){const requests=requestProjection(state,session);visible={...visible};if(requests.length)visible.requests=requests;else delete visible.requests;delete visible.requestEvents;delete visible.requestReceipts;}
  if(['mandates','mandateEvents','mandateReceipts'].some(key=>Object.hasOwn(state,key))){const mandates=mandateProjection(state,session);visible={...visible};if(mandates.length)visible.mandates=mandates;else delete visible.mandates;delete visible.mandateEvents;delete visible.mandateReceipts;}
  if(state.audit.some(item=>item.action.startsWith('mandate.')))visible={...visible,audit:visible.audit.filter(item=>!item.action.startsWith('mandate.'))};
  // Request history has its own private projection. Never reveal raw audit snapshots or identities.
  if(state.audit.some(item=>item.action.startsWith('request.')))visible={...visible,audit:visible.audit.filter(item=>!item.action.startsWith('request.'))};
  if(Object.hasOwn(state,'regulatoryCases')) visible={...visible,regulatoryCases:regulatoryProjection(state,session,visible)};
  if(Object.hasOwn(state,'dataReviews')) visible={...visible,dataReviews:dataReviewProjection(state,session,visible)};
  if(hasBank) visible={...visible,...bankReconciliationProjection(state,session,visible)};
  if(Object.hasOwn(state,'publications')||state.documents.some(document=>document.linkedRecordIds?.length)) visible=projectMediaWorkspace(state,session,visible);
  if(hasGovernance||hasBank||Object.hasOwn(state,'regulatoryCases')||Object.hasOwn(state,'dataReviews')||Object.hasOwn(state,'publications')||state.documents.some(document=>document.linkedRecordIds?.length)) {
    const allowedIds=new Set([...(visible.bankStatements||[]),...(visible.dataReviews||[]),...(visible.regulatoryCases||[]),...(visible.governanceInstructions||[]),...(visible.governanceMeetings||[]),...(visible.publications||[]),...visible.documents].map(item=>item.id));
    const rawAudit=new Map(state.audit.map(item=>[item.id,item]));
    visible={...visible,audit:visible.audit.filter(item=>{
      if(!item.action.startsWith('bank-statement.')&&!item.action.startsWith('data-review.')&&!item.action.startsWith('regulatory.')&&!item.action.startsWith('governance.')&&!item.action.startsWith('publication.')&&item.action!=='document.links') return true;
      const current=rawAudit.get(item.id)?.current;
      return !!current&&typeof current==='object'&&'id' in current&&typeof current.id==='string'&&allowedIds.has(current.id);
    }).map(item=>{
      if(!item.action.startsWith('bank-statement.')&&!item.action.startsWith('data-review.')&&!item.action.startsWith('regulatory.')&&!item.action.startsWith('governance.')&&!item.action.startsWith('publication.')&&item.action!=='document.links') return item;
      const current=rawAudit.get(item.id)?.current;
      if(!current||typeof current!=='object') return item;
      const safe=Object.fromEntries(Object.entries(current).filter(([key,value])=>['id','status','version'].includes(key)&&(typeof value==='string'||typeof value==='number')));
      return session.isOwner?item:{...item,current:safe};
    })};
  }
  // Plan history and generation snapshots are exposed only through their strict scoped endpoint.
  if (Object.hasOwn(visible,'recurringPlans') || Object.hasOwn(visible,'planOccurrences')) {
    visible={...visible};delete visible.recurringPlans;delete visible.planOccurrences;
    const allowedPlanIds=new Set((state.recurringPlans||[]).filter(plan=>(session.isOwner||plan.organizationId===session.membership?.organizationId)&&permitted(state,session,plan.entityId,'works','read')&&permitted(state,session,plan.templateId,'utilities','read')).map(plan=>plan.id));
    visible.works=visible.works.map(work=>{
      if(!work.recurrence)return work;
      if(allowedPlanIds.has(work.recurrence.planId))return work;
      const safe={...work};delete safe.recurrence;return safe;
    });
  }
  visible=projectDocumentRevisions(state,session,visible);
  // A visible case may link to an incident, but the incident itself remains in
  // its bounded endpoint. Reuse its all-object permission check and return only
  // route identifiers only. The source pointer requires separate access to the request.
  const caseReferenceIds=new Set<string>();
  for(const entity of visible.entities){
    const definition=state.types.find(type=>type.id===entity.typeId);
    if(typeof entity.data.caseKey!=='string'||!definition?.fields.some(field=>field.key==='caseRecordIds'&&field.type==='text'))continue;
    const value=entity.data.caseRecordIds;
    if(typeof value!=='string'||value.length>4000)continue;
    try{const ids:unknown=JSON.parse(value);if(Array.isArray(ids)&&ids.length<=500)for(const id of ids)if(typeof id==='string')caseReferenceIds.add(id);}catch{/* Malformed case data never becomes navigation. */}
  }
  const visibleRequestIds = new Set(visible.requests?.map(request => request.id));
  const caseNavigationReferences = (state.cityIncidents || [])
    .filter(record => caseReferenceIds.has(record.id) && canReadIncident(state, session, record))
    .map(record => ({
      id: record.id,
      title: record.title,
      kind: 'city-incident' as const,
      ...(record.sourceRequestId && visibleRequestIds.has(record.sourceRequestId) ? { sourceRequestId: record.sourceRequestId } : {}),
    }));
  if(caseNavigationReferences.length)visible={...visible,caseNavigationReferences};
  if(!session.isOwner) {
    // A case's list is navigation data, not a new access grant. Resolve it only
    // against the completed projection, including privately projected modules.
    const knownIds=new Set<string>();
    for(const [name,collection] of Object.entries(visible)) if(name!=='types'&&Array.isArray(collection)) for(const record of collection) if(record&&typeof record==='object'&&typeof record.id==='string') knownIds.add(record.id);
    // These identities reveal nothing beyond the permitted work recurrence
    // already returned above. They lead to that work, not a hidden snapshot.
    for(const work of visible.works)if(work.recurrence)knownIds.add('occ:'+work.recurrence.planId+':'+work.recurrence.date);
    const safeReferences=(value:unknown):string=>{
      if(typeof value!=='string'||value.length>4000)return '[]';
      try {const ids:unknown=JSON.parse(value);return Array.isArray(ids)&&ids.length<=500?JSON.stringify([...new Set(ids.filter((id):id is string=>typeof id==='string'&&knownIds.has(id)))]):'[]';}
      catch{return '[]';}
    };
    visible={...visible,entities:visible.entities.map(entity=>{
      const definition=state.types.find(type=>type.id===entity.typeId);
      if(!Object.hasOwn(entity.data,'caseRecordIds')||!definition?.fields.some(field=>field.key==='caseRecordIds'&&field.type==='text'))return entity;
      return {...entity,data:{...entity.data,caseRecordIds:safeReferences(entity.data.caseRecordIds)}};
    })};
    if(visible.dataReviews)visible.dataReviews=visible.dataReviews.map(review=>({...review,fields:review.fields.map(field=>field.key==='data.caseRecordIds'?{...field,value:safeReferences(field.value)}:field)}));
  }
  return visible;
}
