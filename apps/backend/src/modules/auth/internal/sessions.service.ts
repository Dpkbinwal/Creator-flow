import { Injectable } from '@nestjs/common';
import type { MemberRole, PlatformRole, WorkspaceStatus } from '@cf/shared';
import { config } from '../../../platform/config';
import { randomToken, sha256 } from '../../../platform/crypto';
import { PrismaService } from '../../../platform/platform.module';

const TTL_MS = config.SESSION_TTL_DAYS * 24 * 3600 * 1000;
const TOUCH_AFTER_MS = 5 * 60 * 1000; // extend the idle window at most every 5 min
const ACCESS_TTL_MS = config.MOBILE_ACCESS_TTL_MIN * 60 * 1000;
const REFRESH_TTL_MS = config.MOBILE_REFRESH_TTL_DAYS * 24 * 3600 * 1000;

/** docs/35 B1: what the mobile app gets at sign-in and on every refresh. */
export interface MobileTokens { accessToken: string; refreshToken: string; expiresAt: string; refreshExpiresAt: string; sessionId: string }
/** How a token arrived: a web cookie, or the mobile app's bearer header. Each only finds its own kind of session. */
export type TokenVia = 'cookie' | 'bearer';

export interface ResolvedSession {
  sessionId: string;
  userId: string;
  /** null: a platform admin signed in outside any workspace. */
  workspaceId: string | null;
  workspaceStatus: WorkspaceStatus | null;
  suspendReason: string | null;
  role: MemberRole | null;
  platformRole: PlatformRole;
  emailVerified: boolean;
  impersonatorUserId: string | null;
  readOnly: boolean;
  /** Platform admins: TOTP is set up / was checked on this session at. */
  totpEnabled: boolean;
  platformVerifiedAt: Date | null;
  csrfToken: string;
}

export interface CreateSessionOpts {
  impersonatorUserId?: string;
  readOnly?: boolean;
  reason?: string;
  ttlMs?: number;
}

/**
 * Opaque server-side sessions (docs/11 §3.1). The cookie holds a 256-bit random token;
 * only its SHA-256 is stored, so a database leak does not leak live sessions.
 * Idle expiry slides forward on use; banned users and removed/deactivated members are rejected.
 * A session points at one workspace at a time and can be switched (multi-workspace users, ADR-010).
 */
@Injectable()
export class SessionsService {
  constructor(private readonly prisma: PrismaService) {}

  static readonly TTL_MS = TTL_MS;

  async create(userId: string, workspaceId: string | null, ip: string | null, userAgent: string | null, opts: CreateSessionOpts = {}) {
    const token = randomToken(32);
    const csrfToken = randomToken(24);
    await this.prisma.session.create({
      data: {
        tokenHash: sha256(token),
        csrfToken,
        userId,
        workspaceId,
        ip,
        userAgent: userAgent?.slice(0, 300) ?? null,
        expiresAt: new Date(Date.now() + (opts.ttlMs ?? TTL_MS)),
        impersonatorUserId: opts.impersonatorUserId ?? null,
        readOnly: opts.readOnly ?? false,
        impersonationReason: opts.reason ?? null,
      },
    });
    return { token, csrfToken };
  }

  /**
   * docs/35 B1: a mobile session. The access token (cfm_…) is the row's token_hash and lives MOBILE_ACCESS_TTL_MIN;
   * the refresh token (cfr_…) lives MOBILE_REFRESH_TTL_DAYS and is replaced on every refresh. No CSRF token is used
   * (bearer requests carry no ambient credential), but the column is required, so it gets a random one.
   */
  async createMobile(userId: string, workspaceId: string | null, ip: string | null, userAgent: string | null, deviceName: string | null): Promise<MobileTokens> {
    const t = this.mobileTokens();
    const row = await this.prisma.session.create({
      data: {
        tokenHash: sha256(t.accessToken), refreshTokenHash: sha256(t.refreshToken), csrfToken: randomToken(24), userId, workspaceId, client: 'mobile',
        ip, userAgent: userAgent?.slice(0, 300) ?? null, deviceName: deviceName?.slice(0, 80) ?? null, expiresAt: t.expires, refreshExpiresAt: t.refreshExpires,
      },
    });
    return this.tokensView(t, row.id);
  }

