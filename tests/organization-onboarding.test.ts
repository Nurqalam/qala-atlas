import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import { accessCalendarDay, assignmentReadiness, assignmentScopeSignature, effectiveInvitationModules, invitationExpiryFromDay, invitationIsPending, memberExpiryFromDay, membershipReadiness, organizationSetupStatus } from '../lib/organization-onboarding.ts';
import type { OrganizationAssignment, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceInvitation, WorkspaceMembership } from '../lib/membership-contracts.ts';

const NOW = '2026-11-30T10:00:00.000Z';
const member = (patch: Partial<WorkspaceMembership> = {}): WorkspaceMembership => ({ id: 'member-one', workspaceId: 'ws_' + 'a'.repeat(32), principalId: 'person-one', email: 'one@example.test', organizationId: 'org-manager', role: 'manager', entityIds: ['building-18'], modules: ['overview', 'works', 'documents'], validFrom: '2026-11-01T00:00:00.000Z', validTo: null, revokedAt: null, version: 1, createdBy: 'owner', ...patch });
const mandate = (patch: Partial<OrganizationAssignment> = {}): OrganizationAssignment => ({ id: 'assignment-one', organizationId: 'org-manager', entityIds: ['building-18'], modules: ['overview', 'works', 'documents'], validFrom: '2026-11-01T00:00:00.000Z', validTo: null, source: 'Договор обслуживания', revokedAt: null, version: 1, updatedAt: NOW, createdBy: 'owner', updatedBy: 'owner', ...patch });
const fixture = (patch: Partial<OrganizationAssignment> = {}): WorkspaceState => ({ ...createSeedState(), organizationAssignments: [mandate(patch)] });
const invitation = (patch: Partial<WorkspaceInvitation> = {}): WorkspaceInvitation => ({ id: 'invitation-one', workspaceId: 'ws_' + 'a'.repeat(32), email: 'one@example.test', organizationId: 'org-manager', role: 'manager', entityIds: ['building-18'], modules: ['overview', 'works', 'documents'], validTo: null, expiresAt: '2026-12-05T10:00:00.000Z', createdAt: '2026-11-29T10:00:00.000Z', acceptedAt: null, revokedAt: null, ...patch });
const access = (members: WorkspaceMembership[] = [], invitations: WorkspaceInvitation[] = []) => ({ members, invitations });

test('an unchanged displayed day respects a newly shortened organization deadline within that same day', () => {
  const original = '2026-12-10T12:00:00.000Z';
  const shortened = mandate({ validTo: '2026-12-10T10:00:00.000Z' });
  assert.equal(accessCalendarDay(original, true), accessCalendarDay(shortened.validTo!, true));
  assert.equal(memberExpiryFromDay('2026-12-10', shortened, original), shortened.validTo);
  assert.equal(memberExpiryFromDay('2026-12-10', mandate({ validTo: '2026-12-10T15:00:00.000Z' }), original), original, 'an unchanged personal deadline must not be extended to the mandate limit or end of day');
  assert.equal(memberExpiryFromDay('2026-12-10', undefined, original), original);
});

test('explicit day edits and organization changes resolve against the selected mandate without treating invalid dates as unlimited', () => {
  const original = '2026-12-10T12:00:00.000Z';
  const limit = mandate({ validTo: '2026-12-10T10:00:00.000Z' });
  assert.equal(memberExpiryFromDay('2026-12-09', limit, original), '2026-12-09T19:00:00.000Z');
  assert.equal(memberExpiryFromDay('2026-12-10', limit, undefined), limit.validTo, 'a changed organization provides its own precise limit');
  assert.equal(memberExpiryFromDay('', limit, null), limit.validTo);
  assert.equal(memberExpiryFromDay('', undefined, null), null);
  for (const day of ['2026-12-', '123456-01-01', '2026-02-30']) assert.throws(() => memberExpiryFromDay(day, limit, original));
});

