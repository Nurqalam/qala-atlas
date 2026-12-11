import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../lib/api-error.ts';
import { ALL_SECTIONS, authorizeMutation, authorizeUpload, canReadDocument, filterWorkspace, organizationReferences, permitted, requireOwner, workspacePermissions } from '../lib/workspace-policy.ts';
import type { Entity, Mutation, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceMembership, WorkspaceSession } from '../lib/membership-contracts.ts';

const NOW = '2026-11-26T14:00:00.000Z';
const WORKSPACE = 'ws_' + 'a'.repeat(32);
const OTHER_WORKSPACE = 'ws_' + 'b'.repeat(32);

function entity(id: string, typeId: string, parentId: string | null, patch: Partial<Entity> = {}): Entity {
  return { id, typeId, parentId, name: id, description: 'Object description', address: 'Test address', status: 'active', visibility: 'public', data: {}, source: 'Test source', verified: false, version: 1, updatedAt: NOW, ...patch };
}

function fixture(): WorkspaceState {
  const state: WorkspaceState = {
    schemaVersion: 1, revision: 1, name: 'Permission fixture', mode: 'demo',
    types: [
      { id: 'city', label: 'City', plural: 'Cities', icon: 'city', color: '#000000', builtIn: true, version: 1, fields: [] },
      { id: 'building', label: 'Building', plural: 'Buildings', icon: 'building', color: '#000000', builtIn: true, version: 1, fields: [
        { key: 'builtYear', label: 'Built', type: 'number', section: 'technical' },
        { key: 'account', label: 'Account', type: 'text', section: 'finance' },
        { key: 'supplier', label: 'Supplier', type: 'text', section: 'utilities' },
      ] },
      { id: 'lift', label: 'Lift', plural: 'Lifts', icon: 'lift', color: '#000000', builtIn: true, version: 1, fields: [] },
      { id: 'meter', label: 'Meter', plural: 'Meters', icon: 'meter', color: '#000000', builtIn: true, version: 1, fields: [
        { key: 'reading', label: 'Reading', type: 'number', section: 'utilities' },
      ] },
      { id: 'organization', label: 'Organization', plural: 'Organizations', icon: 'office', color: '#000000', builtIn: true, version: 1, fields: [] },
    ],
    entities: [
      entity('city', 'city', null),
      entity('building-a', 'building', 'city', { data: { builtYear: 2001, account: 'secret-account-a', supplier: 'Water A', unregistered: 'secret-unregistered-field' } }),
      entity('building-b', 'building', 'city', { data: { builtYear: 2002, account: 'secret-account-b' }, visibility: 'members' }),
      entity('lift-a', 'lift', 'building-a', { visibility: 'staff' }),
      entity('meter-a', 'meter', 'building-a', { data: { reading: 100 } }),
      entity('meter-b', 'meter', 'building-b', { data: { reading: 200 } }),
      entity('provider', 'organization', 'city'),
    ],
    relations: [
      { id: 'relation-in', fromId: 'meter-a', toId: 'building-a', type: 'measures', label: 'Measures', source: 'Test' },
      { id: 'relation-cross', fromId: 'building-a', toId: 'building-b', type: 'adjacent', label: 'Cross-scope secret', source: 'Test' },
    ],
    works: [
      { id: 'work-a', entityId: 'lift-a', title: 'Service', description: 'Routine service', status: 'acceptance', priority: 'normal', contractorId: null, dueDate: '2026-12-01', plannedAmount: 321987.65, actualAmount: 123987.65, acceptedAt: null, source: 'Test', version: 1 },
      { id: 'work-b', entityId: 'building-b', title: 'Outside scope', description: 'Outside scope', status: 'planned', priority: 'normal', contractorId: null, dueDate: '2026-12-01', plannedAmount: 991123, actualAmount: 0, acceptedAt: null, source: 'Test', version: 1 },
    ],
    documents: ['public', 'members', 'staff'].map(visibility => ({ id: 'document-' + visibility, entityId: 'building-a', title: 'Document ' + visibility, category: 'Passport', filename: visibility + '.pdf', uploadedAt: NOW, validUntil: null, visibility: visibility as 'public' | 'members' | 'staff', source: 'Test', fileKey: 'secret-storage/' + visibility, mime: 'application/pdf', size: 120, version: 1 })),
    tariffs: ['a', 'b'].map(suffix => ({ id: 'tariff-' + suffix, entityId: 'building-' + suffix, providerId: 'provider', service: 'Water', rate: 17, unit: 'm3', validFrom: '2026-01-01', validTo: null, category: 'Residential', basis: 'Decision', demo: false, version: 1 })),
    ledger: ['a', 'b'].map(suffix => ({ id: 'ledger-' + suffix, entityId: 'building-' + suffix, fund: 'current', kind: 'income', amount: 986543.21, date: '2026-11-01', title: 'Private payment', workId: null, source: 'Test', version: 1 })),
    readings: ['a', 'b'].map(suffix => ({ id: 'reading-' + suffix, meterId: 'meter-' + suffix, entityId: 'meter-' + suffix, date: '2026-11-01', value: 100, source: 'Test', createdAt: NOW, version: 1, voidedAt: null, voidReason: null })),
    audit: [
      { id: 'audit-overview', entityId: 'building-a', action: 'entity.update', description: 'secret-account-a was changed', actor: 'private-person@example.test', at: NOW, previous: { account: 'secret-account-old' }, current: { account: 'secret-account-new' } },
      { id: 'audit-finance', entityId: 'building-a', action: 'ledger.create', description: 'secret payment 986543.21', actor: 'Private accountant', at: NOW },
      { id: 'audit-utility', entityId: 'meter-a', action: 'reading.create', description: 'secret consumption detail', actor: 'Private meter reader', at: NOW },
      { id: 'audit-outside', entityId: 'building-b', action: 'entity.update', description: 'Outside scope secret', actor: 'Private operator', at: NOW },
      { id: 'audit-global', entityId: null, action: 'workspace.created', description: 'Workspace secret', actor: 'Private owner', at: NOW },
      { id: 'audit-work', entityId: 'lift-a', action: 'work.update', description: 'Work secret 321987.65', actor: 'Private contractor', at: NOW, current: { actualAmount: 123987.65 } },
    ],
  };
  state.documents.push({ ...state.documents[0], id: 'document-outside', entityId: 'building-b', title: 'Outside document' });
  return state;
}

