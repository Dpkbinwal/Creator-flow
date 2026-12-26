// Real Instagram adapter: Reels to an Instagram professional account (Instagram Graph API with Facebook Login),
// docs/22 G4, FR-PUB-01/05/06/07. Flow (docs/07 §7.3): create a REELS container with resumable upload (its id is the
// durable handle, saved before any bytes) → send the file to rupload → poll the container → media_publish.
//
// - Connect: Facebook's own dialog; the person picks the Facebook Page whose linked Instagram professional account
//   we publish to. Without a linked IG account the connection is refused with a clear message.
// - Tokens: a long-lived user token (about 60 days). Refresh = exchange it again before it expires; a revoked token
//   fails the refresh, so the account becomes needs_reconnect (FR-PUB-08).
// - Daily limit (FR-PUB-07): read at runtime from /content_publishing_limit, not assumed.
// - Crash recovery: our hidden tag in the caption; findByTag looks through the account's latest media.
// - AI label: the Graph API has no "AI info" field for Reels; Meta labels from C2PA/IPTC metadata. Our label is not
//   sent here yet (docs/22 G4 open item).
import { PermanentError, TransientError } from '@cf/shared';
import { exchangeLongLived, facebookAuthorizeUrl, facebookUserToken, Graph, insightValues, withGrantedPermissions, type Fetch } from './meta-graph';
import { ENGAGEMENT_SCOPES, richOf, type AccountRef, type Handle, type PlatformAdapter, type PostMetrics, type RemoteComment, type RemoteStatus, type Tokens, type UploadInput } from './platforms';
import { publishError } from './publish-errors';

export const INSTAGRAM_SCOPES = ['instagram_basic', 'instagram_content_publish', 'instagram_manage_insights', 'pages_show_list', 'pages_read_engagement', 'business_management'];
export interface InstagramConfig { appId: string; appSecret: string; redirectUri: string; version: string; graphBase: string }

export class InstagramAdapter implements PlatformAdapter {
  readonly platform = 'instagram' as const;
  readonly simulated = false;
  private readonly graph: Graph;
  /** media id → public permalink, filled by publish/findByTag (the publisher asks right after publishing). */
  private readonly links = new Map<string, string>();

  constructor(private readonly cfg: InstagramConfig, http: Fetch = fetch) {
    this.graph = new Graph(`${cfg.graphBase}/${cfg.version}`, http);
  }

  authorizeUrl(state: string, opts?: { engagement?: boolean }): string {
    const scopes = opts?.engagement ? [...INSTAGRAM_SCOPES, ...ENGAGEMENT_SCOPES.instagram] : INSTAGRAM_SCOPES; // docs/38 §3.8
    return facebookAuthorizeUrl({ appId: this.cfg.appId, redirectUri: this.cfg.redirectUri, version: this.cfg.version }, scopes, state);
  }

  private token(account: AccountRef) {
    if (!account.accessToken) throw publishError('reconnect', 'Instagram: no access token (reconnect the account).');
    return account.accessToken;
  }

  async exchangeCode(code: string, hint?: { engagement?: boolean }): Promise<{ tokens: Tokens; externalId: string; displayName: string; handle: string }> {
    const user = await facebookUserToken(this.graph, this.cfg, code, 'Facebook sign-in');
    const pages = await this.graph.call<{ data?: { id: string; name: string; instagram_business_account?: { id: string; username?: string; name?: string } }[] }>(
      'GET', 'me/accounts', { fields: 'id,name,instagram_business_account{id,username,name}', limit: 100 }, user.token, 'Facebook Pages');
    const page = pages.data?.find((p) => p.instagram_business_account?.id);
    if (!page) throw PermanentError('No Instagram professional account is linked to a Facebook Page you chose. Link the Instagram account to the Page in Meta Business Suite, then connect again.');
    const ig = page.instagram_business_account!;
    const scopes = hint?.engagement ? await withGrantedPermissions(this.graph, user.token, INSTAGRAM_SCOPES, ENGAGEMENT_SCOPES.instagram) : INSTAGRAM_SCOPES;
    return {
      tokens: { accessToken: user.token, refreshToken: user.token, expiresAt: user.expiresAt, scopes },
      externalId: ig.id,
      displayName: ig.name || ig.username || page.name,
      handle: ig.username ? `@${ig.username}` : ig.id,
    };
  }

