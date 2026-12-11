import { houseAttentionDate } from './house-attention.ts';

export const BANK_CSV_MAX_BYTES = 1_048_576;
export const BANK_CSV_MAX_ROWS = 1_000;
export const BANK_CSV_MAX_COLUMNS = 64;
export const BANK_CSV_MAX_AMOUNT_MINOR = 100_000_000_000_000;
export const BANK_CSV_MAX_DESCRIPTION_LENGTH = 500;
export const BANK_CSV_MAX_REFERENCE_LENGTH = 160;
const MAX_HEADER_LENGTH = 120;
const MAX_CELL_LENGTH = 4_096;

export type BankCsvDelimiter = ',' | ';' | '\t';
export type BankCsvDelimiterChoice = BankCsvDelimiter | 'auto';
/** Column positions are zero-based. Select signed amount OR both debit and credit. */
export interface BankCsvMapping {
  date: number;
  amount?: number | null;
  debit?: number | null;
  credit?: number | null;
  description?: number | null;
  reference?: number | null;
  balance?: number | null;
}
export interface NormalizedBankRow {
  /** First physical line of the CSV record, including its header line. */
  rowNumber: number;
  bookingDate: string;
  direction: 'credit' | 'debit';
  amountMinor: number;
  reference: string;
  description: string;
  balanceMinor: number | null;
}
export interface BankCsvIssue { rowNumber: number | null; field: string | null; code: string; message: string }
export interface BankCsvRecord { rowNumber: number; cells: string[] }
export interface BankCsvInspection {
  delimiter: BankCsvDelimiter | null;
  headers: string[];
  records: BankCsvRecord[];
  issues: BankCsvIssue[];
  /** Exact unless truncated=true; an over-limit file is always rejected as a whole. */
  rowCount: number;
  byteLength: number;
  truncated: boolean;
  canMap: boolean;
}
export interface BankCsvSummary {
  sourceRowCount: number;
  validRowCount: number;
  invalidRowCount: number;
  creditsMinor: number | null;
  debitsMinor: number | null;
  netMinor: number | null;
  firstDate: string | null;
  lastDate: string | null;
}
export interface BankCsvPreview {
  delimiter: BankCsvDelimiter | null;
  headers: string[];
  /** Valid normalized records for inspection only; import requires canImport=true. */
  rows: NormalizedBankRow[];
  issues: BankCsvIssue[];
  summary: BankCsvSummary;
  canImport: boolean;
}

const issue = (code: string, message: string, rowNumber: number | null = null, field: string | null = null): BankCsvIssue => ({ rowNumber, field, code, message });
const delimiters: readonly BankCsvDelimiter[] = [',', ';', '\t'];
const mappingFields = ['date', 'amount', 'debit', 'credit', 'description', 'reference', 'balance'] as const;
type MappingField = typeof mappingFields[number];
const blankMoneyCell = (value: string): boolean => value.trim() === '' && !/[\r\n\t]/u.test(value);

/** Exact decimal conversion. Punctuation is decimal-only; grouping uses spaces, NBSP or narrow NBSP. */
export function parseBankMoneyMinor(value: unknown, options: { allowNegative?: boolean } = {}): number | null {
  if (typeof value !== 'string' || value.length > 128 || /[\r\n\t]/u.test(value)) return null;
  let body = value.trim();
  const negative = body.startsWith('-');
  if (negative && options.allowNegative === false) return null;
  if (body.startsWith('-') || body.startsWith('+')) body = body.slice(1);
  if (!body) return null;
  const pieces = body.split(/[.,]/u);
  if (pieces.length > 2) return null;
  const [whole, fraction] = pieces;
  if (fraction !== undefined && !/^\d{1,2}$/u.test(fraction)) return null;
  if (!whole && fraction === undefined) return null;
  if (whole && !/^(?:\d+|\d{1,3}(?:[ \u00A0\u202F]\d{3})+)$/u.test(whole)) return null;
  const integer = whole.replace(/[ \u00A0\u202F]/gu, '') || '0';
  const minor = BigInt(integer) * BigInt(100) + BigInt((fraction || '').padEnd(2, '0'));
  if (minor > BigInt(BANK_CSV_MAX_AMOUNT_MINOR)) return null;
  // Avoid a distinguishable negative zero in fingerprints and comparisons.
  return minor === BigInt(0) ? 0 : Number(minor) * (negative ? -1 : 1);
}