  /**
   * docs/35 B1: a refresh token → new access and refresh tokens on the same session (rotation). The previous refresh
   * token is remembered: if it is ever presented again, someone holds a copy, and the session is revoked.
   * Returns null when the token is unknown, expired, or its user / membership is gone.
   */
  async refreshMobile(refreshToken: string | undefined, ip: string | null): Promise<{ tokens: MobileTokens; userId: string; workspaceId: string | null } | null> {
    if (!refreshToken?.startsWith('cfr_') || refreshToken.length > 200) return null;
    const hash = sha256(refreshToken);
    const reused = await this.prisma.session.findUnique({ where: { prevRefreshHash: hash }, select: { id: true } });
    if (reused) {
      await this.revoke(reused.id);
      return null;
    }
    const s = await this.prisma.session.findUnique({ where: { refreshTokenHash: hash }, include: { user: true } });
    if (!s || s.client !== 'mobile') return null;
    if (!s.refreshExpiresAt || s.refreshExpiresAt.getTime() <= Date.now() || s.user.deactivatedAt) {
      await this.revoke(s.id);
      return null;
    }
    if (s.workspaceId) {
      const m = await this.prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: s.workspaceId, userId: s.userId } } });
      if (!m || m.deactivatedAt) { await this.revoke(s.id); return null; }
    }
    const t = this.mobileTokens();
    // Only the holder of the current refresh token wins: a parallel refresh with the same token updates nothing.
    const r = await this.prisma.session.updateMany({
      where: { id: s.id, refreshTokenHash: hash },
      data: { tokenHash: sha256(t.accessToken), refreshTokenHash: sha256(t.refreshToken), prevRefreshHash: hash, expiresAt: t.expires, refreshExpiresAt: t.refreshExpires, ip },
    });
    if (!r.count) return null;
    if (s.workspaceId) {
      await this.prisma.workspaceMember.update({ where: { workspaceId_userId: { workspaceId: s.workspaceId, userId: s.userId } }, data: { lastActiveAt: new Date() } }).catch(() => {});
    }
    return { tokens: this.tokensView(t, s.id), userId: s.userId, workspaceId: s.workspaceId };
  }

  private mobileTokens() {
    const now = Date.now();
    return { accessToken: `cfm_${randomToken(32)}`, refreshToken: `cfr_${randomToken(32)}`, expires: new Date(now + ACCESS_TTL_MS), refreshExpires: new Date(now + REFRESH_TTL_MS) };
  }
  private tokensView(t: ReturnType<SessionsService['mobileTokens']>, sessionId: string): MobileTokens {
    return { accessToken: t.accessToken, refreshToken: t.refreshToken, expiresAt: t.expires.toISOString(), refreshExpiresAt: t.refreshExpires.toISOString(), sessionId };
  }

  async resolve(token: string | undefined, via: TokenVia = 'cookie'): Promise<ResolvedSession | null> {
    if (!token || token.length > 200) return null;
    if (via === 'bearer' && !token.startsWith('cfm_')) return null;
    const s = await this.prisma.session.findUnique({
      where: { tokenHash: sha256(token) },
      // docs/29 §4.3: no longer loads every membership of the user; only the current workspace's (one indexed lookup).
      // Not cached on purpose: logout, removal, role changes and suspension must apply on the very next request.
      include: { user: true, workspace: { select: { status: true, suspendReason: true } } },
    });
    if (!s) return null;
    const now = Date.now();
    const drop = async () => {
      await this.prisma.session.delete({ where: { id: s.id } }).catch(() => {});
      return null;
    };
    // A cookie never opens a mobile session and a bearer token never opens a web one (docs/35 B1).
    if ((via === 'bearer') !== (s.client === 'mobile')) return null;
    if (s.user.deactivatedAt) return drop();
    if (s.expiresAt.getTime() <= now) {
      // An expired mobile access token is refreshed, not deleted: the refresh token may still be good.
      if (s.client === 'mobile' && s.refreshExpiresAt && s.refreshExpiresAt.getTime() > now) return null;
      return drop();
    }

    let role: MemberRole | null = null;
    const member = s.workspaceId && !s.impersonatorUserId
      ? await this.prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: s.workspaceId, userId: s.userId } } })
      : null;
    if (s.impersonatorUserId) {
      // Support mode: the session's user IS the platform admin; losing the platform role ends it.
      if (s.user.platformRole === 'none' || !s.workspaceId) return drop();
      role = 'owner';
    } else if (s.workspaceId) {
      if (!member || member.deactivatedAt) return drop();
      role = member.role;
    }

    // Impersonation sessions never slide: they end at their fixed short TTL. Mobile access tokens never slide either
    // (the app refreshes them).
    if (!s.impersonatorUserId && s.client !== 'mobile' && s.expiresAt.getTime() - now < TTL_MS - TOUCH_AFTER_MS) {
      await this.prisma.session.update({ where: { id: s.id }, data: { expiresAt: new Date(now + TTL_MS) } }).catch(() => {});
      if (member) {
        await this.prisma.workspaceMember
          .update({ where: { workspaceId_userId: { workspaceId: member.workspaceId, userId: member.userId } }, data: { lastActiveAt: new Date(now) } })
          .catch(() => {});
      }
    }
    return {
      sessionId: s.id,
      userId: s.userId,
      workspaceId: s.workspaceId,
      workspaceStatus: s.workspace?.status ?? null,
      suspendReason: s.workspace?.suspendReason ?? null,
      role,
      platformRole: s.user.platformRole,
      emailVerified: !!s.user.emailVerifiedAt,
      impersonatorUserId: s.impersonatorUserId,
      readOnly: s.readOnly,
      totpEnabled: !!s.user.totpEnabledAt,
      platformVerifiedAt: s.platformVerifiedAt,
      csrfToken: s.csrfToken,
    };
  }

  /** Points the session at another workspace and rotates its CSRF token (the old tab's token stops working). */
  async switchWorkspace(sessionId: string, workspaceId: string | null) {
    const csrfToken = randomToken(24);
    await this.prisma.session.update({ where: { id: sessionId }, data: { workspaceId, csrfToken } });
    return csrfToken;
  }

  /** TOTP passed on this session: the Admin Panel opens for the next 12 h. */
  async markPlatformVerified(sessionId: string) {
    await this.prisma.session.update({ where: { id: sessionId }, data: { platformVerifiedAt: new Date() } });
  }

  async revoke(sessionId: string) {
    await this.prisma.session.deleteMany({ where: { id: sessionId } });
  }

  async revokeAllForUser(userId: string) {
    await this.prisma.session.deleteMany({ where: { userId } });
  }

  /** A member removed from (or re-roled in) one workspace loses only that workspace's sessions. */
  async revokeForMember(userId: string, workspaceId: string) {
    await this.prisma.session.deleteMany({ where: { userId, workspaceId } });
  }

  /** Suspend / delete a workspace: everyone in it is signed out of it (support sessions too). */
  async revokeAllForWorkspace(workspaceId: string) {
    await this.prisma.session.deleteMany({ where: { workspaceId } });
  }
}
