import type { InboxReceipt, Mutation, WorkEvent, WorkInbox, WorkInboxItem, WorkOrder, WorkspaceState } from './contracts.ts';
import type { WorkspaceSession } from './membership-contracts.ts';
import { ApiError } from './api-error.ts';
import { currentParticipantId, executionParticipantAllowed, reviewParticipantAllowed } from './work-participants.ts';
import { mayOperateWork, mayReviewWork, permitted, workPermissions } from './workspace-policy.ts';

export const WORK_DUE_SOON_DAYS = 7;

export function aktauCalendarDay(now: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Aqtau', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
}

function assignedRecipients(work: WorkOrder, stage: 'execution' | 'review' | 'all'): string[] {
  const responsibility = work.responsibility;
  if (!responsibility) return ['owner'];
  const ids = stage === 'execution' ? [responsibility.executorId] : stage === 'review' ? [responsibility.reviewerId, responsibility.reviewerDeputyId] : [responsibility.executorId, responsibility.reviewerId, responsibility.reviewerDeputyId];
  return [...new Set(ids.filter((id): id is string => !!id))];
}

/** Called inside the same workspace CAS as the work/report change. It does not increment revision. */
export function appendWorkEvent(previous: WorkspaceState, next: WorkspaceState, mutation: Mutation, now: string): WorkspaceState {
  let kind: WorkEvent['kind'] | undefined;
  let workId: string | undefined;
  let recipients: string[] = [];
  if (mutation.action === 'work.assign') { kind = 'assigned'; workId = mutation.id; }
  else if (mutation.action === 'work-report.submit' || mutation.action === 'work-report.review') {
    workId = next.workReports?.find(report => report.id === mutation.id)?.workId;
    kind = mutation.action === 'work-report.submit' ? 'submitted' : mutation.decision === 'return' ? 'returned' : 'accepted';
  } else if (mutation.action === 'work.update' && ['acceptance', 'completed'].includes(mutation.status)) {
    workId = mutation.id; kind = mutation.status === 'acceptance' ? 'submitted' : 'accepted';
  } else if (mutation.action === 'work.revise' && Object.hasOwn(mutation.patch, 'dueDate')) {
    const before = previous.works.find(work => work.id === mutation.id);
    const after = next.works.find(work => work.id === mutation.id);
    if (before?.responsibility && after && before.dueDate !== after.dueDate) { kind = 'assigned'; workId = mutation.id; }
  }
  const work = next.works.find(item => item.id === workId);
  if (!kind || !work) return next;
  recipients = assignedRecipients(work, kind === 'submitted' ? 'review' : kind === 'returned' ? 'execution' : 'all');
  if (kind === 'assigned') {
    const old = previous.works.find(item => item.id === workId);
    if (old?.responsibility) recipients.push(...assignedRecipients(old, 'all'));
  }
  recipients = [...new Set(recipients)];
  if (!recipients.length) return next;
  const events = next.workEvents || [];
  if (events.some(event => event.workId === work.id && event.workVersion === work.version && event.kind === kind)) return next;
  return { ...next, workEvents: [...events, { id: `notice-${crypto.randomUUID()}`, entityId: work.entityId, workId: work.id, kind, recipientIds: recipients, at: now, workVersion: work.version }] };
}

const eventDetails: Record<WorkEvent['kind'], string> = {
  assigned: 'Обновлены ответственные или сроки задания. Откройте работу и проверьте назначение.',
  submitted: 'Отчёт передан на проверку. Проверьте результат и сохраните решение.',
  returned: 'Отчёт возвращён с замечаниями. Откройте работу, внесите исправления и отправьте повторно.',
  accepted: 'Результат работы принят. Решение и представленные версии сохранены.',
};
const historicalDetails: Record<WorkEvent['kind'], string> = {
  assigned: 'Изменение ответственных или сроков сохранено в истории задания.',
  submitted: 'Отчёт был передан на проверку. Событие сохранено в истории работы.',
  returned: 'Отчёт был возвращён с замечаниями. Подача и замечания сохранены в истории.',
  accepted: eventDetails.accepted,
};