/** Normalize two explicit bank date formats; do not infer locales or truncate timestamps. */
export function parseBankDate(value: unknown): string | null {
  if (typeof value !== 'string' || /[\r\n\t]/u.test(value)) return null;
  const text = value.trim();
  const local = /^(\d{2})\.(\d{2})\.(\d{4})$/u.exec(text);
  const date = local ? `${local[3]}-${local[2]}-${local[1]}` : text;
  return date.startsWith('0000-') ? null : houseAttentionDate(date);
}

function sniffDelimiter(text: string): { delimiter: BankCsvDelimiter | null; problem?: BankCsvIssue } {
  const counts = new Map<BankCsvDelimiter, number>(delimiters.map(value => [value, 0]));
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '"') {
      if (quoted && text[index + 1] === '"') { index++; continue; }
      quoted = !quoted;
    } else if (!quoted) {
      if (char === '\r' || char === '\n') break;
      if (counts.has(char as BankCsvDelimiter)) counts.set(char as BankCsvDelimiter, counts.get(char as BankCsvDelimiter)! + 1);
    }
  }
  if (quoted) return { delimiter: null, problem: issue('CSV_QUOTE', 'В заголовке не закрыта кавычка.', 1) };
  const maximum = Math.max(...counts.values());
  if (!maximum) return { delimiter: null, problem: issue('DELIMITER_NOT_FOUND', 'Не удалось определить разделитель колонок. Выберите запятую, точку с запятой или табуляцию.') };
  const winners = delimiters.filter(value => counts.get(value) === maximum);
  if (winners.length !== 1) return { delimiter: null, problem: issue('AMBIGUOUS_DELIMITER', 'В заголовке несколько возможных разделителей. Выберите разделитель явно.') };
  return { delimiter: winners[0] };
}

function readRecords(text: string, delimiter: BankCsvDelimiter): { records: BankCsvRecord[]; problem?: BankCsvIssue; truncated: boolean } {
  const records: BankCsvRecord[] = [];
  let cells: string[] = [], value = '', quoted = false, afterQuote = false, line = 1, recordLine = 1;
  const finishField = () => { cells.push(value); value = ''; afterQuote = false; };
  const finishRecord = () => { finishField(); records.push({ rowNumber: recordLine, cells }); cells = []; };
  const fail = (code: string, message: string, truncated = false) => ({ records, problem: issue(code, message, recordLine), truncated });
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') { value += '"'; index++; }
        else { quoted = false; afterQuote = true; }
      } else if (char === '\r' || char === '\n') {
        value += char;
        if (char === '\r' && text[index + 1] === '\n') { value += '\n'; index++; }
        line++;
      } else value += char;
    } else if (afterQuote && char !== delimiter && char !== '\r' && char !== '\n') {
      return fail('CSV_QUOTE', 'После закрывающей кавычки допускаются только разделитель, перевод строки или конец файла.');
    } else if (char === '"') {
      if (value !== '') return fail('CSV_QUOTE', 'Кавычка внутри значения должна быть экранирована; заключите всё значение в двойные кавычки.');
      quoted = true;
    } else if (char === delimiter) {
      finishField();
      if (cells.length >= BANK_CSV_MAX_COLUMNS) return fail('COLUMN_LIMIT', `В CSV допускается не более ${BANK_CSV_MAX_COLUMNS} колонок.`);
    } else if (char === '\r' || char === '\n') {
      finishRecord();
      if (records.length > BANK_CSV_MAX_ROWS + 1) return fail('ROW_LIMIT', `В CSV больше ${BANK_CSV_MAX_ROWS} строк операций. Разделите выписку на части.`, true);
      if (char === '\r' && text[index + 1] === '\n') index++;
      line++; recordLine = line;
    } else value += char;
    if (value.length > MAX_CELL_LENGTH) return fail('CELL_LIMIT', `Одно значение CSV не должно превышать ${MAX_CELL_LENGTH} символов.`);
  }
  if (quoted) return fail('CSV_QUOTE', 'Кавычка в строке операции не закрыта.');
  if (value !== '' || cells.length || afterQuote) finishRecord();
  if (records.length > BANK_CSV_MAX_ROWS + 1) return fail('ROW_LIMIT', `В CSV больше ${BANK_CSV_MAX_ROWS} строк операций. Разделите выписку на части.`, true);
  return { records, truncated: false };
}

