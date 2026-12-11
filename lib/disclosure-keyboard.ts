import type { KeyboardEvent } from 'react';

/** Close an open disclosure and return keyboard focus to its control. */
export function closeDetailsOnEscape(event: KeyboardEvent<HTMLDetailsElement>) {
  if (event.key !== 'Escape' || !event.currentTarget.open || event.defaultPrevented) return;
  event.preventDefault();
  event.stopPropagation();
  const details = event.currentTarget;
  details.open = false;
  details.querySelector<HTMLElement>('summary')?.focus();
}