test('organization setup requires its own current mandate even for active legacy memberships', () => {
  const state = createSeedState();
  assert.equal(membershipReadiness(state, member(), NOW), 'active');
  assert.equal(organizationSetupStatus(state, 'org-manager', access([member()]), NOW).status, 'missing_assignment');
  assert.equal(organizationSetupStatus(state, 'missing', access(), NOW).status, 'missing_organization');
  state.entities.find(entity => entity.id === 'org-manager')!.status = 'archived';
  assert.equal(membershipReadiness(state, member(), NOW), 'organization_inactive');
  assert.equal(organizationSetupStatus(state, 'org-manager', access([member()]), NOW).status, 'organization_archived');
});

test('organization setup distinguishes a pending invitation from an accepted working employee', () => {
  const state = fixture();
  const pending = organizationSetupStatus(state, 'org-manager', access([], [invitation()]), NOW);
  assert.equal(pending.status, 'members_needed');
  assert.equal(pending.pendingInvitations.length, 1);
  assert.equal(organizationSetupStatus(state, 'org-manager', null, NOW).status, 'members_loading');
  assert.equal(organizationSetupStatus(state, 'org-manager', access([member()]), NOW).status, 'ready');
  assert.equal(organizationSetupStatus(state, 'org-manager', access([member({ role: 'resident' })]), NOW).status, 'members_needed');
});

test('assignment periods are half-open and retain distinct future, expired and revoked statuses', () => {
  assert.equal(assignmentReadiness(mandate({ validFrom: NOW }), NOW), 'active');
  assert.equal(assignmentReadiness(mandate({ validTo: NOW }), NOW), 'expired');
  assert.equal(assignmentReadiness(mandate({ validFrom: '2026-12-01T00:00:00.000Z' }), NOW), 'scheduled');
  assert.equal(assignmentReadiness(mandate({ revokedAt: NOW }), NOW), 'revoked');
  assert.equal(assignmentReadiness(mandate({ validFrom: '2026-02-30T00:00:00.000Z' }), NOW), 'invalid');
  assert.equal(organizationSetupStatus(fixture({ validTo: NOW }), 'org-manager', access([member()]), NOW).status, 'assignment_expired');
  assert.equal(organizationSetupStatus(fixture({ validFrom: '2026-12-01T00:00:00.000Z' }), 'org-manager', access([member()]), NOW).status, 'assignment_scheduled');
  assert.equal(organizationSetupStatus(fixture({ revokedAt: NOW }), 'org-manager', access([member()]), NOW).status, 'assignment_revoked');
});

test('invalid or incomplete mandate contents never report completed setup', () => {
  for (const patch of [{ source: '' }, { entityIds: ['missing'] }, { modules: ['works'] as OrganizationAssignment['modules'] }, { entityIds: [] }]) {
    assert.equal(organizationSetupStatus(fixture(patch), 'org-manager', access([member()]), NOW).status, 'assignment_invalid');
  }
  const state = fixture();
  state.entities.find(entity => entity.id === 'building-18')!.status = 'archived';
  assert.equal(organizationSetupStatus(state, 'org-manager', access([member()]), NOW).status, 'assignment_invalid');
});

test('effective memberships intersect organization roots and modules and do not cross a nested house', () => {
  const state = fixture();
  assert.equal(membershipReadiness(state, member({ entityIds: ['building-19'] }), NOW), 'scope_missing');
  assert.equal(membershipReadiness(state, member({ modules: ['finance'] }), NOW), 'scope_missing');
  state.entities.find(entity => entity.id === 'building-19')!.parentId = 'building-18';
  assert.equal(membershipReadiness(state, member({ entityIds: ['building-19'] }), NOW), 'scope_missing');
  assert.equal(organizationSetupStatus(state, 'org-manager', access([member({ entityIds: ['building-19'] })]), NOW).status, 'members_needed');
});

