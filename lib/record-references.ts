/** Registered fields that hold another workspace record's identifier, rather than free text. */
export const RECORD_REFERENCE_FIELDS: ReadonlySet<string> = new Set([
  'parentId', 'entityId', 'meterId', 'workId', 'contractorId', 'providerId',
  'defectId', 'estimateId', 'contractId', 'acceptanceDocumentId', 'commitmentId',
  'createdByOrganizationId', 'organizationId', 'fromId', 'toId',
  'providerOrganizationId', 'serviceId', 'equipmentId',
  'linkedServiceId', 'linkedWorkId', 'linkedDocumentId',
  'sourceDocumentId', 'bankStatementId', 'ledgerEntryId', 'statementId',
  'acceptedReportId', 'workReportId', 'coverDocumentId', 'meetingId', 'protocolDocumentId', 'instructionId', 'responsibleOrganizationId',
]);

/** Call only with identifiers from the already authorized projection, including minimal organization references. */
export function sanitizeRecordReferences<Value>(data: Record<string, Value>, knownIds: ReadonlySet<string>): Record<string, Value | null> {
  return Object.fromEntries(Object.entries(data).map(([key, value]) => [key,
    RECORD_REFERENCE_FIELDS.has(key) && typeof value === 'string' && !knownIds.has(value) ? null : value,
  ]));
}
