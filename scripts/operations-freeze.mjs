import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inventory } from './operations-verify.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),target=process.argv[2];
if(!target||!path.resolve(target).startsWith(path.join(root,'outputs')+path.sep))throw Error('Use a new outputs path.');
const source=await inventory();await fs.writeFile(target,JSON.stringify({at:new Date().toISOString(),...source},null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({files:source.sourceFiles,treeSha256:source.sourceTreeSha256,target}));
