// REVIEW1 has separate receipts; no original candidate log or independent probe is overwritten.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { inventory } from './operations-verify.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),npm=path.join(path.dirname(process.execPath),'node_modules/npm/bin/npm-cli.js');
const label=process.argv[2],extra=process.argv.slice(3),commands={tests:[npm,'test'],types:[npm,'run','typecheck'],build:[npm,'run','build'],lint:['tests/operations-review1-release-lint.mjs'],http:['tests/operations-worker-smoke.mjs',...extra],regression:['tests/operations-review1-worker-smoke.mjs',...extra],load:['tests/operations-load.mjs',...extra],upgrade:['tests/operations-upgrade-smoke.mjs',...extra],city:['tests/operations-city-regression.mjs',...extra],calendar:['tests/calendar-worker-smoke.mjs',...extra],boundary:['tests/review1-calendar-worker-boundaries.mjs',...extra],transport:['tests/review2-client-independent-probe.mjs',...extra]};
if(!Object.hasOwn(commands,label))throw Error('Unknown REVIEW1 verification command');
const directory=path.join(root,'outputs/v024-review1-verification');await fs.mkdir(directory,{recursive:true});
const stamp=new Date().toISOString().replace(/[:.]/g,'-'),prefix=path.join(directory,label+'-'+stamp),startedAt=new Date().toISOString(),sourceBefore=await inventory();
const child=spawn(process.execPath,commands[label],{cwd:root,windowsHide:true,env:{...process.env,PATH:path.dirname(process.execPath)+path.delimiter+process.env.PATH,GIT_OPTIONAL_LOCKS:'0',CI:'true',WRANGLER_SEND_METRICS:'false',CLOUDFLARE_CF_FETCH_ENABLED:'false',...(label==='transport'?{QALA_CLIENT_REVIEW_OUTPUT:path.join(directory,'transport-'+stamp)}:{})},stdio:['ignore','pipe','pipe']});
const chunks=[];for(const stream of [child.stdout,child.stderr])stream.on('data',b=>chunks.push(b));
const exitCode=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);}),bytes=Buffer.concat(chunks);await fs.writeFile(prefix+'.log',bytes,{flag:'wx'});
const sourceAfter=await inventory(),trim=({sourceFiles,sourceTreeSha256})=>({sourceFiles,sourceTreeSha256});
const result={label,command:[process.execPath,...commands[label]],cwd:root,startedAt,finishedAt:new Date().toISOString(),exitCode,log:prefix+'.log',bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),sourceBefore:trim(sourceBefore),sourceAfter:trim(sourceAfter),sourceStable:sourceBefore.sourceTreeSha256===sourceAfter.sourceTreeSha256};
await fs.writeFile(prefix+'.json',JSON.stringify(result,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(result));console.log(bytes.toString('utf8').split(/\r?\n/).slice(-24).join('\n'));process.exitCode=Number.isInteger(exitCode)?exitCode:1;
