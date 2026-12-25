// Real Facebook adapter: Reels to a Facebook Page (Graph API video_reels), docs/22 G4, FR-PUB-01/05/06/07.
// Flow (docs/07 §7.3): upload_phase=start (the video id is the durable handle, saved before any bytes) → send the
// file to rupload → upload_phase=finish with video_state=PUBLISHED → poll the video's status until it is live.
//
// - Connect: Facebook's own dialog; the person picks the Page. We keep the PAGE token (it does not expire while the
//   long-lived user token behind it is valid) and the long-lived USER token (as the refresh token) to renew it.
// - Refresh: extend the user token, then read a fresh Page token. A revoked token fails here → needs_reconnect.
// - Daily limit (FR-PUB-07): Meta caps Page Reels per 24 h with no API to read it, so we count our own real Facebook
//   publishes in the last 24 h against `dailyReels` (like the YouTube project quota).
// - Crash recovery: our hidden tag in the description; findByTag looks through the Page's latest Reels.
import { PermanentError, TransientError } from '@cf/shared';
import type { PrismaService } from '../../../platform/platform.module';
import { exchangeLongLived, facebookAuthorizeUrl, facebookUserToken, Graph, insightValues, withGrantedPermissions, type Fetch } from './meta-graph';
import { ENGAGEMENT_SCOPES, richOf, type AccountRef, type Handle, type PlatformAdapter, type PostMetrics, type RemoteComment, type RemoteStatus, type Tokens, type UploadInput } from './platforms';
import { publishError } from './publish-errors';

export const FACEBOOK_SCOPES = ['pages_show_list', 'pages_manage_posts', 'pages_read_engagement', 'publish_video', 'read_insights', 'business_management'];
export interface FacebookConfig { appId: string; appSecret: string; redirectUri: string; version: string; graphBase: string; dailyReels: number }
const DAY = 86_400_000;

interface VideoStatus {
  status?: {
    video_status?: string;
    uploading_phase?: { status?: string };
    processing_phase?: { status?: string };
    publishing_phase?: { status?: string; publish_status?: string };
  };
}

export class FacebookAdapter implements PlatformAdapter {
  readonly platform = 'facebook' as const;
  readonly simulated = false;
  private readonly graph: Graph;

  constructor(private readonly cfg: FacebookConfig, private readonly prisma: PrismaService | null, http: Fetch = fetch) {
    this.graph = new Graph(`${cfg.graphBase}/${cfg.version}`, http);
  }

  authorizeUrl(state: string, opts?: { engagement?: boolean }): string {
    const scopes = opts?.engagement ? [...FACEBOOK_SCOPES, ...ENGAGEMENT_SCOPES.facebook] : FACEBOOK_SCOPES; // docs/38 §3.8
    return facebookAuthorizeUrl({ appId: this.cfg.appId, redirectUri: this.cfg.redirectUri, version: this.cfg.version }, scopes, state);
  }

  private token(account: AccountRef) {
    if (!account.accessToken) throw publishError('reconnect', 'Facebook: no Page token (reconnect the account).');
    return account.accessToken;
  }

  private async pages(userToken: string) {
    const r = await this.graph.call<{ data?: { id: string; name: string; access_token?: string; username?: string }[] }>(
      'GET', 'me/accounts', { fields: 'id,name,access_token,username', limit: 100 }, userToken, 'Facebook Pages');
    return (r.data ?? []).filter((p) => p.access_token);
  }

  async exchangeCode(code: string, hint?: { engagement?: boolean }): Promise<{ tokens: Tokens; externalId: string; displayName: string; handle: string }> {
    const user = await facebookUserToken(this.graph, this.cfg, code, 'Facebook sign-in');
    const page = (await this.pages(user.token))[0];
    if (!page) throw PermanentError('No Facebook Page was shared. Choose a Page you manage on the Facebook screen, then connect again.');
    const scopes = hint?.engagement ? await withGrantedPermissions(this.graph, user.token, FACEBOOK_SCOPES, ENGAGEMENT_SCOPES.facebook) : FACEBOOK_SCOPES;
    return {
      tokens: { accessToken: page.access_token!, refreshToken: user.token, expiresAt: user.expiresAt, scopes },
      externalId: page.id,
      displayName: page.name,
      handle: page.username ? `@${page.username}` : page.id,
    };
  }

