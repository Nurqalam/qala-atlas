// Test-only native binding fault instrumentation. The compiled application is unchanged.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { Log, LogLevel, Miniflare } from 'miniflare';
import { CityRuntime, filesBelow, fingerprint, root } from './operations-test-runtime.mjs';

export const bindingSource = `
export function database(env) {
  async function send(operation, payload) {
    const response=await env.CONTROL.fetch('https://synthetic-control.invalid/sql',{method:'POST',body:JSON.stringify({operation,...payload})});
    if(!response.ok)throw new Error(await response.text());
    return (await response.json()).value;
  }
  function statement(sql,params=[]) {
    return {
      sql,params,
      bind(...values){return statement(sql,values);},
      first(...args){return send('first',{sql,params,args});},
      all(...args){return send('all',{sql,params,args});},
      raw(...args){return send('raw',{sql,params,args});},
      run(...args){return send('run',{sql,params,args});}
    };
  }
  return {
    prepare(sql){return statement(sql);},
    batch(statements){return send('batch',{statements:statements.map(({sql,params})=>({sql,params}))});},
    exec(sql){return send('exec',{sql});}
  };
}
export function bucket(env) {
  return {
    get(...args) { return env.REAL_BUCKET.get(...args); },
    head(...args) { return env.REAL_BUCKET.head(...args); },
    list(...args) { return env.REAL_BUCKET.list(...args); },
    delete(...args) { return env.REAL_BUCKET.delete(...args); },
    async put(...args) {
      let response = await env.CONTROL.fetch('https://synthetic-control.invalid/before-put', {method:'POST',body:JSON.stringify({key:args[0]})});
      if (response.status !== 200) throw new Error('Synthetic native R2 binding failure before put.');
      const result = await env.REAL_BUCKET.put(...args);
      response = await env.CONTROL.fetch('https://synthetic-control.invalid/after-put', {method:'POST',body:JSON.stringify({key:args[0]})});
      if (response.status !== 200) throw new Error('Synthetic native R2 binding failure after put.');
      return result;
    }
  };
}
`;

