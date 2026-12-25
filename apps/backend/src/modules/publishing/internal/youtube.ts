// Real YouTube adapter (YouTube Data API v3 + Google OAuth 2.0), the first live platform behind PlatformAdapter.
// Plain fetch, no SDK. Flow (docs/07 §7.3): resumable upload session (durable handle saved before any bytes) → PUT the
// file → poll processing → the video is live with the privacy chosen on the post. The account a person connects is
// the YouTube channel of the Google account THEY pick on Google's own consent screen.
import { PermanentError, TransientError } from '@cf/shared';
import type { PrismaService } from '../../../platform/platform.module';
import type { AccountRef, CoverInput, Handle, PlatformAdapter, PostMetrics, RemoteComment, RemoteStatus, Tokens, UploadInput } from './platforms';
import { ENGAGEMENT_SCOPES } from './platforms';
import { publishError, retryAfterMs, untilPacificMidnightMs } from './publish-errors';

/** 403 reasons that mean "the day's quota is spent" (project quota or the channel's own upload cap), not a bad request. */
const QUOTA_REASONS = new Set(['quotaExceeded', 'dailyLimitExceeded', 'uploadLimitExceeded']);

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/youtube/v3';
const UPLOAD = 'https://www.googleapis.com/upload/youtube/v3/videos';
const THUMBNAILS = 'https://www.googleapis.com/upload/youtube/v3/thumbnails/set';
/** thumbnails.set takes JPEG or PNG up to 2 MB. */
const THUMB_MAX = 2 * 1024 * 1024;
/** upload = post videos; readonly = channel name, video status, statistics, our own uploads list (for recovery). */
export const YOUTUBE_SCOPES = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly', 'https://www.googleapis.com/auth/yt-analytics.readonly'];
const ANALYTICS = 'https://youtubeanalytics.googleapis.com/v2/reports';
const DAY = 86_400_000;

export interface YouTubeConfig { clientId: string; clientSecret: string; redirectUri: string; dailyUploads: number }
type Fetch = typeof fetch;

/** YouTube refuses < and > in titles and descriptions; titles are 1–100 characters. */
const clean = (s: string) => s.replace(/[<>]/g, '');
export const titleOf = (input: Pick<UploadInput, 'title' | 'caption'>) => {
  const first = clean(input.title?.trim() || input.caption.split('\n')[0]!.trim() || 'Untitled');
  return first.length > 100 ? `${first.slice(0, 97)}...` : first;
};

export class YouTubeAdapter implements PlatformAdapter {
  readonly platform = 'youtube' as const;
  readonly simulated = false;
  /** upload id → video id, once the upload completed (saves a status round trip). */
  private readonly videoIds = new Map<string, string>();

  constructor(private readonly cfg: YouTubeConfig, private readonly prisma: PrismaService | null, private readonly http: Fetch = fetch) {}

  /** Google's consent screen: the person chooses the Google account (and so the channel) to connect. */
  authorizeUrl(state: string, opts?: { engagement?: boolean }): string {
    // docs/38 §3.8: youtube.force-ssl (read and reply to comments) only when the workspace turned the Inbox on.
    const scopes = opts?.engagement ? [...YOUTUBE_SCOPES, ...ENGAGEMENT_SCOPES.youtube] : YOUTUBE_SCOPES;
    const q = new URLSearchParams({
      client_id: this.cfg.clientId, redirect_uri: this.cfg.redirectUri, response_type: 'code', scope: scopes.join(' '),
      access_type: 'offline', prompt: 'consent select_account', include_granted_scopes: 'true', state,
    });
    return `${AUTH_URL}?${q}`;
  }