function session(patch: Partial<WorkspaceMembership> = {}): WorkspaceSession {
  return { principalId: 'member-principal', email: 'member@example.test', actor: 'Member', workspaceId: WORKSPACE, ownerId: 'owner-principal', isOwner: false, membership: {
    id: 'membership-1', workspaceId: WORKSPACE, principalId: 'member-principal', email: 'member@example.test', organizationId: null, role: 'manager', entityIds: ['building-a'], modules: [...ALL_SECTIONS], validFrom: '2020-01-01T00:00:00.000Z', validTo: null, revokedAt: null, version: 1, createdBy: 'owner-principal', ...patch,
  } };
}

function denied(state: WorkspaceState, user: WorkspaceSession, mutation: Mutation, status = 403): void {
  assert.throws(() => authorizeMutation(state, user, mutation), (error: unknown) => error instanceof ApiError && error.status === status);
}

test('owner retains complete data and rights, while membership scopes include descendants only', () => {
  const state = fixture();
  const owner = { ...session(), principalId: 'owner-principal', isOwner: true, membership: null };
  assert.equal(filterWorkspace(state, owner), state);
  assert.equal(permitted(state, owner, 'missing', 'overview'), false);
  assert.deepEqual(workspacePermissions(state, owner)['building-b'], { read: ALL_SECTIONS, edit: ALL_SECTIONS, accept: true });
  assert.doesNotThrow(() => requireOwner(owner));
  assert.throws(() => requireOwner(session()), { code: 'OWNER_REQUIRED' });
  assert.equal(permitted(state, session(), 'lift-a', 'technical', 'edit', NOW), true);
  assert.equal(permitted(state, session(), 'city', 'overview', 'read', NOW), false);
  assert.equal(permitted(state, session(), 'building-b', 'overview', 'read', NOW), false);
});

