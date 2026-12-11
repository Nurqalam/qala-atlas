// Full source delivery for REVIEW2 QA. No product build, state export or old handoff writes.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { inventory } from './operations-verify.mjs';
import { createPackage, decodeZip, inspectCandidate, sha256, safeRelative } from './package-local-project.mjs';
import { verifyReview2Protection } from './review2-qa-protection.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const review=path.resolve(root,'../handoff-v025/review2'),delivery=path.join(review,'codex-result');
const json=async p=>JSON.parse((await fs.readFile(p,'utf8')).replace(/^\uFEFF/u,''));
const plan=await json(process.argv[2]);
const frozen=await json(plan.frozenSource),current=await inventory(root);
assert.deepEqual(current,frozen);
const baseline=await json(path.join(review,'inputs/BASELINE_REVIEW1_SOURCE_MANIFEST.json'));
const decision=await json(path.join(review,'inputs/ACCEPTED_DECISION.json'));
assert.equal(decision.status,'LOCAL_ACCEPTED_WITH_QA_NOTES');
const protection=await verifyReview2Protection();
const commands={};
for(const label of ['request','mandate','chairman','multi','tests','lint']){
  const receipt=await json(plan.receipts[label]);
  assert.equal(receipt.label,label);assert.equal(receipt.completed,true,label);assert.equal(receipt.exitCode,0,label);
  assert.equal(receipt.sourceStable,true,label);assert.equal(receipt.sourceCopyExact,true,label);
  for(const key of ['sourceBefore','sourceAfter','toolSource'])assert.equal(receipt[key].sourceTreeSha256,frozen.sourceTreeSha256,label);
  assert.equal(receipt.cleanup.count,0,label);assert.equal(receipt.newBuild,false,label);
  assert.equal(receipt.artifact.server.treeSha256,decision.deliveredWorker.treeSha256);
  assert.equal(receipt.artifact.entrySha256,decision.deliveredWorker.entrySha256);
  if(!['tests','lint'].includes(label)){assert.equal(receipt.restartVerified,true,label);assert.equal(receipt.groups.failed,0,label);}
  for(const child of receipt.children){
    assert.ok([0,1].includes(child.exitCode));
    for(const data of [child.stdout,child.stderr,{path:child.log,bytes:child.bytes,sha256:child.sha256}]){
      const bytes=await fs.readFile(data.path);assert.equal(bytes.length,data.bytes);assert.equal(sha256(bytes),data.sha256);
    }
  }
  commands[label]={...receipt,receipt:plan.receipts[label]};
}
assert.deepEqual(commands.tests.tests,{tests:1437,pass:1437,fail:0,cancelled:0,skipped:0,todo:0});
assert.equal(commands.request.groups.passed,24);assert.equal(commands.chairman.groups.passed,17);assert.equal(commands.mandate.groups.passed,35);assert.equal(commands.multi.groups.passed,24);
assert.equal(commands.lint.summary.introduced.length,0);
const old=new Map(baseline.files.map(f=>[f.path,f]));
const changed=current.files.filter(f=>old.get(f.path)?.sha256!==f.sha256).map(f=>({...f,change:old.has(f.path)?'modified':'added',previousSha256:old.get(f.path)?.sha256??null}));
assert.ok(baseline.files.every(f=>current.files.some(n=>n.path===f.path)));
const artifact=commands.mandate.artifact;
await fs.mkdir(delivery); // Refuses any prior result, including an incomplete delivery.
const evidence=path.join(delivery,'evidence');await fs.mkdir(evidence);
const copied=[],seen=new Set();
async function copyFile(source,name){
  if(seen.has(name))return;
  safeRelative(name);seen.add(name);
  const bytes=await fs.readFile(source),target=path.join(evidence,name);
  await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,bytes,{flag:'wx'});
  copied.push({path:name,bytes:bytes.length,sha256:sha256(bytes),source});
}
// Only explicit logs/proofs are collected. Never traverse tool/state/dependencies.
for(const e of await fs.readdir(path.join(root,'outputs'),{withFileTypes:true})){
  if(!e.isDirectory()||!e.name.startsWith('qa-r2-'))continue;
  const directory=path.join(root,'outputs',e.name);
  for(const f of await fs.readdir(directory,{withFileTypes:true}))if(f.isFile()&&/\.(?:json|log|md|txt|diff)$/u.test(f.name))await copyFile(path.join(directory,f.name),e.name+'/'+f.name);
  const proofs=path.join(directory,'tool/outputs');
  for(const f of await fs.readdir(proofs,{withFileTypes:true}).catch(error=>{if(error.code==='ENOENT')return [];throw error;})){
    if(f.isFile()&&/^(?:mandate|multi)-(?:summary|checkpoint|run|verify-restart)\.json$/u.test(f.name))await copyFile(path.join(proofs,f.name),e.name+'/proofs/'+f.name);
  }
}
const allDiffs=[];
const diffDirectory=path.join(root,'outputs','qa-r2-package-diffs-'+Date.now());
await fs.mkdir(diffDirectory);
const empty=path.join(diffDirectory,'empty.txt');await fs.writeFile(empty,'',{flag:'wx'});
for(const {path:name} of changed){
  const before=old.has(name)?path.resolve(root,'../archive-v025',name):empty,after=path.join(root,name);
  let output;
  try{output=execFileSync('git',['diff','--no-index','--no-ext-diff','--',before,after],{cwd:root,windowsHide:true,encoding:'utf8',env:{...process.env,GIT_OPTIONAL_LOCKS:'0'}});}
  catch(error){assert.equal(error.status,1);output=error.stdout;}
  const filename=name.replaceAll('/','__')+'.diff',bytes=Buffer.from(output);
  await fs.writeFile(path.join(evidence,filename),bytes,{flag:'wx'});
  allDiffs.push({sourcePath:name,path:filename,bytes:bytes.length,sha256:sha256(bytes),baselineSha256:old.get(name)?.sha256??null,currentSha256:current.files.find(f=>f.path===name).sha256});
}
const diffs=allDiffs.filter(f=>['tests/request-lifecycle-smoke.mjs','tests/mandate-lifecycle-smoke.mjs','tests/chairman-http-smoke.mjs'].includes(f.sourcePath));
await fs.writeFile(path.join(evidence,'preservation-package.json'),JSON.stringify(protection,null,2)+'\n',{flag:'wx'});
const zip=await createPackage({root,output:path.join(delivery,'QALA-Atlas-0.25.0-REVIEW2-QA-source.zip')});
const bytes=await fs.readFile(zip.output),inspected=inspectCandidate(bytes,zip.sha256,protection.head),entries=decodeZip(bytes);
const files=inspected.manifest.files.filter(f=>!['SOURCE_STATE.json','PROJECT_INVENTORY.md'].includes(f.path)).map(({path,bytes,sha256})=>({path,bytes,sha256}));
assert.deepEqual(files,current.files);assert.equal(entries.size,current.sourceFiles+4);
const extracted=path.join(root,'outputs','qa-r2-extracted-'+Date.now());await fs.mkdir(extracted);
for(const [name,value]of entries){assert.ok(name.startsWith('QALA_Atlas/'));const relative=name.slice(11);safeRelative(relative);const target=path.join(extracted,relative);await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,value,{flag:'wx'});}
for(const f of files){const value=await fs.readFile(path.join(extracted,f.path));assert.equal(value.length,f.bytes);assert.equal(sha256(value),f.sha256);assert.ok(value.equals(await fs.readFile(path.join(root,f.path))));}
const archive={completed:true,path:zip.output,bytes:bytes.length,sha256:sha256(bytes),entries:entries.size,pathsSafe:true,crcEveryEntry:true,allSourceBytesEqual:true,cleanExtraction:extracted};
const manifest={format:'qala-review2-qa-full-source-v1',version:'0.25.0',iteration:'REVIEW2 QA',sourceFiles:current.sourceFiles,sourceTreeSha256:current.sourceTreeSha256,sourceTreeAlgorithm:baseline.sourceTreeAlgorithm,baseHead:protection.head,baseline:{files:953,treeSha256:baseline.sourceTreeSha256,status:decision.status},deleted:[],files};
const tests={previous:1437,new:0,...commands.tests.tests};
for(const label of ['request','mandate','chairman'])assert.ok(Number.isInteger(commands[label].httpRequests)&&commands[label].httpRequests>0,label+' HTTP count');
const countedHttp=['request','mandate','chairman'].reduce((n,k)=>n+commands[k].httpRequests,0);
assert.ok(Number.isInteger(countedHttp)&&countedHttp>0);assert.equal(commands.multi.httpRequests,null);
const summary={format:'qala-review2-qa-local-candidate-v1',version:'0.25.0',iteration:'REVIEW2 QA',status:'локальный кандидат 0.25 REVIEW2 QA, ожидает независимой проверки по команде пользователя',at:new Date().toISOString(),workspace:root,branch:protection.branch,head:protection.head,acceptedBaseline:{files:953,treeSha256:baseline.sourceTreeSha256,status:decision.status},source:{files:current.sourceFiles,treeSha256:current.sourceTreeSha256,archive},artifact,artifactReused:true,newBuildPerformed:false,productRuntimeSourceUnchanged:true,migrationsUnchanged:true,dependenciesUnchanged:true,tests,commands,countedHttp,httpQualification:'Actual counters in request/mandate/chairman run+restart only; unchanged multi emits no total, excluded.',allFourSuiteGroups:100,protection,browserAccepted:false,hostedAuthAccepted:false,productionAccepted:false,externalReviewPending:true,syntheticOnly:true,scenarioDiffs:diffs,allChangedFileDiffs:allDiffs};
const reasonRows=[
  ['README.md','Текущий статус принятой REVIEW1 и ссылки REVIEW2 без удаления истории.'],
  ['docs/PROJECT_PROGRESS.md','Принятое решение REVIEW1 и узкий QA-этап, без новой продуктовой функции.'],
  ['docs/HANDOFF-v0.25.md','Новый отдельный комплект; reuse принятого Worker и границы.'],
  ['docs/REVIEW2_QA.md','Соответствие устаревших ожиданий действующему контракту и методика QA.'],
  ['docs/REVIEW2_MANDATE_COVERAGE.md','Полная карта tail, точные множества и restart.'],
  ['scripts/review2-qa-verify.mjs','Точная source-copy и raw receipts изолированных suites/npm/lint.'],
  ['scripts/review2-qa-protection.mjs','Read-only сравнение frozen source, inputs, dist и прежних версий.'],
  ['scripts/review2-qa-package.mjs','Полный новый source ZIP, diffs, hashes, extraction и evidence.']
];
const report=`# QALA Atlas 0.25.0 REVIEW2 QA — результат Codex\n\n**ЗАВЕРШЕНО: локальный кандидат 0.25 REVIEW2 QA, ожидает независимой проверки по команде пользователя.**\n\nРабочая папка: ${root}\nВетка ${protection.branch}; HEAD ${protection.head}. Версия0.25.0 неизменна. Принятая REVIEW1: LOCAL_ACCEPTED_WITH_QA_NOTES, 953 файла/tree ${baseline.sourceTreeSha256}. REVIEW2 является узким кандидатом закрытия QA-замечания.\n\n## Что изменено\n\nТолько три HTTP-сценария: membership ID берётся из accept, проверяются точные публичные email/org/scope и отсутствие principalId/createdBy. Chairman owner-only detail сравнивается по всей публичной части; private principalId/createdBy отдельно сверяются с synthetic identities, прежний403 сохранён. Mandate запрещает in-place перенос A (422 и unchanged revision/D1), создаёт отдельное B тому же principal, проверяет ambiguity409 и изоляцию всех API-путей. Создание B не отзывает A. Только явный revoke A разрешает owner return без checked; update не реактивирует A, новое приглашение сохраняет A.id/author/date и не меняет B.\n\nПолный mandate tail и настоящий новый Miniflare: два дома/оригиналы, assignment revoke/return/restore, historical redaction и export без переписывания D1, revoke другого участника, stale version409, owner self-review403, future/expired, финальная история. Точные9 mandate IDs,17 events,2 receipts и5 membership IDs сохранены; A/B, owner/restricted projections, exact D1 snapshot и три оригинала size/SHA совпали после restart. Карта в docs/REVIEW2_MANDATE_COVERAGE.md, таблица старых ожиданий в docs/REVIEW2_QA.md, полные сценарные diffs в evidence.\n\n## Реальные проверки\n\n| Gate | Результат | HTTP |\n| --- | --- | --- |\n${['request','mandate','chairman','multi'].map(k=>'| '+k+' | '+commands[k].groups.passed+'/'+commands[k].groups.passed+', restart; exit0 | '+(commands[k].httpRequests??'Не выводится неизменённым suite')+' |').join('\n')}\n| npm test | 1437/1437; прежние1437, новых0; fail/cancelled/skipped/todo0; exit0 | — |\n| targeted lint | ${commands.lint.summary.files.length} изменённых executable files; baseline/current ${commands.lint.summary.baselineMessages}/${commands.lint.summary.currentMessages}, introduced0; gate exit0 | — |\n\nВсего100 групп четырёх HTTP suites. ${countedHttp} фактически посчитанных HTTP в request/mandate/chairman; multi не прибавлен. Повторные и промежуточные попытки не суммируются; неуспешные receipts сохраняются. Все финальные suites привязаны к одному source tree ${current.sourceTreeSha256}. Каждый запуск имеет command/cwd/start/end/exit/stdout/stderr, точную source-copy, Worker pins, restart и cleanup0.\n\nProduct/runtime, migrations, package/lock, configuration и действующие helpers побайтно прежние. **Новая сборка не выполнялась:** физическая копия принятого Worker97/tree ${artifact.server.treeSha256}/entry ${artifact.entrySha256}; client306/tree ${artifact.client.treeSha256}. Read-only junction зависимостей и Node использовались без install/update.\n\nSource ZIP: ${archive.bytes} байт; SHA-256 ${archive.sha256}; ${archive.entries} безопасных записей, ${current.sourceFiles} исходных файлов. CRC/полнота/каждый source-байт проверены после чистой распаковки. Архив не содержит state/D1/R2/originals/auth/dependencies/runtime/dist/outputs.\n\n## Причины сопутствующих изменений\n\n| Файл вне трёх сценариев | Причина |\n| --- | --- |\n${reasonRows.map(r=>'| '+r[0]+' | '+r[1]+' |').join('\n')}\n\nВсе изменения перечислены в changed-files.json; baseline files не удалялись, прежние .test.ts и wrappers побайтно сохранены. Product API не менялся ради fixtures.\n\n## Сохранность и границы\n\nДо/после проверены семь принятых roots /5814 исходников,44 артефакта,2094 прежних handoff-файла,17 inputs и TASK/preparation, принятый dist411. Main остаётся clean0.19. Сырые доказательства и preservation — в evidence/index.json. Source ZIP и каждый copied evidence проверены SHA.\n\nBrowser HOLD соблюдён. Не было browser/hosted sign-in/production/реальных данных, commit/merge/push/deploy/публикации или изменения trust/auth/permissions/модели/настроек. Новая независимая проверка не запускалась. После готового результата собственные runtime завершены, работа остановлена до новой команды пользователя.\n`;
for(const [name,value]of [['source-manifest.json',manifest],['changed-files.json',changed],['summary.json',summary],['evidence/index.json',{format:'qala-review2-qa-evidence-v1',copiedFiles:copied.length,files:copied,scenarioDiffs:diffs,allChangedFileDiffs:allDiffs,finalReceipts:plan.receipts}],['evidence/zip-verification.json',archive]])await fs.writeFile(path.join(delivery,name),JSON.stringify(value,null,2)+'\n',{flag:'wx'});
await fs.writeFile(path.join(delivery,'CODEX_RESULT.md'),report,{flag:'wx'});
const sums=[];
async function allFiles(directory,prefix=''){for(const e of await fs.readdir(path.join(directory,prefix),{withFileTypes:true})){assert.equal(e.isSymbolicLink(),false);const name=prefix?prefix+'/'+e.name:e.name;if(e.isDirectory())await allFiles(directory,name);else if(e.isFile())sums.push(sha256(await fs.readFile(path.join(directory,name)))+'  '+name);}}
await allFiles(delivery);
await fs.writeFile(path.join(delivery,'SHA256SUMS.txt'),sums.sort().join('\n')+'\n',{flag:'wx'});
assert.deepEqual(await inventory(root),frozen);
console.log(JSON.stringify({status:'PASS',source:summary.source,tests,groups:100,countedHttp,delivery,copiedEvidence:copied.length}));