/** A strict, bounded inspection. Blank data records are retained and rejected, not silently discarded. */
export function inspectBankCsv(input: unknown, delimiterChoice: unknown = 'auto'): BankCsvInspection {
  const result: BankCsvInspection = { delimiter: null, headers: [], records: [], issues: [], rowCount: 0, byteLength: 0, truncated: false, canMap: false };
  const reject = (problem: BankCsvIssue) => { result.issues.push(problem); return result; };
  if (typeof input !== 'string') return reject(issue('INVALID_INPUT', 'Передайте содержимое CSV текстом.'));
  if (input.length > BANK_CSV_MAX_BYTES) return reject(issue('FILE_TOO_LARGE', 'CSV превышает ограничение 1 МиБ.'));
  result.byteLength = new TextEncoder().encode(input).byteLength;
  if (result.byteLength > BANK_CSV_MAX_BYTES) return reject(issue('FILE_TOO_LARGE', 'CSV превышает ограничение 1 МиБ.'));
  const text = input.replace(/^\uFEFF/u, '');
  if (/[\uFFFD\uFEFF\uD800-\uDFFF]/u.test(text) || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(text)) {
    return reject(issue('ENCODING', 'CSV содержит повреждённый текст или недопустимые управляющие символы. Проверьте кодировку UTF-8.'));
  }
  if (!text.trim()) return reject(issue('EMPTY_FILE', 'CSV пустой. Нужны заголовок и строки операций.'));
  if (delimiterChoice !== 'auto' && !delimiters.includes(delimiterChoice as BankCsvDelimiter)) return reject(issue('INVALID_DELIMITER', 'Допустимы запятая, точка с запятой и табуляция.'));
  if (delimiterChoice === 'auto') {
    const detected = sniffDelimiter(text);
    if (detected.problem) return reject(detected.problem);
    result.delimiter = detected.delimiter;
  } else result.delimiter = delimiterChoice as BankCsvDelimiter;
  const parsed = readRecords(text, result.delimiter!);
  result.truncated = parsed.truncated;
  if (parsed.problem) result.issues.push(parsed.problem);
  const [header, ...records] = parsed.records;
  if (!header) return reject(issue('NO_HEADER', 'Не удалось прочитать заголовок CSV.', 1));
  result.headers = header.cells.map(cell => cell.trim());
  result.records = records;
  result.rowCount = records.length;
  if (result.headers.some(name => !name)) result.issues.push(issue('EMPTY_HEADER', 'Каждая колонка должна иметь название.', header.rowNumber, 'headers'));
  if (result.headers.some(name => name.length > MAX_HEADER_LENGTH)) result.issues.push(issue('HEADER_LENGTH', `Название колонки не должно превышать ${MAX_HEADER_LENGTH} символов.`, header.rowNumber, 'headers'));
  if (header.cells.some(name => /[\r\n\t]/u.test(name))) result.issues.push(issue('HEADER_CONTROL', 'Название колонки должно быть одной строкой без табуляции.', header.rowNumber, 'headers'));
  const canonicalHeaders = result.headers.map(name => name.normalize('NFKC').toLowerCase());
  if (new Set(canonicalHeaders).size !== canonicalHeaders.length) result.issues.push(issue('DUPLICATE_HEADER', 'Названия колонок не должны повторяться, включая различия только в регистре.', header.rowNumber, 'headers'));
  if (!records.length && !parsed.problem) result.issues.push(issue('NO_ROWS', 'В CSV нет строк операций.'));
  // Row-width mistakes do not prevent choosing columns or inspecting other rows.
  result.canMap = result.issues.length === 0;
  for (const record of records) if (record.cells.length !== result.headers.length) {
    result.issues.push(issue('COLUMN_COUNT', `В строке ${record.cells.length} значений при ${result.headers.length} колонках. Проверьте разделители и кавычки.`, record.rowNumber));
  }
  return result;
}

