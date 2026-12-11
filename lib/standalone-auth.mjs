import { createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const PARAMS = { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
export const AUTH_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS auth_accounts (
 principal_id TEXT PRIMARY KEY, login TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL,
 admin INTEGER NOT NULL CHECK(admin IN (0,1)), status TEXT NOT NULL CHECK(status IN ('pending','active','disabled')),
 password_hash TEXT, credential_version INTEGER NOT NULL DEFAULT 1 CHECK(credential_version>0),
 version INTEGER NOT NULL DEFAULT 1 CHECK(version>0), created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS auth_sessions (
 token_hash TEXT PRIMARY KEY, principal_id TEXT NOT NULL REFERENCES auth_accounts(principal_id),
 credential_version INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS auth_sessions_principal ON auth_sessions(principal_id);
CREATE TABLE IF NOT EXISTS auth_tokens (
 token_hash TEXT PRIMARY KEY, principal_id TEXT NOT NULL REFERENCES auth_accounts(principal_id),
 kind TEXT NOT NULL CHECK(kind IN ('activation','reset')), credential_version INTEGER NOT NULL,
 expires_at INTEGER NOT NULL, used_at INTEGER, revoked_at INTEGER);
CREATE TABLE IF NOT EXISTS auth_attempts (bucket TEXT PRIMARY KEY, count INTEGER NOT NULL, window_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS auth_audit (id TEXT PRIMARY KEY, at TEXT NOT NULL, actor_id TEXT NOT NULL,
 action TEXT NOT NULL, subject_id TEXT NOT NULL, details TEXT NOT NULL);
`;
export const AUTH_TABLES = ['auth_accounts','auth_sessions','auth_tokens','auth_attempts','auth_audit'];
export const AUTH_BACKUP_TABLES = ['auth_accounts','auth_audit'];

export class AuthError extends Error {
  constructor(status, code, message) { super(message); this.status=status; this.code=code; }
}
/** @returns {never} */
const error = (status, code, message) => { throw new AuthError(status,code,message); };
export const hashAuthToken = token => createHash('sha256').update(token).digest('hex');
export function normalizeLogin(value) {
  if(typeof value!=='string'||value.length>254) error(422,'LOGIN','Укажите корректный email.');
  const login=value.trim().normalize('NFKC').toLowerCase();
  if(!/^[^\s@\u0000-\u001f]+@[^\s@\u0000-\u001f]+\.[^\s@\u0000-\u001f]+$/u.test(login)) error(422,'LOGIN','Укажите корректный email.');
  return login;
}
function passwordInput(value) {
  if(typeof value!=='string'||value.length<12||Buffer.byteLength(value)>1024||value.includes('\0')) error(422,'PASSWORD','Пароль должен содержать от 12 символов, не более 1024 байт.');
  return value;
}
export function validPasswordHash(value) {
  return typeof value==='string'&&/^scrypt\$131072\$8\$1\$[a-f0-9]{32}\$[a-f0-9]{128}$/.test(value);
}
let hashing=0;
async function derive(password,salt) {
  if(hashing>=2) error(429,'AUTH_BUSY','Повторите вход немного позже.');
  hashing++;
  try {return await scrypt(password,salt,64,PARAMS);} finally {hashing--;}
}
export async function hashPassword(password) {
  passwordInput(password);const salt=randomBytes(16).toString('hex');
  return `scrypt$131072$8$1$${salt}$${(await derive(password,salt)).toString('hex')}`;
}
export async function verifyPassword(password,stored) {
  if(typeof password!=='string'||Buffer.byteLength(password)>1024||!validPasswordHash(stored)) return false;
  const parts=stored.split('$');const actual=await derive(password,parts[4]);
  return timingSafeEqual(actual,Buffer.from(parts[5],'hex'));
}
function publicAccount(row) {
  return {principalId:row.principal_id,email:row.login,displayName:row.display_name,admin:!!row.admin,status:row.status,version:row.version,createdAt:row.created_at};
}
function fields(body,allowed) {
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!allowed.includes(key))) error(422,'FIELDS','Неизвестные параметры запроса.');
}
async function json(request) {
  if(!request.headers.get('content-type')?.includes('application/json')) error(415,'CONTENT_TYPE','Требуется JSON.');
  if(Number(request.headers.get('content-length')||0)>16384) error(413,'TOO_LARGE','Слишком большой запрос.');
  const raw=await request.text();if(Buffer.byteLength(raw)>16384) error(413,'TOO_LARGE','Слишком большой запрос.');
  try{return JSON.parse(raw);}catch{error(400,'JSON','Некорректный JSON.');}
}

/** Node-only auth. No request field can select this provider or grant an admin role. */
export function createStandaloneAuth(options) {
  const db=options.db.raw??options.db;
  const origin=new URL(options.baseUrl).origin;
  const transport=options.transport;
  if(!['loopback','https'].includes(transport)||new URL(options.baseUrl).pathname!=='/'||new URL(options.baseUrl).search||new URL(options.baseUrl).hash) throw new Error('Explicit root baseUrl/transport required');
  if(transport==='loopback'&&(new URL(origin).protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(new URL(origin).hostname))) throw new Error('Loopback auth requires loopback http baseUrl');
  if(transport==='https'&&new URL(origin).protocol!=='https:') throw new Error('HTTPS auth requires https baseUrl');
  const sessionTtlSeconds=options.sessionTtlSeconds??28800;
  const tokenTtlSeconds=options.tokenTtlSeconds??3600;
  if(!Number.isInteger(sessionTtlSeconds)||sessionTtlSeconds<1||sessionTtlSeconds>604800||!Number.isInteger(tokenTtlSeconds)||tokenTtlSeconds<1||tokenTtlSeconds>86400) throw new Error('Invalid auth TTL');
  const cookieName=transport==='https'?'__Host-qala_session':'qala_session';
  db.exec(AUTH_SCHEMA_SQL);
  const one=(sql,...values)=>db.prepare(sql).get(...values);
  const run=(sql,...values)=>db.prepare(sql).run(...values);
  const all=(sql,...values)=>db.prepare(sql).all(...values);
  const audit=(actor,action,subject,details={})=>run('INSERT INTO auth_audit VALUES (?,?,?,?,?,?)',randomUUID(),new Date().toISOString(),actor,action,subject,JSON.stringify(details));
  const readAccount=id=>one('SELECT * FROM auth_accounts WHERE principal_id=?',id);
  const assertSession=identity=>{
    if(!identity?.sessionHash) error(401,'AUTH_REQUIRED','Войдите в аккаунт.');
    const row=one('SELECT a.*,s.expires_at,s.revoked_at,s.credential_version AS session_version FROM auth_sessions s JOIN auth_accounts a ON a.principal_id=s.principal_id WHERE s.token_hash=?',identity.sessionHash);
    if(!row||row.principal_id!==identity.principalId||row.status!=='active'||row.revoked_at!==null||row.expires_at<=Date.now()||row.credential_version!==identity.credentialVersion||row.session_version!==row.credential_version||!!row.admin!==identity.admin) error(401,'SESSION_EXPIRED','Сессия закончилась. Войдите заново.');
    return row;
  };
  const assertAdmin=identity=>{const row=assertSession(identity);if(!row.admin) error(403,'ADMIN_REQUIRED','Нужен доступ администратора.');return row;};
  function transaction(actor,callback,admin=false) {
    db.exec('BEGIN IMMEDIATE');
    try {if(actor) (admin?assertAdmin:assertSession)(actor);const result=callback();if(result&&typeof result.then==='function') throw new Error('Auth transaction callback must be synchronous');if(actor) (admin?assertAdmin:assertSession)(actor);db.exec('COMMIT');return result;}
    catch(e){db.exec('ROLLBACK');throw e;}
  }
  function identity(headers) {
    const cookies=(headers.get('cookie')??'').split(';').map(v=>v.trim()).filter(v=>v.startsWith(cookieName+'='));
    if(cookies.length!==1) return null;
    const token=cookies[0].slice(cookieName.length+1);if(!/^[a-f0-9]{64}$/.test(token)) return null;
    const sessionHash=hashAuthToken(token);
    const row=one('SELECT a.*,s.credential_version AS session_version,s.expires_at,s.revoked_at FROM auth_sessions s JOIN auth_accounts a ON a.principal_id=s.principal_id WHERE s.token_hash=?',sessionHash);
    if(!row||row.status!=='active'||row.revoked_at!==null||row.expires_at<=Date.now()||row.credential_version!==row.session_version) return null;
    return {principalId:row.principal_id,email:row.login,actor:row.display_name,admin:!!row.admin,sessionHash,credentialVersion:row.credential_version};
  }
  function checkRequest(request) {
    const url=new URL(request.url);
    if(url.origin!==origin||request.headers.get('host')!==new URL(origin).host) error(403,'HOST','Недоверенный адрес сервера.');
    if([...request.headers.keys()].some(name=>name==='forwarded'||name.startsWith('x-forwarded-'))) error(403,'PROXY','Недоверенные proxy-заголовки.');
    const suppliedOrigin=request.headers.get('origin');
    if(suppliedOrigin!==null&&suppliedOrigin!==origin) error(403,'ORIGIN','Запрос с другого сайта отклонён.');
    if(!['GET','HEAD','OPTIONS'].includes(request.method)&&suppliedOrigin!==origin) error(403,'ORIGIN','Для изменения нужен доверенный Origin.');
    if(request.headers.get('sec-fetch-site')==='cross-site') error(403,'ORIGIN','Запрос с другого сайта отклонён.');
  }
  const cookie=(token,maxAge=sessionTtlSeconds)=>`${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${transport==='https'?'; Secure':''}`;
  function throttle(login) {
    const now=Date.now(),window=600000;
    transaction(null,()=>{
      run('DELETE FROM auth_attempts WHERE window_at<?',now-window);
      for(const bucket of ['global',hashAuthToken(login)]) {
        const row=one('SELECT count FROM auth_attempts WHERE bucket=?',bucket);
        if((row?.count??0)>=(bucket==='global'?100:8)) error(429,'LOGIN_LIMIT','Слишком много попыток. Повторите позже.');
      }
      for(const bucket of ['global',hashAuthToken(login)]) run('INSERT INTO auth_attempts VALUES (?,1,?) ON CONFLICT(bucket) DO UPDATE SET count=count+1',bucket,now);
    });
  }
  function issueTokenInTransaction(actor,id,kind) {
    if(!['activation','reset'].includes(kind)||!readAccount(id)) error(404,'ACCOUNT','Аккаунт не найден.');
    run('UPDATE auth_tokens SET revoked_at=? WHERE principal_id=? AND used_at IS NULL AND revoked_at IS NULL',Date.now(),id);
    const token=randomBytes(32).toString('hex'),row=readAccount(id),expiresAt=Date.now()+tokenTtlSeconds*1000;
    run('INSERT INTO auth_tokens VALUES (?,?,?,?,?,NULL,NULL)',hashAuthToken(token),id,kind,row.credential_version,expiresAt);
    audit(actor,'token.'+kind,id);
    return {token,expiresAt:new Date(expiresAt).toISOString(),kind};
  }
  function issueToken(actor,id,kind='reset') {return transaction(actor,()=>issueTokenInTransaction(actor.principalId,id,kind),true);}
  function createAccount(actor,input) {
    fields(input,['email','displayName','admin']);const email=normalizeLogin(input.email);
    if(typeof input.displayName!=='string'||!input.displayName.trim()||input.displayName.length>180||/[\u0000-\u001f]/u.test(input.displayName)||typeof input.admin!=='boolean') error(422,'ACCOUNT','Проверьте имя и роль аккаунта.');
    return transaction(actor,()=>{
      if(one('SELECT 1 FROM auth_accounts WHERE login=?',email)) error(409,'ACCOUNT_EXISTS','Идентификатор уже занят.');
      const id='principal-'+randomUUID();
      run('INSERT INTO auth_accounts VALUES (?,?,?,?,?,NULL,1,1,?)',id,email,input.displayName.trim(),input.admin?1:0,'pending',new Date().toISOString());
      audit(actor.principalId,'account.create',id,{admin:input.admin});
      return {account:publicAccount(readAccount(id)),activation:issueTokenInTransaction(actor.principalId,id,'activation')};
    },true);
  }
  async function bootstrapAdmin(input) {
    const current=one("SELECT * FROM auth_accounts WHERE admin=1 AND status='active' ORDER BY created_at LIMIT 1");
    if(current) return {account:publicAccount(current),created:false};
    if(one('SELECT 1 FROM auth_accounts LIMIT 1')) error(409,'BOOTSTRAP_EXISTS','Установка уже содержит аккаунты. Нужна явная процедура восстановления.');
    const email=normalizeLogin(input.email),passwordHash=await hashPassword(input.password);
    return transaction(null,()=>{
      const existing=one("SELECT * FROM auth_accounts WHERE admin=1 AND status='active' ORDER BY created_at LIMIT 1");
      if(existing) return {account:publicAccount(existing),created:false};
      if(one('SELECT 1 FROM auth_accounts LIMIT 1')) error(409,'BOOTSTRAP_EXISTS','Установка уже содержит аккаунты.');
      const id=input.principalId??'principal-'+randomUUID();
      if(typeof id!=='string'||id.length<1||id.length>180||/[\u0000-\u0020]/u.test(id)) error(422,'PRINCIPAL','Некорректный principal.');
      run('INSERT INTO auth_accounts VALUES (?,?,?,?,?,?,1,1,?)',id,email,(input.displayName??'Администратор').slice(0,180),1,'active',passwordHash,new Date().toISOString());
      audit('operator','bootstrap.admin',id);
      return {account:publicAccount(readAccount(id)),created:true};
    });
  }
  async function operatorSetPassword(id,password) {
    const passwordHash=await hashPassword(password);
    return transaction(null,()=>{
      if(!readAccount(id)) error(404,'ACCOUNT','Аккаунт не найден.');
      run("UPDATE auth_accounts SET password_hash=?,credential_version=credential_version+1,version=version+1,status='active' WHERE principal_id=?",passwordHash,id);
      run('DELETE FROM auth_sessions WHERE principal_id=?',id);run('DELETE FROM auth_tokens WHERE principal_id=?',id);audit('operator','password.recovery',id);
      return publicAccount(readAccount(id));
    });
  }
  async function operatorBindAccount(input) {
    fields(input,['principalId','email','password','displayName','admin']);
    const id=input.principalId,email=normalizeLogin(input.email);
    if(typeof id!=='string'||id.length<1||id.length>180||/[\u0000-\u0020]/u.test(id)||typeof input.displayName!=='string'||!input.displayName.trim()||input.displayName.length>180||typeof input.admin!=='boolean') error(422,'BIND_ACCOUNT','Проверьте явно выбранную личность и параметры аккаунта.');
    const passwordHash=await hashPassword(input.password);
    return transaction(null,()=>{
      if(!one('SELECT 1 FROM workspaces WHERE owner_id=? UNION ALL SELECT 1 FROM workspace_members WHERE principal_id=? LIMIT 1',id,id)) error(404,'IMPORTED_PRINCIPAL','Такой сохранённой личности нет.');
      if(readAccount(id)||one('SELECT 1 FROM auth_accounts WHERE login=?',email)) error(409,'ACCOUNT_EXISTS','Личность или идентификатор уже связаны с аккаунтом.');
      run('INSERT INTO auth_accounts VALUES (?,?,?,?,?,?,1,1,?)',id,email,input.displayName.trim(),input.admin?1:0,'active',passwordHash,new Date().toISOString());
      audit('operator','account.bind-imported',id,{admin:input.admin});return publicAccount(readAccount(id));
    });
  }
  function invalidateSessions(id) {run('UPDATE auth_sessions SET revoked_at=? WHERE principal_id=? AND revoked_at IS NULL',Date.now(),id);run('UPDATE auth_tokens SET revoked_at=? WHERE principal_id=? AND revoked_at IS NULL AND used_at IS NULL',Date.now(),id);}
  /** @returns {Promise<Response>} */
  async function handle(request) {
    const headers={'Cache-Control':'no-store','Pragma':'no-cache','Referrer-Policy':'no-referrer'};
    const response=(body,status=200,extra={})=>Response.json(body,{status,headers:{...headers,...extra}});
    try {
      checkRequest(request);const path=new URL(request.url).pathname;const actor=identity(request.headers);
      if(request.method==='GET'&&path==='/api/auth/session') {
        const row=assertSession(actor);return response({account:publicAccount(row)});
      }
      if(request.method==='POST'&&(path==='/api/auth/login'||path==='/api/auth/admin-login')) {
        const body=await json(request);fields(body,['email','password']);
        let login;try{login=normalizeLogin(body.email);}catch{login='invalid';}throttle(login);
        const row=one('SELECT * FROM auth_accounts WHERE login=?',login);
        // A fixed, valid dummy hash keeps an unknown account on the same expensive path.
        const dummy='scrypt$131072$8$1$00000000000000000000000000000000$'+'00'.repeat(64);
        const verified=await verifyPassword(body.password,row?.password_hash??dummy);
        if(!verified||!row||row.status!=='active'||(path.endsWith('admin-login')&&!row.admin)) error(401,'LOGIN_FAILED','Неверный логин или пароль.');
        const token=randomBytes(32).toString('hex');
        transaction(null,()=>{
          const current=readAccount(row.principal_id);
          if(!current||current.status!=='active'||current.credential_version!==row.credential_version||current.password_hash!==row.password_hash) error(401,'LOGIN_FAILED','Неверный логин или пароль.');
          run('INSERT INTO auth_sessions VALUES (?,?,?,?,NULL,?)',hashAuthToken(token),row.principal_id,row.credential_version,Date.now()+sessionTtlSeconds*1000,Date.now());
          run('DELETE FROM auth_attempts WHERE bucket=?',hashAuthToken(login));
          // throttle() counts every attempt up front (safe under concurrency); a successful
          // login returns its slot so the shared limit only ever fills with failures.
          run("UPDATE auth_attempts SET count=count-1 WHERE bucket='global' AND count>0");
          audit(row.principal_id,'session.login',row.principal_id);
        });
        return response({account:publicAccount(row)},200,{'Set-Cookie':cookie(token)});
      }
      if(request.method==='POST'&&path==='/api/auth/activate') {
        const body=await json(request);fields(body,['token','password']);
        if(typeof body.token!=='string'||!/^[a-f0-9]{64}$/.test(body.token)) error(403,'TOKEN','Код недействителен или истёк.');
        const tokenHash=hashAuthToken(body.token),saved=one('SELECT * FROM auth_tokens WHERE token_hash=?',tokenHash);
        if(!saved||saved.used_at!==null||saved.revoked_at!==null||saved.expires_at<=Date.now()) error(403,'TOKEN','Код недействителен или истёк.');
        const passwordHash=await hashPassword(body.password);
        transaction(null,()=>{
          const token=one('SELECT * FROM auth_tokens WHERE token_hash=?',tokenHash),account=readAccount(saved.principal_id);
          if(!token||token.used_at!==null||token.revoked_at!==null||token.expires_at<=Date.now()||!account||account.status==='disabled'||account.credential_version!==token.credential_version) error(403,'TOKEN','Код недействителен или истёк.');
          run('UPDATE auth_tokens SET used_at=? WHERE token_hash=?',Date.now(),tokenHash);
          run("UPDATE auth_accounts SET password_hash=?,status='active',credential_version=credential_version+1,version=version+1 WHERE principal_id=?",passwordHash,account.principal_id);
          invalidateSessions(account.principal_id);audit(account.principal_id,'password.'+token.kind,account.principal_id);
        });
        return response({ok:true});
      }
      if(request.method==='POST'&&path==='/api/auth/logout') {
        const body=await json(request);fields(body,[]);
        transaction(null,()=>{assertSession(actor);run('UPDATE auth_sessions SET revoked_at=? WHERE token_hash=?',Date.now(),actor.sessionHash);audit(actor.principalId,'session.logout',actor.principalId);});
        return response({ok:true},200,{'Set-Cookie':cookie('',0)});
      }
      if(request.method==='POST'&&path==='/api/auth/password') {
        const body=await json(request);fields(body,['currentPassword','newPassword']);const row=assertSession(actor);
        if(!await verifyPassword(body.currentPassword,row.password_hash)) error(403,'PASSWORD_CURRENT','Текущий пароль неверен.');
        const passwordHash=await hashPassword(body.newPassword);
        // This operation intentionally revokes its own actor session; the pre-write guard is atomic.
        transaction(null,()=>{assertSession(actor);run('UPDATE auth_accounts SET password_hash=?,credential_version=credential_version+1,version=version+1 WHERE principal_id=?',passwordHash,actor.principalId);invalidateSessions(actor.principalId);audit(actor.principalId,'password.change',actor.principalId);});
        return response({ok:true},200,{'Set-Cookie':cookie('',0)});
      }
      if(path==='/api/admin/accounts'&&request.method==='GET') {assertAdmin(actor);return response({accounts:all('SELECT * FROM auth_accounts ORDER BY created_at,principal_id LIMIT 501').map(publicAccount),audit:all('SELECT * FROM auth_audit ORDER BY at DESC,id DESC LIMIT 100')});}
      if(path==='/api/admin/accounts'&&request.method==='POST') return response(createAccount(actor,await json(request)),201);
      const match=/^\/api\/admin\/accounts\/([^/]+)$/.exec(path);
      if(match&&request.method==='POST') {
        const body=await json(request);fields(body,['action','expectedVersion','admin','email']);assertAdmin(actor);
        const id=decodeURIComponent(match[1]);
        const result=transaction(null,()=>{
          assertAdmin(actor);const row=readAccount(id);if(!row) error(404,'ACCOUNT','Аккаунт не найден.');
          if(body.expectedVersion!==row.version) error(409,'VERSION','Аккаунт уже изменён. Обновите список.');
          const removesAdmin=body.action==='disable'||body.action==='role'&&body.admin===false;
          if(row.admin&&row.status==='active'&&removesAdmin&&one("SELECT count(*) AS total FROM auth_accounts WHERE admin=1 AND status='active'").total<=1) error(409,'LAST_ADMIN','Нельзя отключить последнего действующего администратора.');
          if(body.action==='reset'||body.action==='activation') return issueTokenInTransaction(actor.principalId,id,body.action==='reset'?'reset':'activation');
          if(body.action==='token.revoke') {run('UPDATE auth_tokens SET revoked_at=? WHERE principal_id=? AND used_at IS NULL',Date.now(),id);audit(actor.principalId,'token.revoke',id);return {ok:true};}
          if(body.action==='disable') run("UPDATE auth_accounts SET status='disabled',credential_version=credential_version+1,version=version+1 WHERE principal_id=?",id);
          else if(body.action==='reactivate') run('UPDATE auth_accounts SET status=?,credential_version=credential_version+1,version=version+1 WHERE principal_id=?',row.password_hash?'active':'pending',id);
          else if(body.action==='role'&&typeof body.admin==='boolean') run('UPDATE auth_accounts SET admin=?,credential_version=credential_version+1,version=version+1 WHERE principal_id=?',body.admin?1:0,id);
          else if(body.action==='email') {const email=normalizeLogin(body.email);if(one('SELECT 1 FROM auth_accounts WHERE login=? AND principal_id<>?',email,id)) error(409,'ACCOUNT_EXISTS','Идентификатор уже занят.');run('UPDATE auth_accounts SET login=?,credential_version=credential_version+1,version=version+1 WHERE principal_id=?',email,id);}
          else error(422,'ACTION','Неизвестное действие.');
          invalidateSessions(id);audit(actor.principalId,'account.'+body.action,id);return {account:publicAccount(readAccount(id))};
        });
        return response(result);
      }
      error(404,'AUTH_ROUTE','Маршрут не найден.');
    } catch(e) {
      if(e instanceof AuthError) return response({error:e.message,code:e.code},e.status);
      // Never serialize database errors, submitted bodies, cookies or secrets.
      return response({error:'Сервис входа временно недоступен.',code:'AUTH_STORAGE'},503);
    }
  }
  return {identity,assertSession,assertAdmin,checkRequest,handle,bootstrapAdmin,operatorSetPassword,operatorBindAccount,createAccount,issueToken,transaction,cookieName,
    listAccounts:actor=>{assertAdmin(actor);return all('SELECT * FROM auth_accounts ORDER BY created_at,principal_id').map(publicAccount);},
    account:id=>{const row=readAccount(id);return row?publicAccount(row):null;},
    revokeAllSessions:()=>transaction(null,()=>{run('DELETE FROM auth_sessions');run('DELETE FROM auth_tokens');}),
  };
}