  /** A long-lived token is extended by exchanging it again while it is still valid. */
  async refresh(_account: AccountRef, refreshToken: string | null): Promise<Tokens> {
    if (!refreshToken) throw PermanentError('Instagram: no token to refresh; connect the account again.');
    const t = await exchangeLongLived(this.graph, this.cfg, refreshToken, 'Instagram token refresh');
    return { accessToken: t.token, refreshToken: t.token, expiresAt: t.expiresAt, scopes: INSTAGRAM_SCOPES };
  }

  async limits(account: AccountRef): Promise<{ used: number; max: number | null; resetsAt: Date | null }> {
    const r = await this.graph.call<{ data?: { quota_usage?: number; config?: { quota_total?: number; quota_duration?: number } }[] }>(
      'GET', `${account.externalId}/content_publishing_limit`, { fields: 'config,quota_usage' }, this.token(account), 'Instagram publishing limit');
    const d = r.data?.[0];
    return { used: d?.quota_usage ?? 0, max: d?.config?.quota_total ?? null, resetsAt: null };
  }

  async startUpload(account: AccountRef, input: UploadInput): Promise<Handle> {
    const r = await this.graph.call<{ id: string; uri?: string }>('POST', `${account.externalId}/media`, {
      media_type: 'REELS', upload_type: 'resumable', caption: input.caption.slice(0, 2200), share_to_feed: true,
      // docs/38 §3.7: the post's cover picture (a public URL Meta fetches); without one Instagram uses the first frame.
      cover_url: input.coverUrl ?? undefined,
    }, this.token(account), 'Instagram container');
    if (!r.id) throw TransientError('Instagram container: no id returned');
    return { uploadUri: r.uri ?? `https://rupload.facebook.com/ig-api-upload/${this.cfg.version}/${r.id}`, containerId: r.id };
  }

  async upload(account: AccountRef, handle: Handle, input: UploadInput): Promise<void> {
    await this.graph.rupload(handle.uploadUri!, this.token(account), input.bytes, 'Instagram upload');
  }

  async status(account: AccountRef, handle: Handle): Promise<{ status: RemoteStatus; externalId: string | null }> {
    let r: { status_code?: string };
    try {
      r = await this.graph.call<{ status_code?: string }>('GET', handle.containerId, { fields: 'status_code' }, this.token(account), 'Instagram container status');
    } catch (e) {
      if (/code 100\b|does not exist/i.test((e as Error).message)) return { status: 'missing', externalId: null };
      throw e;
    }
    const map: Record<string, RemoteStatus> = { IN_PROGRESS: 'processing', FINISHED: 'ready', PUBLISHED: 'published', ERROR: 'failed', EXPIRED: 'expired' };
    return { status: map[r.status_code ?? ''] ?? 'processing', externalId: null };
  }

  async publish(account: AccountRef, handle: Handle): Promise<{ externalId: string }> {
    const r = await this.graph.call<{ id: string }>('POST', `${account.externalId}/media_publish`, { creation_id: handle.containerId }, this.token(account), 'Instagram publish');
    await this.rememberLink(account, r.id);
    return { externalId: r.id };
  }

  private async rememberLink(account: AccountRef, mediaId: string) {
    try {
      const m = await this.graph.call<{ permalink?: string }>('GET', mediaId, { fields: 'permalink' }, this.token(account), 'Instagram permalink');
      if (m.permalink) this.links.set(mediaId, m.permalink);
    } catch { /* the post is live either way; the link falls back to the profile */ }
  }

