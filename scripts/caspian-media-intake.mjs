// Read the coordinator's final receipt, verify every byte, then preserve originals.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { root, sha } from './caspian-http-client.mjs';
const source = path.resolve(root, '../handoff-v028/addenda/20261208-v1');
const readyBytes = await fs.readFile(path.join(source, 'ASSETS_READY.json'));
const ready = JSON.parse(readyBytes);
assert.equal(ready.status, 'READY'); assert.equal(ready.assetCount, 6); assert.equal(ready.files.length, 6);
assert.equal(ready.taskSha256, '0cbb2cb37be10930c3451cd29abb14698fe81d01f08c3d6a1e7d5a3d92b702b9');
assert.equal(ready.addendumSha256, '329617cad37c0a147b5f8f70c9749581271ad6cc1b702c5f9fff29390d7c70bd');
const target = path.join(root, 'fixture-assets/caspian-v028/images'); await fs.mkdir(target, { recursive: true });
const originals = [];
for (const file of ready.files) {
  assert.ok(/^assets\/(houses|other)\/[\w-]+\.png$/u.test(file.path));
  const bytes = await fs.readFile(path.join(source, file.path)); assert.equal(bytes.length, file.bytes); assert.equal(sha(bytes), file.sha256);
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a'); assert.equal(bytes.readUInt32BE(16), file.width); assert.equal(bytes.readUInt32BE(20), file.height);
  const receipt = await fs.readFile(path.join(source, file.receipt.path)); assert.equal(receipt.length, file.receipt.bytes); assert.equal(sha(receipt), file.receipt.sha256);
  const destination = path.join(target, file.file_name); await fs.writeFile(destination, bytes);
  originals.push({ entityId: file.fixtureKey, filename: file.file_name, mime: file.mime, bytes: file.bytes, sha256: file.sha256, width: file.width, height: file.height, provider: file.provider, prompt: file.prompt, editPrompt: file.editPrompt, source: 'Сгенерированное учебное изображение', role: 'Контекст здания; не фотография дефекта или приёмки', createdAt: ready.createdAt });
}
for (const file of ready.metadata) { const bytes = await fs.readFile(path.join(source, file.path)); assert.equal(bytes.length, file.bytes); assert.equal(sha(bytes), file.sha256); }
assert.equal(new Set(originals.map(file => file.sha256)).size, 6);
await fs.writeFile(path.join(target, 'manifest.json'), JSON.stringify({ version: '0.28.0', assetsReadySha256: sha(readyBytes), originals }, null, 2) + '\n');
console.log(JSON.stringify({ status: 'PASS', originals: originals.length, totalBytes: originals.reduce((sum, file) => sum + file.bytes, 0), originalBytesPreserved: true }));
