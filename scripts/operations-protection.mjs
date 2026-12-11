// Read-only verification of all explicitly protected sources and prior artifacts.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
const root=fileURLToPath(new URL('../',import.meta.url)),handoff=path.resolve(root,'../handoff-v024');
const sha=b=>createHash('sha256').update(b).digest('hex');
const protectedSet=JSON.parse(await fs.readFile(path.join(handoff,'PROTECTED_BASELINES.json'),'utf8'));
const checks=[];
for(const r of protectedSet.roots){
 const files=[];for(const f of r.files){const b=await fs.readFile(path.join(r.path,f.path));if(b.length!==f.bytes||sha(b)!==f.sha256)throw Error('Protected source changed: '+r.label+'/'+f.path);files.push(f);}
 const names=[...new Set(execFileSync('git',['-C',r.path,'ls-files','--cached','--others','--exclude-standard','-z'],{encoding:'utf8',windowsHide:true}).split('\0').filter(Boolean))];
 if(names.length!==r.files.length||names.some(n=>!files.some(f=>f.path===n)))throw Error('Protected inventory changed: '+r.label);
 const head=execFileSync('git',['-C',r.path,'rev-parse','HEAD'],{encoding:'utf8',windowsHide:true}).trim();if(head!==r.head)throw Error('Protected HEAD changed');
 const tree=sha(Buffer.from(files.sort((a,b)=>a.path.localeCompare(b.path)).map(f=>f.path+'\0'+f.sha256+'\0'+f.bytes+'\n').join('')));if(tree!==r.sourceTreeSha256)throw Error('Protected tree changed');
 const status=execFileSync('git',['-C',r.path,'status','--porcelain'],{encoding:'utf8',windowsHide:true});if(r.label==='main-v019'&&status.trim())throw Error('Main no longer clean');
 const version=JSON.parse(await fs.readFile(path.join(r.path,'package.json'),'utf8')).version;if(r.label==='main-v019'&&version!=='0.19.0')throw Error('Main version changed');
 checks.push({label:r.label,files:files.length,treeSha256:tree,head,version,mainClean:r.label==='main-v019'?!status.trim():undefined});
}
for(const f of protectedSet.artifacts){const b=await fs.readFile(f.path);if(b.length!==f.bytes||sha(b)!==f.sha256)throw Error('Protected artifact changed: '+f.path);}
const result={at:new Date().toISOString(),checks,artifacts:protectedSet.artifacts.length,status:'PASS'};
const target=process.argv[2];if(!target||!path.resolve(target).startsWith(path.join(root,'outputs')+path.sep))throw Error('New outputs path required');
await fs.writeFile(target,JSON.stringify(result,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(result));
