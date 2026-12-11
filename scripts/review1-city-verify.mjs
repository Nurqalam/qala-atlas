// REVIEW1 only: preserves every command attempt and an exact source inventory.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn,execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { exclusionReason } from './package-local-project.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),sha=b=>createHash('sha256').update(b).digest('hex');
const directory=path.join(root,'outputs/v023-review1-verification');await fs.mkdir(directory,{recursive:true});
async function inventory(){const names=[...new Set(execFileSync('git',['ls-files','--cached','--others','--exclude-standard','-z'],{cwd:root,encoding:'utf8',windowsHide:true}).split('\0').filter(Boolean))].filter(n=>!exclusionReason(n)).sort((a,b)=>a.localeCompare(b));const files=[];for(const name of names){const b=await fs.readFile(path.join(root,name));files.push({path:name,bytes:b.length,sha256:sha(b)});}return{sourceFiles:files.length,sourceTreeSha256:sha(Buffer.from(files.map(f=>f.path+'\0'+f.sha256+'\0'+f.bytes+'\n').join(''))),files};}
const label=process.argv[2],extra=process.argv.slice(3),startedAt=new Date().toISOString(),stamp=startedAt.replace(/[:.]/g,'-'),prefix=path.join(directory,label+'-'+stamp);
const sourceBefore=await inventory();
if(label==='freeze'){const output=path.join(directory,'frozen-source.json');await fs.writeFile(output,JSON.stringify({...sourceBefore,createdAt:startedAt},null,2)+'\n');console.log(JSON.stringify({output,sourceFiles:sourceBefore.sourceFiles,sourceTreeSha256:sourceBefore.sourceTreeSha256}));process.exit(0);}
const commands={tests:['--experimental-strip-types','--test','tests/*.test.ts'],types:['node_modules/typescript/bin/tsc','--noEmit'],build:['scripts/run-framework.mjs','build'],lint:['tests/city-review1-release-lint.mjs'],http:['tests/city-review1-worker-smoke.mjs',...extra],load:['tests/city-review1-load.mjs',...extra],upgrade:['tests/city-review1-upgrade-smoke.mjs',...extra],calendar:['tests/calendar-worker-smoke.mjs',...extra],boundary:['tests/review1-calendar-worker-boundaries.mjs',...extra],transport:['tests/review2-client-independent-probe.mjs',...extra]};
if(!Object.hasOwn(commands,label))throw Error('Unknown review1 verification command');
// Legacy inspection harnesses require checkpoints outside the source project.
// Keep their isolated temporary evidence within the authorized REVIEW1 handoff.
const temp=path.resolve(root,'../handoff-v023/review1/evidence/v023-review1-test-temp');await fs.mkdir(temp,{recursive:true});
const command=[process.execPath,...commands[label]],child=spawn(process.execPath,commands[label],{cwd:root,windowsHide:true,env:{...process.env,CI:'true',NODE_DISABLE_COMPILE_CACHE:'1',WRANGLER_SEND_METRICS:'false',CLOUDFLARE_CF_FETCH_ENABLED:'false',QALA_TEST_OUTPUT_PREFIX:'v023-review1-package-test',TMP:temp,TEMP:temp,TMPDIR:temp,...(label==='transport'?{QALA_CLIENT_REVIEW_OUTPUT:path.join(directory,'transport-'+stamp)}:{})},stdio:['ignore','pipe','pipe']});
const chunks=[];for(const stream of [child.stdout,child.stderr])stream.on('data',b=>chunks.push(b));
const exitCode=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});const bytes=Buffer.concat(chunks);await fs.writeFile(prefix+'.log',bytes,{flag:'wx'});
const sourceAfter=await inventory(),artifact=label==='build'&&exitCode===0?await(await import('../tests/city-test-runtime.mjs')).fingerprint(root):undefined,result={label,command,cwd:root,startedAt,finishedAt:new Date().toISOString(),exitCode,log:prefix+'.log',bytes:bytes.length,sha256:sha(bytes),sourceBefore:{sourceFiles:sourceBefore.sourceFiles,sourceTreeSha256:sourceBefore.sourceTreeSha256},sourceAfter:{sourceFiles:sourceAfter.sourceFiles,sourceTreeSha256:sourceAfter.sourceTreeSha256},sourceStable:sourceBefore.sourceTreeSha256===sourceAfter.sourceTreeSha256,...(artifact?{artifact}:{})};
await fs.writeFile(prefix+'.json',JSON.stringify(result,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(result));console.log(bytes.toString('utf8').split(/\r?\n/).slice(-38).join('\n'));process.exitCode=Number.isInteger(exitCode)?exitCode:1;
