// Existing owner-private workspace identity, shared without a database or seed.
export async function workspaceIdForPrincipal(principalId: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(principalId));
  return 'ws_' + Array.from(new Uint8Array(bytes)).map(x => x.toString(16).padStart(2, '0')).join('').slice(0, 32);
}
