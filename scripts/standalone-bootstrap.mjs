import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openNodeStorage, assertSafeDirectory } from './standalone-storage.mjs';
import { createStandaloneAuth } from '../lib/standalone-auth.mjs';
import { createLocalOperationLock } from './local-operation-lock.mjs';
import { createSeedState } from '../lib/seed.ts';
import { workspaceIdForPrincipal } from '../lib/workspace-identity.ts';
import { WORKSPACE_COLLECTIONS } from '../lib/workspace-storage-validation.ts';

export async function readHiddenPassword(prompt) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Interactive terminal required, or use a protected --secret-file');
  process.stdout.write(prompt); const input = process.stdin; const previous = input.isRaw;
  input.setRawMode(true); input.resume(); input.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    let value = '';
    const finish = (error) => { input.off('data', data); input.setRawMode(previous); input.pause(); process.stdout.write('\n'); if (error) reject(error); else resolve(value); };
    const data = chunk => { for (const char of chunk) { if (char === '\u0003') { finish(new Error('Cancelled')); return; } if (char === '\r' || char === '\n') { finish(); return; } if (char === '\u007f' || char === '\b') value = value.slice(0, -1); else if (char >= ' ') value += char; } };
    input.on('data', data);
  });
}
export async function bootstrapInstallation({ dataRoot, email, password, mode = 'operational' }) {
  if (!['operational', 'test'].includes(mode)) throw new Error('Explicit operational or synthetic test mode required');
  const storage = openNodeStorage(dataRoot), { db } = storage;
  try {
    const auth = createStandaloneAuth({ db, transport: 'loopback', baseUrl: 'http://127.0.0.1:3000' });
    const admin = await auth.bootstrapAdmin({ email, password, displayName: mode === 'test' ? 'Синтетический тестовый администратор' : 'Администратор установки' });
    const existing = db.raw.prepare('SELECT * FROM qala_installation WHERE id=1').get();
    if (existing) return { created: admin.created, account: admin.account, installation: { workspaceId: existing.workspace_id, mode: existing.mode } };
    if (db.raw.prepare('SELECT 1 FROM workspaces LIMIT 1').get()) throw new Error('Existing workspaces require explicit supported import selection');
    const state = createSeedState();
    if (mode === 'operational') {
      state.mode = 'operational'; state.name = 'QALA Atlas · рабочая установка'; state.entities = []; state.relations = [];
      for (const collection of WORKSPACE_COLLECTIONS) state[collection] = [];
    }
    const owner = admin.account.principalId, workspaceId = await workspaceIdForPrincipal(owner);
    db.raw.exec('BEGIN IMMEDIATE');
    try {
      db.raw.prepare('INSERT INTO workspaces(id,owner_id,name,mode,schema_version,revision,initialized,created_at) VALUES (?,?,?,?,?,?,1,?)').run(workspaceId, owner, state.name, state.mode, 1, 1, new Date().toISOString());
      for (const item of state.types) db.raw.prepare('INSERT INTO object_types VALUES (?,?,?)').run(workspaceId, item.id, JSON.stringify(item));
      for (const item of state.entities) db.raw.prepare('INSERT INTO entities VALUES (?,?,?,?,?,?,?,?,?)').run(workspaceId, item.id, item.typeId, item.parentId, item.name, item.status, item.visibility, item.version, JSON.stringify(item));
      for (const item of state.relations) db.raw.prepare('INSERT INTO relations VALUES (?,?,?,?,?,?)').run(workspaceId, item.id, item.fromId, item.toId, item.type, JSON.stringify(item));
      for (const collection of WORKSPACE_COLLECTIONS) for (const item of state[collection] ?? []) db.raw.prepare('INSERT INTO module_records VALUES (?,?,?,?,?)').run(workspaceId, collection, item.id, item.organizationId ?? item.entityId ?? null, JSON.stringify(item));
      db.raw.prepare('INSERT INTO qala_installation VALUES (1,?,?,?,\'standalone-node\',1)').run(workspaceId, owner, mode);
      db.raw.exec('COMMIT');
    } catch (error) { db.raw.exec('ROLLBACK'); throw error; }
    return { created: true, account: admin.account, installation: { workspaceId, mode } };
  } finally { storage.close(); }
}
export async function setupSyntheticAccounts({ dataRoot, email, password }) {
  const result = await bootstrapInstallation({ dataRoot, email, password, mode: 'test' });
  const storage = openNodeStorage(dataRoot); const { db } = storage;
  try {
    const expected=['a','b','object','unassigned','disabled'];
    const present=expected.filter(label=>db.raw.prepare('SELECT 1 FROM auth_accounts WHERE login=?').get(label+'@synthetic.invalid'));
    if(present.length){if(present.length!==expected.length||!fs.existsSync(path.join(dataRoot,'LOCAL_TEST_CREDENTIALS.json')))throw new Error('Synthetic setup is incomplete; use a fresh separate test directory or explicit operator recovery. Existing identities/data are preserved.');return result;}
    const auth = createStandaloneAuth({ db, transport: 'loopback', baseUrl: 'http://127.0.0.1:3000' });
    const headers = { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', 'content-type': 'application/json' };
    const login = await auth.handle(new Request('http://127.0.0.1:3000/api/auth/admin-login', { method: 'POST', headers, body: JSON.stringify({ email, password }) }));
    if (login.status !== 200) throw new Error('Synthetic admin setup login failed');
    const cookie = login.headers.get('set-cookie').split(';')[0], actor = auth.identity(new Headers({ cookie }));
    const workspaceId = result.installation.workspaceId;
    const entities = db.raw.prepare('SELECT payload FROM entities WHERE workspace_id=?').all(workspaceId).map(row => JSON.parse(row.payload));
    const organizations = entities.filter(entity => entity.typeId === 'organization');
    const objectId = entities.find(entity => entity.id === 'business-cafe').id;
    const modules = ['overview','technical','utilities','condition','facade','finance','works','documents','relations','history'];
    const credentials = { note: 'Синтетические аккаунты. Приватно; не включать в source/server ZIP или evidence.', accounts: [] };
    for (const [label, roots, organization, disabled] of [['a', ['building-18','building-19'], organizations[0]?.id, false], ['b', ['building-20'], organizations[1]?.id, false], ['object', [objectId], null, false], ['unassigned', [], null, false], ['disabled', [], null, true]]) {
      const accountEmail = label + '@synthetic.invalid', accountPassword = randomBytes(24).toString('base64url');
      const created = auth.createAccount(actor, { email: accountEmail, displayName: 'Синтетический ' + label.toUpperCase(), admin: false });
      const activated = await auth.handle(new Request('http://127.0.0.1:3000/api/auth/activate', { method: 'POST', headers, body: JSON.stringify({ token: created.activation.token, password: accountPassword }) }));
      if (activated.status !== 200) throw new Error('Synthetic activation failed');
      if (roots.length) {
        const now = new Date().toISOString();
        if (organization) {
          const assignment = { id: 'assignment-' + randomUUID(), organizationId: organization, entityIds: roots, modules, validFrom: now, validTo: null, revokedAt: null, source: 'Изолированная синтетическая проверка 0.27', version: 1, updatedAt: now, createdBy: actor.principalId, updatedBy: actor.principalId };
          // Only this explicitly synthetic dataset receives initial grants.
          db.raw.prepare('INSERT OR REPLACE INTO module_records VALUES (?,?,?,?,?)').run(workspaceId, 'organizationAssignments', assignment.id, organization, JSON.stringify(assignment));
        }
        db.raw.prepare('INSERT INTO workspace_members VALUES (?,?,?,?,?,?,?,?,?,?,NULL,1,?)').run('member-' + randomUUID(), workspaceId, created.account.principalId, accountEmail, organization ?? null, 'manager', JSON.stringify(roots), JSON.stringify(modules), now, null, actor.principalId);
      }
      if (disabled) { const row = auth.account(created.account.principalId); await auth.handle(new Request('http://127.0.0.1:3000/api/admin/accounts/' + row.principalId, { method: 'POST', headers: { ...headers, cookie }, body: JSON.stringify({ action: 'disable', expectedVersion: row.version }) })); }
      credentials.accounts.push({ email: accountEmail, password: accountPassword });
    }
    fs.writeFileSync(path.join(dataRoot, 'LOCAL_TEST_CREDENTIALS.json'), JSON.stringify(credentials, null, 2), { flag: 'wx', mode: 0o600 });
    auth.revokeAllSessions(); return result;
  } finally { storage.close(); }
}
async function main() {
  const args = process.argv.slice(2); const options = {};
  for (let index = 0; index < args.length; index += 2) { const key = args[index]; if (!['--data','--email','--secret-file','--mode','--recover-principal','--bind-principal','--bind-role'].includes(key) || !args[index+1] || options[key]) throw new Error('Invalid bootstrap arguments'); options[key] = args[index+1]; }
  if(options['--bind-role']&&!['admin','user'].includes(options['--bind-role'])) throw new Error('Explicit --bind-role admin|user required');
  if(options['--mode']&&!['operational','test'].includes(options['--mode']))throw new Error('Supported bootstrap modes: operational, test');
  if(options['--bind-role']&&!options['--bind-principal'])throw new Error('--bind-role requires --bind-principal');
  const dataRoot = assertSafeDirectory(options['--data'], { create: true });
  const lock = createLocalOperationLock({ root: dataRoot, command: 'standalone-bootstrap', lockDirectory: dataRoot, lockName: 'runtime.lock' }); lock.acquire();
  try {
    const existing = openNodeStorage(dataRoot);
    let initialized;
    try {
      createStandaloneAuth({db:existing.db,transport:'loopback',baseUrl:'http://127.0.0.1:3000'});initialized=existing.db.raw.prepare("SELECT 1 FROM auth_accounts WHERE admin=1 AND status='active'").get()&&existing.db.raw.prepare('SELECT * FROM qala_installation').get();
      if(initialized&&options['--mode']&&initialized.mode!==options['--mode'])throw new Error('Existing installation mode cannot be changed by bootstrap; import/migrate into a separate target');
      if(initialized?.mode==='test'&&!options['--recover-principal']&&!options['--bind-principal']){
        const count=existing.db.raw.prepare("SELECT count(*) AS n FROM auth_accounts WHERE login IN ('a@synthetic.invalid','b@synthetic.invalid','object@synthetic.invalid','unassigned@synthetic.invalid','disabled@synthetic.invalid')").get().n;
        if(count!==5||!fs.existsSync(path.join(dataRoot,'LOCAL_TEST_CREDENTIALS.json')))throw new Error('Synthetic setup is incomplete; existing accounts/data preserved, use explicit operator recovery or a fresh separate test directory');
      }
    }
    finally { existing.close(); }
    if (initialized && !options['--recover-principal']&&!options['--bind-principal']) { console.log('Установка уже подготовлена. Пароль, identity и данные сохранены.'); return; }
    let password;
    if (options['--secret-file']) {
      const filename = path.resolve(options['--secret-file']), info = fs.lstatSync(filename);
      if (info.isSymbolicLink() || !info.isFile() || info.size > 1024 || process.platform !== 'win32' && (info.mode & 0o077)) throw new Error('Secret file must be private, regular and <=1024 bytes');
      const secretText = fs.readFileSync(filename, 'utf8').replace(/\r?\n$/u, '');
      password = secretText;
    } else { password = await readHiddenPassword('Задайте пароль администратора (от 12 символов): '); if (password !== await readHiddenPassword('Повторите пароль: ')) throw new Error('Passwords differ'); }
    if(options['--bind-principal']) {
      if(options['--recover-principal']||!options['--bind-role']) throw new Error('Use explicit --bind-principal plus --bind-role, independently of recovery');
      const storage=openNodeStorage(dataRoot);try{const auth=createStandaloneAuth({db:storage.db,transport:'loopback',baseUrl:'http://127.0.0.1:3000'});const account=await auth.operatorBindAccount({principalId:options['--bind-principal'],email:options['--email'],password,displayName:'Явно связанный импортированный аккаунт',admin:options['--bind-role']==='admin'});console.log(JSON.stringify({linked:true,principalId:account.principalId,email:account.email}));}finally{storage.close();}
    } else if (options['--recover-principal']) {
      const storage = openNodeStorage(dataRoot); try { const auth = createStandaloneAuth({ db: storage.db, transport: 'loopback', baseUrl: 'http://127.0.0.1:3000' }); const account = auth.account(options['--recover-principal']); if (!account?.admin) throw new Error('Explicit existing admin principal required'); await auth.operatorSetPassword(account.principalId, password); console.log('Пароль администратора изменён; прежние сессии отозваны.'); } finally { storage.close(); }
    } else {
      const email = options['--email'];
      const result = options['--mode'] === 'test' ? await setupSyntheticAccounts({ dataRoot, email, password }) : await bootstrapInstallation({ dataRoot, email, password });
      console.log(JSON.stringify({ ready: true, created: result.created, mode: result.installation.mode, email: result.account.email, workspaceId: result.installation.workspaceId }));
    }
    password = undefined;
  } finally { lock.release(); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
