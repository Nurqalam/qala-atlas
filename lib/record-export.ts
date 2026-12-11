import type { Entity, WorkPlanRecordSnapshot, WorkPlanSnapshot, WorkReportInput, WorkspaceMeta, WorkspaceState } from './contracts.ts';
import { getHouseScopeId, isHouseEntity, isWorkReferenceInScope } from './house-scope.ts';
import { RECORD_REFERENCE_FIELDS, sanitizeRecordReferences } from './record-references.ts';
import { dataReviewSectionLabels } from './data-review-contracts.ts';
import { createDataReviewIndex } from './data-review-status.ts';
import type { BankLedgerSnapshot, BankReconciliationEvent } from './bank-reconciliation-contracts.ts';
import { createBankReconciliationIndex } from './bank-reconciliation-view.ts';
import { reportDatasetKind, reportDatasetLabels } from './report-dataset.ts';

export type ExportRecordKind = 'entity' | 'relation' | 'work' | 'workReport' | 'document' | 'tariff' | 'ledger' | 'reading' | 'audit' | 'schema' | 'organizationAssignment' | 'publication' | 'governanceInstruction' | 'governanceMeeting' | 'regulatoryCase' | 'dataReview' | 'bankStatement';
export type RecordExportScope = 'record' | 'subtree';
export interface RecordLink { id: string; kind: ExportRecordKind; title: string; relationship: string; url: string }
export interface ExportRecord {
  id: string; kind: ExportRecordKind; typeId: string | null; entityId: string | null;
  version: number | null; title: string; data: Record<string, unknown>; links: RecordLink[];
  classification?: { kind: 'training'; label: string };
}
export interface RecordExport {
  format: 'qala-atlas-records'; formatVersion: 1; workspaceId: string; workspaceRevision: number;
  scope: RecordExportScope; exportedAt: string; rootId: string; root: ExportRecord;
  records: ExportRecord[]; binaryFilesIncluded: false;
  classification?: ExportRecord['classification'];
}
export interface RecordExportOptions {
  workspaceId: string; membershipId?: string | null; scope?: RecordExportScope; exportedAt?: string;
  organizationRefs?: WorkspaceMeta['organizationRefs'];
}

export class RecordExportError extends Error {
  code: 'VALIDATION' | 'NOT_FOUND' | 'CONFLICT';
  constructor(message: string, code: RecordExportError['code'] = 'VALIDATION') {
    super(message); this.name = 'RecordExportError'; this.code = code;
  }
}

const administrativeTypes = new Set(['city', 'district', 'block', 'geo_city', 'geo_district', 'geo_block']);
const idCompare = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

export function validateRecordId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value || value.length > 256 || /[\u0000-\u0020\u007f]/u.test(value)) throw new RecordExportError('Запись не найдена.', 'NOT_FOUND');
}

/** Iterative traversal keeps arbitrary nesting usable and never follows network links into a neighbouring house. */
export function collectExportEntityIds(state: Pick<WorkspaceState, 'entities'>, rootId: string): Set<string> {
  const byId = new Map(state.entities.map(entity => [entity.id, entity]));
  const root = byId.get(rootId);
  if (!root) return new Set();
  const children = new Map<string, Entity[]>();
  for (const entity of state.entities) if (entity.parentId) {
    const list = children.get(entity.parentId) || []; list.push(entity); children.set(entity.parentId, list);
  }
  const bounded = !!getHouseScopeId(state, rootId) || !administrativeTypes.has(root.typeId);
  const ids = new Set<string>(); const queue = [rootId];
  for (let index = 0; index < queue.length; index++) {
    const id = queue[index];
    if (ids.has(id)) continue;
    ids.add(id);
    for (const child of children.get(id) || []) {
      if (bounded && child.id !== rootId && isHouseEntity(child)) continue;
      if (!ids.has(child.id)) queue.push(child.id);
    }
  }
  return ids;
}

function knownHouseResolver(entities: Entity[]) {
  const byId = new Map(entities.map(entity => [entity.id, entity]));
  const houseCache = new Map<string, string | null>();
  return (id: string): string | null => {
    const path = new Set<string>();
    let entity = byId.get(id), house: string | null = null;
    while (entity && !path.has(entity.id)) {
      if (houseCache.has(entity.id)) { house = houseCache.get(entity.id)!; break; }
      path.add(entity.id);
      if (isHouseEntity(entity)) { house = entity.id; break; }
      entity = entity.parentId ? byId.get(entity.parentId) : undefined;
    }
    for (const visited of path) houseCache.set(visited, house);
    return house;
  };
}

/** Service membership adds its explicit jobs, not the target asset's siblings or network neighbours. */
export function collectServiceWorkIds(state: Pick<WorkspaceState, 'entities' | 'works'>, entityIds: ReadonlySet<string>): Set<string> {
  const visible = new Set(state.entities.map(entity => entity.id));
  const services = new Set(state.entities.filter(entity => entityIds.has(entity.id) && ['hop_service_plan', 'hop_business_service'].includes(entity.typeId)).map(entity => entity.id));
  const houseOf = knownHouseResolver(state.entities);
  return new Set(state.works.filter(work => {
    if (!work.serviceId || !services.has(work.serviceId) || !visible.has(work.entityId)) return false;
    const serviceHouse = houseOf(work.serviceId), workHouse = houseOf(work.entityId);
    // A filtered projection may omit ancestors; an explicit link remains usable, but a known other house never joins it.
    return !serviceHouse || !workHouse || serviceHouse === workHouse;
  }).map(work => work.id));
}

