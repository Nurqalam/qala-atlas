import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { caspian029ResultRoot, prepareCaspian029 } from './caspian-029-profile.mjs';

const [mode, ...args] = process.argv.slice(2);
assert.ok(['archive-upgrade', 'fresh-install'].includes(mode),
  'Использование: prepare-caspian-029.mjs archive-upgrade|fresh-install [--build ABS_RECEIPT] [--publish]');
let receipt, publish = false;
for (let index = 0; index < args.length; index++) {
  if (args[index] === '--publish' && !publish) publish = true;
  else if (args[index] === '--build' && !receipt && args[index + 1]) receipt = args[++index];
  else throw new Error('Неизвестный или неполный аргумент подготовки профиля.');
}
const run = path.join(caspian029ResultRoot, 'private', mode + '-' + randomUUID().slice(0, 8));
const proof = await prepareCaspian029({ mode, receipt, run, publish });
await fs.writeFile(path.join(run, 'preparation.json'), JSON.stringify(proof, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
console.log(JSON.stringify({ status: proof.status, mode, profile: proof.profile, proof: path.join(run, 'preparation.json'),
  ownedHostsStopped: (proof.processes ?? []).every(process => process.stoppedAt) }));
if (!['PASS', 'NO_OP'].includes(proof.status)) process.exitCode = 1;
