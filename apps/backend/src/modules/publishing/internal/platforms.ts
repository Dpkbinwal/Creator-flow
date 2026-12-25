// Platform adapters (docs/06 §7, docs/07 §7.3). Every platform follows the same shape: start an upload session or
// container (a durable handle we save BEFORE sending bytes), upload, wait for processing, publish, and — for
// recovery — look a post up by its handle or by our hidden tag. Real adapters need app credentials (later);
// the simulated ones below behave like the real APIs and keep their own records, so crash tests can count posts.
import { randomBytes } from 'crypto';
import { PLATFORM_RULES, PermanentError, TransientError, type RichMetrics, type SocialPlatform } from '@cf/shared';
import type { PrismaService } from '../../../platform/platform.module';

export interface AccountRef {
  platform: SocialPlatform; externalId: string; displayName: string; simConfig: SimConfig | null;
  /** Live adapters only: a fresh access token (AccountsService.accessToken), never stored on the ref. */
  accessToken?: string | null;
}
export interface SimConfig { dailyLimit?: number; refreshFails?: boolean; processingMs?: number; deleteFails?: boolean; coverFails?: boolean }
export interface Tokens { accessToken: string; refreshToken: string | null; expiresAt: Date; scopes: string[] }
/** `synthetic`: set the platform's AI-content label (YouTube "altered or synthetic content", Meta "AI info"). */
export interface UploadInput {
  tag: string; title: string | null; caption: string; assetId: string; bytes: Buffer; visibility: string; synthetic: boolean;
  /** docs/38 §3.7: a public URL of the post's cover picture, for platforms that take it with the media (Instagram Reels `cover_url`). */
  coverUrl?: string | null;
}
/** docs/38 §3.7: the post's cover picture, for platforms that set it after the upload (YouTube thumbnails.set). */
export interface CoverInput { assetId: string; bytes: Buffer; mime: string }
export interface Handle { uploadUri: string | null; containerId: string }
export type RemoteStatus = 'uploading' | 'processing' | 'ready' | 'published' | 'expired' | 'failed' | 'missing';

export interface PlatformAdapter {
  readonly platform: SocialPlatform;
  readonly simulated: boolean;
  /** `hint.engagement`: the consent screen also asked for ENGAGEMENT_SCOPES (docs/38 §3.8); report the ones granted. */
  exchangeCode(code: string, hint: { clientName: string; clientId: string; engagement?: boolean }): Promise<{ tokens: Tokens; externalId: string; displayName: string; handle: string }>;
  refresh(account: AccountRef, refreshToken: string | null): Promise<Tokens>;
  /** Posts used / allowed in the current 24 h window (IG `content_publishing_limit`, Pages Reels cap, YouTube quota). */
  limits(account: AccountRef): Promise<{ used: number; max: number | null; resetsAt: Date | null }>;
  startUpload(account: AccountRef, input: UploadInput): Promise<Handle>;
  upload(account: AccountRef, handle: Handle, input: UploadInput): Promise<void>;
  status(account: AccountRef, handle: Handle): Promise<{ status: RemoteStatus; externalId: string | null }>;
  /** `post.caption` (with the hidden tag) for platforms that take the text at publish time (Facebook Reels). */
  publish(account: AccountRef, handle: Handle, opts: { timeoutAfterAccept?: boolean }, post?: Pick<UploadInput, 'caption'>): Promise<{ externalId: string }>;
  /** The platform's own consent screen (live adapters). Absent = the simulated consent page. */
  authorizeUrl?(state: string, opts?: { engagement?: boolean }): string;
  /** Our hidden tag in the caption → the live post id. `since` = when the attempt started (bounds the scan, docs/29 B12). */
  findByTag(account: AccountRef, tag: string, since?: Date): Promise<string | null>;
  permalink(externalId: string): string;
  /** Lifetime totals of a live post as of the end of a UTC day (or now, for today). null = the post is gone. */
  metrics(account: AccountRef, externalId: string, dayEnd: Date): Promise<PostMetrics | null>;
  /** Delete a live post (docs/35 G18). Absent = the platform's API cannot delete posts (Instagram). */
  unpublish?(account: AccountRef, externalId: string): Promise<void>;
  /**
   * docs/38 §3.7: set the cover of a live post from a picture (YouTube thumbnails.set). Absent = the platform takes the
   * cover with the upload (Instagram `cover_url`) or its API has no cover call (Facebook Reels, Threads).
   */
  setCover?(account: AccountRef, externalId: string, cover: CoverInput): Promise<void>;
  // docs/38 §3.8 Engagement inbox (live adapters; they need the optional ENGAGEMENT_SCOPES on the token):
  /** Top-level comments on a live post, newest first (at most `limit`). */
  comments?(account: AccountRef, postExternalId: string, opts: { limit: number }): Promise<RemoteComment[]>;
  /** Posts a public reply under a comment; returns the reply's id on the platform. */
  replyToComment?(account: AccountRef, commentExternalId: string, text: string): Promise<{ externalId: string }>;
  /** Hides a comment on the platform (reversible there). */
  hideComment?(account: AccountRef, commentExternalId: string): Promise<void>;
}
export interface PostMetrics { views: number; likes: number; comments: number; shares: number; watchTimeS: number; retention: number[] | null; rich?: RichMetrics }
/** docs/38 §3.8: one comment as a platform returns it. */
export interface RemoteComment { externalId: string; parentExternalId: string | null; authorName: string; authorHandle: string | null; text: string; publishedAt: Date }