test('principal, workspace, validity period and revocation are independent mandatory bindings', () => {
  const state = fixture();
  const invalid: Partial<WorkspaceMembership>[] = [
    { principalId: 'another-principal' }, { workspaceId: OTHER_WORKSPACE },
    { validFrom: '2099-01-01T00:00:00.000Z' }, { validTo: '2020-01-01T00:00:00.000Z' },
    { revokedAt: NOW },
  ];
  for (const patch of invalid) {
    const user = session(patch);
    assert.equal(permitted(state, user, 'building-a', 'overview', 'edit', NOW), false, JSON.stringify(patch));
    assert.deepEqual(workspacePermissions(state, user), {});
    const filtered = filterWorkspace(state, user);
    for (const records of [filtered.entities, filtered.relations, filtered.types, filtered.works, filtered.documents, filtered.tariffs, filtered.ledger, filtered.readings, filtered.audit]) assert.equal(records?.length, 0);
    denied(state, user, { action: 'entity.update', id: 'building-a', version: 1, patch: { name: 'Forbidden' } });
  }
  assert.equal(permitted(state, { ...session(), membership: null }, 'building-a', 'overview', 'read', NOW), false);
  assert.equal(permitted(state, session({ validTo: NOW }), 'building-a', 'overview', 'read', NOW), false);
  assert.equal(permitted(state, session({ validFrom: NOW }), 'building-a', 'overview', 'read', NOW), true);
});

test('role permissions intersect assigned modules and entity visibility', () => {
  const state = fixture();
  const lift = session({ role: 'lift' });
  assert.equal(permitted(state, lift, 'lift-a', 'works', 'edit', NOW), true);
  assert.equal(permitted(state, lift, 'lift-a', 'works', 'accept', NOW), false);
  assert.equal(permitted(state, lift, 'building-a', 'finance', 'read', NOW), false);
  const resident = session({ role: 'resident' });
  assert.equal(permitted(state, resident, 'building-a', 'finance', 'read', NOW), true);
  assert.equal(permitted(state, resident, 'building-a', 'technical', 'edit', NOW), false);
  assert.equal(permitted(state, resident, 'lift-a', 'technical', 'read', NOW), false);
  const visitor = session({ role: 'public', entityIds: ['city'] });
  assert.equal(permitted(state, visitor, 'building-a', 'overview', 'read', NOW), true);
  assert.equal(permitted(state, visitor, 'building-b', 'overview', 'read', NOW), false);
  assert.equal(permitted(state, visitor, 'building-a', 'finance', 'read', NOW), false);
  assert.deepEqual(workspacePermissions(state, resident)['building-a'].edit, []);
  assert.equal(workspacePermissions(state, resident)['building-a'].accept, false);
});

test('passport edits authorize every field and reject structure, schema and out-of-scope changes', () => {
  const state = fixture();
  const user = session({ modules: ['overview', 'technical'] });
  assert.doesNotThrow(() => authorizeMutation(state, user, { action: 'entity.update', id: 'building-a', version: 1, patch: { data: { builtYear: 2004 }, source: 'Inspection' } }));
  denied(state, user, { action: 'entity.update', id: 'building-a', version: 1, patch: { data: { builtYear: 2004, account: 'Escalated finance edit' } } });
  denied(state, user, { action: 'entity.update', id: 'building-b', version: 1, patch: { data: { builtYear: 2004 } } });
  denied(state, user, { action: 'entity.update', id: 'building-a', version: 1, patch: { data: { hidden: 'Unregistered' } } }, 422);
  for (const patch of [{ parentId: 'building-b' }, { typeId: 'city' }, { visibility: 'public' as const }, { position: { x: 0, z: 0, width: 1, depth: 1, height: 1 } }]) {
    denied(state, user, { action: 'entity.update', id: 'building-a', version: 1, patch });
  }
  const technicalOnly = session({ modules: ['technical'] });
  assert.doesNotThrow(() => authorizeMutation(state, technicalOnly, { action: 'entity.update', id: 'building-a', version: 1, patch: { data: { builtYear: 2005 } } }));
  denied(state, technicalOnly, { action: 'entity.update', id: 'building-a', version: 1, patch: { data: { builtYear: 2005 }, source: 'Global provenance edited with partial field rights' } });
});

