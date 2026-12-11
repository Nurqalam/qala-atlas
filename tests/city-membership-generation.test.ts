import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import type { WorkspaceResponse } from '../lib/contracts.ts';
import { canApplyWorkspaceResponse } from '../lib/workspace-client-projection.ts';
import { createSeedState } from '../lib/seed.ts';

const source = readFileSync(new URL('../components/CityApp.tsx', import.meta.url), 'utf8');
const SPACE = 'ws_' + 'a'.repeat(32), MEMBER = 'member-A';
function actual(name: string, environment: Record<string, unknown>) {
  const file = ts.createSourceFile('CityApp.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX); let found: ts.Node | undefined;
  const visit = (node: ts.Node) => { if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node; if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) { const value = node.initializer; found = value && ts.isCallExpression(value) && value.expression.getText(file) === 'useCallback' ? value.arguments[0] : value; } ts.forEachChild(node, visit); }; visit(file); assert.ok(found, 'Actual callback ' + name);
  const context = { ...environment }; vm.runInNewContext(ts.transpileModule('globalThis.actual=(' + found.getText(file) + ');', { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, context); return (context as typeof context & { actual: (...args: unknown[]) => unknown }).actual;
}
const response = (version: number | undefined = 1, revision = 10): WorkspaceResponse => ({
  state: { ...createSeedState(), revision },
  meta: { workspaceId: SPACE, membershipId: MEMBER, membershipVersion: version, organizationId: 'org-A', canWrite: true, role: 'member', isOwner: false, storage: 'cloud', signedIn: true, userLabel: 'Synthetic', demonstration: true, assignedEntityIds: ['house-A'], permissions: { 'house-A': { read: ['overview', 'works'], edit: ['works'], accept: false } }, createPermissions: { 'house-A': ['hop_service'] } },
});
function harness(initial = response()) {
  const projection = { current: initial as WorkspaceResponse | null }, contextEpoch = { current: 0 }, mutationEpoch = { current: 0 }, loadGeneration = { current: 0 };
  const selectedWorkspaceRef = { current: SPACE }, selectedMembershipRef = { current: initial.meta.membershipId || '' };
  const effects: Array<{ name: string; value: unknown }> = [];
  let nextRender = 0;
  const setters = Object.fromEntries([...new Set(source.match(/\bset[A-Z]\w+/gu))].map(name => [name, (value: unknown) => { effects.push({ name, value }); if (name === 'setWorkspaceRequest') nextRender = Number(value); }]));
  const environment = { ...setters, projection, contextEpoch, mutationEpoch, loadGeneration, selectedWorkspaceRef, selectedMembershipRef, loadedWorkspaceRef: { current: SPACE }, aktauRouteRef: { current: { view: 'city', featureId: null, location: { nodeId: 'passport' }, city: { tab: 'incidents', incidentId: 'old-incident' } } }, canApplyWorkspaceResponse };
  function render(generation = nextRender) {
    const env: Record<string, unknown> = { ...environment, workspaceId: selectedWorkspaceRef.current, membershipId: selectedMembershipRef.current, workspaceRequest: generation };
    env.isContextCurrent = actual('isContextCurrent', env);
    return { current: env.isContextCurrent as () => boolean, commit: actual('commitResponse', env), openWork: actual('openWorkCase', env) };
  }
  return { ...environment, effects, render };
}
test('actual commit observes a membership version change on the same workspace revision', () => {
  const h = harness(), old = h.render(), next = response(2);
  assert.equal(old.commit(next), false, 'The old child continuation must stop after the new projection is accepted');
  assert.equal(h.projection.current, next); assert.equal(h.projection.current.state.revision, 10);
  assert.equal(h.contextEpoch.current, 1); assert.equal(h.mutationEpoch.current, 1); assert.equal(h.loadGeneration.current, 1);
  assert.equal(old.current(), false); assert.equal(h.render().current(), true);
  for (const name of ['setEditor', 'setHouseEditor', 'setHouseOperation', 'setWorkCaseId', 'setDocumentId', 'setRequestId', 'setMandateId', 'setDataReviewId', 'setBankStatementId', 'setAktauMapRequest']) assert.ok(h.effects.some(effect => effect.name === name && effect.value === null), name + ' cleared');
  assert.ok(h.effects.some(effect => effect.name === 'setBusy' && effect.value === false));
  assert.ok(h.effects.some(effect => effect.name === 'setSelectedId' && effect.value === ''));
  assert.ok(h.effects.some(effect => effect.name === 'setWorkspaceRequest' && effect.value === 1));
  assert.equal(h.aktauRouteRef.current.city, undefined);
});
test('actual older callbacks cannot open or commit after version-only change or A→B→A', () => {
  const h = harness(), old = h.render(); old.commit(response(2)); const versionTwo = h.render();
  h.effects.length = 0; old.openWork('old-work'); assert.equal(old.commit(response(1, 11)), false); assert.deepEqual(h.effects, []);
  h.selectedMembershipRef.current = 'member-B'; h.contextEpoch.current++;
  h.selectedMembershipRef.current = MEMBER; h.contextEpoch.current++;
  assert.equal(old.current(), false); assert.equal(versionTwo.current(), false); assert.equal(h.render(3).current(), true);
  versionTwo.openWork('old-work'); assert.deepEqual(h.effects, []);
});
test('a fresh generation cannot restore an older same-revision membership projection', () => {
  const h = harness(), first = h.render(); first.commit(response(2)); const fresh = h.render(); h.effects.length = 0;
  for (const version of [1, undefined]) { const stale = response(version); if (version === undefined) delete stale.meta.membershipVersion; assert.equal(fresh.commit(stale), false); }
  assert.equal(h.projection.current?.meta.membershipVersion, 2); assert.deepEqual(h.effects, []);
});
test('ordinary newer data with unchanged access keeps the active form generation', () => {
  const h = harness(), current = h.render(); assert.equal(current.commit(response(1, 11)), true);
  assert.equal(h.contextEpoch.current, 0); assert.equal(current.current(), true);
  assert.deepEqual(h.effects.map(effect => effect.name), ['setState', 'setMeta']);
});
for (const field of ['organizationId', 'assignedEntityIds', 'permissions', 'createPermissions'] as const) test('actual nonowner ' + field + ' scope change invalidates callbacks without a membership version change', () => {
  const h = harness(), old = h.render(), changed = response(1);
  if (field === 'organizationId') changed.meta.organizationId = 'org-B';
  if (field === 'assignedEntityIds') changed.meta.assignedEntityIds = ['house-B'];
  if (field === 'permissions') changed.meta.permissions = { 'house-A': { read: ['overview'], edit: [], accept: false } };
  if (field === 'createPermissions') changed.meta.createPermissions = {};
  assert.equal(old.commit(changed), false); assert.equal(h.projection.current, changed); assert.equal(h.contextEpoch.current, 1); assert.equal(old.current(), false);
});
test('owner creating a passport does not mistake the added permission entry for a technical access change', () => {
  const initial = response(0); initial.meta.isOwner = true; initial.meta.role = 'owner'; initial.meta.membershipId = null;
  const next = structuredClone(initial); next.state.revision = 11; next.meta.permissions!['new-passport'] = { read: ['overview', 'works'], edit: ['works'], accept: true };
  const h = harness(initial), current = h.render(); assert.equal(current.commit(next), true); assert.equal(h.contextEpoch.current, 0); assert.equal(current.current(), true);
});
for (const invalid of [-1, 1.5, NaN, Infinity]) test('projection refuses invalid membership version ' + invalid, () => { const next = response(invalid); assert.equal(canApplyWorkspaceResponse(response(), next, { workspaceId: SPACE, membershipId: MEMBER }), false); });
test('projection version ordering is independent of workspace revision ordering', () => {
  assert.equal(canApplyWorkspaceResponse(response(2, 10), response(1, 11), { workspaceId: SPACE, membershipId: MEMBER }), false);
  assert.equal(canApplyWorkspaceResponse(response(2, 10), response(2, 11), { workspaceId: SPACE, membershipId: MEMBER }), true);
  assert.equal(canApplyWorkspaceResponse(response(2, 10), response(3, 10), { workspaceId: SPACE, membershipId: MEMBER }), true);
});