/** A linked expense may sit on the house ledger; it does not pull that ledger's other operations. */
export function collectServiceWorkLedgerIds(state: Pick<WorkspaceState, 'entities' | 'works' | 'ledger'>, workIds: ReadonlySet<string>): Set<string> {
  const byWork = new Map(state.works.filter(work => workIds.has(work.id)).map(work => [work.id, work]));
  const visible = new Set(state.entities.map(entity => entity.id)), houseOf = knownHouseResolver(state.entities);
  return new Set(state.ledger.filter(entry => {
    const work = entry.workId ? byWork.get(entry.workId) : undefined;
    if (!work || !visible.has(entry.entityId)) return false;
    const entryHouse = houseOf(entry.entityId), workHouse = houseOf(work.entityId);
    return !entryHouse || !workHouse || entryHouse === workHouse;
  }).map(entry => entry.id));
}

export function recordApiUrl(id: string, workspaceId: string, scope: RecordExportScope = 'record', format: 'json' | 'csv' = 'json', membershipId?: string | null): string {
  return `/api/records/${encodeURIComponent(id)}?${new URLSearchParams({ workspaceId, scope, format, ...(membershipId ? { membershipId } : {}) }).toString()}`;
}
export function documentDownloadUrl(id: string, workspaceId: string, membershipId?: string | null): string {
  return `/api/documents/${encodeURIComponent(id)}?${new URLSearchParams({ workspaceId, ...(membershipId ? { membershipId } : {}) }).toString()}`;
}

function own<T extends object>(value: T, fields: string[]): Record<string, unknown> {
  return Object.fromEntries(fields.filter(key => Object.hasOwn(value, key)).map(key => [key, (value as Record<string, unknown>)[key]]));
}

