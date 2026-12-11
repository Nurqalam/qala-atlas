// Resolved only by vite.node.config.ts. Fail closed when the operator did not
// initialize the standalone runtime before loading the built RSC entry.
export const env = new Proxy({} as Cloudflare.Env, {
  get(_target, property) {
    const runtime = (globalThis as unknown as { __qalaStandalone?: { bindings: Cloudflare.Env } }).__qalaStandalone;
    if (!runtime) throw new Error('Standalone runtime is not initialized');
    return runtime.bindings[property as keyof Cloudflare.Env];
  },
});
