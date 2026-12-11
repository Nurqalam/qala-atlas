import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BANK_CSV_MAX_BYTES, BANK_CSV_MAX_ROWS, BANK_CSV_MAX_AMOUNT_MINOR,
  BANK_CSV_MAX_DESCRIPTION_LENGTH, BANK_CSV_MAX_REFERENCE_LENGTH,
  inspectBankCsv, parseBankDate, parseBankMoneyMinor, previewBankCsv,
} from '../lib/bank-csv.ts';

const signed = { date: 0, amount: 1, description: 2, reference: 3, balance: 4 };
const header = 'Date;Amount;Description;Reference;Balance';
const codes = (value: { issues: { code: string }[] }) => value.issues.map(problem => problem.code);

test('bank money is exact in minor units and uses only unambiguous decimal and space grouping forms', () => {
  for (const [input, expected] of [
    ['0', 0], ['-0.00', 0], ['.1', 10], [',25', 25], ['0.29', 29], ['+12,5', 1250],
    ['  -1 234,56  ', -123456], ['1\u00a0234\u202f567.89', 123456789],
    ['000001.02', 102], ['1000000000000.00', BANK_CSV_MAX_AMOUNT_MINOR],
  ] as const) assert.equal(parseBankMoneyMinor(input), expected, input);
  assert.equal(Object.is(parseBankMoneyMinor('-0.00'), -0), false);
  assert.equal(parseBankMoneyMinor('-0', { allowNegative: false }), null);
  assert.equal(parseBankMoneyMinor('-10', { allowNegative: false }), null);
  assert.equal(parseBankMoneyMinor('+10', { allowNegative: false }), 1000);
  const preview = previewBankCsv('Date;Amount\n2026-11-01;0.1\n2026-11-01;0.2', { date: 0, amount: 1 });
  assert.equal(preview.canImport, true); assert.equal(preview.summary.creditsMinor, 30);
});

test('ambiguous grouping, extra precision, nondecimal tokens and over-limit money are refused without rounding', () => {
  const invalid: unknown[] = ['', ' ', '.', ',', '+', '-', '1,234', '1.234', '1,234.56', '1.234,56',
    '1 23', '1234 567', '1  234', '1\t234', '\n12', '12\r', '1e3', 'NaN', 'Infinity', '0x10',
    '10 KZT', '₸10', '1.', '1,', '--1', '+-1', '(1.00)', '−1.00', '1000000000000.01',
    '9007199254740991', '9'.repeat(130), 10, NaN, null, undefined, {}, [], '１.００'];
  for (const input of invalid) assert.equal(parseBankMoneyMinor(input), null, String(input));
});

test('bank dates accept only complete explicit calendars and reject rollover, guessed locale and timestamps', () => {
  assert.equal(parseBankDate(' 29.02.2024 '), '2024-02-29');
  assert.equal(parseBankDate('2026-12-01'), '2026-12-01');
  assert.equal(parseBankDate('01.01.2000'), '2000-01-01');
  for (const input of ['2026-02-29', '29.02.1900', '29.02.2100', '31.04.2026', '2026-13-01',
    '2026-00-10', '2026-01-00', '2026-1-01', '1.12.2026', '12/01/2026', '2026-12-01T00:00:00Z',
    '0000-01-01', '01.01.0000', '123456-01-01', '2026-12-01\n', '', null, 20261201]) {
    assert.equal(parseBankDate(input), null, String(input));
  }
});