/** Input must already be filtered by the server's workspace policy. This is a second, reference-level projection. */
export function createExportRecordIndex(state: WorkspaceState, options: Pick<RecordExportOptions, 'workspaceId' | 'membershipId' | 'organizationRefs' | 'exportedAt'>): Map<string, ExportRecord> {
  const entitiesById = new Map(state.entities.map(entity => [entity.id, entity]));
  const visibleEntities = new Set(entitiesById.keys());
  const reviews = createDataReviewIndex(state), reviewAsOf = options.exportedAt || new Date().toISOString();
  const visibleOrganizations = new Set([
    ...state.entities.filter(entity => entity.typeId === 'organization').map(entity => entity.id),
    ...(options.organizationRefs || []).map(entity => entity.id),
  ]);
  const visibleWorks = new Map(state.works.filter(work => visibleEntities.has(work.entityId)).map(work => [work.id, work]));
  const visibleReports = (state.workReports || []).filter(report => visibleEntities.has(report.entityId) && visibleWorks.get(report.workId)?.entityId === report.entityId);
  const visibleDocuments = new Set(state.documents.filter(document => visibleEntities.has(document.entityId)).map(document => document.id));
  const visibleBankStatements=(state.bankStatements||[]).filter(statement=>visibleEntities.has(statement.entityId)&&visibleDocuments.has(statement.sourceDocumentId)&&state.documents.some(document=>document.id===statement.sourceDocumentId&&document.entityId===statement.entityId&&document.bankStatementId===statement.id));
  const visibleBankIds=new Set(visibleBankStatements.map(statement=>statement.id));
  const visibleLedger=new Set(state.ledger.filter(entry=>visibleEntities.has(entry.entityId)).map(entry=>entry.id));
  const reportIds=new Set(visibleReports.map(report=>report.id));
  const bankSnapshot=(snapshot:BankLedgerSnapshot|null):BankLedgerSnapshot|null=>{
    if(!snapshot||!visibleLedger.has(snapshot.id)||!visibleEntities.has(snapshot.entityId)) return null;
    const acceptedReportId=snapshot.acceptedReportId&&reportIds.has(snapshot.acceptedReportId)?snapshot.acceptedReportId:null;
    return {
      id:snapshot.id,entityId:snapshot.entityId,fund:snapshot.fund,kind:snapshot.kind,version:snapshot.version,amountMinor:snapshot.amountMinor,
      date:snapshot.date,title:snapshot.title,source:snapshot.source,workId:snapshot.workId&&visibleWorks.has(snapshot.workId)?snapshot.workId:null,
      commitmentId:snapshot.commitmentId&&visibleLedger.has(snapshot.commitmentId)?snapshot.commitmentId:null,
      acceptedReportId,acceptedReportVersion:acceptedReportId?snapshot.acceptedReportVersion:null,
    };
  };
  const safeBankEvents:BankReconciliationEvent[]=(state.bankReconciliationEvents||[]).flatMap(event=>{
    const statement=visibleBankStatements.find(item=>item.id===event.statementId);
    if(!statement||statement.entityId!==event.entityId) return [];
    const ledgerSnapshot=bankSnapshot(event.ledgerSnapshot);
    const hiddenLedger=event.ledgerEntryId!==null&&!visibleLedger.has(event.ledgerEntryId)||event.ledgerSnapshot!==null&&!ledgerSnapshot;
    let snapshot=event.snapshot,hiddenClose=false;
    if(snapshot) {
      const rows=snapshot.rows.map(row=>{
        const ledger=bankSnapshot(row.ledgerSnapshot);
        if(row.ledgerEntryId!==null&&!visibleLedger.has(row.ledgerEntryId)||row.ledgerSnapshot!==null&&!ledger) hiddenClose=true;
        return {lineId:row.lineId,status:row.status,ledgerEntryId:row.ledgerEntryId,ledgerSnapshot:ledger,reason:row.reason};
      });
      const unmatchedLedger=snapshot.unmatchedLedger.flatMap(row=>{const value=bankSnapshot(row);if(!value)hiddenClose=true;return value?[value]:[];});
      snapshot=hiddenClose?null:{capturedAt:snapshot.capturedAt,statementVersion:snapshot.statementVersion,outcome:snapshot.outcome,rows,unmatchedLedger,
        totals:{...snapshot.totals},crossPeriodMatchCount:snapshot.crossPeriodMatchCount,balanceStatus:snapshot.balanceStatus,sourceSha256:snapshot.sourceSha256};
    }
    return [{id:event.id,statementId:event.statementId,entityId:event.entityId,statementVersion:event.statementVersion,kind:event.kind,
      lineId:event.lineId,ledgerEntryId:hiddenLedger?null:event.ledgerEntryId,ledgerSnapshot:hiddenLedger?null:ledgerSnapshot,
      reason:hiddenLedger||hiddenClose?'':event.reason,snapshot,createdAt:event.createdAt,createdBy:event.createdBy,
      ...(event.linksRestricted||hiddenLedger||hiddenClose?{linksRestricted:true}:{}),
    }];
  });
  const bankIndex=createBankReconciliationIndex({...state,bankStatements:visibleBankStatements,bankReconciliationEvents:safeBankEvents});
  const knownIds = new Set([
    ...visibleEntities, ...visibleOrganizations,
    ...state.works.map(record => record.id), ...state.documents.map(record => record.id),
    ...state.tariffs.map(record => record.id), ...state.ledger.map(record => record.id),
    ...(state.readings || []).map(record => record.id), ...state.relations.map(record => record.id),
    ...state.audit.map(record => record.id), ...state.types.map(record => record.id),
    ...visibleReports.map(report => report.id),
    ...(state.publications||[]).map(item=>item.id),...(state.governanceInstructions||[]).map(item=>item.id),...(state.governanceMeetings||[]).map(item=>item.id),
    ...(state.regulatoryCases||[]).map(item=>item.id),...(state.dataReviews||[]).map(item=>item.id),
    ...visibleBankIds,
  ]);
  const sanitizeRefs = (data: Record<string, unknown>) => sanitizeRecordReferences(data, knownIds);
  const reportInput = (input: WorkReportInput): Record<string, unknown> => ({
    ...own(input, ['periodFrom', 'periodTo', 'performedAt', 'summary', 'result', 'quantity', 'unit']),
    documentIds: input.documentIds.filter(id => visibleDocuments.has(id)),
  });
  const planRecord = (snapshot: WorkPlanRecordSnapshot | null, costsRestricted: boolean): Record<string, unknown> | null => {
    if (!snapshot || !visibleEntities.has(snapshot.id)) return null;
    const fields = snapshot.fields.filter(field => !costsRestricted || field.section !== 'finance');
    const allowed = new Set(fields.map(field => field.key));
    return {
      ...own(snapshot, ['id', 'typeId', 'name', 'version', 'description', 'source']),
      fields: fields.map(field => ({ ...field })),
      data: sanitizeRefs(Object.fromEntries(Object.entries(snapshot.data).filter(([key]) => allowed.has(key)))),
    };
  };
  const planSnapshot = (snapshot: WorkPlanSnapshot, costsRestricted: boolean): Record<string, unknown> => {
    const restricted = costsRestricted || snapshot.costsRestricted === true;
    return {
      ...own(snapshot, ['capturedAt', 'workVersion', 'title', 'description', 'dueDate']),
      ...(!restricted && snapshot.plannedAmount !== undefined ? { plannedAmount: snapshot.plannedAmount } : {}),
      ...(restricted ? { costsRestricted: true } : {}),
      contractorId: snapshot.contractorId && visibleOrganizations.has(snapshot.contractorId) ? snapshot.contractorId : null,
      service: planRecord(snapshot.service, restricted),
      estimate: restricted ? null : planRecord(snapshot.estimate, false),
      estimateLines: restricted ? [] : snapshot.estimateLines.flatMap(line => { const record = planRecord(line, false); return record ? [record] : []; }),
      contract: planRecord(snapshot.contract, restricted),
    };
  };
  const records = new Map<string, ExportRecord>();
  function add(kind: ExportRecordKind, source: { id: string; version?: number }, title: string, entityId: string | null, typeId: string | null, data: Record<string, unknown>) {
    if (records.has(source.id)) throw new RecordExportError('Идентификатор повторяется у разных записей. Требуется исправление реестра.', 'CONFLICT');
    records.set(source.id, { id: source.id, kind, typeId, entityId: entityId && visibleEntities.has(entityId) ? entityId : null,
      version: source.version ?? (['entity', 'work', 'workReport', 'document', 'tariff', 'ledger', 'reading', 'schema', 'organizationAssignment', 'publication', 'governanceInstruction', 'governanceMeeting'].includes(kind) ? 1 : null),
      title, data: sanitizeRefs(data), links: [] });
  }
  for (const entity of state.entities) {
    const data = own(entity, ['id', 'typeId', 'name', 'parentId', 'description', 'address', 'status', 'visibility', 'position', 'source', 'verified', 'updatedAt', 'version', 'createdAt', 'createdByOrganizationId']);
    data.data = sanitizeRefs({ ...entity.data });
    // A hidden ancestor is not made discoverable by a child's passport.
    if (entity.parentId && !visibleEntities.has(entity.parentId)) data.parentId = null;
    add('entity', entity, entity.name, entity.id, entity.typeId, data);
  }
  for (const relation of state.relations) if (visibleEntities.has(relation.fromId) && visibleEntities.has(relation.toId)) {
    add('relation', relation, relation.label || relation.type, relation.fromId, relation.type, own(relation, ['id', 'fromId', 'toId', 'type', 'label', 'source', 'validFrom', 'validTo']));
  }
  for (const work of state.works) if (visibleEntities.has(work.entityId)) {
    const data = own(work, ['id', 'entityId', 'title', 'description', 'status', 'priority', 'contractorId', 'dueDate', 'acceptedAt', 'source', 'version', 'costsRestricted', 'contractorRestricted', 'defectId', 'estimateId', 'contractId', 'acceptanceDocumentId', 'acceptanceBasis', 'serviceId', 'acceptedReportId', 'createdByOrganizationId', 'createdAt']);
    if (!work.costsRestricted) { data.plannedAmount = work.plannedAmount; data.actualAmount = work.actualAmount; }
    if (work.responsibility) data.responsibility = own(work.responsibility, ['executorId', 'executorLabel', 'reviewerId', 'reviewerLabel', 'reviewerDeputyId', 'reviewerDeputyLabel', 'reviewDueDate', 'updatedAt', 'updatedBy', 'reason', 'participantsRestricted']);
    if (work.planSnapshot) data.planSnapshot = planSnapshot(work.planSnapshot, work.costsRestricted === true);
    if (work.contractorId && !visibleOrganizations.has(work.contractorId)) { data.contractorId = null; data.contractorRestricted = true; }
    add('work', work, work.title, work.entityId, null, data);
  }
  for (const report of visibleReports) {
    const data = {
      ...own(report, ['id', 'workId', 'entityId', 'serviceId', 'status', 'version', 'createdAt', 'updatedAt', 'createdBy', 'createdByOrganizationId', 'submittedAt', 'acceptedAt']),
      ...reportInput(report),
      rounds: report.rounds.map(round => ({
        ...own(round, ['number', 'version', 'submittedAt', 'submittedBy', 'decision', 'comment', 'reviewedAt', 'reviewedBy']),
        snapshot: reportInput(round.snapshot),
        acceptanceDocumentId: round.acceptanceDocumentId && visibleDocuments.has(round.acceptanceDocumentId) ? round.acceptanceDocumentId : null,
      })),
    };
    add('workReport', report, `Отчёт по работе «${visibleWorks.get(report.workId)!.title}»`, report.entityId, 'work_report', data);
  }
  for (const document of state.documents) if (visibleEntities.has(document.entityId)) {
    if(document.bankStatementId&&!visibleBankIds.has(document.bankStatementId)) continue;
    const data = own(document, ['id', 'entityId', 'title', 'category', 'filename', 'uploadedAt', 'validUntil', 'visibility', 'source', 'mime', 'size', 'version', 'demo', 'workId', 'previewKind', 'dataClass']);
    if(document.sha256) data.sha256=document.sha256;
    if(document.revision) data.revision=own(document.revision,['familyId','parentId','number','reason','createdBy']);
    if(document.revisionRestricted) data.revisionRestricted=true;
    if(document.bankStatementId) data.bankStatementId=document.bankStatementId;
    if(document.workId){const work=visibleWorks.get(document.workId);if(!work||!isWorkReferenceInScope(state,work.entityId,document.entityId))data.workId=null;}
    if(document.linkedRecordIds) data.linkedRecordIds=document.linkedRecordIds.filter(id=>knownIds.has(id));
    data.downloadUrl = documentDownloadUrl(document.id, options.workspaceId, options.membershipId);
    add('document', document, document.title, document.entityId, document.category, data);
  }
  for(const publication of state.publications||[]) if(visibleEntities.has(publication.entityId)) {
    const data=own(publication,['id','entityId','title','summary','body','status','visibility','source','version','createdAt','updatedAt','publishedAt','createdBy','updatedBy','createdByOrganizationId']);
    data.coverDocumentId=publication.coverDocumentId&&visibleDocuments.has(publication.coverDocumentId)?publication.coverDocumentId:null;
    data.documentIds=publication.documentIds.filter(id=>visibleDocuments.has(id));
    add('publication',publication,publication.title,publication.entityId,'publication',data);
  }
  for(const instruction of state.governanceInstructions||[]) if(visibleEntities.has(instruction.entityId)) {
    const data=own(instruction,['id','entityId','title','kind','description','expectedResult','assigneeId','assigneeLabel','dueDate','reviewDueDate','remindDays','basis','meetingId','workId','authorityName','authorityNumber','authorityDate','authorityDueDate','status','version','createdAt','updatedAt','createdBy','createdByOrganizationId','issuedAt','closedAt','changeReason','documentsRestricted','linksRestricted']);
    data.documentIds=instruction.documentIds.filter(id=>visibleDocuments.has(id));
    data.responses=instruction.responses.map(response=>({...own(response,['id','number','text','submittedAt','submittedBy','decision','comment','reviewedAt','reviewedBy']),documentIds:response.documentIds.filter(id=>visibleDocuments.has(id))}));
    add('governanceInstruction',instruction,instruction.title,instruction.entityId,instruction.kind,data);
  }
  for(const meeting of state.governanceMeetings||[]) if(visibleEntities.has(meeting.entityId)) {
    const data=own(meeting,['id','entityId','title','initiator','initiatorName','basis','format','scheduledAt','votingEndsAt','location','agenda','noticeDate','noticeMethod','protocolNumber','protocolDate','chair','secretary','decisions','publicationNote','status','version','createdAt','updatedAt','createdBy','createdByOrganizationId','announcedAt','recordedAt','cancelReason','documentsRestricted']);
    data.noticeDocumentIds=meeting.noticeDocumentIds.filter(id=>visibleDocuments.has(id));
    data.protocolDocumentId=meeting.protocolDocumentId&&visibleDocuments.has(meeting.protocolDocumentId)?meeting.protocolDocumentId:null;
    add('governanceMeeting',meeting,meeting.title,meeting.entityId,'meeting',data);
  }
  for(const record of state.regulatoryCases||[]) if(visibleEntities.has(record.entityId)) {
    const data=own(record,['id','entityId','title','period','triggerDate','dueDate','deadlineBasis','internalDueDate','applicabilityBasis','details','responsibleOrganizationId','instructionId','workId','meetingId','remindDays','status','version','createdAt','updatedAt','createdBy','preparedOn','providedOn','closedOn','deliveryChannel','recipientGroup','documentsRestricted','linksRestricted']);
    data.rule={...own(record.rule,['id','version','title','requiredSection','deadlineLabel','calculation','requiresDelivery','sourceArticle']),sources:record.rule.sources.map(source=>own(source,['title','url','checkedAt']))};
    data.documentIds=record.documentIds.filter(id=>visibleDocuments.has(id));
    data.deliveryDocumentIds=record.deliveryDocumentIds.filter(id=>visibleDocuments.has(id));
    data.events=record.events.map(event=>({...own(event,['id','action','at','occurredOn','actor','comment','from','to','channel','recipientGroup','previousInternalDueDate','internalDueDate']),documentIds:event.documentIds.filter(id=>visibleDocuments.has(id))}));
    if(record.responsibleOrganizationId&&!visibleOrganizations.has(record.responsibleOrganizationId))data.responsibleOrganizationId=null;
    add('regulatoryCase',record,record.title,record.entityId,record.rule.id,data);
  }
  for (const review of state.dataReviews || []) if (visibleEntities.has(review.entityId)) {
    const data = own(review, ['id', 'entityId', 'section', 'status', 'source', 'checkedOn', 'nextReviewOn', 'note', 'reviewedEntityVersion', 'version', 'createdAt', 'createdBy', 'documentsRestricted', 'fieldsRestricted']);
    const latest = reviews.latestFor(review.entityId, review.section);
    data.isLatestReview = latest?.id === review.id;
    data.supersededBy = latest && latest.id !== review.id ? latest.id : null;
    data.currentEntityVersion = entitiesById.get(review.entityId)!.version;
    data.freshnessStatus = review.reviewedEntityVersion !== data.currentEntityVersion ? 'changed'
      : data.isLatestReview ? reviews.freshnessFor(review.entityId, review.section, reviewAsOf).status : 'superseded';
    data.freshnessAsOf = reviewAsOf;
    data.fields = review.fields.map(field => ({ ...field, value: field.key.startsWith('data.') && RECORD_REFERENCE_FIELDS.has(field.key.slice(5)) && typeof field.value === 'string' && !knownIds.has(field.value) ? null : field.value }));
    data.documentIds = review.documentIds.filter(id => visibleDocuments.has(id));
    add('dataReview', review, `Проверка данных · ${dataReviewSectionLabels[review.section]} · ${review.checkedOn}`, review.entityId, review.section, data);
  }
  for(const statement of visibleBankStatements) {
    const data=own(statement,['id','entityId','currency','fund','accountLabel','periodFrom','periodTo','openingBalanceMinor','closingBalanceMinor','version','status',
      'sourceDocumentId','sourceDocumentVersion','sourceFileName','sourceSize','sourceSha256','normalizedRowsSha256','sourceDelimiter','sourceEncoding','createdAt','createdBy','updatedAt','linksRestricted']);
    data.sourceMapping=own(statement.sourceMapping,['date','amount','debit','credit','description','reference','balance']);
    const overlapStatementIds=statement.overlapStatementIds.filter(id=>visibleBankIds.has(id));
    data.overlapStatementIds=overlapStatementIds;
    data.overlapReason=overlapStatementIds.length===statement.overlapStatementIds.length?statement.overlapReason:'';
    data.lines=statement.lines.map(line=>own(line,['id','rowNumber','bookingDate','direction','amountMinor','reference','description','balanceMinor','fingerprint']));
    data.events=safeBankEvents.filter(event=>event.statementId===statement.id);
    const view=bankIndex.view(statement.id,{candidates:false});
    if(view) {
      data.currentReview={counts:{...view.counts},totals:{...view.totals},balanceStatus:view.balanceStatus,hasDifferences:view.hasDifferences,
        crossPeriodMatchCount:view.crossPeriodMatchCount,closeStale:view.closeStale,closeStaleReasons:[...view.closeStaleReasons],
        latestCloseEventId:view.latestClose?.id||null,sourceRestricted:view.sourceRestricted};
      data.lineReviews=view.lines.map(line=>({lineId:line.line.id,status:line.status,ledgerEntryId:line.ledgerEntryId,reason:line.reason,staleReason:line.staleReason}));
    }
    add('bankStatement',statement,`Банковская сверка · ${statement.accountLabel} · ${statement.periodFrom} — ${statement.periodTo}`,statement.entityId,'bank_statement',data);
  }
  for (const tariff of state.tariffs) if (visibleEntities.has(tariff.entityId)) {
    const data = own(tariff, ['id', 'entityId', 'providerId', 'service', 'rate', 'unit', 'validFrom', 'validTo', 'category', 'basis', 'demo', 'version', 'updatedAt', 'providerRestricted']);
    if (tariff.providerId && !visibleOrganizations.has(tariff.providerId)) { data.providerId = null; data.providerRestricted = true; }
    add('tariff', tariff, tariff.service, tariff.entityId, null, data);
  }
  for (const entry of state.ledger) if (visibleEntities.has(entry.entityId)) add('ledger', entry, entry.title, entry.entityId, entry.kind,
    own(entry, ['id', 'entityId', 'fund', 'kind', 'amount', 'date', 'title', 'workId', 'source', 'version', 'voidedAt', 'voidReason', 'createdAt', 'commitmentId', 'acceptedReportId', 'acceptedReportVersion']));
  for (const reading of state.readings || []) if (visibleEntities.has(reading.entityId) && visibleEntities.has(reading.meterId)) add('reading', reading, `Показание · ${reading.date}`, reading.entityId, null,
    own(reading, ['id', 'meterId', 'entityId', 'date', 'value', 'source', 'createdAt', 'version', 'voidedAt', 'voidReason']));
  // Audit snapshots may contain former hidden references or storage keys; the export exposes the event itself.
  for (const audit of state.audit) if (!audit.entityId || visibleEntities.has(audit.entityId)) add('audit', audit, audit.description, audit.entityId, audit.action,
    own(audit, ['id', 'entityId', 'action', 'description', 'actor', 'at']));
  for (const schema of state.types) add('schema', schema, schema.label, null, schema.id, own(schema, ['id', 'label', 'plural', 'icon', 'color', 'fields', 'builtIn', 'version']));
  const assignments = (state as WorkspaceState & { organizationAssignments?: Array<{ id: string; organizationId: string; entityIds: string[]; version: number; [key: string]: unknown }> }).organizationAssignments || [];
  for (const assignment of assignments) {
    const data = own(assignment, ['id', 'organizationId', 'entityIds', 'modules', 'validFrom', 'validTo', 'revokedAt', 'source', 'version', 'updatedAt']);
    data.entityIds = assignment.entityIds.filter(id => visibleEntities.has(id));
    if (!visibleOrganizations.has(assignment.organizationId)) data.organizationId = null;
    add('organizationAssignment', assignment, 'Полномочия организации', null, null, data);
  }

  const attached = new Map<string, ExportRecord[]>();
  const children = new Map<string, ExportRecord[]>();
  const byWork = new Map<string, ExportRecord[]>();
  const byReport = new Map<string, ExportRecord[]>();
  const byService = new Map<string, ExportRecord[]>();
  const bySchema = new Map<string, ExportRecord[]>();
  const relations = new Map<string, ExportRecord[]>();
  const push = (map: Map<string, ExportRecord[]>, id: string, record: ExportRecord) => { const values = map.get(id) || []; values.push(record); map.set(id, values); };
  for (const record of records.values()) {
    if (record.entityId && record.kind !== 'entity' && record.kind !== 'relation') push(attached, record.entityId, record);
    if (record.kind === 'entity') {
      if (typeof record.data.parentId === 'string') push(children, record.data.parentId, record);
      if (record.typeId) push(bySchema, record.typeId, record);
    }
    if (record.kind === 'relation') for (const key of ['fromId', 'toId']) if (typeof record.data[key] === 'string') push(relations, record.data[key] as string, record);
    if (typeof record.data.workId === 'string') push(byWork, record.data.workId, record);
    if (typeof record.data.acceptedReportId === 'string') push(byReport, record.data.acceptedReportId, record);
    if (typeof record.data.serviceId === 'string') push(byService, record.data.serviceId, record);
  }
  for (const record of records.values()) {
    const identity = record.kind === 'entity' ? record.id : record.entityId;
    const entity = identity ? entitiesById.get(identity) : undefined;
    if (entity && reportDatasetKind(entity) === 'training') record.classification = { kind: 'training', label: reportDatasetLabels.training };
    const seen = new Set<string>();
    const link = (id: unknown, relationship: string) => {
      if (typeof id !== 'string' || id === record.id || seen.has(`${relationship}:${id}`)) return;
      const target = records.get(id);
      if (!target) return;
      seen.add(`${relationship}:${id}`);
      record.links.push({ id, kind: target.kind, title: target.title, relationship, url: recordApiUrl(id, options.workspaceId, 'record', 'json', options.membershipId) });
    };
    for (const key of RECORD_REFERENCE_FIELDS) link(record.data[key], key);
    if (record.kind === 'entity') {
      link(record.typeId, 'schema');
      for (const child of children.get(record.id) || []) link(child.id, 'child');
      for (const item of attached.get(record.id) || []) link(item.id, item.kind);
      for (const item of relations.get(record.id) || []) link(item.id, 'relation');
      for (const item of byService.get(record.id) || []) link(item.id, item.kind);
    }
    if (record.kind === 'work') {
      for (const item of byWork.get(record.id) || []) link(item.id, item.kind);
      const plan = record.data.planSnapshot as Record<string, unknown> | undefined;
      if (plan) {
        for (const key of ['service', 'estimate', 'contract']) link((plan[key] as { id?: string } | null)?.id, `plan.${key}`);
        for (const line of (plan.estimateLines as Array<{ id: string }>)) link(line.id, 'plan.estimateLine');
      }
    }
    if (record.kind === 'workReport') {
      for (const id of record.data.documentIds as string[]) link(id, 'evidence');
      for (const round of record.data.rounds as Array<{ number: number; snapshot: { documentIds: string[] }; acceptanceDocumentId: string | null }>) {
        for (const id of round.snapshot.documentIds) link(id, `round.${round.number}.evidence`);
        link(round.acceptanceDocumentId, `round.${round.number}.acceptanceDocument`);
      }
      for (const item of byReport.get(record.id) || []) link(item.id, item.kind === 'ledger' ? 'accounting' : item.kind);
    }
    for(const key of ['documentIds','linkedRecordIds','noticeDocumentIds','deliveryDocumentIds']) if(Array.isArray(record.data[key])) for(const id of record.data[key] as unknown[]) link(id,key);
    if(record.kind==='regulatoryCase') for(const event of record.data.events as Array<{id:string;documentIds:string[]}>) for(const id of event.documentIds) link(id,`event.${event.id}.evidence`);
    if(record.kind==='dataReview') link(record.data.supersededBy, 'supersededBy');
    if(record.kind==='bankStatement') {
      link(record.data.sourceDocumentId,'originalStatement');
      for(const id of record.data.overlapStatementIds as string[]) link(id,'overlappingStatement');
      for(const event of record.data.events as BankReconciliationEvent[]) {
        link(event.ledgerEntryId,`event.${event.id}.ledger`);
        for(const row of event.snapshot?.rows||[]) link(row.ledgerEntryId,`event.${event.id}.matchedLedger`);
        for(const row of event.snapshot?.unmatchedLedger||[]) link(row.id,`event.${event.id}.unmatchedLedger`);
      }
    }
    if(record.kind==='governanceInstruction') for(const response of record.data.responses as Array<{number:number;documentIds:string[]}>) for(const id of response.documentIds) link(id,`response.${response.number}.evidence`);
    if(record.kind==='publication') link(record.data.coverDocumentId,'cover');
    if(record.kind==='governanceMeeting') link(record.data.protocolDocumentId,'protocol');
    if(record.kind==='governanceInstruction') link(record.data.meetingId,'meeting');
    if (record.kind === 'schema') for (const item of bySchema.get(record.id) || []) link(item.id, 'instance');
    if (record.kind === 'organizationAssignment') for (const id of record.data.entityIds as string[]) link(id, 'assignedRoot');
    record.links.sort((a, b) => a.relationship.localeCompare(b.relationship) || idCompare(a, b));
  }
  // A document and the record that uses it both expose the same permitted relationship.
  const forward=[...records.values()].flatMap(record=>record.links.map(link=>({from:record,link})));
  for(const {from,link} of forward) {
    const target=records.get(link.id)!;
    if(from.kind!=='document'&&target.kind!=='document'&&from.kind!=='governanceInstruction'&&from.kind!=='regulatoryCase') continue;
    const relationship=from.kind==='document'?'relatedDocument':`usedBy.${from.kind}`;
    if(target.links.some(item=>item.id===from.id&&item.relationship===relationship)) continue;
    target.links.push({id:from.id,kind:from.kind,title:from.title,relationship,url:recordApiUrl(from.id,options.workspaceId,'record','json',options.membershipId)});
  }
  for(const record of records.values()) record.links.sort((a,b)=>a.relationship.localeCompare(b.relationship)||idCompare(a,b));
  return records;
}

