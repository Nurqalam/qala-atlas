import test from 'node:test';
import assert from 'node:assert/strict';
import type { WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';
import type { OperationsHouse, OperationsRow, OperationsSnapshot } from '../lib/operations-contracts.ts';
import type { StoredOperationsBrief, StoredOperationsView, ViewCommand, BriefCommand } from '../lib/operations-saved-contracts.ts';
import type { SqlDatabase } from '../lib/membership-store.ts';
import { applyViewCommand, projectOperationsViews, validateViewCommand } from '../lib/operations-preferences.ts';
import { applyBriefCommand, briefListQuery, captureBriefRows, operationsBriefCsv, pageOperationsBriefs, projectOperationsBrief, validateBriefCommand } from '../lib/operations-briefs.ts';
import { boundedOperationsJson, commitOperations, operationReceipt, operationsDigest, operationsScopeKey } from '../lib/operations-store.ts';

const now = '2026-12-03T10:00:00.000Z';
const session = { workspaceId: 'ws_' + 'a'.repeat(32), principalId: 'private-account-a', ownerId: 'private-owner', isOwner: false, email: 'self@example.test', actor: 'Синтетический участник', membership: { id: 'member-a', principalId: 'private-account-a', workspaceId: 'ws_' + 'a'.repeat(32), version: 1 } } as WorkspaceSession;
const house = (id: string): OperationsHouse => ({ id, name: 'Дом ' + id, address: 'Актау', organizationId: 'org-a', organizationName: 'ОСИ А', sections: ['overview', 'works', 'utilities'], counts: { actions: 1, overdue: 1, acceptance: 0, newEvents: 0, noDate: 0, colleague: 0 }, unknownSources: [], url: '#house/' + id });
const row = (overrides: Partial<OperationsRow> = {}): OperationsRow => ({ id: 'work:work-a', kind: 'work', sourceId: 'work-a', sourceVersion: 2, entityId: 'house-a', houseIds: ['house-a'], title: 'Устранить неисправность', action: 'Открыть работу', sourceStatus: 'planned', dueDate: '2026-12-05', attention: 'soon', responsibility: 'mine', reason: 'Задание не выполнено', url: '#records?id=work-a', completed: false, occurredAt: null, ...overrides });
const snapshot = (rows: OperationsRow[] = [row()]): OperationsSnapshot => ({ revision: 10, today: '2026-12-03', generatedAt: now, portfolio: [house('house-a'), house('house-b')], rows });
const viewSave = (extra: Partial<Extract<ViewCommand, { action: 'save' }>> = {}): Extract<ViewCommand, { action: 'save' }> => ({ action: 'save', commandId: 'command-a', expectedRevision: 10, name: 'Просроченные работы', filters: { houseId: 'house-a', kind: 'work' }, ...extra });
const draft = (extra: Partial<Extract<BriefCommand, { action: 'draft' }>> = {}): Extract<BriefCommand, { action: 'draft' }> => ({ action: 'draft', commandId: 'command-b', expectedRevision: 10, title: 'Дежурная сводка', houseIds: ['house-a', 'house-b'], from: '2026-12-01', to: '2026-12-31', ...extra });
const makeView = (input = viewSave()): StoredOperationsView => applyViewCommand([], snapshot(), 'scope-a', input, now, () => 'view_a').records[0];
const makeBrief = (input = draft(), source = snapshot()): StoredOperationsBrief => applyBriefCommand([], source, session, 'scope-a', input, now, () => 'brief_a');

test('saved view validates names, keys, IDs, versions and finite filter shape', () => {
  const command = validateViewCommand(viewSave({ name: '  Мои работы  ' }));
  assert.equal(command.action, 'save');
  if (command.action !== 'save') throw new Error('Expected saved view command.');
  assert.equal(command.name, 'Мои работы');
  for (const command of [viewSave({ name: '' }), viewSave({ name: 'x'.repeat(101) }), { ...viewSave(), extra: true }, { ...viewSave(), commandId: 'short' }, { ...viewSave(), expectedRevision: -1 }, { ...viewSave(), id: 'view_a' }, viewSave({ filters: { kind: 'work', unknown: true } as never }), { action: 'default', expectedRevision: 10, commandId: 'command-a' }]) assert.throws(() => validateViewCommand(command));
});
test('view CRUD preserves stable identity and own version, rejects stale edits', () => {
  const first = makeView(), saved = applyViewCommand([first], snapshot(), 'scope-a', viewSave({ id: first.id, version: 1, name: 'Изменённый' }), now);
  assert.equal(saved.records[0].id, first.id); assert.equal(saved.records[0].version, 2); assert.equal(first.version, 1);
  assert.throws(() => applyViewCommand(saved.records, snapshot(), 'scope-a', viewSave({ id: first.id, version: 1 }), now), /изменился/);
  const deleted = applyViewCommand(saved.records, snapshot(), 'scope-a', { action: 'delete', commandId: 'command-c', expectedRevision: 10, id: first.id, version: 2 }, now);
  assert.equal(deleted.deleted, true); assert.deepEqual(projectOperationsViews(deleted.records, snapshot()), []);
  assert.throws(() => applyViewCommand(deleted.records, snapshot(), 'scope-a', viewSave({ id: first.id, version: 3 }), now), /недоступен/);
});
test('a membership has one explicit default and switching increments affected own versions', () => {
  const first = makeView(), second = { ...makeView(), id: 'view_b', name: 'Другой' };
  const one = applyViewCommand([first, second], snapshot(), 'scope-a', { action: 'default', commandId: 'command-c', expectedRevision: 10, id: first.id, version: 1 }, now);
  assert.equal(one.records.filter(item => item.isDefault).length, 1);
  const two = applyViewCommand(one.records, snapshot(), 'scope-a', { action: 'default', commandId: 'command-d', expectedRevision: 10, id: second.id, version: 1 }, now);
  assert.equal(two.records.find(item => item.id === first.id)?.isDefault, false); assert.equal(two.records.find(item => item.id === first.id)?.version, 3); assert.equal(two.records.find(item => item.id === second.id)?.isDefault, true);
  const cleared = applyViewCommand(two.records, snapshot(), 'scope-a', { action: 'default', commandId: 'command-e', expectedRevision: 10, id: null }, now);
  assert.equal(cleared.records.filter(item => item.isDefault).length, 0);
});
test('removed house hides historical labels and filters, blocks apply; restoring stable ID restores semantics', () => {
  const stored = makeView(viewSave({ name: 'Секретный дом А', filters: { houseId: 'house-a', search: 'Секретный дом А' } }));
  const narrow = { ...snapshot(), portfolio: [house('house-b')], rows: [] };
  const projected = projectOperationsViews([stored], narrow)[0];
  assert.equal(projected.scopeChanged, true); assert.equal(projected.applyBlocked, true); assert.deepEqual(projected.filters, {}); assert.ok(!JSON.stringify(projected).includes('Секретный дом А')); assert.ok(!JSON.stringify(projected).includes('house-a'));
  const restored = projectOperationsViews([stored], snapshot())[0]; assert.equal(restored.applyBlocked, false); assert.equal(restored.filters.houseId, 'house-a'); assert.equal(stored.filters.houseId, 'house-a');
});
test('section loss warns and blocks view even without a house filter', () => {
  const stored = makeView(viewSave({ filters: {} })), source = snapshot(); source.portfolio[0].sections = ['overview'];
  assert.equal(projectOperationsViews([stored], source)[0].scopeChanged, true);
});
test('an incomplete private-request source is a valid saved filter, never a claim of complete access', () => {
  const source = snapshot(); source.portfolio.forEach(item => item.unknownSources = ['request', 'mandate']);
  const saved = applyViewCommand([], source, 'scope-a', viewSave({ filters: { kind: 'request' } }), now);
  assert.equal(projectOperationsViews(saved.records, source)[0].filters.kind, 'request');
});
test('foreign and missing view IDs fail before any update', () => { assert.throws(() => applyViewCommand([], snapshot(), 'scope-a', viewSave({ id: 'view_foreign', version: 1 }), now), /недоступен/); });
test('twenty active views are a finite limit', () => {
  const stored = Array.from({ length: 20 }, (_, i) => ({ ...makeView(), id: 'view_' + i }));
  assert.throws(() => applyViewCommand(stored, snapshot(), 'scope-a', viewSave(), now), /20/);
  assert.doesNotThrow(() => applyViewCommand(stored, snapshot(), 'scope-a', viewSave({ id: stored[0].id, version: 1 }), now));
});
test('preference identity isolates principal, workspace and exact membership, but survives grant version changes', async () => {
  const key = await operationsScopeKey(session);
  assert.equal(key, await operationsScopeKey({ ...session, membership: { ...session.membership!, version: 2 } }));
  for (const different of [{ ...session, principalId: 'other-private-account' }, { ...session, workspaceId: 'ws_' + 'b'.repeat(32) }, { ...session, membership: { ...session.membership!, id: 'member-b' } }]) assert.notEqual(key, await operationsScopeKey(different));
  assert.ok(!key.includes(session.principalId));
});
test('brief input requires explicit unique houses and a real period', () => {
  assert.equal(validateBriefCommand(draft()).action, 'draft');
  for (const command of [draft({ houseIds: [] }), draft({ houseIds: ['house-a', 'house-a'] }), draft({ houseIds: Array.from({ length: 51 }, (_, i) => 'house-' + i) }), draft({ from: '2026-02-30' }), draft({ from: '2025-01-01' }), { action: 'publish', commandId: 'command-a', expectedRevision: 10, id: 'brief_a' }]) assert.throws(() => validateBriefCommand(command));
});
test('brief keeps open/no-date and unresolved cases plus confirmed results and nearest deadlines with provenance', () => {
  const source = snapshot([row(), row({ id: 'request:r1', sourceId: 'r1', kind: 'request', dueDate: null }), row({ id: 'work:done', sourceId: 'done', completed: true, occurredAt: '2026-12-02T20:30:00Z', sourceStatus: 'completed' }), row({ id: 'work:old', sourceId: 'old', completed: true, occurredAt: '2026-11-01T10:00:00Z', sourceStatus: 'completed' })]);
  const saved = makeBrief(draft(), source);
  assert.equal(saved.rows.length, 3); assert.ok(saved.rows.some(item => item.section === 'upcoming')); assert.ok(saved.rows.some(item => item.section === 'confirmed')); assert.ok(saved.rows.some(item => item.section === 'unresolved' && item.dueDate === null));
  assert.equal(saved.sourceRevision, source.revision); assert.equal(saved.rows[0].sourceVersion, 2); assert.equal(saved.capturedAt, now);
  const oralBoundary = captureBriefRows(source, ['house-a'], '2026-12-03', '2026-12-03'); assert.ok(oralBoundary.some(item => item.sourceId === 'done'));
});
test('multi-house records never silently enlarge a summary scope', () => {
  const source = snapshot([row({ id: 'incident:i1', kind: 'incident', sourceId: 'i1', houseIds: ['house-a', 'house-b'] }), row()]);
  assert.equal(captureBriefRows(source, ['house-a'], '2026-12-01', '2026-12-31').length, 1);
  assert.equal(captureBriefRows(source, ['house-a', 'house-b'], '2026-12-01', '2026-12-31').length, 2);
  assert.throws(() => captureBriefRows(source, ['house-foreign'], '2026-12-01', '2026-12-31'), /недоступен/);
});
test('publish fixes the stored snapshot, preserves draft history and refuses rewriting a fixed release', () => {
  const first = makeBrief(), fixed = applyBriefCommand([first], snapshot(), session, 'scope-a', { action: 'publish', commandId: 'command-p', expectedRevision: 10, id: first.id, version: 1 }, now);
  assert.equal(fixed.status, 'fixed'); assert.equal(fixed.version, 2); assert.equal(fixed.history.length, 2); assert.equal(fixed.history[0].category, 'technical'); assert.equal(fixed.history[1].category, 'domain'); assert.deepEqual(fixed.rows, first.rows);
  assert.throws(() => applyBriefCommand([fixed], snapshot(), session, 'scope-a', draft({ id: fixed.id, version: 2 }), now), /неизменна/);
  assert.equal(first.status, 'draft');
});
test('brief edits use own versions and refuse foreign IDs', () => {
  const first = makeBrief();
  assert.throws(() => applyBriefCommand([first], snapshot(), session, 'scope-a', draft({ id: first.id, version: 2 }), now), /изменилась/);
  assert.throws(() => applyBriefCommand([first], snapshot(), session, 'scope-a', draft({ id: 'brief_foreign', version: 1 }), now), /недоступна/);
});
test('brief number uses the Asia/Oral issue date across the UTC day boundary', () => {
  const capturedAt = '2026-12-03T20:30:00.000Z';
  const saved = applyBriefCommand([], snapshot(), session, 'scope-a', draft(), capturedAt, () => 'brief_midnight');
  assert.match(saved.number, /^ОС-20261204-/); assert.equal(saved.capturedAt, capturedAt);
});
test('source changes do not rewrite stored facts and are explicitly marked with current version/link', () => {
  const first = makeBrief(), current = snapshot([row({ sourceVersion: 3, title: 'Новое название', url: '#records?id=work-a&v=3' })]);
  const projected = projectOperationsBrief(first, current);
  assert.equal(projected.rows[0].title, first.rows[0].title); assert.equal(projected.rows[0].changed, true); assert.equal(projected.rows[0].currentVersion, 3); assert.match(projected.rows[0].link, /v=3/); assert.equal(first.rows[0].sourceVersion, 2);
});
test('current narrower title projection cannot revive a historical protected label', () => {
  const first = makeBrief(), current = snapshot([row({ title: 'Разрешённая подпись' })]);
  assert.equal(projectOperationsBrief(first, current).rows[0].title, 'Разрешённая подпись');
  current.portfolio[0].sections = ['overview', 'works']; current.rows[0].sourceVersion++;
  assert.equal(projectOperationsBrief(first, current).rows[0].title, 'Разрешённая подпись');
});
test('loss of any affected house suppresses the entire historical source plus old scope labels and totals', () => {
  const source = snapshot([row({ id: 'incident:private', kind: 'incident', sourceId: 'private', houseIds: ['house-a', 'house-b'], title: 'Тайный текст второго дома' }), row()]);
  const first = makeBrief(draft({ title: 'Тайный текст второго дома' }), source), narrow = snapshot([row()]); narrow.portfolio = [house('house-a')];
  const projected = projectOperationsBrief(first, narrow), text = JSON.stringify(projected);
  assert.equal(projected.scopeChanged, true); assert.equal(projected.rows.length, 1); assert.deepEqual(projected.houseIds, ['house-a']); assert.ok(!text.includes('Тайный текст')); assert.ok(!text.includes('incident:private')); assert.ok(!text.includes('house-b')); assert.ok(!text.includes('scopeKey')); assert.ok(!text.includes('scopeStamp')); assert.ok(!text.includes('private-account'));
  assert.equal(projectOperationsBrief(first, source).rows.length, 2);
  assert.throws(() => applyBriefCommand([first], narrow, session, 'scope-a', { action: 'publish', commandId: 'command-z', expectedRevision: 10, id: first.id, version: 1 }, now), /Охват/);
});
test('summary has no silently truncated 501st row', () => {
  const source = snapshot(Array.from({ length: 501 }, (_, i) => row({ id: 'work:' + i, sourceId: String(i) })));
  assert.throws(() => makeBrief(draft(), source), /500/); assert.equal(source.rows.length, 501);
});
test('summary byte limit fails before committing even when the row count fits', () => {
  const source = snapshot(Array.from({ length: 499 }, (_, i) => row({ id: 'work:' + i, sourceId: String(i), title: 'Т'.repeat(2000) })));
  assert.throws(() => makeBrief(draft(), source), /размер/);
});
test('CSV is UTF-8 with BOM, scope/provenance metadata and protected formula cells', () => {
  const source = snapshot([row({ title: '=HYPERLINK("https://example.test")' })]), safe = projectOperationsBrief(makeBrief(draft(), source), source), csv = operationsBriefCsv(safe, 11);
  assert.ok(csv.startsWith('\uFEFF')); assert.match(csv, /"sourceVersion","currentVersion"/); assert.match(csv, /Asia\/Oral/); assert.match(csv, /'=HYPERLINK/); assert.ok(!csv.includes('private-account')); assert.ok(!csv.includes('scopeKey')); assert.match(csv, /house-a\|house-b/);
});
test('dependent report/entity versions are captured and changing them marks a historical row changed', () => {
  const source = snapshot([row({ references: [{ type: 'workReport', sourceId: 'report-a', sourceVersion: 4 }] })]), saved = makeBrief(draft(), source);
  const current = snapshot([row({ references: [{ type: 'workReport', sourceId: 'report-a', sourceVersion: 5 }] })]);
  const safe = projectOperationsBrief(saved, current).rows[0];
  assert.equal(safe.sourceVersion, 2); assert.equal(safe.currentVersion, 2); assert.equal(safe.changed, true); assert.equal(safe.references?.[0].sourceVersion, 4); assert.equal(safe.currentReferences?.[0].sourceVersion, 5); assert.equal(saved.rows[0].references?.[0].sourceVersion, 4);
});
test('historical provenance cannot reveal a referenced report absent from the current permitted projection', () => {
  const source = snapshot([row({ references: [{ type: 'workReport', sourceId: 'report-private-old', sourceVersion: 4 }] })]);
  const saved = makeBrief(draft(), source), current = snapshot([row({ title: 'Доступная работа', sourceVersion: 3 })]);
  const safe = projectOperationsBrief(saved, current);
  assert.equal(safe.rows.length, 1); assert.equal(safe.rows[0].sourceId, 'work-a'); assert.equal(safe.rows[0].changed, true);
  assert.equal(safe.scopeChanged, true); assert.equal(safe.rows[0].title, 'Доступная работа');
  assert.equal(safe.rows[0].references, undefined); assert.ok(!JSON.stringify(safe).includes('report-private-old'));
  assert.ok(!operationsBriefCsv(safe, 11).includes('report-private-old'));
  assert.equal(saved.rows[0].references?.[0].sourceId, 'report-private-old');
  const restored = projectOperationsBrief(saved, source);
  assert.equal(restored.rows[0].references?.[0].sourceId, 'report-private-old'); assert.equal(restored.scopeChanged, false);
});
test('brief pagination is stable and bound to grant version, revision, filters, date and exact scope', async () => {
  const source = snapshot(), first = makeBrief(), second = { ...first, id: 'brief_b', number: 'ОС-Б' }, query = briefListQuery(new URLSearchParams({ limit: '1' }));
  const page = await pageOperationsBriefs([second, first], source, 'scope-a', query, 'member-v1');
  assert.equal(page.items.length, 1); assert.equal(page.page.total, 2); assert.ok(page.page.nextCursor); assert.ok(!('rows' in page.items[0]));
  const nextQuery = { ...query, cursor: page.page.nextCursor! };
  const next = await pageOperationsBriefs([first, second], source, 'scope-a', nextQuery, 'member-v1'); assert.notEqual(next.items[0].id, page.items[0].id);
  for (const [state, scope, filter, authority] of [[{ ...source, revision: 11 }, 'scope-a', nextQuery, 'member-v1'], [source, 'scope-b', nextQuery, 'member-v1'], [source, 'scope-a', nextQuery, 'member-v2'], [{ ...source, today: '2026-12-04' }, 'scope-a', nextQuery, 'member-v1'], [source, 'scope-a', { ...nextQuery, search: 'x' }, 'member-v1']] as const) await assert.rejects(pageOperationsBriefs([first, second], state, scope, filter, authority), /устарела/);
});
test('brief search and house filters operate only on the currently safe projection', async () => {
  const source = snapshot([row({ title: 'Тайное имя второго дома', houseIds: ['house-b'] })]), stored = makeBrief(draft({ title: 'Тайное имя второго дома' }), source), narrow = { ...snapshot([]), portfolio: [house('house-a')] };
  const result = await pageOperationsBriefs([stored], narrow, 'scope-a', { houseId: '', search: 'Тайное имя', from: '', to: '', limit: 25, cursor: '' }); assert.equal(result.page.total, 0);
  await assert.rejects(pageOperationsBriefs([stored], narrow, 'scope-a', { houseId: 'house-b', search: '', from: '', to: '', limit: 25, cursor: '' }), /недоступен/);
});
test('response byte serialization is a precommit contract', () => { assert.throws(() => boundedOperationsJson({ data: 'Т'.repeat(100) }, 30), /размер/); });

test('durable command receipt returns original result, rejects changed payload and exposes no raw account key', async () => {
  const command = viewSave(), scopeKey = await operationsScopeKey(session), id = await operationsDigest([scopeKey, 'views', command.commandId]), fingerprint = await operationsDigest(command);
  let binding: unknown[] = [];
  const db = { prepare: () => { const statement = { bind: (...values: unknown[]) => { binding = values; return statement; }, first: async () => ({ payload: JSON.stringify({ id, fingerprint, result: { id: 'view_a', version: 1, appliedRevision: 11 } }) }) }; return statement; } } as unknown as SqlDatabase;
  const receipt = await operationReceipt(db, session, 'views', command.commandId, command);
  assert.equal(receipt.result?.replayed, true); assert.equal(receipt.result?.appliedRevision, 11); assert.deepEqual(binding, [session.workspaceId, id, scopeKey]);
  await assert.rejects(operationReceipt(db, session, 'views', command.commandId, { ...command, name: 'Другой payload' }), /другой команде/);
});
test('CAS/serialization failure never starts the atomic module-record write batch', async () => {
  let writes = 0;
  const db = { prepare: () => ({ bind() { return this; } }), batch: async () => { writes++; return [{ meta: { changes: 0 } }]; } } as unknown as SqlDatabase;
  const previous = { revision: 10, organizationAssignments: [] } as unknown as WorkspaceState;
  const result = { id: 'view_a', version: 1, appliedRevision: 11 }, receipt = { id: 'receipt-a', fingerprint: 'fingerprint-a' };
  await assert.rejects(commitOperations(db, previous, session, 9, [], receipt, result, now), /изменились/); assert.equal(writes, 0);
  const view = { ...makeView(), scopeKey: await operationsScopeKey(session), name: 'X'.repeat(700_000) };
  await assert.rejects(commitOperations(db, previous, session, 10, [{ collection: 'operationsViews', record: view }], receipt, result, now), /размер/); assert.equal(writes, 0);
  await assert.rejects(commitOperations(db, previous, session, 10, [], receipt, result, now), /изменились/); assert.equal(writes, 1);
});
