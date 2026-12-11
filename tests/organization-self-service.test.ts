import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import { houseOperationTypes } from '../lib/house-operations-catalog.ts';
import { applyMutation } from '../lib/domain.ts';
import { ALL_SECTIONS, authorizeMutation, canCreateEntityRecord, effectiveAssignedEntityIds, filterWorkspace, permitted, recordCreationPermissions, workspacePermissions } from '../lib/workspace-policy.ts';
import { canCreateRecord } from '../lib/record-creation.ts';
import { validateInvitation } from '../lib/membership-store.ts';
import { validateOrganizationAssignment } from '../lib/organization-assignments.ts';
import type { Mutation, OrganizationAssignmentInput, WorkspaceMeta, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceMembership, WorkspaceSession } from '../lib/membership-contracts.ts';

const NOW = '2026-11-30T07:00:00.000Z';
const WORKSPACE = 'ws_' + 'a'.repeat(32);
const fixture = () => {
  const state = createSeedState();
  state.types.push(...structuredClone(houseOperationTypes));
  return state;
};
const member = (patch: Partial<WorkspaceMembership> = {}): WorkspaceSession => ({
  principalId: 'person-a', email: 'a@example.test', actor: 'Organization staff', ownerId: 'owner', workspaceId: WORKSPACE, isOwner: false,
  membership: { id: 'member-a', workspaceId: WORKSPACE, principalId: 'person-a', email: 'a@example.test', organizationId: 'org-manager', role: 'manager', entityIds: ['building-18'], modules: [...ALL_SECTIONS], validFrom: '2020-01-01T00:00:00.000Z', validTo: null, revokedAt: null, version: 1, createdBy: 'owner', ...patch },
});
const owner: WorkspaceSession = { ...member(), principalId: 'owner', actor: 'Owner', isOwner: true, membership: null };
const scope = (patch: Partial<OrganizationAssignmentInput> = {}): OrganizationAssignmentInput => ({ organizationId: 'org-manager', entityIds: ['building-18'], modules: [...ALL_SECTIONS], validFrom: '2020-01-01T00:00:00.000Z', validTo: null, source: 'Owner-approved mandate', ...patch });
const assigned = (state: WorkspaceState = fixture(), patch: Partial<OrganizationAssignmentInput> = {}) => applyMutation(state, { action: 'organization.assign', version: 0, assignment: scope(patch) }, 'Owner', NOW);
const create = (patch: Partial<Extract<Mutation, { action: 'entity.create' }>['entity']> = {}): Extract<Mutation, { action: 'entity.create' }> => ({ action: 'entity.create', entity: { typeId: 'hop_service_plan', parentId: 'building-18', name: 'Courtyard cleaning', description: '', address: '', status: 'active', visibility: 'staff', data: { serviceName: 'Cleaning', frequency: 'Twice weekly' }, source: 'Service contract', ...patch } });
function commit(state: WorkspaceState, session: WorkspaceSession, mutation: Mutation) {
  authorizeMutation(state, session, mutation);
  return applyMutation(state, mutation, session.actor, NOW, { organizationId: session.isOwner ? null : session.membership?.organizationId || null });
}

test('organization assignments are owner-only, versioned, immutable in identity and auditable', () => {
  const state = fixture();
  const mutation: Mutation = { action: 'organization.assign', version: 0, assignment: scope() };
  assert.throws(() => authorizeMutation(state, member(), mutation), { code: 'OWNER_REQUIRED' });
  const next = commit(state, owner, mutation);
  const assignment = next.organizationAssignments![0];
  assert.equal(next.revision, state.revision + 1);
  assert.equal(assignment.version, 1);
  assert.equal(next.audit.at(-1)?.entityId, 'org-manager');
  assert.deepEqual(next.entities, state.entities);
  assert.throws(() => applyMutation(next, mutation, 'Owner', NOW), { code: 'CONFLICT' });
  const updated = commit(next, owner, { action: 'organization.assign', version: 1, assignment: scope({ entityIds: ['building-19'] }) });
  assert.equal(updated.organizationAssignments![0].id, assignment.id);
  assert.equal(updated.organizationAssignments![0].version, 2);
  assert.equal(updated.organizationAssignments![0].createdBy, 'Owner');
});

