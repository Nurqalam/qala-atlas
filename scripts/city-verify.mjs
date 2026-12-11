// Local, reviewable command runner. Every attempt gets its own log and receipt.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { exclusionReason } from './package-local-project.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
async function inventory(){const names=[...new Set(execFileSync('git',['ls-files','--cached','--others','--exclude-standard','-z'],{cwd:root,encoding:'utf8',windowsHide:true}).split('\0').filter(Boolean))].filter(n=>!exclusionReason(n)).sort((a,b)=>a.localeCompare(b)),digest=createHash('sha256');for(const name of names){const bytes=await fs.readFile(path.join(root,name));digest.update(name+'\0'+createHash('sha256').update(bytes).digest('hex')+'\0'+bytes.length+'\n');}return{sourceFiles:names.length,sourceTreeSha256:digest.digest('hex')};}
const label=process.argv[2],extra=process.argv.slice(3);
const commands={tests:['--experimental-strip-types','--test','tests/*.test.ts'],types:['node_modules/typescript/bin/tsc','--noEmit'],build:['scripts/run-framework.mjs','build'],lint:['tests/city-release-lint.mjs'],http:['tests/city-worker-smoke.mjs',...extra],load:['tests/city-load.mjs',...extra],upgrade:['tests/city-upgrade-smoke.mjs',...extra],calendar:['tests/calendar-worker-smoke.mjs',...extra],boundary:['tests/review1-calendar-worker-boundaries.mjs',...extra],transport:['tests/review2-client-independent-probe.mjs',...extra]};
if(!Object.hasOwn(commands,label))throw Error('Use tests/types/build/lint/http/load/upgrade/calendar/boundary/transport.');
const directory=path.join(root,'outputs/v023-verification');await fs.mkdir(directory,{recursive:true});
const stamp=new Date().toISOString().replace(/[:.]/g,'-'),prefix=path.join(directory,label+'-'+stamp),startedAt=new Date().toISOString();
const sourceBefore=await inventory();
const command=[process.execPath,...commands[label]],child=spawn(process.execPath,commands[label],{cwd:root,windowsHide:true,env:{...process.env,CI:'true',WRANGLER_SEND_METRICS:'false',CLOUDFLARE_CF_FETCH_ENABLED:'false',...(label==='transport'?{QALA_CLIENT_REVIEW_OUTPUT:path.join(directory,'v023-transport-'+stamp)}:{})},stdio:['ignore','pipe','pipe']});
const chunks=[];for(const stream of [child.stdout,child.stderr])stream.on('data',b=>chunks.push(b));
const exitCode=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});
const bytes=Buffer.concat(chunks);await fs.writeFile(prefix+'.log',bytes,{flag:'wx'});
const sourceAfter=await inventory();
const result={label,command,cwd:root,startedAt,finishedAt:new Date().toISOString(),exitCode,log:prefix+'.log',bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),sourceBefore,sourceAfter,sourceStable:sourceBefore.sourceTreeSha256===sourceAfter.sourceTreeSha256};
await fs.writeFile(prefix+'.json',JSON.stringify(result,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(result));console.log(bytes.toString('utf8').split(/\r?\n/).slice(-35).join('\n'));process.exitCode=Number.isInteger(exitCode)?exitCode:1;
