// Real Threads adapter (Threads API, graph.threads.net), docs/22 G4, FR-PUB-01/05/06/07.
// Flow: create a VIDEO container from a URL (its id is the durable handle) → poll it → threads_publish.
//
// - Threads has no byte upload: it FETCHES the video from `video_url`. We give it a short-lived signed URL of the
//   exact approved file (the approval + SHA-256 were re-checked before this point, TC-PUB-06). The storage must be
//   reachable from the internet (Cloudflare R2 in production); a laptop-only RustFS URL will fail with a clear error.
// - Connect: Threads' own authorization screen. Tokens: short-lived → long-lived (60 days) → refreshed with
//   th_refresh_token; a revoked token fails the refresh → needs_reconnect (FR-PUB-08).
// - Daily limit (FR-PUB-07): read at runtime from /threads_publishing_limit.
// - Crash recovery: our hidden tag in the text; findByTag looks through the profile's latest threads.
import { PermanentError, TransientError } from '@cf/shared';
import { Graph, insightValues, type Fetch } from './meta-graph';
import { ENGAGEMENT_SCOPES, type AccountRef, type Handle, type PlatformAdapter, type PostMetrics, type RemoteComment, type RemoteStatus, type Tokens, type UploadInput } from './platforms';
import { publishError } from './publish-errors';

export const THREADS_SCOPES = ['threads_basic', 'threads_content_publish', 'threads_manage_insights'];
export interface ThreadsConfig { appId: string; appSecret: string; redirectUri: string; graphBase: string }
/** A URL Threads can download the approved file from (valid long enough for Threads to fetch it). */
export type PublicUrl = (assetId: string) => Promise<string>;

export class ThreadsAdapter implements PlatformAdapter {
  readonly platform = 'threads' as const;
  readonly simulated = false;
  private readonly graph: Graph;
  private readonly links = new Map<string, string>();

  constructor(private readonly cfg: ThreadsConfig, private readonly publicUrl: PublicUrl, http: Fetch = fetch) {
    this.graph = new Graph(`${cfg.graphBase}/v1.0`, http);
  }

  authorizeUrl(state: string, opts?: { engagement?: boolean }): string {
    const scopes = opts?.engagement ? [...THREADS_SCOPES, ...ENGAGEMENT_SCOPES.threads] : THREADS_SCOPES; // docs/38 §3.8
    const q = new URLSearchParams({ client_id: this.cfg.appId, redirect_uri: this.cfg.redirectUri, scope: scopes.join(','), response_type: 'code', state });
    return `https://threads.net/oauth/authorize?${q}`;
  }

  private token(account: AccountRef) {
    if (!account.accessToken) throw publishError('reconnect', 'Threads: no access token (reconnect the account).');
    return account.accessToken;
  }

  /** Threads' consent screen has no optional boxes: what was asked for (engagement included) is what was granted. */
  async exchangeCode(code: string, hint?: { engagement?: boolean }): Promise<{ tokens: Tokens; externalId: string; displayName: string; handle: string }> {
    const scopes = hint?.engagement ? [...THREADS_SCOPES, ...ENGAGEMENT_SCOPES.threads] : THREADS_SCOPES;
    const short = await this.graph.call<{ access_token: string; user_id?: string | number }>('POST', `${this.cfg.graphBase}/oauth/access_token`, {
      client_id: this.cfg.appId, client_secret: this.cfg.appSecret, grant_type: 'authorization_code', redirect_uri: this.cfg.redirectUri, code,
    }, null, 'Threads sign-in');
    const long = await this.graph.call<{ access_token: string; expires_in?: number }>('GET', `${this.cfg.graphBase}/access_token`, {
      grant_type: 'th_exchange_token', client_secret: this.cfg.appSecret, access_token: short.access_token,
    }, null, 'Threads long-lived token');
    const me = await this.graph.call<{ id: string; username?: string; name?: string }>('GET', 'me', { fields: 'id,username,name' }, long.access_token, 'Threads profile');
    return {
      tokens: { accessToken: long.access_token, refreshToken: long.access_token, expiresAt: new Date(Date.now() + (long.expires_in ?? 60 * 86_400) * 1000), scopes },
      externalId: me.id,
      displayName: me.name || me.username || me.id,
      handle: me.username ? `@${me.username}` : me.id,
    };
  }

  async refresh(_account: AccountRef, refreshToken: string | null): Promise<Tokens> {
    if (!refreshToken) throw PermanentError('Threads: no token to refresh; connect the account again.');
    const t = await this.graph.call<{ access_token: string; expires_in?: number }>('GET', `${this.cfg.graphBase}/refresh_access_token`, {
      grant_type: 'th_refresh_token', access_token: refreshToken,
    }, null, 'Threads token refresh');
    return { accessToken: t.access_token, refreshToken: t.access_token, expiresAt: new Date(Date.now() + (t.expires_in ?? 60 * 86_400) * 1000), scopes: THREADS_SCOPES };
  }

  async limits(account: AccountRef): Promise<{ used: number; max: number | null; resetsAt: Date | null }> {
    const r = await this.graph.call<{ data?: { quota_usage?: number; config?: { quota_total?: number } }[] }>(
      'GET', `${account.externalId}/threads_publishing_limit`, { fields: 'quota_usage,config' }, this.token(account), 'Threads publishing limit');
    const d = r.data?.[0];
    return { used: d?.quota_usage ?? 0, max: d?.config?.quota_total ?? null, resetsAt: null };
  }

