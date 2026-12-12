// Every command runs locally, records its real exit status, and reserves new evidence.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { exclusionReason } from './package-local-project.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
async function archiveSources(directory, subdirectory = '') {
 const names = [];
 for (const entry of await fs.readdir(path.join(directory, subdirectory), { withFileTypes: true })) {
  const name = subdirectory ? subdirectory + '/' + entry.name : entry.name;
  if (exclusionReason(name)) continue;
  if (entry.isDirectory()) names.push(...await archiveSources(directory, name));
  else if (entry.isFile()) names.push(name);
  else throw new Error('Unsupported source archive entry: ' + name);
 }
 return names;
}

export async function inventory(directory=root, { sourceArchive = false } = {}) {
 let frozen;
 // A staged build is an explicit, manifest-bound source copy inside work/.
 // Do not accidentally ask the enclosing checkout's Git for that copy's files.
 const frozenPath=process.env.QALA_FROZEN_SOURCE_MANIFEST||path.join(directory,'SNAPSHOT_MANIFEST.json');
 try{const marker=JSON.parse(await fs.readFile(frozenPath,'utf8'));if(!['qala-v027-build-snapshot-v1','qala-v028-build-snapshot-v1','qala-v029-build-snapshot-v1'].includes(marker.format)||path.resolve(marker.root)!==path.resolve(directory)||!Array.isArray(marker.files))throw Error('Invalid staged source inventory');frozen=marker.files;}catch(error){if(error.code!=='ENOENT')throw error;}
 const names = frozen ? frozen.map(file => file.path)
  : sourceArchive ? await archiveSources(directory)
  : execFileSync('git', ['-C', directory, 'ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { encoding: 'utf8', windowsHide: true }).split('\0').filter(Boolean);
 const sourceNames = [...new Set(names)].filter(name => !exclusionReason(name)).sort((a,b) => a.localeCompare(b));
 const digest=createHash('sha256'),files=[];
 for(const name of sourceNames){const bytes=await fs.readFile(path.join(directory,name)),sha256=createHash('sha256').update(bytes).digest('hex');files.push({path:name,bytes:bytes.length,sha256});digest.update(name+'\0'+sha256+'\0'+bytes.length+'\n');}
 return {sourceFiles:files.length,sourceTreeSha256:digest.digest('hex'),files};
}
async function main(){
 const npm=path.join(path.dirname(process.execPath),'node_modules/npm/bin/npm-cli.js');
 const label=process.argv[2],extra=process.argv.slice(3),commands={tests:[npm,'test'],types:[npm,'run','typecheck'],build:[npm,'run','build'],lint:['tests/operations-release-lint.mjs'],http:['tests/operations-worker-smoke.mjs',...extra],load:['tests/operations-load.mjs',...extra],upgrade:['tests/operations-upgrade-smoke.mjs',...extra],city:['tests/operations-city-regression.mjs',...extra],calendar:['tests/calendar-worker-smoke.mjs',...extra],boundary:['tests/review1-calendar-worker-boundaries.mjs',...extra],transport:['tests/review2-client-independent-probe.mjs',...extra]};
 if(!Object.hasOwn(commands,label))throw Error('Unknown verification command');
 const directory=path.join(root,'outputs/v024-verification');await fs.mkdir(directory,{recursive:true});
 const stamp=new Date().toISOString().replace(/[:.]/g,'-'),prefix=path.join(directory,label+'-'+stamp),startedAt=new Date().toISOString(),sourceBefore=await inventory();
 const child=spawn(process.execPath,commands[label],{cwd:root,windowsHide:true,env:{...process.env,PATH:path.dirname(process.execPath)+path.delimiter+process.env.PATH,CI:'true',WRANGLER_SEND_METRICS:'false',CLOUDFLARE_CF_FETCH_ENABLED:'false',...(label==='transport'?{QALA_CLIENT_REVIEW_OUTPUT:path.join(directory,'transport-'+stamp)}:{})},stdio:['ignore','pipe','pipe']});
 const chunks=[];for(const stream of [child.stdout,child.stderr])stream.on('data',b=>chunks.push(b));
 const exitCode=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);}),bytes=Buffer.concat(chunks);await fs.writeFile(prefix+'.log',bytes,{flag:'wx'});
 const sourceAfter=await inventory(),{files:beforeFiles,...before}=sourceBefore,{files:afterFiles,...after}=sourceAfter;void beforeFiles;void afterFiles;
 const result={label,command:[process.execPath,...commands[label]],cwd:root,startedAt,finishedAt:new Date().toISOString(),exitCode,log:prefix+'.log',bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),sourceBefore:before,sourceAfter:after,sourceStable:before.sourceTreeSha256===after.sourceTreeSha256};
 await fs.writeFile(prefix+'.json',JSON.stringify(result,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(result));console.log(bytes.toString('utf8').split(/\r?\n/).slice(-24).join('\n'));process.exitCode=Number.isInteger(exitCode)?exitCode:1;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();
