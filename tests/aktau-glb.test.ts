import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { AktauDataset } from '../lib/aktau-types.ts';

interface Accessor { bufferView: number; componentType: number; count: number; type: string; min: number[]; max: number[] }
interface GlbDocument {
  asset: { version: string; copyright: string; extras: { sourceSha256: string; datasetId: string; originWgs84: number[] } };
  buffers: { byteLength: number }[];
  bufferViews: { buffer: number; byteOffset: number; byteLength: number; target: number }[];
  accessors: Accessor[];
  nodes: { name: string; mesh?: number; children?: number[]; extras?: { sourceId?: string; heightSource?: string; renderHeightMetres?: number; sourceHeightMetres?: number | null; sourceLevels?: number | null; footprintAreaM2?: number; roadSegmentCount?: number; areaCount?: number } }[];
  meshes: { primitives: { attributes: { POSITION: number }; indices?: number; material: number; mode: number }[] }[];
  materials: unknown[];
}
const source = readFileSync(new URL('../public/data/aktau/city.json', import.meta.url));
const city = JSON.parse(source.toString()) as AktauDataset;
const bytes = readFileSync(new URL('../public/data/aktau/aktau-city.glb', import.meta.url));
const jsonLength = bytes.readUInt32LE(12);
const document = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString()) as GlbDocument;
const binaryOffset = 28 + jsonLength;

test('whole-city GLB has valid aligned chunks, exact source identity and no external binary dependency', () => {
  assert.equal(bytes.readUInt32LE(0), 0x46546c67);
  assert.equal(bytes.readUInt32LE(4), 2);
  assert.equal(bytes.readUInt32LE(8), bytes.length);
  assert.equal(bytes.readUInt32LE(16), 0x4e4f534a);
  assert.equal(bytes.readUInt32LE(24 + jsonLength), 0x004e4942);
  assert.equal(jsonLength % 4, 0);
  assert.equal(binaryOffset + bytes.readUInt32LE(20 + jsonLength), bytes.length);
  assert.equal(document.buffers.length, 1);
  assert.equal(document.buffers[0].byteLength, bytes.length - binaryOffset);
  assert.equal(document.asset.version, '2.0');
  assert.equal(document.asset.extras.sourceSha256, createHash('sha256').update(source).digest('hex'));
  assert.equal(document.asset.extras.datasetId, city.manifest.datasetId);
  assert.deepEqual(document.asset.extras.originWgs84, city.manifest.origin);
  assert.match(document.asset.copyright, /ODbL 1\.0/);
  assert.ok(bytes.length < 25 * 1024 * 1024);
});

test('every real source building is a distinct 3D object with matching extent, height provenance and identifier', () => {
  const buildings = new Map(city.buildings.map(building => [building.id, building]));
  const exported = document.nodes.filter(node => node.extras?.sourceId);
  assert.equal(exported.length, city.buildings.length);
  assert.equal(new Set(exported.map(node => node.extras!.sourceId)).size, city.buildings.length);
  for (const node of exported) {
    const extras = node.extras!, building = buildings.get(extras.sourceId!); assert.ok(building);
    assert.equal(extras.heightSource, building.heightSource);
    assert.equal(extras.renderHeightMetres, building.height);
    assert.equal(extras.sourceHeightMetres, building.heightSource === 'height' ? building.height : null);
    assert.equal(extras.sourceLevels, building.levels);
    assert.equal(extras.footprintAreaM2, building.area);
    assert.notEqual(node.mesh, undefined);
    const primitive = document.meshes[node.mesh!].primitives[0], bounds = document.accessors[primitive.attributes.POSITION];
    assert.equal(primitive.mode, 4);
    const expectedMin = [building.bounds[0], building.minHeight, building.bounds[1]], expectedMax = [building.bounds[2], building.height, building.bounds[3]];
    for (let axis = 0; axis < 3; axis++) { assert.ok(Math.abs(bounds.min[axis] - expectedMin[axis]) < .01, `${building.id} minimum ${axis}`); assert.ok(Math.abs(bounds.max[axis] - expectedMax[axis]) < .01, `${building.id} maximum ${axis}`); }
  }
  assert.equal(document.nodes.reduce((sum, node) => sum + (node.extras?.roadSegmentCount || 0), 0), city.roads.length);
  assert.equal(document.nodes.reduce((sum, node) => sum + (node.extras?.areaCount || 0), 0), city.areas.length);
});

test('all GLB buffer ranges and index references remain within the declared geometry', () => {
  const sizes: Record<number, number> = { 5123: 2, 5125: 4, 5126: 4 };
  for (const view of document.bufferViews) {
    assert.equal(view.buffer, 0); assert.equal(view.byteOffset % 4, 0);
    assert.ok(view.byteOffset >= 0 && view.byteLength > 0 && view.byteOffset + view.byteLength <= document.buffers[0].byteLength);
  }
  for (const accessor of document.accessors) {
    assert.ok(Number.isInteger(accessor.count) && accessor.count > 0);
    const width = accessor.type === 'VEC3' ? 3 : 1, view = document.bufferViews[accessor.bufferView];
    assert.equal(accessor.count * width * sizes[accessor.componentType], view.byteLength);
    for (const n of [...accessor.min, ...accessor.max]) assert.ok(Number.isFinite(n));
  }
  for (const mesh of document.meshes) for (const primitive of mesh.primitives) {
    const positions = document.accessors[primitive.attributes.POSITION];
    assert.equal(positions.type, 'VEC3'); assert.equal(positions.componentType, 5126);
    assert.ok(primitive.material >= 0 && primitive.material < document.materials.length);
    if (primitive.indices === undefined) continue;
    const indices = document.accessors[primitive.indices], view = document.bufferViews[indices.bufferView], width = sizes[indices.componentType];
    assert.equal(indices.count % (primitive.mode === 4 ? 3 : 2), 0);
    for (let i = 0; i < indices.count; i++) {
      const offset = binaryOffset + view.byteOffset + i * width;
      const value = width === 2 ? bytes.readUInt16LE(offset) : bytes.readUInt32LE(offset);
      assert.ok(value < positions.count);
    }
  }
  const parents = new Set<number>();
  for (const node of document.nodes) for (const child of node.children || []) { assert.ok(child > 0 && child < document.nodes.length); assert.equal(parents.has(child), false); parents.add(child); }
  assert.equal(parents.size, document.nodes.length - 1);
});