/** An entity subtree includes contained records plus explicit service jobs and their process records. */
export function buildRecordExport(state: WorkspaceState, id: string, options: RecordExportOptions): RecordExport {
  validateRecordId(id);
  const scope = options.scope || 'record';
  if (!['record', 'subtree'].includes(scope)) throw new RecordExportError('Выберите запись или вложенную структуру.');
  const index = createExportRecordIndex(state, options);
  const root = index.get(id);
  if (!root) throw new RecordExportError('Запись не найдена.', 'NOT_FOUND');
  let records = [root];
  if (scope === 'subtree' && root.kind === 'entity') {
    const ids = collectExportEntityIds(state, root.id);
    const serviceWorks = collectServiceWorkIds(state, ids);
    const serviceLedger = collectServiceWorkLedgerIds(state, serviceWorks);
    const byWork = new Map(state.works.filter(work => serviceWorks.has(work.id)).map(work => [work.id, work]));
    records = [...index.values()].filter(record => {
      if (record.kind === 'relation') return ids.has(String(record.data.fromId)) || ids.has(String(record.data.toId));
      if (record.entityId !== null && ids.has(record.entityId)) return true;
      if (record.kind === 'work') return serviceWorks.has(record.id);
      const work = typeof record.data.workId === 'string' ? byWork.get(record.data.workId) : undefined;
      if (!work) return false;
      if (record.kind === 'document' || record.kind === 'workReport') return record.entityId === work.entityId;
      return record.kind === 'ledger' && serviceLedger.has(record.id);
    });
  } else if (scope === 'subtree' && root.kind === 'work') {
    records = [...index.values()].filter(record => record.id === root.id || (record.kind === 'document' || record.kind === 'ledger' || record.kind === 'workReport' || record.kind === 'governanceInstruction' || record.kind === 'regulatoryCase') && record.data.workId === root.id);
  } else if (scope === 'subtree' && root.kind === 'bankStatement') {
    const evidenceIds=new Set(root.links.filter(link=>link.kind==='document'||link.kind==='ledger').map(link=>link.id));
    records=[...index.values()].filter(record=>record.id===root.id||(record.kind==='document'||record.kind==='ledger')&&evidenceIds.has(record.id));
  } else if (scope === 'subtree' && ['workReport','publication','governanceInstruction','governanceMeeting','regulatoryCase','dataReview'].includes(root.kind)) {
    const evidenceIds = new Set(root.links.filter(link => link.kind === 'document').map(link => link.id));
    records = [...index.values()].filter(record => record.id === root.id || record.kind === 'document' && evidenceIds.has(record.id) || record.kind === 'ledger' && record.data.acceptedReportId === root.id);
  }
  if(scope==='subtree') {
    const included=new Set(records.map(record=>record.id));
    const evidenceIds=new Set(records.flatMap(record=>record.links.filter(link=>link.kind==='document').map(link=>link.id)));
    for(const documentId of evidenceIds) if(!included.has(documentId)){const document=index.get(documentId);if(document?.kind==='document')records.push(document);}
  }
  records.sort((a, b) => a.id === root.id ? -1 : b.id === root.id ? 1 : a.kind.localeCompare(b.kind) || idCompare(a, b));
  return { format: 'qala-atlas-records', formatVersion: 1, workspaceId: options.workspaceId, workspaceRevision: state.revision,
    scope, exportedAt: options.exportedAt || new Date().toISOString(), rootId: root.id, root, records, binaryFilesIncluded: false,
    ...(root.classification ? { classification: root.classification } : {}),
  };
}

