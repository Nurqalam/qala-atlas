import type { WorkspaceState } from './contracts.ts';

export interface EstimateLineSummary {
  id: string;
  name: string;
  quantity: number | null;
  unit: string | null;
  unitPrice: number | null;
  recordedTotal: number | null;
  baseTotal: number | null;
  taxTreatment: string | null;
  issues: string[];
}

export interface EstimateSummary {
  estimateId: string;
  title: string;
  currency: string | null;
  lineCount: number;
  archivedLineCount: number;
  documentTotal: number | null;
  recordedTotal: number | null;
  /** Sum of document line amounts minus the total entered from the document. */
  difference: number | null;
  /** Quantity × unit price, rounded per line; taxTreatment is never interpreted. */
  calculatedBaseTotal: number | null;
  recordedLines: number;
  calculatedLines: number;
  period: { from: string | null; to: string | null; status: 'not_set' | 'complete' | 'partial' | 'invalid' };
  issues: string[];
  lines: EstimateLineSummary[];
}

const maxCents = BigInt(100_000_000_000_000); // Same 1e12 amount ceiling as financial operations.
const zero = BigInt(0), two = BigInt(2), ten = BigInt(10), hundred = BigInt(100);
const missing = (value: unknown) => value === undefined || value === null || value === '';
const text = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value.trim() : null;
const nonnegative = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** Parse the decimal spelling supplied by JavaScript, including small scientific values. */
function decimal(value: number): { value: bigint; scale: number } {
  const parts = String(value).match(/^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i)!;
  const fraction = parts[2] || '';
  const scale = fraction.length - Number(parts[3] || 0);
  const digits = BigInt(parts[1] + fraction);
  return scale < 0 ? { value: digits * ten ** BigInt(-scale), scale: 0 } : { value: digits, scale };
}

function documentCents(value: unknown): bigint | null {
  if (!nonnegative(value)) return null;
  const parsed = decimal(value);
  const numerator = parsed.value * hundred;
  const denominator = ten ** BigInt(parsed.scale);
  if (numerator % denominator !== zero) return null;
  const cents = numerator / denominator;
  return cents <= maxCents ? cents : null;
}

function baseCents(quantity: unknown, price: unknown): bigint | null {
  if (!nonnegative(quantity) || !nonnegative(price)) return null;
  const q = decimal(quantity), p = decimal(price);
  const numerator = q.value * p.value * hundred;
  const denominator = ten ** BigInt(q.scale + p.scale);
  const cents = (numerator * two + denominator) / (denominator * two);
  return cents <= maxCents ? cents : null;
}

const amount = (cents: bigint | null) => cents === null ? null : Number(cents) / 100;
function completeSum(values: Array<bigint | null>): bigint | null {
  if (!values.length || values.some(value => value === null)) return null;
  const sum = values.reduce<bigint>((total, value) => total + value!, zero);
  return sum <= maxCents ? sum : null;
}

function date(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : null;
}

/** A derived review of direct estimate positions. It never writes totals or interprets taxes. */
export function getEstimateSummary(state: Pick<WorkspaceState, 'entities'>, estimateId: string): EstimateSummary | null {
  const estimate = state.entities.find(entity => entity.id === estimateId && entity.typeId === 'hop_estimate');
  if (!estimate) return null;
  const positions = state.entities.filter(entity => entity.parentId === estimate.id && entity.typeId === 'hop_estimate_line');
  const active = positions.filter(entity => entity.status !== 'archived');
  const issues: string[] = [];
  const recorded: Array<bigint | null> = [], bases: Array<bigint | null> = [];
  const lines = active.map(entity => {
    const data = entity.data;
    const errors: string[] = [];
    const lineCents = documentCents(data.lineTotal);
    const computed = baseCents(data.quantity, data.unitPrice);
    if (!missing(data.quantity) && !nonnegative(data.quantity)) errors.push('Количество должно быть конечным неотрицательным числом.');
    if (!missing(data.unitPrice) && !nonnegative(data.unitPrice)) errors.push('Цена должна быть конечным неотрицательным числом.');
    if (!missing(data.lineTotal) && lineCents === null) errors.push('Сумма строки должна быть неотрицательной, в допустимом диапазоне и с точностью до копеек.');
    if (nonnegative(data.quantity) && nonnegative(data.unitPrice) && computed === null) errors.push('Расчётная сумма строки превышает допустимый диапазон.');
    recorded.push(lineCents); bases.push(computed);
    return {
      id: entity.id, name: entity.name, quantity: nonnegative(data.quantity) ? data.quantity : null,
      unit: text(data.unit), unitPrice: nonnegative(data.unitPrice) ? data.unitPrice : null,
      recordedTotal: amount(lineCents), baseTotal: amount(computed), taxTreatment: text(data.taxTreatment), issues: errors,
    } satisfies EstimateLineSummary;
  });
  const total = documentCents(estimate.data.documentTotal);
  if (!missing(estimate.data.documentTotal) && total === null) issues.push('Итог документа должен быть неотрицательным, в допустимом диапазоне и с точностью до копеек.');
  const recordedSum = completeSum(recorded), baseSum = completeSum(bases);
  if (recorded.length && recorded.every(value => value !== null) && recordedSum === null) issues.push('Сумма строк документа превышает допустимый диапазон.');
  if (bases.length && bases.every(value => value !== null) && baseSum === null) issues.push('Общая расчётная база превышает допустимый диапазон.');

  const from = date(estimate.data.periodFrom), to = date(estimate.data.periodTo);
  const invalidDate = (!missing(estimate.data.periodFrom) && !from) || (!missing(estimate.data.periodTo) && !to);
  const invalidOrder = !!(from && to && from > to);
  const periodStatus = invalidDate || invalidOrder ? 'invalid' : from && to ? 'complete' : from || to ? 'partial' : 'not_set';
  if (invalidDate) issues.push('Период содержит некорректную календарную дату.');
  if (invalidOrder) issues.push('Окончание периода раньше начала.');

  return {
    estimateId: estimate.id, title: estimate.name, currency: text(estimate.data.currency),
    lineCount: active.length, archivedLineCount: positions.length - active.length,
    documentTotal: amount(total), recordedTotal: amount(recordedSum),
    difference: total !== null && recordedSum !== null ? amount(recordedSum - total) : null,
    calculatedBaseTotal: amount(baseSum), recordedLines: recorded.filter(value => value !== null).length,
    calculatedLines: bases.filter(value => value !== null).length,
    period: { from, to, status: periodStatus }, issues, lines,
  };
}
