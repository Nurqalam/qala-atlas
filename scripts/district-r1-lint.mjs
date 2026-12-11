// Compare diagnostics only on changed executable source against initial 0.28.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {inventory} from './operations-verify.mjs';
import {decodeZip,sha256} from './package-local-project.mjs';
const root=path.resolve(fileURLToPath(new URL('../',import.meta.url))),handoff=path.resolve(root,'../handoff-v028');
const json=async p=>JSON.parse((await fs.readFile(p,'utf8')).replace(/^\uFEFF/u,''));
const stamp=Date.now().toString(36),directory=path.join(root,'outputs/v028-r1-lint-'+stamp),baseline=path.join(root,'work/r1l-'+stamp);await fs.mkdir(directory,{recursive:true});await fs.mkdir(baseline,{recursive:true});
const old=await json(path.join(handoff,'codex-result-r1/BASELINE_SOURCE_MANIFEST.json')),prior=new Map(old.files.map(f=>[f.path,f])),source=await inventory(root),files=source.files.filter(f=>/\.(?:[cm]?js|tsx?)$/u.test(f.path)&&prior.get(f.path)?.sha256!==f.sha256).map(f=>f.path),oldFiles=files.filter(n=>prior.has(n));
const zip=await fs.readFile(path.join(handoff,'codex-result/QALA-Atlas-0.28.0-source.zip'));assert.equal(sha256(zip),'9e64c36db589af5101ce2dd7a3ca58497c6f9f60e9cdcfe41abc2c61b362719a');const entries=decodeZip(zip);
for(const f of old.files){const b=entries.get('QALA_Atlas/'+f.path);assert.equal(b.length,f.bytes);assert.equal(sha256(b),f.sha256);const p=path.join(baseline,f.path);await fs.mkdir(path.dirname(p),{recursive:true});await fs.writeFile(p,b,{flag:'wx'});}
await fs.symlink(await fs.realpath(path.join(root,'node_modules')),path.join(baseline,'node_modules'),'junction');
async function run(cwd,names,label){
 const command=[process.execPath,path.join(root,'node_modules/eslint/bin/eslint.js'),'--format','json',...names],startedAt=new Date().toISOString(),result=names.length?spawnSync(command[0],command.slice(1),{cwd,windowsHide:true,encoding:'utf8',maxBuffer:32*1024*1024}):{status:0,stdout:'[]',stderr:''};
 const logs={};for(const[name,text]of[['stdout.log',result.stdout??''],['stderr.log',result.stderr??'']]){const b=Buffer.from(text),p=path.join(directory,label+'-'+name);await fs.writeFile(p,b,{flag:'wx'});logs[name]={path:p,bytes:b.length,sha256:sha256(b)};}
 await fs.writeFile(path.join(directory,label+'-command.json'),JSON.stringify({command,cwd,startedAt,finishedAt:new Date().toISOString(),exitCode:result.status,logs},null,2)+'\n',{flag:'wx'});assert.ok([0,1].includes(result.status));return JSON.parse(result.stdout);
}
function diagnostics(results,base){const map=new Map();for(const file of results)for(const m of file.messages){const key=[path.relative(base,file.filePath).split(path.sep).join('/'),m.ruleId,m.severity,m.messageId??'',m.message.split('\n\n')[0]].join('\0');map.set(key,(map.get(key)??0)+1);}return map;}
const before=await run(baseline,oldFiles,'baseline'),after=await run(root,files,'current'),previous=diagnostics(before,baseline),current=diagnostics(after,root),introduced=[...current].filter(([k,n])=>n>(previous.get(k)??0)).map(([diagnostic,count])=>({diagnostic,count:count-(previous.get(diagnostic)??0)}));
const result={status:introduced.length?'FAIL':'PASS',completed:introduced.length===0,source:{files:source.sourceFiles,treeSha256:source.sourceTreeSha256},files,baselineFiles:oldFiles,baselineMessages:before.reduce((n,f)=>n+f.messages.length,0),currentMessages:after.reduce((n,f)=>n+f.messages.length,0),introduced,sourceStable:(await inventory(root)).sourceTreeSha256===source.sourceTreeSha256,directory};await fs.writeFile(path.join(directory,'summary.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(result));if(!result.completed)process.exitCode=1;