test('BOM, CRLF, escaped quotes and quoted separators/newlines retain exact physical record positions', () => {
  const csv = '\uFEFF' + header + '\r\n' +
    '01.11.2026;"1 234,56";"Оплата; договор ""А""\r\nвторая строка";R-01;1234.56\r\n' +
    '2026-11-02;-34.56;Комиссия;R-02;1200.00\r\n';
  const inspection = inspectBankCsv(csv);
  assert.equal(inspection.canMap, true); assert.equal(inspection.delimiter, ';'); assert.equal(inspection.rowCount, 2);
  assert.deepEqual(inspection.records.map(row => row.rowNumber), [2, 4]);
  const preview = previewBankCsv(csv, signed);
  assert.equal(preview.canImport, true); assert.deepEqual(preview.issues, []);
  assert.deepEqual(preview.rows, [
    { rowNumber: 2, bookingDate: '2026-11-01', direction: 'credit', amountMinor: 123456, description: 'Оплата; договор "А"\r\nвторая строка', reference: 'R-01', balanceMinor: 123456 },
    { rowNumber: 4, bookingDate: '2026-11-02', direction: 'debit', amountMinor: 3456, description: 'Комиссия', reference: 'R-02', balanceMinor: 120000 },
  ]);
  assert.deepEqual(preview.summary, { sourceRowCount: 2, validRowCount: 2, invalidRowCount: 0, creditsMinor: 123456, debitsMinor: 3456, netMinor: 120000, firstDate: '2026-11-01', lastDate: '2026-11-02' });
});

test('comma and tab files preserve quoted decimal commas and permit a deliberate delimiter choice', () => {
  const comma = previewBankCsv('Date,Amount,Text\n2026-11-01,"12,50","Запятая, в тексте"', { date: 0, amount: 1, description: 2 });
  assert.equal(comma.canImport, true); assert.equal(comma.delimiter, ','); assert.equal(comma.rows[0].amountMinor, 1250);
  const tab = previewBankCsv('Date\tAmount\tText\n2026-11-01\t-1,25\tНазначение', { date: 0, amount: 1, description: 2 });
  assert.equal(tab.canImport, true); assert.equal(tab.delimiter, '\t'); assert.equal(tab.rows[0].direction, 'debit');
  const ambiguous = 'Date;Ref,Amount\n2026-11-01;10';
  assert.ok(codes(inspectBankCsv(ambiguous)).includes('AMBIGUOUS_DELIMITER'));
  assert.equal(previewBankCsv(ambiguous, { date: 0, amount: 1 }, ';').canImport, true);
  assert.ok(codes(inspectBankCsv('Only one column')).includes('DELIMITER_NOT_FOUND'));
  assert.ok(codes(inspectBankCsv('Date;Amount\n2026-11-01;10', '|')).includes('INVALID_DELIMITER'));
});

test('malformed quoting blocks the complete import instead of preserving a valid-looking prefix', () => {
  for (const tail of ['2026-11-02;"2', '2026-11-02;2"0', '2026-11-02;"2"x', '2026-11-02;"2" ', '2026-11-02;"2""']) {
    const preview = previewBankCsv('Date;Amount\n2026-11-01;10\n' + tail, { date: 0, amount: 1 });
    assert.equal(preview.canImport, false, tail); assert.ok(codes(preview).includes('CSV_QUOTE'), tail);
    assert.equal(preview.summary.creditsMinor, null); assert.equal(preview.summary.netMinor, null);
  }
  assert.ok(codes(inspectBankCsv('"Date;Amount')).includes('CSV_QUOTE'));
});

test('blank data lines and mismatched widths remain visible failures; a single final line break is harmless', () => {
  const base = 'Date;Amount\n2026-11-01;10';
  assert.equal(previewBankCsv(base + '\n', { date: 0, amount: 1 }).canImport, true);
  const blank = previewBankCsv(base + '\n\n2026-11-02;20', { date: 0, amount: 1 });
  assert.equal(blank.canImport, false); assert.equal(blank.summary.sourceRowCount, 3);
  assert.equal(blank.summary.validRowCount, 2); assert.equal(blank.summary.invalidRowCount, 1);
  assert.ok(blank.issues.some(problem => problem.code === 'COLUMN_COUNT' && problem.rowNumber === 3));
  const mismatch = previewBankCsv(base + '\n2026-11-02;20;extra', { date: 0, amount: 1 });
  assert.equal(mismatch.canImport, false); assert.ok(codes(mismatch).includes('COLUMN_COUNT'));
  assert.equal(mismatch.summary.creditsMinor, null);
  assert.ok(codes(inspectBankCsv('Date;Amount\n')).includes('NO_ROWS'));
  assert.ok(codes(inspectBankCsv('\uFEFF \r\n')).includes('EMPTY_FILE'));
});