  private async call<T>(url: string, init: RequestInit, what: string): Promise<{ status: number; body: T; headers: Headers }> {
    let res: Response;
    try {
      res = await this.http(url, { ...init, signal: AbortSignal.timeout(init.body instanceof Uint8Array ? 600_000 : 30_000) });
    } catch (e) {
      throw TransientError(`${what}: network error (${(e as Error).name === 'TimeoutError' ? 'timed out' : 'unreachable'})`);
    }
    const text = await res.text();
    let body: unknown = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    if (res.status === 308) return { status: res.status, body: body as T, headers: res.headers }; // resumable: incomplete
    if (!res.ok) {
      const err = (body as { error?: { message?: string; errors?: { reason?: string }[] } | string; error_description?: string } | null) ?? null;
      const reason = typeof err?.error === 'object' ? err.error.errors?.[0]?.reason : undefined;
      const msg = typeof err?.error === 'object' ? err.error.message : err?.error_description ?? (typeof err?.error === 'string' ? err.error : `HTTP ${res.status}`);
      const full = `${what}: ${msg}${reason ? ` (${reason})` : ''}`;
      // Typed publish classes (publish-errors.ts, docs/29 §10.1 #1).
      if (reason && QUOTA_REASONS.has(reason)) throw publishError('quota_hold', `${full}. YouTube's daily quota is used up; posting resumes after it resets (midnight Pacific time).`, untilPacificMidnightMs());
      if (res.status === 429 || res.status >= 500 || reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded' || reason === 'backendError') throw publishError('retry', full, retryAfterMs(res.headers) ?? undefined);
      // 401 on an API call = the access token is no longer accepted; a missing scope = the person unticked a box.
      // (The token endpoint answers 400 invalid_grant for a revoked refresh token: that stays a refusal, below.)
      if ((res.status === 401 && url !== TOKEN_URL) || reason === 'insufficientPermissions' || reason === 'authError') throw publishError('reconnect', `${full}. Reconnect the YouTube account.`);
      throw PermanentError(full); // 400/403 (bad metadata, forbidden), 404
    }
    return { status: res.status, body: body as T, headers: res.headers };
  }

  private auth(account: AccountRef) {
    if (!account.accessToken) throw publishError('reconnect', 'YouTube: no access token (reconnect the account).');
    return { Authorization: `Bearer ${account.accessToken}` };
  }

  private async token(params: Record<string, string>, what: string) {
    const { body } = await this.call<{ access_token: string; refresh_token?: string; expires_in: number; scope?: string }>(TOKEN_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.cfg.clientId, client_secret: this.cfg.clientSecret, ...params }).toString(),
    }, what);
    return body;
  }

  async exchangeCode(code: string): Promise<{ tokens: Tokens; externalId: string; displayName: string; handle: string }> {
    const t = await this.token({ code, grant_type: 'authorization_code', redirect_uri: this.cfg.redirectUri }, 'Google sign-in');
    const scopes = (t.scope ?? '').split(' ').filter(Boolean);
    if (!scopes.includes(YOUTUBE_SCOPES[0]!)) throw PermanentError('Google sign-in: permission to upload videos was not granted. Tick all the boxes on the consent screen.');
    const { body } = await this.call<{ items?: { id: string; snippet: { title: string; customUrl?: string } }[] }>(
      `${API}/channels?part=snippet&mine=true`, { headers: { Authorization: `Bearer ${t.access_token}` } }, 'YouTube channel');
    const ch = body.items?.[0];
    if (!ch) throw PermanentError('This Google account has no YouTube channel. Create one at youtube.com, then connect again.');
    return {
      tokens: { accessToken: t.access_token, refreshToken: t.refresh_token ?? null, expiresAt: new Date(Date.now() + t.expires_in * 1000), scopes },
      externalId: ch.id,
      displayName: ch.snippet.title,
      handle: ch.snippet.customUrl ? (ch.snippet.customUrl.startsWith('@') ? ch.snippet.customUrl : `@${ch.snippet.customUrl}`) : ch.id,
    };
  }

  /** Google returns a new access token only; the refresh token stays the same (revoked → invalid_grant → reconnect). */
  async refresh(_account: AccountRef, refreshToken: string | null): Promise<Tokens> {
    if (!refreshToken) throw PermanentError('YouTube: no refresh token; connect the account again.');
    const t = await this.token({ refresh_token: refreshToken, grant_type: 'refresh_token' }, 'YouTube token refresh');
    return { accessToken: t.access_token, refreshToken, expiresAt: new Date(Date.now() + t.expires_in * 1000), scopes: (t.scope ?? YOUTUBE_SCOPES.join(' ')).split(' ') };
  }

  /**
   * Uploads per day are capped by the Google project's quota (shared by every connected channel), so count our real
   * YouTube upload sessions of the last 24 h across all accounts.
   */
  async limits(): Promise<{ used: number; max: number | null; resetsAt: Date | null }> {
    if (!this.prisma) return { used: 0, max: this.cfg.dailyUploads, resetsAt: null };
    const since = new Date(Date.now() - DAY);
    const r = await this.prisma.$queryRaw<{ n: number; oldest: Date | null }[]>`
      SELECT count(*)::int AS n, min(a.started_at) AS oldest FROM publish_attempts a
      JOIN social_accounts s ON s.id = a.account_id
      WHERE a.platform = 'youtube' AND s.simulated = false AND a.container_id IS NOT NULL AND a.started_at >= ${since}`;
    const n = r[0]?.n ?? 0;
    return { used: n, max: this.cfg.dailyUploads, resetsAt: r[0]?.oldest ? new Date(r[0].oldest.getTime() + DAY) : null };
  }

  /** Starts a resumable upload session; its URL (valid about a week) is the durable handle saved before any bytes. */
  async startUpload(account: AccountRef, input: UploadInput): Promise<Handle> {
    const privacy = input.visibility === 'private' ? 'private' : input.visibility === 'unlisted' ? 'unlisted' : 'public';
    const meta = {
      snippet: { title: titleOf(input), description: clean(input.caption).slice(0, 5000), categoryId: '22' },
      status: { privacyStatus: privacy, selfDeclaredMadeForKids: false, containsSyntheticMedia: input.synthetic },
    };
    const { headers } = await this.call(`${UPLOAD}?uploadType=resumable&part=snippet,status`, {
      method: 'POST',
      headers: { ...this.auth(account), 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'video/mp4', 'X-Upload-Content-Length': String(input.bytes.length) },
      body: JSON.stringify(meta),
    }, 'YouTube upload session');
    const uri = headers.get('location');
    if (!uri) throw TransientError('YouTube upload session: no upload URL returned');
    return { uploadUri: uri, containerId: new URL(uri).searchParams.get('upload_id') ?? uri.slice(-40) };
  }

  async upload(account: AccountRef, handle: Handle, input: UploadInput): Promise<void> {
    const { status, body } = await this.call<{ id?: string }>(handle.uploadUri!, {
      method: 'PUT', headers: { ...this.auth(account), 'Content-Type': 'video/mp4', 'Content-Length': String(input.bytes.length) }, body: new Uint8Array(input.bytes),
    }, 'YouTube upload');
    if (status === 308) throw TransientError('YouTube upload: incomplete, will resume');
    if (body?.id) this.videoIds.set(handle.containerId, body.id);
  }

  /** The finished upload's video id: asking the session URL for its status returns the video once it is complete. */
  private async videoId(account: AccountRef, handle: Handle): Promise<string | 'incomplete' | 'expired'> {
    const known = this.videoIds.get(handle.containerId);
    if (known) return known;
    try {
      const { status, body } = await this.call<{ id?: string }>(handle.uploadUri!, { method: 'PUT', headers: { ...this.auth(account), 'Content-Range': 'bytes */*', 'Content-Length': '0' } }, 'YouTube upload status');
      if (status === 308 || !body?.id) return 'incomplete';
      this.videoIds.set(handle.containerId, body.id);
      return body.id;
    } catch (e) {
      if (/HTTP 404|HTTP 410|not found/i.test((e as Error).message)) return 'expired';
      throw e;
    }
  }

  async status(account: AccountRef, handle: Handle): Promise<{ status: RemoteStatus; externalId: string | null }> {
    const id = await this.videoId(account, handle);
    if (id === 'incomplete') return { status: 'uploading', externalId: null };
    if (id === 'expired') return { status: 'expired', externalId: null };
    const { body } = await this.call<{ items?: { status: { uploadStatus: string } }[] }>(`${API}/videos?part=status&id=${encodeURIComponent(id)}`, { headers: this.auth(account) }, 'YouTube video status');
    const s = body.items?.[0]?.status.uploadStatus;
    if (!s) return { status: 'missing', externalId: null }; // deleted on YouTube
    const map: Record<string, RemoteStatus> = { uploaded: 'processing', processed: 'ready', failed: 'failed', rejected: 'failed', deleted: 'missing' };
    return { status: map[s] ?? 'processing', externalId: id };
  }

  /** On YouTube the upload itself publishes (with the post's privacy); "publish" returns the live video id. */
  async publish(account: AccountRef, handle: Handle): Promise<{ externalId: string }> {
    const id = await this.videoId(account, handle);
    if (id === 'incomplete' || id === 'expired') throw TransientError(`YouTube publish: upload ${id}`);
    return { externalId: id };
  }

  /** Recovery after a crash: look through the channel's latest uploads for our hidden tag in the description. */
  async findByTag(account: AccountRef, tag: string, since?: Date): Promise<string | null> {
    const ch = await this.call<{ items?: { contentDetails: { relatedPlaylists: { uploads: string } } }[] }>(`${API}/channels?part=contentDetails&mine=true`, { headers: this.auth(account) }, 'YouTube channel');
    const uploads = ch.body.items?.[0]?.contentDetails.relatedPlaylists.uploads;
    if (!uploads) return null;
    // docs/29 B12: page back until the uploads are older than the attempt (an hour of slack), at most 6 pages (1 unit each).
    const floor = since ? since.getTime() - 3600_000 : null;
    let pageToken = '';
    for (let page = 0; page < 6; page++) {
      const list = await this.call<{ nextPageToken?: string; items?: { snippet: { description?: string; publishedAt?: string; resourceId: { videoId: string } } }[] }>(
        `${API}/playlistItems?part=snippet&maxResults=50&playlistId=${encodeURIComponent(uploads)}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`, { headers: this.auth(account) }, 'YouTube uploads');
      for (const i of list.body.items ?? []) {
        if (i.snippet.description?.includes(tag)) return i.snippet.resourceId.videoId;
        if (floor !== null && i.snippet.publishedAt && Date.parse(i.snippet.publishedAt) < floor) return null;
      }
      if (!list.body.nextPageToken) return null;
      pageToken = list.body.nextPageToken;
    }
    return null;
  }

  permalink(externalId: string) { return `https://www.youtube.com/shorts/${externalId}`; }

  /**
   * docs/38 §3.7: thumbnails.set with the post's cover picture (allowed with the youtube.upload scope; the channel must
   * be allowed custom thumbnails, i.e. phone-verified). On Shorts the cover shows in search, on the channel page and in
   * shared links; the Shorts feed itself plays the video.
   */
  async setCover(account: AccountRef, externalId: string, cover: CoverInput): Promise<void> {
    if (!/^image\/(jpeg|png)$/.test(cover.mime)) throw PermanentError('YouTube cover: only JPEG or PNG pictures can be used.');
    if (cover.bytes.length > THUMB_MAX) throw PermanentError('YouTube cover: the picture is over 2 MB.');
    await this.call(`${THUMBNAILS}?videoId=${encodeURIComponent(externalId)}&uploadType=media`, {
      method: 'POST', headers: { ...this.auth(account), 'Content-Type': cover.mime, 'Content-Length': String(cover.bytes.length) }, body: new Uint8Array(cover.bytes),
    }, 'YouTube cover');
  }

  // docs/38 §3.8 Engagement inbox: needs youtube.force-ssl on the token (ENGAGEMENT_SCOPES), else insufficientPermissions.
  /** commentThreads.list for one video: top-level comments, newest first (1 quota unit per page of 100). */
  async comments(account: AccountRef, postExternalId: string, opts: { limit: number }): Promise<RemoteComment[]> {
    const q = new URLSearchParams({ part: 'snippet', videoId: postExternalId, maxResults: String(Math.min(100, opts.limit)), order: 'time', textFormat: 'plainText' });
    const { body } = await this.call<{ items?: { id: string; snippet: { topLevelComment: { id: string; snippet: { authorDisplayName?: string; authorChannelUrl?: string; textDisplay?: string; textOriginal?: string; publishedAt: string } } } }[] }>(
      `${API}/commentThreads?${q}`, { headers: this.auth(account) }, 'YouTube comments');
    return (body.items ?? []).map((t) => {
      const c = t.snippet.topLevelComment;
      const handle = c.snippet.authorChannelUrl?.match(/\/(@[^/?#]+)/)?.[1] ?? null;
      return { externalId: c.id, parentExternalId: null, authorName: c.snippet.authorDisplayName || handle || 'YouTube viewer', authorHandle: handle, text: c.snippet.textOriginal ?? c.snippet.textDisplay ?? '', publishedAt: new Date(c.snippet.publishedAt) };
    });
  }

  /** comments.insert with parentId: a public reply from the channel (50 quota units). */
  async replyToComment(account: AccountRef, commentExternalId: string, text: string): Promise<{ externalId: string }> {
    const { body } = await this.call<{ id?: string }>(`${API}/comments?part=snippet`, {
      method: 'POST', headers: { ...this.auth(account), 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ snippet: { parentId: commentExternalId, textOriginal: text.slice(0, 10_000) } }),
    }, 'YouTube reply');
    if (!body?.id) throw TransientError('YouTube reply: no id returned');
    return { externalId: body.id };
  }

  /** comments.setModerationStatus heldForReview: hidden from the public, still recoverable in YouTube Studio. */
  async hideComment(account: AccountRef, commentExternalId: string): Promise<void> {
    await this.call(`${API}/comments/setModerationStatus?id=${encodeURIComponent(commentExternalId)}&moderationStatus=heldForReview`, { method: 'POST', headers: this.auth(account) }, 'YouTube hide comment');
  }

  /**
   * Lifetime counters from the Data API (views, likes, comments), then, when the channel granted yt-analytics.readonly,
   * the YouTube Analytics numbers docs/29 §9.1 learns from: engaged views, average view %, watch time, shares,
   * subscribers gained and the audienceWatchRatio retention curve. Analytics is best effort: without the scope (or
   * before YouTube has processed the video) the counters still arrive.
   */
  /** videos.delete (docs/35 G18). Needs the youtube.force-ssl scope; without it YouTube answers insufficientPermissions. */
  async unpublish(account: AccountRef, externalId: string): Promise<void> {
    await this.call(`${API}/videos?id=${encodeURIComponent(externalId)}`, { method: 'DELETE', headers: this.auth(account) }, 'YouTube delete');
  }

  async metrics(account: AccountRef, externalId: string): Promise<PostMetrics | null> {
    const { body } = await this.call<{ items?: { statistics: { viewCount?: string; likeCount?: string; commentCount?: string } }[] }>(
      `${API}/videos?part=statistics&id=${encodeURIComponent(externalId)}`, { headers: this.auth(account) }, 'YouTube statistics');
    const st = body.items?.[0]?.statistics;
    if (!st) return null;
    const base: PostMetrics = { views: Number(st.viewCount ?? 0), likes: Number(st.likeCount ?? 0), comments: Number(st.commentCount ?? 0), shares: 0, watchTimeS: 0, retention: null };
    const a = await this.analytics(account, externalId).catch(() => null);
    return a ? { ...base, ...a } : base;
  }

  private async report(account: AccountRef, externalId: string, params: Record<string, string>) {
    const q = new URLSearchParams({ ids: 'channel==MINE', startDate: '2020-01-01', endDate: new Date().toISOString().slice(0, 10), filters: `video==${externalId}`, ...params });
    const { body } = await this.call<{ columnHeaders?: { name: string }[]; rows?: (number | string)[][] }>(`${ANALYTICS}?${q}`, { headers: this.auth(account) }, 'YouTube Analytics');
    return { cols: (body.columnHeaders ?? []).map((c) => c.name), rows: body.rows ?? [] };
  }

  private async analytics(account: AccountRef, externalId: string): Promise<Partial<PostMetrics> | null> {
    const core = 'averageViewPercentage,estimatedMinutesWatched,shares,subscribersGained';
    // engagedViews is newer than the rest of the API: ask for it, and fall back without it if the project lacks it.
    const r = await this.report(account, externalId, { metrics: `engagedViews,${core}` }).catch(() => this.report(account, externalId, { metrics: core }));
    const row = r.rows[0];
    if (!row) return null;
    const v = (name: string) => { const i = r.cols.indexOf(name); return i >= 0 && row[i] !== undefined ? Number(row[i]) : null; };
    // Retention: audienceWatchRatio at 100 points of the video, kept as 10 points in percent like the other platforms.
    let retention: number[] | null = null;
    try {
      const c = await this.report(account, externalId, { dimensions: 'elapsedVideoTimeRatio', metrics: 'audienceWatchRatio', sort: 'elapsedVideoTimeRatio' });
      const ratio = c.cols.indexOf('audienceWatchRatio');
      const pts = c.rows.map((x) => Number(x[ratio]));
      if (pts.length >= 10) retention = Array.from({ length: 10 }, (_, i) => Math.round(Math.min(1, pts[Math.floor((i * pts.length) / 10)]!) * 100));
    } catch { /* the curve needs enough views; the rest still counts */ }
    const minutes = v('estimatedMinutesWatched');
    return {
      shares: v('shares') ?? 0,
      watchTimeS: minutes !== null ? Math.round(minutes * 60) : 0,
      retention,
      rich: { engagedViews: v('engagedViews'), avgViewPct: v('averageViewPercentage'), follows: v('subscribersGained') },
    };
  }
}
