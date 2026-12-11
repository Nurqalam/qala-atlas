import type { Entity, ObjectTypeDefinition, Relation, WorkspaceState } from './contracts';
import type { WorkspaceSession } from './membership-contracts';
import { database } from './repository';
import { ApiError } from './api-error';
import { OPERATIONS_LIMITS } from './operations-query';
import { currentParticipantId } from './work-participants';

/** Deliberately bounded module-record projection, not SQL queue pagination.
 * No financial ledger, originals, auth tokens or unrelated audit is read.
 * A D1 batch gives this narrow graph one data revision; callers additionally
 * bracket it with the accepted exact-membership consistency stamp. */
export async function loadOperationsState(session: WorkspaceSession): Promise<WorkspaceState> {
  const db = database(), workspaceId = session.workspaceId, participant = currentParticipantId(session);
  const selected = ['works', 'workReports', 'documents', 'bankStatements', 'organizationAssignments', 'requests', 'mandates', 'cityIncidents', 'recurringPlans', 'planOccurrences', 'dataReviews'];
  const eventCollections = ['workEvents', 'requestEvents', 'mandateEvents', 'cityIncidentEvents'];
  const receiptCollections = ['inboxReceipts', 'requestReceipts', 'mandateReceipts', 'cityIncidentReceipts'];
  // Document policy needs only the immutable original backlink, not statement
  // amounts or its reconciliation snapshot. Keep those payloads out of memory.
  const operationalPayload = "CASE WHEN collection='bankStatements' THEN json_object('id',id,'entityId',json_extract(payload,'$.entityId'),'sourceDocumentId',json_extract(payload,'$.sourceDocumentId')) ELSE payload END";
  const eventPredicate = `collection IN (${eventCollections.map(() => '?').join(',')}) AND EXISTS (SELECT 1 FROM json_each(json_extract(payload,'$.recipientIds')) WHERE value=?)`;
  const receiptPredicate = `collection IN (${receiptCollections.map(() => '?').join(',')}) AND json_extract(payload,'$.participantId')=?`;
  const selectedPredicate = `collection IN (${selected.map(() => '?').join(',')})`;
  // Refuse the aggregate before transferring any graph/module payload from D1.
  // The accepted before/after stamp discards this attempt if the two batches
  // cross a data revision or authority change.
  const sizes = await db.batch<{ count: number; bytes: number }>([
    db.prepare('SELECT COUNT(*) count,COALESCE(SUM(length(CAST(payload AS BLOB))),0) bytes FROM entities WHERE workspace_id=?').bind(workspaceId),
    db.prepare('SELECT COUNT(*) count,COALESCE(SUM(length(CAST(payload AS BLOB))),0) bytes FROM relations WHERE workspace_id=?').bind(workspaceId),
    db.prepare('SELECT COUNT(*) count,COALESCE(SUM(length(CAST(payload AS BLOB))),0) bytes FROM object_types WHERE workspace_id=?').bind(workspaceId),
    db.prepare(`SELECT COUNT(*) count,COALESCE(SUM(length(CAST(${operationalPayload} AS BLOB))),0) bytes FROM module_records WHERE workspace_id=? AND (${selectedPredicate} OR (${eventPredicate}) OR (${receiptPredicate}))`).bind(workspaceId, ...selected, ...eventCollections, participant, ...receiptCollections, participant),
  ]);
  const size = sizes.map(result => result.results[0]);
  if (size[0].count > OPERATIONS_LIMITS.entities || size[1].count > OPERATIONS_LIMITS.records || size[2].count > 1000 || size[3].count > OPERATIONS_LIMITS.records || size.reduce((sum, row) => sum + Number(row.bytes), 0) > OPERATIONS_LIMITS.graphBytes) throw new ApiError(422, 'OPERATIONS_READ_LIMIT', 'Рабочая проекция превышает предел 25000 объектов / 50000 модульных записей / 64 МБ. Нужен серверный индекс; неполная очередь не выдаётся.');
  const results = await db.batch<{ name?: string; revision?: number; payload?: string; collection?: string }>([
    db.prepare('SELECT name,revision FROM workspaces WHERE id=? AND initialized=1').bind(workspaceId),
    db.prepare('SELECT payload FROM entities WHERE workspace_id=? ORDER BY id LIMIT ?').bind(workspaceId, OPERATIONS_LIMITS.entities + 1),
    db.prepare('SELECT payload FROM relations WHERE workspace_id=? ORDER BY id LIMIT ?').bind(workspaceId, OPERATIONS_LIMITS.records + 1),
    db.prepare('SELECT payload FROM object_types WHERE workspace_id=? ORDER BY id LIMIT 1001').bind(workspaceId),
    db.prepare(`SELECT collection,${operationalPayload} payload FROM module_records WHERE workspace_id=? AND ${selectedPredicate} ORDER BY collection,id LIMIT ?`).bind(workspaceId, ...selected, OPERATIONS_LIMITS.records + 1),
    db.prepare(`SELECT collection,payload FROM module_records WHERE workspace_id=? AND ${eventPredicate} ORDER BY collection,id LIMIT ?`).bind(workspaceId, ...eventCollections, participant, OPERATIONS_LIMITS.records + 1),
    db.prepare(`SELECT collection,payload FROM module_records WHERE workspace_id=? AND ${receiptPredicate} ORDER BY collection,id LIMIT ?`).bind(workspaceId, ...receiptCollections, participant, OPERATIONS_LIMITS.records + 1),
  ]);
  const header = results[0].results[0];
  if (!header) throw new ApiError(404, 'WORKSPACE', 'Рабочее пространство недоступно.');
  if (results[1].results.length > OPERATIONS_LIMITS.entities || results[2].results.length > OPERATIONS_LIMITS.records || results[3].results.length > 1000 || results.slice(4).reduce((sum, item) => sum + item.results.length, 0) > OPERATIONS_LIMITS.records) throw new ApiError(422, 'OPERATIONS_READ_LIMIT', 'Рабочая проекция превышает предел 25000 объектов / 50000 модульных записей. Нужен серверный индекс; неполная очередь не выдаётся.');
  let bytes = 0;
  for (const result of results.slice(1)) for (const row of result.results) {
    bytes += new TextEncoder().encode(row.payload || '').byteLength;
    if (bytes > OPERATIONS_LIMITS.graphBytes) throw new ApiError(422, 'OPERATIONS_READ_LIMIT', 'Рабочая проекция превышает 64 МБ. Неполная очередь не выдаётся.');
  }
  const state: WorkspaceState = { schemaVersion: 1, mode: 'demo', name: String(header.name), revision: Number(header.revision), entities: results[1].results.map(row => JSON.parse(row.payload!) as Entity), relations: results[2].results.map(row => JSON.parse(row.payload!) as Relation), types: results[3].results.map(row => JSON.parse(row.payload!) as ObjectTypeDefinition), works: [], documents: [], tariffs: [], ledger: [], audit: [] };
  for (const result of results.slice(4)) for (const row of result.results) {
    const collection = row.collection as 'works';
    ((state[collection] ||= []) as unknown[]).push(JSON.parse(row.payload!));
  }
  return state;
}
