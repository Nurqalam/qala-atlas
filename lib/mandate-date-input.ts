import type { MandateInput } from './mandate-contracts.ts';

/** Initial DOM values are captured once per form, never replaced by live refreshes. */
export function mandateDateDefaults(input: Pick<MandateInput, 'basisDate' | 'validFrom' | 'validTo' | 'parentPowerEndsOn'>) {
  return { basisDate: input.basisDate, validFrom: input.validFrom, validTo: input.validTo || '', parentPowerEndsOn: input.parentPowerEndsOn || '' };
}

/** Native date controls retain their partially entered segments in the DOM. */
export function mandateDateInputValue(input: { value: string; validity: { valid: boolean } }): string {
  return input.validity.valid ? input.value : '';
}
