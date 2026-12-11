import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const digest = (bytes, algorithm = 'sha256') => createHash(algorithm).update(bytes).digest('hex');
export function assertSafeDirectory(directory, { create = false } = {}) {
  if (!path.isAbsolute(directory)) throw new Error('Storage requires an absolute path');
  const resolved = path.resolve(directory);
  let current = path.parse(resolved).root;
  for (const component of resolved.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    if (!fs.existsSync(current)) {
      if (!create) throw new Error('Storage path does not exist');
      fs.mkdirSync(current, { mode: 0o700 });
    }
    const info = fs.lstatSync(current);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('Redirected storage path rejected');
  }
  if (fs.realpathSync.native(resolved).toLowerCase() !== resolved.toLowerCase()) throw new Error('Noncanonical storage path rejected');
  return resolved;
}
function plainFile(filename) {
  try {
    const info = fs.lstatSync(filename);
    if (info.isSymbolicLink() || !info.isFile()) throw new Error('Redirected storage file rejected');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}
export function createNodeDatabase(filename, { guard = () => {} } = {}) {
  assertSafeDirectory(path.dirname(filename), { create: true }); plainFile(filename);
  for (const suffix of ['-wal', '-shm', '-journal']) plainFile(filename + suffix);
  const raw = new DatabaseSync(filename);
  raw.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;');
  try { fs.chmodSync(filename, 0o600); } catch (error) { raw.close(); throw error; }
  let requestGuard = guard;
  function transaction(callback, mutates) {
    raw.exec(mutates ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      if (mutates) requestGuard();
      const result = callback();
      if (mutates) requestGuard();
      raw.exec('COMMIT'); return result;
    } catch (error) { raw.exec('ROLLBACK'); throw error; }
  }
  class Statement {
    constructor(sql, values = []) { this.sql = sql; this.values = values; }
    bind(...values) { return new Statement(this.sql, values.map(value => value instanceof ArrayBuffer ? new Uint8Array(value) : value)); }
    execute(kind = 'all') {
      const start = performance.now();
      const statement = raw.prepare(this.sql);
      const columns = statement.columns();
      const isRead = /^\s*(?:SELECT|EXPLAIN|PRAGMA\s+(?:table_info|integrity_check|quick_check))/iu.test(this.sql);
      let results = [];
      let lastRowId = 0;
      if (columns.length && kind !== 'run') results = statement.all(...this.values).map(row => ({ ...row }));
      else { const result = statement.run(...this.values); lastRowId = Number(result.lastInsertRowid); }
      // SQLite changes() is the statement's affected row count, excluding
      // trigger side effects, as required by the repository's CAS contract.
      const changes = isRead ? 0 : Number(raw.prepare('SELECT changes() AS n').get().n);
      return { success: true, results, meta: { changes, changed_db: !isRead && changes > 0, duration: performance.now() - start, last_row_id: lastRowId, rows_read: results.length, rows_written: changes } };
    }
    async all() {
      const readonly = /^\s*(?:SELECT\b|EXPLAIN\b|PRAGMA\s+(?:table_info|integrity_check|quick_check)\b)/iu.test(this.sql);
      return readonly ? this.execute() : transaction(() => this.execute(), true);
    }
    async first(column) { const row = (await this.all()).results[0]; return row ? column ? row[column] : row : null; }
    async raw() { return (await this.all()).results.map(row => Object.values(row)); }
    async run() { return transaction(() => this.execute('run'), true); }
  }
  return { raw, prepare: sql => new Statement(sql),
    async batch(statements) {
      if (!statements.every(statement => statement instanceof Statement)) throw new Error('Foreign SQL statement');
      const mutates = statements.some(statement => !/^\s*(?:SELECT|EXPLAIN)\b/iu.test(statement.sql));
      return transaction(() => statements.map(statement => statement.execute()), mutates);
    },
    async exec(sql) { return transaction(() => { raw.exec(sql); return { count: 0, duration: 0 }; }, true); },
    setGuard(callback) { requestGuard = callback; },
    close() { raw.close(); },
  };
}
export function applyNodeMigrations(db, root = fileURLToPath(new URL('../', import.meta.url))) {
  const raw = db.raw ?? db;
  raw.exec('CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)');
  const files = fs.readdirSync(path.join(root, 'drizzle')).filter(name => /^\d{4}_[\w]+\.sql$/u.test(name)).sort();
  raw.exec('CREATE TABLE IF NOT EXISTS qala_migration_hashes(name TEXT PRIMARY KEY,sha256 TEXT NOT NULL)');
  for (const name of files) {
    const sql = fs.readFileSync(path.join(root, 'drizzle', name), 'utf8'), hash = digest(sql);
    const prior = raw.prepare('SELECT sha256 FROM qala_migration_hashes WHERE name=?').get(name);
    if (prior && prior.sha256 !== hash) throw new Error('Applied migration changed');
    const applied = raw.prepare('SELECT name FROM d1_migrations WHERE name=?').get(name);
    raw.exec('BEGIN IMMEDIATE');
    try {
      if (!applied) { raw.exec(sql); raw.prepare('INSERT INTO d1_migrations(name) VALUES (?)').run(name); }
      raw.prepare('INSERT OR IGNORE INTO qala_migration_hashes VALUES (?,?)').run(name, hash);
      raw.exec('COMMIT');
    } catch (error) { raw.exec('ROLLBACK'); throw error; }
  }
  raw.exec("CREATE TABLE IF NOT EXISTS qala_installation(id INTEGER PRIMARY KEY CHECK(id=1),workspace_id TEXT NOT NULL,owner_id TEXT NOT NULL,mode TEXT NOT NULL CHECK(mode IN ('operational','test','imported')),profile TEXT NOT NULL CHECK(profile='standalone-node'),schema_version INTEGER NOT NULL CHECK(schema_version=1))");
}
export function openNodeStorage(dataRoot) {
  const directory = assertSafeDirectory(dataRoot, { create: true });
  const db = createNodeDatabase(path.join(directory, 'application.sqlite'));
  try { applyNodeMigrations(db); return { db, bucket: createFileBucket(path.join(directory, 'objects')), close: () => db.close() }; }
  catch (error) { db.close(); throw error; }
}
function flushFile(filename, bytes) {
  const fd = fs.openSync(filename, 'wx', 0o600);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function flushDirectory(directory) {
  // Windows does not permit opening directory descriptors. Rename is atomic;
  // Linux additionally fsyncs the parent directory before acknowledging put.
  if (process.platform === 'win32') return;
  const fd = fs.openSync(directory, 'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
export function createFileBucket(directory) {
  const root = assertSafeDirectory(directory, { create: true });
  const keyPath = key => {
    if (typeof key !== 'string' || !key || Buffer.byteLength(key) > 1024 || /[\\\x00-\x1f\x7f]/u.test(key) || key.startsWith('/') || /^[a-z]:/iu.test(key) || key.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Unsafe object key');
    return path.join(root, digest(key));
  };
  function read(key, includeBytes) {
    assertSafeDirectory(root);
    const target = keyPath(key);
    if (!fs.existsSync(target)) return null;
    assertSafeDirectory(target); plainFile(path.join(target, 'metadata.json')); plainFile(path.join(target, 'bytes'));
    const metadata = JSON.parse(fs.readFileSync(path.join(target, 'metadata.json'), 'utf8'));
    if (metadata.format !== 1 || metadata.key !== key || metadata.sha256 !== metadata.checksums?.sha256 || !Number.isSafeInteger(metadata.size)) throw new Error('Object metadata corrupted');
    const bytes = fs.readFileSync(path.join(target, 'bytes'));
    if (bytes.length !== metadata.size || digest(bytes) !== metadata.sha256) throw new Error('Object checksum mismatch');
    const result = { key, size: metadata.size, version: metadata.version, uploaded: new Date(metadata.uploaded), etag: metadata.etag, httpEtag: '"' + metadata.etag + '"', storageClass: metadata.storageClass ?? 'STANDARD', httpMetadata: metadata.httpMetadata, customMetadata: metadata.customMetadata,
      checksums: Object.fromEntries(Object.entries(metadata.checksums).map(([name, value]) => [name, Uint8Array.from(Buffer.from(value, 'hex')).buffer])),
      writeHttpMetadata(headers) { const names = { contentType: 'content-type', contentLanguage: 'content-language', contentDisposition: 'content-disposition', contentEncoding: 'content-encoding', cacheControl: 'cache-control', cacheExpiry: 'expires' }; for (const [name, value] of Object.entries(metadata.httpMetadata)) if (names[name]) headers.set(names[name], String(value)); },
    };
    return includeBytes ? { metadata, result, bytes } : result;
  }
  return {
    async put(key, value, options = {}) {
      assertSafeDirectory(root); const destination = keyPath(key);
      if (fs.existsSync(destination)) throw new Error('Original key already exists');
      const bytes = typeof value === 'string' ? Buffer.from(value) : value instanceof ArrayBuffer ? Buffer.from(value) : ArrayBuffer.isView(value) ? Buffer.from(value.buffer, value.byteOffset, value.byteLength) : Buffer.from(await new Response(value).arrayBuffer());
      if (bytes.length > 64 * 1024 * 1024) throw new Error('Object exceeds storage limit');
      for (const algorithm of ['md5', 'sha1', 'sha256', 'sha384', 'sha512']) if (options[algorithm]) {
        const expected = typeof options[algorithm] === 'string' ? options[algorithm].toLowerCase() : Buffer.from(options[algorithm]).toString('hex');
        if (expected !== digest(bytes, algorithm)) throw new Error('Upload checksum mismatch');
      }
      const metadata = { format: 1, key, size: bytes.length, sha256: digest(bytes), etag: digest(bytes, 'md5'), checksums: { md5: digest(bytes, 'md5'), sha256: digest(bytes) }, httpMetadata: options.httpMetadata ?? {}, customMetadata: options.customMetadata ?? {}, storageClass: options.storageClass ?? 'STANDARD', version: randomUUID(), uploaded: new Date().toISOString() };
      const temporary = path.join(root, '.pending-' + randomUUID()); fs.mkdirSync(temporary, { mode: 0o700 });
      // Failure leaves only an unpublished pending directory. No reader/list
      // sees it; immutable committed originals are never overwritten.
      flushFile(path.join(temporary, 'bytes'), bytes); flushFile(path.join(temporary, 'metadata.json'), JSON.stringify(metadata)); flushDirectory(temporary);
      fs.renameSync(temporary, destination); flushDirectory(root);
      return read(key, false);
    },
    async head(key) { return read(key, false); },
    async get(key, options = {}) {
      const object = read(key, true); if (!object) return null;
      const { result } = object; let bytes = object.bytes;
      if (options.range) {
        const range = options.range;
        const offset = range.suffix !== undefined ? Math.max(0, bytes.length - range.suffix) : range.offset ?? 0;
        const length = Math.min(range.length ?? bytes.length - offset, bytes.length - offset);
        if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0) throw new Error('Invalid range');
        bytes = bytes.subarray(offset, offset + length); result.range = { offset, length };
      }
      return { ...result, body: new Blob([bytes]).stream(), bodyUsed: false,
        async arrayBuffer() { return Uint8Array.from(bytes).buffer; }, async text() { return bytes.toString('utf8'); }, async json() { return JSON.parse(bytes.toString('utf8')); }, async blob() { return new Blob([bytes]); } };
    },
    async delete(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) { const target = keyPath(key); if (!read(key, false)) continue; fs.unlinkSync(path.join(target, 'bytes')); fs.unlinkSync(path.join(target, 'metadata.json')); fs.rmdirSync(target); }
      flushDirectory(root);
    },
    async list(options = {}) {
      assertSafeDirectory(root); const objects = [];
      for (const name of fs.readdirSync(root).sort()) {
        if (name.startsWith('.pending-')) continue;
        if (!/^[a-f0-9]{64}$/u.test(name)) throw new Error('Unknown object storage entry');
        const target = assertSafeDirectory(path.join(root, name)); plainFile(path.join(target, 'metadata.json'));
        const meta = JSON.parse(fs.readFileSync(path.join(target, 'metadata.json'), 'utf8'));
        if (path.basename(keyPath(meta.key)) !== name) throw new Error('Object key mapping mismatch');
        if (meta.key.startsWith(options.prefix ?? '') && (!options.cursor || meta.key > Buffer.from(options.cursor, 'base64url').toString())) objects.push(read(meta.key, false));
      }
      objects.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
      const limit = options.limit ?? 1000, truncated = objects.length > limit, selected = objects.slice(0, limit);
      return { objects: selected, truncated, cursor: truncated ? Buffer.from(selected.at(-1).key).toString('base64url') : undefined, delimitedPrefixes: [] };
    },
  };
}
