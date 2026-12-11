#!/usr/bin/env node
// Prepare and inspect source-only candidates. This tool never installs or starts QALA.
// It mirrors export-local-project.py's selection/manifest/privacy rules using Node core,
// so a Windows preflight needs neither npm dependencies nor Python.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstat, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

const PROJECT = 'QALA Atlas', PACKAGE = 'qala-atlas-city-core', ARCHIVE_ROOT = 'QALA_Atlas';
const MANIFEST = 'PROJECT_MANIFEST.json', CHECKSUMS = 'FILES_SHA256.txt';
const GENERATED = new Set([MANIFEST, CHECKSUMS, 'SOURCE_STATE.json', 'PROJECT_INVENTORY.md']);
const deniedParts = new Set(['.git', 'node_modules', '.wrangler', '.sites-runtime', '.next', '.vinext', 'dist', 'dist-node', '.selfhost-test-v027', '.selfhost-test-v028-caspian', '.selfhost-test-v029-caspian', 'out', 'coverage', 'outputs', 'work', '.agents', '.codex', '__pycache__', '.pytest_cache', '.cache', '.venv', 'venv', 'uploads', 'backups', 'backup', 'credentials', '.ssh', '.aws', '.azure']);
const deniedSuffixes = new Set(['.pem', '.key', '.pfx', '.p12', '.db', '.sqlite', '.sqlite3', '.log', '.pyc', '.tsbuildinfo', '.zip', '.bundle']);
const textSuffixes = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.py', '.json', '.jsonc', '.md', '.txt', '.yml', '.yaml', '.toml', '.sh', '.cmd', '.sql', '.css', '.html']);
export const requiredSourcePaths = ['package.json', 'package-lock.json', 'vite.config.ts', '.openai/hosting.json', 'START_QALA.cmd', 'CHECK_QALA.cmd', 'scripts/local-project.mjs', 'scripts/wrangler.local.jsonc', 'scripts/export-local-project.py', 'scripts/package-local-project.mjs', 'docs/LOCAL_SETUP_WINDOWS.md', 'docs/LOCAL_UPDATE_WINDOWS.md', 'docs/PROJECT_PROGRESS.md', 'docs/MULTI_ORGANIZATION_ACCOUNTS.md', 'docs/MANDATES.md', 'docs/HANDOFF-v0.21.md', 'public/data/aktau/aktau-city.glb', 'public/data/aktau/manifest.json', 'public/data/aktau/LICENSE.txt', 'drizzle/0000_absurd_ted_forrester.sql', 'drizzle/0001_oval_warhawk.sql', 'drizzle/0002_multi_organization_memberships.sql'];
const required = requiredSourcePaths;
const supportedVersions = new Set(['0.21.0', '0.22.0', '0.23.0', '0.24.0', '0.25.0', '0.26.0', '0.27.0', '0.28.0', '0.29.0']);
const documentsRequired = ['lib/document-revisions.ts','lib/document-upload.ts','lib/document-revision-client.ts','components/DocumentRevisionForm.tsx','docs/DOCUMENT_REVISIONS.md','docs/CHANGELOG-v0.26.md','docs/HANDOFF-v0.26.md'];
const districtRequired = ['lib/caspian-seed.ts','scripts/caspian-profile.mjs','scripts/start-caspian.mjs','START_CASPIAN.cmd','scripts/district-build.mjs','docs/CHANGELOG-v0.28.md','docs/HANDOFF-v0.28.md'];
const accountsRequired = ['lib/standalone-auth.mjs','scripts/standalone-storage.mjs','scripts/standalone-server.mjs','scripts/standalone-entry.mjs','scripts/standalone-bootstrap.mjs','scripts/standalone-archive.mjs','scripts/start-selfhost-test.mjs','scripts/accounts-build.mjs','vite.node.config.ts','app/login/page.tsx','app/admin/login/page.tsx','app/admin/accounts/page.tsx','app/api/admin/accounts/[id]/grants/route.ts','server/qala-server.sh','server/verify-release.mjs','Dockerfile','docs/CHANGELOG-v0.27.md','docs/HANDOFF-v0.27.md'];
const calendarRequired = ['docs/CHANGELOG-v0.22.md', 'docs/CALENDAR_AND_RECURRING_WORK.md', 'docs/HANDOFF-v0.22.md'];
const cityRequired = ['docs/CHANGELOG-v0.23.md','docs/CITY_OPERATIONS.md','docs/HANDOFF-v0.23.md'];
const operationsRequired = ['docs/OPERATIONS_WORKSPACE.md','docs/CHANGELOG-v0.24.md','docs/HANDOFF-v0.24.md','docs/DEVELOPMENT_WORKFLOW.md','lib/operations-query.ts','lib/operations-store.ts','components/OperationsWorkspacePanel.tsx','app/api/operations/queue/route.ts','app/api/operations/portfolio/route.ts','app/api/operations/views/route.ts','app/api/operations/briefs/route.ts'];
const archiveRequired = ['docs/LOCAL_ARCHIVE_AND_RESTORE.md','docs/CHANGELOG-v0.25.md','docs/HANDOFF-v0.25.md','scripts/local-archive.mjs','scripts/local-archive-format.mjs','scripts/local-archive-runtime.mjs','scripts/local-archive-links.mjs','scripts/local-archive-checksums.mjs','scripts/local-archive-domain.mjs','lib/workspace-storage-validation.ts','lib/workspace-identity.ts','scripts/local-operation-lock.mjs','BACKUP_QALA.cmd','VALIDATE_QALA_ARCHIVE.cmd','RESTORE_QALA.cmd'];
const versionedSources = [
  ['0.22.0', 'calendar', calendarRequired],
  ['0.23.0', 'city', cityRequired],
  ['0.24.0', 'operations', operationsRequired],
  ['0.25.0', 'local archive', archiveRequired],
  ['0.26.0', 'document revisions', documentsRequired],
  ['0.27.0', 'standalone accounts', accountsRequired],
  ['0.28.0', 'district', districtRequired],
  ['0.29.0', 'engineering atlas', ['START_CASPIAN_029.cmd', 'scripts/start-caspian-029.mjs', 'scripts/caspian-029-upgrade.mjs', 'docs/CHANGELOG-v0.29.md']],
];
function checkVersionedSources(version, files) {
  const versions = [...supportedVersions];
  const release = versions.indexOf(version);
  for (const [first, feature, names] of versionedSources) {
    if (release < versions.indexOf(first)) continue;
    for (const name of names) if (!files.has(name)) fail('Required ' + feature + ' source missing: ' + name);
  }
}
const limits = { entries: 10000, archiveBytes: 512 * 1024 * 1024, fileBytes: 256 * 1024 * 1024, totalBytes: 1024 * 1024 * 1024 };
export const sha256 = value => createHash('sha256').update(value).digest('hex');
const jsonBytes = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const fail = message => { throw new Error(message); };
const parseJson = (bytes, label) => { try { return JSON.parse(bytes.toString('utf8')); } catch { return fail('Invalid JSON: ' + label); } };
const absolute = (value, label) => { if (!value || !path.isAbsolute(value)) fail(label + ' must be an explicit absolute path.'); return path.resolve(value); };
const outside = (root, candidate) => { const relative = path.relative(root, candidate); return relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative); };