test('mapping is explicit, bounded, unique and exclusive between signed and debit/credit forms', () => {
  const csv = 'Date;Amount;Debit;Credit;Ref\n2026-11-01;10;0;10;R';
  const invalid: unknown[] = [undefined, null, [], {}, { amount: 1 }, { date: 0 }, { date: 0, debit: 2 },
    { date: 0, credit: 3 }, { date: 0, amount: 1, debit: 2, credit: 3 }, { date: 0, amount: 1, reference: 1 },
    { date: 0, amount: 0 }, { date: -1, amount: 1 }, { date: 0.1, amount: 1 }, { date: '0', amount: 1 },
    { date: 0, amount: 99 }, { date: 0, amount: NaN }, { date: 0, amount: 1, unknown: 4 },
    JSON.parse('{"date":0,"amount":1,"__proto__":{"polluted":true}}'), Object.create({ date: 0, amount: 1 })];
  for (const mapping of invalid) {
    const preview = previewBankCsv(csv, mapping);
    assert.equal(preview.canImport, false, JSON.stringify(mapping)); assert.ok(codes(preview).includes('MAPPING'));
    assert.equal(preview.summary.netMinor, null);
  }
  assert.equal(previewBankCsv(csv, { date: 0, amount: 1, debit: null, credit: null, reference: 4 }).canImport, true);
  assert.equal(previewBankCsv(csv, { date: 0, debit: 2, credit: 3, amount: null }).canImport, true);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test('debit/credit columns allow an empty opposite side but reject simultaneous flows, negative sides and zero rows', () => {
  const mapping = { date: 0, debit: 1, credit: 2, balance: 3 };
  const valid = previewBankCsv('Date;Debit;Credit;Balance\n2026-11-01;;1.01;0\n2026-11-02;1.25;0;-0.24', mapping);
  assert.equal(valid.canImport, true); assert.deepEqual(valid.rows.map(row => [row.direction, row.amountMinor, row.balanceMinor]), [['credit', 101, 0], ['debit', 125, -24]]);
  const invalid = previewBankCsv('Date;Debit;Credit;Balance\n2026-11-01;1;2;\n2026-11-02;-1;0;\n2026-11-03;;;\n2026-11-04;0;0;', mapping);
  assert.equal(invalid.canImport, false); assert.equal(invalid.summary.invalidRowCount, 4);
  assert.ok(codes(invalid).includes('DEBIT_CREDIT')); assert.ok(codes(invalid).includes('AMOUNT'));
  assert.equal(invalid.issues.filter(problem => problem.code === 'ZERO_AMOUNT').length, 2);
  for (const amount of ['0', '0.00', '-0.00']) assert.ok(codes(previewBankCsv('Date;Amount\n2026-11-01;' + amount, { date: 0, amount: 1 })).includes('ZERO_AMOUNT'));
});

test('row errors preserve valid preview records but suppress every financial total until all records pass', () => {
  const csv = header + '\n2026-11-01;10;Valid;R1;\n31.02.2026;1.234;Invalid;R2;abc\n2026-11-03;0;Zero;R3;0';
  const preview = previewBankCsv(csv, signed);
  assert.equal(preview.canImport, false); assert.equal(preview.rows.length, 1); assert.equal(preview.rows[0].balanceMinor, null);
  assert.equal(preview.summary.sourceRowCount, 3); assert.equal(preview.summary.validRowCount, 1); assert.equal(preview.summary.invalidRowCount, 2);
  assert.deepEqual(preview.issues.filter(problem => problem.rowNumber === 3).map(problem => problem.field), ['date', 'amount', 'balance']);
  for (const key of ['creditsMinor', 'debitsMinor', 'netMinor', 'firstDate', 'lastDate'] as const) assert.equal(preview.summary[key], null);
});

test('quoted line breaks and tabs in empty money cells are errors, never implicit zero or unknown balance', () => {
  const mapping = { date: 0, debit: 1, credit: 2, balance: 3 };
  for (const blank of ['\n', '\r\n', '\t']) {
    const debit = previewBankCsv('Date;Debit;Credit;Balance\n2026-11-01;"' + blank + '";1;', mapping, ';');
    assert.equal(debit.canImport, false); assert.ok(debit.issues.some(problem => problem.field === 'debit'));
    const balance = previewBankCsv('Date;Debit;Credit;Balance\n2026-11-01;;1;"' + blank + '"', mapping, ';');
    assert.equal(balance.canImport, false); assert.ok(codes(balance).includes('BALANCE'));
  }
});

test('all 1000 rows are supported but larger files are explicitly rejected and bounded', () => {
  const line = '2026-11-01;1\n';
  const valid = previewBankCsv('Date;Amount\n' + line.repeat(BANK_CSV_MAX_ROWS), { date: 0, amount: 1 });
  assert.equal(valid.canImport, true); assert.equal(valid.rows.length, BANK_CSV_MAX_ROWS); assert.equal(valid.summary.netMinor, 100000);
  const tooMany = inspectBankCsv('Date;Amount\n' + line.repeat(BANK_CSV_MAX_ROWS + 100));
  assert.equal(tooMany.canMap, false); assert.equal(tooMany.truncated, true); assert.equal(tooMany.rowCount, BANK_CSV_MAX_ROWS + 1);
  assert.ok(codes(tooMany).includes('ROW_LIMIT')); assert.equal(tooMany.records.length, BANK_CSV_MAX_ROWS + 1);
  assert.equal(previewBankCsv('Date;Amount\n' + line.repeat(BANK_CSV_MAX_ROWS + 1).trimEnd(), { date: 0, amount: 1 }).canImport, false);
});

test('byte, column, cell and header bounds reject excessive input without truncating accepted data', () => {
  assert.ok(codes(inspectBankCsv('a'.repeat(BANK_CSV_MAX_BYTES + 1))).includes('FILE_TOO_LARGE'));
  assert.ok(codes(inspectBankCsv('Ж'.repeat(BANK_CSV_MAX_BYTES / 2 + 1))).includes('FILE_TOO_LARGE'));
  const headers64 = ['Date', 'Amount', ...Array.from({ length: 62 }, (_, index) => 'Column' + index)].join(';');
  const values64 = ['2026-11-01', '1', ...Array.from({ length: 62 }, () => '')].join(';');
  assert.equal(previewBankCsv(headers64 + '\n' + values64, { date: 0, amount: 1 }).canImport, true);
  assert.ok(codes(inspectBankCsv(headers64 + ';Another\n' + values64 + ';')).includes('COLUMN_LIMIT'));
  assert.ok(codes(inspectBankCsv('Date;Amount\n2026-11-01;' + '1'.repeat(4097))).includes('CELL_LIMIT'));
  assert.ok(codes(inspectBankCsv('Date;' + 'A'.repeat(121) + '\n2026-11-01;1')).includes('HEADER_LENGTH'));
});

test('header identity rejects empty, case-folded and normalized duplicates and multiline names', () => {
  for (const csv of ['Date;\n2026-11-01;1', 'Date;date\n2026-11-01;1', 'KZT;ＫＺＴ\n2026-11-01;1']) {
    assert.equal(inspectBankCsv(csv).canMap, false);
  }
  assert.ok(codes(inspectBankCsv('Date;date\n2026-11-01;1')).includes('DUPLICATE_HEADER'));
  assert.ok(codes(inspectBankCsv('"Date\n";Amount\n2026-11-01;1')).includes('HEADER_CONTROL'));
  assert.ok(codes(inspectBankCsv('"Da\tte";Amount\n2026-11-01;1')).includes('HEADER_CONTROL'));
});

test('invalid text encoding and control data are refused while valid Unicode and formula-like descriptions remain literal', () => {
  for (const value of [null, 42, {}, []]) assert.ok(codes(inspectBankCsv(value)).includes('INVALID_INPUT'));
  for (const bad of ['\uFFFD', '\u0000', '\u0008', '\u007f', '\uD800', '\uDC00', '\uFEFF']) {
    assert.ok(codes(inspectBankCsv('Date;Amount;Text\n2026-11-01;1;' + bad)).includes('ENCODING'));
  }
  const valid = previewBankCsv('Date;Amount;Text\n2026-11-01;1;Үй 🚀\n2026-11-02;2;=SUM(A1:A2)', { date: 0, amount: 1, description: 2 });
  assert.equal(valid.canImport, true); assert.equal(valid.rows[0].description, 'Үй 🚀'); assert.equal(valid.rows[1].description, '=SUM(A1:A2)');
});

test('description and reference limits are explicit and a multiline reference never becomes a different trimmed identifier', () => {
  const exact = header + '\n2026-11-01;1;' + 'D'.repeat(BANK_CSV_MAX_DESCRIPTION_LENGTH) + ';' + 'R'.repeat(BANK_CSV_MAX_REFERENCE_LENGTH) + ';';
  assert.equal(previewBankCsv(exact, signed).canImport, true);
  const tooLong = header + '\n2026-11-01;1;' + 'D'.repeat(BANK_CSV_MAX_DESCRIPTION_LENGTH + 1) + ';' + 'R'.repeat(BANK_CSV_MAX_REFERENCE_LENGTH + 1) + ';';
  const invalid = previewBankCsv(tooLong, signed);
  assert.equal(invalid.canImport, false); assert.ok(codes(invalid).includes('DESCRIPTION_LENGTH')); assert.ok(codes(invalid).includes('REFERENCE_LENGTH'));
  assert.ok(codes(previewBankCsv(header + '\n2026-11-01;1;Text;"\nR1";', signed)).includes('REFERENCE_CONTROL'));
});

test('unsafe totals are refused even when each amount is valid and opposing flows would cancel', () => {
  const positive = '2026-11-01;1000000000000\n', negative = '2026-11-01;-1000000000000\n';
  const safe = previewBankCsv('Date;Amount\n' + positive.repeat(90), { date: 0, amount: 1 });
  assert.equal(safe.canImport, true); assert.equal(safe.summary.creditsMinor, 9_000_000_000_000_000);
  const overflow = previewBankCsv('Date;Amount\n' + positive.repeat(91) + negative.repeat(91), { date: 0, amount: 1 });
  assert.equal(overflow.canImport, false); assert.equal(overflow.summary.validRowCount, 182); assert.equal(overflow.summary.invalidRowCount, 0);
  assert.ok(codes(overflow).includes('TOTAL_OVERFLOW')); assert.equal(overflow.summary.netMinor, null);
});

test('preview preserves source order and balances while its period is the exact minimum and maximum dates', () => {
  const preview = previewBankCsv(header + '\n2026-11-03;1;A;1;10\n01.11.2026;-2;B;2;8\n2026-11-02;3;C;3;11', signed);
  assert.equal(preview.canImport, true);
  assert.deepEqual(preview.rows.map(row => row.bookingDate), ['2026-11-03', '2026-11-01', '2026-11-02']);
  assert.deepEqual(preview.rows.map(row => row.balanceMinor), [1000, 800, 1100]);
  assert.equal(preview.summary.firstDate, '2026-11-01'); assert.equal(preview.summary.lastDate, '2026-11-03');
});