test('organization restriction intersects member roots and modules while preserving legacy grants', () => {
  const original = fixture();
  const user = member({ entityIds: ['building-18', 'building-19'] });
  assert.equal(permitted(original, user, 'building-19', 'finance', 'edit', NOW), true);
  const state = assigned(original, { modules: ['overview', 'utilities', 'works'] });
  assert.equal(permitted(state, user, 'building-18', 'utilities', 'edit', NOW), true);
  assert.equal(permitted(state, user, 'building-18', 'finance', 'read', NOW), false);
  assert.equal(permitted(state, user, 'building-19', 'overview', 'read', NOW), false);
  assert.deepEqual(effectiveAssignedEntityIds(state, user), ['building-18']);
  assert.deepEqual(effectiveAssignedEntityIds(state, member({ entityIds: ['lift-18-2'] })), ['lift-18-2']);
  assert.deepEqual(effectiveAssignedEntityIds(state, member({ entityIds: ['city-1'] })), ['building-18']);
  assert.equal(permitted(state, member({ organizationId: 'org-lift' }), 'building-18', 'finance', 'edit', NOW), true);
});

test('revoking or expiring an assignment removes effective access without deleting authored records', () => {
  let state = assigned();
  state = commit(state, member(), create());
  const beforeEntities = structuredClone(state.entities);
  const assignment = state.organizationAssignments![0];
  const revoked = commit(state, owner, { action: 'organization.revoke', id: assignment.id, version: 1, reason: 'Contract ended' });
  assert.deepEqual(revoked.entities, beforeEntities);
  assert.equal(permitted(revoked, member(), 'building-18', 'overview', 'read', NOW), false);
  assert.equal(filterWorkspace(revoked, member()).entities.length, 0);
  assert.equal(filterWorkspace(revoked, member()).organizationAssignments?.[0].revokedAt, NOW);
  assert.deepEqual(recordCreationPermissions(revoked, member()), {});
  assert.throws(() => commit(revoked, member(), create()), { code: 'CREATE_SCOPE' });
  const expired = assigned(fixture(), { validTo: NOW });
  assert.equal(permitted(expired, member(), 'building-18', 'overview', 'read', NOW), false);
  const future = assigned(fixture(), { validFrom: '2099-01-01T00:00:00.000Z' });
  assert.equal(permitted(future, member(), 'building-18', 'overview', 'read', NOW), false);
});

test('organization staff create services and deeply nested records with server-owned provenance', () => {
  let state = assigned();
  const user = member();
  const result = commit(state, user, create());
  const service = result.entities.at(-1)!;
  assert.match(service.id, /^obj-/);
  assert.equal(service.createdByOrganizationId, 'org-manager');
  assert.equal(service.createdBy, user.actor);
  assert.equal(service.createdAt, NOW);
  assert.equal(service.visibility, 'staff');
  state = result;
  let parentId = service.id;
  for (let depth = 0; depth < 24; depth++) {
    state = commit(state, user, create({ typeId: 'hop_record_group', name: 'Group ' + depth, parentId, data: {} }));
    parentId = state.entities.at(-1)!.id;
  }
  state = commit(state, user, create({ typeId: 'hop_service_report', name: 'Service report', parentId, data: { periodFrom: '2026-11-01', periodTo: '2026-11-30' } }));
  const report = state.entities.at(-1)!;
  assert.equal(permitted(state, user, report.id, 'works', 'edit', NOW), true);
  assert.equal(new Set(state.entities.map(entity => entity.id)).size, state.entities.length);
  const changed = commit(state, user, { action: 'entity.update', id: report.id, version: 1, patch: { name: 'Reviewed report' } });
  assert.equal(changed.entities.at(-1)?.id, report.id);
  assert.equal(changed.entities.at(-1)?.createdByOrganizationId, 'org-manager');
});

test('creation rejects arbitrary structures, unauthorized fields, public visibility and spoofed attribution', () => {
  const state = assigned();
  const user = member({ modules: ['overview', 'utilities'] });
  assert.doesNotThrow(() => authorizeMutation(state, user, create()));
  for (const mutation of [create({ parentId: 'building-19' }), create({ parentId: null }), create({ typeId: 'building' }), create({ typeId: 'organization' }), create({ typeId: 'hop_management' }), create({ typeId: 'hop_decision' }), create({ visibility: 'public' }), create({ position: { x: 0, z: 0, width: 1, depth: 1, height: 1 } }), create({ data: { priceBasis: 'Undelegated finance' } })]) assert.throws(() => authorizeMutation(state, user, mutation));
  for (const key of ['createdByOrganizationId', 'createdBy', 'createdAt']) {
    const mutation = create();
    (mutation.entity as unknown as Record<string, unknown>)[key] = 'Forged';
    assert.throws(() => commit(state, member(), mutation), /неизвестное поле/);
  }
  assert.throws(() => authorizeMutation(state, user, create({ data: { unknownField: 'Unknown' } })), { code: 'VALIDATION' });
  assert.throws(() => authorizeMutation(state, member({ organizationId: null }), create()), { code: 'CREATE_SCOPE' });
});