export function safeRelative(name) {
  if (typeof name !== 'string' || !name || name.includes('\\') || name.includes('\0') || name.startsWith('/')) fail('Unsafe archive path.');
  for (const part of name.split('/')) if (!part || part === '.' || part === '..' || /[<>:"|?*\x00-\x1f\x7f]/u.test(part) || /[ .]$/u.test(part) || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/iu.test(part)) fail('Unsafe Windows archive path: ' + name);
  return name;
}
export function exclusionReason(name) {
  safeRelative(name); const parts = name.toLowerCase().split('/'), filename = parts.at(-1);
  if (parts.some(part => deniedParts.has(part))) return 'runtime/dependencies/private directory';
  if (filename.startsWith('.env') || filename.startsWith('.dev.vars') || ['.ds_store', 'thumbs.db', 'next-env.d.ts', '.netrc', '.git-credentials', 'local_test_credentials.json', 'snapshot_manifest.json', '.accounts-build-entry.mjs', '.district-build-entry.mjs'].includes(filename)) return 'environment/local file';
  if (deniedSuffixes.has(path.posix.extname(filename))) return 'private state/key/cache/archive';
  if ([...GENERATED].some(value => value.toLowerCase() === filename)) return 'generated inventory';
  return null;
}
export function checkSecrets(name, bytes) {
  if (!textSuffixes.has(path.posix.extname(name).toLowerCase()) && path.posix.basename(name) !== '.npmrc') return;
  const text = bytes.toString('utf8');
  const patterns = [/-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/u, /(?:gh[pousr]_|github_pat_|sk-proj-|sk_live_|AKIA)[A-Za-z0-9_-]{20,}/u, /https?:\/\/[^/\s:@]+:[^/\s@]{3,}@/u, /^\s*(?:\/\/[^\r\n]*:)?(?:_authToken|_auth|password)\s*=\s*(?!\$\{)[^\s]{12,}/imu, /^\s*(?:export\s+)?[A-Z][A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PRIVATE_KEY|ACCESS_KEY)[A-Z0-9_]*\s*=\s*["']?(?!\$\{)[A-Za-z0-9_+/=-]{20,}/mu];
  if (patterns.some(pattern => pattern.test(text))) fail('Potential credential in ' + name + '; no value is printed.');
}
async function readRegular(root, name) {
  safeRelative(name); let candidate = root;
  for (const part of name.split('/')) { candidate = path.join(candidate, part); const info = await lstat(candidate); if (info.isSymbolicLink()) fail('Symlink/reparse source path: ' + name); }
  const info = await stat(candidate); if (!info.isFile()) fail('Not a regular source file: ' + name);
  if (outside(await realpath(root), await realpath(candidate))) fail('Source path resolves outside its root: ' + name);
  return readFile(candidate);
}
function git(root, args, options = {}) {
  try { return execFileSync('git', ['-C', root, ...args], { env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024, ...options }); }
  catch { return fail('Git source metadata could not be read; no trust/configuration was changed.'); }
}
function category(name) { return name.startsWith('public/data/aktau/') ? 'aktau_geometry_sources_and_evidence' : name.startsWith('public/pdfjs/') ? 'local_pdf_viewer_assets' : name.startsWith('docs/') ? 'documentation_and_progress' : name.startsWith('tests/') ? 'tests' : name.startsWith('drizzle/') ? 'database_schema_and_migrations' : name.startsWith('public/') ? 'other_static_assets' : 'application_source_and_configuration'; }
function baseInventory(root, commit) {
  const entries = git(root, ['ls-tree', '-r', '-z', '--full-tree', commit]).toString('utf8').split('\0').filter(Boolean).map(value => {
    const match = /^(100644|100755) blob ([a-f0-9]{40})\t(.+)$/u.exec(value); if (!match) fail('Unsupported Git tree entry.'); safeRelative(match[3]); return { path: match[3], oid: match[2] };
  });
  const batch = git(root, ['cat-file', '--batch'], { input: entries.map(entry => entry.oid).join('\n') + '\n' }); let offset = 0;
  return entries.map(entry => { const end = batch.indexOf(10, offset); if (end < 0) fail('Incomplete Git blob response.'); const header = batch.subarray(offset, end).toString('ascii').split(' '), size = Number(header[2]); if (header[0] !== entry.oid || header[1] !== 'blob' || !Number.isSafeInteger(size) || size < 0) fail('Invalid Git blob response.'); offset = end + 1; const bytes = batch.subarray(offset, offset + size); if (bytes.length !== size || batch[offset + size] !== 10) fail('Incomplete Git blob bytes.'); offset += size + 1; return { path: entry.path, bytes: size, sha256: sha256(bytes) }; });
}

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => { let value = index; for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1; return value >>> 0; });
const crc32 = bytes => { let value = 0xffffffff; for (const byte of bytes) value = crcTable[(value ^ byte) & 255] ^ (value >>> 8); return (value ^ 0xffffffff) >>> 0; };
/** Small bounded standard ZIP32 codec; no npm module is needed by preflight. */
export function encodeZip(entries) {
  if (entries.length > limits.entries) fail('Too many ZIP entries.'); const locals = [], central = []; let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(safeRelative(entry.name)), bytes = Buffer.from(entry.bytes); if (bytes.length > limits.fileBytes) fail('Source file exceeds ZIP limit.');
    const compressed = deflateRawSync(bytes, { level: 6 }), payload = compressed.length < bytes.length ? compressed : bytes, method = payload === compressed ? 8 : 0, crc = crc32(bytes);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(method, 8); local.writeUInt16LE(0x5c21, 12); local.writeUInt32LE(crc, 14); local.writeUInt32LE(payload.length, 18); local.writeUInt32LE(bytes.length, 22); local.writeUInt16LE(name.length, 26);
    const item = Buffer.alloc(46); item.writeUInt32LE(0x02014b50, 0); item.writeUInt16LE(0x314, 4); item.writeUInt16LE(20, 6); item.writeUInt16LE(0x800, 8); item.writeUInt16LE(method, 10); item.writeUInt16LE(0x5c21, 14); item.writeUInt32LE(crc, 16); item.writeUInt32LE(payload.length, 20); item.writeUInt32LE(bytes.length, 24); item.writeUInt16LE(name.length, 28); item.writeUInt32LE(0x81a40000, 38); item.writeUInt32LE(offset, 42);
    locals.push(local, name, payload); central.push(item, name); offset += local.length + name.length + payload.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  const result = Buffer.concat([...locals, directory, end]); if (result.length > limits.archiveBytes) fail('ZIP exceeds supported limit.'); return result;
}
export function decodeZip(bytes) {
  if (!Buffer.isBuffer(bytes)) bytes = Buffer.from(bytes); if (bytes.length > limits.archiveBytes || bytes.length < 22) fail('ZIP size is unsupported.');
  let end = bytes.length - 22; while (end >= Math.max(0, bytes.length - 65557) && (bytes.readUInt32LE(end) !== 0x06054b50 || end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length)) end--;
  if (end < Math.max(0, bytes.length - 65557)) fail('ZIP end directory missing.');
  const count = bytes.readUInt16LE(end + 10), directorySize = bytes.readUInt32LE(end + 12), directoryOffset = bytes.readUInt32LE(end + 16);
  if (bytes.readUInt16LE(end + 4) || bytes.readUInt16LE(end + 6) || bytes.readUInt16LE(end + 8) !== count || count > limits.entries || count === 65535 || directoryOffset + directorySize !== end) fail('Unsupported ZIP directory or ZIP64/multidisk archive.');
  const files = new Map(), folded = new Set(), spans = []; let cursor = directoryOffset, total = 0;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > end || bytes.readUInt32LE(cursor) !== 0x02014b50) fail('Invalid ZIP central entry.');
    const flags = bytes.readUInt16LE(cursor + 8), method = bytes.readUInt16LE(cursor + 10), crc = bytes.readUInt32LE(cursor + 16), packed = bytes.readUInt32LE(cursor + 20), size = bytes.readUInt32LE(cursor + 24), length = bytes.readUInt16LE(cursor + 28), extra = bytes.readUInt16LE(cursor + 30), comment = bytes.readUInt16LE(cursor + 32), attributes = bytes.readUInt32LE(cursor + 38), localOffset = bytes.readUInt32LE(cursor + 42);
    if ((flags & ~0x800) || ![0, 8].includes(method) || size > limits.fileBytes || (total += size) > limits.totalBytes || bytes.readUInt16LE(cursor + 34) || cursor + 46 + length + extra + comment > end || ![0, 0x8000].includes((attributes >>> 16) & 0xf000)) fail('Unsafe, encrypted, oversized or unsupported ZIP entry.');
    let name; try { name = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(cursor + 46, cursor + 46 + length)); } catch { fail('Invalid UTF-8 ZIP path.'); }
    safeRelative(name); if (folded.has(name.toLowerCase())) fail('Duplicate/case-colliding ZIP path.'); folded.add(name.toLowerCase());
    if (localOffset + 30 > directoryOffset || bytes.readUInt32LE(localOffset) !== 0x04034b50 || bytes.readUInt16LE(localOffset + 6) !== flags || bytes.readUInt16LE(localOffset + 8) !== method) fail('Invalid ZIP local entry.');
    const localLength = bytes.readUInt16LE(localOffset + 26), localExtra = bytes.readUInt16LE(localOffset + 28), start = localOffset + 30 + localLength + localExtra;
    if (!bytes.subarray(localOffset + 30, localOffset + 30 + localLength).equals(bytes.subarray(cursor + 46, cursor + 46 + length)) || start + packed > directoryOffset || bytes.readUInt32LE(localOffset + 14) !== crc || bytes.readUInt32LE(localOffset + 18) !== packed || bytes.readUInt32LE(localOffset + 22) !== size) fail('ZIP local name or payload differs.');
    const payload = bytes.subarray(start, start + packed); let content; try { content = method === 0 ? Buffer.from(payload) : inflateRawSync(payload, { maxOutputLength: size + 1 }); } catch { fail('Invalid compressed ZIP content.'); }
    if (content.length !== size || crc32(content) !== crc) fail('ZIP content CRC/length mismatch.');
    files.set(name, content); spans.push([localOffset, start + packed]); cursor += 46 + length + extra + comment;
  }
  if (cursor !== directoryOffset + directorySize) fail('ZIP directory length differs.');
  spans.sort((a, b) => a[0] - b[0]); if (spans.length && spans[0][0] !== 0) fail('Prefixed ZIP files are not supported.'); for (let index = 1; index < spans.length; index++) if (spans[index][0] !== spans[index - 1][1]) fail('Overlapping or hidden ZIP entries.'); if (spans.length && spans.at(-1)[1] !== directoryOffset) fail('Hidden bytes before ZIP directory.');
  for (const name of files.keys()) { const parts = name.split('/'); parts.pop(); while (parts.length) { if (folded.has(parts.join('/').toLowerCase())) fail('ZIP path is both a file and parent.'); parts.pop(); } }
  return files;
}

export function buildCandidateArchive(payloadFiles, source) {
  const selected = [...payloadFiles].sort(([a], [b]) => a.localeCompare(b)), listed = [], zipEntries = [];
  for (const [name, value] of selected) { if (exclusionReason(name)) fail('Excluded source path: ' + name); const bytes = Buffer.from(value.bytes ?? value); checkSecrets(name, bytes); listed.push({ path: name, bytes: bytes.length, sha256: sha256(bytes), category: category(name), origin: value.origin ?? 'git-tracked' }); zipEntries.push({ name: ARCHIVE_ROOT + '/' + name, bytes }); }
  const inventory = `# ${PROJECT} ${source.version} · source candidate\n\nFull source and documentation; accepted accumulated changes included.\nNo installation, Git history, dependencies, user D1/R2, runtime, logs or credentials are included.\nHEAD and candidate status are recorded in SOURCE_STATE.json.\nFuture startup/migration: docs/LOCAL_SETUP_WINDOWS.md and docs/HANDOFF-v${source.version.slice(0,4)}.md.\nIntegrity: PROJECT_MANIFEST.json and FILES_SHA256.txt.\n`;
  for (const [name, bytes] of [['SOURCE_STATE.json', jsonBytes(source)], ['PROJECT_INVENTORY.md', Buffer.from(inventory)]]) { listed.push({ path: name, bytes: bytes.length, sha256: sha256(bytes), category: 'export_inventory', origin: 'generated' }); zipEntries.push({ name: ARCHIVE_ROOT + '/' + name, bytes }); }
  listed.sort((a, b) => a.path.localeCompare(b.path));
  const manifest = { format: 'qala-local-source', formatVersion: 1, project: PROJECT, version: source.version, createdAt: source.createdAt, headCommit: source.headCommit, archiveRoot: ARCHIVE_ROOT, fileCount: listed.length, totalBytes: listed.reduce((sum, entry) => sum + entry.bytes, 0), source, files: listed, integrityNote: 'Hashes verify transfer integrity, not publisher identity. Prepared dirty candidate; not an installed or clean committed release.' };
  const manifestBytes = jsonBytes(manifest), checksums = listed.map(entry => `${entry.sha256}  ${entry.path}\n`).join('') + `${sha256(manifestBytes)}  ${MANIFEST}\n`;
  zipEntries.push({ name: ARCHIVE_ROOT + '/' + MANIFEST, bytes: manifestBytes }, { name: ARCHIVE_ROOT + '/' + CHECKSUMS, bytes: Buffer.from(checksums) });
  return { bytes: encodeZip(zipEntries), manifest, manifestBytes };
}

export async function createPackage({ root, output }) {
  root = await realpath(absolute(root, 'root')); output = absolute(output, 'output'); if (!output.toLowerCase().endsWith('.zip')) fail('Output must be a new .zip file.');
  const parent = await realpath(path.dirname(output)); if (parent !== path.resolve(path.dirname(output))) fail('Output parent may not be a redirected directory.');
  if (!outside(root, output) && outside(path.join(root, 'outputs'), output)) fail('An archive inside the source root must be under outputs/.');
  const head = git(root, ['rev-parse', 'HEAD']).toString().trim(); if (!/^[a-f0-9]{40}$/u.test(head)) fail('Invalid base HEAD.');
  const staged = git(root, ['ls-files', '--stage', '-z']).toString('utf8').split('\0').filter(Boolean), selected = new Map();
  for (const row of staged) { const match = /^(100644|100755) [a-f0-9]{40} 0\t(.+)$/u.exec(row); if (!match) fail('Resolve merge conflicts or unsupported Git paths before packaging.'); if (!exclusionReason(match[2])) selected.set(match[2], 'git-tracked'); }
  for (const name of git(root, ['ls-files', '--others', '--exclude-standard', '-z']).toString('utf8').split('\0').filter(Boolean)) if (!exclusionReason(name)) selected.set(name, 'explicit-untracked');
  for (const name of required) if (!selected.has(name)) fail('Required source file missing: ' + name);
  const payload = new Map(); for (const [name, origin] of selected) payload.set(name, { bytes: await readRegular(root, name), origin });
  const packageJson = parseJson(payload.get('package.json').bytes, 'package.json'), lock = parseJson(payload.get('package-lock.json').bytes, 'package-lock.json');
  if (packageJson.name !== PACKAGE || !supportedVersions.has(packageJson.version) || lock.version !== packageJson.version || lock.packages?.['']?.version !== packageJson.version) fail('QALA version/package-lock mismatch.');
  checkVersionedSources(packageJson.version, selected);
  const source = { project: PROJECT, version: packageJson.version, headCommit: head, createdAt: new Date().toISOString(), trackedChangesIncluded: !!git(root, ['status', '--porcelain=v1', '--untracked-files=no']).length, explicitUntrackedPaths: [...selected].filter(([, origin]) => origin === 'explicit-untracked').map(([name]) => name).sort(), gitHistoryIncluded: false, runtimeDatabaseIncluded: false, uploadedFilesIncluded: false, dependenciesIncluded: false, preparedCandidate: true, installAllowed: false, sourceSelection: 'Existing exporter semantics: all Git-tracked files plus explicitly enumerated eligible untracked files; never recursive runtime copy.', baseFiles: baseInventory(root, head) };
  const archive = buildCandidateArchive(payload, source);
  inspectCandidate(archive.bytes, sha256(archive.bytes), head);
  // Freeze one concrete worktree state; changes during packaging must not produce a mixed candidate.
  if (git(root, ['rev-parse', 'HEAD']).toString().trim() !== head) fail('HEAD changed during packaging.');
  for (const [name, value] of payload) if (!value.bytes.equals(await readRegular(root, name))) fail('Source changed during packaging: ' + name);
  await writeFile(output, archive.bytes, { flag: 'wx' });
  const digest = sha256(archive.bytes), checksumPath = output + '.sha256', manifestPath = output + '.manifest.json';
  await writeFile(checksumPath, `${digest}  ${path.basename(output)}\n`, { flag: 'wx' }); await writeFile(manifestPath, archive.manifestBytes, { flag: 'wx' });
  return { created: true, version: source.version, stage: 'prepared-source-candidate', installAllowed: false, output, sha256: digest, bytes: archive.bytes.length, files: archive.manifest.fileCount + 2, payloadFiles: payload.size, checksumPath, manifestPath, baseCommit: head };
}

export function inspectCandidate(bytes, expectedSha256, expectedBase) {
  if (!/^[a-f0-9]{64}$/iu.test(expectedSha256 || '')) fail('A trusted external full SHA-256 is required.'); if (sha256(bytes) !== expectedSha256.toLowerCase()) fail('Source ZIP SHA-256 mismatch.');
  if (expectedBase && !/^[a-f0-9]{40}$/u.test(expectedBase)) fail('Expected base must be a full Git commit.');
  const raw = decodeZip(bytes), files = new Map(); for (const [full, value] of raw) { if (!full.startsWith(ARCHIVE_ROOT + '/')) fail('Foreign archive root.'); files.set(safeRelative(full.slice(ARCHIVE_ROOT.length + 1)), value); }
  const manifestBytes = files.get(MANIFEST); if (!manifestBytes || manifestBytes.length > 16 * 1024 * 1024) fail('Source manifest missing or oversized.');
  const manifest = parseJson(manifestBytes, MANIFEST), listed = new Map(), folded = new Set();
  if (manifest.format !== 'qala-local-source' || manifest.formatVersion !== 1 || manifest.project !== PROJECT || manifest.archiveRoot !== ARCHIVE_ROOT || !supportedVersions.has(manifest.version) || !Array.isArray(manifest.files) || !manifest.files.length || !/^[a-f0-9]{40}$/u.test(manifest.headCommit) || expectedBase && manifest.headCommit !== expectedBase) fail('Foreign/incompatible source manifest.');
  let total = 0;
  for (const entry of manifest.files) {
    const name = safeRelative(entry.path); if (folded.has(name.toLowerCase()) || [MANIFEST, CHECKSUMS].includes(name)) fail('Duplicate/reserved manifest path.'); folded.add(name.toLowerCase());
    const generated = ['SOURCE_STATE.json', 'PROJECT_INVENTORY.md'].includes(name);
    if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || !/^[a-f0-9]{64}$/u.test(entry.sha256) || !(generated ? entry.origin === 'generated' : ['git-tracked', 'explicit-untracked'].includes(entry.origin))) fail('Invalid source manifest entry.');
    if (!generated && exclusionReason(name)) fail('Excluded private/runtime content in source candidate.');
    const content = files.get(name); if (!content || content.length !== entry.bytes || sha256(content) !== entry.sha256) fail('Source file missing or modified: ' + name); if (!generated) checkSecrets(name, content);
    listed.set(name, entry); total += entry.bytes;
  }
  if (files.size !== listed.size + 2 || [...files.keys()].some(name => !listed.has(name) && ![MANIFEST, CHECKSUMS].includes(name)) || manifest.fileCount !== listed.size || manifest.totalBytes !== total) fail('Archive members differ from the complete manifest.');
  const checksums = manifest.files.map(entry => `${entry.sha256}  ${entry.path}\n`).join('') + `${sha256(manifestBytes)}  ${MANIFEST}\n`; if (!files.get(CHECKSUMS)?.equals(Buffer.from(checksums))) fail('Source checksums do not match the complete manifest.');
  for (const name of required) if (!listed.has(name)) fail('Required source is missing: ' + name);
  checkVersionedSources(manifest.version, listed);
  const source = parseJson(files.get('SOURCE_STATE.json'), 'SOURCE_STATE.json'), packageJson = parseJson(files.get('package.json'), 'package.json'), lock = parseJson(files.get('package-lock.json'), 'package-lock.json');
  if (JSON.stringify(source) !== JSON.stringify(manifest.source) || source.project !== PROJECT || source.version !== manifest.version || source.headCommit !== manifest.headCommit || source.preparedCandidate !== true || source.installAllowed !== false || packageJson.name !== PACKAGE || packageJson.version !== manifest.version || lock.version !== manifest.version || lock.packages?.['']?.version !== manifest.version) fail('Package identity/version/source state mismatch.');
  for (const name of ['runtimeDatabaseIncluded', 'uploadedFilesIncluded', 'dependenciesIncluded', 'gitHistoryIncluded']) if (source[name] !== false) fail('Source candidate declares unexpected data/dependencies/history.');
  if (!Array.isArray(source.baseFiles) || !source.baseFiles.length || !Array.isArray(source.explicitUntrackedPaths)) fail('Base source inventory is missing.');
  const baseNames = new Set(); for (const entry of source.baseFiles) { const name = safeRelative(entry.path); if (baseNames.has(name.toLowerCase()) || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || !/^[a-f0-9]{64}$/u.test(entry.sha256) || exclusionReason(name) || !listed.has(name)) fail('Invalid/incomplete base source inventory.'); baseNames.add(name.toLowerCase()); }
  const explicit = manifest.files.filter(entry => entry.origin === 'explicit-untracked').map(entry => entry.path).sort(); if (JSON.stringify([...source.explicitUntrackedPaths].sort()) !== JSON.stringify(explicit)) fail('Untracked source inventory mismatch.');
  return { manifest, files, sourceFiles: listed.size - 2, archiveSha256: expectedSha256.toLowerCase() };
}
async function rawHead(root) {
  const marker = path.join(root, '.git'), info = await lstat(marker); if (info.isSymbolicLink()) fail('Target .git must not be redirected by a symlink.'); let directory = marker;
  if (info.isFile()) { const value = await readFile(marker, 'utf8'), match = /^gitdir: (.+)\r?\n?$/u.exec(value); if (!match) fail('Invalid target .git pointer.'); directory = path.resolve(root, match[1].trim()); }
  const head = (await readFile(path.join(directory, 'HEAD'), 'utf8')).trim(); if (/^[a-f0-9]{40}$/u.test(head)) return head;
  const match = /^ref: (refs\/[A-Za-z0-9_./-]+)$/u.exec(head); if (!match || match[1].split('/').includes('..')) fail('Invalid target Git HEAD.');
  let common = directory; try { common = path.resolve(directory, (await readFile(path.join(directory, 'commondir'), 'utf8')).trim()); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  for (const base of [...new Set([directory, common])]) { try { const value = (await readFile(path.join(base, match[1]), 'utf8')).trim(); if (/^[a-f0-9]{40}$/u.test(value)) return value; } catch (error) { if (error.code !== 'ENOENT') throw error; } }
  const packed = (await readFile(path.join(common, 'packed-refs'), 'utf8')).split(/\r?\n/u).find(line => line.endsWith(' ' + match[1])); if (!packed || !/^[a-f0-9]{40} /u.test(packed)) fail('Cannot resolve target Git HEAD without changing trust.'); return packed.slice(0, 40);
}
export async function verifyTarget(inspection, targetRoot) {
  const root = await realpath(absolute(targetRoot, 'target-root')), packageJson = parseJson(await readRegular(root, 'package.json'), 'target package.json'), lock = parseJson(await readRegular(root, 'package-lock.json'), 'target package-lock.json');
  if (packageJson.name !== PACKAGE || packageJson.version !== '0.19.0' || lock.version !== packageJson.version || lock.packages?.['']?.version !== packageJson.version) fail('Target must be the expected QALA Atlas 0.19.0 source.');
  const head = await rawHead(root); if (head !== inspection.manifest.headCommit) fail('Target HEAD differs from prepared base.');
  for (const entry of inspection.manifest.source.baseFiles) { const bytes = await readRegular(root, entry.path); if (bytes.length !== entry.bytes || sha256(bytes) !== entry.sha256) fail('Target base source differs: ' + entry.path); }
  const oldMigrations = inspection.manifest.source.baseFiles.filter(entry => /^drizzle\/\d+.*\.sql$/u.test(entry.path));
  for (const entry of oldMigrations) if (!inspection.files.get(entry.path)?.equals(await readRegular(root, entry.path))) fail('Old target migration changed in candidate: ' + entry.path);
  let markerChecked = false; try { const marker = parseJson(await readRegular(root, '.sites-runtime/local-migrations.json'), 'target migration marker'); if (!marker || !marker.files || typeof marker.files !== 'object' || Array.isArray(marker.files)) fail('Invalid applied migration marker.'); for (const [name, expected] of Object.entries(marker.files)) { safeRelative(name); const content = inspection.files.get('drizzle/' + name); if (!content || !/^[a-f0-9]{64}$/u.test(String(expected)) || sha256(content) !== expected) fail('Applied migration marker differs from candidate: ' + name); } markerChecked = true; } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return { compatible: true, targetRoot: root, fromVersion: packageJson.version, toVersion: inspection.manifest.version, baseCommit: head, baseSourceFilesCompared: inspection.manifest.source.baseFiles.length, oldMigrationsCompared: oldMigrations.length, migrationMarkerChecked: markerChecked, gitTrustChanged: false, gitIndexAndUntrackedInspected: false, targetDataOpened: false, filesChanged: false, runtimeStarted: false, installAllowed: false, remainingGates: ['Browser UI acceptance is BLOCKED until separately authorized.', 'Future authorized update requires stopped consistent source+D1/R2+marker backup.', 'Git fast-forward needs a later authorized release commit and bundle; this candidate is not that release.', 'Git index/untracked changes must be independently checked under already authorized Git access.'] };
}
/** @param {{archive: string, expectedSha256: string, expectedBase?: string, targetRoot?: string}} options */
export async function verifyPackage({ archive, expectedSha256, expectedBase, targetRoot }) {
  archive = absolute(archive, 'archive'); const info = await stat(archive); if (!info.isFile() || info.size > limits.archiveBytes) fail('Source ZIP is missing or oversized.');
  const inspection = inspectCandidate(await readFile(archive), expectedSha256, expectedBase), compatibility = targetRoot ? await verifyTarget(inspection, targetRoot) : null;
  return { verified: true, stage: 'prepared-candidate-preflight', version: inspection.manifest.version, baseCommit: inspection.manifest.headCommit, sourceArchiveSha256: inspection.archiveSha256, files: inspection.manifest.fileCount + 2, sourceFiles: inspection.sourceFiles, fullSourceIncluded: true, cleanCommittedRelease: false, installAllowed: false, extracted: false, filesChanged: false, compatibility };
}

async function main() {
  const [mode, ...argv] = process.argv.slice(2); if (!mode || ['help', '--help', '-h'].includes(mode)) { console.log('QALA source-only candidate preparation; never installs or starts runtime.\n  node scripts/package-local-project.mjs create --root ABS_SOURCE --output ABS_NEW_ZIP\n  node scripts/package-local-project.mjs verify-candidate --archive ABS_ZIP --sha256 TRUSTED_SHA [--expected-base FULL_COMMIT] [--target-root ABS_QALA_019]\nThe Python exporter clean-release gate remains unchanged.'); return; }
  if (!['create', 'verify-candidate'].includes(mode) || argv.length % 2) fail('Unknown mode or incomplete arguments.'); const options = {};
  const allowed = mode === 'create' ? ['--root', '--output'] : ['--archive', '--sha256', '--expected-base', '--target-root'];
  for (let index = 0; index < argv.length; index += 2) { if (!allowed.includes(argv[index]) || !argv[index + 1] || Object.hasOwn(options, argv[index])) fail('Unknown, repeated or empty option.'); options[argv[index]] = argv[index + 1]; }
  const result = mode === 'create' ? await createPackage({ root: options['--root'], output: options['--output'] }) : await verifyPackage({ archive: options['--archive'], expectedSha256: options['--sha256'], expectedBase: options['--expected-base'], targetRoot: options['--target-root'] }); console.log(JSON.stringify(result, null, 2));
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main().catch(error => { console.error('Package preflight failed: ' + error.message); process.exitCode = 1; });