test('revoked, expired, future and unrelated members cannot complete organization setup', () => {
  const state = fixture();
  for (const patch of [{ revokedAt: NOW }, { validTo: NOW }, { validFrom: '2026-12-01T00:00:00.000Z' }, { organizationId: 'org-lift' }]) {
    assert.equal(organizationSetupStatus(state, 'org-manager', access([member(patch)]), NOW).status, 'members_needed');
  }
  assert.equal(membershipReadiness(state, member({ revokedAt: NOW }), NOW), 'revoked');
  assert.equal(membershipReadiness(state, member({ validTo: NOW }), NOW), 'expired');
  assert.equal(membershipReadiness(state, member({ validFrom: '2026-12-01T00:00:00.000Z' }), NOW), 'scheduled');
  assert.equal(membershipReadiness(fixture({ revokedAt: NOW }), member(), NOW), 'assignment_inactive');
});

test('readable records authored by another organization do not count as editable employee scope', () => {
  const state = fixture({ entityIds: ['lift-18-2'] });
  state.entities.find(entity => entity.id === 'lift-18-2')!.createdByOrganizationId = 'org-lift';
  const user = member({ entityIds: ['lift-18-2'] });
  assert.equal(membershipReadiness(state, user, NOW), 'active');
  assert.equal(organizationSetupStatus(state, 'org-manager', access([user]), NOW).status, 'members_needed');
});

test('partial access listings do not claim an organization has no employees', () => {
  const state = fixture();
  assert.equal(organizationSetupStatus(state, 'org-manager', { ...access(), hasMore: { members: true, invitations: false } }, NOW).status, 'members_unknown');
  assert.equal(organizationSetupStatus(state, 'org-manager', { ...access([member()]), hasMore: { members: true, invitations: false } }, NOW).status, 'ready');
  const legacyResponse = access(Array.from({ length: 200 }, (_, index) => member({ id: 'other-' + index, organizationId: 'org-lift' })));
  assert.equal(organizationSetupStatus(state, 'org-manager', legacyResponse, NOW).status, 'members_unknown');
  assert.equal(organizationSetupStatus(state, 'org-manager', { ...legacyResponse, hasMore: { members: false, invitations: false } }, NOW).status, 'members_needed');
});

test('pending codes honor validity, acceptance, revocation and exact expiry', () => {
  assert.equal(invitationIsPending(invitation(), NOW), true);
  for (const patch of [{ acceptedAt: NOW }, { revokedAt: NOW }, { expiresAt: NOW }, { validTo: NOW }, { createdAt: '2026-12-01T00:00:00.000Z' }]) {
    assert.equal(invitationIsPending(invitation(patch), NOW), false);
  }
});

test('invitation day uses Aktau midnight and preserves a more precise mandate expiry', () => {
  assert.equal(invitationExpiryFromDay('2026-11-30', undefined), '2026-11-30T19:00:00.000Z');
  assert.equal(accessCalendarDay('2026-11-30T19:00:00.000Z', true), '2026-11-30');
  assert.equal(accessCalendarDay('2026-11-30T19:00:00.000Z'), '2026-12-01');
  assert.equal(invitationExpiryFromDay('', undefined), null);
  const assignment = mandate({ validTo: '2026-11-30T15:37:00.000Z' });
  assert.equal(invitationExpiryFromDay('', assignment), assignment.validTo);
  assert.equal(invitationExpiryFromDay('2026-11-30', assignment), assignment.validTo);
  assert.equal(invitationExpiryFromDay('2026-11-29', assignment), '2026-11-29T19:00:00.000Z');
  assert.throws(() => invitationExpiryFromDay('2026-02-30', undefined), /не существует/);
});

test('invitation review detects scope changes and intersects role and organization modules', () => {
  const assignment = mandate();
  assert.notEqual(assignmentScopeSignature(assignment, 'active'), assignmentScopeSignature({ ...assignment, version: 2 }, 'active'));
  assert.notEqual(assignmentScopeSignature(assignment, 'active'), assignmentScopeSignature(assignment, 'archived'));
  assert.deepEqual(effectiveInvitationModules(['overview', 'works'], ['overview', 'finance', 'works'], assignment, 'org-manager'), ['overview', 'works']);
  assert.deepEqual(effectiveInvitationModules(['overview', 'works'], ['overview', 'works'], undefined, 'org-manager'), []);
  assert.deepEqual(effectiveInvitationModules(['overview', 'works'], ['overview', 'works'], undefined, ''), ['overview', 'works']);
});
