// Local 0.26 verification. Each invocation keeps its own source/artifact and raw evidence.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {spawn,execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {inventory} from './operations-verify.mjs';
import {sha256} from './package-local-project.mjs';
import {fingerprint} from '../tests/operations-test-runtime.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const node=path.resolve(root,'../archive-v025/.sites-runtime/node/node.exe');
const npm=path.join(path.dirname(node),'node_modules/npm/bin/npm-cli.js');
const [label,tag=label]=process.argv.slice(2);
assert.ok(['tests','types','build','lint','request','mandate','chairman','multi','documents','archive'].includes(label));
assert.match(tag,/^[a-z0-9-]{1,20}$/u);
const directory=path.join(root,'outputs',`v026-${tag}-${Date.now().toString(36)}-${randomUUID().slice(0,4)}`);
const archiveDirectory=path.join(root,'outputs',`v026-a-${Date.now().toString(36)}-${randomUUID().slice(0,4)}`);
await fs.mkdir(directory,{recursive:true});const temp=path.join(directory,'temp');await fs.mkdir(temp);
const write=(name,value)=>fs.writeFile(path.join(directory,name),JSON.stringify(value,null,2)+'\n',{flag:'wx'});
const json=async p=>JSON.parse((await fs.readFile(p,'utf8')).replace(/^\uFEFF/u,''));
const trim=({sourceFiles,sourceTreeSha256})=>({sourceFiles,sourceTreeSha256});
const sourceBefore=await inventory(root),startedAt=new Date().toISOString();
const environment={...process.env,PATH:path.dirname(node)+path.delimiter+process.env.PATH,CI:'true',GIT_OPTIONAL_LOCKS:'0',WRANGLER_SEND_METRICS:'false',CLOUDFLARE_CF_FETCH_ENABLED:'false',WRANGLER_LOG_PATH:path.join(directory,'wrangler.log'),TEMP:temp,TMP:temp,TMPDIR:temp,QALA_TEST_OUTPUT_PREFIX:'archive-review1-unit'};
let cwd=root,tool,artifactBefore,command,result,report,proofPaths={},groups,httpRequests=null,tests;
async function clone(){
 tool=path.join(directory,'t');
 execFileSync('git',['clone','--quiet','--no-hardlinks','--no-checkout','--',root,tool],{cwd:root,windowsHide:true,env:environment});
 for(const f of sourceBefore.files){const b=await fs.readFile(path.join(root,f.path));assert.equal(sha256(b),f.sha256,f.path);const p=path.join(tool,f.path);await fs.mkdir(path.dirname(p),{recursive:true});await fs.writeFile(p,b,{flag:'wx'});}
 await fs.symlink(path.join(root,'node_modules'),path.join(tool,'node_modules'),'junction');
 assert.deepEqual(await inventory(tool),sourceBefore);
 await fs.cp(path.join(root,'dist'),path.join(tool,'dist'),{recursive:true,errorOnExist:true,force:false});
 const copiedArtifact=await fingerprint(tool);
 for(const key of ['entrySha256','serverTreeSha256','serverFiles','migrationsSha256'])assert.equal(copiedArtifact[key],artifactBefore[key],key);
 await write('tool-source-manifest.json',{...sourceBefore,root:tool,artifact:artifactBefore,dependencyTarget:path.join(root,'node_modules'),dependenciesReadOnly:true});
 cwd=tool;
}
try{
 artifactBefore=await fingerprint(root);
 if(['types','build'].includes(label))command=[node,npm,'run',label==='types'?'typecheck':'build'];
 else if(label==='lint')command=[node,'tests/documents-release-lint.mjs',directory];
 else if(label==='archive')command=[node,'--experimental-strip-types','tests/documents-archive-smoke.mjs','run',archiveDirectory];
 else{
  await clone();
  if(label==='tests')command=[node,npm,'test'];
  else if(label==='documents')command=[node,'--experimental-strip-types','tests/documents-worker-smoke.mjs',path.join(tool,'outputs','v026-documents')];
  else{
   const wrappers={request:'request-worker-smoke.mjs',mandate:'mandate-worker-smoke.mjs',chairman:'chairman-worker-smoke.mjs',multi:'multi-organization-worker-smoke.mjs'};
   const parent=['request','chairman'].includes(label)?directory:path.join(tool,'outputs');
   const prefix=path.join(parent,label);
   command=[node,'--experimental-strip-types',path.join(tool,'tests',wrappers[label]),'--state',path.join(parent,label+'-state'),'--output-prefix',prefix];
   for(const [name,suffix]of Object.entries({summary:'summary',checkpoint:'checkpoint',run:'run',restart:'verify-restart'}))proofPaths[name]=prefix+'-'+suffix+'.json';
  }
 }
 await write('command.json',{label,command,cwd,startedAt,sourceBefore:trim(sourceBefore),artifactBefore});
 const out=[],err=[],raw=[];
 const child=spawn(command[0],command.slice(1),{cwd,env:environment,windowsHide:true,stdio:['ignore','pipe','pipe']});
 child.stdout.on('data',b=>{out.push(b);raw.push(b);});child.stderr.on('data',b=>{err.push(b);raw.push(b);});
 let spawnError;child.once('error',e=>{spawnError=e.message;});
 const [exitCode,signal]=await new Promise(resolve=>child.once('close',(...args)=>resolve(args)));
 const stdout=Buffer.concat(out),stderr=Buffer.concat(err),combined=Buffer.concat(raw);
 for(const [name,b]of [['stdout.log',stdout],['stderr.log',stderr],['raw.log',combined]])await fs.writeFile(path.join(directory,name),b,{flag:'wx'});
 result={exitCode,signal,...(spawnError?{spawnError}:{}),stdout:{path:path.join(directory,'stdout.log'),bytes:stdout.length,sha256:sha256(stdout)},stderr:{path:path.join(directory,'stderr.log'),bytes:stderr.length,sha256:sha256(stderr)},raw:{path:path.join(directory,'raw.log'),bytes:combined.length,sha256:sha256(combined)}};
 if(label==='tests'){
  const text=stdout.toString()+stderr.toString();const count=n=>Number(new RegExp('(?:ℹ|#)\\s*'+n+'\\s+(\\d+)','u').exec(text)?.[1]??NaN);
  tests=Object.fromEntries(['tests','pass','fail','cancelled','skipped','todo'].map(n=>[n,count(n)]));
  if(exitCode===0){assert.ok(tests.tests>=1437);assert.equal(tests.tests,tests.pass);for(const n of ['fail','cancelled','skipped','todo'])assert.equal(tests[n],0);}
 }else if(proofPaths.summary){
  const existing={};for(const [key,p]of Object.entries(proofPaths)){try{await fs.stat(p);existing[key]=p;}catch(e){if(e.code!=='ENOENT')throw e;}}
  proofPaths=existing;
  if(existing.summary){report=await json(existing.summary);groups=Array.isArray(report.phases)?{passed:report.phases.reduce((n,p)=>n+p.passed,0),failed:report.phases.reduce((n,p)=>n+p.failed,0)}:{passed:report.checks.filter(c=>c.result==='PASS').length,failed:report.checks.filter(c=>c.result==='FAIL').length};
   if(existing.run&&existing.restart){const a=await json(existing.run),b=await json(existing.restart);if(Number.isInteger(a.httpRequests)&&Number.isInteger(b.httpRequests))httpRequests=a.httpRequests+b.httpRequests;}
  }
 }else if(['documents','archive'].includes(label)){
  const p=label==='archive'?path.join(archiveDirectory,'summary.json'):path.join(tool,'outputs','v026-documents','summary.json');try{report=await json(p);proofPaths.summary=p;}catch(e){if(e.code!=='ENOENT')throw e;}
  if(report){groups={passed:report.passed,failed:report.failed};httpRequests=report.httpRequests;}
 }else if(label==='lint')report=await json(path.join(directory,'lint-summary.json'));
 const sourceAfter=await inventory(root),artifactAfter=await fingerprint(root),toolSource=tool?await inventory(tool):null;
 const stable=sourceBefore.sourceTreeSha256===sourceAfter.sourceTreeSha256;
 const processScope=label==='archive'?archiveDirectory:directory;
 const processQuery="$p=@(Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(node|workerd)(\\.exe)?$' -and ($_.ParentProcessId -eq "+child.pid+" -or $_.CommandLine -like '*"+processScope.replaceAll("'","''")+"*') } | Select-Object ProcessId,ParentProcessId,Name,CommandLine); ConvertTo-Json -InputObject $p -Depth 4";
 const remaining=JSON.parse(execFileSync('powershell.exe',['-NoLogo','-NoProfile','-Command',processQuery],{encoding:'utf8',windowsHide:true}));
 const cleanup={count:remaining.length,ownRuntimeProcesses:remaining,foreignProcessesUntouched:true,scope:processScope,childPid:child.pid};
 const completed=exitCode===0&&stable&&remaining.length===0&&(!report||report.completed===true||report.status==='PASS')&&(!toolSource||toolSource.sourceTreeSha256===sourceBefore.sourceTreeSha256);
 if(label!=='build')assert.deepEqual(artifactAfter,artifactBefore);
 const receipt={label,completed,command,cwd,directory,startedAt,finishedAt:new Date().toISOString(),...result,sourceBefore:trim(sourceBefore),sourceAfter:trim(sourceAfter),sourceStable:stable,artifactBefore,artifactAfter,...(toolSource?{toolSource:trim(toolSource),sourceCopyExact:toolSource.sourceTreeSha256===sourceBefore.sourceTreeSha256}:{}),...(report?{report}:{}),proofPaths,...(groups?{groups}:{}),httpRequests,...(tests?{tests}:{}),restartVerified:report?.restart?.newRuntimeInstance===true||report?.restartVerified===true,cleanup,browserAccepted:false};
 await write('receipt.json',receipt);console.log(JSON.stringify({...receipt,report:report?{completed:report.completed,status:report.status,restart:report.restart}:undefined}));
 console.log(combined.toString().split(/\r?\n/u).slice(-16).join('\n'));if(!completed)process.exitCode=1;
}catch(error){await write('failure.json',{label,completed:false,startedAt,finishedAt:new Date().toISOString(),command,cwd,result,error:error.stack||error.message,sourceBefore:trim(sourceBefore)});console.error(error.stack||error.message);process.exitCode=1;}
