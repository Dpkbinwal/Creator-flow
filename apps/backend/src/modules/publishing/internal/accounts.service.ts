import { Injectable } from '@nestjs/common';
import type { SocialAccount } from '@prisma/client';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { PLATFORM_RULES, SOCIAL_PLATFORMS, TransientError, type AccountStatus, type DataDeletionStatus, type SocialAccountView, type SocialPlatform } from '@cf/shared';
import { config, metaLive, publishSimulation, threadsLive, webPublicUrl, youtubeLive } from '../../../platform/config';
import { decryptSecret, encryptSecret, randomToken } from '../../../platform/crypto';
import { AppError, Errors } from '../../../platform/errors';
import { logger } from '../../../platform/logger';
import { PrismaService, RedisService } from '../../../platform/platform.module';
import { RealtimePublisher } from '../../../platform/realtime';
import { AuditService } from '../../audit/public';
import { EntitlementsService } from '../../billing/public/entitlements';
import type { AuthContext } from '../../auth/public';
import { isEngagementScope, SimulatedPlatform, type AccountRef, type PlatformAdapter, type SimConfig, type Tokens } from './platforms';
import { YouTubeAdapter } from './youtube';
import { FacebookAdapter } from './facebook';
import { InstagramAdapter } from './instagram';
import { ThreadsAdapter } from './threads';
import { MediaService } from '../../media/public';

/** docs/29 B5: only a refusal by the platform means the person must reconnect; transient errors (network, 5xx, rate limit) do not. */
const refusedByPlatform = (e: unknown) => {
  const c = (e as { errorClass?: string }).errorClass;
  if (c === 'TransientError' || c === 'ResourceError' || c === 'QuotaError') return false;
  if (c === 'PermanentError' || c === 'AuthError') return true;
  return /invalid_grant|revoked|unauthori[sz]ed|code 190/i.test((e as Error)?.message ?? '');
};

const OAUTH_TTL_S = 600;
const LINK_TTL_S = 7 * 86_400; // client connect links last a week

