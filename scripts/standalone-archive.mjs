#!/usr/bin/env node
// Private offline Node archives. No archived SQL or code is ever executed.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { createLocalOperationLock } from './local-operation-lock.mjs';
import { absoluteLocalPath, unredirectedPath, assertRestorePathSeparation } from './local-archive.mjs';
import { TABLES, ARCHIVE_LIMITS, RUNTIME_PIN, trustedSchema, validateTables, validateSnapshot, validateArchive as validateCloudflareArchive, parseArchiveJson, assertMemoryBudget, sha256, jsonBytes } from './local-archive-format.mjs';
import { encodeZip, decodeZip } from './package-local-project.mjs';
import { applyNodeMigrations, openNodeStorage, createFileBucket, assertSafeDirectory } from './standalone-storage.mjs';
import { AUTH_SCHEMA_SQL, AUTH_TABLES, AUTH_BACKUP_TABLES, normalizeLogin, validPasswordHash } from '../lib/standalone-auth.mjs';

const toolRoot = fileURLToPath(new URL('../', import.meta.url));
export const NODE_ARCHIVE_FORMAT = 'qala-standalone-data';
export const NODE_ARCHIVE_VERSION = 1;
const EXTRA = ['qala_migration_hashes','qala_installation',...AUTH_BACKUP_TABLES];
const ALL = [...TABLES,'qala_migration_hashes','qala_installation',...AUTH_TABLES];
const EXCLUDED = AUTH_TABLES.filter(table => !AUTH_BACKUP_TABLES.includes(table));
const SYNTHETIC_FILES = ['CASPIAN_PROFILE.json','CASPIAN_COVERAGE.json'];
const SYNTHETIC_METADATA_BYTES = 1_048_576;
const syntheticVersions = new Map([
  ['0.28.0', { seed: 'caspian-v028.1', descriptor: 1 }],
  ['0.29.0', { seed: 'caspian-v029.1', descriptor: 2 }],
]);
const fail = message => { throw new Error(message); };
const equal = (left,right) => isDeepStrictEqual(JSON.parse(JSON.stringify(left)),JSON.parse(JSON.stringify(right)));
const exists = async filename => { try { await fs.lstat(filename); return true; } catch(error) { if(error.code==='ENOENT') return false; throw error; } };
const contains = (parent,child) => { const relative=path.relative(path.resolve(parent),path.resolve(child));return relative===''||(!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative)); };
const exact = (value,keys,label) => {if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join('\0')!==[...keys].sort().join('\0')) fail(label+': unknown or missing fields.');};
const ownRows = (db,table) => db.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all().map(row=>({...row}));
function assertSourcePath(value) {
  if(typeof value!=='string'||/[\x00-\x1f\x7f]/u.test(value)||value.normalize('NFC')!==value||value.startsWith('\\\\')) fail('Invalid archive source path.');
  const parser=/^[A-Za-z]:[\\/]/u.test(value)?path.win32:path.posix;
  if(!parser.isAbsolute(value)||value===parser.parse(value).root||parser.normalize(value)!==value||value.split(/[\\/]/u).some(part=>part==='.'||part==='..')) fail('Noncanonical archive source path.');
}
const schemaRows = db => db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type,name").all().map(row=>({...row,sql:row.sql.replace(/\s+/gu,' ').trim()}));
function boundNodeZip(bytes) {
  if(bytes.length<22||bytes.length>ARCHIVE_LIMITS.archiveBytes) fail('Unsupported Node archive size.');
  let end=bytes.length-22;while(end>=Math.max(0,bytes.length-65557)&&(bytes.readUInt32LE(end)!==0x06054b50||end+22+bytes.readUInt16LE(end+20)!==bytes.length)) end--;
  if(end<Math.max(0,bytes.length-65557)) fail('ZIP directory missing.');
  const count=bytes.readUInt16LE(end+10);if(count>ARCHIVE_LIMITS.objects+TABLES.length+EXTRA.length+2+SYNTHETIC_FILES.length) fail('Too many Node archive members.');
  let cursor=bytes.readUInt32LE(end+16),tableBytes=0,binaryBytes=0,total=0;
  for(let index=0;index<count;index++) {
    if(cursor+46>end||bytes.readUInt32LE(cursor)!==0x02014b50) fail('Invalid ZIP directory.');
    const size=bytes.readUInt32LE(cursor+24),length=bytes.readUInt16LE(cursor+28),extra=bytes.readUInt16LE(cursor+30),comment=bytes.readUInt16LE(cursor+32);
    if(size>ARCHIVE_LIMITS.memberBytes||(total+=size)>ARCHIVE_LIMITS.totalBytes+ARCHIVE_LIMITS.manifestBytes||cursor+46+length+extra+comment>end) fail('Node archive unpacked size limit.');
    const name=bytes.subarray(cursor+46,cursor+46+length).toString('utf8');if(name.startsWith('domain/objects/')) binaryBytes+=size;else tableBytes+=size;
    cursor+=46+length+extra+comment;
  }
  assertMemoryBudget({tableBytes,binaryBytes});
}
/** Optional, inert teaching-profile metadata; credentials are never members.
 * The installation coverage is historical and is not asserted to equal current
 * mutable record counts after the user continues the examples. */