test('read-only, expired, revoked and mismatched memberships cannot create', () => {
  const state = assigned();
  for (const patch of [{ role: 'resident' as const }, { role: 'public' as const }, { validTo: '2020-01-01T00:00:00Z' }, { revokedAt: NOW }, { principalId: 'another' }, { workspaceId: 'ws_' + 'b'.repeat(32) }]) {
    const user = member(patch);
    assert.equal(canCreateEntityRecord(state, user, 'building-18', 'hop_service_plan'), false);
    assert.deepEqual(recordCreationPermissions(state, user), {});
    assert.throws(() => authorizeMutation(state, user, create()));
    if (patch.revokedAt || patch.principalId || patch.workspaceId) assert.deepEqual(filterWorkspace(state, user).organizationAssignments, []);
  }
});

test('a different organization cannot edit another organization record despite overlapping house scopes', () => {
  const state = commit(assigned(), member(), create());
  const service = state.entities.at(-1)!;
  const other = member({ organizationId: 'org-lift' });
  assert.equal(permitted(state, other, service.id, 'utilities', 'read', NOW), true);
  assert.equal(permitted(state, other, service.id, 'utilities', 'edit', NOW), false);
  assert.deepEqual(workspacePermissions(state, other)[service.id].edit, []);
  assert.throws(() => authorizeMutation(state, other, { action: 'entity.update', id: service.id, version: 1, patch: { data: { serviceName: 'Hijacked' } } }));
  assert.throws(() => authorizeMutation(state, other, create({ parentId: service.id })), { code: 'CREATE_SCOPE' });
  assert.equal(filterWorkspace(state, other).entities.find(entity => entity.id === service.id)?.createdByOrganizationId, undefined);
  assert.equal(filterWorkspace(state, member()).entities.find(entity => entity.id === service.id)?.createdBy, 'Участник рабочего пространства');
});

test('creation metadata includes usable registered schemas before first record without financial grants', () => {
  const state = assigned();
  const user = member({ modules: ['overview', 'utilities'] });
  const permissions = recordCreationPermissions(state, user);
  assert.ok(permissions['building-18'].includes('hop_service_plan'));
  assert.ok(permissions['building-18'].includes('hop_business_service'));
  assert.ok(!permissions['building-18'].includes('hop_estimate'));
  assert.equal(permissions['building-19'], undefined);
  const filtered = filterWorkspace(state, user);
  assert.ok(filtered.types.some(type => type.id === 'hop_service_plan'));
  assert.ok(!filtered.types.some(type => type.id === 'hop_estimate'));
  const meta = { canWrite: true, role: 'member', createPermissions: permissions } as WorkspaceMeta;
  assert.equal(canCreateRecord(meta, 'building-18', 'hop_service_plan'), true);
  assert.equal(canCreateRecord(meta, 'building-19', 'hop_service_plan'), false);
  assert.equal(canCreateRecord({ ...meta, canWrite: false }, 'building-18', 'hop_service_plan'), false);
});

test('nested foreign houses cannot inherit membership or organization assignment privileges', () => {
  const state = assigned();
  state.entities.find(entity => entity.id === 'building-19')!.parentId = 'building-18';
  assert.equal(permitted(state, member(), 'building-19', 'overview', 'read', NOW), false);
  assert.equal(permitted(state, member(), 'lift-19-1', 'technical', 'edit', NOW), false);
  assert.throws(() => authorizeMutation(state, member(), create({ parentId: 'building-19' })), { code: 'CREATE_SCOPE' });
  assert.equal(permitted(state, { ...member({ entityIds: ['city-1'], organizationId: null }) }, 'building-19', 'overview', 'read', NOW), true);
});