  /** The container is created FROM the file's URL, so this is where Threads starts downloading it. */
  async startUpload(account: AccountRef, input: UploadInput): Promise<Handle> {
    const r = await this.graph.call<{ id: string }>('POST', `${account.externalId}/threads`, {
      media_type: 'VIDEO', video_url: await this.publicUrl(input.assetId), text: input.caption.slice(0, 500),
    }, this.token(account), 'Threads container');
    if (!r.id) throw TransientError('Threads container: no id returned');
    return { uploadUri: null, containerId: r.id };
  }

  /** Nothing to send: Threads fetched the file when the container was created. */
  async upload(): Promise<void> { /* no-op */ }

  async status(account: AccountRef, handle: Handle): Promise<{ status: RemoteStatus; externalId: string | null }> {
    let r: { status?: string; error_message?: string };
    try {
      r = await this.graph.call<{ status?: string; error_message?: string }>('GET', handle.containerId, { fields: 'status,error_message' }, this.token(account), 'Threads container status');
    } catch (e) {
      if (/code 100\b|does not exist/i.test((e as Error).message)) return { status: 'missing', externalId: null };
      throw e;
    }
    const map: Record<string, RemoteStatus> = { IN_PROGRESS: 'processing', FINISHED: 'ready', PUBLISHED: 'published', ERROR: 'failed', EXPIRED: 'expired' };
    return { status: map[r.status ?? ''] ?? 'processing', externalId: null };
  }

  async publish(account: AccountRef, handle: Handle): Promise<{ externalId: string }> {
    const r = await this.graph.call<{ id: string }>('POST', `${account.externalId}/threads_publish`, { creation_id: handle.containerId }, this.token(account), 'Threads publish');
    try {
      const m = await this.graph.call<{ permalink?: string }>('GET', r.id, { fields: 'permalink' }, this.token(account), 'Threads permalink');
      if (m.permalink) this.links.set(r.id, m.permalink);
    } catch { /* live either way */ }
    return { externalId: r.id };
  }

  async findByTag(account: AccountRef, tag: string, since?: Date): Promise<string | null> {
    const hit = await this.graph.scan<{ id: string; text?: string; permalink?: string; timestamp?: string }>(
      `${account.externalId}/threads`, { fields: 'id,text,permalink,timestamp' }, this.token(account), 'Threads posts',
      (t) => !!t.text?.includes(tag), { since, time: (t) => t.timestamp });
    if (hit?.permalink) this.links.set(hit.id, hit.permalink);
    return hit?.id ?? null;
  }

  permalink(externalId: string) { return this.links.get(externalId) ?? 'https://www.threads.net/'; }

  // docs/38 §3.8 Engagement inbox: needs threads_read_replies / threads_manage_replies (ENGAGEMENT_SCOPES).
  /** GET /{media-id}/replies: direct replies to the post, newest first. */
  async comments(account: AccountRef, postExternalId: string, opts: { limit: number }): Promise<RemoteComment[]> {
    const r = await this.graph.call<{ data?: { id: string; text?: string; username?: string; timestamp?: string; is_reply_owned_by_me?: boolean }[] }>(
      'GET', `${postExternalId}/replies`, { fields: 'id,text,username,timestamp,is_reply_owned_by_me', reverse: true, limit: Math.min(100, opts.limit) }, this.token(account), 'Threads replies');
    return (r.data ?? [])
      .filter((c) => !c.is_reply_owned_by_me)
      .map((c) => ({ externalId: c.id, parentExternalId: null, authorName: c.username ?? 'Threads user', authorHandle: c.username ? `@${c.username}` : null, text: c.text ?? '', publishedAt: c.timestamp ? new Date(c.timestamp) : new Date() }));
  }

  /** A TEXT container with reply_to_id, then threads_publish (Threads has no one-call reply). */
  async replyToComment(account: AccountRef, commentExternalId: string, text: string): Promise<{ externalId: string }> {
    const c = await this.graph.call<{ id?: string }>('POST', `${account.externalId}/threads`, { media_type: 'TEXT', text: text.slice(0, 500), reply_to_id: commentExternalId }, this.token(account), 'Threads reply container');
    if (!c.id) throw TransientError('Threads reply: no container id returned');
    const r = await this.graph.call<{ id?: string }>('POST', `${account.externalId}/threads_publish`, { creation_id: c.id }, this.token(account), 'Threads reply publish');
    if (!r.id) throw TransientError('Threads reply: not published');
    return { externalId: r.id };
  }

  /** POST /{reply-id}/manage_reply hide=true. */
  async hideComment(account: AccountRef, commentExternalId: string): Promise<void> {
    await this.graph.call('POST', `${commentExternalId}/manage_reply`, { hide: true }, this.token(account), 'Threads hide reply');
  }

  /** DELETE /{threads-media-id} (docs/35 G18). Needs the threads_delete permission on the token. */
  async unpublish(account: AccountRef, externalId: string): Promise<void> {
    await this.graph.call('DELETE', externalId, {}, this.token(account), 'Threads delete');
  }

  async metrics(account: AccountRef, externalId: string): Promise<PostMetrics | null> {
    try {
      const r = await this.graph.call<Parameters<typeof insightValues>[0]>('GET', `${externalId}/insights`, { metric: 'views,likes,replies,reposts,quotes,shares' }, this.token(account), 'Threads insights');
      const v = insightValues(r);
      return { views: v.views ?? 0, likes: v.likes ?? 0, comments: v.replies ?? 0, shares: (v.reposts ?? 0) + (v.quotes ?? 0) + (v.shares ?? 0), watchTimeS: 0, retention: null };
    } catch (e) {
      if (/code 100\b|does not exist/i.test((e as Error).message)) return null;
      throw e;
    }
  }
}
