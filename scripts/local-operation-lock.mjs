// Shared by local launch, maintenance and stopped-instance archive operations.
import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export function processIsAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Повреждён PID локальной блокировки. Проверьте .sites-runtime/local-operation.lock.');
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; if (error.code === 'EPERM') return true; throw error; }
}

/** @param {{root:string, command:string, registerExit?:boolean, lockDirectory?:string, lockName?:string}} options */
export function createLocalOperationLock({ root, command, registerExit = true, lockDirectory, lockName = 'local-operation.lock' }) {
  const runtime = lockDirectory || path.join(path.resolve(root), '.sites-runtime');
  const filename = path.join(runtime, lockName);
  const recovery = path.join(runtime, lockName === 'local-operation.lock' ? 'local-operation-recovery.lock' : lockName + '.recovery');
  const token = randomUUID(), startedAt = new Date().toISOString();
  let ownsLock = false, activeChildPid;
  const state = () => ({ pid: process.pid, token, command, startedAt, ...(activeChildPid ? { childPid: activeChildPid } : {}) });
  function read() {
    try { if (lstatSync(filename).isSymbolicLink()) throw new Error('Файл локальной блокировки не может быть ссылкой.'); return JSON.parse(readFileSync(filename, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  function livePid(value) {
    if (!value) return null;
    if (processIsAlive(value.pid)) return value.pid;
    return value.childPid && processIsAlive(value.childPid) ? value.childPid : null;
  }
  function create() {
    const descriptor = openSync(filename, 'wx', 0o600);
    try { writeFileSync(descriptor, JSON.stringify(state()) + '\n'); }
    finally { closeSync(descriptor); }
    ownsLock = true;
  }
  function write() {
    const temporary = `${filename}.${process.pid}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify(state()) + '\n', { flag: 'wx', mode: 0o600 });
      renameSync(temporary, filename);
    } finally { try { unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
  }
  function acquire() {
    mkdirSync(runtime, { recursive: true });
    if (lstatSync(runtime).isSymbolicLink()) throw new Error('Каталог локальной блокировки не может быть ссылкой.');
    try { create(); return; } catch (error) { if (error.code !== 'EEXIST') throw error; }
    const existing = read(), pid = livePid(existing);
    if (pid) throw new Error(`QALA выполняет ${existing.command || 'локальную операцию'} (PID ${pid}). Остановите её в собственном окне сочетанием Ctrl+C; живую блокировку не удаляйте.`);
    let descriptor;
    try { descriptor = openSync(recovery, 'wx', 0o600); }
    catch (error) { if (error.code === 'EEXIST') throw new Error('Другой запуск восстанавливает локальную блокировку. Повторите после его завершения.'); throw error; }
    try {
      const current = read(), currentPid = livePid(current);
      if (currentPid) throw new Error(`QALA уже выполняет операцию (PID ${currentPid}).`);
      if (current) unlinkSync(filename);
      create();
    } finally { closeSync(descriptor); unlinkSync(recovery); }
  }
  function release() {
    if (!ownsLock || (activeChildPid && processIsAlive(activeChildPid))) return;
    ownsLock = false;
    try { if (read()?.token === token) unlinkSync(filename); }
    catch (error) { if (error.code !== 'ENOENT') console.error('Не удалось снять завершённую локальную блокировку; следующий запуск проверит её.'); }
  }
  function trackChild(child) {
    const pid = typeof child === 'number' ? child : child?.pid;
    if (!pid) return;
    if (!ownsLock) throw new Error('Нельзя зарегистрировать дочерний процесс без локальной блокировки.');
    activeChildPid = pid; write();
  }
  function untrackChild(child) {
    const pid = typeof child === 'number' ? child : child?.pid;
    if (activeChildPid !== pid) return;
    activeChildPid = undefined;
    if (ownsLock) write();
  }
  if (registerExit) process.once('exit', release);
  return { acquire, release, trackChild, untrackChild, filename, token };
}
