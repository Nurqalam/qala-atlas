import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { decodeZip,sha256 } from '../scripts/package-local-project.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),baseline=await fs.readFile(path.resolve(root,'../handoff-v023/QALA-Atlas-0.23.0-source.zip'));
assert.equal(sha256(baseline),'3db1b35f6c984868ef4c6fac462a937c6ca76118e2fe1ffb52fa654c217754a2');
const old=decodeZip(baseline),eslint=new ESLint({cwd:root}),files=[];
const names=[...new Set(execFileSync('git',['ls-files','--cached','--others','--exclude-standard','-z'],{cwd:root,encoding:'utf8',windowsHide:true}).split('\0').filter(Boolean))].filter(n=>/\.(?:[cm]?js|tsx?)$/.test(n));
const diagnostic=r=>r.messages.map(({ruleId,severity,message})=>({ruleId,severity,message:message.split(/\n\n(?=[A-Za-z]:[\\/])/u)[0]}));
for(const name of names){const bytes=await fs.readFile(path.join(root,name)),prior=old.get('QALA_Atlas/'+name)||old.get(name);if(prior?.equals(bytes))continue;
  const current=(await eslint.lintText(bytes.toString('utf8'),{filePath:name}))[0],previous=prior?(await eslint.lintText(prior.toString('utf8'),{filePath:name}))[0]:{messages:[]};
  const available=new Map();for(const d of diagnostic(previous)){const key=JSON.stringify(d);available.set(key,(available.get(key)||0)+1);}
  const introduced=diagnostic(current).filter(d=>{const key=JSON.stringify(d),count=available.get(key)||0;if(count){available.set(key,count-1);return false;}return true;});
  files.push({path:name,sha256:sha256(bytes),baseline:diagnostic(previous),current:diagnostic(current),introduced});
}
const totals={files:files.length,introduced:files.reduce((s,f)=>s+f.introduced.length,0),baseline:files.reduce((s,f)=>s+f.baseline.length,0),current:files.reduce((s,f)=>s+f.current.length,0)};
const directory=path.join(root,'outputs/v023-review1-verification');await fs.mkdir(directory,{recursive:true});const output=path.join(directory,'lint-detail-'+Date.now()+'.json');await fs.writeFile(output,JSON.stringify({baselineSha256:sha256(baseline),totals,files},null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({output,totals}));for(const f of files)if(f.introduced.length)console.log(f.path,JSON.stringify(f.introduced));assert.equal(totals.introduced,0,'Fix introduced diagnostics without changing established lint rules.');
