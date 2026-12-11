import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { assertRestorePathSeparation } from '../scripts/local-archive.mjs';

const base = path.resolve('outputs/archive-review1-path-pure');
const tool = path.join(base, 'tool');
const stage = path.join(base, '.qr-stage.incomplete');

test('restore guard rejects equality, ancestors and every descendant of trusted code', () => {
  for (const target of [tool, base, path.join(tool, 'app/recovered'), path.join(tool, 'scripts/recovered'), path.join(tool, 'outputs/recovered'), path.join(tool, 'public/recovered')]) {
    assert.throws(() => assertRestorePathSeparation(tool, target, stage), /доверенного дерева приложения/u);
  }
});

test('restore guard checks staging independently from a disjoint final target', () => {
  for (const invalidStage of [tool, base, path.join(tool, 'app/.qr-stage.incomplete')]) {
    assert.throws(() => assertRestorePathSeparation(tool, path.join(base, 'restored'), invalidStage), /доверенного дерева приложения/u);
  }
});

test('restore guard permits an independent sibling target and sibling staging', () => {
  assert.doesNotThrow(() => assertRestorePathSeparation(tool, path.join(base, 'restored'), stage));
});

test('restore guard compares complete path segments and handles Windows casing', () => {
  assert.doesNotThrow(() => assertRestorePathSeparation(tool, path.join(base, 'tool-independent'), stage));
  if (process.platform === 'win32') assert.throws(() => assertRestorePathSeparation(tool.toUpperCase(), path.join(tool, 'app/r'), stage), /доверенного дерева приложения/u);
});
