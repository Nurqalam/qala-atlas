import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ApiError } from '../lib/api-error.ts';
import { BANK_CSV_MAX_BYTES } from '../lib/bank-csv.ts';
import { BANK_IMPORT_MAX_REQUEST_BYTES, parseBankImportRequest } from '../lib/bank-import-server.ts';

const mapping = { date: 0, amount: 1, description: 2, reference: 3, balance: 4 };
const input = { entityId: 'house-synthetic', fund: 'current', accountLabel: 'Учебный счёт', periodFrom: '2026-11-01', periodTo: '2026-11-30', openingBalanceMinor: 0, closingBalanceMinor: 900, overlapReason: '' };
const source = 'Учебная выписка; только синтетические данные.';
const csv = '\uFEFFDate;Amount;Description;Reference;Balance\r\n2026-11-01;10,25;"Поступление; ""учебное""";TEST-1;10.25\r\n02.11.2026;-1.25;Комиссия;TEST-2;9.00\r\n';
const digest = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');

function form(bytes: BlobPart = csv, filename = 'synthetic.csv'): FormData {
  const value = new FormData();
  value.set('file', new Blob([bytes], { type: 'text/csv' }), filename);
  value.set('input', JSON.stringify(input)); value.set('mapping', JSON.stringify(mapping));
  value.set('delimiter', 'auto'); value.set('source', source); value.set('dataClass', 'operational');
  return value;
}
function request(value: FormData): Request { return new Request('http://127.0.0.1/api/bank-statements', { method: 'POST', body: value }); }
async function rejected(value: Request | FormData, status: number, code: string): Promise<ApiError> {
  let captured: ApiError | undefined;
  await assert.rejects(() => parseBankImportRequest(value instanceof Request ? value : request(value)), error => {
    assert.ok(error instanceof ApiError); assert.equal(error.status, status); assert.equal(error.code, code); captured = error; return true;
  });
  assert.ok(captured); return captured;
}

test('bank import derives rows and exact original bytes/SHA-256 from multipart, including BOM, CRLF and quoted text', async () => {
  const value = form(csv, 'C:\\fakepath\\Учебная.CSV'); value.set('source', '  ' + source + '  ');
  const parsed = await parseBankImportRequest(request(value));
  assert.deepEqual(parsed.bytes, new TextEncoder().encode(csv)); assert.equal(parsed.sourceSha256, digest(new TextEncoder().encode(csv)));
  assert.equal(parsed.filename, 'Учебная.csv'); assert.equal(parsed.source, source); assert.equal(parsed.dataClass, 'operational');
  assert.deepEqual(parsed.input, input); assert.deepEqual(parsed.mapping, mapping); assert.equal(parsed.delimiter, ';');
  assert.deepEqual(parsed.rows, [
    { rowNumber: 2, bookingDate: '2026-11-01', direction: 'credit', amountMinor: 1025, description: 'Поступление; "учебное"', reference: 'TEST-1', balanceMinor: 1025 },
    { rowNumber: 3, bookingDate: '2026-11-02', direction: 'debit', amountMinor: 125, description: 'Комиссия', reference: 'TEST-2', balanceMinor: 900 },
  ]);
});

test('bank import hashes original encoding bytes, even when BOM/line-ending variants yield identical normalized rows', async () => {
  const alternative = csv.replace(/^\uFEFF/u, '').replaceAll('\r\n', '\n');
  const [original, changed] = await Promise.all([parseBankImportRequest(request(form())), parseBankImportRequest(request(form(alternative)))]);
  assert.deepEqual(original.rows, changed.rows); assert.notEqual(original.sourceSha256, changed.sourceSha256);
  assert.equal(changed.sourceSha256, digest(alternative)); assert.equal(original.bytes.length - changed.bytes.length, 6);
});

test('bank import accepts explicit debit/credit mapping and public-source classification with unknown balances preserved', async () => {
  const value = form('Date\tDebit\tCredit\tBalance\n2026-11-01\t\t0.29\t\n2026-11-02\t0.29\t0\t0');
  value.set('mapping', JSON.stringify({ date: 0, debit: 1, credit: 2, balance: 3 })); value.delete('delimiter'); value.set('dataClass', 'public_source');
  const parsed = await parseBankImportRequest(request(value));
  assert.equal(parsed.delimiter, '\t'); assert.equal(parsed.dataClass, 'public_source');
  assert.deepEqual(parsed.rows.map(row => [row.direction, row.amountMinor, row.balanceMinor]), [['credit', 29, null], ['debit', 29, 0]]);
});