/**
 * docs/38 §3.8: the OPTIONAL "engagement" permissions (read comments, reply, hide), asked for on the consent screen
 * only when the workspace has turned the Inbox on, so existing connect flows are unchanged. Each one needs the
 * platform's app review before it works for accounts outside the developer's own (YouTube: OAuth verification of a
 * sensitive scope; Meta: App Review of the permission; Threads: App Review).
 */
export const ENGAGEMENT_SCOPES: Record<SocialPlatform, string[]> = {
  youtube: ['https://www.googleapis.com/auth/youtube.force-ssl'],
  instagram: ['instagram_manage_comments'],
  facebook: ['pages_read_user_content', 'pages_manage_engagement'],
  threads: ['threads_read_replies', 'threads_manage_replies'],
};
/** Google returns full scope URLs, the simulator and Meta short names: compare the last path segment. */
const scopeName = (s: string) => s.split('/').pop()!;
export const isEngagementScope = (platform: SocialPlatform, scope: string) => ENGAGEMENT_SCOPES[platform].some((s) => scopeName(s) === scopeName(scope));
/** The account's token carries every engagement permission of its platform. */
export const hasEngagementScope = (platform: SocialPlatform, scopes: string[]) => ENGAGEMENT_SCOPES[platform].every((s) => scopes.some((g) => scopeName(g) === scopeName(s)));

const SCOPES: Record<SocialPlatform, string[]> = {
  youtube: ['youtube.upload', 'youtube.readonly', 'yt-analytics.readonly'],
  instagram: ['instagram_basic', 'instagram_content_publish'],
  facebook: ['pages_manage_posts', 'pages_read_engagement'],
  threads: ['threads_basic', 'threads_content_publish'],
};
const ID_PREFIX: Record<SocialPlatform, string> = { youtube: 'yt', instagram: 'ig', facebook: 'fb', threads: 'th' };
const rid = (n = 9) => randomBytes(n).toString('base64url');
const DAY = 86_400_000;

/**
 * A simulated platform backed by `sim_platform_posts`. Container → uploaded → processing → ready → published, like
 * IG containers / YouTube resumable uploads. Posting twice is possible here exactly as on the real platforms, so the
 * idempotency of OUR state machine is what keeps "one post" true (CH-09, TC-PUB-04).
 */
export class SimulatedPlatform implements PlatformAdapter {
  readonly simulated = true;
  constructor(readonly platform: SocialPlatform, private readonly prisma: PrismaService, private readonly publicBase: string) {}