/** One in-flight sign-in. `linkToken` set = started by the client from a connect link (no CreatorFlow session). */
export type OAuthState = { workspaceId: string; userId: string | null; clientId: string; platform: SocialPlatform; returnTo: string; linkToken?: string; /** docs/38 §3.8: the consent screen also asked for the comment permissions. */ engagement?: boolean };
type ConnectLinkRec = { workspaceId: string; clientId: string; createdBy: string; createdAt: string; expiresAt: string };
export interface ConnectLinkView { url: string; createdAt: string; expiresAt: string }
export interface ConnectPortalView {
  clientName: string; agencyName: string; expiresAt: string;
  platforms: { platform: SocialPlatform; mode: 'live' | 'simulated' | 'unavailable'; account: { displayName: string; handle: string | null; status: AccountStatus; simulated: boolean } | null }[];
}
const EXPIRING_MS = 7 * 86_400_000; // "expiring" when the token (or refresh grant) ends within a week
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Social accounts and OAuth (FR-PUB-01, FR-PUB-08). Tokens are encrypted at rest and never returned by the API. */
@Injectable()
export class AccountsService {
  private readonly simulatedAdapters: Record<SocialPlatform, PlatformAdapter>;
  /** Real platform adapters, present only when that platform's app credentials are configured. */
  private readonly live: Partial<Record<SocialPlatform, PlatformAdapter>> = {};

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly realtime: RealtimePublisher,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementsService,
    private readonly media: MediaService,
  ) {
    const base = `${webPublicUrl}/api/v1`;
    const callback = (p: SocialPlatform) => `${base}/social-accounts/callback/${p}`;
    this.simulatedAdapters = Object.fromEntries(SOCIAL_PLATFORMS.map((p) => [p, new SimulatedPlatform(p, prisma, base)])) as unknown as Record<SocialPlatform, PlatformAdapter>;
    if (youtubeLive) {
      this.live.youtube = new YouTubeAdapter(
        { clientId: config.YOUTUBE_CLIENT_ID!, clientSecret: config.YOUTUBE_CLIENT_SECRET!, redirectUri: callback('youtube'), dailyUploads: config.YOUTUBE_DAILY_UPLOADS },
        prisma,
      );
    }
    // G4: Instagram and Facebook Pages share one Meta app (Facebook Login); Threads has its own app id.
    if (metaLive) {
      const meta = { appId: config.META_APP_ID!, appSecret: config.META_APP_SECRET!, version: config.META_GRAPH_VERSION, graphBase: config.META_GRAPH_BASE };
      this.live.instagram = new InstagramAdapter({ ...meta, redirectUri: callback('instagram') });
      this.live.facebook = new FacebookAdapter({ ...meta, redirectUri: callback('facebook'), dailyReels: config.META_FB_DAILY_REELS }, prisma);
    }
    if (threadsLive) {
      // Threads downloads the approved file itself: a signed URL valid long enough for it to fetch (storage must be public).
      this.live.threads = new ThreadsAdapter(
        { appId: config.THREADS_APP_ID!, appSecret: config.THREADS_APP_SECRET!, redirectUri: callback('threads'), graphBase: config.THREADS_GRAPH_BASE },
        (assetId) => this.media.signedUrl(assetId, config.THREADS_VIDEO_URL_TTL_S),
      );
    }
  }

  /** docs/38 §3.8: the workspace turned the engagement Inbox on, so new connections also ask for the comment permissions. */
  private async inboxOn(workspaceId: string): Promise<boolean> {
    const s = await this.prisma.inboxSetting.findUnique({ where: { workspaceId }, select: { enabled: true } }).catch(() => null);
    return !!s?.enabled;
  }

  /** The adapter a NEW connection uses: the real platform when configured, else the simulated one. */
  adapter(p: SocialPlatform) { return this.live[p] ?? this.simulatedAdapters[p]; }
  /** The adapter for an existing account: simulated accounts always stay on the simulator, real ones on the platform. */
  adapterFor(a: Pick<SocialAccount, 'platform' | 'simulated'>) {
    const p = a.platform as SocialPlatform;
    if (a.simulated) return this.simulatedAdapters[p];
    const live = this.live[p];
    if (!live) throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', `${PLATFORM_RULES[p].name} credentials are no longer configured on this server.`);
    return live;
  }
  /** How "Connect" behaves per platform right now: the real service, the simulator, or not available. */
  modes(): { platform: SocialPlatform; mode: 'live' | 'simulated' | 'unavailable' }[] {
    return SOCIAL_PLATFORMS.map((p) => ({ platform: p, mode: this.live[p] ? 'live' : publishSimulation ? 'simulated' : 'unavailable' }));
  }
  ref(a: SocialAccount): AccountRef { return { platform: a.platform as SocialPlatform, externalId: a.externalId, displayName: a.displayName, simConfig: (a.simConfig as SimConfig | null) ?? null }; }

  async views(rows: SocialAccount[]): Promise<SocialAccountView[]> {
    if (!rows.length) return [];
    const clients = await this.prisma.client.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.clientId))] } }, select: { id: true, name: true } });
    const users = await this.prisma.user.findMany({ where: { id: { in: rows.map((r) => r.connectedBy).filter((x): x is string => !!x) } }, select: { id: true, name: true } });
    return Promise.all(rows.map(async (a) => {
      const limit = a.status === 'disconnected' ? null : await Promise.resolve().then(() => this.adapterFor(a).limits(this.ref(a))).catch(() => null);
      return {
        id: a.id, clientId: a.clientId, clientName: clients.find((c) => c.id === a.clientId)?.name ?? '', platform: a.platform as SocialPlatform, externalId: a.externalId,
        displayName: a.displayName, handle: a.handle, status: a.status as AccountStatus, statusReason: a.statusReason, expiresAt: a.expiresAt?.toISOString() ?? null, scopes: a.scopes,
        connectedAt: a.connectedAt.toISOString(), connectedByName: users.find((u) => u.id === a.connectedBy)?.name ?? null, simulated: a.simulated,
        limit: limit ? { used: limit.used, max: limit.max, resetsAt: limit.resetsAt?.toISOString() ?? null } : null,
      };
    }));
  }

  async list(a: AuthContext, clientId?: string) {
    const rows = await this.prisma.socialAccount.findMany({ where: { workspaceId: a.workspaceId, ...(clientId ? { clientId } : {}) }, orderBy: [{ clientId: 'asc' }, { platform: 'asc' }] });
    return { items: await this.views(rows) };
  }

  private async find(a: AuthContext, id: string) {
    const r = await this.prisma.socialAccount.findFirst({ where: { id, workspaceId: a.workspaceId } });
    if (!r) throw Errors.notFound('Social account');
    return r;
  }

  private changed(acc: SocialAccount) {
    this.realtime.workspace(acc.workspaceId, { type: 'account.updated', payload: { accountId: acc.id, status: acc.status, at: new Date().toISOString() } });
  }

  // ───────────────────────── OAuth ─────────────────────────

  /** Step 1: remember who is connecting what (one-time state in Redis), then send the browser to the consent page. */
  async connectUrl(a: AuthContext, platform: SocialPlatform, clientId: string, returnTo: string | undefined) {
    const client = await this.prisma.client.findFirst({ where: { id: clientId, workspaceId: a.workspaceId } });
    if (!client) throw Errors.notFound('Client');
    const reconnect = await this.prisma.socialAccount.findFirst({ where: { workspaceId: a.workspaceId, clientId, platform, status: { not: 'disconnected' } }, select: { id: true } });
    if (!reconnect) await this.entitlements.assert(a.workspaceId, 'social_account'); // Phase C: 402 PLAN_LIMIT at 100%
    const back = returnTo && /^\/(?!\/)[\w\-/?=&%.]*$/.test(returnTo) ? returnTo : '/social'; // relative paths only (no open redirect)
    const state = randomToken(24);
    const engagement = await this.inboxOn(a.workspaceId);
    await this.redis.set(`cf:oauth:${state}`, JSON.stringify({ workspaceId: a.workspaceId, userId: a.userId, clientId, platform, returnTo: back, engagement } satisfies OAuthState), 'EX', OAUTH_TTL_S);
    const live = this.live[platform];
    // The platform's own screen (Google, Facebook, Threads): the person picks the account there.
    if (live?.authorizeUrl) return live.authorizeUrl(state, { engagement });
    if (!publishSimulation) throw new AppError(400, 'DEPENDENCY_UNAVAILABLE', `Live ${PLATFORM_RULES[platform].name} publishing needs the platform's app credentials, which are not set up yet.`);
    return `/api/v1/social-accounts/sim-consent/${platform}?state=${state}`;
  }

  /** Simulation only: a consent screen that looks and behaves like the platform's (Allow → code, Cancel → access_denied). */
  async consentPage(platform: SocialPlatform, state: string) {
    const raw = await this.redis.get(`cf:oauth:${state}`);
    const name = PLATFORM_RULES[platform].name;
    if (!raw) return `<!doctype html><meta charset="utf-8"><title>${name}</title><body style="font:16px system-ui;padding:40px">This sign-in request expired. Close this tab and start again from CreatorFlow.</body>`;
    const s = JSON.parse(raw) as { clientId: string; engagement?: boolean };
    const client = await this.prisma.client.findUnique({ where: { id: s.clientId }, select: { name: true } });
    const allow = `/api/v1/social-accounts/callback/${platform}?state=${encodeURIComponent(state)}&code=sim-${randomToken(12)}`;
    const deny = `/api/v1/social-accounts/callback/${platform}?state=${encodeURIComponent(state)}&error=access_denied`;
    const scopes = (await this.simulatedAdapters[platform].exchangeCode('sim-preview', { clientName: client?.name ?? 'Client', clientId: s.clientId, engagement: !!s.engagement })).tokens.scopes;
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in · ${name} (simulated)</title>
<style>body{margin:0;font:15px/1.5 system-ui,Segoe UI,Arial;background:#f4f4f6;color:#18181b;display:grid;place-items:center;min-height:100vh}
.c{background:#fff;border:1px solid #e4e4e7;border-radius:14px;padding:28px;max-width:420px;width:calc(100% - 32px);box-shadow:0 8px 30px -12px rgba(0,0,0,.15)}
.b{display:inline-block;border-radius:8px;padding:10px 16px;font-weight:600;text-decoration:none;margin-right:8px}
.p{background:#18181b;color:#fff}.g{border:1px solid #d4d4d8;color:#18181b}.t{font-size:12px;color:#71717a;letter-spacing:.06em;text-transform:uppercase}
ul{padding-left:18px;color:#3f3f46}</style></head><body><main class="c">
<p style="margin:0 0 14px;padding:10px 12px;border-radius:8px;background:#fef3c7;color:#92400e;font-size:13px"><b>Simulator, not the real ${esc(name)}.</b> Allowing creates a stand-in test account named after the client. No real account is connected and nothing is posted publicly.</p>
<p class="t">${esc(name)} · simulated sign-in</p><h1 style="font-size:20px;margin:4px 0 12px">CreatorFlow wants to access your ${esc(name)} account</h1>
<p>Account: <b>${esc(client?.name ?? 'Client')}</b></p><p>It will be able to:</p><ul>${scopes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
<p style="font-size:13px;color:#71717a">This is a simulated platform: nothing is posted to the real ${esc(name)}. Real connections need the platform's app credentials.</p>
<p><a class="b p" href="${allow}">Allow</a><a class="b g" href="${deny}">Cancel</a></p></main></body></html>`;
  }

  /** Step 2: the platform sends the browser back with a code; we store the account with encrypted tokens. */
  /** Reads (does not use up) an OAuth state, so the public callback can tell a client-link sign-in from a team one. */
  async peekState(state: string): Promise<OAuthState | null> {
    const raw = await this.redis.get(`cf:oauth:${state}`);
    return raw ? (JSON.parse(raw) as OAuthState) : null;
  }

  /**
   * Step 2: the platform sends the browser back with a code; we store the account with encrypted tokens.
   * `a` is the signed-in team member, or null for a sign-in started from a client connect link (then the link must still be live).
   */
  async callback(a: AuthContext | null, platform: SocialPlatform, q: { state?: string; code?: string; error?: string }, ip: string | null = a?.ip ?? null) {
    const raw = q.state ? await this.redis.getdel(`cf:oauth:${q.state}`) : null;
    if (!raw) return (a ? '/social' : '/') + '?error=expired&message=' + encodeURIComponent('The sign-in request expired. Try connecting again.');
    const s = JSON.parse(raw) as OAuthState;
    const back = (params: string) => `${s.returnTo}${s.returnTo.includes('?') ? '&' : '?'}${params}`;
    if (s.platform !== platform) return back('error=mismatch&message=' + encodeURIComponent('This sign-in was for another platform.'));
    if (s.linkToken) {
      const link = await this.redis.get(`cf:clink:${s.linkToken}`);
      const rec = link ? (JSON.parse(link) as ConnectLinkRec) : null;
      if (!rec || rec.workspaceId !== s.workspaceId || rec.clientId !== s.clientId) return back('error=expired&message=' + encodeURIComponent('This connect link has expired or was revoked. Ask for a new one.'));
    } else if (!a || s.workspaceId !== a.workspaceId || s.userId !== a.userId) {
      return back('error=mismatch&message=' + encodeURIComponent('This sign-in was started by someone else.'));
    }
    if (q.error || !q.code) return back(`error=${encodeURIComponent(q.error ?? 'no_code')}&message=` + encodeURIComponent(`${PLATFORM_RULES[platform].name} access was not granted.`));
    const workspaceId = s.workspaceId;
    const byClient = !!s.linkToken;
    const client = await this.prisma.client.findFirstOrThrow({ where: { id: s.clientId, workspaceId } });
    let got: Awaited<ReturnType<PlatformAdapter['exchangeCode']>>;
    // A simulated code (sim-…) comes from the simulated consent screen; anything else from the real platform.
    const adapter = q.code.startsWith('sim-') && publishSimulation ? this.simulatedAdapters[platform] : this.adapter(platform);
    try { got = await adapter.exchangeCode(q.code, { clientName: client.name, clientId: client.id, engagement: !!s.engagement }); } catch (e) {
      return back('error=exchange&message=' + encodeURIComponent((e as Error).message));
    }
    const existing = (await this.prisma.socialAccount.findUnique({ where: { platform_externalId: { platform, externalId: got.externalId } } }))
      ?? (adapter.simulated ? await this.prisma.socialAccount.findFirst({ where: { workspaceId, clientId: client.id, platform, simulated: true }, orderBy: { connectedAt: 'desc' } }) : null);
    if (existing && existing.workspaceId !== workspaceId) return back('error=taken&message=' + encodeURIComponent('This account is already connected to another workspace.'));
    const data = {
      clientId: client.id, displayName: got.displayName, handle: got.handle, ...this.tokenData(got.tokens),
      status: 'connected', statusReason: null, simulated: adapter.simulated, connectedBy: byClient ? null : a!.userId, connectedAt: new Date(),
    };
    const acc = existing
      ? await this.prisma.socialAccount.update({ where: { id: existing.id }, data: { ...data, version: { increment: 1 } } })
      : await this.prisma.socialAccount.create({ data: { ...data, workspaceId, platform, externalId: got.externalId } });
    // Posts paused for a reconnect resume now (FR-PUB-08).
    await this.prisma.post.updateMany({ where: { accountId: acc.id, status: 'held', holdReason: { startsWith: 'Reconnect' } }, data: { status: 'queued', holdReason: null, nextTryAt: null, version: { increment: 1 } } });
    await this.audit.record({ workspaceId, actorKind: byClient ? 'client' : 'user', actorId: byClient ? null : a!.userId, action: existing ? 'social_account.reconnect' : 'social_account.connect', targetType: 'social_account', targetId: acc.id, after: { platform, externalId: acc.externalId, clientId: client.id, ...(byClient ? { via: 'connect_link' } : {}) }, ip });
    this.changed(acc);
    return back(`connected=${platform}&account=${acc.id}`);
  }

  // ───────────────────────── Client connect links ─────────────────────────
  // A private link the team sends a client so the client signs in to their own platforms; no CreatorFlow login.
  // One live link per client (a new one replaces the old), kept in Redis for 7 days; revoking deletes it.

  private linkView(token: string, r: ConnectLinkRec): ConnectLinkView {
    return { url: `${webPublicUrl}/connect/${token}`, createdAt: r.createdAt, expiresAt: r.expiresAt };
  }

  private async ownClient(a: AuthContext, clientId: string) {
    const c = await this.prisma.client.findFirst({ where: { id: clientId, workspaceId: a.workspaceId }, select: { id: true, name: true, archivedAt: true } });
    if (!c) throw Errors.notFound('Client');
    return c;
  }

  async currentLink(a: AuthContext, clientId: string): Promise<ConnectLinkView | null> {
    await this.ownClient(a, clientId);
    const token = await this.redis.get(`cf:clink:client:${clientId}`);
    const raw = token ? await this.redis.get(`cf:clink:${token}`) : null;
    const r = raw ? (JSON.parse(raw) as ConnectLinkRec) : null;
    return r && r.workspaceId === a.workspaceId ? this.linkView(token!, r) : null;
  }

  async createLink(a: AuthContext, clientId: string): Promise<ConnectLinkView> {
    const c = await this.ownClient(a, clientId);
    if (c.archivedAt) throw Errors.conflict('This client is archived.');
    const old = await this.redis.get(`cf:clink:client:${clientId}`);
    if (old) await this.redis.del(`cf:clink:${old}`);
    const token = randomToken(24);
    const now = Date.now();
    const r: ConnectLinkRec = { workspaceId: a.workspaceId, clientId, createdBy: a.userId, createdAt: new Date(now).toISOString(), expiresAt: new Date(now + LINK_TTL_S * 1000).toISOString() };
    await this.redis.set(`cf:clink:${token}`, JSON.stringify(r), 'EX', LINK_TTL_S);
    await this.redis.set(`cf:clink:client:${clientId}`, token, 'EX', LINK_TTL_S);
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: old ? 'connect_link.replace' : 'connect_link.create', targetType: 'client', targetId: clientId, after: { expiresAt: r.expiresAt }, ip: a.ip });
    return this.linkView(token, r);
  }

  async revokeLink(a: AuthContext, clientId: string) {
    await this.ownClient(a, clientId);
    const token = await this.redis.get(`cf:clink:client:${clientId}`);
    if (!token) return;
    await this.redis.del(`cf:clink:${token}`, `cf:clink:client:${clientId}`);
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'connect_link.revoke', targetType: 'client', targetId: clientId, ip: a.ip });
  }

  /**
   * Public link lookup, rate limited like review links (same limits): an IP that sends REVIEW_BAD_TOKENS_PER_MIN
   * unknown tokens in a minute gets 429 before any lookup; a valid link allows REVIEW_RATE_LIMIT_PER_MIN requests a
   * minute. Fails open if Redis is unavailable, like the other limiters.
   */
  private async linkRec(token: string, ip: string | null = null): Promise<ConnectLinkRec> {
    const badKey = `cf:rl:clink-bad:${ip ?? 'unknown'}`;
    const bad = await this.redis.get(badKey).catch(() => null);
    if (bad && Number(bad) >= config.REVIEW_BAD_TOKENS_PER_MIN) throw Errors.rateLimited();
    const raw = /^[\w-]{20,64}$/.test(token) ? await this.redis.get(`cf:clink:${token}`) : null;
    if (!raw) {
      try {
        const n = await this.redis.incr(badKey);
        if (n === 1) await this.redis.expire(badKey, 60);
      } catch { /* fail open */ }
      throw new AppError(404, 'NOT_FOUND', 'This connect link has expired or was revoked. Ask for a new one.');
    }
    try {
      const key = `cf:rl:clink:${createHmac('sha256', 'clink').update(token).digest('hex').slice(0, 32)}`;
      const n = await this.redis.incr(key);
      if (n === 1) await this.redis.expire(key, 60);
      if (n > config.REVIEW_RATE_LIMIT_PER_MIN) throw Errors.rateLimited();
    } catch (e) {
      if ((e as { code?: string }).code === 'RATE_LIMITED') throw e;
      logger.warn({ err: (e as Error).message }, 'connect-link rate limiter unavailable; failing open');
    }
    return JSON.parse(raw) as ConnectLinkRec;
  }

  /** What the client sees on the link page: who is asking, and each platform's state for this client. */
  async linkPortal(token: string, ip: string | null = null): Promise<ConnectPortalView> {
    const r = await this.linkRec(token, ip);
    const [client, ws, rows] = await Promise.all([
      this.prisma.client.findUniqueOrThrow({ where: { id: r.clientId }, select: { name: true } }),
      this.prisma.workspace.findUniqueOrThrow({ where: { id: r.workspaceId }, select: { name: true } }),
      this.prisma.socialAccount.findMany({ where: { workspaceId: r.workspaceId, clientId: r.clientId, status: { not: 'disconnected' } } }),
    ]);
    const modes = this.modes();
    return {
      clientName: client.name, agencyName: ws.name, expiresAt: r.expiresAt,
      platforms: SOCIAL_PLATFORMS.map((p) => {
        const acc = rows.find((x) => x.platform === p);
        return { platform: p, mode: modes.find((m) => m.platform === p)!.mode, account: acc ? { displayName: acc.displayName, handle: acc.handle, status: acc.status as AccountStatus, simulated: acc.simulated } : null };
      }),
    };
  }

  /** Starts the platform sign-in from a client link. Returns where to send the browser. */
  async linkConnectUrl(token: string, platform: SocialPlatform, ip: string | null = null) {
    const r = await this.linkRec(token, ip);
    const reconnect = await this.prisma.socialAccount.findFirst({ where: { workspaceId: r.workspaceId, clientId: r.clientId, platform, status: { not: 'disconnected' } }, select: { id: true } });
    if (!reconnect) await this.entitlements.assert(r.workspaceId, 'social_account');
    const state = randomToken(24);
    const engagement = await this.inboxOn(r.workspaceId);
    const s: OAuthState = { workspaceId: r.workspaceId, userId: null, clientId: r.clientId, platform, returnTo: `/connect/${token}`, linkToken: token, engagement };
    await this.redis.set(`cf:oauth:${state}`, JSON.stringify(s), 'EX', OAUTH_TTL_S);
    const live = this.live[platform];
    if (live?.authorizeUrl) return live.authorizeUrl(state, { engagement });
    if (!publishSimulation) throw new AppError(400, 'DEPENDENCY_UNAVAILABLE', `${PLATFORM_RULES[platform].name} cannot be connected yet. Your agency needs to finish setting it up.`);
    return `/api/v1/social-accounts/sim-consent/${platform}?state=${state}`;
  }

  private tokenData(t: Tokens) {
    return { accessTokenEnc: encryptSecret(t.accessToken), refreshTokenEnc: t.refreshToken ? encryptSecret(t.refreshToken) : null, expiresAt: t.expiresAt, scopes: t.scopes };
  }

  async disconnect(a: AuthContext, id: string) {
    const acc = await this.find(a, id);
    const r = await this.prisma.socialAccount.update({ where: { id }, data: { status: 'disconnected', statusReason: 'Disconnected by the team', accessTokenEnc: null, refreshTokenEnc: null, version: { increment: 1 } } });
    await this.prisma.post.updateMany({ where: { accountId: id, status: { in: ['scheduled', 'queued', 'held'] } }, data: { status: 'held', holdReason: `Reconnect ${acc.displayName} to publish`, nextTryAt: null, version: { increment: 1 } } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'social_account.disconnect', targetType: 'social_account', targetId: id, ip: a.ip });
    this.changed(r);
    return (await this.views([r]))[0]!;
  }

  /** "Check connection": refresh now. */
  async check(a: AuthContext, id: string) {
    const acc = await this.find(a, id);
    if (acc.status === 'disconnected') throw new AppError(409, 'INVALID_TRANSITION', 'This account is disconnected. Connect it again.');
    await this.accessToken(acc, true).catch((e) => {
      throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', `${PLATFORM_RULES[acc.platform as SocialPlatform].name} did not answer: ${(e as Error).message} The account is still connected; try again in a minute.`);
    });
    return (await this.views([await this.prisma.socialAccount.findUniqueOrThrow({ where: { id } })]))[0]!;
  }

  /**
   * A usable access token, refreshing when it is close to expiry (docs/29 B5).
   * - One refresh per account at a time (Redis lock): Threads and Meta rotate the token, so two parallel refreshes
   *   would make the loser look revoked. A caller that finds the lock taken waits and reads the winner's token.
   * - Only a refusal by the platform (permanent error: invalid_grant, revoked, code 190) marks the account
   *   `needs_reconnect` (only this account, TC-PUB-05) and returns null. A network blip, 5xx or rate limit keeps the
   *   account connected: the current token is used while it is still valid, otherwise the transient error is thrown
   *   so the caller retries later.
   * - Before flagging, the row is read again: if someone refreshed or reconnected meanwhile, their token wins.
   */
  async accessToken(acc: SocialAccount, force = false): Promise<string | null> {
    if (acc.status === 'needs_reconnect' || acc.status === 'disconnected' || !acc.accessTokenEnc) return null;
    const fresh = (a: SocialAccount) => !!a.expiresAt && a.expiresAt.getTime() - Date.now() > 5 * 60_000;
    if (!force && fresh(acc)) return decryptSecret(acc.accessTokenEnc);
    const lockKey = `cf:token-refresh:${acc.id}`;
    const lock = randomToken(12);
    if ((await this.redis.set(lockKey, lock, 'PX', 45_000, 'NX')) !== 'OK') {
      // Another worker is refreshing this account: wait for it (up to ~15 s), then use what it saved.
      for (let i = 0; i < 30 && (await this.redis.get(lockKey)); i++) await new Promise((r) => setTimeout(r, 500));
      const now = await this.prisma.socialAccount.findUnique({ where: { id: acc.id } });
      if (!now?.accessTokenEnc || now.status === 'needs_reconnect' || now.status === 'disconnected') return null;
      if (now.version !== acc.version || fresh(now)) return decryptSecret(now.accessTokenEnc);
      throw TransientError(`${acc.displayName}: another token refresh is still running; will retry.`);
    }
    try {
      const t0 = await this.adapterFor(acc).refresh(this.ref(acc), acc.refreshTokenEnc ? decryptSecret(acc.refreshTokenEnc) : null);
      // docs/38 §3.8: Meta and the simulator report their fixed base scopes on refresh; a comment permission granted at
      // connect time stays (the platform refuses the call if it was revoked, and the Inbox reports that).
      const t = { ...t0, scopes: [...new Set([...t0.scopes, ...acc.scopes.filter((x) => isEngagementScope(acc.platform as SocialPlatform, x))])] };
      const status = t.expiresAt.getTime() - Date.now() < EXPIRING_MS && !t.refreshToken ? 'expiring' : 'connected';
      await this.prisma.socialAccount.update({ where: { id: acc.id }, data: { ...this.tokenData(t), status, statusReason: null, version: { increment: 1 } } });
      return t.accessToken;
    } catch (e) {
      const message = (e as Error).message;
      // Someone reconnected or refreshed while our call was failing: theirs is the current token.
      const now = await this.prisma.socialAccount.findUnique({ where: { id: acc.id } });
      if (now && now.version !== acc.version && now.accessTokenEnc && (now.status === 'connected' || now.status === 'expiring')) return decryptSecret(now.accessTokenEnc);
      if (!refusedByPlatform(e)) {
        logger.warn({ accountId: acc.id, err: message }, 'social token refresh failed (temporary); account stays connected');
        if (acc.expiresAt && acc.expiresAt.getTime() > Date.now() + 30_000) return decryptSecret(acc.accessTokenEnc);
        throw TransientError(`${acc.displayName}: token refresh failed temporarily (${message}); will retry.`);
      }
      await this.flagReconnect(acc, `Token refresh failed: ${message}`);
      logger.warn({ accountId: acc.id, err: message }, 'social token refresh refused; account needs reconnect');
      return null;
    } finally {
      // Release only our own lock.
      if ((await this.redis.get(lockKey)) === lock) await this.redis.del(lockKey);
    }
  }

  /**
   * The platform no longer accepts this account's token (refresh refused, or a publish call answered "reconnect",
   * docs/29 §10.1 #1): mark it needs_reconnect, audit, and alert the workspace once. Only a still-connected account
   * changes (the version check), so two workers that both see the refusal flag it once; returns whether this call did.
   */
  async flagReconnect(acc: SocialAccount, reason: string): Promise<boolean> {
    const r = await this.prisma.socialAccount.updateMany({ where: { id: acc.id, version: acc.version, status: { in: ['connected', 'expiring'] } }, data: { status: 'needs_reconnect', statusReason: reason, version: { increment: 1 } } });
    if (!r.count) return false;
    await this.audit.record({ workspaceId: acc.workspaceId, actorKind: 'system', action: 'social_account.needs_reconnect', targetType: 'social_account', targetId: acc.id, after: { reason } });
    this.realtime.workspace(acc.workspaceId, { type: 'alert', payload: { kind: 'account.needs_reconnect', accountId: acc.id, message: `${acc.displayName} needs to be reconnected; publishing to it is paused.`, at: new Date().toISOString() } });
    this.changed(await this.prisma.socialAccount.findUniqueOrThrow({ where: { id: acc.id } }));
    return true;
  }

  // ───────────────────────── Meta data deletion callback (App Review requirement) ─────────────────────────

  /**
   * Meta calls this when a person removes the app or asks Meta to delete their data. The signed request is verified
   * with the app secret (HMAC-SHA256); every Instagram / Facebook / Threads account of that person loses its tokens
   * and is disconnected; scheduled posts to it are held. Meta shows the person the returned status URL and code.
   */
  async metaDataDeletion(signedRequest: string | undefined): Promise<{ url: string; confirmation_code: string }> {
    const secret = config.META_APP_SECRET ?? (publishSimulation ? SIM_META_SECRET : null);
    if (!secret) throw Errors.notFound('Data deletion callback');
    const [sig, payload] = (signedRequest ?? '').split('.', 2);
    if (!sig || !payload) throw Errors.validation([{ path: ['signed_request'], message: 'Missing or malformed signed_request' }]);
    const expected = createHmac('sha256', secret).update(payload).digest();
    const given = Buffer.from(sig, 'base64url');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw Errors.validation([{ path: ['signed_request'], message: 'Signature does not match' }]);
    let data: { algorithm?: string; user_id?: string | number };
    try { data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { throw Errors.validation([{ path: ['signed_request'], message: 'Payload is not JSON' }]); }
    if (String(data.algorithm ?? '').toUpperCase() !== 'HMAC-SHA256' || !data.user_id) throw Errors.validation([{ path: ['signed_request'], message: 'Unexpected algorithm or no user_id' }]);
    const userId = String(data.user_id);

    const accounts = await this.prisma.socialAccount.findMany({ where: { platform: { in: ['instagram', 'facebook', 'threads'] }, externalId: userId } });
    for (const acc of accounts) {
      const r = await this.prisma.socialAccount.update({ where: { id: acc.id }, data: { status: 'disconnected', statusReason: 'The account owner asked Meta to delete their data', accessTokenEnc: null, refreshTokenEnc: null, version: { increment: 1 } } });
      await this.prisma.post.updateMany({ where: { accountId: acc.id, status: { in: ['scheduled', 'queued', 'held'] } }, data: { status: 'held', holdReason: `${acc.displayName} was removed by its owner: reconnect to publish`, nextTryAt: null, version: { increment: 1 } } });
      await this.audit.record({ workspaceId: acc.workspaceId, actorKind: 'system', action: 'social_account.data_deletion', targetType: 'social_account', targetId: acc.id, after: { platform: acc.platform, source: 'meta_data_deletion_callback' } });
      this.changed(r);
    }
    const code = randomBytes(6).toString('hex').toUpperCase();
    await this.prisma.dataDeletionRequest.create({ data: { platform: 'meta', platformUserId: userId, confirmationCode: code, status: accounts.length ? 'completed' : 'no_data', accounts: accounts.length, completedAt: new Date() } });
    return { url: `${webPublicUrl}/data-deletion?code=${code}`, confirmation_code: code };
  }

  async deletionStatus(code: string): Promise<DataDeletionStatus> {
    const r = /^[A-F0-9]{12}$/.test(code) ? await this.prisma.dataDeletionRequest.findUnique({ where: { confirmationCode: code } }) : null;
    if (!r) throw Errors.notFound('Deletion request');
    return { confirmationCode: r.confirmationCode, platform: r.platform, status: r.status as DataDeletionStatus['status'], accounts: r.accounts, requestedAt: r.requestedAt.toISOString(), completedAt: r.completedAt?.toISOString() ?? null };
  }
}

/** Simulation only: the app secret the simulated Meta signs data-deletion requests with (tests and the docs example). */
export const SIM_META_SECRET = 'sim-meta-app-secret';
