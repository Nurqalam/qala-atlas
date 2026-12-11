import type { Mutation, WorkspaceMeta } from './contracts.ts';
import type { MandateInput, MandatePermissions } from './mandate-contracts.ts';

/** Changing the basis explicitly removes a power-of-attorney-only date. */
export function withMandateBasisKind(input: MandateInput, basisKind: MandateInput['basisKind']): MandateInput {
  return { ...input, basisKind, parentPowerEndsOn: basisKind === 'power_of_attorney' ? input.parentPowerEndsOn : null };
}

/** A negative return and a positive check have different server capabilities. */
export function mandateReviewDecisions(permission?: MandatePermissions): Array<'returned' | 'checked'> {
  return [...(permission?.returnMaterials === true ? ['returned' as const] : []), ...(permission?.checkMaterials === true ? ['checked' as const] : [])];
}

/** Client affordance only: the server independently checks every action and current membership. */
export function maySendMandateMutation(meta: WorkspaceMeta, mutation: Mutation): boolean {
  if (mutation.action === 'mandate.create') {
    const input = mutation.input, owner = meta.isOwner === true || meta.role === 'owner';
    return !!input.houseIds.length && input.houseIds.every(id => meta.mandates?.createHouseIds.includes(id))
      && (owner || input.subjectId === meta.currentParticipantId && input.organizationId === meta.organizationId);
  }
  if (mutation.action === 'mandate.inbox.read') return !!meta.mandates?.inbox.items.some(item => item.id === mutation.id);
  if (mutation.action === 'mandate.review') return mandateReviewDecisions(meta.mandates?.permissions[mutation.id]).includes(mutation.decision);
  const permissions = { 'mandate.update': 'edit', 'mandate.submit': 'submit', 'mandate.review': 'review', 'mandate.terminate': 'terminate' } as const;
  if (!(mutation.action in permissions) || !('id' in mutation) || typeof mutation.id !== 'string') return false;
  return !!meta.mandates?.permissions[mutation.id]?.[permissions[mutation.action as keyof typeof permissions]];
}
