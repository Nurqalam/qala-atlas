// vinext 1.0.0-beta.5, plain production Node (no Worker plugin).
import vinext from 'vinext';
import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [vinext()],
  define: { 'import.meta.env.QALA_STANDALONE': 'true', 'import.meta.env.QALA_LOCAL_PROJECT': 'false' },
  resolve: { alias: { 'cloudflare:workers': fileURLToPath(new URL('./lib/node-bindings.ts', import.meta.url)) } },
});