/** Only a current recipient with current work access receives an item. No stored payload is trusted for titles. */
export function workInbox(state: WorkspaceState, session: WorkspaceSession, now = new Date().toISOString()): WorkInbox {
  const participant = currentParticipantId(session);
  const output: WorkInbox = { items: [], unreadCount: 0, generatedAt: now };
  if (!participant) return output;
  const rights = workPermissions(state, session, now);
  const visibleWorks = new Map(state.works.filter(work => permitted(state, session, work.entityId, 'works', 'read', now) && (!work.serviceId || permitted(state, session, work.serviceId, 'utilities', 'read', now))).map(work => [work.id, work]));
  const receipts = new Map((state.inboxReceipts || []).filter(receipt => receipt.participantId === participant).map(receipt => [receipt.notificationId, receipt.readAt]));
  const items: WorkInboxItem[] = [];
  const seen = new Set<string>();
  const latest = new Map<string, number>();
  for (const event of state.workEvents || []) latest.set(`${event.workId}:${event.kind}`, Math.max(latest.get(`${event.workId}:${event.kind}`) || 0, event.workVersion));
  for (const event of state.workEvents || []) {
    if (!event.recipientIds.includes(participant) || seen.has(event.id)) continue;
    const work = visibleWorks.get(event.workId);
    if (!work || work.entityId !== event.entityId) continue;
    const executor = executionParticipantAllowed(session, work) && mayOperateWork(state, session, work, now);
    const reviewer = reviewParticipantAllowed(session, work) && mayReviewWork(state, session, work, now);
    const currentEvent = latest.get(`${event.workId}:${event.kind}`) === event.workVersion;
    const actionable = currentEvent && (event.kind === 'submitted' ? work.status === 'acceptance' && reviewer && !!rights[work.id]?.review : event.kind === 'returned' ? work.status === 'in_progress' && executor : event.kind === 'assigned' ? (['planned', 'in_progress'].includes(work.status) && executor || work.status === 'acceptance' && reviewer) : false);
    items.push({ id: event.id, workId: work.id, entityId: work.entityId, kind: event.kind, title: work.title, detail: actionable ? eventDetails[event.kind] : historicalDetails[event.kind], at: event.at, readAt: receipts.get(event.id) || null, actionable, severity: event.kind === 'returned' ? 'warning' : event.kind === 'accepted' ? 'success' : 'info' });
    seen.add(event.id);
  }
  const today = aktauCalendarDay(now);
  const horizon = new Date(Date.parse(`${today}T12:00:00Z`) + WORK_DUE_SOON_DAYS * 86_400_000).toISOString().slice(0, 10);
  for (const work of visibleWorks.values()) {
    // Personal due items are based on explicit assignments; legacy work stays in the common queue.
    if (!work.responsibility || work.status === 'completed') continue;
    const isExecutor = work.responsibility.executorId === participant && mayOperateWork(state, session, work, now);
    const isReviewer = [work.responsibility.reviewerId, work.responsibility.reviewerDeputyId].includes(participant) && mayReviewWork(state, session, work, now);
    const review = work.status === 'acceptance';
    const dueDate = review ? isReviewer ? work.responsibility.reviewDueDate : null : isExecutor ? work.dueDate : null;
    if (!dueDate || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || dueDate > horizon) continue;
    const overdue = dueDate < today;
    const kind = review ? overdue ? 'review_overdue' : 'review_due_soon' : overdue ? 'overdue' : 'due_soon';
    const id = `due:${work.id}:${kind}:${dueDate}:${work.responsibility.updatedAt}`;
    const at = new Date(`${dueDate}T00:00:00+05:00`).toISOString();
    const detail = review ? overdue ? 'Срок проверки отчёта прошёл. Требуется решение ответственного.' : dueDate === today ? 'Срок проверки отчёта — сегодня.' : 'Приближается срок проверки отчёта.' : overdue ? 'Срок выполнения работы прошёл. Проверьте состояние и дальнейшие действия.' : dueDate === today ? 'Срок выполнения работы — сегодня.' : 'Приближается срок выполнения работы.';
    items.push({ id, workId: work.id, entityId: work.entityId, kind, title: work.title, detail, at, readAt: receipts.get(id) || null, actionable: review ? !!rights[work.id]?.review : true, dueDate, severity: overdue ? 'danger' : 'warning' });
  }
  const severityOrder = { danger: 0, warning: 1, info: 2, success: 3 };
  output.items = items.sort((a, b) => Number(!!a.readAt) - Number(!!b.readAt) || severityOrder[a.severity] - severityOrder[b.severity] || b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
  output.unreadCount = output.items.filter(item => !item.readAt).length;
  return output;
}

export function applyInboxRead(state: WorkspaceState, session: WorkspaceSession, mutation: Extract<Mutation, { action: 'inbox.read' }>, now = new Date().toISOString()): WorkspaceState {
  if (!mutation || typeof mutation !== 'object' || Array.isArray(mutation) || Object.keys(mutation).some(key => !['action', 'id', 'read'].includes(key)) || mutation.action !== 'inbox.read' || typeof mutation.id !== 'string' || !mutation.id || mutation.id.length > 400 || typeof mutation.read !== 'boolean') throw new ApiError(422, 'VALIDATION', 'Проверьте параметры уведомления.');
  const participantId = currentParticipantId(session);
  const item = workInbox(state, session, now).items.find(item => item.id === mutation.id);
  if (!item) throw new ApiError(404, 'INBOX_ITEM', 'Уведомление недоступно или больше не требует отображения.');
  const previous = state.inboxReceipts?.find(receipt => receipt.participantId === participantId && receipt.notificationId === mutation.id);
  if (!!previous?.readAt === mutation.read) return state;
  const receipt: InboxReceipt = { id: previous?.id || `receipt-${crypto.randomUUID()}`, entityId: item.entityId, participantId, notificationId: item.id, readAt: mutation.read ? now : null };
  return { ...state, revision: state.revision + 1, inboxReceipts: previous ? (state.inboxReceipts || []).map(old => old.id === previous.id ? receipt : old) : [...(state.inboxReceipts || []), receipt] };
}
