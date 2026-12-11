import test from 'node:test';
import assert from 'node:assert/strict';
import type { RequestInput, RequestMutation } from '../lib/request-contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';
import { applyRequestMutation, assertRequestsAppendOnly, requestProjection, validateStoredRequests } from '../lib/requests.ts';
import { createSeedState } from '../lib/seed.ts';

const NOW = '2026-12-01T12:00:00.000Z';
const SPACE = 'ws_' + 'a'.repeat(32);
const KEY = 'da51e0c7-2d82-419d-9314-94ebc473e4fc';
const INPUT: RequestInput = { entityId: 'building-18', kind: 'general', title: 'План работ', text: 'Какие работы предусмотрены?', applicantRelation: 'tenant', relationBasis: 'Пользование помещением по договору.' };
function applicant(name: string): WorkspaceSession {
  return { workspaceId: SPACE, ownerId: 'workspace-owner', principalId: `principal-${name}`, email: `${name}@example.test`, actor: name, isOwner: false,
    membership: { id: `member-${name}`, workspaceId: SPACE, principalId: `principal-${name}`, email: `${name}@example.test`, organizationId: null, role: 'resident', entityIds: ['building-18'], modules: ['overview'], validFrom: '2020-01-01T00:00:00Z', validTo: '2099-01-01T00:00:00Z', revokedAt: null, version: 1, createdBy: 'workspace-owner' } };
}
const FIRST = applicant('first'), SECOND = applicant('second');
const submit = (input: RequestInput = INPUT, clientSubmissionId = KEY): Extract<RequestMutation, { action: 'request.submit' }> => ({ action: 'request.submit', version: 0, input, clientSubmissionId });

test('a retry after an ambiguous response returns the same request without another history event or revision', () => {
  const before = createSeedState();
  const state = applyRequestMutation(before, FIRST, submit({ ...INPUT, title: '  План работ  ', text: ' Какие работы предусмотрены? ', relationBasis: ' Пользование помещением по договору. ' }), [], NOW).state;
  const snapshot = structuredClone(state);
  const retried = applyRequestMutation(state, FIRST, submit(INPUT, KEY.toUpperCase()), [], '2026-12-01T12:01:00.000Z');
  assert.equal(retried.state, state);
  assert.deepEqual(state, snapshot);
  assert.equal(state.requests?.length, 1);
  assert.equal(state.requests![0].history.length, 1);
  assert.equal(state.requestEvents?.length, 1);
  assert.equal(state.revision, before.revision + 1);
  assert.deepEqual(retried.targetMemberships, []);
  validateStoredRequests(state);
});

test('the same submission key from a different authenticated applicant creates a separate private request', () => {
  const first = applyRequestMutation(createSeedState(), FIRST, submit(), [], NOW).state;
  const both = applyRequestMutation(first, SECOND, submit(), [], NOW).state;
  assert.equal(both.requests?.length, 2);
  assert.notEqual(both.requests![0].id, both.requests![1].id);
  assert.equal(requestProjection(both, FIRST, NOW).length, 1);
  assert.equal(requestProjection(both, SECOND, NOW).length, 1);
  assert.equal(requestProjection(both, FIRST, NOW)[0].id, first.requests![0].id);
  for (const session of [FIRST, SECOND, { ...FIRST, isOwner: true, principalId: FIRST.ownerId, membership: null }]) {
    assert.ok(requestProjection(both, session, NOW).every(record => !Object.hasOwn(record, 'submissionId')));
  }
  validateStoredRequests(both);
});

test('changing an already submitted payload needs a new form, while stored keys remain immutable and valid UUIDs', () => {
  const state = applyRequestMutation(createSeedState(), FIRST, submit(), [], NOW).state;
  const snapshot = structuredClone(state);
  assert.throws(() => applyRequestMutation(state, FIRST, submit({ ...INPUT, text: 'Совсем другой вопрос' }), [], NOW), { status: 409, code: 'REQUEST_SUBMISSION_CONFLICT' });
  assert.deepEqual(state, snapshot);
  assert.throws(() => applyRequestMutation(state, FIRST, submit(INPUT, 'not-a-uuid'), [], NOW), { status: 422, code: 'REQUEST_VALIDATION' });
  const changedKey = structuredClone(state); changedKey.requests![0].submissionId = '225c3c62-e04e-4897-bad8-6e74aaf284a5';
  assert.throws(() => assertRequestsAppendOnly(state, changedKey), { code: 'REQUEST_HISTORY' });
  const malformed = structuredClone(state); malformed.requests![0].submissionId = 'invalid';
  assert.throws(() => validateStoredRequests(malformed), { code: 'REQUEST_VALIDATION' });
  const duplicate = structuredClone(state); duplicate.requests!.push({ ...structuredClone(duplicate.requests![0]), id: 'request-another' });
  assert.throws(() => validateStoredRequests(duplicate), { code: 'REQUEST_VALIDATION' });
});
