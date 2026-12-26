// Shared plumbing for the Meta adapters (Instagram, Facebook Pages, Threads), docs/22 G4. Plain fetch, no SDK.
//
// Graph API errors come back as { error: { message, type, code, error_subcode, is_transient } }. Mapping into the
// typed publish classes (publish-errors.ts, docs/29 §10.1 #1):
// - code 190 (token expired / revoked / password changed) or 102 → reconnect: the account becomes needs_reconnect and
//   only its posts pause (FR-PUB-08).
// - rate limits (codes 4, 17, 32, 613, 80001-80014) → quota_hold for as long as Meta's usage header says (else 15 min),
//   so a throttled app does not burn the post's retries.
// - Instagram's 24 h publishing cap (code 9, subcode 2207042) → quota_hold for an hour; the limit check then holds
//   the post until the next free slot.
// - is_transient or HTTP 5xx → retry (after Retry-After when given).
// - anything else (bad parameters, permissions, unsupported media) → bad_content.
// Access tokens travel in the Authorization header, never in URLs we log.
import { TransientError } from '@cf/shared';
import { metaRegainMs, publishError, retryAfterMs } from './publish-errors';

export type Fetch = typeof fetch;
interface GraphError { message?: string; type?: string; code?: number; error_subcode?: number; is_transient?: boolean; error_user_msg?: string }

const RATE_CODES = new Set([4, 17, 32, 613]);
const RATE_HOLD_MS = 15 * 60_000;

export function graphError(what: string, status: number, err: GraphError | null, headers?: Headers | null): Error {
  const msg = err?.error_user_msg || err?.message || `HTTP ${status}`;
  const code = err?.code;
  const full = `${what}: ${msg}${code ? ` (code ${code}${err?.error_subcode ? `/${err.error_subcode}` : ''})` : ''}`;
  if (code === 190 || code === 102) return publishError('reconnect', `${full}. The connection expired or was revoked: reconnect the account.`);
  if (code !== undefined && (RATE_CODES.has(code) || (code >= 80001 && code <= 80014))) {
    return publishError('quota_hold', `${full}. Meta is rate-limiting this app; posting resumes automatically.`, metaRegainMs(headers) ?? retryAfterMs(headers) ?? RATE_HOLD_MS);
  }
  if (code === 9 && err?.error_subcode === 2207042) return publishError('quota_hold', `${full}. The account reached its 24-hour publishing limit.`, 3600_000);
  if (err?.is_transient || status >= 500) return publishError('retry', full, retryAfterMs(headers) ?? undefined);
  return publishError('bad_content', full);
}

export class Graph {
  constructor(readonly base: string, private readonly http: Fetch = fetch) {}

  /**
   * One Graph call. `path` is relative to the versioned base, or a full URL. GET params go in the query string, POST
   * params in a form body (as the Graph API expects); the token goes in the Authorization header.
   */
  async call<T>(method: 'GET' | 'POST' | 'DELETE', path: string, params: Record<string, string | number | boolean | undefined>, token: string | null, what: string): Promise<T> {
    const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));
    const url = new URL(path.startsWith('http') ? path : `${this.base}/${path.replace(/^\//, '')}`);
    let body: string | undefined;
    if (method === 'GET') for (const [k, v] of Object.entries(clean)) url.searchParams.set(k, v);
    else body = new URLSearchParams(clean).toString();
    let res: Response;
    try {
      res = await this.http(url.toString(), {
        method,
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
        body,
        signal: AbortSignal.timeout(30_000),
      });
    } catch (e) {
      throw TransientError(`${what}: network error (${(e as Error).name === 'TimeoutError' ? 'timed out' : 'unreachable'})`);
    }
    const text = await res.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (!res.ok) throw graphError(what, res.status, (json as { error?: GraphError } | null)?.error ?? null, res.headers);
    return json as T;
  }

  /**
   * Recovery scan (docs/29 B12): walks an edge page by page (newest first) for the first item `match` accepts. It stops
   * at the first item older than `since` (minus an hour of clock slack), or after `maxPages` pages, whichever comes first.
   */
  async scan<T extends { id: string }>(path: string, params: Record<string, string | number>, token: string | null, what: string,
    match: (item: T) => boolean, opts: { since?: Date; time?: (item: T) => string | undefined; maxPages?: number } = {}): Promise<T | null> {
    const floor = opts.since ? opts.since.getTime() - 3600_000 : null;
    let after: string | undefined;
    for (let page = 0; page < (opts.maxPages ?? 6); page++) {
      const r = await this.call<{ data?: T[]; paging?: { cursors?: { after?: string }; next?: string } }>('GET', path, { ...params, limit: 50, after }, token, what);
      for (const item of r.data ?? []) {
        if (match(item)) return item;
        const t = opts.time?.(item);
        if (floor !== null && t && Date.parse(t) < floor) return null;
      }
      after = r.paging?.next ? r.paging.cursors?.after : undefined;
      if (!after) return null;
    }
    return null;
  }

  /**
   * Resumable upload of the whole file in one request (rupload.facebook.com), used by Instagram Reels and Facebook
   * Page Reels. The container/video id created first is the durable handle; a retry after a crash re-sends from 0.
   */
  async rupload(uploadUrl: string, token: string, bytes: Buffer, what: string): Promise<void> {
    let res: Response;
    try {
      res = await this.http(uploadUrl, {
        method: 'POST',
        headers: { Authorization: `OAuth ${token}`, offset: '0', file_size: String(bytes.length), 'Content-Type': 'application/octet-stream' },
        body: new Uint8Array(bytes),
        signal: AbortSignal.timeout(600_000),
      });
    } catch (e) {
      throw TransientError(`${what}: network error (${(e as Error).name === 'TimeoutError' ? 'timed out' : 'unreachable'})`);
    }
    if (!res.ok) {
      const text = await res.text();
      let err: GraphError | null = null;
      try {
        // rupload answers either a Graph error or { debug_info: { message } }.
        const j = JSON.parse(text) as { error?: GraphError; debug_info?: { message?: string } };
        err = j.error ?? (j.debug_info?.message ? { message: j.debug_info.message } : null);
      } catch { /* not JSON */ }
      throw graphError(what, res.status, err, res.headers);
    }
  }
}

