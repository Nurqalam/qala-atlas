import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash,randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { bootstrapInstallation } from '../scripts/standalone-bootstrap.mjs';

// Secrets exist in process memory only. Receipts deliberately omit request bodies,
// Cookie/Set-Cookie and account activation/reset response bodies.
const root=path.resolve(fileURLToPath(new URL('../',import.meta.url)));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const logoPath='/brand/QALA_Atlas_approved_logo.png';
const logoSha256='294f73ff12d1100557b7ab685805cdae020757df5080054d6248b8b0d8ed2dd6';
const args=process.argv.slice(2),options={};
for(let i=0;i<args.length;i+=2){assert.ok(['--output','--dist'].includes(args[i])&&args[i+1]&&!options[args[i]],'Usage: --output NEW_PATH [--dist NODE_ARTIFACT]');options[args[i]]=args[i+1];}
const output=path.resolve(options['--output']??path.join(root,'outputs','auth-http-'+new Date().toISOString().replace(/[:.]/g,'-')));
assert.ok(
  output.startsWith(root+path.sep) ||
  output.startsWith(path.resolve(root,'../handoff-v028')+path.sep) ||
  output.startsWith(path.resolve(root,'../handoff-v032')+path.sep),
);
assert.ok(!fs.existsSync(output),'Output must be new');fs.mkdirSync(output,{recursive:true,mode:0o700});
const dist=path.resolve(options['--dist']??JSON.parse(fs.readFileSync(path.join(root,'outputs/latest-build-node.json'),'utf8')).artifact.root);
const dataRoot=path.join(output,'private-state');fs.mkdirSync(dataRoot,{mode:0o700});
const result={profile:'standalone-node',startedAt:new Date().toISOString(),command:[process.execPath,...process.argv.slice(1)],cwd:root,dist,entrySha256:hash(fs.readFileSync(path.join(dist,'server/standalone-entry.mjs'))),requests:[],groups:[],restarts:0,cleanup:{childExited:false,processes:[]},limits:{browser:'NOT_RUN',linuxDocker:'NOT_RUN'}};
let child,stdout='',stderr='',group='setup',base,port,raw;
const password='Synthetic-'+randomBytes(24).toString('hex'),changed='Changed-'+randomBytes(24).toString('hex');
const accounts=new Map(),cookies=new Map();
async function freePort(){const probe=net.createServer();await new Promise((resolve,reject)=>probe.once('error',reject).listen(0,'127.0.0.1',resolve));const value=probe.address().port;await new Promise(resolve=>probe.close(resolve));return value;}
function windowsCreationTime(pid) {
  if(process.platform!=='win32')return null;
  assert.ok(Number.isSafeInteger(pid)&&pid>0);
  const command=`$p=Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if($p){$p.StartTime.ToUniversalTime().ToString("o")}; exit 0`;
  return execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{encoding:'utf8',windowsHide:true}).trim()||null;
}
async function start(){
  child=spawn(process.execPath,['--experimental-strip-types','scripts/standalone-server.mjs'],{cwd:root,windowsHide:true,env:{...process.env,QALA_DATA_DIR:dataRoot,QALA_BASE_URL:base,QALA_PORT:String(port),QALA_DIST_DIR:dist,QALA_TRANSPORT:'loopback'},stdio:['ignore','pipe','pipe','ipc']});
  let buffer='';
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('Production Node startup timeout')),30000);
    const exit=code=>{clearTimeout(timer);reject(new Error('Production Node exited during startup: '+code));};child.once('exit',exit);
    child.stderr.on('data',chunk=>{stderr+=chunk;});
    child.stdout.on('data',chunk=>{stdout+=chunk;buffer+=chunk;for(const line of buffer.split('\n').slice(0,-1)){try{if(JSON.parse(line).ready===true){clearTimeout(timer);child.off('exit',exit);resolve();}}catch{}}buffer=buffer.slice(buffer.lastIndexOf('\n')+1);});
    child.once('error',error=>{clearTimeout(timer);reject(error);});
  });
  const creationTime=windowsCreationTime(child.pid);
  result.cleanup.processes.push({pid:child.pid,windowsCreationTimeUtc:creationTime,readyAt:new Date().toISOString()});
  if(process.platform==='win32')assert.ok(creationTime,'Ready child must have a Windows creation time');
}
async function stop(){
  if(!child||child.exitCode!==null)return;
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{child.kill('SIGTERM');reject(new Error('Owned Node did not exit after IPC shutdown'));},15000);child.once('exit',code=>{clearTimeout(timer);assert.equal(code,0);resolve();});child.send('shutdown');});
  const record=result.cleanup.processes.at(-1);
  if(record?.pid===child.pid){
    record.stoppedAt=new Date().toISOString();
    record.exitCode=child.exitCode;
    if(process.platform==='win32'){
      record.windowsCreationTimeAfterStopUtc=windowsCreationTime(child.pid);
      assert.notEqual(record.windowsCreationTimeAfterStopUtc,record.windowsCreationTimeUtc);
    }
  }
  result.cleanup.childExited=true;
}
async function request(endpoint,{body,jar,expected=200,headers={},method=body===undefined?'GET':'POST',binary=false,sendOrigin=true}={}){
  const at=new Date().toISOString();
  const outgoingHeaders={...(sendOrigin?{origin:base}:{}),...(body===undefined?{}:{'content-type':'application/json'}),...(jar&&cookies.get(jar)?{cookie:cookies.get(jar)}:{}),...headers};
  // Undici owns Host on its pooled fetch transport. This probe uses native HTTP
  // to put the forged Host on the wire and exercise the actual listener boundary.
  const response=headers.host?await new Promise((resolve,reject)=>{
    const outgoing=http.request(base+endpoint,{method,headers:outgoingHeaders},incoming=>{const chunks=[];incoming.on('data',chunk=>chunks.push(chunk));incoming.on('end',()=>{const received=new Headers();for(let i=0;i<incoming.rawHeaders.length;i+=2)received.append(incoming.rawHeaders[i],incoming.rawHeaders[i+1]);resolve(new Response(Buffer.concat(chunks),{status:incoming.statusCode,headers:received}));});});
    outgoing.on('error',reject);outgoing.setTimeout(15000,()=>outgoing.destroy(new Error('Native Host probe timeout')));outgoing.end(body===undefined?undefined:JSON.stringify(body));
  }):await fetch(base+endpoint,{method,redirect:'manual',headers:outgoingHeaders,...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(15000)});
  result.requests.push({group,at,method,path:endpoint,status:response.status,expected});
  if(Array.isArray(expected))assert.ok(expected.includes(response.status),group+': '+method+' '+endpoint+' expected '+expected.join('/'));
  else assert.equal(response.status,expected,group+': '+method+' '+endpoint);
  if(jar&&response.headers.get('set-cookie')) cookies.set(jar,response.headers.get('set-cookie').split(';')[0]);
  if(binary)return {response,bytes:Buffer.from(await response.arrayBuffer())};
  const content=await response.text();let data;try{data=JSON.parse(content);}catch{}
  return {response,data,text:content};
}
async function scenario(name,fn){group=name;const before=result.requests.length;await fn();result.groups.push({name,status:'PASS',requests:result.requests.length-before});}
const login=(email,jar,pwd=password,admin=false)=>request('/api/auth/'+(admin?'admin-login':'login'),{body:{email,password:pwd},jar});
const accountAction=(name,action,extra={})=>{const account=accounts.get(name);return request('/api/admin/accounts/'+account.principalId,{jar:'admin',body:{action,expectedVersion:account.version,...extra}});};
async function refreshAccounts(){const {data}=await request('/api/admin/accounts',{jar:'admin'});for(const [label,value]of accounts){const found=data.accounts.find(account=>account.principalId===value.principalId);if(found)accounts.set(label,found);}}
try{
  port=await freePort();base='http://127.0.0.1:'+port;
  const initial=await bootstrapInstallation({dataRoot,email:'admin@synthetic.invalid',password,mode:'operational'});accounts.set('admin',initial.account);
  await start();raw=new DatabaseSync(path.join(dataRoot,'application.sqlite'));raw.exec('PRAGMA busy_timeout=5000');
  await scenario('real SSR login forms, RSC navigation and assets',async()=>{
    const page=await request('/login');assert.ok(page.text.includes('Вход в рабочий кабинет'));
    const admin=await request('/admin/login');assert.ok(admin.text.includes('Вход администратора'));
    // beta.5 canonicalizes an invalid cache-busting digest before returning Flight.
    const rscHeaders={rsc:'1',accept:'text/x-component'};
    const canonical=await request('/login?_rsc=auth-probe',{headers:rscHeaders,expected:307});
    const next=new URL(canonical.response.headers.get('location'),base);assert.equal(next.origin,base);assert.equal(next.pathname,'/login');
    const rsc=await request(next.pathname+next.search,{headers:rscHeaders});assert.ok(rsc.response.headers.get('content-type').includes('text/x-component'));assert.ok(rsc.text.length>0&&!rsc.text.startsWith('<!DOCTYPE'));
    const asset=/src="([^"]+\.js[^"]*)"/.exec(page.text);assert.ok(asset,'login script asset');await request(asset[1].replaceAll('&amp;','&'));
  });
  await scenario('LOGIN-LOGO-01: approved PNG through production public delivery',async()=>{
    for(const route of ['/login','/admin/login']){
      const page=await request(route,{sendOrigin:false});
      assert.ok(page.text.includes('src="'+logoPath+'"'),route+' must reference the approved PNG');
    }
    const original=fs.readFileSync(path.join(root,'public',logoPath.slice(1)));
    assert.equal(original.length,1040592);
    assert.equal(hash(original),logoSha256);
    const logo=await request(logoPath,{binary:true,sendOrigin:false});
    assert.equal(logo.response.headers.get('content-type'),'image/png');
    assert.ok(logo.bytes.equals(original),'Anonymous response must contain the original approved PNG bytes');
    assert.equal(logo.response.headers.get('set-cookie'),null);
    const head=await request(logoPath,{method:'HEAD',sendOrigin:false});
    assert.equal(head.response.headers.get('content-type'),'image/png');
    assert.equal(head.text,'');

    for(const route of ['/admin/accounts','/favicon.svg','/data/aktau/places.json']){
      const denied=await request(route,{expected:303,sendOrigin:false});
      assert.equal(denied.response.headers.get('location'),base+'/login');
    }
    await request('/api/workspace',{expected:401,sendOrigin:false});
    const wrongMethod=await request(logoPath,{method:'POST',expected:303});
    assert.equal(wrongMethod.response.headers.get('location'),base+'/login');
    for(const headers of [
      {host:'evil.invalid'},
      {origin:'https://evil.invalid'},
      {'x-forwarded-proto':'https'},
      {forwarded:'proto=https'},
      {'sec-fetch-site':'cross-site'},
    ])await request(logoPath,{expected:403,headers,sendOrigin:false});
    result.loginLogo={path:logoPath,bytes:logo.bytes.length,sha256:hash(logo.bytes),contentType:logo.response.headers.get('content-type')};
  });
  await scenario('anonymous, forged identity headers, cookie, role, host and CSRF rejection',async()=>{
    await request('/api/workspaces',{expected:401,headers:{'oai-authenticated-user-id':initial.account.principalId,'oai-authenticated-user-email':initial.account.email,'x-user':'admin','x-role':'owner'}});
    await request('/api/auth/session',{expected:401,headers:{cookie:'qala_session='+randomBytes(32).toString('hex')}});
    await request('/api/auth/login',{expected:422,body:{email:initial.account.email,password,admin:true}});
    await request('/api/auth/login',{expected:403,body:{email:initial.account.email,password},headers:{origin:'https://evil.invalid'}});
    await request('/api/auth/login',{expected:403,body:{email:initial.account.email,password},headers:{'x-forwarded-proto':'https'}});
    await request('/login',{expected:403,headers:{host:'evil.invalid'}});
  });
  await scenario('neutral wrong-password login and actual administrator session cookie',async()=>{
    const failed=await request('/api/auth/login',{expected:401,body:{email:initial.account.email,password:changed}});
    const missing=await request('/api/auth/login',{expected:401,body:{email:'unknown@synthetic.invalid',password:changed}});assert.deepEqual(failed.data,missing.data);
    const successful=await login(initial.account.email,'admin',password,true);assert.equal(successful.data.account.principalId,initial.account.principalId);
    assert.ok(successful.response.headers.get('set-cookie').includes('HttpOnly; SameSite=Strict'));assert.ok(!successful.response.headers.get('set-cookie').includes('Secure'));
    await request('/api/auth/session',{jar:'admin'});
    const logo=await request(logoPath,{jar:'admin',binary:true,sendOrigin:false});
    assert.equal(logo.response.headers.get('content-type'),'image/png');
    assert.equal(hash(logo.bytes),logoSha256);
  });
  await scenario('R9 administrative console opens the working system in the same session',async()=>{
    const consolePage=await request('/admin/accounts',{jar:'admin'});
    assert.match(consolePage.text, /<h1[^>]*>Управление пользователями<\/h1>/u);
    assert.match(consolePage.text, /<h2[^>]*>Пользователи<\/h2>/u);
    const entry=/<a\b[^>]*\bhref="\/"[^>]*>Открыть рабочую систему[^]*?<\/a>/u.exec(consolePage.text);
    assert.ok(entry,'The primary console link must lead to the working root');
    assert.ok(!consolePage.text.includes('Одноразовый код доступа'),'An activation code must not be rendered before issuance');
    const session=cookies.get('admin');
    const home=await request('/',{jar:'admin'});
    assert.equal(home.response.headers.get('location'),null);
    assert.equal(cookies.get('admin'),session);
    const context=await request('/api/workspace',{jar:'admin'});
    assert.equal(context.data.meta.platformAdmin,true);
    assert.equal((await request('/api/auth/session',{jar:'admin'})).data.account.admin,true);
  });
  await scenario('create accounts, normalize identifiers and reject duplicate race',async()=>{
    const results=await Promise.all([1,2].map(()=>request('/api/admin/accounts',{jar:'admin',body:{email:'race@synthetic.invalid',displayName:'Синтетическая гонка',admin:false},expected:[201,409]})));
    assert.deepEqual(results.map(value=>value.response.status).sort(),[201,409]);
    const raceRows=raw.prepare("SELECT * FROM auth_accounts WHERE login='race@synthetic.invalid'").all();assert.equal(raceRows.length,1);
    for(const name of ['ordinary','second-admin','without-assignment']){
      const {data}=await request('/api/admin/accounts',{jar:'admin',expected:201,body:{email:name.toUpperCase()+'@synthetic.invalid',displayName:'Синтетический '+name,admin:name==='second-admin'}});accounts.set(name,data.account);
      await request('/api/auth/activate',{body:{token:data.activation.token,password}});
      await request('/api/auth/activate',{body:{token:data.activation.token,password},expected:403});
    }
    await refreshAccounts();
  });
  await scenario('activation token atomic race permits exactly one redemption',async()=>{
    const {data}=await request('/api/admin/accounts',{jar:'admin',expected:201,body:{email:'activation-race@synthetic.invalid',displayName:'Синтетическая активация',admin:false}});
    const responses=await Promise.all([1,2].map(()=>request('/api/auth/activate',{body:{token:data.activation.token,password},expected:[200,403]})));
    assert.deepEqual(responses.map(value=>value.response.status).sort(),[200,403]);
  });
  await scenario('ordinary entrypoint cannot become admin and unassigned account gets no owner workspace',async()=>{
    await login('ordinary@synthetic.invalid','ordinary');await request('/api/auth/admin-login',{body:{email:'ordinary@synthetic.invalid',password},expected:401});
    await request('/api/admin/accounts',{jar:'ordinary',expected:403});await request('/admin/accounts',{jar:'ordinary',expected:403});
    assert.equal((await request('/api/auth/session',{jar:'ordinary'})).data.account.admin,false);
    await request('/api/admin/accounts',{jar:'ordinary',body:{email:'injected@synthetic.invalid',displayName:'Injected',admin:true},expected:403});
    await login('without-assignment@synthetic.invalid','without-assignment');const {data}=await request('/api/workspaces',{jar:'without-assignment'});assert.equal(JSON.stringify(data).includes('owner'),false);
    assert.equal(raw.prepare('SELECT count(*) AS n FROM workspaces').get().n,1);
  });
  await scenario('change own password revokes old cookie and keeps same principal',async()=>{
    const id=accounts.get('ordinary').principalId,old=cookies.get('ordinary');
    await request('/api/auth/password',{jar:'ordinary',body:{currentPassword:password,newPassword:changed}});
    await request('/api/auth/session',{headers:{cookie:old},expected:401});const {data}=await login('ordinary@synthetic.invalid','ordinary',changed);assert.equal(data.account.principalId,id);
  });
  await scenario('disable/reactivate revokes access; stale account version conflicts',async()=>{
    await refreshAccounts();const saved=accounts.get('ordinary');await accountAction('ordinary','disable');
    await request('/api/auth/session',{jar:'ordinary',expected:401});await request('/api/auth/login',{body:{email:saved.email,password:changed},expected:401});
    await request('/api/admin/accounts/'+saved.principalId,{jar:'admin',body:{action:'reactivate',expectedVersion:saved.version},expected:409});
    await refreshAccounts();await accountAction('ordinary','reactivate');await request('/api/auth/session',{jar:'ordinary',expected:401});await login(saved.email,'ordinary',changed);
  });
  await scenario('single-use reset, expiry, revocation and explicit password reset',async()=>{
    await refreshAccounts();let reset=(await accountAction('ordinary','reset')).data;
    raw.prepare('UPDATE auth_tokens SET expires_at=0 WHERE principal_id=?').run(accounts.get('ordinary').principalId);
    await request('/api/auth/activate',{body:{token:reset.token,password},expected:403});
    reset=(await accountAction('ordinary','reset')).data;await accountAction('ordinary','token.revoke');await request('/api/auth/activate',{body:{token:reset.token,password},expected:403});
    reset=(await accountAction('ordinary','reset')).data;const old=cookies.get('ordinary');
    await request('/api/auth/activate',{body:{token:reset.token,password}});await request('/api/auth/session',{headers:{cookie:old},expected:401});
    await request('/api/auth/activate',{body:{token:reset.token,password},expected:403});await login('ordinary@synthetic.invalid','ordinary');
  });
  await scenario('logout, credential expiry and session expiry fail closed',async()=>{
    const old=cookies.get('ordinary');await request('/api/auth/logout',{jar:'ordinary',body:{}});await request('/api/auth/session',{headers:{cookie:old},expected:401});
    await login('ordinary@synthetic.invalid','ordinary');raw.prepare('UPDATE auth_sessions SET expires_at=0 WHERE principal_id=?').run(accounts.get('ordinary').principalId);await request('/api/auth/session',{jar:'ordinary',expected:401});
    await login('ordinary@synthetic.invalid','ordinary');raw.prepare('UPDATE auth_accounts SET credential_version=credential_version+1 WHERE principal_id=?').run(accounts.get('ordinary').principalId);await request('/api/auth/session',{jar:'ordinary',expected:401});
  });
  await scenario('last active admin guard and independent second admin login',async()=>{
    await login('second-admin@synthetic.invalid','second-admin',password,true);await request('/api/admin/accounts',{jar:'second-admin'});await refreshAccounts();await accountAction('second-admin','disable');await refreshAccounts();
    const admin=accounts.get('admin');await request('/api/admin/accounts/'+admin.principalId,{jar:'admin',body:{action:'disable',expectedVersion:admin.version},expected:409});await request('/api/admin/accounts/'+admin.principalId,{jar:'admin',body:{action:'role',admin:false,expectedVersion:admin.version},expected:409});
  });
  await scenario('real process stop and restart preserve accounts, principal, password and session',async()=>{
    const before=raw.prepare('SELECT * FROM auth_accounts ORDER BY principal_id').all(),cookie=cookies.get('admin');raw.close();raw=null;await stop();await start();result.restarts++;
    await request('/api/auth/session',{headers:{cookie}});await login('ordinary@synthetic.invalid','ordinary');raw=new DatabaseSync(path.join(dataRoot,'application.sqlite'));assert.deepEqual(raw.prepare('SELECT * FROM auth_accounts ORDER BY principal_id').all(),before);
  });
  await scenario('email change preserves principal and revokes previous session',async()=>{
    await refreshAccounts();const account=accounts.get('ordinary'),old=cookies.get('ordinary');
    await accountAction('ordinary','email',{email:'renamed@synthetic.invalid'});await request('/api/auth/session',{headers:{cookie:old},expected:401});
    await request('/api/auth/login',{body:{email:'ordinary@synthetic.invalid',password},expected:401});
    const {data}=await login('renamed@synthetic.invalid','ordinary');assert.equal(data.account.principalId,account.principalId);
  });
  await scenario('login rate limiting uses real endpoint and persisted attempt buckets',async()=>{
    for(let i=0;i<8;i++)await request('/api/auth/login',{body:{email:'limited@synthetic.invalid',password:changed},expected:401});
    await request('/api/auth/login',{body:{email:'limited@synthetic.invalid',password:changed},expected:429});
  });
  await scenario('hash-only tables and secret-free audit',async()=>{
    const content=JSON.stringify(raw.prepare('SELECT * FROM auth_audit').all());
    for(const secret of [password,changed,...cookies.values()])assert.ok(!content.includes(secret));
    const sessions=JSON.stringify(raw.prepare('SELECT * FROM auth_sessions').all());for(const secret of cookies.values())assert.ok(!sessions.includes(secret.split('=')[1]));
    assert.ok(raw.prepare('SELECT password_hash FROM auth_accounts WHERE principal_id=?').get(initial.account.principalId).password_hash.startsWith('scrypt$131072$8$1$'));
  });
  result.status='PASS';
}catch(error){result.status='FAIL';result.error={message:error.message,group};process.exitCode=1;}
finally{
  raw?.close();try{await stop();}catch(error){result.status='FAIL';result.cleanup.error=error.message;process.exitCode=1;}
  result.finishedAt=new Date().toISOString();result.httpRequests=result.requests.length;result.uniqueGroups=result.groups.length;
  fs.writeFileSync(path.join(output,'summary.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});fs.writeFileSync(path.join(output,'server.stdout.log'),stdout,{flag:'wx'});fs.writeFileSync(path.join(output,'server.stderr.log'),stderr,{flag:'wx'});
  console.log(JSON.stringify({status:result.status,groups:result.uniqueGroups,httpRequests:result.httpRequests,restarts:result.restarts,output,error:result.error??null}));
}
