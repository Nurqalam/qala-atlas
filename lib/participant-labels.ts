import type { WorkspaceState } from './contracts.ts';

/** Membership id → organization id of the current workspace. Server context only; no emails or principals. */
export type ParticipantOrganizations = Readonly<Record<string, string>>;

/** The organization name for an assigned membership, or the stored label when it is unknown or not readable. */
export function participantLabel(id: string | null, stored: string | null, organizations: ParticipantOrganizations | undefined, names: ReadonlyMap<string, string>): string | null {
  if (!organizations || !id || !stored || !Object.hasOwn(organizations, id)) return stored;
  return names.get(organizations[id]) || stored;
}

/**
 * An assignment stores the account email as the participant's label. Readers of a work or a request
 * expect the organization («КСК «Каспий-Тест»»), so the reply names it instead, but only for an
 * organization whose name this reader already receives. Hidden participants stay hidden; stored
 * records and exports keep the original label.
 */
export function labelAssignedOrganizations(state: WorkspaceState, organizations: ParticipantOrganizations | undefined, names: ReadonlyMap<string, string>): WorkspaceState {
  if (!organizations || !names.size) return state;
  const label = (id: string | null, stored: string | null) => participantLabel(id, stored, organizations, names);
  let changed = false;
  const works = state.works.map(work => {
    const value = work.responsibility;
    if (!value || value.participantsRestricted) return work;
    const executorLabel = label(value.executorId, value.executorLabel);
    const reviewerLabel = label(value.reviewerId, value.reviewerLabel);
    const reviewerDeputyLabel = label(value.reviewerDeputyId, value.reviewerDeputyLabel);
    if (executorLabel === value.executorLabel && reviewerLabel === value.reviewerLabel && reviewerDeputyLabel === value.reviewerDeputyLabel) return work;
    changed = true;
    return { ...work, responsibility: { ...value, executorLabel, reviewerLabel, reviewerDeputyLabel } };
  });
  const requests = state.requests?.map(request => {
    const assigneeLabel = label(request.assigneeId, request.assigneeLabel);
    let historyChanged = false;
    const history = request.history.map(entry => {
      const entryLabel = entry.assigneeLabel ? label(entry.assigneeId ?? null, entry.assigneeLabel) : null;
      if (!entryLabel || entryLabel === entry.assigneeLabel) return entry;
      historyChanged = true;
      return { ...entry, assigneeLabel: entryLabel };
    });
    if (assigneeLabel === request.assigneeLabel && !historyChanged) return request;
    changed = true;
    return { ...request, assigneeLabel, history };
  });
  return changed ? { ...state, works, ...(requests ? { requests } : {}) } : state;
}
