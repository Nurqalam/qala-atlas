import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compile } from '@tailwindcss/node';
import { Scanner, type SourceEntry } from '@tailwindcss/oxide';

const root = fileURLToPath(new URL('../', import.meta.url));
const stylesheet = path.join(root, 'app/globals.css');
const relative = (file: string) => path.relative(root, file).split(path.sep).join('/');

test('compiled Tailwind sources retain app components and exclude public data and binary models', { timeout: 10_000 }, async () => {
  const compiled = await compile(readFileSync(stylesheet, 'utf8'), {
    base: path.dirname(stylesheet), from: stylesheet, onDependency() {},
  });
  // Match @tailwindcss/postcss: automatic project sources plus compiler directives.
  const automatic: SourceEntry[] = compiled.root === 'none' ? [] : compiled.root === null
    ? [{ base: root, pattern: '**/*', negated: false }]
    : [{ ...compiled.root, negated: false }];
  const files = new Set(new Scanner({ sources: [...automatic, ...compiled.sources] }).files.map(relative));

  for (const file of ['app/page.tsx', 'app/layout.tsx', 'components/CityApp.tsx', 'components/AktauDossier.tsx']) {
    assert.ok(files.has(file), `Application source must remain discoverable: ${file}`);
  }
  assert.deepEqual([...files].filter(file => file.startsWith('public/')), [],
    'Public geodata and binary assets must never be read for utility candidates');

  // Positive control checks discovery only. Calling scan() on the GLB reproduced
  // the build stall, so this regression test deliberately never reads its contents.
  const unfiltered = new Set(new Scanner({
    sources: [{ base: root, pattern: '**/*', negated: false }],
  }).files.map(relative));
  assert.ok(unfiltered.has('public/data/aktau/aktau-city.glb'), 'The regression fixture must exist and be discoverable without exclusions');
  assert.ok(unfiltered.has('public/data/aktau/city.json'), 'Geographic JSON must also be covered by the exclusion');
});