test('structural changes cannot silently move attributed records outside an active assignment', () => {
  const state = commit(assigned(), member(), create());
  const service = state.entities.at(-1)!;
  assert.throws(() => applyMutation(state, { action: 'entity.update', id: service.id, version: 1, patch: { parentId: 'building-19' } }, 'Owner', NOW), /пределы/);
  const expanded = commit(state, owner, { action: 'organization.assign', version: 1, assignment: scope({ entityIds: ['building-18', 'building-19'] }) });
  const moved = commit(expanded, owner, { action: 'entity.update', id: service.id, version: 1, patch: { parentId: 'building-19' } });
  assert.equal(moved.entities.find(entity => entity.id === service.id)?.parentId, 'building-19');
  assert.equal(permitted(moved, member(), service.id, 'overview', 'read', NOW), false);
  assert.equal(permitted(moved, member({ entityIds: ['building-19'] }), service.id, 'overview', 'read', NOW), true);
  const blank = fixture();
  blank.entities.find(entity => entity.id === 'org-manager')!.data = {};
  const bound = assigned(blank);
  assert.throws(() => applyMutation(bound, { action: 'entity.update', id: 'org-manager', version: 1, patch: { typeId: 'business' } }, 'Owner', NOW), /Организация используется/);
});

test('invitations must fit an existing active organization assignment', () => {
  const state = assigned(fixture(), { modules: ['overview', 'utilities'] });
  const input = { email: 'new@example.test', organizationId: 'org-manager', role: 'manager' as const, entityIds: ['building-18'], modules: ['overview', 'utilities'] as const, validTo: null };
  assert.doesNotThrow(() => validateInvitation(state, { ...input, modules: [...input.modules] }, NOW));
  assert.throws(() => validateInvitation(state, { ...input, modules: ['overview', 'finance'] }, NOW), { code: 'ORGANIZATION_SCOPE' });
  assert.throws(() => validateInvitation(state, { ...input, entityIds: ['building-19'], modules: [...input.modules] }, NOW), { code: 'ORGANIZATION_SCOPE' });
  const assignment = state.organizationAssignments![0];
  const revoked = commit(state, owner, { action: 'organization.revoke', id: assignment.id, version: 1, reason: 'Ended' });
  assert.throws(() => validateInvitation(revoked, { ...input, modules: [...input.modules] }, NOW), { code: 'ORGANIZATION_SCOPE' });
});

test('filtered assignment and metadata do not disclose other roots, organizations or principal identities', () => {
  const state = assigned(fixture(), { entityIds: ['building-18', 'building-19'], source: 'Sensitive full mandate details' });
  state.organizationAssignments![0].createdBy = 'private-owner@example.test';
  const filtered = filterWorkspace(state, member());
  const assignment = filtered.organizationAssignments![0];
  assert.deepEqual(assignment.entityIds, ['building-18']);
  assert.notEqual(assignment.source, 'Sensitive full mandate details');
  assert.notEqual(assignment.createdBy, 'private-owner@example.test');
  assert.equal(JSON.stringify(filtered).includes('member-a'), false);
  assert.equal(JSON.stringify(filtered).includes('person-a'), false);
  assert.deepEqual(filterWorkspace(state, member({ organizationId: 'org-lift' })).organizationAssignments, []);
});

test('assignment validation rejects nonexistent organizations, duplicate roots and malformed periods', () => {
  const state = fixture();
  for (const patch of [{ organizationId: 'building-18' }, { entityIds: [] }, { entityIds: ['building-18', 'building-18'] }, { entityIds: ['org-manager'] }, { entityIds: ['missing'] }, { modules: ['utilities'] as const }, { validFrom: '2026-02-30' }, { validTo: '2019-01-01T00:00:00Z' }, { source: '' }]) assert.throws(() => validateOrganizationAssignment(state, { ...scope(), ...patch }));
  assert.throws(() => validateOrganizationAssignment(state, { ...scope(), createdBy: 'forged' }));
  assert.doesNotThrow(() => validateOrganizationAssignment(state, scope({ validFrom: '2026-11-30', validTo: '2026-12-01' })));
});

test('service and report periods are validated without requiring forecasts or amounts', () => {
  const state = assigned();
  assert.throws(() => commit(state, member(), create({ data: { validFrom: '2026-12-01', validTo: '2026-11-30' } })), /периода/);
  assert.throws(() => commit(state, member(), create({ typeId: 'hop_service_report', data: { periodFrom: '2026-12-01', periodTo: '2026-11-30' } })), /периода/);
  assert.doesNotThrow(() => commit(state, member(), create({ typeId: 'hop_service_report', data: {} })));
  assert.doesNotThrow(() => commit(state, member(), create({ typeId: 'hop_business_service', data: {} })));
});

