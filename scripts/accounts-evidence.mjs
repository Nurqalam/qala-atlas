// Run an explicitly selected local check and preserve its real stdout/stderr.
// Never supply passwords, cookies, activation tokens or other secrets in argv.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {inventory} from './operations-verify.mjs';
const root=path.resolve(fileURLToPath(new URL('../',import.meta.url)));
const handoff=path.resolve(root,'../handoff-v027');
const sha=b=>createHash('sha256').update(b).digest('hex');
async function hashTree(directory) {
 const files=[];
 async function walk(rel='') {
  for(const e of await fs.readdir(path.join(directory,rel),{withFileTypes:true})) {
   assert.equal(e.isSymbolicLink(),false);const name=rel?rel+'/'+e.name:e.name;
   if(e.isDirectory())await walk(name);
   else if(e.isFile()){const b=await fs.readFile(path.join(directory,name));files.push({path:name,bytes:b.length,sha256:sha(b)});}
  }
 }
 try{await walk();}catch(error){if(error.code==='ENOENT')return null;throw error;}
 files.sort((a,b)=>a.path.localeCompare(b.path));return {files:files.length,treeSha256:sha(files.map(f=>f.path+'\0'+f.sha256+'\0'+f.bytes+'\n').join(''))};
}
export async function artifactIdentities(cwd=root) {
 const result={};for(const name of ['dist/server','dist/client','dist-node'])result[name]=await hashTree(path.join(root,name));
 if(path.resolve(cwd)!==root)result['cwd/dist']=await hashTree(path.join(cwd,'dist'));
 for(const profile of ['node','cloudflare']) {
  const pointer=path.join(root,'outputs/latest-build-'+profile+'.json');let build;
  try{build=JSON.parse(await fs.readFile(pointer,'utf8'));}catch(error){if(error.code==='ENOENT')continue;throw error;}
  const target=path.resolve(build.artifact.root);assert.ok(target.startsWith(root+path.sep),'Artifact pointer escaped work root');result['latest-'+profile]={source:build.source,root:target,artifact:await hashTree(target)};
 }
 return result;
}
function sourceIdentity(s){return {files:s.sourceFiles,treeSha256:s.sourceTreeSha256};}
export async function runEvidence({label,args,profile='local-check',outputRoot=path.join(handoff,'codex-result/evidence/commands'),env={},executable=process.execPath,cwd=root}) {
 assert.match(label,/^[a-z][a-z0-9-]{0,60}$/u);assert.ok(Array.isArray(args)&&args.every(a=>typeof a==='string'));assert.ok(Object.keys(env).every(k=>!/(password|secret|cookie|token)/iu.test(k)),'Secret environment is not supported by this logged wrapper');
 outputRoot=path.resolve(outputRoot);assert.ok(outputRoot.startsWith(path.join(handoff,'codex-result')+path.sep)||outputRoot.startsWith(path.join(root,'outputs')+path.sep));
 cwd=path.resolve(cwd);assert.ok(cwd===root||cwd.startsWith(root+path.sep),'Check cwd must stay within the working root');
 const stamp=new Date().toISOString().replace(/[:.]/gu,'-'),directory=path.join(outputRoot,label+'-'+stamp);await fs.mkdir(directory,{recursive:true});
 const temporaryDirectory=path.join(handoff,'verification-temp',label+'-'+stamp);await fs.mkdir(temporaryDirectory,{recursive:true});
 const sourceBefore=sourceIdentity(await inventory(root)),artifactBefore=await artifactIdentities(cwd),startedAt=new Date().toISOString();
 const child=spawn(executable,args,{cwd,windowsHide:true,env:{...process.env,PATH:path.dirname(process.execPath)+path.delimiter+process.env.PATH,CI:'true',WRANGLER_SEND_METRICS:'false',CLOUDFLARE_CF_FETCH_ENABLED:'false',TEMP:temporaryDirectory,TMP:temporaryDirectory,TMPDIR:temporaryDirectory,...env},stdio:['ignore','pipe','pipe']});
 const stdout=[],stderr=[],raw=[];for(const [name,stream,chunks]of [['stdout',child.stdout,stdout],['stderr',child.stderr,stderr]])stream.on('data',b=>{chunks.push(b);raw.push({stream:name,at:new Date().toISOString(),text:b.toString('utf8')});});
 let spawnError=null;const exit=await new Promise(resolve=>{child.once('error',error=>{spawnError={code:error.code,message:error.message};resolve({exitCode:null,signal:null});});child.once('close',(exitCode,signal)=>resolve({exitCode,signal}));});
 const finishedAt=new Date().toISOString(),sourceAfter=sourceIdentity(await inventory(root)),artifactAfter=await artifactIdentities(cwd),files={};
 for(const [name,b]of [['stdout.log',Buffer.concat(stdout)],['stderr.log',Buffer.concat(stderr)],['raw.json',Buffer.from(JSON.stringify(raw,null,2)+'\n')]]){const p=path.join(directory,name);await fs.writeFile(p,b,{flag:'wx'});files[name]={path:p,bytes:b.length,sha256:sha(b)};}
 const result={label,profile,command:[executable,...args],cwd,pid:child.pid??null,startedAt,finishedAt,...exit,spawnError,completed:spawnError===null,sourceBefore,sourceAfter,sourceStable:sourceBefore.treeSha256===sourceAfter.treeSha256,artifactBefore,artifactAfter,temporaryDirectory:env.TEMP??temporaryDirectory,files,limitations:[],cleanup:{scope:'child process only; suite owns and must dispose any native runtimes',childExited:true}};
 const receipt=path.join(directory,'command.json');await fs.writeFile(receipt,JSON.stringify(result,null,2)+'\n',{flag:'wx'});return {receipt,...result};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
 const [label,profile,...args]=process.argv.slice(2);assert.ok(args.length,'Usage: node scripts/accounts-evidence.mjs LABEL PROFILE SCRIPT [ARGS...]');
 await fs.mkdir(path.join(root,'outputs/v027-temp'),{recursive:true});const result=await runEvidence({label,profile,args});console.log(JSON.stringify(result));process.exitCode=result.exitCode??1;
}
