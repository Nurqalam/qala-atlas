// Correctly rehashed malformed archives exercise the real CLI before publication.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { decodeZip, encodeZip, sha256 } from '../scripts/package-local-project.mjs';
import { archiveStagePath } from '../scripts/local-archive.mjs';

const [toolArg, archiveArg, outputArg] = process.argv.slice(2);
for (const value of [toolArg, archiveArg, outputArg]) assert.ok(value && path.isAbsolute(value), 'Use ABS_TOOL_COPY ABS_VALID_ARCHIVE ABS_NEW_OUTPUT');
const root=process.cwd(), tool=path.resolve(toolArg), originalArchive=path.resolve(archiveArg), out=path.resolve(outputArg);
assert.ok(out.startsWith(path.join(root,'outputs/archive-review1-')));
await fs.mkdir(out);
const bytes=await fs.readFile(originalArchive), original=decodeZip(bytes), manifest=JSON.parse(original.get('manifest.json').toString('utf8'));
const modules=JSON.parse(original.get('data/module_records.json').toString('utf8'));
assert.ok(modules.some(row=>row.collection==='recurringPlans'), 'Good fixture must include an actual stored plan.');
assert.ok(JSON.parse(original.get('data/access_grants.json').toString('utf8')).length);
const commands=[],checks=[],startedAt=new Date().toISOString();let failure;
async function command(label,args,expected){const child=spawn(process.execPath,[path.join(tool,'scripts/local-archive.mjs'),...args,'--log',path.join(out,label+'-receipt.json')],{cwd:tool,windowsHide:true,env:{...process.env,CI:'true',WRANGLER_SEND_METRICS:'false',CLOUDFLARE_CF_FETCH_ENABLED:'false'},stdio:['ignore','pipe','pipe']});const chunks=[];for(const stream of[child.stdout,child.stderr])stream.on('data',b=>chunks.push(b));const exitCode=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});const output=Buffer.concat(chunks),stdout=output.toString('utf8');await fs.writeFile(path.join(out,label+'.log'),output,{flag:'wx'});commands.push({label,command:[process.execPath,path.join(tool,'scripts/local-archive.mjs'),...args],exitCode,sha256:sha256(output),bytes:output.length});assert.equal(exitCode,expected,stdout.slice(-1600));return stdout;}
function rewrite(table,change){const entries=new Map(original),m=structuredClone(manifest),p=m.payloads.find(item=>item.table===table),before=entries.get(p.path),rows=JSON.parse(before.toString('utf8'));change(rows);const next=Buffer.from(JSON.stringify(rows)+'\n');entries.set(p.path,next);p.bytes=next.length;p.sha256=sha256(next);m.counts.unpackedBytes+=next.length-before.length;entries.set('manifest.json',Buffer.from(JSON.stringify(m)+'\n'));return encodeZip([...entries].map(([name,bytes])=>({name,bytes})));}
async function sourceFingerprint(directory,relative=''){const result=[];for(const e of (await fs.readdir(path.join(directory,relative),{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){const name=relative?relative+'/'+e.name:e.name;if(e.isSymbolicLink()){assert.equal(name,'node_modules');result.push({path:name,link:await fs.readlink(path.join(directory,name))});}else if(e.isDirectory())result.push(...await sourceFingerprint(directory,name));else if(e.isFile()){const b=await fs.readFile(path.join(directory,name));result.push({path:name,bytes:b.length,sha256:sha256(b)});}else throw Error('Unexpected source fixture member');}return result;}
async function exists(name){try{await fs.lstat(name);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}}
try {
 const beforeTool=await sourceFingerprint(tool), archiveBefore=sha256(bytes);
 const variants=[
  ['workspace-owner-mismatch','workspaces',rows=>{rows[0].owner_id='different-synthetic-owner-review1';},/workspaces\/ws_[a-f0-9]{32}\.owner_id/u],
  ['plan-invalid-status','module_records',rows=>{const row=rows.find(r=>r.collection==='recurringPlans'),p=JSON.parse(row.payload);p.status='INVALID_ARCHIVED_PLAN_STATUS';row.payload=JSON.stringify(p);},/recurringPlans\/.+: PLAN_STORAGE/u],
  ['plan-invalid-version','module_records',rows=>{const row=rows.find(r=>r.collection==='recurringPlans'),p=JSON.parse(row.payload);p.version='wrong-type';row.payload=JSON.stringify(p);},/recurringPlans\/.+: PLAN_STORAGE/u],
  ['plan-history-drift','module_records',rows=>{const row=rows.find(r=>r.collection==='recurringPlans'),p=JSON.parse(row.payload);p.title+=' unrecorded edit';row.payload=JSON.stringify(p);},/recurringPlans\/.+: PLAN_STORAGE/u],
  ['grant-missing-entity','access_grants',rows=>{rows[0].entity_id='absent-grant-entity';},/access_grants\/.+\.entity_id/u],
  ['grant-invalid-modules','access_grants',rows=>{rows[0].modules='not JSON';},/access_grants\/.+\.modules/u],
 ];
 for(const[name,table,mutate,expectedMessage]of variants){
  const file=path.join(out,name+'.zip'),altered=rewrite(table,mutate);await fs.writeFile(file,altered,{flag:'wx'});
  const validation=await command(name+'-validate',['validate','--archive',file],1);assert.match(validation,expectedMessage);
  const target=path.join(out,name),id='domain_'+name.replaceAll('-','_');
  const restore=await command(name+'-restore',['restore','--archive',file,'--target',target,'--operation-id',id],1);assert.match(restore,expectedMessage);
  assert.equal(await exists(target),false);assert.equal(await exists(archiveStagePath('restore',target,id)),false);
  assert.equal(await exists(path.join(out,'.'+name+'.restore-'+id+'.json')),false);
  assert.deepEqual(await sourceFingerprint(tool),beforeTool);assert.equal(sha256(await fs.readFile(originalArchive)),archiveBefore);
  checks.push({name,status:'PASS',validateExit:1,restoreExit:1,targetPublished:false,stagingCreated:false,completedReceipt:false,archiveSha256:sha256(altered),inputUnchanged:true});console.log('PASS '+name);
 }
}catch(error){failure=error.stack||String(error);console.error(failure);process.exitCode=1;}
await fs.writeFile(path.join(out,'summary.json'),JSON.stringify({status:failure?'FAIL':'PASS',startedAt,finishedAt:new Date().toISOString(),tool,originalArchive,originalArchiveSha256:sha256(bytes),checks,commands,passed:checks.length,failed:failure?1:0,browser:false,...(failure?{failure}:{})},null,2)+'\n',{flag:'wx'});
