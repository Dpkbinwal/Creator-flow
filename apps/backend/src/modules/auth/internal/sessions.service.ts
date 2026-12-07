import { Injectable } from '@nestjs/common';
import type { MemberRole, PlatformRole, WorkspaceStatus } from '@cf/shared';
import { config } from '../../../platform/config';
import { randomToken, sha256 } from '../../../platform/crypto';
import { PrismaService } from '../../../platform/platform.module';

const TTL_MS = config.SESSION_TTL_DAYS * 24 * 3600 * 1000;
const TOUCH_AFTER_MS = 5 * 60 * 1000; // extend the idle window at most every 5 min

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

  async resolve(token: string | undefined): Promise<ResolvedSession | null> {
    if (!token || token.length > 200) return null;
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
    if (s.expiresAt.getTime() <= now || s.user.deactivatedAt) return drop();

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

    // Impersonation sessions never slide: they end at their fixed short TTL.
    if (!s.impersonatorUserId && s.expiresAt.getTime() - now < TTL_MS - TOUCH_AFTER_MS) {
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