  async exchangeCode(code: string, hint: { clientName: string; clientId: string; engagement?: boolean }) {
    if (!code.startsWith('sim-')) throw PermanentError('The platform rejected the authorization code.');
    const slug = hint.clientName.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 18) || 'client';
    const scopes = hint.engagement ? [...SCOPES[this.platform], ...ENGAGEMENT_SCOPES[this.platform].map((s) => s.split('/').pop()!)] : SCOPES[this.platform];
    return {
      tokens: { accessToken: `sim-at-${rid(18)}`, refreshToken: `sim-rt-${rid(18)}`, expiresAt: new Date(Date.now() + 3600_000), scopes },
      externalId: `sim-${ID_PREFIX[this.platform]}-${hint.clientId.replace(/-/g, '')}`,
      displayName: `${hint.clientName} · ${PLATFORM_RULES[this.platform].name}`,
      handle: `@${slug}`,
    };
  }

  async refresh(account: AccountRef, refreshToken: string | null): Promise<Tokens> {
    if (account.simConfig?.refreshFails || !refreshToken) throw PermanentError('invalid_grant: the refresh token was revoked or has expired.');
    return { accessToken: `sim-at-${rid(18)}`, refreshToken, expiresAt: new Date(Date.now() + 3600_000), scopes: SCOPES[this.platform] };
  }

  async limits(account: AccountRef) {
    const max = account.simConfig?.dailyLimit ?? PLATFORM_RULES[this.platform].dailyLimit;
    const since = new Date(Date.now() - DAY);
    const recent = await this.prisma.simPlatformPost.findMany({ where: { platform: this.platform, accountExternalId: account.externalId, status: 'published', publishedAt: { gte: since } }, orderBy: { publishedAt: 'asc' }, select: { publishedAt: true } });
    const resetsAt = recent.length && max !== null && recent.length >= max ? new Date(recent[0]!.publishedAt!.getTime() + DAY) : null;
    return { used: recent.length, max, resetsAt };
  }

  async startUpload(account: AccountRef, input: UploadInput): Promise<Handle> {
    const containerId = `${ID_PREFIX[this.platform]}c_${rid()}`;
    await this.prisma.simPlatformPost.create({ data: { platform: this.platform, accountExternalId: account.externalId, containerId, tag: input.tag, title: input.title, caption: input.caption, assetId: input.assetId, synthetic: input.synthetic, status: 'container' } });
    return { containerId, uploadUri: this.platform === 'youtube' ? `${this.publicBase}/sim-upload/${containerId}` : null };
  }

  async upload(_account: AccountRef, handle: Handle, input: UploadInput) {
    if (!input.bytes.length) throw PermanentError('The platform rejected an empty file.');
    const r = await this.prisma.simPlatformPost.updateMany({ where: { containerId: handle.containerId, status: { in: ['container', 'uploaded'] } }, data: { status: 'processing' } });
    if (!r.count) {
      const row = await this.prisma.simPlatformPost.findUnique({ where: { containerId: handle.containerId } });
      if (!row) throw PermanentError('The upload session no longer exists.');
    }
  }

  async status(account: AccountRef, handle: Handle) {
    const row = await this.prisma.simPlatformPost.findUnique({ where: { containerId: handle.containerId } });
    if (!row) return { status: 'missing' as const, externalId: null };
    if (row.status === 'processing' && Date.now() - row.createdAt.getTime() >= (account.simConfig?.processingMs ?? 0)) {
      await this.prisma.simPlatformPost.updateMany({ where: { id: row.id, status: 'processing' }, data: { status: 'ready' } });
      return { status: 'ready' as const, externalId: null };
    }
    const map: Record<string, RemoteStatus> = { container: 'uploading', uploaded: 'uploading', processing: 'processing', ready: 'ready', published: 'published', expired: 'expired' };
    return { status: map[row.status] ?? 'failed', externalId: row.externalId };
  }

  async publish(_account: AccountRef, handle: Handle, opts: { timeoutAfterAccept?: boolean }) {
    const externalId = `${ID_PREFIX[this.platform]}_${rid(8)}`;
    const r = await this.prisma.simPlatformPost.updateMany({ where: { containerId: handle.containerId, status: 'ready' }, data: { status: 'published', externalId, publishedAt: new Date() } });
    if (!r.count) {
      const row = await this.prisma.simPlatformPost.findUnique({ where: { containerId: handle.containerId } });
      if (row?.status === 'published') return { externalId: row.externalId! }; // the container was already published
      throw TransientError('The media is not ready to publish yet.');
    }
    // TC-PUB-04: the platform DID post, but our client never hears back.
    if (opts.timeoutAfterAccept) throw TransientError('Timed out waiting for the platform to answer the publish call.');
    return { externalId };
  }

  async findByTag(account: AccountRef, tag: string) {
    const row = await this.prisma.simPlatformPost.findFirst({ where: { platform: this.platform, accountExternalId: account.externalId, tag, status: 'published' } });
    return row?.externalId ?? null;
  }

  permalink(externalId: string) { return `${this.publicBase}/sim-platform/${this.platform}/${externalId}`; }

  /** docs/38 §3.7: like thumbnails.set, the simulated platform keeps the cover on its record of the post. */
  async setCover(account: AccountRef, externalId: string, cover: CoverInput): Promise<void> {
    if (account.simConfig?.coverFails) throw PermanentError('The platform refused the cover (the channel cannot use custom thumbnails yet).');
    if (!/^image\/(jpeg|png)$/.test(cover.mime)) throw PermanentError('The platform accepts JPEG or PNG covers only.');
    const r = await this.prisma.simPlatformPost.updateMany({ where: { platform: this.platform, externalId }, data: { coverAssetId: cover.assetId } });
    if (!r.count) throw PermanentError('The post was not found on the platform.');
  }

  /**
   * Deterministic, plausible growth (no randomness between pulls, so re-pulling a day gives the same numbers):
   * views(t) = reach × (1 − e^(−t / 60 h)) + a slow tail, with per-post reach and per-platform engagement.
   */
  async unpublish(account: AccountRef, externalId: string): Promise<void> {
    if (account.simConfig?.deleteFails) throw PermanentError('The platform refused to delete the post (permission missing).');
    if (this.platform === 'instagram') throw PermanentError('Instagram does not let apps delete posts.');
    await this.prisma.simPlatformPost.updateMany({ where: { platform: this.platform, externalId }, data: { status: 'removed' } });
  }

  async metrics(_account: AccountRef, externalId: string, dayEnd: Date): Promise<PostMetrics | null> {
    const row = await this.prisma.simPlatformPost.findFirst({ where: { platform: this.platform, externalId, status: 'published' } });
    if (!row?.publishedAt) return null;
    const until = Math.min(dayEnd.getTime(), Date.now());
    const hours = Math.max(0, (until - row.publishedAt.getTime()) / 3600_000);
    const h = (k: number) => { let x = 0; for (const ch of `${externalId}:${k}`) x = (x * 31 + ch.charCodeAt(0)) >>> 0; return (x % 10_000) / 10_000; };
    const scale = { youtube: 1, instagram: 1.4, facebook: 0.6, threads: 0.35 }[this.platform];
    const reach = Math.round((800 + h(1) * 24_000) * scale);
    const views = Math.round(reach * (1 - Math.exp(-hours / 60)) + reach * 0.002 * Math.max(0, hours - 72) / 24);
    const like = 0.03 + h(2) * 0.05, comment = 0.002 + h(3) * 0.004, share = 0.004 + h(4) * 0.011, watch = 8 + h(5) * 17;
    const retention = this.platform === 'youtube' || this.platform === 'instagram'
      ? Array.from({ length: 10 }, (_, i) => Math.round(100 * Math.exp(-i * (0.08 + h(6) * 0.1)))) : null;
    // docs/29 §9.1: the richer numbers each real platform reports (same names, same gaps: Threads has no watch time).
    const skip = 0.15 + h(7) * 0.35, saves = Math.round(views * (0.002 + h(8) * 0.012)), follows = Math.round(views * (0.0005 + h(9) * 0.004));
    const rich: RichMetrics = {
      youtube: { engagedViews: Math.round(views * (1 - skip)), avgViewPct: retention ? Math.round(retention.reduce((a, b) => a + b, 0) / retention.length) : null, follows },
      instagram: { skipRate: Math.round(skip * 1000) / 1000, saves, reach: Math.round(views * 0.8), avgViewPct: retention ? Math.round(retention.reduce((a, b) => a + b, 0) / retention.length) : null },
      facebook: { avgViewPct: Math.round(30 + h(10) * 40), reach: Math.round(views * 0.85) },
      threads: { reach: Math.round(views * 0.9) },
    }[this.platform];
    return { views, likes: Math.round(views * like), comments: Math.round(views * comment), shares: Math.round(views * share), watchTimeS: Math.round(views * watch), retention, rich };
  }
}

/** docs/29 §9.1: the rich numbers, or nothing when the platform reported none of them. */
export const richOf = (r: RichMetrics): RichMetrics | undefined => (Object.values(r).some((v) => v !== null && v !== undefined) ? r : undefined);