test('new objects and schema changes require the workspace owner even for an operator member', () => {
  const state = fixture(); const operator = session({ role: 'operator', entityIds: ['city'] });
  const { id: entityId, version: entityVersion, updatedAt, verified, ...input } = state.entities[1];
  void entityId; void entityVersion; void updatedAt; void verified;
  denied(state, operator, { action: 'entity.create', entity: input });
  denied(state, operator, { action: 'type.create', definition: { id: 'custom', label: 'Custom', plural: 'Custom', icon: 'box', color: '#000000', fields: [] } });
  denied(state, operator, { action: 'type.field.add', typeId: 'building', field: { key: 'custom', label: 'Custom', type: 'text', section: 'overview' } });
});

test('relation mutations require access to both endpoints for creation and deletion', () => {
  const state = fixture(); const user = session({ modules: ['overview', 'relations'] });
  const relation = { fromId: 'meter-a', toId: 'building-a', type: 'measures' as const, label: 'Measures', source: 'Test' };
  assert.doesNotThrow(() => authorizeMutation(state, user, { action: 'relation.create', relation }));
  assert.doesNotThrow(() => authorizeMutation(state, user, { action: 'relation.delete', id: 'relation-in' }));
  denied(state, user, { action: 'relation.create', relation: { ...relation, toId: 'building-b' } });
  denied(state, user, { action: 'relation.create', relation: { ...relation, fromId: 'building-b' } });
  denied(state, user, { action: 'relation.delete', id: 'relation-cross' });
  denied(state, user, { action: 'relation.delete', id: 'missing' }, 404);
  denied(state, session({ modules: ['overview'] }), { action: 'relation.delete', id: 'relation-in' });
});

test('work acceptance is role-bound and a new budget additionally requires financial edit rights', () => {
  const state = fixture(); const lift = session({ role: 'lift', modules: ['overview', 'works'] });
  assert.doesNotThrow(() => authorizeMutation(state, lift, { action: 'work.update', id: 'work-a', version: 1, status: 'acceptance' }));
  denied(state, lift, { action: 'work.update', id: 'work-a', version: 1, status: 'completed' });
  assert.doesNotThrow(() => authorizeMutation(state, session({ modules: ['overview', 'works'] }), { action: 'work.update', id: 'work-a', version: 1, status: 'completed' }));
  denied(state, session(), { action: 'work.update', id: 'work-b', version: 1, status: 'completed' });
  const work: Extract<Mutation, { action: 'work.create' }>['work'] = { entityId: 'lift-a', title: 'New service', description: 'Inspection', status: 'planned', priority: 'normal', contractorId: null, dueDate: '2026-12-01', plannedAmount: 0, actualAmount: 0, source: 'Test' };
  assert.doesNotThrow(() => authorizeMutation(state, lift, { action: 'work.create', work }));
  denied(state, lift, { action: 'work.create', work: { ...work, plannedAmount: 1 } });
  assert.doesNotThrow(() => authorizeMutation(state, session(), { action: 'work.create', work: { ...work, plannedAmount: 1 } }));
});

test('tariff relocation checks both old and new object scopes', () => {
  const state = fixture(); const user = session({ modules: ['overview', 'utilities'], organizationId: 'provider' });
  assert.doesNotThrow(() => authorizeMutation(state, user, { action: 'tariff.update', id: 'tariff-a', version: 1, patch: { rate: 20 } }));
  denied(state, user, { action: 'tariff.update', id: 'tariff-a', version: 1, patch: { entityId: 'building-b' } });
  denied(state, user, { action: 'tariff.update', id: 'tariff-b', version: 1, patch: { entityId: 'building-a' } });
  denied(state, user, { action: 'tariff.update', id: 'missing', version: 1, patch: { rate: 1 } }, 404);
  const { id, version, demo, ...tariff } = state.tariffs[0]; void id; void version; void demo;
  assert.doesNotThrow(() => authorizeMutation(state, user, { action: 'tariff.create', tariff }));
  denied(state, user, { action: 'tariff.create', tariff: { ...tariff, entityId: 'building-b' } });
});