/** Facebook Login (also used for Instagram professional accounts): authorization dialog URL. */
export function facebookAuthorizeUrl(cfg: { appId: string; redirectUri: string; version: string }, scopes: string[], state: string): string {
  const q = new URLSearchParams({ client_id: cfg.appId, redirect_uri: cfg.redirectUri, state, response_type: 'code', scope: scopes.join(',') });
  return `https://www.facebook.com/${cfg.version}/dialog/oauth?${q}`;
}

/** Facebook Login code → short-lived user token → long-lived user token (about 60 days). */
export async function facebookUserToken(graph: Graph, cfg: { appId: string; appSecret: string; redirectUri: string }, code: string, what: string) {
  const short = await graph.call<{ access_token: string }>('GET', 'oauth/access_token', { client_id: cfg.appId, client_secret: cfg.appSecret, redirect_uri: cfg.redirectUri, code }, null, what);
  return exchangeLongLived(graph, cfg, short.access_token, what);
}

export async function exchangeLongLived(graph: Graph, cfg: { appId: string; appSecret: string }, token: string, what: string) {
  const long = await graph.call<{ access_token: string; expires_in?: number }>('GET', 'oauth/access_token', { grant_type: 'fb_exchange_token', client_id: cfg.appId, client_secret: cfg.appSecret, fb_exchange_token: token }, null, what);
  return { token: long.access_token, expiresAt: new Date(Date.now() + (long.expires_in ?? 60 * 86_400) * 1000) };
}

/**
 * docs/38 §3.8: the permissions the person actually granted (they can untick optional ones on Facebook's dialog).
 * `base` plus every granted permission from `optional`; on any error, just `base` (the Inbox then shows "waiting for
 * comment permission" instead of failing the connection).
 */
export async function withGrantedPermissions(graph: Graph, token: string, base: string[], optional: string[]): Promise<string[]> {
  try {
    const r = await graph.call<{ data?: { permission: string; status: string }[] }>('GET', 'me/permissions', {}, token, 'Facebook permissions');
    const granted = new Set((r.data ?? []).filter((p) => p.status === 'granted').map((p) => p.permission));
    return [...base, ...optional.filter((p) => granted.has(p) && !base.includes(p))];
  } catch {
    return base;
  }
}

/** Lifetime insight values ({ data: [{ name, values: [{ value }] } | { name, total_value: { value } }] }) → a name → number map. */
export function insightValues(body: { data?: { name: string; values?: { value: unknown }[]; total_value?: { value: unknown } }[] } | null): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of body?.data ?? []) {
    const v = d.total_value?.value ?? d.values?.[0]?.value;
    out[d.name] = typeof v === 'number' ? v : typeof v === 'object' && v ? Object.values(v as Record<string, number>).reduce((s, n) => s + (Number(n) || 0), 0) : Number(v ?? 0) || 0;
  }
  return out;
}
