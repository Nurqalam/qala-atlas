/**
 * Reproducible whole-city GLB from the licensed, normalized Aktau dataset.
 * Usage: node scripts/export-aktau-glb.mjs [absolute-output.glb]
 * No network, textures, private passports, or unverified technical records.
 * glTF 2.0 specifies flat normals when NORMAL is omitted. Position-only indexed
 * geometry keeps the complete city below the hosting single-asset size limit.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const inputPath = resolve(root, 'public/data/aktau/city.json');
const outputPath = process.argv[2] || resolve(root, 'public/data/aktau/aktau-city.glb');
const inputBytes = readFileSync(inputPath), data = JSON.parse(inputBytes);
const sourceSha256 = createHash('sha256').update(inputBytes).digest('hex');
const gltf = {
  asset: {
    version: '2.0', generator: 'QALA Atlas · Aktau whole-city geometry exporter v1',
    copyright: 'Overture Maps Foundation; © OpenStreetMap contributors; Microsoft; TomTom. Derived geographic database: ODbL 1.0.',
    extras: {
      datasetId: data.manifest.datasetId, sourceSha256, release: data.manifest.buildingsRelease,
      originWgs84: data.manifest.origin, geoBounds: data.manifest.geoBounds, units: 'metres',
      axes: 'X east; Y up; Z south', projection: 'Local equirectangular, R=6378137, origin from dataset; not survey coordinates',
      heightRule: data.manifest.heightRule, license: 'https://opendatacommons.org/licenses/odbl/1-0/',
      sourceManifest: 'https://qala-atlas-city-core.abbeken.chatgpt.site/data/aktau/manifest.json',
      limitations: data.manifest.limitations,
    },
  },
  scene: 0,
  scenes: [{ name: 'Актау — городская геомодель', nodes: [0] }],
  nodes: [
    { name: 'Актау · открытая модель LOD1', children: [1, 2, 3, 4], extras: { statistics: data.manifest.statistics } },
    { name: 'Здания и сооружения', children: [] },
    { name: 'Дорожная сеть', children: [] },
    { name: 'Каспий и территории', children: [] },
    { name: 'Картографическая граница администрации', children: [] },
  ],
  meshes: [], materials: [], buffers: [{ byteLength: 0 }], bufferViews: [], accessors: [],
};
const chunks = []; let binaryLength = 0, vertices = 0, triangles = 0;
const materialIds = new Map();
function material(name, hex) {
  if (materialIds.has(name)) return materialIds.get(name);
  const color = new THREE.Color(hex), id = gltf.materials.length;
  gltf.materials.push({ name, pbrMetallicRoughness: { baseColorFactor: [...color.toArray(), 1], metallicFactor: 0, roughnessFactor: 1 }, doubleSided: true });
  materialIds.set(name, id); return id;
}
const buildingMaterials = {
  height: material('Высота указана в источнике', '#62a9ac'),
  levels: material('Высота рассчитана по этажности', '#a0bddc'),
  assumed: material('Неизвестная высота: условный объём', '#d4deeb'),
};
function addBuffer(array, target) {
  const source = Buffer.from(array.buffer, array.byteOffset, array.byteLength), padded = Buffer.alloc(Math.ceil(source.byteLength / 4) * 4);
  source.copy(padded); const index = gltf.bufferViews.length;
  gltf.bufferViews.push({ buffer: 0, byteOffset: binaryLength, byteLength: source.byteLength, target });
  chunks.push(padded); binaryLength += padded.byteLength; return index;
}
function addGeometry(input, materialId, name, extras, parent, mode = 4) {
  assert(input.getAttribute('position')?.count > 0, `Missing geometry: ${name}`);
  input.deleteAttribute('normal'); input.deleteAttribute('uv');
  const geometry = mode === 4 ? mergeVertices(input, 0.0001) : input;
  if (geometry !== input) input.dispose();
  const positions = geometry.getAttribute('position').array;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) { assert(Number.isFinite(positions[i]), `Invalid coordinate: ${name}`); min[i % 3] = Math.min(min[i % 3], positions[i]); max[i % 3] = Math.max(max[i % 3], positions[i]); }
  const accessor = gltf.accessors.length;
  gltf.accessors.push({ bufferView: addBuffer(positions, 34962), componentType: 5126, count: positions.length / 3, type: 'VEC3', min, max });
  const primitive = { attributes: { POSITION: accessor }, mode, material: materialId };
  let elementCount = positions.length / 3;
  if (geometry.index) {
    const count = geometry.index.count, vertexCount = positions.length / 3;
    const array = vertexCount > 65535 ? new Uint32Array(count) : new Uint16Array(count);
    let highest = 0;
    for (let i = 0; i < count; i++) { const index = geometry.index.getX(i); assert(Number.isInteger(index) && index >= 0 && index < vertexCount); highest = Math.max(highest, index); array[i] = index; }
    primitive.indices = gltf.accessors.length;
    gltf.accessors.push({ bufferView: addBuffer(array, 34963), componentType: array instanceof Uint32Array ? 5125 : 5123, count, type: 'SCALAR', min: [0], max: [highest] });
    elementCount = count;
  }
  const mesh = gltf.meshes.length;
  gltf.meshes.push({ name, primitives: [primitive] });
  const node = gltf.nodes.length;
  gltf.nodes.push({ name, mesh, extras }); gltf.nodes[parent].children.push(node);
  vertices += positions.length / 3; if (mode === 4) triangles += elementCount / 3;
  geometry.dispose();
}
function shape(polygon) {
  assert(polygon[0]?.length >= 4);
  const result = new THREE.Shape(polygon[0].map(p => new THREE.Vector2(p[0], -p[1])));
  for (const hole of polygon.slice(1)) if (hole.length >= 4) result.holes.push(new THREE.Path(hole.map(p => new THREE.Vector2(p[0], -p[1]))));
  return result;
}
function merged(pieces) {
  assert(pieces.length > 0); const output = mergeGeometries(pieces, false); pieces.forEach(piece => piece.dispose()); assert(output, 'Geometry merge failed'); return output;
}
for (const building of data.buildings) {
  const pieces = building.polygons.map(polygon => {
    const geometry = new THREE.ExtrudeGeometry(shape(polygon), { depth: Math.max(.2, building.height - building.minHeight), bevelEnabled: false, curveSegments: 1, steps: 1 });
    geometry.rotateX(-Math.PI / 2); geometry.translate(0, building.minHeight, 0); return geometry;
  });
  const title = building.name || building.address || building.id;
  addGeometry(merged(pieces), buildingMaterials[building.heightSource], title, {
    sourceId: building.id, sourceUrl: building.sourceUrl, coordinates: building.coordinates,
    heightSource: building.heightSource, renderHeightMetres: building.height,
    sourceHeightMetres: building.heightSource === 'height' ? building.height : null,
    sourceLevels: building.levels, footprintAreaM2: building.area,
  }, 1);
}
for (const kind of ['water', 'green', 'industrial', 'residential', 'other']) {
  const areas = data.areas.filter(area => area.kind === kind), shapes = areas.flatMap(area => area.polygons.map(shape));
  if (!shapes.length) continue;
  const geometry = new THREE.ShapeGeometry(shapes, 1); geometry.rotateX(-Math.PI / 2); geometry.translate(0, kind === 'water' ? -.12 : .08, 0);
  const colors = { water: '#9bcce2', green: '#bddcc8', industrial: '#d6dfeb', residential: '#e7edf5', other: '#e0e9f0' };
  const names = { water: 'Водные объекты и Каспий', green: 'Зелёные территории', industrial: 'Промышленные территории', residential: 'Жилые территории', other: 'Прочие территории' };
  addGeometry(geometry, material(names[kind], colors[kind]), names[kind], { kind, areaCount: areas.length, sourceIds: areas.map(area => area.id) }, 3);
}
function roadWidth(kind) { return /motorway|trunk/.test(kind) ? 20 : /primary|secondary/.test(kind) ? 13 : /tertiary|residential/.test(kind) ? 8 : /footway|path|steps|cycleway/.test(kind) ? 2 : 5; }
const roadGroups = new Map();
for (const road of data.roads) { if (!roadGroups.has(road.kind)) roadGroups.set(road.kind, []); roadGroups.get(road.kind).push(road); }
for (const [kind, roads] of roadGroups) {
  const points = [];
  for (const road of roads) for (const path of road.paths) for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i], dx = b[0] - a[0], dz = b[1] - a[1], length = Math.hypot(dx, dz); if (length < .1) continue;
    const nx = -dz / length * roadWidth(road.kind) / 2, nz = dx / length * roadWidth(road.kind) / 2;
    points.push(a[0] + nx, .2, a[1] + nz, b[0] + nx, .2, b[1] + nz, b[0] - nx, .2, b[1] - nz, a[0] + nx, .2, a[1] + nz, b[0] - nx, .2, b[1] - nz, a[0] - nx, .2, a[1] - nz);
  }
  if (!points.length) continue;
  const geometry = new THREE.BufferGeometry(); geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  addGeometry(geometry, material('Дороги', '#f8fbff'), `Дороги · ${kind}`, { kind, roadSegmentCount: roads.length, widthRule: 'Illustrative class-based width; not surveyed pavement width', sourceIds: roads.map(road => road.id) }, 2);
}
const boundaryPoints = [];
for (const polygon of data.boundary) for (const ring of polygon) for (let i = 1; i < ring.length; i++) boundaryPoints.push(ring[i - 1][0], .5, ring[i - 1][1], ring[i][0], .5, ring[i][1]);
if (boundaryPoints.length) { const geometry = new THREE.BufferGeometry(); geometry.setAttribute('position', new THREE.Float32BufferAttribute(boundaryPoints, 3)); addGeometry(geometry, material('Граница по OpenStreetMap', '#6686a9'), 'Граница городской администрации', { source: 'https://www.openstreetmap.org/relation/5515125', officialCadastre: false }, 4, 1); }

assert.equal(gltf.nodes[1].children.length, data.buildings.length, 'Every source building must be exported');
assert.equal(new Set(gltf.nodes.slice(5).filter(n => n.extras?.sourceId).map(n => n.extras.sourceId)).size, data.buildings.length, 'Source IDs must be unique');
gltf.buffers[0].byteLength = binaryLength;
const json = Buffer.from(JSON.stringify(gltf)), jsonPadded = Buffer.alloc(Math.ceil(json.byteLength / 4) * 4, 0x20); json.copy(jsonPadded);
const binary = Buffer.concat(chunks), total = 12 + 8 + jsonPadded.byteLength + 8 + binary.byteLength;
assert(total < 25 * 1024 * 1024, 'GLB exceeds hosting single-asset limit');
const header = Buffer.alloc(12); header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(total, 8);
const jsonHeader = Buffer.alloc(8); jsonHeader.writeUInt32LE(jsonPadded.byteLength, 0); jsonHeader.writeUInt32LE(0x4e4f534a, 4);
const binHeader = Buffer.alloc(8); binHeader.writeUInt32LE(binary.byteLength, 0); binHeader.writeUInt32LE(0x004e4942, 4);
const output = Buffer.concat([header, jsonHeader, jsonPadded, binHeader, binary]); assert.equal(output.byteLength, total);
mkdirSync(dirname(outputPath), { recursive: true }); writeFileSync(outputPath, output);
const report = {
  title: 'Актау — экспортируемая геомодель города LOD1', format: 'glTF 2.0 / GLB', bytes: total,
  sha256: createHash('sha256').update(output).digest('hex'), datasetId: data.manifest.datasetId, sourceSha256,
  buildingObjects: data.buildings.length, roadSegments: data.roads.length, areas: data.areas.length,
  meshes: gltf.meshes.length, vertices, triangles, materials: gltf.materials.length,
  heightSources: { height: data.manifest.statistics.height, levels: data.manifest.statistics.levels, assumed: data.manifest.statistics.assumed },
  units: 'metres', axes: 'X east; Y up; Z south', originWgs84: data.manifest.origin,
  coordinateSystem: 'Local equirectangular projection; not an official cadastral or survey grid',
  scope: data.manifest.scope,
  limitations: ['No façade textures, terrain or surveyed utilities.', 'Source release date is not imagery capture date.', 'Unknown heights are represented by explicit assumed volumes.', 'Road widths are illustrative by road class, not surveyed measurements.', 'A separate named GLB node preserves each source building ID; colors indicate height provenance.'],
  license: 'ODbL 1.0', attribution: gltf.asset.copyright,
  exporter: 'scripts/export-aktau-glb.mjs',
  gltfSpecification: 'https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html',
};
writeFileSync(outputPath + '.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ output: outputPath, ...report }, null, 2));
