import type { Mutation, WorkspaceMeta, WorkspaceState } from './contracts.ts';

export type PersonalNoticeReadAction = 'inbox.read' | 'governance.inbox.read' | 'request.inbox.read' | 'mandate.inbox.read' | 'incident.read';
export interface PersonalNotice {
  id: string; key: string; category: 'work' | 'governance' | 'request' | 'mandate' | 'incident'; categoryLabel: string;
  recordId: string; entityId: string; title: string; detail: string; at: string;
  readAt: string | null; severity: 'info' | 'warning' | 'danger' | 'success';
  dueDate?: string | null; actionable: boolean; readAction: PersonalNoticeReadAction;
}

/** Combines already authorized server projections; never derives recipients or new access. */
export function personalInbox(state: WorkspaceState, meta: WorkspaceMeta): PersonalNotice[] {
  const works = new Set(state.works.map(item => item.id));
  const instructions = new Set((state.governanceInstructions || []).map(item => item.id));
  const requests = new Set((state.requests || []).map(item => item.id));
  const mandates = new Set((state.mandates || []).map(item => item.id));
  const result: PersonalNotice[] = [
    ...(meta.cityIncidents?.inbox.items || []).map(item=>({...item,key:`incident:${item.id}`,category:'incident' as const,categoryLabel:'Инцидент',recordId:item.incidentId,readAction:'incident.read' as const})),
    ...(meta.workInbox?.items || []).filter(item => works.has(item.workId)).map(item => ({
      ...item, key: `work:${item.id}`, category: 'work' as const, categoryLabel: 'Работа',
      recordId: item.workId, readAction: 'inbox.read' as const,
    })),
    ...(meta.governance?.inbox.items || []).filter(item => instructions.has(item.instructionId)).map(item => ({
      ...item, key: `governance:${item.id}`, category: 'governance' as const, categoryLabel: 'Поручение',
      recordId: item.instructionId, readAction: 'governance.inbox.read' as const, actionable: true,
    })),
    ...(meta.requests?.inbox.items || []).filter(item => requests.has(item.requestId)).map(item => ({
      ...item, key: `request:${item.id}`, category: 'request' as const, categoryLabel: 'Обращение',
      recordId: item.requestId, readAction: 'request.inbox.read' as const,
    })),
    ...(meta.mandates?.inbox.items || []).filter(item => mandates.has(item.mandateId)).map(item => ({
      ...item, key: `mandate:${item.id}`, category: 'mandate' as const, categoryLabel: 'Полномочия',
      recordId: item.mandateId, readAction: 'mandate.inbox.read' as const,
    })),
  ];
  const priority = { danger: 0, warning: 1, info: 2, success: 3 };
  return result.sort((a, b) => Number(!!a.readAt) - Number(!!b.readAt)
    || priority[a.severity] - priority[b.severity] || b.at.localeCompare(a.at) || a.key.localeCompare(b.key));
}

/** Incident items are a bounded preview; their authorized server count covers every page. */
export function personalUnreadCount(state: WorkspaceState, meta: WorkspaceMeta): number {
  const notices = personalInbox(state, meta);
  return notices.filter(item => item.category !== 'incident' && !item.readAt).length
    + (meta.cityIncidents?.inbox.unreadCount ?? notices.filter(item => item.category === 'incident' && !item.readAt).length);
}

/** A narrow client capability check; every operation is independently authorized by the server. */
export function maySendRequestMutation(meta: WorkspaceMeta, mutation: Mutation): boolean {
  if (mutation.action === 'request.submit') return !!meta.requests?.createEntityIds.includes(mutation.input.entityId);
  if (mutation.action === 'request.inbox.read') return !!meta.requests?.inbox.items.some(item => item.id === mutation.id);
  const actions = {
    'request.assign': 'assign', 'request.basis.review': 'reviewBasis', 'request.info': 'requestInfo',
    'request.supplement': 'supplement', 'request.respond': 'respond', 'request.close': 'close', 'request.reopen': 'reopen',
  } as const;
  if (!(mutation.action in actions) || !('id' in mutation) || typeof mutation.id !== 'string') return false;
  const action = mutation.action as keyof typeof actions;
  return !!meta.requests?.permissions[mutation.id]?.[actions[action]];
}
