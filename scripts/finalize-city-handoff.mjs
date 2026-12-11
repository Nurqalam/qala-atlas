// Run after package-city-release and all final local checks. Copies evidence,
// never databases, runtime caches, user originals, sessions or dependencies.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from './package-local-project.mjs';
import { fingerprint } from '../tests/city-test-runtime.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),handoff=path.resolve(root,'../handoff-v023'),outputs=path.join(root,'outputs'),evidence=path.join(handoff,'evidence');
const json=async p=>JSON.parse((await fs.readFile(p,'utf8')).replace(/^\uFEFF/,''));
const manifest=await json(path.join(handoff,'source-manifest.json')),zip=await json(path.join(evidence,'zip-verification.json'));
const artifact=await fingerprint(root);
const excluded=new Set(['state','old','node_modules','dist','.sites-runtime','.wrangler','legacy-suite-output']);
const copied=[];
async function copy(folder,relative=''){
  for(const entry of await fs.readdir(folder,{withFileTypes:true})){
    if(entry.isSymbolicLink())continue;const name=path.join(folder,entry.name),rel=path.join(relative,entry.name);
    if(entry.isDirectory()){if(!excluded.has(entry.name))await copy(name,rel);continue;}
    if(!entry.isFile()||!/[.](?:log|json|jsonl|mjs|csv)$/i.test(entry.name))continue;
    const destination=path.join(evidence,'runs',rel);await fs.mkdir(path.dirname(destination),{recursive:true});const bytes=await fs.readFile(name);await fs.writeFile(destination,bytes);copied.push({path:path.relative(evidence,destination).split(path.sep).join('/'),bytes:bytes.length,sha256:sha256(bytes)});
  }
}
for(const entry of await fs.readdir(outputs,{withFileTypes:true})){
  if(!entry.name.startsWith('v023-'))continue;
  if(entry.name==='v023-legacy-suite-output')continue;
  if(entry.isDirectory())await copy(path.join(outputs,entry.name),entry.name);
  else if(entry.isFile()&&/[.](?:log|json|mjs|csv)$/i.test(entry.name)){const b=await fs.readFile(path.join(outputs,entry.name)),rel=path.join('runs',entry.name);await fs.mkdir(path.join(evidence,'runs'),{recursive:true});await fs.writeFile(path.join(evidence,rel),b);copied.push({path:rel.split(path.sep).join('/'),bytes:b.length,sha256:sha256(b)});}
}
const receipts=[];for(const name of await fs.readdir(path.join(outputs,'v023-verification')))if(/^(tests|types|build|lint|transport|calendar|boundary)-.*\.json$/.test(name)&&!name.startsWith('lint-detail'))receipts.push(await json(path.join(outputs,'v023-verification',name)));
const final={};for(const label of ['tests','types','build','lint','transport']){const matching=receipts.filter(r=>r.label===label&&r.exitCode===0&&r.sourceAfter?.sourceTreeSha256===manifest.sourceTreeSha256&&r.sourceStable).sort((a,b)=>a.finishedAt.localeCompare(b.finishedAt));assert.ok(matching.length,'Final-source check missing: '+label);final[label]=matching.at(-1);}
const successful=async pattern=>{const found=[];for(const entry of await fs.readdir(outputs,{withFileTypes:true}))if(entry.isDirectory()&&pattern.test(entry.name)){try{const value=await json(path.join(outputs,entry.name,'summary.json'));if(value.completed)found.push({path:path.join(outputs,entry.name,'summary.json'),value});}catch{}}return found.sort((a,b)=>a.value.finishedAt.localeCompare(b.value.finishedAt)).at(-1);};
const http=await successful(/^v023-city-http-/),load=await successful(/^v023-city-load-/);assert.ok(http&&load,'Need successful real HTTP and load summaries');
assert.equal(http.value.artifacts.artifact.serverTreeSha256,artifact.serverTreeSha256,'HTTP must exercise final compiled bytes');
assert.deepEqual(load.value.runs.map(r=>r.count),[1000,10000]);
for(const run of load.value.runs){assert.equal(run.artifact.serverTreeSha256,artifact.serverTreeSha256,'Load must exercise final compiled bytes');assert.equal(run.scenarios.length,4);for(const scenario of run.scenarios)assert.ok(scenario.measurements.length>=20,'Need at least twenty real HTTP samples');}
const calendars=[];for(const name of await fs.readdir(outputs))if(/^v023-calendar.*-summary\.json$/.test(name)){const value=await json(path.join(outputs,name));if(value.completed&&value.artifact?.serverTreeSha256===artifact.serverTreeSha256)calendars.push({path:path.join(outputs,name),value});}
assert.ok(calendars.length,'Final artifact legacy HTTP regression missing');
const boundaries=[];for(const name of await fs.readdir(outputs))if(/^v023-boundary.*-summary\.json$/.test(name)){const value=await json(path.join(outputs,name));if(value.completed&&value.artifact?.serverTreeSha256===artifact.serverTreeSha256)boundaries.push({path:path.join(outputs,name),value});}
assert.ok(boundaries.length,'Final artifact boundary regression missing');
const upgrades=[];for(const entry of await fs.readdir(outputs,{withFileTypes:true}))if(entry.isDirectory()&&/^v023-upgrade-/.test(entry.name)){try{const value=await json(path.join(outputs,entry.name,'run-summary.json'));if(value.failed===0&&value.artifacts?.at(-1)?.entrySha256===artifact.entrySha256)upgrades.push({path:path.join(outputs,entry.name,'run-summary.json'),value});}catch{}}
assert.ok(upgrades.length,'Final artifact real upgrade missing');
const testLog=await fs.readFile(final.tests.log,'utf8'),counts=Object.fromEntries(['tests','pass','fail','cancelled','skipped'].map(key=>[key,Number(testLog.match(new RegExp('(?:ℹ |# )?'+key+' (\\d+)(?:\\r?\\n|$)'))?.[1])]));assert.equal(counts.fail,0);
const summary={format:'qala-city-local-handoff-v1',version:'0.23.0',completedAt:new Date().toISOString(),status:'Проверено Codex локально; внешняя независимая приёмка не выполнялась',workspace:root,branch:'codex/city-v023',baseHead:manifest.baseHead,
  acceptedBaseline:{version:'0.22.0 REVIEW2',files:815,sourceTreeSha256:manifest.acceptedSourceTreeSha256,zipSha256:'e8638c457ab5b33a58cad0609e1c64a6f471a161489731794dc161e7bb368c40'},
  source:{sourceTreeSha256:manifest.sourceTreeSha256,files:manifest.sourceFiles,manifest:path.join(handoff,'source-manifest.json'),archive:path.join(handoff,'QALA-Atlas-0.23.0-source.zip'),archiveBytes:zip.zipBytes,archiveSha256:zip.zipSha256},
  artifact,checks:{counts,finalSourceCommands:final,allCommandAttempts:receipts,http:{...http.value,path:http.path},calendar:calendars.at(-1),boundary:boundaries.at(-1),upgrade:upgrades.at(-1),load:{...load.value,path:load.path},zipVerified:zip.passed,protectedVerified:true},
  paths:{handoff,evidence,guide:path.join(root,'docs/CITY_OPERATIONS.md'),handoffGuide:path.join(root,'docs/HANDOFF-v0.23.md'),changes:path.join(handoff,'changed-files.json')},
  limits:{page:100,mapPoints:200,graphObjects:25000,graphRelations:50000,graphModuleRecords:50000,graphPayloadBytes:64000000,cityResponseBytes:4000000,workspaceMutationResponseBytes:16000000,incidentStorageBytes:900000,incidentAffectedAdditional:50,incidentDocuments:24,incidentHistory:100,incidentWorks:100,incidentCount:10000,commands:100000,graphTraversalDepth:4,graphTraversalNodes:200,graphTraversalEdges:500,noticeDisplay:200,exportRecords:10000,serverStillLoads:'Bounded operational graph for new reads; full WorkspaceState for writes and older screens; measured synthetic objects 1000/10000',memory:'Only available Node harness RSS/heap measured; native workerd process memory unavailable'},
  notPerformed:['Браузерная и нативная визуальная приёмка: Browser HOLD','Живой пилот и hosted sign-in реальных людей','Установка или обновление главного экземпляра 0.19','Публикация, merge, push, deploy и внешняя доставка','Обновление production/Sites, реальных D1/R2 или пользовательских аккаунтов'],
  evidence:{copiedFiles:copied.length,inventory:path.join(evidence,'evidence-manifest.json'),rawMeasurements:'See load summary/raw runs; warmup separated; at least 20 measured HTTP requests for each of four scenarios on 1000/10000 fixtures; bounded concurrent reads and CAS writes.'}};