function checkedMapping(value: unknown, columnCount: number, issues: BankCsvIssue[]): BankCsvMapping | null {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    issues.push(issue('MAPPING', 'Выберите соответствие колонок выписки.')); return null;
  }
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).some(key => !mappingFields.includes(key as MappingField))) {
    issues.push(issue('MAPPING', 'Сопоставление содержит неизвестное поле.')); return null;
  }
  const mapping: Partial<Record<MappingField, number>> = {}, used = new Set<number>();
  for (const field of mappingFields) {
    const column = raw[field];
    if (column === null || column === undefined) continue;
    if (typeof column !== 'number' || !Number.isSafeInteger(column) || column < 0 || column >= columnCount) {
      issues.push(issue('MAPPING', 'Выберите существующую колонку.', null, field)); continue;
    }
    if (used.has(column)) issues.push(issue('MAPPING', 'Одна колонка не может использоваться для нескольких полей.', null, field));
    used.add(column); mapping[field] = column;
  }
  if (mapping.date === undefined) issues.push(issue('MAPPING', 'Выберите колонку даты операции.', null, 'date'));
  if (mapping.amount !== undefined) {
    if (mapping.debit !== undefined || mapping.credit !== undefined) issues.push(issue('MAPPING', 'Используйте сумму со знаком либо отдельные колонки списания и поступления.', null, 'amount'));
  } else if (mapping.debit === undefined || mapping.credit === undefined) issues.push(issue('MAPPING', 'Выберите сумму со знаком либо обе колонки списания и поступления.', null, 'amount'));
  return issues.some(problem => problem.code === 'MAPPING') ? null : mapping as BankCsvMapping;
}