test('object-only grants do not disclose hidden parent identifiers and keep visible nesting intact', () => {
  const state = assigned();
  const original = structuredClone(state);
  const liftOnly = filterWorkspace(state, member({ entityIds: ['lift-18-2'] }));
  assert.deepEqual(liftOnly.entities.map(entity => entity.id), ['lift-18-2']);
  assert.equal(liftOnly.entities[0].parentId, null);
  const entrance = filterWorkspace(state, member({ entityIds: ['entrance-18-2'] }));
  assert.equal(entrance.entities.find(entity => entity.id === 'entrance-18-2')!.parentId, null);
  assert.equal(entrance.entities.find(entity => entity.id === 'lift-18-2')!.parentId, 'entrance-18-2');
  assert.deepEqual(state, original);
});

test('registered record references reveal only available records and minimal organization references', () => {
  let state = assigned();
  const fields = ['providerOrganizationId', 'organizationId', 'meterId', 'equipmentId', 'linkedWorkId', 'workId', 'linkedDocumentId', 'scopeNote'];
  for (const key of fields) state = commit(state, owner, { action: 'type.field.add', typeId: 'lift', field: { key, label: key, type: 'text', section: 'technical' } });
  state = commit(state, owner, { action: 'entity.update', id: 'lift-18-2', version: 1, patch: { data: {
    providerOrganizationId: 'org-contractor', organizationId: 'org-manager', meterId: 'meter-water-18',
    equipmentId: 'lift-18-2', linkedWorkId: 'work-lift-18', workId: 'work-roof-18',
    linkedDocumentId: 'doc-lift', scopeNote: 'The meter is maintained by a separate team.',
  } } });
  const original = structuredClone(state);
  const user = member({ entityIds: ['lift-18-2'] });
  const data = filterWorkspace(state, user).entities[0].data;
  assert.equal(data.providerOrganizationId, null);
  assert.equal(data.organizationId, 'org-manager');
  assert.equal(data.meterId, null);
  assert.equal(data.equipmentId, 'lift-18-2');
  assert.equal(data.linkedWorkId, 'work-lift-18');
  assert.equal(data.workId, null);
  assert.equal(data.linkedDocumentId, 'doc-lift');
  assert.equal(data.scopeNote, 'The meter is maintained by a separate team.');
  const technicalOnly = filterWorkspace(state, member({ entityIds: ['lift-18-2'], modules: ['overview', 'technical'] })).entities[0].data;
  assert.equal(technicalOnly.linkedWorkId, null);
  assert.equal(technicalOnly.linkedDocumentId, null);
  assert.deepEqual(state, original);
});

test('meter-only projections require both reading references and both relation endpoints to be readable', () => {
  const state = assigned();
  const meter = state.entities.find(entity => entity.id === 'meter-water-18')!;
  state.entities.push({ ...structuredClone(meter), id: 'meter-child', parentId: meter.id });
  const reading = { id: 'reading-visible', meterId: meter.id, entityId: meter.id, date: '2026-11-30', value: 20000, source: 'Inspection', createdAt: NOW, version: 1, voidedAt: null, voidReason: null };
  state.readings = [reading, { ...reading, id: 'reading-hidden-entity', entityId: 'building-19' }, { ...reading, id: 'reading-hidden-meter', meterId: 'meter-water-19' }];
  state.relations.push({ id: 'relation-meter-visible', fromId: meter.id, toId: 'meter-child', type: 'measures', label: 'Submeter', source: 'Inspection' });
  const filtered = filterWorkspace(state, member({ entityIds: [meter.id] }));
  assert.equal(filtered.entities.find(entity => entity.id === meter.id)!.parentId, null);
  assert.deepEqual(filtered.readings?.map(item => item.id), ['reading-visible']);
  assert.deepEqual(filtered.relations.map(item => item.id), ['relation-meter-visible']);
  assert.equal(JSON.stringify(filtered).includes('building-19'), false);
  assert.equal(JSON.stringify(filtered).includes('meter-water-19'), false);
  assert.equal(state.entities.find(entity => entity.id === meter.id)!.parentId, 'building-18');
  assert.equal(state.readings.length, 3);
});
