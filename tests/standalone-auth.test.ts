import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { randomBytes,randomUUID } from 'node:crypto';
import { createStandaloneAuth,validPasswordHash } from '../lib/standalone-auth.mjs';

test('standalone credentials and sessions use real SQLite with atomic lifecycle',async context=>{
  const root=path.resolve('outputs','auth-unit-'+randomUUID());mkdirSync(root,{recursive:true});
  const db=new DatabaseSync(path.join(root,'auth.sqlite'));context.after(()=>db.close());
  const base='http://127.0.0.1:37891',auth=createStandaloneAuth({db,baseUrl:base,transport:'loopback'});
  const password='Test-'+randomBytes(24).toString('hex');
  const nextPassword='Next-'+randomBytes(24).toString('hex');
  const request=(endpoint:string,body?:unknown,cookie='',extra:Record<string,string>={})=>new Request(base+endpoint,{method:body===undefined?'GET':'POST',headers:{host:'127.0.0.1:37891',origin:base,...(cookie?{cookie}:{}),...(body===undefined?{}:{'content-type':'application/json'}),...extra},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const call=(endpoint:string,body?:unknown,cookie='',extra:Record<string,string>={})=>auth.handle(request(endpoint,body,cookie,extra));
  const cookie=(response:Response)=>response.headers.get('set-cookie')!.split(';')[0];
  const boot=await auth.bootstrapAdmin({email:'Admin@Example.test',password});
  const adminId=boot.account.principalId;
  let adminCookie='',memberCookie='',memberId='',activation='';
  await context.test('bootstrap is idempotent and preserves password, principal and admin count',async()=>{
    const before=db.prepare('SELECT * FROM auth_accounts').all();
    const repeated=await auth.bootstrapAdmin({email:'other@example.test',password:nextPassword});
    assert.equal(repeated.created,false);assert.equal(repeated.account.principalId,adminId);
    assert.deepEqual(db.prepare('SELECT * FROM auth_accounts').all(),before);
  });
  await context.test('scrypt parameters and hash-only storage are explicit',()=>{
    const stored=db.prepare('SELECT password_hash FROM auth_accounts').get()!.password_hash;
    assert.ok(validPasswordHash(stored));assert.ok(!String(stored).includes(password));
  });
  await context.test('forged headers, roles and unsigned cookie grant no identity',async()=>{
    const response=await call('/api/auth/session',undefined,'qala_session='+randomBytes(32).toString('hex'),{'oai-authenticated-user-id':adminId,'oai-authenticated-user-email':'admin@example.test','x-user':'admin','x-admin':'true'});
    assert.equal(response.status,401);
    assert.equal((await call('/api/auth/login',{email:'admin@example.test',password,admin:true})).status,422);
  });
  await context.test('Host, Origin and proxy headers fail closed',async()=>{
    assert.equal((await call('/api/auth/login',{email:'admin@example.test',password},'',{host:'evil.test'})).status,403);
    assert.equal((await call('/api/auth/login',{email:'admin@example.test',password},'',{origin:'http://evil.test'})).status,403);
    assert.equal((await call('/api/auth/login',{email:'admin@example.test',password},'',{'x-forwarded-proto':'https'})).status,403);
  });
  await context.test('neutral credential failure and successful admin login create opaque cookie',async()=>{
    const failure=await call('/api/auth/login',{email:'admin@example.test',password:nextPassword});assert.equal(failure.status,401);
    const response=await call('/api/auth/admin-login',{email:'ADMIN@example.test',password});assert.equal(response.status,200);
    adminCookie=cookie(response);assert.ok(response.headers.get('set-cookie')!.includes('HttpOnly; SameSite=Strict'));assert.ok(!response.headers.get('set-cookie')!.includes('Secure'));
    const session=db.prepare('SELECT token_hash FROM auth_sessions').get()!;assert.ok(!adminCookie.includes(String(session.token_hash)));
  });
  await context.test('admin creates unique normalized account and activation token without plaintext persistence',async()=>{
    const response=await call('/api/admin/accounts',{email:' Member@Example.test ',displayName:'Контрольный пользователь',admin:false},adminCookie);assert.equal(response.status,201);
    const data=await response.json() as {account:{principalId:string};activation:{token:string}};memberId=data.account.principalId;activation=data.activation.token;
    assert.equal((await call('/api/admin/accounts',{email:'member@example.test',displayName:'Duplicate',admin:false},adminCookie)).status,409);
    assert.ok(!JSON.stringify(db.prepare('SELECT * FROM auth_tokens').all()).includes(activation));
  });
  await context.test('activation is one use and fixes stable principal',async()=>{
    assert.equal((await call('/api/auth/activate',{token:activation,password})).status,200);
    assert.equal((await call('/api/auth/activate',{token:activation,password})).status,403);
    assert.equal(auth.account(memberId)!.status,'active');
  });
  await context.test('ordinary login cannot use admin endpoint or create admin accounts',async()=>{
    assert.equal((await call('/api/auth/admin-login',{email:'member@example.test',password})).status,401);
    const response=await call('/api/auth/login',{email:'member@example.test',password});assert.equal(response.status,200);memberCookie=cookie(response);
    assert.equal((await call('/api/admin/accounts',{email:'injected@example.test',displayName:'Injected',admin:true},memberCookie)).status,403);
    assert.equal((await call('/api/admin/accounts',undefined,memberCookie)).status,403);
  });
  await context.test('session validity is rechecked in transaction and revocation rolls back writes',()=>{
    const actor=auth.identity(new Headers({cookie:memberCookie}));
    assert.throws(()=>auth.transaction(actor,()=>{db.prepare('UPDATE auth_sessions SET revoked_at=? WHERE token_hash=?').run(Date.now(),actor!.sessionHash);db.prepare('UPDATE auth_accounts SET display_name=? WHERE principal_id=?').run('Invalid',memberId);}));
    assert.equal(auth.account(memberId)!.displayName,'Контрольный пользователь');assert.ok(auth.identity(new Headers({cookie:memberCookie})));
  });
  await context.test('change password revokes every session and retains principal',async()=>{
    assert.equal((await call('/api/auth/password',{currentPassword:password,newPassword:nextPassword},memberCookie)).status,200);
    assert.equal((await call('/api/auth/session',undefined,memberCookie)).status,401);
    const response=await call('/api/auth/login',{email:'member@example.test',password:nextPassword});assert.equal(response.status,200);memberCookie=cookie(response);assert.equal(auth.identity(new Headers({cookie:memberCookie}))!.principalId,memberId);
  });
  await context.test('disable/reactivate revoke stale sessions and CAS protects admin edits',async()=>{
    const before=auth.account(memberId)!;
    assert.equal((await call('/api/admin/accounts/'+memberId,{action:'disable',expectedVersion:before.version},adminCookie)).status,200);
    assert.equal((await call('/api/auth/session',undefined,memberCookie)).status,401);
    assert.equal((await call('/api/admin/accounts/'+memberId,{action:'reactivate',expectedVersion:before.version},adminCookie)).status,409);
    const current=auth.account(memberId)!;assert.equal((await call('/api/admin/accounts/'+memberId,{action:'reactivate',expectedVersion:current.version},adminCookie)).status,200);
    assert.equal((await call('/api/auth/session',undefined,memberCookie)).status,401);
  });
  await context.test('last active admin cannot be disabled or demoted',async()=>{
    const admin=auth.account(adminId)!;
    assert.equal((await call('/api/admin/accounts/'+adminId,{action:'disable',expectedVersion:admin.version},adminCookie)).status,409);
    assert.equal((await call('/api/admin/accounts/'+adminId,{action:'role',admin:false,expectedVersion:admin.version},adminCookie)).status,409);
  });
  await context.test('expired reset token fails; replacement resets password and consumes token',async()=>{
    const actor=auth.identity(new Headers({cookie:adminCookie}));
    const expired=auth.issueToken(actor,memberId,'reset');db.prepare('UPDATE auth_tokens SET expires_at=0 WHERE used_at IS NULL').run();
    assert.equal((await call('/api/auth/activate',{token:expired.token,password})).status,403);
    const current=auth.issueToken(actor,memberId,'reset');assert.equal((await call('/api/auth/activate',{token:current.token,password})).status,200);
    assert.equal((await call('/api/auth/activate',{token:current.token,password})).status,403);
  });
  await context.test('logout is durable and expiration rejects stale cookies',async()=>{
    let response=await call('/api/auth/login',{email:'member@example.test',password});memberCookie=cookie(response);
    assert.equal((await call('/api/auth/logout',{},memberCookie)).status,200);
    assert.equal((await call('/api/auth/session',undefined,memberCookie)).status,401);
    response=await call('/api/auth/login',{email:'member@example.test',password});memberCookie=cookie(response);
    db.prepare('UPDATE auth_sessions SET expires_at=0 WHERE principal_id=?').run(memberId);
    assert.equal((await call('/api/auth/session',undefined,memberCookie)).status,401);
  });
  await context.test('audit excludes passwords, cookies and activation/reset bearer tokens',()=>{
    const rows=JSON.stringify(db.prepare('SELECT * FROM auth_audit').all());
    for(const secret of [password,nextPassword,adminCookie,memberCookie,activation]) assert.ok(!rows.includes(secret));
    assert.ok(rows.includes('password.change'));assert.ok(rows.includes('account.disable'));
  });
});

test('the shared login limit fills only with failed attempts',async context=>{
  const root=path.resolve('outputs','auth-throttle-'+randomUUID());mkdirSync(root,{recursive:true});
  const db=new DatabaseSync(path.join(root,'auth.sqlite'));context.after(()=>db.close());
  const base='http://127.0.0.1:37892',auth=createStandaloneAuth({db,baseUrl:base,transport:'loopback'});
  const password='Test-'+randomBytes(24).toString('hex');
  await auth.bootstrapAdmin({email:'admin@example.test',password});
  const login=(body:unknown)=>auth.handle(new Request(base+'/api/auth/login',{method:'POST',headers:{host:'127.0.0.1:37892',origin:base,'content-type':'application/json'},body:JSON.stringify(body)}));
  const shared=()=>Number((db.prepare("SELECT count FROM auth_attempts WHERE bucket='global'").get() as {count?:number}|undefined)?.count??0);
  for(let i=0;i<3;i++) assert.equal((await login({email:'admin@example.test',password})).status,200);
  assert.equal(shared(),0,'successful logins must not consume the shared limit');
  assert.equal((await login({email:'admin@example.test',password:'wrong-'+password})).status,401);
  assert.equal(shared(),1,'a failed login still counts');
  assert.equal((await login({email:'admin@example.test',password})).status,200);
  assert.equal(shared(),1,'a later success keeps earlier failures counted');
});