await fs.writeFile(path.join(evidence,'evidence-manifest.json'),JSON.stringify({files:copied},null,2)+'\n');
await fs.writeFile(path.join(handoff,'summary.json'),JSON.stringify(summary,null,2)+'\n');
const result=`QALA Atlas 0.23.0 готов к независимому ревью. Проверено Codex локально.\n\nМожно выбирать доступные объекты на прежней карте, просматривать связи и их периоды, регистрировать инциденты, явно формировать настоящие задания, сдавать/возвращать/принимать отчёт и отдельно завершать либо повторно открывать случай. Доступ всех затронутых объектов проверяется одним представительством.\n\nПроверки: ${counts.pass}/${counts.tests} тестов; TypeScript, production build и целевой lint без новых диагностик. Новый HTTP-процесс, реальные перезапуски, upgrade REVIEW2 → 0.23 и измерения 1000/10000 синтетических объектов завершены; точные команды и сырые результаты — summary.json/evidence.\n\nФинальный source-tree SHA-256: ${manifest.sourceTreeSha256}\nZIP SHA-256: ${zip.zipSha256}\n\nПрежние 815 исходных путей и защищённые предшественники сохранены. Новые чтения ограничены графом 25000 объектов/50000 записей/64 МБ; мутации и прежние экраны загружают полное пространство. Память native workerd не измерена. Browser HOLD, визуальная приёмка и живой пилот остаются открытыми. Главный экземпляр 0.19 не обновлён; публикации и внешней доставки не было.\n\nПолный архив: ${summary.source.archive}\nМанифест: ${summary.source.manifest}\nEvidence: ${evidence}\nРуководство: ${summary.paths.guide}\n`;
await fs.writeFile(path.join(handoff,'CODEX_RESULT.md'),result);
const sums=[];for(const name of ['QALA-Atlas-0.23.0-source.zip','source-manifest.json','changed-files.json','CHANGED_FILES.txt','summary.json','CODEX_RESULT.md','evidence/baseline-check.json','evidence/development-attempts.md','evidence/requirements-checklist.json','evidence/zip-verification.json','evidence/protected-final.json','evidence/evidence-manifest.json'])sums.push(sha256(await fs.readFile(path.join(handoff,name)))+'  '+name);await fs.writeFile(path.join(handoff,'SHA256SUMS'),sums.join('\n')+'\n');
console.log(JSON.stringify({completed:true,sourceTreeSha256:manifest.sourceTreeSha256,sourceFiles:manifest.sourceFiles,counts,archiveSha256:zip.zipSha256,evidenceFiles:copied.length,summary:path.join(handoff,'summary.json')}));
