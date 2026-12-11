// Preserve the original candidate delivery and independent inputs, in addition to prior releases.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const root=fileURLToPath(new URL('../',import.meta.url)),handoff=path.resolve(root,'../handoff-v024');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const pin=JSON.parse((await fs.readFile(path.join(root,'outputs/v024-review1-initial-20261203-01/input-protection.json'),'utf8')).replace(/^\uFEFF/,''));
let originalFiles=0,reviewInputFiles=0;
for(const [directory,files]of [[handoff,pin.originalHandoff],[path.join(handoff,'review1'),pin.reviewInputs]])for(const f of files){const b=await fs.readFile(path.join(directory,f.path));assert.equal(b.length,f.bytes,f.path);assert.equal(sha(b),f.sha256,f.path);if(directory===handoff)originalFiles++;else reviewInputFiles++;}
const target=process.argv[2];assert.ok(target&&path.resolve(target).startsWith(path.join(root,'outputs')+path.sep));
const report={status:'PASS',at:new Date().toISOString(),originalCandidateFiles:899,originalCandidateTreeSha256:pin.sourceTreeSha256,originalHandoffFilesVerified:originalFiles,reviewInputFilesVerified:reviewInputFiles,independentEvidenceFiles:pin.independentFiles,scope:'Every pre-existing handoff-v024 file except review1 subtree; every pre-existing review1 input file. Existing original evidence and independent inputs remain unchanged.'};
await fs.writeFile(target,JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(report));
