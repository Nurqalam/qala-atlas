// A complete trusted source copy with sibling data/targets; production has no
// special exception for tests or for outputs/ paths inside its own source tree.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { inventory } from '../scripts/operations-verify.mjs';
import { sha256 } from '../scripts/package-local-project.mjs';
export const projectRoot = fileURLToPath(new URL('../', import.meta.url));
export async function createReviewTool(directory) {
  assert.ok(path.isAbsolute(directory));
  const relative = path.relative(path.join(projectRoot, 'outputs'), directory);
  assert.match(relative, /^archive-review1-[^\\/]+(?:[\\/].*)?$/u);
  assert.ok(!relative.split(/[\\/]/u).includes('..'));
  const source = await inventory(projectRoot);
  await fs.mkdir(directory);
  for (const f of source.files) {
    const bytes = await fs.readFile(path.join(projectRoot, f.path));
    assert.equal(bytes.length, f.bytes); assert.equal(sha256(bytes), f.sha256);
    const target = path.join(directory, f.path);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, bytes, { flag: 'wx' });
  }
  await fs.symlink(path.join(projectRoot, 'node_modules'), path.join(directory, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const result = { sourceRoot: projectRoot, toolRoot: directory, sourceFiles: source.sourceFiles, sourceTreeSha256: source.sourceTreeSha256, files: source.files };
  await fs.writeFile(path.join(path.dirname(directory), 'tool-source.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  return result;
}
