import type { WorkspaceState } from './contracts.ts';
import type { WorkspaceMembership, WorkspaceSession } from './membership-contracts.ts';
import type { MandateMutation } from './mandate-contracts.ts';
import { membership, type SqlDatabase } from './membership-store.ts';
import { ApiError } from './api-error.ts';

/** Only the owner needs other participants' fresh grants for the technical-access explanation. */
export async function loadMandateProjectionMemberships(db: SqlDatabase, state: WorkspaceState, session: WorkspaceSession, now = new Date().toISOString()): Promise<WorkspaceMembership[] | undefined> {
  if (!session.isOwner || !state.mandates?.length) return undefined;
  const subjects = state.mandates.filter(item => item.subjectPrincipalId && item.subjectPrincipalId !== session.ownerId).map(item => ({ id: item.subjectId, principalId: item.subjectPrincipalId }));
  if (!subjects.length) return [];
  const rows = await db.prepare("SELECT m.* FROM workspace_members m WHERE m.workspace_id=? AND EXISTS (SELECT 1 FROM json_each(?) subject WHERE json_extract(subject.value,'$.id')=m.id AND json_extract(subject.value,'$.principalId')=m.principal_id) AND m.revoked_at IS NULL AND m.valid_from<=? AND (m.valid_to IS NULL OR m.valid_to>?)").bind(session.workspaceId, JSON.stringify(subjects), now, now).all<Record<string, unknown>>();
  return rows.results.map(membership);
}

/** Metadata alone cannot establish that an attached original actually exists in R2. */
export async function assertMandateOriginals(state: WorkspaceState, mutation: MandateMutation, bucket: { head(key: string): Promise<unknown> } | undefined): Promise<void> {
  if (mutation.action === 'mandate.inbox.read') return;
  // A missing original is itself a valid reason to return materials for correction.
  if (mutation.action === 'mandate.review' && mutation.decision === 'returned') return;
  const record = 'id' in mutation ? state.mandates?.find(item => item.id === mutation.id) : undefined;
  const ids = mutation.action === 'mandate.terminate' ? mutation.documentIds
    : mutation.action === 'mandate.create' || mutation.action === 'mandate.update' ? mutation.input.documentIds : record?.documentIds || [];
  if (!ids.length) return;
  if (!bucket) throw new ApiError(503, 'STORAGE_UNAVAILABLE', 'Хранилище оригиналов временно недоступно. Материалы не сохранены.');
  for (const id of ids) {
    const document = state.documents.find(item => item.id === id);
    if (!document || document.demo || !document.fileKey || !await bucket.head(document.fileKey)) throw new ApiError(422, 'MANDATE_ORIGINAL_MISSING', 'Оригинал приложения отсутствует в хранилище. Выберите существующий файл в документах.');
  }
}