test('lift organizations can manage their scoped tariffs without finance or acceptance powers', () => {
  const state = fixture(); const user = session({ role: 'lift', entityIds: ['lift-a'], modules: ['overview', 'utilities', 'works', 'finance'], organizationId: 'provider' });
  const tariff = { entityId: 'lift-a', providerId: 'provider', service: 'Lift maintenance', rate: 150, unit: 'KZT/month', validFrom: '2026-01-01', validTo: null, category: 'Residential', basis: 'Service agreement' };
  assert.doesNotThrow(() => authorizeMutation(state, user, { action: 'tariff.create', tariff }));
  state.tariffs.push({ ...tariff, id: 'tariff-lift', demo: false, version: 1 });
  assert.doesNotThrow(() => authorizeMutation(state, user, { action: 'tariff.update', id: 'tariff-lift', version: 1, patch: { rate: 155 } }));
  denied(state, user, { action: 'tariff.create', tariff: { ...tariff, entityId: 'building-a' } });
  denied(state, user, { action: 'tariff.create', tariff: { ...tariff, entityId: 'building-b' } });
  denied(state, user, { action: 'tariff.update', id: 'tariff-lift', version: 1, patch: { entityId: 'building-b' } });
  denied(state, user, { action: 'work.update', id: 'work-a', version: 1, status: 'completed' });
  assert.equal(permitted(state, user, 'lift-a', 'finance', 'read', NOW), false);
  const projected = filterWorkspace(state, user);
  assert.deepEqual(projected.tariffs.map(item => item.id), ['tariff-lift']);
  assert.equal(projected.ledger.length, 0);
});

test('meter readings and financial entries authorize the existing record scope when voiding', () => {
  const state = fixture(); const utilityUser = session({ modules: ['overview', 'utilities'] });
  const financeUser = session({ modules: ['overview', 'finance'] });
  const reading = { meterId: 'meter-a', date: '2026-11-02', value: 110, source: 'Test' };
  assert.doesNotThrow(() => authorizeMutation(state, utilityUser, { action: 'reading.create', reading }));
  denied(state, utilityUser, { action: 'reading.create', reading: { ...reading, meterId: 'meter-b' } });
  assert.doesNotThrow(() => authorizeMutation(state, utilityUser, { action: 'reading.void', id: 'reading-a', version: 1, reason: 'Incorrect' }));
  denied(state, utilityUser, { action: 'reading.void', id: 'reading-b', version: 1, reason: 'Incorrect' });
  denied(state, financeUser, { action: 'reading.void', id: 'reading-a', version: 1, reason: 'Incorrect' });
  const entry = { entityId: 'building-a', fund: 'current' as const, kind: 'income' as const, amount: 10, date: '2026-11-02', title: 'Payment', workId: null, source: 'Test' };
  assert.doesNotThrow(() => authorizeMutation(state, financeUser, { action: 'ledger.create', entry }));
  denied(state, financeUser, { action: 'ledger.create', entry: { ...entry, entityId: 'building-b' } });
  assert.doesNotThrow(() => authorizeMutation(state, financeUser, { action: 'ledger.void', id: 'ledger-a', version: 1, reason: 'Incorrect' }));
  denied(state, financeUser, { action: 'ledger.void', id: 'ledger-b', version: 1, reason: 'Incorrect' });
  denied(state, utilityUser, { action: 'ledger.void', id: 'ledger-a', version: 1, reason: 'Incorrect' });
});