export class DocumentsRuntime extends CityRuntime {
  constructor(directory, label = 'documents', instance = null) {
    super(directory, label);
    this.instance = instance;
    this.faultEvents = [];
    this.raw = [];
    this.artifacts = [];
    this.proxyDatabase = false;
    this.sqlCommits = [];
  }
  async start(source = root) {
    assert.equal(this.runtime, undefined);
    const server = path.join(source, 'dist/server');
    const manifest = JSON.parse(await readFile(path.join(server, 'wrangler.json'), 'utf8'));
    const names = (await filesBelow(server)).filter(name => /\.(?:m?js)$/u.test(name));
    names.splice(names.indexOf('index.js'), 1); names.unshift('index.js');
    this.artifact = await fingerprint(source); this.artifacts.push(this.artifact);
    const state = this.instance ? path.join(this.instance, '.wrangler/state/v3') : path.join(this.directory, 'state');
    this.runtime = new Miniflare({
      cf:false, host:'127.0.0.1', port:0, log:new Log(LogLevel.ERROR),
      d1Persist:path.join(state,'d1'), r2Persist:path.join(state,'r2'),
      workers:[{
        rootPath:source, name:'documents-app', modulesRoot:server,
        modules:names.map(name => ({type:'ESModule',path:path.join(server,name)})),
        compatibilityDate:manifest.compatibility_date, compatibilityFlags:manifest.compatibility_flags,
        ...(this.proxyDatabase?{}:{d1Databases:{DB:this.instance?'00000000-0000-4000-8000-000000000000':'documents-synthetic'}}),
        wrappedBindings:{...(this.proxyDatabase?{DB:{scriptName:'documents-fault-bindings',entrypoint:'database'}}:{}),BUCKET:{scriptName:'documents-fault-bindings',entrypoint:'bucket'}},
        assets:{directory:path.resolve(server,manifest.assets.directory),binding:manifest.assets.binding,routerConfig:{has_user_worker:true,invoke_user_worker_ahead_of_assets:true}},
        outboundService:async()=>new Response('External network disabled.',{status:502}),
      },{
        name:'documents-fault-bindings', modules:true, script:bindingSource,
        r2Buckets:{REAL_BUCKET:this.instance?'site-creator-r2':'documents-synthetic-originals'},
        serviceBindings:{CONTROL:async request=>this.control(request)},
      },{
        // The wrapped factory itself cannot be a getWorker/RPC target. This
        // ordinary holder exposes the same native test stores to the harness.
        name:'documents-native-access',modules:true,script:'export default {fetch(){return new Response("Synthetic native store holder.");}}',
        ...(this.proxyDatabase?{d1Databases:{NATIVE_DB:this.instance?'00000000-0000-4000-8000-000000000000':'documents-synthetic'}}:{}),
        r2Buckets:{NATIVE_BUCKET:this.instance?'site-creator-r2':'documents-synthetic-originals'},
      }],
    });
  }
  async db(){return this.proxyDatabase?this.runtime.getD1Database('NATIVE_DB','documents-native-access'):this.runtime.getD1Database('DB','documents-app');}
  async bucket(){return this.runtime.getR2Bucket('NATIVE_BUCKET','documents-native-access');}
  armFault(kind, execute){assert.equal(this.fault,undefined);this.fault={kind,execute,afterPut:false};}
  async control(request){
    const stage=new URL(request.url).pathname.slice(1),fault=this.fault;
    if(stage==='sql')return this.sqlControl(request);
    if(!fault)return new Response('Native forwarding.',{status:200});
    const payload=await request.json();
    if(stage==='before-put'&&fault.kind==='r2-before-put'){
      this.fault=undefined;this.faultEvents.push({kind:fault.kind,stage,key:payload.key,at:new Date().toISOString()});return new Response('Synthetic fault.',{status:503});
    }
    if(stage==='after-put'){
      fault.afterPut=true;
      if(fault.kind==='after-put'){
        this.fault=undefined;
        const before=await this.documentSnapshot();await fault.execute(payload.key);
        const after=await this.documentSnapshot();this.faultEvents.push({kind:fault.kind,stage,key:payload.key,before,after,at:new Date().toISOString()});
      }
    }
    return new Response('Native forwarding.',{status:200});
  }
  async sqlControl(request){
    const payload=await request.json(),db=await this.db();
    const statement=item=>db.prepare(item.sql).bind(...(item.params??[]));
    try{
      let value;
      if(payload.operation==='batch'){
        value=await db.batch(payload.statements.map(statement));
        if(payload.statements.some(item=>/UPDATE\s+workspaces\s+SET\s+revision=/iu.test(item.sql))){
          this.sqlCommits.push({at:new Date().toISOString(),statements:payload.statements.length,nativeResultSha256:hash(value)});
          if(this.fault?.kind==='d1-after-commit'&&this.fault.afterPut){
            this.faultEvents.push({kind:this.fault.kind,stage:'after-real-native-commit',at:new Date().toISOString(),nativeResultSha256:hash(value),nativeFirstStatementChanges:value[0]?.meta?.changes});this.fault=undefined;
            return new Response('Synthetic D1 result transport loss after actual native commit.',{status:503});
          }
        }
      }else if(payload.operation==='exec')value=await db.exec(payload.sql);
      else if(['first','all','raw','run'].includes(payload.operation))value=await statement(payload)[payload.operation](...(payload.args??[]));
      else throw new Error('Unknown synthetic SQL forwarding operation.');
      return Response.json({value:value??null});
    }catch(error){return new Response('Native synthetic D1 operation failed: '+error.message,{status:503});}
  }
  async migrate(source = root){
    const db=await this.db();let applied=0;
    await db.prepare('CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)').run();
    for(const name of(await readdir(path.join(source,'drizzle'))).filter(name=>/^\d+.*\.sql$/u.test(name)).sort()){
      if(await db.prepare('SELECT id FROM d1_migrations WHERE name=?').bind(name).first())continue;
      const sql=await readFile(path.join(source,'drizzle',name),'utf8');
      await db.batch([...sql.split('--> statement-breakpoint').map(sql=>sql.trim()).filter(Boolean).map(sql=>db.prepare(sql)),db.prepare('INSERT INTO d1_migrations(name) VALUES (?)').bind(name)]);applied++;
    }
    return applied;
  }
  async request(route,options={}){
    const result=await super.request(route,{...options,raw:true});
    this.raw.push({route,context:{person:Object.keys(this.people).find(name=>this.people[name]===(options.person||this.people.owner)),membership:options.membership||null,own:options.own===true},response:options.binary?{status:result.status,bytes:result.payload.length,sha256:hash(result.payload)}:{status:result.status,payload:result.payload},headers:result.headers});
    return options.raw?result:result.payload;
  }
  async documentRows(){return(await(await this.db()).prepare("SELECT id,entity_id,payload FROM module_records WHERE workspace_id=? AND collection='documents' ORDER BY id").bind(this.workspace).all()).results;}
  async documentSnapshot(){return hash(await this.documentRows());}
  async snapshot(){
    const db=await this.db(),tables={};
    for(const table of ['workspaces','object_types','entities','relations','module_records','access_grants','workspace_members','workspace_invitations']){
      const rows=(await db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()).results;tables[table]={rows:rows.length,sha256:hash(rows)};
    }
    const bucket=await this.bucket(),originals=[];let cursor;
    do{const page=await bucket.list({limit:100,cursor});for(const object of page.objects){const stored=await bucket.get(object.key),bytes=new Uint8Array(await stored.arrayBuffer());originals.push({key:object.key,bytes:bytes.length,sha256:hash(bytes)});}cursor=page.truncated?page.cursor:undefined;}while(cursor);
    return {tables,originals:originals.sort((a,b)=>a.key.localeCompare(b.key))};
  }
}
export const hash=value=>createHash('sha256').update(typeof value==='string'||value instanceof Uint8Array?value:JSON.stringify(value)).digest('hex');
