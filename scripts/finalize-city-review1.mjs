// Final REVIEW1 receipts and evidence. Original handoff is read only.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from './package-local-project.mjs';
import { fingerprint } from '../tests/city-test-runtime.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),handoff=path.resolve(root,'../handoff-v023/review1'),evidence=path.join(handoff,'evidence'),outputs=path.join(root,'outputs');
const json=async p=>JSON.parse((await fs.readFile(p,'utf8')).replace(/^\uFEFF/,''));
const manifest=await json(path.join(handoff,'source-manifest.json')),zip=await json(path.join(evidence,'zip-verification.json')),artifact=await fingerprint(root);
const receipts=[];
for(const name of await fs.readdir(path.join(outputs,'v023-review1-verification')))if(/^(tests|types|build|lint|transport|http|load|calendar|boundary|upgrade)-.*\.json$/.test(name))receipts.push(await json(path.join(outputs,'v023-review1-verification',name)));
const final={};for(const label of ['tests','types','build','lint','transport','http','load','calendar','boundary','upgrade']){
  const found=receipts.filter(r=>r.label===label&&r.exitCode===0&&r.sourceStable&&r.sourceAfter?.sourceTreeSha256===manifest.sourceTreeSha256).sort((a,b)=>a.finishedAt.localeCompare(b.finishedAt));
  assert.ok(found.length,'Missing final-source check: '+label);final[label]=found.at(-1);
}
const successful=async(pattern,file='summary.json')=>{
  const found=[];
  for(const name of await fs.readdir(outputs))if(pattern.test(name)){try{const value=await json(path.join(outputs,name,file));if(value.completed)found.push({path:path.join(outputs,name,file),value});}catch{}}
  assert.ok(found.length,'Missing completed report: '+pattern);return found.sort((a,b)=>a.value.finishedAt.localeCompare(b.value.finishedAt)).at(-1);
};
const http=await successful(/^v023-review1-http-/),load=await successful(/^v023-review1-load-/),upgrade=await successful(/^v023-review1-upgrade-/,'run-summary.json');
assert.equal(final.build.artifact.serverTreeSha256,artifact.serverTreeSha256,'No build replacement after HTTP/load');
assert.equal(http.value.artifacts.artifact.serverTreeSha256,artifact.serverTreeSha256);
assert.deepEqual(load.value.runs.map(r=>r.count),[1000,10000]);
for(const run of load.value.runs){assert.equal(run.artifact.serverTreeSha256,artifact.serverTreeSha256);assert.equal(run.scenarios.length,8);for(const scenario of run.scenarios)assert.ok(scenario.measurements.length>=20);}
assert.equal(upgrade.value.artifacts.at(-1).serverTreeSha256,artifact.serverTreeSha256);
const named=[];for(const name of await fs.readdir(outputs))if(/^v023-review1-(calendar|boundary).*summary\.json$/.test(name)){const value=await json(path.join(outputs,name));if(value.completed&&value.artifact?.serverTreeSha256===artifact.serverTreeSha256)named.push({path:path.join(outputs,name),value});}
assert.ok(named.some(n=>n.path.includes('calendar')));assert.ok(named.some(n=>n.path.includes('boundary')));
const log=await fs.readFile(final.tests.log,'utf8'),counts=Object.fromEntries(['tests','pass','fail','cancelled','skipped'].map(key=>[key,Number(log.match(new RegExp('(?:ℹ |# )?'+key+' (\\d+)(?:\\r?\\n|$)'))?.[1])]));
assert.equal(counts.fail,0);assert.ok(counts.pass>=1174);assert.equal(counts.skipped,0);assert.equal(counts.cancelled,0);
const excluded=new Set(['state','old','node_modules','dist','.sites-runtime','.wrangler','legacy-suite-output','package-local-project','source']);
const copied=[];
async function copy(folder,relative){for(const entry of await fs.readdir(folder,{withFileTypes:true})){
  if(entry.isSymbolicLink())continue;const rel=path.join(relative,entry.name),source=path.join(folder,entry.name);
  if(entry.isDirectory()){if(!excluded.has(entry.name))await copy(source,rel);continue;}
  if(!entry.isFile()||!/[.](?:log|json|jsonl|mjs|csv|md)$/i.test(entry.name))continue;
  const destination=path.join(evidence,'runs',rel);await fs.mkdir(path.dirname(destination),{recursive:true});const b=await fs.readFile(source);await fs.writeFile(destination,b,{flag:'wx'});copied.push({path:path.relative(evidence,destination).split(path.sep).join('/'),bytes:b.length,sha256:sha256(b)});
}}
for(const entry of await fs.readdir(outputs,{withFileTypes:true})){
  if(!entry.name.startsWith('v023-review1-')||/^v023-review1-(?:package-test|test-temp)/.test(entry.name))continue;
  if(entry.isDirectory())await copy(path.join(outputs,entry.name),entry.name);else if(entry.isFile()&&/[.](?:json|log|md|mjs)$/i.test(entry.name)){const b=await fs.readFile(path.join(outputs,entry.name)),rel=path.join('runs',entry.name);await fs.mkdir(path.join(evidence,'runs'),{recursive:true});await fs.writeFile(path.join(evidence,rel),b,{flag:'wx'});copied.push({path:rel.split(path.sep).join('/'),bytes:b.length,sha256:sha256(b)});}
}
await fs.mkdir(path.join(evidence,'load'),{recursive:true});
await fs.copyFile(path.join(path.dirname(load.path),'REPORT.md'),path.join(evidence,'load/REPORT.md'));
const closure=[
  ['C23-1','Имена геополей принимались за право чтения. Каждое поле теперь требует единственной фактической схемы, разрешения своего раздела и technical; fallback источника независим. Доменные и реальные HTTP проверки закрытых finance/documents, отсутствующей схемы и разрешённых полей.'],
  ['C23-2','Назначение в review было запрещено. Владелец/управляющий может явно заменить назначение с причиной и текущим доступом обоих независимых участников ко всем объектам. Состояние review, прежние назначения, работы и отчёты сохраняются. Проверены отзыв, истечение, сокращение области и недопустимые замены.'],
  ['C23-3','Подписи автора оставались в closures и вложенной history.closure. Единая проекция очищает все уровни по прежней ролевой политике, оригинал не меняется. Проверены полные сериализованные JSON и разрешённое чтение владельца.'],
  ['C23-4','Первые 200 событий были единственной доступной очередью. Добавлены серверные страницы/фильтр прочтения и навигация формы по 50; адресная отметка отдельно проверяет сохранённое событие, получателя и текущий доступ ко всему случаю. Проверены 201+ событий, все страницы, read/unread, повтор, чужой ID, отзыв и устаревший курсор.'],
  ['C23-5','Проверка reason пропускала отсутствующее поле. Все действия с основанием требуют строку не короче трёх непробельных символов до изменения. Missing/null/empty/whitespace/неверный тип отвергаются; HTTP сравнивает состояние, события и ревизию при каждом отказе.'],
  ['C23-6','Неоднозначные 5xx сбрасывали ключ команды. 5xx/408 и сеть сохраняют полную исходную команду и ключ; поля и сверка заблокированы до определённого результата. Реальный компонент с createWorkspaceTransport повторяет после commit+503, контрольный новый ключ получает CAS409, исходный возвращает сохранённый ID без второго случая/событий. Проверены register/update и другие команды, обычные 409/422 и сеть.'],
  ['C23-7','Поздний callback закрытого редактора A закрывал новую форму B. Защищены экземпляр, операция и точная форма родителя после await и перед callback. Проверены success/error/compare, тот же и другой ID, закрытие/переоткрытие и смена контекста с сохранением текста B.'],
  ['C23-S1','Исходное замечание было статическим, исходный runtime-сбой независимо не воспроизводился. GET теперь полностью повторяет узкую загрузку и сериализацию не более трёх раз при изменении ревизии либо выбранного контекста; смешанный результат не выдаётся. Проверены управляемые обычные обновления собственных SQLite записей и HTTP-наблюдения параллельного обновления синтетического случая. Продолжающиеся изменения дают явный 409.'],
];
const summary={format:'qala-city-review1-local-handoff-v1',version:'0.23.0',iteration:'REVIEW1',completedAt:new Date().toISOString(),status:'Проверено Codex локально; независимое повторное ревью не выполнялось',workspace:root,branch:'codex/city-v023',source:{sourceTreeSha256:manifest.sourceTreeSha256,files:manifest.sourceFiles,archive:path.join(handoff,'QALA-Atlas-0.23.0-source.zip'),archiveSha256:zip.zipSha256,archiveBytes:zip.zipBytes,manifest:path.join(handoff,'source-manifest.json')},artifact,checks:{counts,finalSourceCommands:final,allCommandAttempts:receipts,http,legacyHttp:named,upgrade,load,protected:true,reviewInputs:true,zip},issues:closure.map(([id,result])=>({id,status:'Исправлено и проверено Codex локально',result})),paths:{handoff,evidence,guide:path.join(root,'docs/CITY_OPERATIONS.md'),reviewGuide:path.join(root,'docs/REVIEW1-v0.23.md'),loadReport:path.join(evidence,'load/REPORT.md')},limits:{inboxPageMax:200,inboxUiPage:50,inboxQueue:100000,snapshotAttempts:3,serverLoads:'Bounded city graph for new reads; full WorkspaceState for mutations/legacy screens',memory:'Node harness RSS only; native workerd memory unavailable'},notPerformed:['Browser HOLD: браузерная/нативная визуальная приёмка','Живой пилот и реальные аккаунты/production/D1/R2','Обновление главного экземпляра 0.19','Установка, публикация, merge/push/deploy и внешняя доставка'],evidence:{copiedFiles:copied.length,manifest:path.join(evidence,'evidence-manifest.json')}};
await fs.writeFile(path.join(evidence,'evidence-manifest.json'),JSON.stringify({files:copied},null,2)+'\n',{flag:'wx'});
await fs.writeFile(path.join(handoff,'summary.json'),JSON.stringify(summary,null,2)+'\n',{flag:'wx'});
const result=`# QALA Atlas 0.23.0 REVIEW1\n\nПроверено Codex локально. Комплект передан для независимого повторного ревью.\n\nТеперь геослой учитывает права фактических полей, незавершённый случай восстанавливает назначения в проверке, вся разрешённая очередь уведомлений доступна страницами. Неоднозначный ответ сохраняет команду для безопасного повтора; закрытая форма связи не вмешивается в новую.\n\n${closure.map(([id,text])=>'## '+id+'\n\n'+text+'\n').join('\n')}\n## Фактические проверки\n\nПолный suite ${counts.pass}/${counts.tests}, fail/skipped/cancelled 0; исходные 1174 сценария сохранены. TypeScript, targeted lint и production build завершены. Реальные Worker HTTP/restart: ${http.value.passed}/${http.value.checks.length}, ${http.value.requestCount} запросов. Прежние календарный/boundary/transport наборы, upgrade 0.22 REVIEW2 и нагрузка 1000/10000 завершены; точные команды и результаты в summary.json. Один финальный runtime: ${artifact.serverTreeSha256}. Неудачные попытки сохранены в evidence.\n\nSource-tree SHA-256: ${manifest.sourceTreeSha256}\n\nПолный ZIP SHA-256: ${zip.zipSha256}\n\nТестовый положительный геопример теперь объявляет поля в схеме; прежние утверждения сохранены. Пакетный тест получает изолированный REVIEW1 output prefix; прежние проверки не ослаблены. Старые inspection harness требуют временные checkpoints вне source, поэтому их очищаемые фикстуры находятся в отдельной папке review1/evidence/v023-review1-test-temp.\n\nВсе 848 исходных путей, REVIEW1_INPUTS и protected-предшественники сохранены. Новые чтения ограничены; мутации и старые экраны читают полное пространство. Нагрузочный профиль описан отдельно: ${summary.paths.loadReport}; RSS относится к Node harness, не workerd. Browser HOLD, визуальная приёмка и живой пилот остаются открытыми. Главный экземпляр 0.19 не обновлён; установки, публикации и внешней доставки не было. Следующий выпуск не начинается.\n\nПолный архив: ${summary.source.archive}\n\nМанифест: ${summary.source.manifest}\n\nДоказательства: ${evidence}\n\nРуководство: ${summary.paths.guide}\n`;
await fs.writeFile(path.join(handoff,'CODEX_REVIEW1_RESULT.md'),result,{flag:'wx'});
const sums=[];for(const name of ['QALA-Atlas-0.23.0-source.zip','source-manifest.json','changed-files.json','CHANGED_FILES.txt','summary.json','CODEX_REVIEW1_RESULT.md','evidence/baseline-check.json','evidence/review1-inputs-final.json','evidence/zip-verification.json','evidence/protected-final.json','evidence/evidence-manifest.json','evidence/load/REPORT.md'])sums.push(sha256(await fs.readFile(path.join(handoff,name)))+'  '+name);
await fs.writeFile(path.join(handoff,'SHA256SUMS'),sums.join('\n')+'\n',{flag:'wx'});console.log(JSON.stringify({completed:true,sourceTreeSha256:manifest.sourceTreeSha256,sourceFiles:manifest.sourceFiles,counts,artifact,summary:path.join(handoff,'summary.json')}));
