import type { DocumentRecord, Entity, FieldValue, WorkspaceState } from './contracts.ts';
import type { DocumentAssociationIndex } from './document-links.ts';
import { getHousePassportDescendants, getHousePassportNode, getHousePassportRecords } from './house-passport-navigation.ts';

const SERVICE_TYPES = new Set(['hop_service_plan', 'hop_business_service']);
const PRIVATE_STORAGE_FIELDS = new Set(['geo_synthetic_geometry', 'caseRecordIds', 'caseKey', 'syntheticFixtureKey', 'syntheticCreatedAt', 'accountAllocations']);
const REFERENCE_FIELDS = new Set([
  'acceptanceEvidence', 'appliesTo', 'assetReference', 'assetScope', 'calculationReference', 'contractReference', 'documentRefs', 'downstream',
  'existingTariffReference', 'frequency', 'liftReference', 'mainMeterRef', 'meterReference', 'meterRefs', 'paymentRefs', 'priceBasis', 'remedialPlan', 'repairRefs',
  'reportSummary', 'result', 'serviceContract', 'subject', 'tariffEstimateReference', 'tariffReference', 'upstream', 'workReference', 'workReferences',
]);
const STORAGE_CODE = /^(?:(?:doc[-_]|work-|report-|tariff-|meeting-|reading-|ledger-)[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|CS\d{2}(?:-[A-Z0-9]+){2,}|R10-(?:NET|RATES|FUNDS)-[A-Z0-9-]+|SVC-H[1-4](?:-[A-Z0-9]+)+)$/iu;
const REFERENCE_TOKEN = /[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*/gu;

/** Non-owner projections redact file keys and preserve the actual uploaded size. */
export function hasPassportDocumentOriginal(document: DocumentRecord) {
  return !document.demo && (!!document.fileKey || document.size > 0);
}

export function showPassportEvidenceField(key: string, value: FieldValue | undefined, hasDirectOriginal: boolean) {
  if (PRIVATE_STORAGE_FIELDS.has(key) || /^unitSnapshot\d+$/u.test(key)) return false;
  const blank = value == null || (typeof value === 'string' && !value.trim());
  return !(blank && hasDirectOriginal && (key === 'documentRefs' || key === 'evidenceDate'));
}

/** Resolve only names already visible in the authorized response. */
export function housePassportReferenceLabels(state: WorkspaceState): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  const filenames = new Map<string, string | null>();
  for (const record of state.entities) names.set(record.id, record.name);
  for (const work of state.works) names.set(work.id, work.title);
  for (const tariff of state.tariffs) names.set(tariff.id, tariff.service);
  for (const report of state.workReports || []) {
    const work = names.get(report.workId);
    names.set(report.id, work ? 'Отчёт о выполнении: ' + work : 'Отчёт о выполнении');
  }
  for (const document of state.documents) {
    names.set(document.id, document.title);
    if (document.filename) filenames.set(document.filename, filenames.has(document.filename) ? null : document.title);
  }
  for (const [filename, title] of filenames) if (title && !names.has(filename)) names.set(filename, title);
  return names;
}

/** Human-written clauses and business identifiers remain visible. Only reference fields are formatted. */
export function passportReferenceText(key: string, text: string, labels: ReadonlyMap<string, string>) {
  if (!REFERENCE_FIELDS.has(key)) return text;
  let readable = text;
  if (text.trimStart().startsWith('[')) {
    try {
      const value: unknown = JSON.parse(text);
      if (Array.isArray(value)) readable = value.every(item => typeof item === 'string') ? value.join('; ') : 'Структурированная ссылка';
    } catch { /* Ordinary prose starting with a bracket stays readable. */ }
  }
  return readable.replace(REFERENCE_TOKEN, token => {
    const name = labels.get(token);
    return name && name !== token ? name : STORAGE_CODE.test(token) ? 'ссылка на запись' : token;
  });
}

/** A service report needs a shared original and a destination in this house's report section. */
export function linkedHouseServiceReports(state: WorkspaceState, houseId: string, service: Entity, index: DocumentAssociationIndex): Entity[] {
  const section = getHousePassportNode('services.reports');
  if (!section || !SERVICE_TYPES.has(service.typeId)) return [];
  const scopedIds = new Set(getHousePassportDescendants(state, houseId).map(record => record.id));
  if (!scopedIds.has(service.id)) return [];
  const related = new Set<string>();
  for (const document of index.documents(service.id)) {
    if (!scopedIds.has(document.entityId) || !hasPassportDocumentOriginal(document)) continue;
    for (const link of index.backlinks(document.id)) if (link.kind === 'entity') related.add(link.id);
  }
  return getHousePassportRecords(section, state, houseId).filter(report => related.has(report.id));
}

/** An act belongs to an accepted work only when the projected records agree about the scope. */
export function housePassportAcceptanceEvidence(state: WorkspaceState, scopedIds: ReadonlySet<string>) {
  const acceptedReports = new Map((state.workReports || []).filter(report => report.status === 'accepted').map(report => [report.workId, report]));
  const documents = new Map(state.documents.map(document => [document.id, document]));
  return state.works.flatMap(work => {
    if (!scopedIds.has(work.entityId) || work.status !== 'completed') return [];
    const candidate = acceptedReports.get(work.id);
    const report = candidate && candidate.entityId === work.entityId && candidate.serviceId === work.serviceId &&
      (!work.acceptedReportId || candidate.id === work.acceptedReportId) ? candidate : null;
    const round = report?.rounds.at(-1);
    const documentId = work.acceptanceDocumentId || (round?.decision === 'accept' ? round.acceptanceDocumentId : null);
    const candidateAct = documentId ? documents.get(documentId) : undefined;
    const act = candidateAct && candidateAct.entityId === work.entityId && candidateAct.workId === work.id && hasPassportDocumentOriginal(candidateAct) ? candidateAct : null;
    return report || act ? [{ work, report, act }] : [];
  });
}
