import { cityDownload, cityRequest, CityClientError, type CityClientOptions } from './city-client.ts';

/** Reuse the common observed transport: global denial still reaches the context owner. */
export const requestOperations = <T>(options: CityClientOptions, path: string, init?: RequestInit) => cityRequest<T>(options, path, init);
export const downloadOperations = cityDownload;
export { CityClientError as OperationsClientError };
export interface OperationsPending { path: string; body: string }
/** The first dispatch owns the exact key, payload and expected revision until a known result. */
export function operationsPending(path: string, payload: Record<string, unknown>, previous: OperationsPending | null): OperationsPending {
  return previous || { path, body: JSON.stringify({ ...payload, commandId: crypto.randomUUID() }) };
}
export async function sendOperationsPending<T>(client: CityClientOptions, pending: OperationsPending, signal?: AbortSignal): Promise<T | null> {
  return requestOperations<T>(client, pending.path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: pending.body, signal });
}