  async refresh(account: AccountRef, refreshToken: string | null): Promise<Tokens> {
    if (!refreshToken) throw PermanentError('Facebook: no token to refresh; connect the account again.');
    const user = await exchangeLongLived(this.graph, this.cfg, refreshToken, 'Facebook token refresh');
    const page = (await this.pages(user.token)).find((p) => p.id === account.externalId);
    if (!page) throw publishError('reconnect', 'Facebook: this Page is no longer shared with CreatorFlow; reconnect it.');
    return { accessToken: page.access_token!, refreshToken: user.token, expiresAt: user.expiresAt, scopes: FACEBOOK_SCOPES };
  }

  async limits(account: AccountRef): Promise<{ used: number; max: number | null; resetsAt: Date | null }> {
    if (!this.prisma) return { used: 0, max: this.cfg.dailyReels, resetsAt: null };
    const since = new Date(Date.now() - DAY);
    const r = await this.prisma.$queryRaw<{ n: number; oldest: Date | null }[]>`
      SELECT count(*)::int AS n, min(a.started_at) AS oldest FROM publish_attempts a
      JOIN social_accounts s ON s.id = a.account_id
      WHERE a.platform = 'facebook' AND s.simulated = false AND s.external_id = ${account.externalId}
        AND a.container_id IS NOT NULL AND a.started_at >= ${since}`;
    const n = r[0]?.n ?? 0;
    return { used: n, max: this.cfg.dailyReels, resetsAt: n >= this.cfg.dailyReels && r[0]?.oldest ? new Date(r[0].oldest.getTime() + DAY) : null };
  }

  async startUpload(account: AccountRef): Promise<Handle> {
    const r = await this.graph.call<{ video_id: string; upload_url?: string }>('POST', `${account.externalId}/video_reels`, { upload_phase: 'start' }, this.token(account), 'Facebook Reel start');
    if (!r.video_id) throw TransientError('Facebook Reel start: no video id returned');
    return { uploadUri: r.upload_url ?? `https://rupload.facebook.com/video-upload/${this.cfg.version}/${r.video_id}`, containerId: r.video_id };
  }

  /** video id → caption: Facebook takes the description at "finish", after the upload. */
  private readonly captions = new Map<string, string>();

  async upload(account: AccountRef, handle: Handle, input: UploadInput): Promise<void> {
    await this.graph.rupload(handle.uploadUri!, this.token(account), input.bytes, 'Facebook upload');
    this.captions.set(handle.containerId, input.caption);
  }

  async status(account: AccountRef, handle: Handle): Promise<{ status: RemoteStatus; externalId: string | null }> {
    let r: VideoStatus;
    try {
      r = await this.graph.call<VideoStatus>('GET', handle.containerId, { fields: 'status' }, this.token(account), 'Facebook Reel status');
    } catch (e) {
      if (/code 100\b|does not exist/i.test((e as Error).message)) return { status: 'missing', externalId: null };
      throw e;
    }
    const s = r.status ?? {};
    if (s.video_status === 'error' || s.processing_phase?.status === 'error' || s.uploading_phase?.status === 'error') return { status: 'failed', externalId: null };
    if (s.publishing_phase?.status === 'complete' && s.publishing_phase.publish_status === 'published') return { status: 'published', externalId: handle.containerId };
    if (s.uploading_phase?.status && s.uploading_phase.status !== 'complete') return { status: 'uploading', externalId: null };
    // A Page Reel is processed AFTER "finish" (publish), so a complete upload is ready to finish.
    return { status: 'ready', externalId: null };
  }

  /** `input` (when the publisher passes it) wins over the caption remembered from upload() (lost after a restart). */
  async publish(account: AccountRef, handle: Handle, _opts: { timeoutAfterAccept?: boolean }, input?: Pick<UploadInput, 'caption'>): Promise<{ externalId: string }> {
    const caption = input?.caption ?? this.captions.get(handle.containerId);
    const r = await this.graph.call<{ success?: boolean }>('POST', `${account.externalId}/video_reels`, {
      upload_phase: 'finish', video_id: handle.containerId, video_state: 'PUBLISHED', ...(caption ? { description: caption.slice(0, 2200) } : {}),
    }, this.token(account), 'Facebook Reel publish');
    this.captions.delete(handle.containerId);
    if (r.success === false) throw TransientError('Facebook Reel publish: not accepted yet');
    return { externalId: handle.containerId };
  }

