// Structural references of known persisted modules. This does not run business
// transitions or current access policy: archived revoked memberships and past
// source states remain valid history with their original identities.
import { createHash } from 'node:crypto';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const key = (...parts) => JSON.stringify(parts);
const fail = label => { throw new Error(`${label}: обязательная связь или область личной записи не согласована.`); };
function stableId(value, label) { if (typeof value !== 'string' || !value || Buffer.byteLength(value) > 256 || /[\u0000-\u001f\u007f]/u.test(value)) fail(label); return value; }
function list(value, label, optional = false) { if (optional && value === undefined) return []; if (!Array.isArray(value)) fail(label); return value; }

export function validateModuleLinks({ tables, payloads, entities }) {
  const records = new Map(), scopes = new Map();
  for (const row of tables.module_records) records.set(key(row.workspace_id, row.collection, row.id), payloads.get(key(row.workspace_id, 'module_records', row.collection, row.id)));
  for (const workspace of tables.workspaces) scopes.set(workspace.id, new Set([digest([workspace.id, workspace.owner_id, 'owner'])]));
  for (const member of tables.workspace_members) scopes.get(member.workspace_id)?.add(digest([member.workspace_id, member.principal_id, member.id]));
  const entity = (ws, id, label, optional = false) => { if (optional && (id === undefined || id === null)) return; stableId(id, label); if (!entities.has(key(ws, id))) fail(label); };
  const ref = (ws, collection, id, label, optional = false) => { if (optional && (id === undefined || id === null)) return undefined; stableId(id, label); const target = records.get(key(ws, collection, id)); if (!target) fail(label); return target; };
  const documents = (ws, ids, label, optional = false) => { for (const id of list(ids, label, optional)) ref(ws, 'documents', id, label); };
  const planInput = (ws, input, label) => { if (!input || typeof input !== 'object' || Array.isArray(input)) fail(label); for (const name of ['organizationId', 'entityId', 'templateId']) entity(ws, input[name], label + '.' + name); };
  const briefSourceTypes = new Set(['request', 'work', 'incident', 'calendar', 'mandate', 'data-review', 'access']);

  for (const row of tables.module_records) {
    const ws = row.workspace_id, p = records.get(key(ws, row.collection, row.id)), label = `module_records/${row.collection}/${row.id}`;
    if (['operationsViews', 'operationsBriefs', 'operationsCommands'].includes(row.collection)) {
      if (!scopes.get(ws)?.has(row.entity_id)) fail(label + '.scope');
      if (row.collection !== 'operationsCommands' && p.scopeKey !== row.entity_id) fail(label + '.scopeKey');
      if (row.collection === 'operationsCommands' && p.result?.id !== null) {
        const target = tables.module_records.find(r => r.workspace_id === ws && r.entity_id === row.entity_id && ['operationsViews', 'operationsBriefs'].includes(r.collection) && r.id === p.result?.id);
        if (!target) fail(label + '.result.id');
      }
      if (row.collection === 'operationsBriefs') {
        // A fixed brief is a historical snapshot. Its source may have vanished
        // from current records; access is rechecked by ordinary brief projection.
        // Archive structural validation must not turn that into data loss.
        for (const houseId of list(p.houseIds, label + '.houseIds')) stableId(houseId, label + '.houseIds');
        for (const source of list(p.rows, label + '.rows')) {
          if (!source || typeof source !== 'object') fail(label + '.rows');
          if (!briefSourceTypes.has(source.type)) fail(label + '.source.type'); stableId(source.sourceId, label + '.sourceId');
          for (const houseId of list(source.houseIds, label + '.rows.houseIds')) stableId(houseId, label + '.rows.houseIds');
          for (const reference of list(source.references, label + '.references', true)) {
            if (!['entity', 'workReport'].includes(reference?.type)) fail(label + '.reference.type'); stableId(reference.sourceId, label + '.reference');
          }
        }
      }
    } else if (row.collection === 'works') {
      entity(ws, p.entityId, label + '.entityId');
      for (const name of ['contractorId', 'serviceId', 'defectId', 'estimateId', 'contractId']) entity(ws, p[name], label + '.' + name, true);
      ref(ws, 'documents', p.acceptanceDocumentId, label + '.acceptanceDocumentId', true);
      ref(ws, 'workReports', p.acceptedReportId, label + '.acceptedReportId', true);
      if (p.recurrence !== undefined) ref(ws, 'recurringPlans', p.recurrence?.planId, label + '.recurrence.planId');
    } else if (row.collection === 'workReports') {
      const work = ref(ws, 'works', p.workId, label + '.workId');
      entity(ws, p.serviceId, label + '.serviceId'); if (p.entityId !== work.entityId) fail(label + '.entityId');
      documents(ws, p.documentIds, label + '.documentIds');
      for (const round of list(p.rounds, label + '.rounds')) { documents(ws, round?.snapshot?.documentIds, label + '.round.snapshot.documentIds'); ref(ws, 'documents', round?.acceptanceDocumentId, label + '.round.acceptanceDocumentId', true); }
    } else if (row.collection === 'workEvents') {
      const work = ref(ws, 'works', p.workId, label + '.workId'); if (p.entityId !== work.entityId) fail(label + '.entityId');
    } else if (row.collection === 'documents') {
      ref(ws, 'works', p.workId, label + '.workId', true);
      for (const id of list(p.linkedRecordIds, label + '.linkedRecordIds', true)) {
        stableId(id, label + '.linkedRecordIds'); if (!entities.has(key(ws, id)) && !tables.module_records.some(r => r.workspace_id === ws && r.id === id)) fail(label + '.linkedRecordIds');
      }
    } else if (row.collection === 'recurringPlans') {
      planInput(ws, p, label);
      for (const entry of list(p.history, label + '.history')) planInput(ws, entry?.input, label + '.history.input');
    } else if (row.collection === 'planOccurrences') {
      const plan = ref(ws, 'recurringPlans', p.planId, label + '.planId'), work = ref(ws, 'works', p.workId, label + '.workId');
      planInput(ws, p.snapshot, label + '.snapshot');
      if (p.entityId !== plan.entityId || p.entityId !== work.entityId || work.recurrence?.planId !== p.planId || work.recurrence?.date !== p.date || work.recurrence?.planVersion !== p.planVersion) fail(label + '.work/plan');
    } else if (row.collection === 'requests') {
      entity(ws, p.entityId, label + '.entityId');
      for (const entry of list(p.history, label + '.history')) documents(ws, entry?.documentIds, label + '.history.documentIds', true);
      entity(ws, p.assigneeOrganizationId, label + '.assigneeOrganizationId', true);
    } else if (row.collection === 'requestEvents') {
      const request = ref(ws, 'requests', p.requestId, label + '.requestId'); if (p.entityId !== request.entityId) fail(label + '.entityId');
    } else if (row.collection === 'cityIncidents') {
      for (const id of list(p.affectedEntityIds, label + '.affectedEntityIds')) entity(ws, id, label + '.affectedEntityIds');
      documents(ws, p.documentIds, label + '.documentIds'); ref(ws, 'requests', p.sourceRequestId, label + '.sourceRequestId', true);
      for (const linked of list(p.works, label + '.works')) { ref(ws, 'works', linked?.workId, label + '.works.workId'); entity(ws, linked?.templateId, label + '.works.templateId'); }
      for (const closure of list(p.closures, label + '.closures')) { documents(ws, closure?.documentIds, label + '.closure.documentIds'); for (const work of list(closure?.works, label + '.closure.works')) { ref(ws, 'works', work?.workId, label + '.closure.workId'); ref(ws, 'workReports', work?.reportId, label + '.closure.reportId', true); } }
    } else if (['cityIncidentCommands', 'cityIncidentEvents'].includes(row.collection)) {
      ref(ws, 'cityIncidents', p.incidentId, label + '.incidentId'); if (row.collection === 'cityIncidentCommands') ref(ws, 'works', p.workId, label + '.workId', true);
    } else if (row.collection === 'mandates') {
      documents(ws, p.documentIds, label + '.documentIds'); for (const id of list(p.houseIds, label + '.houseIds')) entity(ws, id, label + '.houseIds');
      if (p.termination !== null) documents(ws, p.termination?.documentIds, label + '.termination.documentIds');
    } else if (row.collection === 'mandateEvents') ref(ws, 'mandates', p.mandateId, label + '.mandateId');
    else if (row.collection === 'readings') entity(ws, p.meterId, label + '.meterId');
    else if (row.collection === 'ledger') { ref(ws, 'works', p.workId, label + '.workId', true); ref(ws, 'workReports', p.acceptedReportId, label + '.acceptedReportId', true); ref(ws, 'ledger', p.commitmentId, label + '.commitmentId', true); }
  }
}
