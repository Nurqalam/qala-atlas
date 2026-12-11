import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {inventory} from '../scripts/operations-verify.mjs';
import {decodeZip,sha256} from '../scripts/package-local-project.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),directory=path.resolve(process.argv[2]);
assert.ok(directory.startsWith(path.join(root,'outputs')+path.sep));
const inputs=path.resolve(root,'../handoff-v026/inputs');
const old=JSON.parse(await fs.readFile(path.join(inputs,'BASELINE_SOURCE_MANIFEST.json'),'utf8'));
const prior=new Map(old.files.map(f=>[f.path,f]));
const source=await inventory(root),files=source.files.filter(f=>/\.(?:[cm]?js|tsx?)$/u.test(f.path)&&prior.get(f.path)?.sha256!==f.sha256).map(f=>f.path);
const oldFiles=files.filter(n=>prior.has(n)),baseline=path.join(directory,'baseline');await fs.mkdir(baseline);
const bytes=await fs.readFile(path.join(inputs,'BASELINE_SOURCE.zip'));assert.equal(sha256(bytes),'b8c1e68c299f377d2f2ed1f8dde889078b072e61b4ffcb2e6b02c477500f46a4');
const entries=decodeZip(bytes);
for(const f of old.files){const b=entries.get('QALA_Atlas/'+f.path);assert.equal(sha256(b),f.sha256);const p=path.join(baseline,f.path);await fs.mkdir(path.dirname(p),{recursive:true});await fs.writeFile(p,b,{flag:'wx'});}
await fs.symlink(path.join(root,'node_modules'),path.join(baseline,'node_modules'),'junction');
const node=process.execPath,eslint=path.join(root,'node_modules/eslint/bin/eslint.js');
async function run(cwd,names,label){
 const startedAt=new Date().toISOString(),command=[node,eslint,'--format','json',...names];
 const result=names.length?spawnSync(command[0],command.slice(1),{cwd,windowsHide:true,encoding:'utf8',maxBuffer:16*1024*1024}):{status:0,stdout:'[]',stderr:''};
 for(const [suffix,value]of [['stdout.log',result.stdout??''],['stderr.log',result.stderr??'']])await fs.writeFile(path.join(directory,label+'-'+suffix),value,{flag:'wx'});
 await fs.writeFile(path.join(directory,label+'-command.json'),JSON.stringify({command,cwd,startedAt,finishedAt:new Date().toISOString(),exitCode:result.status},null,2)+'\n',{flag:'wx'});
 assert.ok([0,1].includes(result.status));return JSON.parse(result.stdout);
}
const before=await run(baseline,oldFiles,'baseline-eslint'),after=await run(root,files,'current-eslint');
function diagnostics(results,base){const map=new Map();for(const file of results)for(const message of file.messages){const key=[path.relative(base,file.filePath).split(path.sep).join('/'),message.ruleId,message.severity,message.messageId??'',message.message.split('\n\n')[0]].join('\0');map.set(key,(map.get(key)??0)+1);}return map;}
const previous=diagnostics(before,baseline),current=diagnostics(after,root),introduced=[...current].filter(([k,n])=>n>(previous.get(k)??0)).map(([diagnostic,count])=>({diagnostic,count:count-(previous.get(diagnostic)??0)}));
const result={completed:introduced.length===0,files,baselineFiles:oldFiles,baselineMessages:before.reduce((n,f)=>n+f.messages.length,0),currentMessages:after.reduce((n,f)=>n+f.messages.length,0),introduced};
await fs.writeFile(path.join(directory,'lint-summary.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(result));if(!result.completed)process.exitCode=1;