  async findByTag(account: AccountRef, tag: string, since?: Date): Promise<string | null> {
    const hit = await this.graph.scan<{ id: string; caption?: string; permalink?: string; timestamp?: string }>(
      `${account.externalId}/media`, { fields: 'id,caption,permalink,timestamp' }, this.token(account), 'Instagram media',
      (m) => !!m.caption?.includes(tag), { since, time: (m) => m.timestamp });
    if (hit?.permalink) this.links.set(hit.id, hit.permalink);
    return hit?.id ?? null;
  }

  permalink(externalId: string) { return this.links.get(externalId) ?? 'https://www.instagram.com/'; }

  // docs/38 §3.8 Engagement inbox: needs instagram_manage_comments (ENGAGEMENT_SCOPES) on the token.
  /** GET /{media-id}/comments: top-level comments (the account's own replies are filtered out by the caller). */
  async comments(account: AccountRef, postExternalId: string, opts: { limit: number }): Promise<RemoteComment[]> {
    const r = await this.graph.call<{ data?: { id: string; text?: string; username?: string; timestamp?: string; from?: { id?: string; username?: string } }[] }>(
      'GET', `${postExternalId}/comments`, { fields: 'id,text,username,timestamp,from{id,username}', limit: Math.min(50, opts.limit) }, this.token(account), 'Instagram comments');
    return (r.data ?? []).map((c) => {
      const user = c.from?.username ?? c.username ?? null;
      return { externalId: c.id, parentExternalId: null, authorName: user ?? 'Instagram user', authorHandle: user ? `@${user}` : null, text: c.text ?? '', publishedAt: c.timestamp ? new Date(c.timestamp) : new Date() };
    });
  }

  /** POST /{comment-id}/replies. */
  async replyToComment(account: AccountRef, commentExternalId: string, text: string): Promise<{ externalId: string }> {
    const r = await this.graph.call<{ id?: string }>('POST', `${commentExternalId}/replies`, { message: text.slice(0, 2200) }, this.token(account), 'Instagram reply');
    if (!r.id) throw TransientError('Instagram reply: no id returned');
    return { externalId: r.id };
  }

  /** POST /{comment-id} hide=true (the commenter still sees it; nobody else does). */
  async hideComment(account: AccountRef, commentExternalId: string): Promise<void> {
    await this.graph.call('POST', commentExternalId, { hide: true }, this.token(account), 'Instagram hide comment');
  }

  async metrics(account: AccountRef, externalId: string): Promise<PostMetrics | null> {
    try {
      const r = await this.graph.call<Parameters<typeof insightValues>[0]>('GET', `${externalId}/insights`, { metric: 'views,likes,comments,shares' }, this.token(account), 'Instagram insights');
      const v = insightValues(r);
      // docs/29 §9.1: reel metrics in a second, best-effort call (a non-reel or a young post refuses them).
      let reel: Record<string, number> = {};
      try {
        reel = insightValues(await this.graph.call<Parameters<typeof insightValues>[0]>('GET', `${externalId}/insights`, { metric: 'reach,saved,ig_reels_avg_watch_time,reels_skip_rate' }, this.token(account), 'Instagram reel insights'));
      } catch { /* counters still count */ }
      const views = v.views ?? 0;
      const avgMs = reel.ig_reels_avg_watch_time; // milliseconds per play
      const skip = reel.reels_skip_rate; // percent
      return {
        views, likes: v.likes ?? 0, comments: v.comments ?? 0, shares: v.shares ?? 0, watchTimeS: avgMs !== undefined ? Math.round((avgMs / 1000) * views) : 0, retention: null,
        rich: richOf({ reach: reel.reach ?? null, saves: reel.saved ?? null, skipRate: skip !== undefined ? Math.round((skip > 1 ? skip / 100 : skip) * 1000) / 1000 : null }),
      };
    } catch (e) {
      if (/code 100\b|does not exist/i.test((e as Error).message)) return null; // deleted on Instagram
      throw e;
    }
  }
}
