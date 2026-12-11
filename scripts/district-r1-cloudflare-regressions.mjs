// Re-run the six accepted application suites against one newly staged Worker.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {runEvidence} from './district-r1-evidence.mjs';
import {inventory} from './operations-verify.mjs';
const root=path.resolve(fileURLToPath(new URL('../',import.meta.url))),handoff=path.resolve(root,'../handoff-v028');
const json=async p=>JSON.parse((await fs.readFile(p,'utf8')).replace(/^\uFEFF/u,''));
const requested=process.argv[2]||'all',labels=['request','mandate','chairman','multi','documents','archive','calendar'];assert.ok(requested==='all'||requested.split(',').every(v=>labels.includes(v)));if(requested!=='all')assert.equal(new Set(requested.split(',')).size,requested.split(',').length);
const build=await json(path.join(root,'outputs/latest-build-cloudflare.json'));assert.equal(build.exitCode,0);assert.equal(build.profile,'cloudflare');assert.equal(build.rootDistUntouched,true);
const stage=path.resolve(build.stage);assert.ok(stage.startsWith(path.join(root,'work')+path.sep));
const sourceBefore=await inventory(root);assert.equal(sourceBefore.sourceTreeSha256,build.source.treeSha256,'Rebuild Cloudflare after changing authored source');
const stamp=Date.now().toString(36),directory=path.join(root,'outputs/v028-r1-cf-'+stamp);await fs.mkdir(directory,{recursive:true});await fs.mkdir(path.join(stage,'outputs'),{recursive:true});
const selected=requested==='all'?labels:requested.split(','),receipts=[];
for(const label of selected) {
 let args,summary,proofs=[];const token=label+'-'+stamp;
 if(['request','mandate','chairman','multi','calendar'].includes(label)) {
  const wrapper={request:'request-worker-smoke.mjs',mandate:'mandate-worker-smoke.mjs',chairman:'chairman-worker-smoke.mjs',multi:'multi-organization-worker-smoke.mjs',calendar:'calendar-worker-smoke.mjs'}[label];
  const parent=['request','chairman'].includes(label)?directory:path.join(stage,'outputs'),prefix=path.join(parent,token);
  args=['--experimental-strip-types',path.join(stage,'tests',wrapper),'--state',path.join(parent,token+'-state'),'--output-prefix',prefix];summary=prefix+'-summary.json';proofs=['summary','checkpoint','run','verify-restart'].map(s=>prefix+'-'+s+'.json');
 }else if(label==='documents') {
  const target=path.join(stage,'outputs','v026-d'+stamp.slice(-2));args=['--experimental-strip-types',path.join(stage,'tests/documents-worker-smoke.mjs'),target];summary=path.join(target,'summary.json');
 }else {
  const target=path.join(stage,'outputs','v026-a'+stamp.slice(-2));args=['--experimental-strip-types',path.join(stage,'tests/documents-archive-smoke.mjs'),'run',target];summary=path.join(target,'summary.json');
 }
 const receipt=await runEvidence({label:'cf-'+label,profile:'hosted-cloudflare-regression',args,cwd:stage,env:{QALA_V026_REGRESSION_INPUTS:path.resolve(root,'../handoff-v026/inputs'),QALA_TEST_OUTPUT_PREFIX:'archive-r1-unit'},outputRoot:path.join(handoff,'codex-result-r1/evidence/commands')});
 let report=null;try{report=await json(summary);}catch(error){if(error.code!=='ENOENT')throw error;}
 let groups=null;if(report){if(Array.isArray(report.phases))groups={passed:report.phases.reduce((n,p)=>n+p.passed,0),failed:report.phases.reduce((n,p)=>n+p.failed,0)};else if(Array.isArray(report.checks))groups={passed:report.checks.filter(c=>c.result==='PASS').length,failed:report.checks.filter(c=>c.result==='FAIL').length};else if(Number.isInteger(report.passed))groups={passed:report.passed,failed:report.failed};}
 let httpRequests=Number.isInteger(report?.httpRequests)?report.httpRequests:Number.isInteger(report?.httpRequestCount)?report.httpRequestCount:null;
 if(httpRequests===null&&['request','mandate','chairman'].includes(label)){let count=0,known=true;for(const p of proofs.filter(p=>/-run\.json$|-verify-restart\.json$/u.test(p))){try{const r=await json(p);if(Number.isInteger(r.httpRequests))count+=r.httpRequests;else known=false;}catch(error){if(error.code!=='ENOENT')throw error;known=false;}}if(known)httpRequests=count;}
 const result={label,receipt:receipt.receipt,exitCode:receipt.exitCode,profile:'hosted-cloudflare-regression',source:build.source,artifact:build.artifact,summary,proofs,groups,httpRequests,restartVerified:report?.restart?.newRuntimeInstance===true||report?.restartVerified===true,completed:receipt.exitCode===0&&(report?.completed===true||report?.status==='PASS')&&groups?.failed===0};
 await fs.writeFile(path.join(directory,label+'.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});receipts.push(result);console.log(JSON.stringify({label,completed:result.completed,groups,httpRequests,restartVerified:result.restartVerified,receipt:receipt.receipt,summary}));if(!result.completed){process.exitCode=1;break;}
}
const sourceAfter=await inventory(root),result={format:'qala-v028-r1-cloudflare-regressions-v1',completed:receipts.length===selected.length&&receipts.every(r=>r.completed)&&sourceAfter.sourceTreeSha256===sourceBefore.sourceTreeSha256,source:build.source,sourceStable:sourceAfter.sourceTreeSha256===sourceBefore.sourceTreeSha256,buildReceipt:build.receipt,stage,receipts};await fs.writeFile(path.join(directory,'summary.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({completed:result.completed,summary:path.join(directory,'summary.json')}));if(!result.completed)process.exitCode=1;
