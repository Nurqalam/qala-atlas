#!/usr/bin/env node
// Only called by the host installer after all mounted containers are proven
// stopped under its exclusive flock. PID values do not cross PID namespaces.
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID,createHash } from 'node:crypto';
import { assertSafeDirectory } from '../scripts/standalone-storage.mjs';
if(process.env.QALA_CONFIRMED_OFFLINE!=='1') throw new Error('Use the guarded host recover-lock command; cross-namespace PID guesses are forbidden.');
const data=assertSafeDirectory('/var/lib/qala-atlas'),config=assertSafeDirectory('/etc/qala-atlas'),filename=path.join(data,'runtime.lock');
let bytes;
try {const stat=await fs.lstat(filename);if(stat.isSymbolicLink()||!stat.isFile()||stat.size>4096) throw new Error('Unknown lock file.');bytes=await fs.readFile(filename);}
catch(error) {if(error.code==='ENOENT'){console.log('NO_LOCK: no recovery required.');process.exit(0);}throw error;}
const lock=JSON.parse(bytes);
if(!['standalone-server','standalone-bootstrap','node-backup'].includes(lock.command)||!Number.isSafeInteger(lock.pid)||lock.pid<1||typeof lock.token!=='string'||!Number.isFinite(Date.parse(lock.startedAt))) throw new Error('Unknown lock owner/command. Preserved for operator inspection.');
const receipts=path.join(config,'lock-recovery');await fs.mkdir(receipts,{mode:0o700,recursive:true});assertSafeDirectory(receipts);
const receipt=path.join(receipts,randomUUID()+'.json');
await fs.writeFile(receipt,JSON.stringify({format:'qala-offline-lock-recovery-v1',confirmedOfflineBy:'host-docker-mount-inspection-and-flock',recoveredAt:new Date().toISOString(),lockBytes:bytes.toString('base64'),lockSha256:createHash('sha256').update(bytes).digest('hex')})+'\n',{flag:'wx',mode:0o600});
if(!(await fs.readFile(filename)).equals(bytes)) throw new Error('Lock changed during recovery. Receipt preserved, lock untouched.');
await fs.unlink(filename);
console.log('RECOVERED_LOCK: original lock bytes preserved at '+receipt+'; no account/database/original changed.');
