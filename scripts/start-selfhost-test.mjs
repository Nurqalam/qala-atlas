// Retained synthetic state, never a working installation or a reset command.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { assertSafeDirectory } from './standalone-storage.mjs';
const root = fileURLToPath(new URL('../',import.meta.url));
const dataRoot = path.join(root,'.selfhost-test-v027');
const port = 3027;
const args=process.argv.slice(2);
if(args.length>1||args.length===1&&args[0]!=='--set-admin-password')throw new Error('Используйте start-selfhost-test.mjs [--set-admin-password].');
await new Promise((resolve,reject) => { const probe=net.createServer();probe.once('error',()=>reject(new Error('Порт 3027 занят. Сначала остановите прежний тестовый сервер в его окне.')));probe.listen(port,'127.0.0.1',()=>probe.close(resolve)); });
const initialized=fs.existsSync(path.join(dataRoot,'application.sqlite'));
console.log('СИНТЕТИЧЕСКИЙ локальный набор QALA Atlas 0.27. Не рабочие сведения.');
console.log('Каталог: '+dataRoot);
if(!initialized) console.log('Первый запуск: задайте пароль отдельного тестового администратора.');
const bootstrapArgs=['scripts/standalone-bootstrap.mjs','--data',dataRoot,'--email','admin@synthetic.invalid','--mode','test'];
if(initialized&&args[0]==='--set-admin-password') {
  assertSafeDirectory(dataRoot);
  for(const suffix of ['','-wal','-shm']){const filename=path.join(dataRoot,'application.sqlite'+suffix);if(fs.existsSync(filename)){const info=fs.lstatSync(filename);if(info.isSymbolicLink()||!info.isFile())throw new Error('Перенаправленный файл тестовой базы отклонён.');}}
  const database=new DatabaseSync(path.join(dataRoot,'application.sqlite'),{readOnly:true});
  let admin;
  try{admin=database.prepare("SELECT principal_id FROM auth_accounts WHERE admin=1 ORDER BY CASE WHEN status='active' THEN 0 ELSE 1 END,created_at,principal_id LIMIT 1").get();}
  finally{database.close();}
  if(!admin)throw new Error('Существующий тестовый администратор не найден. Нужна явная проверка базы оператором.');
  bootstrapArgs.push('--recover-principal',admin.principal_id);
  console.log('Задайте новый пароль существующего тестового администратора. Его principal и рабочие данные сохранятся; прежние сеансы будут отозваны.');
}
const bootstrap=spawn(process.execPath,bootstrapArgs,{cwd:root,stdio:'inherit',windowsHide:true});
const status=await new Promise(resolve=>{bootstrap.once('error',()=>resolve(1));bootstrap.once('close',resolve);});
if(status!==0) process.exit(status??1);
console.log('Вход администратора: http://127.0.0.1:3027/admin/login · admin@synthetic.invalid');
console.log('Контрольные A/B/object/unassigned/disabled: приватный LOCAL_TEST_CREDENTIALS.json в каталоге данных.');
console.log('Остановка: Ctrl+C в этом окне; повторный запуск сохраняет данные и пароли.');
const child=spawn(process.execPath,['scripts/standalone-server.mjs'],{cwd:root,stdio:'inherit',windowsHide:true,env:{...process.env,QALA_DATA_DIR:dataRoot,QALA_BASE_URL:'http://127.0.0.1:3027',QALA_TRANSPORT:'loopback',QALA_LISTEN_HOST:'127.0.0.1',QALA_PORT:String(port)}});
process.on('SIGINT',()=>child.kill('SIGINT'));process.on('SIGTERM',()=>child.kill('SIGTERM'));
process.exitCode=await new Promise(resolve=>{child.once('error',()=>resolve(1));child.once('close',resolve);})??1;
