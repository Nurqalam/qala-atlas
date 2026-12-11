// Local integration only. Dispatch identities below are synthetic, never production credentials.
// Run with QALA_TEST_BASE=<exact managed preview loopback URL> node --experimental-strip-types tests/team-http-smoke.mjs.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { HOUSE_OPERATIONS_CATALOG_VERSION } from '../lib/house-operations-catalog.ts';

const base = process.env.QALA_TEST_BASE;
if (!base || !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) throw new Error('An explicit local loopback preview URL is required.');
const run = crypto.randomUUID();
const identity = name => ({ 'oai-authenticated-user-id': `team-qa-${name}-${run}`, 'oai-authenticated-user-email': `team-qa-${name}@qala.test` });
const owner = identity('owner'), executor = identity('executor'), reviewer = identity('reviewer'), deputy = identity('deputy'), colleague = identity('colleague');
let workspaceId = '';
const checks = [];
const check = (name, fn) => { fn(); checks.push({ name, result: 'PASS' }); console.log('PASS ' + name); };
async function request(path, who = owner, body, expected = 200) {
  const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { ...who, ...(workspaceId ? { 'X-Qala-Workspace': workspaceId } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json', Origin: base }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const result = await response.json();
  assert.equal(response.status, expected, `${path}: ${response.status} ${result.code || ''} ${result.error || ''}`);
  return result;
}
const mutate = (body, who = owner, expected = 200) => request('/api/workspace', who, body, expected);
const get = (who = owner) => request('/api/workspace', who);
const revokeMember = async id => {
  const access = await request('/api/access');
  const member = access.members.find(item => item.id === id);
  assert.ok(member, 'Current membership is present before revocation');
  return request('/api/access', owner, { action: 'member.revoke', id, expectedVersion: member.version });
};
let workspace = await get(); workspaceId = workspace.meta.workspaceId;
check('an isolated owner workspace and local storage are available', () => assert.match(workspaceId, /^ws_[a-f0-9]{32}$/));
workspace = await request('/api/house/schema', owner, { catalogVersion: HOUSE_OPERATIONS_CATALOG_VERSION, expectedRevision: workspace.state.revision });
const modules = ['overview', 'technical', 'utilities', 'condition', 'works', 'documents', 'history'];
for (const organizationId of ['org-manager', 'org-lift']) {
  workspace = await mutate({ action: 'organization.assign', version: 0, assignment: { organizationId, entityIds: ['building-18'], modules, validFrom: '2020-01-01T00:00:00.000Z', validTo: null, source: 'Локальная проверка команды v0.11' } });
}
const participantIds = new Map();
for (const [who, organizationId] of [[executor, 'org-manager'], [reviewer, 'org-lift'], [deputy, 'org-lift'], [colleague, 'org-manager']]) {
  const invitation = await request('/api/access', owner, { action: 'invitation.create', invitation: { email: who['oai-authenticated-user-email'], organizationId, role: 'manager', entityIds: ['building-18'], modules, validTo: null } });
  await request('/api/invitations/accept', who, { token: invitation.token });
  const member = await get(who);
  assert.equal(member.meta.organizationId, organizationId);
  assert.ok(member.meta.currentParticipantId && member.meta.currentParticipantId !== 'owner');
  participantIds.set(who, member.meta.currentParticipantId);
}
check('four personal memberships in two organizations retain separate identities', () => assert.equal(new Set(participantIds.values()).size, 4));
const serviceResponse = await mutate({ action: 'entity.create', entity: { typeId: 'hop_service_plan', name: 'Локальная проверка сервиса v0.11', parentId: 'building-18', description: 'Проверка маршрута сотрудников; обслуживание объекта не выполняется.', address: '', status: 'active', visibility: 'staff', data: { serviceName: 'Проверка маршрута сотрудников' }, source: 'Автоматическая локальная проверка' } }, executor);
const service = serviceResponse.state.entities.find(entity => entity.name === 'Локальная проверка сервиса v0.11');
assert.ok(service);
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Aqtau', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const reviewDueDate = new Date(Date.parse(today + 'T12:00:00Z') + 2 * 86_400_000).toISOString().slice(0, 10);
const created = await mutate({ action: 'work.create', work: { entityId: 'roof-18', serviceId: service.id, title: 'Команда: исполнение и проверка v0.11', description: 'Синтетическое задание локальной проверки', status: 'planned', priority: 'normal', contractorId: 'org-manager', dueDate: today, plannedAmount: null, actualAmount: 0, source: 'Автоматическая локальная проверка' } }, executor);
let work = created.state.works.find(item => item.title === 'Команда: исполнение и проверка v0.11');
assert.ok(work);
const workId = work.id;
const assignment = { executorId: participantIds.get(executor), reviewerId: participantIds.get(reviewer), reviewerDeputyId: participantIds.get(deputy), reviewDueDate };
const roster = await request('/api/work-team?workId=' + encodeURIComponent(workId));
check('the work roster contains eligible participants from both organizations', () => {
  for (const id of participantIds.values()) assert.ok(roster.participants.some(person => person.id === id));
  assert.equal(JSON.stringify(roster).includes('oai-authenticated-user-id'), false);
  assert.equal(roster.participants.find(person => person.id === participantIds.get(reviewer)).canExecute, false);
});
await mutate({ action: 'work.assign', id: workId, version: work.version, responsibility: { ...assignment, reviewerId: participantIds.get(executor) }, reason: 'Проверка запрета собственной приёмки' }, owner, 422);
const assigned = await mutate({ action: 'work.assign', id: workId, version: work.version, responsibility: assignment, reason: 'Разделить исполнение, проверку и замещение' });
work = assigned.state.works.find(item => item.id === workId);
check('the assignment is versioned, attributed and has a separate review deadline', () => {
  assert.equal(work.responsibility.executorId, participantIds.get(executor));
  assert.equal(work.responsibility.reviewDueDate, reviewDueDate);
  assert.equal(work.version, 2);
  assert.equal(assigned.state.workEvents, undefined);
  assert.equal(assigned.state.inboxReceipts, undefined);
});
await mutate({ action: 'work.assign', id: workId, version: 1, responsibility: assignment, reason: 'Устаревшая форма' }, owner, 409);
let employeeView = await get(executor);
const assignedNotice = employeeView.meta.workInbox.items.find(item => item.workId === workId && item.kind === 'assigned');
check('assignment and due-date notices belong to their own recipient', () => {
  assert.ok(assignedNotice);
  assert.ok(employeeView.meta.workInbox.items.some(item => item.workId === workId && item.kind === 'due_soon'));
  assert.equal(employeeView.state.workEvents, undefined);
  assert.equal(employeeView.state.inboxReceipts, undefined);
});
const otherView = await get(colleague);
check('a colleague with house access receives no other employee personal notifications', () => assert.equal(otherView.meta.workInbox.items.some(item => item.workId === workId), false));
await mutate({ action: 'inbox.read', id: assignedNotice.id, read: true }, colleague, 404);
const beforeReadVersion = work.version;
employeeView = await mutate({ action: 'inbox.read', id: assignedNotice.id, read: true }, executor);
check('reading a personal notice persists without changing work completion or version', () => {
  assert.ok(employeeView.meta.workInbox.items.find(item => item.id === assignedNotice.id).readAt);
  assert.equal(employeeView.state.works.find(item => item.id === workId).version, beforeReadVersion);
  assert.equal(employeeView.state.works.find(item => item.id === workId).status, 'planned');
});
await mutate({ action: 'work.update', id: workId, version: work.version, status: 'in_progress' }, colleague, 403);
let result = await mutate({ action: 'work.update', id: workId, version: work.version, status: 'in_progress' }, executor);
work = result.state.works.find(item => item.id === workId);
const form = new FormData(), fileText = 'QALA v0.11 local evidence ' + run;
form.set('file', new File([fileText], 'team-evidence.txt', { type: 'text/plain' }));
form.set('entityId', work.entityId); form.set('workId', workId); form.set('title', 'Локальная проверка документа'); form.set('category', 'Акт'); form.set('visibility', 'staff'); form.set('source', 'Автоматическая локальная проверка');
const uploadResponse = await fetch(base + '/api/documents', { method: 'POST', headers: { ...executor, 'X-Qala-Workspace': workspaceId, Origin: base }, body: form });
const upload = await uploadResponse.json();
assert.equal(uploadResponse.status, 200, upload.error);
const document = upload.state.documents.find(item => item.workId === workId && item.filename === 'team-evidence.txt');
assert.ok(document);
let reportInput = { periodFrom: today, periodTo: today, performedAt: today, summary: 'Проверен маршрут назначения', result: 'Подготовлен проверочный отчёт', quantity: null, unit: '', documentIds: [document.id] };
result = await mutate({ action: 'work-report.save', workId, workVersion: work.version, version: 0, report: reportInput }, executor);
work = result.state.works.find(item => item.id === workId);
let report = result.state.workReports.find(item => item.workId === workId);
result = await mutate({ action: 'work-report.submit', id: report.id, version: report.version, workVersion: work.version }, executor);
work = result.state.works.find(item => item.id === workId); report = result.state.workReports.find(item => item.id === report.id);
check('submission routes the report to both authorized reviewers', () => assert.equal(work.status, 'acceptance'));
await mutate({ action: 'work-report.review', id: report.id, version: report.version, workVersion: work.version, decision: 'accept', comment: 'Попытка собственной проверки' }, executor, 403);
await mutate({ action: 'work-report.review', id: report.id, version: report.version, workVersion: work.version, decision: 'accept', comment: 'Неназначенный проверяющий' }, colleague, 403);
const reviewView = await get(reviewer);
check('the assigned independent reviewer has a personal review notification and permission', () => {
  assert.ok(reviewView.meta.workInbox.items.some(item => item.workId === workId && item.kind === 'submitted' && item.actionable));
  assert.equal(reviewView.meta.workPermissions[workId].review, true);
});
const staleWorkVersion = work.version, staleReportVersion = report.version;
result = await mutate({ action: 'work-report.review', id: report.id, version: report.version, workVersion: work.version, decision: 'return', comment: 'Уточните результат локальной проверки' }, reviewer);
work = result.state.works.find(item => item.id === workId); report = result.state.workReports.find(item => item.id === report.id);
employeeView = await get(executor);
check('return preserves remarks and notifies the executor', () => {
  assert.equal(report.status, 'returned');
  assert.equal(report.rounds[0].comment, 'Уточните результат локальной проверки');
  assert.ok(employeeView.meta.workInbox.items.some(item => item.workId === workId && item.kind === 'returned' && item.actionable));
});
reportInput = { ...reportInput, result: 'Результат уточнён в рамках локальной проверки' };
await mutate({ action: 'work-report.save', workId, workVersion: staleWorkVersion, id: report.id, version: staleReportVersion, report: reportInput }, executor, 409);
result = await mutate({ action: 'work-report.save', workId, workVersion: work.version, id: report.id, version: report.version, report: reportInput }, executor);
work = result.state.works.find(item => item.id === workId); report = result.state.workReports.find(item => item.id === report.id);
result = await mutate({ action: 'work-report.submit', id: report.id, version: report.version, workVersion: work.version }, executor);
work = result.state.works.find(item => item.id === workId); report = result.state.workReports.find(item => item.id === report.id);
await revokeMember(participantIds.get(reviewer));
await request('/api/workspace', reviewer, undefined, 403);
await mutate({ action: 'work-report.review', id: report.id, version: report.version, workVersion: work.version, decision: 'accept', comment: 'Уже отозванный участник' }, reviewer, 403);
result = await mutate({ action: 'work-report.review', id: report.id, version: report.version, workVersion: work.version, decision: 'accept', comment: 'Заместитель проверил исправленную версию' }, deputy);
work = result.state.works.find(item => item.id === workId); report = result.state.workReports.find(item => item.id === report.id);
check('a revoked reviewer loses access and the assigned deputy completes the independent review', () => {
  assert.equal(work.status, 'completed'); assert.equal(report.status, 'accepted');
  assert.equal(report.rounds.length, 2); assert.equal(report.rounds[0].decision, 'return'); assert.equal(report.rounds[1].decision, 'accept');
});
const record = await request('/api/records/' + encodeURIComponent(workId) + '?workspaceId=' + workspaceId + '&scope=subtree', executor);
check('addressed exports contain responsibility and accepted report without private inbox collections', () => {
  assert.equal(record.root.data.responsibility.executorId, participantIds.get(executor));
  assert.ok(record.records.some(item => item.id === report.id));
  assert.equal(JSON.stringify(record).includes('recipientIds'), false);
  assert.equal(JSON.stringify(record).includes('inboxReceipts'), false);
});
const download = await fetch(base + '/api/documents/' + document.id, { headers: { ...deputy, 'X-Qala-Workspace': workspaceId } });
check('authorized report evidence remains downloadable from local R2', () => assert.equal(download.status, 200));
assert.equal(await download.text(), fileText);
await revokeMember(participantIds.get(executor));
const revokedDownload = await fetch(base + '/api/documents/' + document.id, { headers: { ...executor, 'X-Qala-Workspace': workspaceId } });
check('revocation also blocks evidence downloads through previously known URLs', () => assert.equal(revokedDownload.status, 403));
const exported = await request('/api/export');
check('the owner full-record export excludes private event recipients and receipts', () => {
  assert.equal(exported.state.workEvents, undefined); assert.equal(exported.state.inboxReceipts, undefined);
});
await mkdir('outputs', { recursive: true });
await writeFile('outputs/team-http-smoke-report.json', JSON.stringify({ suite: 'v0.11-actual-local-http-d1-r2', at: new Date().toISOString(), environment: 'Isolated local preview; five synthetic dispatch identities; two organizations; no hosted account or production changes', workspaceId, workId, reportId: report.id, checks, passed: checks.length, failed: 0 }, null, 2) + '\n');
console.log(JSON.stringify({ passed: checks.length, failed: 0, workspaceId, workId, reportId: report.id }));
