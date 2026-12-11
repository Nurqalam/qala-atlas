import assert from 'node:assert/strict';
import {test} from 'node:test';
import {validateSyntheticProfileMetadata} from '../scripts/standalone-archive.mjs';

const createdAt='2026-12-08T00:00:00.000Z',workspaceId='ws_'+'c'.repeat(32);
function fixture() {
 const profile={ready:true,seedVersion:'caspian-v028.1',schemaVersion:1,productVersion:'0.28.0',createdAt,workspaceId,accounts:['admin','ksk','osi','representative','shop','lift','resident','unassigned','disabled','office'],coverageFile:'CASPIAN_COVERAGE.json'};
 const cases=Object.fromEntries(['H1','H2','H3','H4','SHOP','OFFICE'].flatMap(key=>[1,2].map(n=>['CS28-'+key+'-C0'+n,{recordIds:[]}])));
 const coverage={version:'0.28.0',createdAt,keyMap:{},cases,families:[],originals:[],secondary:{commands:[],checks:[]},structure:{},catalogReadback:{},counts:{},applicationHttp:0,finishedAt:createdAt};
 const tables={workspaces:[{id:workspaceId,created_at:createdAt}]};
 const files=()=>new Map([['CASPIAN_PROFILE.json',Buffer.from(JSON.stringify(profile))],['CASPIAN_COVERAGE.json',Buffer.from(JSON.stringify(coverage))]]);
 return {profile,coverage,tables,files};
}
test('optional teaching metadata is inert historical coverage tied to the actual archived workspace',()=>{
 const f=fixture();assert.equal(validateSyntheticProfileMetadata(f.files(),f.tables).profile.workspaceId,workspaceId);
 // Current user changes do not rewrite historical installation counts.
 assert.equal(validateSyntheticProfileMetadata(f.files(),{workspaces:[{id:workspaceId,created_at:createdAt,revision:999}]}).coverage.applicationHttp,0);
 f.profile.workspaceId='ws_'+'d'.repeat(32);assert.throws(()=>validateSyntheticProfileMetadata(f.files(),f.tables),/unrelated/u);
});
test('metadata cannot smuggle plaintext credentials or unknown paths and cannot omit one required member',()=>{
 const f=fixture(),files=f.files();files.set('../LOCAL_TEST_CREDENTIALS.json',Buffer.from('{}'));assert.throws(()=>validateSyntheticProfileMetadata(files,f.tables),/unknown/u);
 const missing=f.files();missing.delete('CASPIAN_COVERAGE.json');assert.throws(()=>validateSyntheticProfileMetadata(missing,f.tables),/Incomplete/u);
 Object.assign(f.coverage.structure,{password:'value-that-must-never-be-reported'});assert.throws(()=>validateSyntheticProfileMetadata(f.files(),f.tables),/Secret fields/u);
});
test('metadata rejects unsupported profile versions, duplicate JSON keys, invalid UTF-8 and oversized bytes',()=>{
 const f=fixture();f.profile.productVersion='9.99.0';assert.throws(()=>validateSyntheticProfileMetadata(f.files(),f.tables),/Unsupported/u);f.profile.productVersion='0.28.0';
 for(const bytes of [Buffer.from('{"ready":true,"ready":false}'),Buffer.from([0xff,0xfe]),Buffer.alloc(1_048_577,32)]){
  const files=f.files();files.set('CASPIAN_PROFILE.json',bytes);assert.throws(()=>validateSyntheticProfileMetadata(files,f.tables));
 }
});

test('0.29 metadata binds the training atlas and its historical upgrade boundary', () => {
 const f = fixture();
 f.profile.productVersion = '0.29.0';
 f.profile.seedVersion = 'caspian-v029.1';
 f.coverage.version = '0.29.0';
 assert.throws(() => validateSyntheticProfileMetadata(f.files(), f.tables), /Synthetic coverage/u);
 const atlas = { format: 'qala-caspian-atlas-v029', dataset: 'training', origin: 'archive-upgrade', baseRevision: 224, completedRevision: 302 };
 Object.assign(f.coverage, { atlas });
 assert.equal(validateSyntheticProfileMetadata(f.files(), f.tables).coverage.atlas.completedRevision, 302);
 atlas.completedRevision = 223;
 assert.throws(() => validateSyntheticProfileMetadata(f.files(), f.tables), /atlas coverage/u);
 atlas.completedRevision = 302;
 f.profile.seedVersion = 'caspian-v028.1';
 assert.throws(() => validateSyntheticProfileMetadata(f.files(), f.tables), /Unsupported/u);
});
