import assert from 'node:assert/strict';
import test from 'node:test';
import { FEATURED_HOUSE_ID } from '../lib/aktau-evidence.ts';
import { createCaspianState } from '../lib/caspian-seed.ts';
import { formatT2DemoMapRoute, getT2DemoRequest } from '../lib/caspian-t2-demo.ts';
import { parseAktauRoute } from '../lib/house-passport-route.ts';
import type { HouseRequest } from '../lib/request-contracts.ts';

test('the T-2 launcher selects the real Green Plaza contour in the current workspace', () => {
  const workspaceId = 'ws_' + 'a'.repeat(32);
  const route = parseAktauRoute(formatT2DemoMapRoute({ workspaceId }));
  assert.equal(route?.view, 'city');
  assert.equal(route?.featureId, FEATURED_HOUSE_ID);
  assert.equal(route?.workspaceId, workspaceId);
});

test('the Green Plaza demo uses the visible request linked to the T-2 water case', () => {
  const state = createCaspianState('2026-12-11T12:00:00.000Z');
  const waterCase = state.entities.find(entity => entity.id === 'CS28-H2-C01');
  assert.ok(waterCase);
  waterCase.data.caseRecordIds = JSON.stringify(['t2-request', 't2-incident']);
  const request = { id: 't2-request', entityId: 'CS28-H2', kind: 'maintenance' } as HouseRequest;
  const other = { id: 'other-request', entityId: 'CS28-H2', kind: 'maintenance' } as HouseRequest;
  state.requests = [other, request];
  state.caseNavigationReferences = [
    { id: 'other-incident', kind: 'city-incident', title: 'Другое обращение Т-2', sourceRequestId: other.id },
    { id: 't2-incident', kind: 'city-incident', title: 'Утечка', sourceRequestId: request.id },
  ];
  assert.equal(getT2DemoRequest(state), request);
  assert.equal(getT2DemoRequest({ ...state, mode: 'operational' }), undefined);
  assert.equal(getT2DemoRequest({ ...state, requests: [other] }), undefined);
  const residentProjection = { ...state, caseNavigationReferences: [], requests: [request] };
  waterCase.data.caseRecordIds = JSON.stringify(['t2-request']);
  assert.equal(getT2DemoRequest(residentProjection), request);
  waterCase.data.caseRecordIds = 'invalid JSON';
  assert.equal(getT2DemoRequest(state), undefined);
});
