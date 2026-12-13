import type { AuditEntry, WorkspaceMeta, WorkspaceResponse } from './contracts.ts';

/**
 * A negotiated presentation of the *already authorized* workspace. Never feed
 * this back to the repository or a mutation. Normal API clients, exports, and
 * the original audit ledger keep their full snapshots.
 */
function historyEntry(entry: AuditEntry): AuditEntry {
  if (entry.action.startsWith('governance.')) return entry;
  const { previous, current, ...event } = entry;
  // The history panels read the event and object ID. Only governance displays
  // rescheduling, cancellation or assignment details from the actual snapshot.
  const reference = (value: unknown) => value && typeof value === 'object' &&
    Object.hasOwn(value, 'id') && 'id' in value && typeof value.id === 'string' ? {id:value.id} : undefined;
  const before = reference(previous), after = reference(current);
  return { ...event, ...(before && {previous:before}), ...(after && {current:after}) };
}

/** Byte limit of a workspace reply that follows a change. */
export const WORKSPACE_REPLY_LIMIT = 16_000_000;

/**
 * Serializes the reply to a change. A reply that fits keeps the full audit
 * snapshots, as before. A reply that would exceed the limit only because of the
 * accumulated audit carries the same history a page load gets (event and
 * record ID); the stored audit ledger is untouched.
 */
export function workspaceReplyJson<T extends WorkspaceResponse>(reply: T): string {
  const full = JSON.stringify(reply);
  if (new TextEncoder().encode(full).byteLength <= WORKSPACE_REPLY_LIMIT) return full;
  return JSON.stringify({ ...reply, state: { ...reply.state, audit: reply.state.audit.map(historyEntry) } });
}

const wire = 'view-1';
const fingerprints = new WeakMap<WorkspaceResponse, string>();
type Clocks = Record<string, string>;
type ViewPacket = {
  format: typeof wire;
  fingerprint: string;
  snapshot?: WorkspaceResponse;
  clocks?: Clocks;
};

// Only recognized, server-generated clock fields are excluded from the digest.
// All other fields (including dates in records, inbox items, scope, rights and
// deadlines) are compared byte for byte. Never recurse through user content.
const sections = ['workInbox','governance','cityIncidents','requests','mandates',
  'regulatory','dataReview','bankReconciliation'] as const;
function withClocks(meta: WorkspaceMeta, times: Clocks, restore: boolean): WorkspaceMeta {
  const result: WorkspaceMeta = {...meta};
  const copy = (value: Record<string,unknown>, key: string) => {
    const out = {...value};
    if (typeof value.generatedAt === 'string') {
      if (restore) {
        if (!Object.hasOwn(times, key) || typeof times[key] !== 'string') throw Error('Missing view clock');
        out.generatedAt = times[key];
      } else {
        times[key] = value.generatedAt;
        out.generatedAt = '';
      }
    }
    return out;
  };
  for (const key of sections) {
    const section = meta[key];
    if (!section) continue;
    const out = copy({...section},key);
    const inbox = out.inbox;
    if (inbox && typeof inbox === 'object' && !Array.isArray(inbox)) out.inbox = copy({...inbox},key+'.inbox');
    Object.assign(result,{[key]:out});
  }
  return result;
}

/** Invoked only after the regular GET revalidates session, membership and all
 * policies and generates the current, fully filtered projection. No shared cache. */
export async function workspaceReadResponse(request: Request, authorized: WorkspaceResponse, principal: string): Promise<Response> {
  const options = {headers:{'Cache-Control':'no-store'}};
  if (request.method !== 'GET' || request.headers.get('X-Qala-View') !== wire) return Response.json(authorized,options);

  const state = {...authorized.state,audit:authorized.state.audit.map(historyEntry)};
  const clocks: Clocks = {};
  const stable = withClocks(authorized.meta,clocks,false);
  const bytes = new TextEncoder().encode(JSON.stringify([wire,principal,state,stable, Object.keys(clocks)]));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const fingerprint = Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
  const same = request.headers.get('X-Qala-Current') === fingerprint;
  // Send fresh clocks even when unchanged. The portal uses them for day changes
  // and deadline labels. A bare HTTP 304 cannot provide that information.
  const packet: ViewPacket = same ? {format:wire,fingerprint,clocks} :
    {format:wire,fingerprint,snapshot:{state,meta:authorized.meta}};
  return Response.json(packet,options);
}

export function workspaceViewHeaders(prior: WorkspaceResponse | null): Record<string,string> {
  const fingerprint = prior && fingerprints.get(prior);
  return {'X-Qala-View':wire,...(fingerprint ? {'X-Qala-Current':fingerprint} : {})};
}

/** Tokens never go to persistent storage. A replaced projection, mutation,
 * workspace change or older server automatically forces a complete response. */
export function unpackWorkspaceView(packet: ViewPacket, prior: WorkspaceResponse | null): WorkspaceResponse {
  if (packet.format !== wire || !/^[a-f0-9]{64}$/u.test(packet.fingerprint)) throw Error('Invalid workspace view');
  let result = packet.snapshot;
  if (!result) {
    if (!prior || !packet.clocks || fingerprints.get(prior) !== packet.fingerprint) throw Error('Stale workspace view');
    result = {state:prior.state, meta:withClocks(prior.meta,packet.clocks,true)};
  }
  if (!result.meta || !Array.isArray(result.state?.audit)) throw Error('Invalid workspace snapshot');
  fingerprints.set(result,packet.fingerprint);
  return result;
}

export function readWorkspaceView(body: unknown, prior: WorkspaceResponse | null): WorkspaceResponse {
  if (body && typeof body === 'object' && 'format' in body && body.format === wire)
    return unpackWorkspaceView(body as ViewPacket,prior);
  // During a rolling deployment an R12 server returns the standard JSON body.
  return body as WorkspaceResponse;
}
