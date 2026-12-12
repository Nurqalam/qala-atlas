// Build an exact fresh source snapshot without touching the accepted root dist.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {inventory} from './operations-verify.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const sha=b=>createHash('sha256').update(b).digest('hex');
const version='0.29.0';
const sourceIdentity=inventory=>({files:inventory.sourceFiles,treeSha256:inventory.sourceTreeSha256});
async function sourceInventory(sourceArchive) {
 if (sourceArchive) return inventory(root, { sourceArchive });
 try{await fs.stat(path.join(root,'.git'));return inventory(root);}catch(error){if(error.code!=='ENOENT')throw error;}
 // An unpacked Linux kit is deliberately not a Git checkout. Its generated,
 // pinned release manifest is the authoritative source set, never node_modules.
 const release=JSON.parse(await fs.readFile(path.join(root,'server/RELEASE.json'),'utf8'));
 assert.equal(release.format,'qala-node-release-v1');assert.equal(release.profile,'standalone-node-v1');assert.equal(release.version,version);
 const files=[];for(const f of release.files){assert.ok(!path.isAbsolute(f.path)&&!f.path.split('/').includes('..')&&!f.path.includes('\\'));const b=await fs.readFile(path.join(root,f.path));assert.equal(b.length,f.bytes);assert.equal(sha(b),f.sha256);files.push({...f});}
 files.sort((a,b)=>a.path.localeCompare(b.path));const tree=sha(files.map(f=>f.path+'\0'+f.sha256+'\0'+f.bytes+'\n').join(''));assert.equal(tree,release.sourceTreeSha256);return {sourceFiles:files.length,sourceTreeSha256:tree,files};
}
async function artifact(directory) {
 const files=[];async function walk(rel=''){for(const e of await fs.readdir(path.join(directory,rel),{withFileTypes:true})){assert.equal(e.isSymbolicLink(),false);const name=rel?rel+'/'+e.name:e.name;if(e.isDirectory())await walk(name);else if(e.isFile()){const b=await fs.readFile(path.join(directory,name));files.push({path:name,bytes:b.length,sha256:sha(b)});}}}
 await walk();files.sort((a,b)=>a.path.localeCompare(b.path));return {root:directory,files:files.length,treeSha256:sha(files.map(f=>f.path+'\0'+f.sha256+'\0'+f.bytes+'\n').join('')),entries:files};
}
async function linkDependencies(target) {
 const source=path.join(root,'node_modules');await fs.mkdir(target);
 for(const e of await fs.readdir(source,{withFileTypes:true})) {
  const s=path.join(source,e.name),t=path.join(target,e.name);
  if(['.vite','.vite-temp','.cache'].includes(e.name))continue;
  if(e.name==='.bin'){await fs.cp(s,t,{recursive:true,errorOnExist:true,force:false});continue;}
  if(e.name.startsWith('@')&&e.isDirectory()&&!e.isSymbolicLink()){await fs.mkdir(t);for(const c of await fs.readdir(s,{withFileTypes:true})){assert.ok(c.isDirectory()||c.isSymbolicLink());await fs.symlink(await fs.realpath(path.join(s,c.name)),path.join(t,c.name),'junction');}}
  else if(e.isDirectory()||e.isSymbolicLink())await fs.symlink(await fs.realpath(s),t,'junction');
  else {assert.ok(e.isFile());await fs.copyFile(s,t,fs.constants.COPYFILE_EXCL);}
 }
 for(const name of ['.vite','.vite-temp','.cache'])await fs.mkdir(path.join(target,name));
}
export async function buildDistrict(profile,{publish,output,sourceArchive=false}={}) {
 assert.ok(['node','cloudflare'].includes(profile));
 assert.equal(process.versions.node,'24.22.3');
 const source=await sourceInventory(sourceArchive);
 const runId=new Date().toISOString().replace(/[:.]/gu,'-')+'-'+randomUUID().slice(0,8);
 const directory=output ? path.resolve(output) : path.join(root,'outputs','v029-'+profile+'-build-'+runId);
 const stage=output ? path.join(directory,'s') : path.join(root,'work',(profile==='node'?'n':'c')+randomUUID().slice(0,8));
 const rootDistBefore=await artifact(path.join(root,'dist')).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
 await fs.mkdir(path.dirname(directory),{recursive:true});
 await fs.mkdir(directory);
 await fs.mkdir(path.dirname(stage),{recursive:true});
 await fs.mkdir(stage);
 await fs.mkdir(path.join(directory,'temp'));
 for(const f of source.files){assert.ok(!path.isAbsolute(f.path)&&!f.path.includes('..'));const b=await fs.readFile(path.join(root,f.path));assert.equal(b.length,f.bytes);assert.equal(sha(b),f.sha256,'Source changed during snapshot: '+f.path);const p=path.join(stage,f.path);await fs.mkdir(path.dirname(p),{recursive:true});await fs.writeFile(p,b,{flag:'wx'});}
 await fs.writeFile(path.join(directory,'source-manifest.json'),JSON.stringify(source,null,2)+'\n',{flag:'wx'});await linkDependencies(path.join(stage,'node_modules'));
 const transforms=[];
 if(profile==='node'){const b=await fs.readFile(path.join(stage,'vite.node.config.ts'));await fs.writeFile(path.join(stage,'vite.config.ts'),b);transforms.push({path:'vite.config.ts',copiedFrom:'vite.node.config.ts',sha256:sha(b)});}
 const stageFiles=[];for(const f of source.files){const b=await fs.readFile(path.join(stage,f.path));stageFiles.push({path:f.path,bytes:b.length,sha256:sha(b)});}
 const snapshotManifest=path.join(stage,'SNAPSHOT_MANIFEST.json');await fs.writeFile(snapshotManifest,JSON.stringify({format:'qala-v029-build-snapshot-v1',root:stage,authoredSourceTreeSha256:source.sourceTreeSha256,files:stageFiles},null,2)+'\n',{flag:'wx'});
 const buildScript="import {createBuilder} from 'vite'; const builder=await createBuilder(); await builder.buildApp();\n";
 const entry=path.join(stage,'.district-build-entry.mjs');await fs.writeFile(entry,buildScript,{flag:'wx'});
 // Both profiles use the pinned Vite/Vinext buildApp contract. Avoid vinext CLI's
 // dependency migration (which otherwise can rewrite package.json or install).
 const args=[entry],startedAt=new Date().toISOString(),stdout=[],stderr=[],raw=[];
 const child=spawn(process.execPath,args,{cwd:stage,windowsHide:true,env:{...process.env,PATH:path.dirname(process.execPath)+path.delimiter+process.env.PATH,CI:'true',WRANGLER_SEND_METRICS:'false',CLOUDFLARE_CF_FETCH_ENABLED:'false',TEMP:path.join(directory,'temp'),TMP:path.join(directory,'temp'),QALA_BUILD_PROFILE:profile},stdio:['ignore','pipe','pipe']});
 for(const [name,stream,chunks]of [['stdout',child.stdout,stdout],['stderr',child.stderr,stderr]])stream.on('data',b=>{chunks.push(b);raw.push({stream:name,at:new Date().toISOString(),text:b.toString('utf8')});});
 let spawnError=null;const exit=await new Promise(resolve=>{child.once('error',error=>{spawnError={code:error.code,message:error.message};resolve({exitCode:null,signal:null});});child.once('close',(exitCode,signal)=>resolve({exitCode,signal}));});
 const finishedAt=new Date().toISOString(),logs={};for(const [name,b]of [['stdout.log',Buffer.concat(stdout)],['stderr.log',Buffer.concat(stderr)],['raw.json',Buffer.from(JSON.stringify(raw,null,2)+'\n')]]){const p=path.join(directory,name);await fs.writeFile(p,b,{flag:'wx'});logs[name]={path:p,bytes:b.length,sha256:sha(b)};}
 if(profile==='node'&&exit.exitCode===0) {
  await fs.copyFile(path.join(stage,'scripts/standalone-entry.mjs'),path.join(stage,'dist/server/standalone-entry.mjs'),fs.constants.COPYFILE_EXCL);
  transforms.push({path:'dist/server/standalone-entry.mjs',copiedFrom:'scripts/standalone-entry.mjs',sha256:sha(await fs.readFile(path.join(stage,'scripts/standalone-entry.mjs')))});
 }
 let built=null;try{built=await artifact(path.join(stage,'dist'));}catch(error){if(error.code!=='ENOENT')throw error;}
 const after=await sourceInventory(sourceArchive),rootDistAfter=await artifact(path.join(root,'dist')).catch(error=>{if(error.code==='ENOENT')return null;throw error;}),rootDistUntouched=rootDistBefore?.treeSha256===rootDistAfter?.treeSha256;
 const result={format:'qala-v029-staged-build-v1',version,profile,command:[process.execPath,...args],cwd:stage,sourceRoot:root,source:sourceIdentity(source),sourceBefore:sourceIdentity(source),sourceAfter:sourceIdentity(after),sourceManifest:path.join(directory,'source-manifest.json'),snapshotManifest,stageSourceIdentity:{files:stageFiles.length,treeSha256:sha(stageFiles.map(f=>f.path+'\0'+f.sha256+'\0'+f.bytes+'\n').join(''))},sourceStable:after.sourceTreeSha256===source.sourceTreeSha256,transforms,startedAt,finishedAt,...exit,spawnError,logs,stage,artifact:built,rootDistBefore:rootDistBefore?{files:rootDistBefore.files,treeSha256:rootDistBefore.treeSha256}:null,rootDistAfter:rootDistAfter?{files:rootDistAfter.files,treeSha256:rootDistAfter.treeSha256}:null,rootDistUntouched};
 if (built) await fs.writeFile(path.join(directory,'artifact-manifest.json'),JSON.stringify(built,null,2)+'\n',{flag:'wx'});
 const receipt=path.join(directory,'build.json');await fs.writeFile(receipt,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
 assert.ok(result.sourceStable&&result.rootDistUntouched,'Source or root dist changed during build; receipt preserved');
 if(publish&&exit.exitCode===0) {
  assert.equal(profile,'node');const target=path.resolve(root,publish);assert.equal(target,path.resolve(root,'dist-node'),'Only fresh dist-node publication is supported');
  try{await fs.lstat(target);throw Error('dist-node already exists; use the staged artifact or a fresh Docker build context');}catch(error){if(error.code!=='ENOENT')throw error;}
  await fs.cp(path.join(stage,'dist'),target,{recursive:true,errorOnExist:true,force:false});result.published=target;
 }
 if(!output&&exit.exitCode===0)await fs.writeFile(path.join(root,'outputs/latest-build-v029-'+profile+'.json'),JSON.stringify({...result,receipt},null,2)+'\n');
 return {...result,receipt};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
 const extra=process.argv.slice(3);
 assert.ok(extra.length===0||(extra.length===2&&['--publish','--output'].includes(extra[0])));
 const options=extra.length?{[extra[0].slice(2)]:extra[1]}:{};
 const result=await buildDistrict(process.argv[2],options);
 const {artifact:built,...brief}=result;
 console.log(JSON.stringify({...brief,artifact:built?{root:built.root,files:built.files,treeSha256:built.treeSha256}:null}));
 process.exitCode=result.exitCode??1;
}
