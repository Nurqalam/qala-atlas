#!/usr/bin/env node
// Windows adapters for immutable independent probes. Original files/expectations stay preserved.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const [mode,directory]=process.argv.slice(2);
assert.ok(['initial','final'].includes(mode));assert.ok(directory&&path.isAbsolute(directory));
const relative=path.relative(path.join(root,'outputs'),directory);assert.ok(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative));
assert.equal(await realpath(path.dirname(directory)),path.resolve(path.dirname(directory)));
await mkdir(directory);
const input=path.resolve(root,'../handoff-v022/root-review/review1-input');
const commands=[];
const digest=value=>createHash('sha256').update(value).digest('hex');
async function run(label,source,transform,args=[]){
  const subdirectory=path.join(directory,label);await mkdir(subdirectory);
  const original=await readFile(path.join(input,source),'utf8');
  const adapted=transform(original,subdirectory),filename=path.join(subdirectory,'probe.mjs');await writeFile(filename,adapted,{flag:'wx'});
  const startedAt=new Date().toISOString(),child=spawn(process.execPath,['--experimental-strip-types',filename,...args],{cwd:root,stdio:['ignore','pipe','pipe']});
  const chunks=[];for(const stream of [child.stdout,child.stderr])stream.on('data',bytes=>chunks.push(bytes));
  const exitCode=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',resolve);});
  const log=path.join(subdirectory,'console.log'),bytes=Buffer.concat(chunks);await writeFile(log,bytes,{flag:'wx'});
  commands.push({label,originalSource:source,originalSha256:digest(original),adaptedSha256:digest(adapted),command:[process.execPath,'--experimental-strip-types',filename,...args],startedAt,finishedAt:new Date().toISOString(),exitCode,log,logSha256:digest(bytes)});
  console.log(JSON.stringify(commands.at(-1)));assert.equal(exitCode,0,`Inspect ${log}`);
}
function roots(text,out){return text.replaceAll("'/workspace/outputs/qala-v022-review/source-final-codex'",JSON.stringify(root)).replaceAll("'/workspace/outputs/qala-v022-review/schedule-review'",JSON.stringify(out));}
try{
  if(mode==='initial')await run('post-commit-negative','schedule-review/post-commit-probe.mjs',roots);
  if(mode==='final'){
    await run('schedule-oracle','schedule-review/probe.mjs',roots);
    await run('access-sql','access-review/access-probes.mjs',(text,out)=>text.replace("const out=path.dirname(new URL(import.meta.url).pathname);",'const out='+JSON.stringify(out)+';'),[root]);
  }
  await run('mandate-dates','access-review/mandate-date-probe.mjs',(text)=>{
    let result=text.replace(/'\.\.\/source-final-codex\/([^']+)'/gu,(_match,file)=>JSON.stringify(pathToFileURL(path.join(root,file)).href));
    if(mode==='final')result=result.replace('assert.ok(result.assertions.currentMandateHasFalseOverdueStart);assert.ok(result.assertions.terminatedMandateHasFutureEndWarning);','assert.equal(result.assertions.currentMandateHasFalseOverdueStart,false);assert.equal(result.assertions.terminatedMandateHasFutureEndWarning,false);');
    return result;
  });
}finally{
  const files=['app/api/calendar/route.ts','lib/working-calendar.ts','lib/calendar-contracts.ts','lib/calendar-server.ts','lib/recurring-plans.ts','lib/workspace-policy.ts','lib/workspace-write-guard.ts'];
  const hashes=[];for(const filename of files)hashes.push({path:filename,sha256:digest(await readFile(path.join(root,filename)))});
  await writeFile(path.join(directory,'adapter-summary.json'),JSON.stringify({mode,commands,hashes,browser:false,method:'Original independent functions/probes with Windows path adapters; final mandate negative-finding assertions explicitly inverted as requested. Raw inherited sourceTreeSha256 literal in original reports identifies initial review; current source binding is hashes here.'},null,2)+'\n',{flag:'wx'});
}
