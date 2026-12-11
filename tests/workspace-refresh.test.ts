import test from 'node:test';
import assert from 'node:assert/strict';
import { acceptsWorkspaceRefresh, type WorkspaceRefreshSnapshot } from '../lib/workspace-refresh.ts';

const initial: WorkspaceRefreshSnapshot = { workspaceId: 'ws_' + 'a'.repeat(32), revision: 40, generation: 7, mutationEpoch: 3, busy: false };
const response = { workspaceId: initial.workspaceId, revision: 41 };

test('same-workspace refresh accepts newer data and equal-revision permission changes', () => {
  assert.equal(acceptsWorkspaceRefresh(initial, initial, response), true);
  assert.equal(acceptsWorkspaceRefresh(initial, initial, { ...response, revision: 40 }), true);
});

test('refresh started before a write cannot undo it, including a completed write at the same revision', () => {
  assert.equal(acceptsWorkspaceRefresh(initial, { ...initial, busy: true }, response), false);
  assert.equal(acceptsWorkspaceRefresh(initial, { ...initial, mutationEpoch: 4 }, response), false);
  assert.equal(acceptsWorkspaceRefresh(initial, { ...initial, mutationEpoch: 5, revision: 40 }, response), false);
});

test('workspace switch and switch-away-back invalidate an old refresh', () => {
  const different = { ...initial, workspaceId: 'ws_' + 'b'.repeat(32) };
  assert.equal(acceptsWorkspaceRefresh(initial, different, response), false);
  assert.equal(acceptsWorkspaceRefresh(initial, { ...initial, generation: 9 }, response), false);
  assert.equal(acceptsWorkspaceRefresh(initial, initial, { ...response, workspaceId: different.workspaceId }), false);
  assert.equal(acceptsWorkspaceRefresh(initial, initial, { revision: 41 }), false);
});

test('deliberate reload and newer displayed state take precedence over a late background result', () => {
  assert.equal(acceptsWorkspaceRefresh(initial, { ...initial, generation: 8 }, response), false);
  assert.equal(acceptsWorkspaceRefresh(initial, { ...initial, revision: 42 }, response), false);
  assert.equal(acceptsWorkspaceRefresh(initial, { ...initial, revision: 41 }, response), true);
});

test('malformed or regressing revisions never become displayed workspace data', () => {
  for (const revision of [39, -1, NaN, Infinity, 40.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(acceptsWorkspaceRefresh(initial, initial, { ...response, revision }), false, String(revision));
  }
});