export function validateSyntheticProfileMetadata(files,tables) {
  if(!(files instanceof Map)||files.size!==SYNTHETIC_FILES.length||[...files.keys()].some(name=>!SYNTHETIC_FILES.includes(name)))fail('Incomplete or unknown synthetic profile metadata.');
  const values={};
  const noSecrets=value=>{if(value&&typeof value==='object')for(const [key,item]of Object.entries(value)){if(/password|token|cookie|secret/iu.test(key))fail('Secret fields are forbidden in synthetic profile metadata.');noSecrets(item);}};
  for(const name of SYNTHETIC_FILES){const bytes=files.get(name);if(!(bytes instanceof Uint8Array)||!bytes.length||bytes.length>SYNTHETIC_METADATA_BYTES)fail('Synthetic profile metadata size/type limit.');values[name]=parseArchiveJson(bytes,name);noSecrets(values[name]);}
  const profile=values['CASPIAN_PROFILE.json'],coverage=values['CASPIAN_COVERAGE.json'];
  exact(profile,['ready','seedVersion','schemaVersion','productVersion','createdAt','workspaceId','accounts','coverageFile'],'Synthetic profile');
  const keys=['admin','ksk','osi','representative','shop','lift','resident','unassigned','disabled','office'];
  const workspace=tables.workspaces?.find(row=>row.id===profile.workspaceId);
  const contract=syntheticVersions.get(profile.productVersion);
  if(!contract||profile.ready!==true||profile.seedVersion!==contract.seed||profile.schemaVersion!==1||profile.coverageFile!=='CASPIAN_COVERAGE.json'||!workspace||profile.createdAt!==workspace.created_at||!Number.isFinite(Date.parse(profile.createdAt))||!Array.isArray(profile.accounts)||!equal([...profile.accounts].sort(),keys.sort()))fail('Unsupported or unrelated synthetic profile.');
  const atlas=contract.descriptor===2;
  exact(coverage,['version','createdAt','keyMap','cases','families','originals','secondary','structure','catalogReadback','counts','applicationHttp','finishedAt',...(atlas?['atlas']:[])],'Synthetic coverage');
  const cases=['CS28-H1-C01','CS28-H1-C02','CS28-H2-C01','CS28-H2-C02','CS28-H3-C01','CS28-H3-C02','CS28-H4-C01','CS28-H4-C02','CS28-SHOP-C01','CS28-SHOP-C02','CS28-OFFICE-C01','CS28-OFFICE-C02'];
  if(coverage.version!==profile.productVersion||coverage.createdAt!==profile.createdAt||!Number.isFinite(Date.parse(coverage.finishedAt))||!Number.isSafeInteger(coverage.applicationHttp)||coverage.applicationHttp<0||!coverage.cases||typeof coverage.cases!=='object'||!equal(Object.keys(coverage.cases).sort(),cases.sort())||!coverage.keyMap||typeof coverage.keyMap!=='object'||Array.isArray(coverage.keyMap)||!Array.isArray(coverage.families)||!Array.isArray(coverage.originals)||!coverage.secondary||typeof coverage.secondary!=='object'||!coverage.structure||typeof coverage.structure!=='object'||!coverage.counts||typeof coverage.counts!=='object')fail('Unsupported synthetic coverage schema.');
  if(atlas){
    const metadata=coverage.atlas;
    exact(metadata,['format','dataset','origin','baseRevision','completedRevision'],'Synthetic atlas coverage');
    if(metadata.format!=='qala-caspian-atlas-v029'||metadata.dataset!=='training'||!['archive-upgrade','fresh-install'].includes(metadata.origin)||!Number.isSafeInteger(metadata.baseRevision)||metadata.baseRevision<0||!Number.isSafeInteger(metadata.completedRevision)||metadata.completedRevision<metadata.baseRevision)fail('Unsupported synthetic atlas coverage.');
  }
  return {profile,coverage};
}
function validateProvenance(value) {
  if(jsonBytes(value).length>ARCHIVE_LIMITS.manifestBytes) fail('Node provenance exceeds size limit.');
  let current=value,depth=0;
  while(current!==null) {
    if(++depth>32) fail('Node provenance chain exceeds 32 restores.');
    exact(current,['format','archiveSha256','kind','restoredAt','originalServiceMetadata','transientTablesReset','previous'],'Node provenance');
    if(current.format!=='qala-node-restore-provenance-v1'||!/^[a-f0-9]{64}$/u.test(current.archiveSha256)||!['restore','import-026'].includes(current.kind)||!Number.isFinite(Date.parse(current.restoredAt))||!equal(current.transientTablesReset,EXCLUDED)||!Array.isArray(current.originalServiceMetadata)||current.originalServiceMetadata.length>ARCHIVE_LIMITS.objects) fail('Unknown Node provenance.');
    const seen=new Set();
    for(const original of current.originalServiceMetadata) {
      exact(original,['key','sha256','metadata'],'Original provenance');
      if(typeof original.key!=='string'||!original.key||seen.has(original.key)||!/^[a-f0-9]{64}$/u.test(original.sha256)) fail('Invalid original provenance.');seen.add(original.key);
      exact(original.metadata,['httpMetadata','customMetadata','uploaded','etag','httpEtag','version','storageClass','checksums'],'Original service metadata');
    }
    current=current.previous;
  }
}
let schemaPromise;
async function expectedSchema() {
  schemaPromise ??= (async()=>{
    const db=new DatabaseSync(':memory:');
    try {applyNodeMigrations(db);db.exec(AUTH_SCHEMA_SQL);return {schema:schemaRows(db),columns:Object.fromEntries(ALL.map(table=>[table,db.prepare(`PRAGMA table_info("${table}")`).all().map(row=>({...row}))]))};}
    finally {db.close();}
  })();
  return schemaPromise;
}
async function assertSchema(db) {
  const names=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(row=>row.name);
  if(!equal(names,[...ALL].sort())||!equal(schemaRows(db),(await expectedSchema()).schema)) fail('Unknown Node tables, triggers, indexes, views or schema; no table is silently omitted.');
  if(db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok'||db.prepare('PRAGMA foreign_key_check').all().length) fail('SQLite integrity or foreign keys failed.');
}
async function validateExtras(extra,tables) {
  exact(extra,EXTRA,'Node tables');const trusted=await trustedSchema(),expected=await expectedSchema();
  for(const table of EXTRA) {
    if(!Array.isArray(extra[table])||extra[table].length>ARCHIVE_LIMITS.rows) fail('Unsupported Node row count.');
    for(const row of extra[table]) {exact(row,expected.columns[table].map(column=>column.name),table);if(jsonBytes(row).length>ARCHIVE_LIMITS.rowBytes) fail('Node row exceeds limit.');}
  }
  const hashes=extra.qala_migration_hashes;
  if(hashes.length!==trusted.migrations.length||trusted.migrations.some(m=>!hashes.some(row=>row.name===m.name&&row.sha256===m.sha256))) fail('Node migration hashes mismatch.');
  const installations=extra.qala_installation;
  if(installations.length!==1) fail('Archive requires exactly one platform installation.');
  const installation=installations[0],workspace=tables.workspaces.find(row=>row.id===installation.workspace_id);
  if(installation.id!==1||!workspace||workspace.owner_id!==installation.owner_id||!['test','operational','imported'].includes(installation.mode)||installation.profile!=='standalone-node'||installation.schema_version!==1) fail('Installation/workspace identity mismatch.');
  for(const row of tables.workspaces) if(!['demo','operational'].includes(row.mode)) fail('Unknown workspace mode.');
  for(const account of extra.auth_accounts) {
    if(typeof account.principal_id!=='string'||!account.principal_id||account.principal_id.length>512||normalizeLogin(account.login)!==account.login||typeof account.display_name!=='string'||!account.display_name||account.display_name.length>180||![0,1].includes(account.admin)||!['pending','active','disabled'].includes(account.status)||!Number.isSafeInteger(account.credential_version)||account.credential_version<1||!Number.isSafeInteger(account.version)||account.version<1||!Number.isFinite(Date.parse(account.created_at))||(account.password_hash!==null&&!validPasswordHash(account.password_hash))||(account.status==='active'&&account.password_hash===null)) fail('Invalid account data (values are private and not logged).');
  }
  if(installation.mode!=='imported'&&!extra.auth_accounts.some(account=>account.admin===1&&account.status==='active')) fail('Installation has no active administrator.');
  for(const audit of extra.auth_audit) {if(!['id','at','actor_id','action','subject_id','details'].every(field=>typeof audit[field]==='string')||!Number.isFinite(Date.parse(audit.at))) fail('Invalid account audit.');parseArchiveJson(Buffer.from(audit.details),'auth audit details');}
  const db=new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');applyNodeMigrations(db);db.exec(AUTH_SCHEMA_SQL);
    db.exec('BEGIN');
    for(const table of [...ALL].reverse()) db.exec(`DELETE FROM "${table}"`);
    for(const table of [...TABLES,...EXTRA]) {
      const columns=expected.columns[table].map(c=>c.name),statement=db.prepare(`INSERT INTO "${table}" (${columns.map(c=>'"'+c+'"').join(',')}) VALUES (${columns.map(()=>'?').join(',')})`);
      for(const row of (tables[table]??extra[table])) statement.run(...columns.map(c=>row[c]));
    }
    db.exec('COMMIT');
    if(db.prepare('PRAGMA foreign_key_check').all().length) fail('Node archive foreign key violation.');
  } finally {db.close();}
  return installation;
}
function objectMetadata(object) {
  const checksums=Object.fromEntries(Object.entries(object.checksums??{}).map(([name,value])=>[name,typeof value==='string'?value:Buffer.from(value instanceof ArrayBuffer?new Uint8Array(value):value).toString('hex')]));
  const metadata={httpMetadata:JSON.parse(JSON.stringify(object.httpMetadata??{})),customMetadata:JSON.parse(JSON.stringify(object.customMetadata??{})),uploaded:new Date(object.uploaded).toISOString(),etag:object.etag,httpEtag:object.httpEtag,version:object.version,storageClass:object.storageClass??'',checksums};
  return metadata;
}
async function domainSnapshot(tables,bucket,sourceDataRoot) {
  const relationships=await validateTables(tables),trusted=await trustedSchema(),entries=new Map(),payloads=[],objects=[];let unpackedBytes=0,cursor;
  for(const table of TABLES) {const name=`data/${table}.json`,bytes=jsonBytes(tables[table]);entries.set(name,bytes);unpackedBytes+=bytes.length;payloads.push({path:name,table,rows:tables[table].length,bytes:bytes.length,sha256:sha256(bytes)});}
  do {
    const page=await bucket.list({limit:100,...(cursor?{cursor}:{})});
    for(const listed of page.objects) {
      if(objects.length>=ARCHIVE_LIMITS.objects) fail('Too many originals.');
      const original=await bucket.get(listed.key);if(!original||original.version!==listed.version) fail('Original changed during offline snapshot.');
      const bytes=Buffer.from(await original.arrayBuffer()),name=`objects/${sha256(Buffer.from(listed.key))}.bin`;
      if(bytes.length>ARCHIVE_LIMITS.memberBytes||(unpackedBytes+=bytes.length)>ARCHIVE_LIMITS.totalBytes) fail('Original archive size limit.');
      entries.set(name,bytes);objects.push({path:name,key:listed.key,bytes:bytes.length,sha256:sha256(bytes),metadata:objectMetadata(original),referencedBy:(relationships.originalReferences.get(listed.key)??[]).map(({workspaceId,documentId})=>({workspaceId,documentId}))});
    }
    if(page.truncated&&(!page.cursor||page.cursor===cursor)) fail('Original cursor failed to advance.');cursor=page.truncated?page.cursor:undefined;
  }while(cursor);
  objects.sort((a,b)=>a.key.localeCompare(b.key));
  // C25 is a data/schema compatibility codec here, not the Node runtime claim.
  // The outer manifest records the actual Node profile and application version.
  const manifest={format:'qala-local-data',formatVersion:1,archiveId:randomUUID(),createdAt:new Date().toISOString(),sourceInstanceRoot:sourceDataRoot,application:{version:'0.26.0',schemaVersion:1},runtime:{...RUNTIME_PIN},migrations:trusted.migrations.map(({name,sha256})=>({name,sha256})),scope:{kind:'all-stopped-local-workspaces',workspaces:relationships.workspaces},payloads,objects,counts:{tables:TABLES.length,rows:relationships.totalRows,objects:objects.length,orphanObjects:objects.filter(object=>!object.referencedBy.length).length,documentOriginals:relationships.originalReferences.size,unpackedBytes}};
  await validateSnapshot({manifest,entries});return {manifest,entries};
}
export async function validateNodeArchive(archivePath) {
  await unredirectedPath(archivePath);const stat=await fs.lstat(archivePath);
  if(!stat.isFile()||stat.size>ARCHIVE_LIMITS.archiveBytes) fail('Unsupported archive size/file.');
  const bytes=await fs.readFile(archivePath);boundNodeZip(bytes);const entries=decodeZip(bytes),manifestBytes=entries.get('manifest.json');
  if(!manifestBytes||manifestBytes.length>ARCHIVE_LIMITS.manifestBytes) fail('Node manifest missing or oversized.');
  const manifest=parseArchiveJson(manifestBytes,'Node manifest');
  exact(manifest,['format','formatVersion','applicationVersion','profile','schemaVersion','archiveId','createdAt','sourceDataRoot','domainCodec','domain','privateTables','provenance','excludedTransientTables',...(Object.hasOwn(manifest,'syntheticProfile')?['syntheticProfile']:[])],'Node manifest');
  if(manifest.format!==NODE_ARCHIVE_FORMAT||manifest.formatVersion!==NODE_ARCHIVE_VERSION||!['0.27.0','0.28.0','0.29.0'].includes(manifest.applicationVersion)||manifest.profile!=='standalone-node-v1'||manifest.schemaVersion!==1||manifest.domainCodec!=='qala-local-data-v1-domain-026'||!/^[a-f0-9-]{36}$/u.test(manifest.archiveId)||!Number.isFinite(Date.parse(manifest.createdAt))||typeof manifest.sourceDataRoot!=='string'||!equal(manifest.excludedTransientTables,EXCLUDED)) fail('Unknown Node archive version/profile/policy.');
  assertSourcePath(manifest.sourceDataRoot);
  if(manifest.domain?.sourceInstanceRoot!==manifest.sourceDataRoot) fail('Node/domain source path lineage mismatch.');
  const domainEntries=new Map([...entries].filter(([name])=>name.startsWith('domain/')).map(([name,value])=>[name.slice(7),value]));
  const domain=await validateSnapshot({manifest:manifest.domain,entries:domainEntries}),extra={},seen=new Set(['manifest.json',...[...domainEntries.keys()].map(name=>'domain/'+name)]);
  if(!Array.isArray(manifest.privateTables)||manifest.privateTables.length!==EXTRA.length) fail('Incomplete private Node tables.');
  for(const table of manifest.privateTables) {
    exact(table,['table','path','rows','bytes','sha256'],'Private table descriptor');
    if(!EXTRA.includes(table.table)||extra[table.table]||table.path!==`private/${table.table}.json`) fail('Unknown/duplicate private table.');
    const value=entries.get(table.path);if(!value||value.length!==table.bytes||sha256(value)!==table.sha256||value.length>ARCHIVE_LIMITS.memberBytes) fail('Private table checksum mismatch.');
    const rows=parseArchiveJson(value,table.path);if(!Array.isArray(rows)||rows.length!==table.rows) fail('Private table row count mismatch.');extra[table.table]=rows;seen.add(table.path);
  }
  exact(manifest.provenance,['path','bytes','sha256'],'Provenance descriptor');
  const provenanceBytes=entries.get('private/provenance.json');
  if(manifest.provenance.path!=='private/provenance.json'||!provenanceBytes||provenanceBytes.length!==manifest.provenance.bytes||sha256(provenanceBytes)!==manifest.provenance.sha256||provenanceBytes.length>ARCHIVE_LIMITS.manifestBytes) fail('Node provenance checksum mismatch.');
  const sourceProvenance=parseArchiveJson(provenanceBytes,'Node provenance');validateProvenance(sourceProvenance);seen.add('private/provenance.json');
  const syntheticProfileFiles=new Map();
  if(Object.hasOwn(manifest,'syntheticProfile')) {
    const contract=syntheticVersions.get(manifest.applicationVersion);
    if(!contract)fail('Synthetic metadata requires an explicit Caspian archive contract.');
    exact(manifest.syntheticProfile,['schemaVersion','files'],'Synthetic metadata descriptor');
    if(manifest.syntheticProfile.schemaVersion!==contract.descriptor||!Array.isArray(manifest.syntheticProfile.files)||manifest.syntheticProfile.files.length!==SYNTHETIC_FILES.length)fail('Unsupported synthetic metadata descriptor.');
    for(const file of manifest.syntheticProfile.files){exact(file,['name','path','bytes','sha256'],'Synthetic metadata file');if(!SYNTHETIC_FILES.includes(file.name)||syntheticProfileFiles.has(file.name)||file.path!=='private/synthetic/'+file.name||!Number.isSafeInteger(file.bytes)||file.bytes<1||file.bytes>SYNTHETIC_METADATA_BYTES||!/^[a-f0-9]{64}$/u.test(file.sha256))fail('Unknown synthetic metadata member.');const value=entries.get(file.path);if(!value||value.length!==file.bytes||sha256(value)!==file.sha256)fail('Synthetic metadata checksum mismatch.');syntheticProfileFiles.set(file.name,value);seen.add(file.path);}
    const {profile}=validateSyntheticProfileMetadata(syntheticProfileFiles,domain.tables);
    if(profile.productVersion!==manifest.applicationVersion)fail('Synthetic archive/profile version mismatch.');
  }
  if(entries.size!==seen.size||[...entries.keys()].some(name=>!seen.has(name))) fail('Unknown or missing Node archive member.');
  const installation=await validateExtras(extra,domain.tables);
  return {manifest,domain,extra,installation,sourceProvenance,syntheticProfileFiles,archiveSha256:sha256(bytes),archiveBytes:bytes.length};
}
async function targetPaths(target,archive,source) {
  target=absoluteLocalPath(target,'New target');const stage=path.join(path.dirname(target),'.qala-node-restore-'+randomUUID()+'.incomplete');
  assertRestorePathSeparation(toolRoot,target,stage);await unredirectedPath(path.dirname(target));await unredirectedPath(target,false);await unredirectedPath(stage,false);
  if(await exists(target)) fail('Restore/import refuses an existing target.');
  if(contains(target,archive)||contains(stage,archive)||source&&path.isAbsolute(source)&&(contains(source,target)||contains(target,source)||contains(source,stage)||contains(stage,source))) fail('Restore target/staging overlaps the archive or trusted source.');
  return {target,stage};
}
async function writeRestored({domain,extra,target,stage,archiveSha256,kind,sourceProvenance=null,syntheticProfileFiles=new Map()}) {
  await fs.mkdir(stage,{mode:0o700});const storage=openNodeStorage(stage),expected=await expectedSchema();
  try {
    storage.db.raw.exec(AUTH_SCHEMA_SQL);storage.db.raw.exec('BEGIN IMMEDIATE');
    try {
      for(const table of [...ALL].reverse()) storage.db.raw.exec(`DELETE FROM "${table}"`);
      for(const table of [...TABLES,...EXTRA]) {
        const columns=expected.columns[table].map(c=>c.name),statement=storage.db.raw.prepare(`INSERT INTO "${table}" (${columns.map(c=>'"'+c+'"').join(',')}) VALUES (${columns.map(()=>'?').join(',')})`);
        for(const row of (domain.tables[table]??extra[table])) statement.run(...columns.map(c=>row[c]));
      }
      storage.db.raw.exec('COMMIT');
    } catch(error) {storage.db.raw.exec('ROLLBACK');throw error;}
    for(const object of domain.objects) {
      const metadata=object.metadata,httpMetadata={...metadata.httpMetadata};if(httpMetadata.cacheExpiry) httpMetadata.cacheExpiry=new Date(httpMetadata.cacheExpiry);
      await storage.bucket.put(object.key,domain.entries.get(object.path),{httpMetadata,customMetadata:metadata.customMetadata,storageClass:metadata.storageClass,sha256:object.sha256});
    }
    await assertSchema(storage.db.raw);
    for(const table of [...TABLES,...EXTRA]) if(!equal(ownRows(storage.db.raw,table),domain.tables[table]??extra[table])) fail('Restore read-back rows mismatch: '+table);
    const restored=await domainSnapshot(domain.tables,storage.bucket,target);
    for(const object of domain.objects) {
      const actual=restored.manifest.objects.find(row=>row.key===object.key);
      if(!actual||actual.sha256!==object.sha256||actual.bytes!==object.bytes||!equal(actual.metadata.httpMetadata,object.metadata.httpMetadata)||!equal(actual.metadata.customMetadata,object.metadata.customMetadata)||actual.metadata.storageClass!==object.metadata.storageClass) fail('Restore read-back original/metadata mismatch.');
    }
    for(const table of EXCLUDED) if(ownRows(storage.db.raw,table).length) fail('Transient sessions/tokens were not invalidated.');
    for(const [name,bytes]of syntheticProfileFiles){const filename=path.join(stage,name);await fs.writeFile(filename,bytes,{flag:'wx',mode:0o600});const readback=await fs.readFile(filename);if(!readback.equals(bytes))fail('Synthetic metadata restore read-back mismatch.');}
    await fs.writeFile(path.join(stage,'archive-provenance.json'),jsonBytes({format:'qala-node-restore-provenance-v1',archiveSha256,kind,restoredAt:new Date().toISOString(),originalServiceMetadata:domain.objects.map(({key,sha256,metadata})=>({key,sha256,metadata})),transientTablesReset:EXCLUDED,previous:sourceProvenance}),{flag:'wx',mode:0o600});
  } finally {storage.close();}
  if(await exists(target)) fail('Target appeared during restore; verified stage preserved.');
  await fs.rename(stage,target);
  return {status:'PASS',command:kind,target,archiveSha256,tables:TABLES.length+EXTRA.length,objects:domain.objects.length,syntheticProfileFiles:syntheticProfileFiles.size,sessionsRestored:false,applicationStarted:false};
}
export async function backupNode({source,output}) {
  source=absoluteLocalPath(source,'Source data');output=absoluteLocalPath(output,'Output archive');assertSafeDirectory(source);await unredirectedPath(path.dirname(output));
  if(contains(source,output)||await exists(output)) fail('Backup output must be new and outside the data directory.');
  const lock=createLocalOperationLock({root:source,command:'node-backup',lockDirectory:source,lockName:'runtime.lock'});lock.acquire();
  let db;
  try {
    const known=new Set(['application.sqlite','application.sqlite-wal','application.sqlite-shm','application.sqlite-journal','objects','runtime.lock','archive-provenance.json','LOCAL_TEST_CREDENTIALS.json',...SYNTHETIC_FILES]);
    for(const entry of await fs.readdir(source,{withFileTypes:true})) if(!known.has(entry.name)||entry.isSymbolicLink()) fail('Unknown or redirected data-root entry; no required data is silently omitted.');
    assertSafeDirectory(path.join(source,'objects'));
    await unredirectedPath(path.join(source,'application.sqlite'));db=new DatabaseSync(path.join(source,'application.sqlite'),{readOnly:true});
    await assertSchema(db);const tables=Object.fromEntries(TABLES.map(table=>[table,ownRows(db,table)])),extra=Object.fromEntries(EXTRA.map(table=>[table,ownRows(db,table)]));await validateExtras(extra,tables);
    const domain=await domainSnapshot(tables,createFileBucket(path.join(source,'objects')),source),privateTables=[],entries=[{name:'placeholder',bytes:Buffer.alloc(0)}];entries.pop();
    for(const [name,bytes] of domain.entries) entries.push({name:'domain/'+name,bytes});
    for(const table of EXTRA) {const bytes=jsonBytes(extra[table]),name=`private/${table}.json`;entries.push({name,bytes});privateTables.push({table,path:name,rows:extra[table].length,bytes:bytes.length,sha256:sha256(bytes)});}
    const provenancePath=path.join(source,'archive-provenance.json'),sourceProvenance=await exists(provenancePath)?parseArchiveJson(await fs.readFile(provenancePath),'Source provenance'):null;validateProvenance(sourceProvenance);
    const provenanceBytes=jsonBytes(sourceProvenance);entries.push({name:'private/provenance.json',bytes:provenanceBytes});
    const manifest={format:NODE_ARCHIVE_FORMAT,formatVersion:NODE_ARCHIVE_VERSION,applicationVersion:'0.29.0',profile:'standalone-node-v1',schemaVersion:1,archiveId:randomUUID(),createdAt:new Date().toISOString(),sourceDataRoot:source,domainCodec:'qala-local-data-v1-domain-026',domain:domain.manifest,privateTables,provenance:{path:'private/provenance.json',bytes:provenanceBytes.length,sha256:sha256(provenanceBytes)},excludedTransientTables:EXCLUDED};
    const syntheticProfileFiles=new Map();for(const name of SYNTHETIC_FILES){const filename=path.join(source,name);if(await exists(filename)){const info=await fs.lstat(filename);if(!info.isFile()||info.isSymbolicLink()||info.size>SYNTHETIC_METADATA_BYTES)fail('Synthetic metadata must be a bounded regular file.');syntheticProfileFiles.set(name,await fs.readFile(filename));}}
    if(syntheticProfileFiles.size){
      const {profile}=validateSyntheticProfileMetadata(syntheticProfileFiles,tables);
      manifest.applicationVersion=profile.productVersion;
      manifest.syntheticProfile={schemaVersion:syntheticVersions.get(profile.productVersion).descriptor,files:[...syntheticProfileFiles].map(([name,bytes])=>({name,path:'private/synthetic/'+name,bytes:bytes.length,sha256:sha256(bytes)}))};
      for(const [name,bytes]of syntheticProfileFiles)entries.push({name:'private/synthetic/'+name,bytes});
    }
    entries.unshift({name:'manifest.json',bytes:jsonBytes(manifest)});const bytes=encodeZip(entries);if(bytes.length>ARCHIVE_LIMITS.archiveBytes) fail('Node archive exceeds 256 MiB.');
    const temporary=output+'.'+randomUUID()+'.incomplete';await fs.writeFile(temporary,bytes,{flag:'wx',mode:0o600});const verified=await validateNodeArchive(temporary);
    await fs.link(temporary,output);await fs.unlink(temporary);
    return {status:'PASS',command:'backup',archive:output,archiveBytes:bytes.length,archiveSha256:verified.archiveSha256,tables:TABLES.length+EXTRA.length,objects:domain.manifest.objects.length,transientTablesExcluded:EXCLUDED,exclusiveRuntimeLock:true};
  }finally {db?.close();lock.release();}
}
export async function restoreNode({archive,target}) {
  archive=absoluteLocalPath(archive,'Archive');const verified=await validateNodeArchive(archive),paths=await targetPaths(target,archive,verified.manifest.sourceDataRoot);
  const lock=createLocalOperationLock({root:toolRoot,command:'node-restore-target',lockDirectory:path.dirname(paths.target),lockName:'.'+path.basename(paths.target)+'.node-restore.lock'});lock.acquire();
  try {return await writeRestored({...verified,...paths,archiveSha256:verified.archiveSha256,kind:'restore'});} finally {lock.release();}
}
export async function importCloudflare026({archive,target,workspaceId}) {
  archive=absoluteLocalPath(archive,'Cloudflare archive');const domain=await validateCloudflareArchive(archive);
  if(domain.manifest.application.version!=='0.26.0') fail('This explicit import accepts the accepted 0.26.0 archive only.');
  const workspace=domain.tables.workspaces.find(row=>row.id===workspaceId);if(!workspace) fail('Select an explicit existing --workspace ID from the archive.');
  const paths=await targetPaths(target,archive,domain.manifest.sourceInstanceRoot),trusted=await trustedSchema();
  const extra={qala_migration_hashes:trusted.migrations.map(({name,sha256})=>({name,sha256})),qala_installation:[{id:1,workspace_id:workspace.id,owner_id:workspace.owner_id,mode:'imported',profile:'standalone-node',schema_version:1}],auth_accounts:[],auth_audit:[]};
  await validateExtras(extra,domain.tables);
  const lock=createLocalOperationLock({root:toolRoot,command:'node-import-target',lockDirectory:path.dirname(paths.target),lockName:'.'+path.basename(paths.target)+'.node-restore.lock'});lock.acquire();
  try {return await writeRestored({domain,extra,...paths,archiveSha256:domain.archiveSha256,kind:'import-026'});} finally {lock.release();}
}
export async function main(argv=process.argv.slice(2)) {
  const command=argv.shift();if(!command||['help','--help','-h'].includes(command)) {console.log('Node offline: backup --source ABS_DATA --output ABS_NEW_ZIP | validate --archive ABS_ZIP | restore --archive ABS_ZIP --target ABS_NEW_DATA | import-026 --archive ABS_026_ZIP --target ABS_NEW_DATA --workspace EXACT_ID');return;}
  const allowed={backup:['source','output'],validate:['archive'],restore:['archive','target'],'import-026':['archive','target','workspace']},options={};
  if(!allowed[command]) fail('Unknown offline command.');
  while(argv.length) {const flag=argv.shift(),value=argv.shift(),key=flag?.slice(2);if(!flag?.startsWith('--')||!allowed[command].includes(key)||!value||value.startsWith('--')||Object.hasOwn(options,key)) fail('Unknown/duplicate/missing option.');options[key]=value;}
  if(allowed[command].some(key=>!options[key])) fail('Missing required option.');
  const start=new Date().toISOString();
  const result=command==='backup'?await backupNode(options):command==='restore'?await restoreNode(options):command==='import-026'?await importCloudflare026({...options,workspaceId:options.workspace}):await validateNodeArchive(absoluteLocalPath(options.archive,'Archive')).then(value=>({status:'PASS',command:'validate',archiveSha256:value.archiveSha256,archiveBytes:value.archiveBytes,profile:value.manifest.profile,targetUnchanged:true}));
  console.log(JSON.stringify({...result,startedAt:start,finishedAt:new Date().toISOString()}));
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) main().catch(error=>{console.error('Node archive refused: '+error.message);process.exitCode=1;});
