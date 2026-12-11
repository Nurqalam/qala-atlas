// Exact final-source copy keeps production archive separation guards intact.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {inventory} from './operations-verify.mjs';
import {runEvidence} from './district-r1-evidence.mjs';
import {sha256} from './package-local-project.mjs';
const root=path.resolve(fileURLToPath(new URL('../',import.meta.url)));
const read=async p=>JSON.parse(await fs.readFile(p,'utf8'));
const build=await read(path.join(root,'outputs/latest-build-node.json'));
const source=await inventory(root);assert.equal(build.source.treeSha256,source.sourceTreeSha256);
const directory=path.join(root,'outputs','r1n-'+Date.now().toString(36).slice(-5)),copy=path.join(directory,'t');
await fs.mkdir(copy,{recursive:true});
for(const f of source.files){const b=await fs.readFile(path.join(root,f.path));assert.equal(sha256(b),f.sha256);assert.equal(b.length,f.bytes);const p=path.join(copy,f.path);await fs.mkdir(path.dirname(p),{recursive:true});await fs.writeFile(p,b,{flag:'wx'});assert.equal(sha256(await fs.readFile(p)),f.sha256);}
await fs.symlink(await fs.realpath(path.join(root,'node_modules')),path.join(copy,'node_modules'),'junction');
await fs.mkdir(path.join(copy,'outputs'));await fs.writeFile(path.join(copy,'outputs/latest-build-node.json'),JSON.stringify(build));
const legacy=path.resolve(root,'../documents-v026/outputs/v026-ad04/new26.zip');
const suites=[
 ['auth',['tests/standalone-auth-http.mjs','--output',path.join(copy,'outputs/a'),'--dist',build.artifact.root],path.join(copy,'outputs/a/summary.json')],
 ['domain',['tests/standalone-http-smoke.mjs','--state',path.join(directory,'d')],path.join(directory,'d/proof/summary.json')],
 ['import',['tests/standalone-import-http.mjs','--directory',path.join(directory,'i'),'--legacy-archive',legacy,'--build-pointer',path.join(root,'outputs/latest-build-node.json')],path.join(directory,'i/summary.json')],
 ['archive',['tests/standalone-archive-smoke.mjs','--directory',path.join(directory,'r'),'--legacy-archive',legacy],path.join(directory,'r/summary.json')],
];
const results=[];
for(const [label,args,summary]of suites){const receipt=await runEvidence({label:'node-r1-'+label,profile:'standalone-node-regression',args:['--experimental-strip-types',...args],cwd:copy});let report=null;try{report=await read(summary);}catch(error){if(error.code!=='ENOENT')throw error;}
 const raw=report?.checks??report?.results??report?.groups??[],groups=Number.isInteger(report?.groups?.passed)?report.groups.passed:Number.isInteger(report?.passed)?report.passed:Array.isArray(raw)&&raw.length?raw.length:null,http=Array.isArray(report?.requests)?report.requests.length:report?.httpRequests??(label==='archive'?0:null);
 const result={label,receipt:receipt.receipt,exitCode:receipt.exitCode,summary,summarySha256:report?sha256(await fs.readFile(summary)):null,groups,http,status:receipt.exitCode===0?'PASS':'FAIL',cleanup:report?.cleanup??null};results.push(result);console.log(JSON.stringify(result));if(receipt.exitCode!==0)break;}
const stable=(await inventory(root)).sourceTreeSha256===source.sourceTreeSha256;
const result={format:'qala-r1-node-regressions-v1',status:results.length===suites.length&&results.every(r=>r.status==='PASS')&&stable?'PASS':'FAIL',source:build.source,artifact:build.artifact,harness:{path:copy,files:source.sourceFiles,treeSha256:source.sourceTreeSha256,allSourceBytesVerified:true},sourceStable:stable,suites:results};
const output=path.resolve(root,'../handoff-v028/codex-result-r1/evidence/node-regressions-'+path.basename(directory)+'.json');await fs.writeFile(output,JSON.stringify(result,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({status:result.status,output}));if(result.status!=='PASS')process.exitCode=1;