test('filtered workspace removes hidden module data, financial work amounts, storage keys and audit snapshots', () => {
  const state = fixture(); const before = structuredClone(state);
  const user = session({ modules: ['overview', 'technical', 'works', 'documents', 'relations', 'history'] });
  const result = filterWorkspace(state, user);
  assert.deepEqual(result.entities.map(e => e.id), ['building-a', 'lift-a', 'meter-a']);
  assert.deepEqual(result.entities[0].data, { builtYear: 2001 });
  assert.deepEqual(result.entities.find(e => e.id === 'meter-a')!.data, {});
  assert.deepEqual(result.relations.map(r => r.id), ['relation-in']);
  assert.equal(result.works.length, 1);
  assert.equal(result.works[0].costsRestricted, true);
  assert.equal(result.works[0].plannedAmount, 0);
  assert.equal(result.works[0].actualAmount, 0);
  assert.equal(result.ledger.length, 0); assert.equal(result.tariffs.length, 0); assert.equal(result.readings!.length, 0);
  assert.equal(result.documents.length, 3);
  assert.ok(result.documents.every(document => document.fileKey === null && document.entityId === 'building-a'));
  assert.deepEqual(result.audit.map(a => a.id), ['audit-overview', 'audit-work']);
  assert.ok(result.audit.every(a => !Object.hasOwn(a, 'previous') && !Object.hasOwn(a, 'current')));
  const serialized = JSON.stringify(result);
  for (const secret of ['secret-account', 'secret-unregistered', 'secret-storage', '321987.65', '123987.65', '986543.21', 'private-person', 'Private contractor', 'Outside scope secret', 'Workspace secret']) assert.equal(serialized.includes(secret), false, secret);
  assert.deepEqual(state, before, 'Filtering must never redact the canonical state in place');
});

test('financial and utilities projections remain separate and preserve allowed values', () => {
  const state = fixture();
  const finance = filterWorkspace(state, session({ modules: ['overview', 'finance', 'works', 'history'] }));
  assert.deepEqual(finance.entities[0].data, { account: 'secret-account-a' });
  assert.deepEqual(finance.ledger.map(e => e.id), ['ledger-a']);
  assert.equal(finance.works[0].plannedAmount, 321987.65);
  assert.equal(finance.works[0].costsRestricted, undefined);
  assert.ok(finance.audit.some(a => a.id === 'audit-finance'));
  assert.equal(finance.tariffs.length, 0); assert.equal(finance.readings!.length, 0);
  const utilities = filterWorkspace(state, session({ modules: ['overview', 'utilities', 'history'] }));
  assert.deepEqual(utilities.entities[0].data, { supplier: 'Water A' });
  assert.deepEqual(utilities.tariffs.map(t => t.id), ['tariff-a']);
  assert.deepEqual(utilities.readings!.map(r => r.id), ['reading-a']);
  assert.deepEqual(utilities.audit.map(a => a.id), ['audit-overview', 'audit-utility']);
  assert.equal(utilities.ledger.length, 0); assert.equal(utilities.works.length, 0); assert.equal(utilities.documents.length, 0);
});

test('document download and upload policy enforces scope, visibility, read-only roles and publication control', () => {
  const state = fixture(); const resident = session({ role: 'resident', modules: ['overview', 'documents'] });
  assert.deepEqual(filterWorkspace(state, resident).documents.map(d => d.id), ['document-public', 'document-members']);
  assert.equal(canReadDocument(state, resident, state.documents.find(d => d.id === 'document-staff')!), false);
  assert.equal(canReadDocument(state, resident, state.documents.find(d => d.id === 'document-outside')!), false);
  assert.equal(filterWorkspace(state, session({ role: 'public' })).documents.length, 0);
  assert.throws(() => authorizeUpload(state, resident, 'building-a', 'staff'), { status: 403 });
  const manager = session({ modules: ['overview', 'documents'] });
  assert.doesNotThrow(() => authorizeUpload(state, manager, 'building-a', 'staff'));
  assert.throws(() => authorizeUpload(state, manager, 'building-b', 'staff'), { status: 403 });
  for (const visibility of ['public', 'members']) assert.throws(() => authorizeUpload(state, manager, 'building-a', visibility), { code: 'VISIBILITY' });
  assert.throws(() => authorizeUpload(state, session({ modules: ['overview'] }), 'building-a', 'staff'), { status: 403 });
});

