// Compare changed executable files against the exact rejected candidate, never HEAD.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { decodeZip, sha256 } from '../scripts/package-local-project.mjs';
import { inventory } from '../scripts/operations-verify.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),handoff=path.resolve(root,'../handoff-v025/review1/inputs'),stamp=new Date().toISOString().replace(/[:.]/g,'-'),directory=path.join(root,'outputs/archive-review1-lint-'+stamp),baseline=path.join(directory,'baseline');
await fs.mkdir(directory);await fs.mkdir(baseline);
const manifest=JSON.parse(await fs.readFile(path.join(handoff,'BASELINE-v025-source-manifest.json'),'utf8')),zip=await fs.readFile(path.join(handoff,'BASELINE-v025-QALA-Atlas-0.25.0-source.zip'));
assert.equal(sha256(zip),'5f93267d33117301ba1eec4df5fe56af1dcb7dd048f94286b0e982fad076959a');
const entries=decodeZip(zip),old=new Map(manifest.files.map(f=>[f.path,f]));
for(const f of manifest.files){const bytes=entries.get('QALA_Atlas/'+f.path)||entries.get(f.path);assert.equal(sha256(bytes),f.sha256);const name=path.join(baseline,f.path);await fs.mkdir(path.dirname(name),{recursive:true});await fs.writeFile(name,bytes,{flag:'wx'});}
await fs.symlink(path.join(root,'node_modules'),path.join(baseline,'node_modules'),process.platform==='win32'?'junction':'dir');
const current=await inventory(),files=current.files.filter(f=>/\.(?:tsx?|mjs|cjs|js)$/u.test(f.path)&&old.get(f.path)?.sha256!==f.sha256).map(f=>f.path),previous=files.filter(f=>old.has(f));
function lint(cwd,names,label){
 if(!names.length)return {exitCode:0,results:[]};
 const child=spawnSync(process.execPath,[path.join(root,'node_modules/eslint/bin/eslint.js'),'--format','json',...names],{cwd,encoding:'utf8',windowsHide:true,maxBuffer:32*1024*1024});
 if(child.error||![0,1].includes(child.status))throw Error(child.error?.message||child.stderr||'ESLint failed');
 return {exitCode:child.status,results:JSON.parse(child.stdout),stderr:child.stderr,label};
}
const before=lint(baseline,previous,'baseline'),after=lint(root,files,'current');
await fs.writeFile(path.join(directory,'baseline-eslint.json'),JSON.stringify(before,null,2)+'\n',{flag:'wx'});await fs.writeFile(path.join(directory,'current-eslint.json'),JSON.stringify(after,null,2)+'\n',{flag:'wx'});
// React diagnostics embed absolute paths and source frames. Compare the stable
// diagnostic and its per-file count; moving a pre-existing line is not new debt.
const keys=result=>{const map=new Map();for(const f of result.results)for(const m of f.messages){const k=path.relative(result===before?baseline:root,f.filePath).split(path.sep).join('/')+'\0'+m.ruleId+'\0'+m.severity+'\0'+(m.messageId??'')+'\0'+m.message.split('\n\n')[0];map.set(k,(map.get(k)||0)+1);}return map;};
const oldKeys=keys(before),newKeys=keys(after),introduced=[...newKeys].filter(([k,n])=>n>(oldKeys.get(k)||0)).map(([diagnostic,count])=>({diagnostic,count:count-(oldKeys.get(diagnostic)||0)}));
const report={completed:true,files,baselineFiles:previous,baselineMessages:before.results.reduce((n,f)=>n+f.messages.length,0),currentMessages:after.results.reduce((n,f)=>n+f.messages.length,0),introduced,sourceTreeSha256:current.sourceTreeSha256,directory};
await fs.writeFile(path.join(directory,'summary.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(report));if(introduced.length)process.exitCode=1;
