import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateCaspianLocations } from '../scripts/caspian-profile.mjs';

const root=path.resolve(fileURLToPath(new URL('../',import.meta.url)));
const fresh=()=>fs.mkdtempSync(path.join(root,'outputs','profile-guard-'));

test('Caspian fixture destinations allow the retained profile or disjoint isolated outputs only',()=>{
  const base=fresh(),evidence=path.join(base,'evidence');
  const result=validateCaspianLocations({dataRoot:path.join(base,'data'),evidenceRoot:evidence});
  assert.equal(result.dataRoot,path.join(base,'data'));assert.equal(fs.existsSync(result.dataRoot),false);
  assert.ok(fs.statSync(evidence).isDirectory());
  assert.doesNotThrow(()=>validateCaspianLocations({dataRoot:path.join(root,'.selfhost-test-v028-caspian'),evidenceRoot:evidence}));
  for(const target of [path.join(root,'node_modules','arbitrary-new-profile'),path.join(root,'.git','new-profile'),path.join(root,'lib','new-profile'),root]){
    assert.throws(()=>validateCaspianLocations({dataRoot:target,evidenceRoot:evidence}),/retained root|isolated outputs/u);
    assert.equal(fs.existsSync(target)&&target!==root,false);
  }
  assert.throws(()=>validateCaspianLocations({dataRoot:path.join(base,'data'),evidenceRoot:path.join(root,'lib','evidence')}),/evidence must stay/u);
  assert.throws(()=>validateCaspianLocations({dataRoot:path.join(base,'data'),evidenceRoot:path.join(base,'data','evidence')}),/disjoint/u);
});

test('Caspian profile and evidence guards reject safe local junction fixtures before any redirected write',()=>{
  const base=fresh(),external=path.join(base,'external'),container=path.join(base,'inside');
  fs.mkdirSync(external);fs.mkdirSync(container);
  const profileLink=path.join(container,'profile-link'),evidenceLink=path.join(container,'evidence-link');
  fs.symlinkSync(external,profileLink,process.platform==='win32'?'junction':'dir');
  fs.symlinkSync(external,evidenceLink,process.platform==='win32'?'junction':'dir');
  assert.throws(()=>validateCaspianLocations({dataRoot:path.join(profileLink,'new-profile'),evidenceRoot:path.join(base,'proof')}),/Redirected storage/u);
  assert.throws(()=>validateCaspianLocations({dataRoot:path.join(container,'data'),evidenceRoot:path.join(evidenceLink,'new-evidence')}),/Redirected storage/u);
  assert.deepEqual(fs.readdirSync(external),[]);
  // Remove only the two links created here; the ordinary isolated fixture remains evidence.
  fs.unlinkSync(profileLink);fs.unlinkSync(evidenceLink);
});