test('a scoped lift member receives only its organization name and ID without passport or financial access', () => {
  const state = fixture();
  const provider = state.entities.find(item => item.id === 'provider')!;
  provider.name = 'Assigned lift service'; provider.address = 'Private organization address';
  provider.description = 'Private organization description'; provider.data = { contact: 'private@example.test', account: 'private-bank-account' };
  state.entities.push(entity('other-provider', 'organization', 'city', { name: 'Unrelated organization' }));
  state.ledger.push({ ...state.ledger[0], id: 'ledger-provider', entityId: 'provider' });
  const user = session({ role: 'lift', organizationId: 'provider', entityIds: ['lift-a'], modules: ['overview', 'utilities', 'technical', 'works'] });
  const before = structuredClone(state);
  const refs = organizationReferences(state, user, NOW);
  assert.deepEqual(refs, [{ id: 'provider', name: 'Assigned lift service' }]);
  assert.deepEqual(Object.keys(refs[0]).sort(), ['id', 'name']);
  const filtered = filterWorkspace(state, user);
  assert.deepEqual(filtered.entities.map(item => item.id), ['lift-a']);
  assert.equal(filtered.ledger.length, 0);
  assert.equal(filtered.works[0].costsRestricted, true);
  assert.equal(workspacePermissions(state, user).provider, undefined);
  for (const section of ['overview', 'technical', 'finance'] as const) assert.equal(permitted(state, user, 'provider', section, 'read', NOW), false);
  assert.doesNotThrow(() => authorizeMutation(state, user, { action: 'tariff.create', tariff: { entityId: 'lift-a', providerId: refs[0].id, service: 'Lift maintenance', rate: 150, unit: 'KZT/month', validFrom: '2026-01-01', validTo: null, category: 'Residential', basis: 'Service agreement' } }));
  const serialized = JSON.stringify({ state: filtered, organizationRefs: refs });
  for (const secret of ['Private organization address', 'Private organization description', 'private@example.test', 'private-bank-account', 'other-provider', 'Unrelated organization']) assert.equal(serialized.includes(secret), false, secret);
  refs[0].name = 'Caller edit';
  assert.deepEqual(state, before);
});

test('organization references reject invalid, expired, revoked or foreign memberships and invalid assignments', () => {
  const state = fixture();
  const valid = { organizationId: 'provider', role: 'lift' as const, entityIds: ['lift-a'] };
  const invalid: Partial<WorkspaceMembership>[] = [
    { principalId: 'another-principal' }, { workspaceId: OTHER_WORKSPACE }, { revokedAt: NOW },
    { validFrom: '2026-11-26T14:00:00.001Z' }, { validFrom: 'invalid-date' },
    { validTo: NOW }, { validTo: '2020-01-01T00:00:00.000Z' }, { validTo: 'invalid-date' },
    { organizationId: null }, { organizationId: 'missing' }, { organizationId: 'building-a' },
  ];
  for (const patch of invalid) assert.deepEqual(organizationReferences(state, session({ ...valid, ...patch }), NOW), [], JSON.stringify(patch));
  assert.deepEqual(organizationReferences(state, { ...session(valid), membership: null }, NOW), []);
  assert.deepEqual(organizationReferences(state, session(valid), 'invalid-date'), []);
  assert.deepEqual(organizationReferences(state, session({ ...valid, validFrom: NOW, validTo: '2026-11-26T14:00:00.001Z' }), NOW), [{ id: 'provider', name: 'provider' }]);
});

test('owner organization references contain every organization and only its ID and name', () => {
  const state = fixture(); state.entities.push(entity('other-provider', 'organization', 'city', { name: 'Other organization', data: { account: 'Private' } }));
  const owner = { ...session(), principalId: 'owner-principal', isOwner: true, membership: null };
  assert.deepEqual(organizationReferences(state, owner, NOW), [{ id: 'provider', name: 'provider' }, { id: 'other-provider', name: 'Other organization' }]);
});