  async findByTag(account: AccountRef, tag: string, since?: Date): Promise<string | null> {
    const hit = await this.graph.scan<{ id: string; description?: string; created_time?: string }>(
      `${account.externalId}/video_reels`, { fields: 'id,description,created_time' }, this.token(account), 'Facebook Reels',
      (v) => !!v.description?.includes(tag), { since, time: (v) => v.created_time });
    return hit?.id ?? null;
  }

  permalink(externalId: string) { return `https://www.facebook.com/reel/${externalId}`; }

  // docs/38 §3.8 Engagement inbox: needs pages_read_user_content + pages_manage_engagement (ENGAGEMENT_SCOPES).
  /** GET /{post-id}/comments, top level, newest first. */
  async comments(account: AccountRef, postExternalId: string, opts: { limit: number }): Promise<RemoteComment[]> {
    const r = await this.graph.call<{ data?: { id: string; message?: string; created_time?: string; from?: { id?: string; name?: string } }[] }>(
      'GET', `${postExternalId}/comments`, { fields: 'id,message,created_time,from{id,name}', filter: 'toplevel', order: 'reverse_chronological', limit: Math.min(100, opts.limit) }, this.token(account), 'Facebook comments');
    return (r.data ?? [])
      .filter((c) => c.from?.id !== account.externalId) // the Page's own comments
      .map((c) => ({ externalId: c.id, parentExternalId: null, authorName: c.from?.name ?? 'Facebook user', authorHandle: null, text: c.message ?? '', publishedAt: c.created_time ? new Date(c.created_time) : new Date() }));
  }

  /** POST /{comment-id}/comments as the Page. */
  async replyToComment(account: AccountRef, commentExternalId: string, text: string): Promise<{ externalId: string }> {
    const r = await this.graph.call<{ id?: string }>('POST', `${commentExternalId}/comments`, { message: text.slice(0, 8000) }, this.token(account), 'Facebook reply');
    if (!r.id) throw TransientError('Facebook reply: no id returned');
    return { externalId: r.id };
  }

  /** POST /{comment-id} is_hidden=true (hidden from everyone but the commenter and their friends). */
  async hideComment(account: AccountRef, commentExternalId: string): Promise<void> {
    await this.graph.call('POST', commentExternalId, { is_hidden: true }, this.token(account), 'Facebook hide comment');
  }

  /** DELETE /{video-id} with the Page token (docs/35 G18). */
  async unpublish(account: AccountRef, externalId: string): Promise<void> {
    await this.graph.call('DELETE', externalId, {}, this.token(account), 'Facebook delete');
  }

  async metrics(account: AccountRef, externalId: string): Promise<PostMetrics | null> {
    try {
      const counts = await this.graph.call<{ likes?: { summary?: { total_count?: number } }; comments?: { summary?: { total_count?: number } } }>(
        'GET', externalId, { fields: 'likes.limit(0).summary(true),comments.limit(0).summary(true)' }, this.token(account), 'Facebook Reel counts');
      let views = 0, avgMs: number | undefined, reach: number | undefined;
      try {
        const ins = insightValues(await this.graph.call<Parameters<typeof insightValues>[0]>('GET', `${externalId}/video_insights`, { metric: 'blue_reels_play_count,fb_reels_total_plays,post_video_avg_time_watched,post_impressions_unique' }, this.token(account), 'Facebook Reel insights'));
        views = ins.fb_reels_total_plays ?? ins.blue_reels_play_count ?? 0;
        avgMs = ins.post_video_avg_time_watched;
        reach = ins.post_impressions_unique;
      } catch { /* insights need read_insights and some delay; counts still help */ }
      return {
        views, likes: counts.likes?.summary?.total_count ?? 0, comments: counts.comments?.summary?.total_count ?? 0, shares: 0,
        watchTimeS: avgMs !== undefined ? Math.round((avgMs / 1000) * views) : 0, retention: null, rich: richOf({ reach: reach ?? null }),
      };
    } catch (e) {
      if (/code 100\b|does not exist/i.test((e as Error).message)) return null;
      throw e;
    }
  }
}
