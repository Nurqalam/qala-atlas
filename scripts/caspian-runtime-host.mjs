// A separate process running the production entrypoint, without identity mocks.
import fs from 'node:fs';
import { startStandalone } from './standalone-server.mjs';
const instance = await startStandalone(JSON.parse(fs.readFileSync(process.argv[2], 'utf8')));
let closing = false;
process.on('message', async message => {
  if (message === 'shutdown' && !closing) {
    closing = true;
    await instance.close();
    process.send?.({ event: 'closed', pid: process.pid });
    process.disconnect?.();
  }
});
process.send?.({ event: 'ready', pid: process.pid });
