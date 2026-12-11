import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStandalone } from './standalone-server.mjs';
import { caspian029DataRoot, readCaspian029Build, readCaspian029Marker } from './caspian-029-profile.mjs';

export async function startCaspian029({ receipt, port = 3029 } = {}) {
  const marker = await readCaspian029Marker(caspian029DataRoot);
  const build = await readCaspian029Build(receipt);
  const baseUrl = 'http://127.0.0.1:' + port;
  const instance = await startStandalone({
    dataRoot: caspian029DataRoot, outDir: build.artifact.root, baseUrl,
    host: '127.0.0.1', port, transport: 'loopback',
  });
  return { instance, baseUrl, marker, build };
}

async function main() {
  const args = process.argv.slice(2);
  assert.ok(args.length === 0 || (args.length === 2 && args[0] === '--build'), 'Использование: start-caspian-029.mjs [--build ABS_BUILD_RECEIPT]');
  const port = Number(process.env.QALA_CASPIAN_029_PORT ?? 3029);
  const { instance, baseUrl } = await startCaspian029({ receipt: args[1] ?? process.env.QALA_CASPIAN_029_BUILD, port });
  const at = new Date().toISOString();
  console.log('Учебный район QALA Atlas 0.29 · данные вымышлены');
  console.log('Вход: ' + baseUrl + '/login или ' + baseUrl + '/admin/login');
  console.log('Остановка: Ctrl+C в этом окне.');
  process.send?.({ event: 'ready', pid: process.pid, baseUrl, at });
  let closing = false;
  async function stop() {
    if (closing) return;
    closing = true;
    try {
      await instance.close();
      process.send?.({ event: 'closed', pid: process.pid, at: new Date().toISOString() });
    } catch {
      process.exitCode = 1;
    } finally {
      if (process.connected) process.disconnect();
    }
  }
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.on('message', message => { if (message === 'shutdown') void stop(); });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
