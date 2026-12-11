import type { WorkspaceResponse } from './contracts.ts';
import { cityRequest, CityClientError, type CityClientOptions } from './city-client.ts';

export interface DocumentRevisionPending {
  readonly revisionOf: string;
  readonly expectedHeadId: string;
  readonly expectedVersion: number;
  readonly clientSubmissionId: string;
  readonly reason: string;
  readonly file: File;
}
export type DocumentRevisionResponse = WorkspaceResponse & { documentId: string; replayed?: boolean };

/** A form instance owns its generation; returning A→B→A never revives a prior callback. */
export function createDocumentRevisionGuard() {
  let epoch = 0, mounted = false;
  return {
    mount() { mounted = true; },
    invalidate() { mounted = false; epoch++; },
    next() { return ++epoch; },
    current(token?: number) { return mounted && (token === undefined || token === epoch); },
  };
}

/** A retry keeps the original bytes, reason, key and expected head, even if the form has changed. */
export function documentRevisionPending(input: Omit<DocumentRevisionPending, 'clientSubmissionId'>, previous: DocumentRevisionPending | null): DocumentRevisionPending {
  if (previous) return previous;
  if (!input.file.size) throw new Error('Выберите непустой файл.');
  if (input.file.size > 15 * 1024 * 1024) throw new Error('Максимальный размер файла — 15 МБ.');
  if (input.reason.trim().length < 3 || input.reason.trim().length > 1000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(input.reason)) throw new Error('Укажите понятное основание изменения: от 3 до 1000 знаков.');
  return Object.freeze({ ...input, reason: input.reason.trim(), clientSubmissionId: crypto.randomUUID() });
}

export async function sendDocumentRevision(client: CityClientOptions, pending: DocumentRevisionPending): Promise<DocumentRevisionResponse | null> {
  const body = new FormData();
  body.set('file', pending.file);
  for (const name of ['revisionOf', 'expectedHeadId', 'clientSubmissionId', 'reason'] as const) body.set(name, pending[name]);
  body.set('expectedVersion', String(pending.expectedVersion));
  const result = await cityRequest<DocumentRevisionResponse>(client, '/api/documents', { method: 'POST', body });
  if (!result) return null;
  if (!result.documentId || !result.state?.documents?.some(document => document.id === result.documentId)) throw new Error('Не удалось подтвердить сохранённую редакцию. Уточните исход той же команды.');
  return result;
}

/** Network errors, invalid/missing success bodies, 408 and 5xx cannot prove no commit occurred. */
export function documentRevisionOutcomeUnknown(error: unknown): boolean {
  return !(error instanceof CityClientError) || error.outcomeUnknown;
}