test('bank import requires a valid multipart body and rejects JSON, missing boundaries and absent body', async () => {
  for (const contentType of ['application/json', 'text/csv', 'application/x-www-form-urlencoded', 'multipart/form-data']) {
    await rejected(new Request('http://127.0.0.1/api/bank-statements', { method: 'POST', headers: { 'Content-Type': contentType }, body: '{}' }), 415, 'CONTENT_TYPE');
  }
  await rejected(new Request('http://127.0.0.1/api/bank-statements', { method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=missing' }, body: 'not multipart' }), 400, 'BANK_IMPORT_FORM');
  await rejected(new Request('http://127.0.0.1/api/bank-statements', { method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=empty' } }), 422, 'FILE_REQUIRED');
});

test('bank import requires a nonempty CSV file rather than a form string or a renamed file extension', async () => {
  const absent = form(); absent.delete('file'); await rejected(absent, 422, 'FILE_REQUIRED');
  const text = form(); text.set('file', csv); await rejected(text, 422, 'FILE_REQUIRED');
  await rejected(form('', 'empty.csv'), 422, 'FILE_REQUIRED');
  for (const name of ['source.pdf', 'source.csv.exe', 'source', '.csv']) await rejected(form(csv, name), 422, 'FILE_TYPE');
  const longName = await parseBankImportRequest(request(form(csv, 's'.repeat(220) + '.csv')));
  assert.equal(longName.filename.length, 180); assert.ok(longName.filename.endsWith('.csv'));
});

test('bank import accepts the exact 1 MiB file boundary and rejects one extra byte within a valid multipart envelope', async () => {
  const header = 'Date;Amount;Unused\n', prefix = '2026-11-01;1;', fullRow = prefix + 'x'.repeat(4096) + '\n';
  const count = Math.floor((BANK_CSV_MAX_BYTES - header.length) / fullRow.length);
  const base = header + fullRow.repeat(count), remainder = BANK_CSV_MAX_BYTES - base.length;
  assert.ok(remainder > prefix.length && remainder <= fullRow.length);
  const exact = base + prefix + 'x'.repeat(remainder - prefix.length - 1) + '\n';
  assert.equal(new TextEncoder().encode(exact).byteLength, BANK_CSV_MAX_BYTES);
  const valid = form(exact); valid.set('mapping', JSON.stringify({ date: 0, amount: 1 }));
  const parsed = await parseBankImportRequest(request(valid));
  assert.equal(parsed.bytes.byteLength, BANK_CSV_MAX_BYTES); assert.equal(parsed.rows.length, count + 1); assert.equal(parsed.sourceSha256, digest(exact));
  await rejected(form('x'.repeat(BANK_CSV_MAX_BYTES + 1)), 413, 'TOO_LARGE');
});

test('bank import bounds and cancels oversized chunked streams with absent or misleading Content-Length', async () => {
  for (const claimed of [null, '1']) {
    let pulled = 0, cancelled = false;
    const chunkSize = 65_536;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) { pulled++; controller.enqueue(new Uint8Array(chunkSize)); },
      cancel() { cancelled = true; },
    });
    const headers: Record<string, string> = { 'Content-Type': 'multipart/form-data; boundary=bounded' };
    if (claimed !== null) headers['Content-Length'] = claimed;
    const init: RequestInit & { duplex: 'half' } = { method: 'POST', headers, body: stream, duplex: 'half' };
    const value = new Request('http://127.0.0.1/api/bank-statements', init); assert.equal(value.headers.get('content-length'), claimed);
    await rejected(value, 413, 'TOO_LARGE'); assert.equal(cancelled, true, 'The rejected request stream must be cancelled.');
    assert.ok(pulled * chunkSize > BANK_IMPORT_MAX_REQUEST_BYTES);
    assert.ok(pulled <= Math.ceil(BANK_IMPORT_MAX_REQUEST_BYTES / chunkSize) + 1, 'Reading continued beyond the size guard.');
  }
});

test('bank import rejects oversized and malformed declared Content-Length before consuming the request', async () => {
  for (const length of [String(BANK_IMPORT_MAX_REQUEST_BYTES + 1), '-1', '1e6', 'NaN', 'Infinity']) {
    const value = new Request('http://127.0.0.1/api/bank-statements', { method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=bounded', 'Content-Length': length }, body: 'unused' });
    await rejected(value, 413, 'TOO_LARGE'); assert.equal(value.bodyUsed, false);
  }
});

test('bank import rejects personal data, missing classification and unknown classification before returning trusted rows', async () => {
  for (const [classification, code] of [['personal', 'PERSONAL_DATA_DISABLED'], ['', 'DATA_CLASS_REQUIRED'], ['public', 'DATA_CLASS_INVALID']]) {
    const value = form(); value.set('dataClass', classification); await rejected(value, 422, code);
  }
  const missing = form(); missing.delete('dataClass'); await rejected(missing, 422, 'DATA_CLASS_REQUIRED');
  const binary = form(); binary.set('dataClass', new Blob(['operational']), 'class.txt'); await rejected(binary, 422, 'DATA_CLASS_INVALID');
});

test('bank import requires a bounded textual source basis and does not accept control characters or file-valued metadata', async () => {
  for (const invalid of ['', '  \t\n', 's'.repeat(1501), 'prefix\u0000suffix', 'prefix\u0008suffix', 'prefix\u007fsuffix']) {
    const value = form(); value.set('source', invalid); await rejected(value, 422, 'SOURCE_BASIS_REQUIRED');
  }
  const missing = form(); missing.delete('source'); await rejected(missing, 422, 'SOURCE_BASIS_REQUIRED');
  const binary = form(); binary.set('source', new Blob([source]), 'source.txt'); await rejected(binary, 422, 'SOURCE_BASIS_REQUIRED');
  const exact = form(); exact.set('source', 's'.repeat(1500)); assert.equal((await parseBankImportRequest(request(exact))).source.length, 1500);
});

test('bank import rejects repeated multipart fields rather than choosing one value', async () => {
  for (const field of ['file', 'input', 'mapping', 'delimiter', 'source', 'dataClass']) {
    const value = form(); value.append(field, value.get(field)!); await rejected(value, 422, 'BANK_IMPORT_FIELDS');
  }
});

test('bank import refuses injected rows, hashes, document markers, owner fields and prototype-shaped keys in multipart or input JSON', async () => {
  for (const key of ['rows', 'sourceSha256', 'normalizedRowsSha256', 'statementId', 'bankStatementId', 'ownerId', 'visibility', '__proto__', 'constructor']) {
    const value = form(); value.set(key, 'untrusted'); await rejected(value, 422, 'BANK_IMPORT_FIELDS');
    const nested = form(); nested.set('input', JSON.stringify(input).slice(0, -1) + ',' + JSON.stringify(key) + ':"untrusted"}');
    await rejected(nested, 422, 'BANK_IMPORT_FIELDS');
  }
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test('bank import rejects absent, malformed, primitive, oversized and file-valued JSON settings', async () => {
  for (const field of ['input', 'mapping']) {
    for (const invalid of ['{', 'null', '[]', '1', 'true', '"text"', ' '.repeat(32_001)]) {
      const value = form(); value.set(field, invalid); await rejected(value, 422, 'BANK_IMPORT_SETTINGS');
    }
    const missing = form(); missing.delete(field); await rejected(missing, 422, 'BANK_IMPORT_SETTINGS');
    const binary = form(); binary.set(field, new Blob(['{}']), 'settings.json'); await rejected(binary, 422, 'BANK_IMPORT_SETTINGS');
  }
});

test('bank import validates mapping and delimiter against the actual uploaded columns', async () => {
  for (const invalid of [{}, { date: 0, amount: 9 }, { date: 0, amount: 1, reference: 1 }, { date: '0', amount: 1 }, { date: 0, amount: 1, debit: 2, credit: 3 }, { date: 0, amount: 1, rows: [] }, JSON.parse('{"date":0,"amount":1,"__proto__":{"polluted":true}}')]) {
    const value = form(); value.set('mapping', JSON.stringify(invalid)); await rejected(value, 422, 'BANK_CSV_INVALID');
  }
  for (const invalid of ['|', '', 'semicolon']) { const value = form(); value.set('delimiter', invalid); await rejected(value, 422, 'BANK_CSV_INVALID'); }
});

test('bank import decodes UTF-8 fatally and never replaces invalid byte sequences before hashing or accepting rows', async () => {
  const prefix = new TextEncoder().encode('Date;Amount;Description;Reference;Balance\n2026-11-01;1;');
  for (const invalid of [[0xc3, 0x28], [0xc0, 0xaf], [0xe2], [0xed, 0xa0, 0x80], [0xff, 0xfe]]) {
    const bytes = new Uint8Array(prefix.length + invalid.length); bytes.set(prefix); bytes.set(invalid, prefix.length);
    await rejected(form(bytes), 422, 'BANK_CSV_ENCODING');
  }
  await rejected(form('Date;Amount;Description;Reference;Balance\n2026-11-01;1;\uFFFD;;'), 422, 'BANK_CSV_INVALID');
});

test('bank import rejects an entire mixed-validity file and reports the bad row without returning a successful prefix', async () => {
  const prefix = 'Date;Amount;Description;Reference;Balance\n2026-11-01;10;Good;A;10\n';
  for (const tail of ['2026-11-02;1.234;Bad;B;', '31.02.2026;2;Bad;B;', '2026-11-02;0;Bad;B;', '2026-11-02;"2', '\n2026-11-02;2;Later;C;']) {
    const failure = await rejected(form(prefix + tail), 422, 'BANK_CSV_INVALID'); assert.match(failure.message, /Строка 3:/u);
    assert.equal(Object.hasOwn(failure, 'rows'), false);
  }
  await rejected(form('Date;date\n2026-11-01;1'), 422, 'BANK_CSV_INVALID');
  const tooMany = form('Date;Amount\n' + '2026-11-01;1\n'.repeat(1001)); tooMany.set('mapping', JSON.stringify({ date: 0, amount: 1 }));
  await rejected(tooMany, 422, 'BANK_CSV_INVALID');
});