/** Quoted UTF-8 CSV, with spreadsheet formula neutralisation for user-supplied strings. */
export function csvCell(value: unknown): string {
  let text = value === undefined || value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (typeof value === 'string' && (/^[\s\uFEFF]*[=+\-@]/u.test(text) || /^[\t\r\n]/u.test(text))) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
export function encodeCsv(rows: unknown[][]): string { return '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n'; }

function flattenedFields(input: Record<string, unknown>): Array<[string, unknown]> {
  const rows: Array<[string, unknown]> = [];
  const queue: Array<{ path: string; value: unknown }> = Object.keys(input).sort().map(key => ({ path: '/' + key.replaceAll('~', '~0').replaceAll('/', '~1'), value: input[key] }));
  const seen = new WeakSet<object>();
  for (let index = 0; index < queue.length; index++) {
    const { path, value } = queue[index];
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      if (seen.has(value)) { rows.push([path, '[cyclic value omitted]']); continue; }
      seen.add(value);
      const keys = Object.keys(value).sort();
      if (!keys.length) rows.push([path, '{}']);
      for (const key of keys) queue.push({ path: path + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1'), value: (value as Record<string, unknown>)[key] });
    } else rows.push([path, value]);
  }
  return rows;
}
export function recordExportCsv(payload: RecordExport): string {
  const rows: unknown[][] = [['workspace_id', 'record_id', 'record_kind', 'record_type', 'version', 'entity_id', 'title', 'field_path', 'value']];
  for (const record of payload.records) {
    const identity = [payload.workspaceId, record.id, record.kind, record.typeId, record.version, record.entityId, record.title];
    if (record.classification) rows.push([...identity, '/classification', record.classification.label]);
    for (const [path, value] of flattenedFields(record.data)) rows.push([...identity, path, value]);
  }
  return encodeCsv(rows);
}
