import type { DocumentRecord, WorkspaceState } from './contracts.ts';
import type { DocumentBacklink, MediaRecordReference } from './media-contracts.ts';
import { isHouseEntity } from './house-scope.ts';
import { dataReviewSectionLabels } from './data-review-contracts.ts';

/** Pass an authorized projection. This registry does not confer access to any record. */
export function mediaRecordReferences(state: WorkspaceState, extras: readonly MediaRecordReference[] = []): MediaRecordReference[] {
  const works = new Map(state.works.map(work => [work.id, work]));
  const refs: MediaRecordReference[] = [
    ...state.entities.map(entity => ({ id: entity.id, entityId: entity.id, kind: 'entity' as const, title: entity.name })),
    ...state.ledger.map(entry => ({ id: entry.id, entityId: entry.entityId, kind: 'ledger' as const, title: entry.title })),
    ...state.works.map(work => ({ id: work.id, entityId: work.entityId, kind: 'work' as const, title: work.title })),
    ...(state.workReports || []).map(report => ({ id: report.id, entityId: report.entityId, kind: 'report' as const, title: 'Отчёт · ' + (works.get(report.workId)?.title || report.id) })),
    ...(state.publications || []).map(publication => ({ id: publication.id, entityId: publication.entityId, kind: 'publication' as const, title: publication.title })),
    ...(state.governanceInstructions || []).map(item => ({ id: item.id, entityId: item.entityId, kind: 'directive' as const, title: item.title })),
    ...(state.governanceMeetings || []).map(item => ({ id: item.id, entityId: item.entityId, kind: 'meeting' as const, title: item.title })),
    ...(state.regulatoryCases || []).map(item => ({ id: item.id, entityId: item.entityId, kind: 'regulatory' as const, title: item.title })),
    ...(state.dataReviews || []).map(item => ({ id: item.id, entityId: item.entityId, kind: 'dataReview' as const, title: `Проверка данных · ${dataReviewSectionLabels[item.section]} · ${item.checkedOn}` })),
    ...(state.bankStatements || []).map(item => ({ id: item.id, entityId: item.entityId, kind: 'bankStatement' as const, title: `Банковская сверка · ${item.accountLabel} · ${item.periodFrom} — ${item.periodTo}` })),
    ...(state.requests || []).map(item => ({ id: item.id, entityId: item.entityId, kind: 'request' as const, title: item.title })),
    ...(state.mandates || []).map(item => ({ id: item.id, entityId: item.houseIds[0], kind: 'mandate' as const, title: 'Основание полномочий' })),
    ...extras,
  ];
  return [...new Map(refs.map(reference => [reference.id, reference])).values()];
}

export interface DocumentAssociationIndex {
  readonly references: readonly MediaRecordReference[];
  backlinks(documentId: string): DocumentBacklink[];
  documents(recordId: string, descendants?: boolean): DocumentRecord[];
}

/**
 * Build once for one immutable, already-authorized workspace projection.
 * The index has no global cache: changing a workspace or access projection must
 * create a new index. Hidden records cannot be restored by a document link.
 */
