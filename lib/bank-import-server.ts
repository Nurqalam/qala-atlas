import { ApiError } from './api-error.ts';
import { BANK_CSV_MAX_BYTES, previewBankCsv, type BankCsvMapping } from './bank-csv.ts';
import type { BankStatementImportInput } from './bank-reconciliation-contracts.ts';
import { validateDocumentDataClass } from './data-governance.ts';

export const BANK_IMPORT_MAX_REQUEST_BYTES = BANK_CSV_MAX_BYTES + 128_000;
const formFields = new Set(['file', 'input', 'mapping', 'delimiter', 'source', 'dataClass']);
const inputFields = new Set(['entityId', 'fund', 'accountLabel', 'periodFrom', 'periodTo', 'openingBalanceMinor', 'closingBalanceMinor', 'overlapReason']);

/** Bound the actual stream, including requests without Content-Length, before parsing multipart. */
async function boundedBody(request: Request): Promise<Uint8Array<ArrayBuffer>> {
  const length = request.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > BANK_IMPORT_MAX_REQUEST_BYTES)) {
    throw new ApiError(413, 'TOO_LARGE', 'CSV должен быть не больше 1 МБ.');
  }
  if (!request.body) throw new ApiError(422, 'FILE_REQUIRED', 'Выберите непустой CSV-файл.');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > BANK_IMPORT_MAX_REQUEST_BYTES) {
        await reader.cancel();
        throw new ApiError(413, 'TOO_LARGE', 'CSV должен быть не больше 1 МБ.');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
  return result;
}

function jsonField(form: FormData, key: string): Record<string, unknown> {
  const raw = form.get(key);
  if (typeof raw !== 'string' || raw.length > 32_000) throw new ApiError(422, 'BANK_IMPORT_SETTINGS', 'Проверьте настройки импорта выписки.');
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new ApiError(422, 'BANK_IMPORT_SETTINGS', 'Некорректные настройки импорта выписки.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ApiError(422, 'BANK_IMPORT_SETTINGS', 'Проверьте настройки импорта выписки.');
  return value as Record<string, unknown>;
}

/** Returns server-parsed rows; neither rows nor hashes are accepted from the caller. */
export async function parseBankImportRequest(request: Request) {
  const contentType = request.headers.get('content-type') || '';
  if (!/^multipart\/form-data\s*;/i.test(contentType)) throw new ApiError(415, 'CONTENT_TYPE', 'Загрузите CSV через форму импорта выписки.');
  const body = await boundedBody(request);
  let form: FormData;
  try { form = await new Response(body, { headers: { 'Content-Type': contentType } }).formData(); }
  catch { throw new ApiError(400, 'BANK_IMPORT_FORM', 'Не удалось прочитать форму импорта.'); }
  for (const key of form.keys()) {
    if (!formFields.has(key) || form.getAll(key).length !== 1) throw new ApiError(422, 'BANK_IMPORT_FIELDS', 'В форме есть неизвестные или повторяющиеся поля.');
  }
  const file = form.get('file');
  if (!(file instanceof File) || !file.size) throw new ApiError(422, 'FILE_REQUIRED', 'Выберите непустой CSV-файл.');
  if (file.size > BANK_CSV_MAX_BYTES) throw new ApiError(413, 'TOO_LARGE', 'CSV должен быть не больше 1 МБ.');
  const originalName = file.name.split(/[\\/]/).pop()!.replace(/[\x00-\x1f\x7f]/g, '').trim();
  if (!/^.+\.csv$/i.test(originalName)) throw new ApiError(422, 'FILE_TYPE', 'Поддерживается CSV в кодировке UTF-8.');
  const filename = originalName.slice(0, -4).slice(0, 176) + '.csv';
  const sourceValue = form.get('source');
  if (typeof sourceValue !== 'string' || !sourceValue.trim() || sourceValue.trim().length > 1500 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(sourceValue)) {
    throw new ApiError(422, 'SOURCE_BASIS_REQUIRED', 'Укажите источник выписки и основание использования — до 1500 символов.');
  }
  const source = sourceValue.trim();
  const dataClass = validateDocumentDataClass({ dataClass: form.get('dataClass'), source }, 'staff');
  const rawInput = jsonField(form, 'input');
  if (Object.keys(rawInput).some(key => !inputFields.has(key))) throw new ApiError(422, 'BANK_IMPORT_FIELDS', 'В настройках выписки есть неизвестные поля.');
  const input = rawInput as unknown as BankStatementImportInput;
  const mapping = jsonField(form, 'mapping') as unknown as BankCsvMapping;
  const delimiter = form.get('delimiter') ?? 'auto';
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new ApiError(422, 'BANK_CSV_ENCODING', 'Сохраните выписку в CSV UTF-8 и загрузите заново.'); }
  const preview = previewBankCsv(text, mapping, delimiter);
  if (!preview.canImport || !preview.delimiter) {
    const details = preview.issues.slice(0, 5).map(issue => `${issue.rowNumber === null ? '' : 'Строка ' + issue.rowNumber + ': '}${issue.message}`).join(' ');
    throw new ApiError(422, 'BANK_CSV_INVALID', details || 'Проверьте столбцы и строки выписки.');
  }
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const sourceSha256 = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  return { input, mapping, delimiter: preview.delimiter, rows: preview.rows, bytes, filename, source, dataClass, sourceSha256 };
}
