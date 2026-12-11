#!/usr/bin/env node
// Integrity check for a prepared server source bundle. No dependency or network.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export async function verifyRelease(directory) {
  const root = path.resolve(directory);
  const filename = path.join(root, 'server/RELEASE.json');
  const manifestBytes = await fs.readFile(filename), manifest = JSON.parse(manifestBytes);
  if (manifest.format !== 'qala-node-release-v1' || manifest.version !== '0.29.0' || manifest.profile !== 'standalone-node-v1' || manifest.schemaVersion !== 1 || !/^[a-f0-9]{64}$/u.test(manifest.sourceTreeSha256) || !Array.isArray(manifest.files) || !manifest.files.length) throw new Error('Unsupported or missing QALA release manifest.');
  const seen = new Set(), tree = createHash('sha256');
  for (const file of manifest.files) {
    if (typeof file.path !== 'string' || file.path.includes('\\') || file.path.startsWith('/') || file.path.split('/').some(p => !p || p === '.' || p === '..' || p.includes(':')) || seen.has(file.path.toLowerCase()) || file.path === 'server/RELEASE.json' || !Number.isSafeInteger(file.bytes) || file.bytes < 0 || !/^[a-f0-9]{64}$/u.test(file.sha256)) throw new Error('Unsafe release manifest file.');
    seen.add(file.path.toLowerCase());
    let parent = root;
    for (const part of file.path.split('/')) {
      parent = path.join(parent, part);
      if ((await fs.lstat(parent)).isSymbolicLink()) throw new Error('Symlink in release bundle.');
    }
    const info = await fs.lstat(parent);
    if (!info.isFile() || info.size !== file.bytes || sha(await fs.readFile(parent)) !== file.sha256) throw new Error('Release bytes/hash mismatch: ' + file.path);
    tree.update(file.path + '\0' + file.sha256 + '\0' + file.bytes + '\n');
  }
  if (tree.digest('hex') !== manifest.sourceTreeSha256) throw new Error('Release source tree identity mismatch.');
  if (!/^[a-f0-9]{64}$/u.test(manifest.sourceManifestSha256) || sha(await fs.readFile(path.join(root,'SOURCE_MANIFEST.json'))) !== manifest.sourceManifestSha256) throw new Error('Release source manifest checksum mismatch.');
  async function exactContents(relative='') {
    for (const entry of await fs.readdir(path.join(root,relative),{withFileTypes:true})) {
      const name=relative?relative+'/'+entry.name:entry.name;
      if (entry.isSymbolicLink()) throw new Error('Symlink in release bundle.');
      if (entry.isDirectory()) await exactContents(name);
      else if (!entry.isFile() || !seen.has(name.toLowerCase()) && !['server/RELEASE.json','SOURCE_MANIFEST.json'].includes(name)) throw new Error('Unknown release bundle file: '+name);
    }
  }
  await exactContents();
  for (const required of ['package.json','package-lock.json','Dockerfile','scripts/standalone-server.mjs','scripts/standalone-storage.mjs','server/qala-server.sh']) if (!seen.has(required.toLowerCase())) throw new Error('Incomplete source bundle: ' + required);
  const pkg = JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8'));
  const lock = JSON.parse(await fs.readFile(path.join(root,'package-lock.json'),'utf8'));
  if (pkg.version !== manifest.version || lock.version !== pkg.version || lock.packages?.['']?.version !== pkg.version || pkg.devDependencies?.vinext !== '1.0.0-beta.5') throw new Error('Release/package lock version mismatch.');
  return { status:'PASS',profile:manifest.profile,version:manifest.version,schemaVersion:1,files:manifest.files.length,sourceTreeSha256:manifest.sourceTreeSha256,manifestSha256:sha(manifestBytes) };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await verifyRelease(process.argv[2] || process.cwd()))); }
  catch (error) { console.error(error.message); process.exitCode=1; }
}