/** A failed preview is never importable, even when some of its rows normalize successfully. */
export function previewBankCsv(input: unknown, mappingInput: unknown, delimiterChoice: unknown = 'auto'): BankCsvPreview {
  const inspection = inspectBankCsv(input, delimiterChoice), issues = [...inspection.issues], rows: NormalizedBankRow[] = [];
  const summary: BankCsvSummary = { sourceRowCount: inspection.rowCount, validRowCount: 0, invalidRowCount: inspection.rowCount,
    creditsMinor: null, debitsMinor: null, netMinor: null, firstDate: null, lastDate: null };
  const result: BankCsvPreview = { delimiter: inspection.delimiter, headers: inspection.headers, rows, issues, summary, canImport: false };
  if (!inspection.canMap) return result;
  const mapping = checkedMapping(mappingInput, inspection.headers.length, issues);
  if (!mapping) return result;
  for (const record of inspection.records) {
    if (record.cells.length !== inspection.headers.length) continue;
    const before = issues.length;
    const add = (code: string, message: string, field: string) => issues.push(issue(code, message, record.rowNumber, field));
    const bookingDate = parseBankDate(record.cells[mapping.date]);
    if (!bookingDate) add('DATE', 'Укажите существующую дату в формате ГГГГ-ММ-ДД или ДД.ММ.ГГГГ.', 'date');
    let amountMinor: number | null = null, direction: NormalizedBankRow['direction'] = 'credit';
    if (mapping.amount !== undefined && mapping.amount !== null) {
      const signed = parseBankMoneyMinor(record.cells[mapping.amount]);
      if (signed === null) add('AMOUNT', 'Сумма должна быть точным числом с не более чем двумя дробными знаками; группировка тысяч допускается пробелами.', 'amount');
      else { amountMinor = Math.abs(signed); direction = signed < 0 ? 'debit' : 'credit'; }
    } else {
      const debitText = record.cells[mapping.debit!], creditText = record.cells[mapping.credit!];
      const debit = blankMoneyCell(debitText) ? 0 : parseBankMoneyMinor(debitText, { allowNegative: false });
      const credit = blankMoneyCell(creditText) ? 0 : parseBankMoneyMinor(creditText, { allowNegative: false });
      if (debit === null) add('AMOUNT', 'Списание должно быть неотрицательной суммой с не более чем двумя дробными знаками.', 'debit');
      if (credit === null) add('AMOUNT', 'Поступление должно быть неотрицательной суммой с не более чем двумя дробными знаками.', 'credit');
      if (debit !== null && credit !== null) {
        if (debit > 0 && credit > 0) add('DEBIT_CREDIT', 'В одной операции нельзя одновременно указать списание и поступление.', 'amount');
        else { amountMinor = debit || credit; direction = debit > 0 ? 'debit' : 'credit'; }
      }
    }
    if (amountMinor === 0) add('ZERO_AMOUNT', 'Строка операции должна содержать ненулевую сумму.', 'amount');
    const referenceRaw = mapping.reference === undefined || mapping.reference === null ? '' : record.cells[mapping.reference];
    const reference = referenceRaw.trim();
    const description = mapping.description === undefined || mapping.description === null ? '' : record.cells[mapping.description].trim();
    if (reference.length > BANK_CSV_MAX_REFERENCE_LENGTH) add('REFERENCE_LENGTH', `Реквизит операции не должен превышать ${BANK_CSV_MAX_REFERENCE_LENGTH} символов.`, 'reference');
    if (/[\r\n\t]/u.test(referenceRaw)) add('REFERENCE_CONTROL', 'Реквизит операции должен быть одной строкой без табуляции.', 'reference');
    if (description.length > BANK_CSV_MAX_DESCRIPTION_LENGTH) add('DESCRIPTION_LENGTH', `Описание не должно превышать ${BANK_CSV_MAX_DESCRIPTION_LENGTH} символов.`, 'description');
    const balanceText = mapping.balance === undefined || mapping.balance === null ? '' : record.cells[mapping.balance];
    const balanceBlank = blankMoneyCell(balanceText);
    const balanceMinor = balanceBlank ? null : parseBankMoneyMinor(balanceText);
    if (!balanceBlank && balanceMinor === null) add('BALANCE', 'Остаток должен быть точным числом с не более чем двумя дробными знаками.', 'balance');
    if (issues.length === before) rows.push({ rowNumber: record.rowNumber, bookingDate: bookingDate!, direction, amountMinor: amountMinor!, reference, description, balanceMinor });
  }
  summary.validRowCount = rows.length;
  summary.invalidRowCount = inspection.rowCount - rows.length;
  let credits = BigInt(0), debits = BigInt(0);
  for (const row of rows) if (row.direction === 'credit') credits += BigInt(row.amountMinor); else debits += BigInt(row.amountMinor);
  const safe = BigInt(Number.MAX_SAFE_INTEGER);
  if (credits > safe || debits > safe) issues.push(issue('TOTAL_OVERFLOW', 'Итоги выписки превышают безопасную точность расчёта. Разделите период выписки.'));
  result.canImport = issues.length === 0 && rows.length > 0 && rows.length === inspection.rowCount;
  if (result.canImport) {
    summary.creditsMinor = Number(credits); summary.debitsMinor = Number(debits); summary.netMinor = Number(credits - debits);
    const dates = rows.map(row => row.bookingDate).sort(); summary.firstDate = dates[0]; summary.lastDate = dates[dates.length - 1];
  }
  return result;
}