export function createDocumentAssociationIndex(state: WorkspaceState, extras: readonly MediaRecordReference[] = []): DocumentAssociationIndex {
  const references = mediaRecordReferences(state, extras);
  const refs = new Map(references.map(reference => [reference.id, reference]));
  const entities = new Map(state.entities.map(entity => [entity.id, entity]));
  const works = new Map(state.works.map(work => [work.id, work]));
  const documents = new Map(state.documents.map(document => [document.id, document]));
  const links = new Map<string, DocumentBacklink[]>();
  const linkKeys = new Map<string, Set<string>>();
  const documentIdsByRecord = new Map<string, Set<string>>();
  const documentIdsByEntity = new Map<string, Set<string>>();
  const children = new Map<string, string[]>();
  const houseByEntity = new Map<string, string | null>();

  for (const entity of state.entities) if (entity.parentId) {
    const siblings = children.get(entity.parentId) || [];
    siblings.push(entity.id); children.set(entity.parentId, siblings);
  }
  function houseScope(entityId: string): string | null {
    if (houseByEntity.has(entityId)) return houseByEntity.get(entityId)!;
    let current = entities.get(entityId);
    const path = new Set<string>();
    let house: string | null = null;
    while (current && !path.has(current.id)) {
      if (isHouseEntity(current)) { house = current.id; break; }
      if (houseByEntity.has(current.id)) { house = houseByEntity.get(current.id)!; break; }
      path.add(current.id); current = current.parentId ? entities.get(current.parentId) : undefined;
    }
    houseByEntity.set(entityId, house);
    for (const id of path) houseByEntity.set(id, house);
    return house;
  }
  function withinScope(childId: string, rootId: string): boolean {
    const seen = new Set<string>();
    let current = entities.get(childId);
    while (current && !seen.has(current.id)) {
      if (current.id === rootId) return true;
      if (isHouseEntity(current)) return false;
      seen.add(current.id); current = current.parentId ? entities.get(current.parentId) : undefined;
    }
    return false;
  }
  function workReferenceAllowed(targetId: string, referenceId: string): boolean {
    const targetHouse = houseScope(targetId), referenceHouse = houseScope(referenceId);
    return targetHouse || referenceHouse ? targetHouse !== null && targetHouse === referenceHouse : withinScope(referenceId, targetId);
  }
  function associate(map: Map<string, Set<string>>, key: string, documentId: string) {
    const values = map.get(key) || new Set<string>();
    values.add(documentId); map.set(key, values);
  }
  function add(documentId: string | null | undefined, recordId: string | null | undefined, relationship: string) {
    if (!documentId || !documents.has(documentId) || !recordId) return;
    const reference = refs.get(recordId); if (!reference) return;
    const keys = linkKeys.get(documentId) || new Set<string>();
    const key = JSON.stringify([recordId, relationship]);
    if (keys.has(key)) return;
    keys.add(key); linkKeys.set(documentId, keys);
    // A mandate spans several houses, so its navigation anchor cannot assign all
    // of its evidence to the first house. Keep the direct record link while
    // indexing each file under its own canonical object, including historical
    // evidence and explicit document.links associations.
    const entityId = reference.kind === 'mandate' ? documents.get(documentId)!.entityId : reference.entityId;
    const related = links.get(documentId) || [];
    related.push({ ...reference, entityId, relationship }); links.set(documentId, related);
    associate(documentIdsByRecord, recordId, documentId);
    associate(documentIdsByEntity, entityId, documentId);
  }

  for (const document of state.documents) {
    add(document.id, document.entityId, 'Объект документа');
    const work = document.workId ? works.get(document.workId) : undefined;
    if (work && workReferenceAllowed(work.entityId, document.entityId)) add(document.id, work.id, 'Приложение к работе');
    for (const id of document.linkedRecordIds || []) add(document.id, id, 'Связанный материал');
  }
  for (const record of state.entities) {
    if (!['hop_service_report','hop_maintenance_plan'].includes(record.typeId) || !record.parentId) continue;
    const filename=record.data.documentRefs;
    if (typeof filename!=='string' || !/^[^/\\;\r\n]+\.pdf$/iu.test(filename)) continue;
    const matches=state.documents.filter(document=>document.entityId===record.parentId && document.filename===filename && !!document.fileKey);
    if (matches.length===1) add(matches[0].id,record.id,'Основание в карточке обслуживания');
  }
  for (const work of state.works) add(work.acceptanceDocumentId, work.id, 'Основание приёмки');
  for (const report of state.workReports || []) {
    for (const id of report.documentIds) { add(id, report.id, 'Подтверждение в отчёте'); add(id, report.workId, 'Материал отчёта работы'); }
    for (const round of report.rounds) {
      for (const id of round.snapshot.documentIds) { add(id, report.id, `Подача № ${round.number}`); add(id, report.workId, 'Материал отчёта работы'); }
      add(round.acceptanceDocumentId, report.id, `Приёмка подачи № ${round.number}`);
      add(round.acceptanceDocumentId, report.workId, 'Основание проверки отчёта');
    }
  }
  for (const publication of state.publications || []) {
    add(publication.coverDocumentId, publication.id, 'Обложка публикации');
    for (const id of publication.documentIds) add(id, publication.id, 'Материал публикации');
  }
  // Optional legacy evidence fields are still readable; new records use documentIds.
  const governance = state as WorkspaceState & {
    governanceInstructions?: Array<{ id: string; basisDocumentIds?: string[]; documentIds?: string[]; responses?: Array<{ documentIds?: string[] }> }>;
    governanceMeetings?: Array<{ id: string; documentIds?: string[]; noticeDocumentIds?: string[]; protocolDocumentId?: string | null }>;
  };
  for (const item of governance.governanceInstructions || []) {
    for (const id of [...item.basisDocumentIds || [], ...item.documentIds || []]) add(id, item.id, 'Основание поручения');
    for (const response of item.responses || []) for (const id of response.documentIds || []) add(id, item.id, 'Ответ на поручение');
  }
  for (const item of governance.governanceMeetings || []) {
    for (const id of [...item.documentIds || [], ...item.noticeDocumentIds || []]) add(id, item.id, 'Материал собрания');
    add(item.protocolDocumentId, item.id, 'Протокол собрания');
  }
  for (const item of state.regulatoryCases || []) {
    for (const id of item.documentIds) add(id, item.id, 'Материал обязательства');
    for (const id of item.deliveryDocumentIds) add(id, item.id, 'Подтверждение предоставления');
    for (const event of item.events) for (const id of event.documentIds) add(id, item.id, 'История обязательства');
  }

  for (const item of state.dataReviews || []) for (const id of item.documentIds) add(id, item.id, 'Основание проверки данных');
  for (const request of state.requests || []) for (const entry of request.history) {
    if (entry.kind === 'responded') for (const id of entry.documentIds || []) add(id, request.id, 'Документ ответа на обращение');
  }
  for (const mandate of state.mandates || []) {
    for (const id of mandate.documentIds) add(id, mandate.id, 'Материалы полномочий');
    for (const id of mandate.termination?.documentIds || []) add(id, mandate.id, 'Основание прекращения полномочий');
    for (const entry of mandate.history) {
      for (const id of [...entry.snapshot?.documentIds || [], ...entry.documentIds || []]) add(id, mandate.id, 'История материалов полномочий');
    }
  }
  for (const statement of state.bankStatements || []) {
    const source=documents.get(statement.sourceDocumentId);
    if(source?.bankStatementId===statement.id&&source.entityId===statement.entityId) add(source.id,statement.id,'Оригинал банковской выписки');
  }

  const scopedDocumentIds = new Map<string, Set<string>>();
  function documentsForScope(recordId: string): Set<string> {
    const cached = scopedDocumentIds.get(recordId); if (cached) return cached;
    const ids = new Set(documentIdsByRecord.get(recordId));
    const queue = entities.has(recordId) ? [recordId] : [], seen = new Set<string>();
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const id = queue[cursor]; if (seen.has(id)) continue;
      seen.add(id);
      for (const documentId of documentIdsByEntity.get(id) || []) ids.add(documentId);
      for (const childId of children.get(id) || []) {
        const child = entities.get(childId);
        if (child && !isHouseEntity(child) && !seen.has(childId)) queue.push(childId);
      }
    }
    scopedDocumentIds.set(recordId, ids); return ids;
  }
  return {
    references,
    backlinks: documentId => (links.get(documentId) || []).map(link => ({ ...link })),
    documents: (recordId, descendants = false) => {
      const ids = descendants ? documentsForScope(recordId) : documentIdsByRecord.get(recordId);
      return ids ? state.documents.filter(document => ids.has(document.id)) : [];
    },
  };
}

export function documentBacklinks(state: WorkspaceState, documentId: string, extras: readonly MediaRecordReference[] = []): DocumentBacklink[] {
  return createDocumentAssociationIndex(state, extras).backlinks(documentId);
}
export function documentsForRecord(state: WorkspaceState, recordId: string, descendants = false, extras: readonly MediaRecordReference[] = []): DocumentRecord[] {
  return createDocumentAssociationIndex(state, extras).documents(recordId, descendants);
}
