// Copied beside the exact production vinext RSC index by build:node.
import handler from './index.js';
export * from './index.js';
export default function standaloneEntry(request, context) {
  const runtime = globalThis.__qalaStandalone;
  if (!runtime) return Response.json({ code: 'RUNTIME_UNAVAILABLE' }, { status: 503 });
  return runtime.handleRequest(request, context, handler);
}
