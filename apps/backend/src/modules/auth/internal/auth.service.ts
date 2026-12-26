import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AppearancePrefs, DEFAULT_APPEARANCE, type SessionView, type SignupBody, type UpdateMeBody } from '@cf/shared';
import { config, webPublicUrl } from '../../../platform/config';
import { randomToken, sha256 } from '../../../platform/crypto';
import { Errors } from '../../../platform/errors';
import { logger } from '../../../platform/logger';
import { PrismaService, RedisService } from '../../../platform/platform.module';
import { AuditService } from '../../audit/public';
import { MessagesService } from '../../notifications/public';
import { AuthContext } from './context';
import { dummyHash, hashPassword, verifyPassword } from './password';
import { SessionsService } from './sessions.service';

const BAD_LOGIN = 'Email or password is incorrect, or the account is temporarily locked.';
const VERIFY_TTL_MS = 48 * 3600 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;
const CHANGE_EMAIL_TTL_MS = 24 * 3600 * 1000;
type TokenPurpose = 'verify_email' | 'reset_password' | 'change_email';

type Membership = { workspaceId: string; deactivatedAt: Date | null; workspace: { status: string } };

/** Sign-in links are shown in the API response only off-production with simulated email, so local testing works. */
const devLinks = () => config.NODE_ENV !== 'production';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly sessions: SessionsService,
    private readonly audit: AuditService,
    private readonly messages: MessagesService,
  ) {}

  /** Per-IP fixed window (docs/11 §3.1). Fails open if Redis is down, so login still works. */
  async rateLimit(ip: string | null, bucket = 'login') {
    const key = `cf:rl:${bucket}:${ip ?? 'unknown'}`;
    try {
      const n = await this.redis.incr(key);
      if (n === 1) await this.redis.expire(key, 60);
      if (n > config.LOGIN_RATE_LIMIT_PER_MIN) throw Errors.rateLimited();
    } catch (e) {
      if ((e as { code?: string }).code === 'RATE_LIMITED') throw e;
      logger.warn({ err: (e as Error).message }, 'auth rate limiter unavailable; failing open');
    }
  }

  /**
   * Workspace a fresh session opens in: the last one used if still allowed, else the first active one, else a
   * suspended one (the UI shows the suspended screen and the switcher), else none.
   */
  static pickWorkspace(memberships: Membership[], lastWorkspaceId: string | null): string | null {
    const usable = memberships.filter((m) => !m.deactivatedAt && m.workspace.status !== 'deleted');
    const active = usable.filter((m) => m.workspace.status === 'active');
    return (
      active.find((m) => m.workspaceId === lastWorkspaceId)?.workspaceId ??
      active[0]?.workspaceId ??
      usable[0]?.workspaceId ??
      null
    );
  }

  async login(email: string, password: string, ip: string | null, userAgent: string | null) {
    const { user, wsId } = await this.checkCredentials(email, password, ip);
    const { token, csrfToken } = await this.sessions.create(user.id, wsId, ip, userAgent); // new session = rotation
    await this.audit.record({ workspaceId: wsId, actorKind: 'user', actorId: user.id, action: 'auth.login', targetType: 'user', targetId: user.id, ip });
    return { token, profile: await this.profileFor(user.id, wsId, csrfToken) };
  }

  /**
   * docs/35 B1: the mobile app signs in with the same checks (rate limit, lockout, audit) and gets bearer tokens
   * instead of a cookie. Platform-only accounts (no workspace) cannot: the Admin Panel stays on the web.
   */
  async mobileLogin(email: string, password: string, deviceName: string | null, ip: string | null, userAgent: string | null) {
    const { user, wsId } = await this.checkCredentials(email, password, ip);
    if (!wsId) throw Errors.forbidden('This account has no workspace. The Admin Panel is only on the web.');
    const tokens = await this.sessions.createMobile(user.id, wsId, ip, userAgent, deviceName);
    await this.audit.record({ workspaceId: wsId, actorKind: 'user', actorId: user.id, action: 'auth.login', targetType: 'user', targetId: user.id, after: { client: 'mobile', device: deviceName }, ip });
    return { tokens, profile: await this.profileFor(user.id, wsId, '') };
  }

  /** docs/35 B1: rotate a mobile refresh token. 401 for an unknown, expired, revoked or re-used token. */
  async mobileRefresh(refreshToken: string, ip: string | null) {
    await this.rateLimit(ip);
    const r = await this.sessions.refreshMobile(refreshToken, ip);
    if (!r) throw Errors.unauthenticated('Sign in again.');
    return { tokens: r.tokens, profile: await this.profileFor(r.userId, r.workspaceId, '') };
  }

  private async checkCredentials(email: string, password: string, ip: string | null) {
    await this.rateLimit(ip);
    const user = await this.prisma.user.findUnique({
      where: { email },
      include: { memberships: { include: { workspace: { select: { status: true } } }, orderBy: { createdAt: 'asc' } } },
    });

    if (!user) {
      await verifyPassword(await dummyHash(), password); // equalise timing
      await this.audit.record({ workspaceId: null, actorKind: 'anonymous', action: 'auth.login_failed', after: { reason: 'unknown_email' }, ip });
      throw Errors.unauthenticated(BAD_LOGIN);
    }
    const wsId = AuthService.pickWorkspace(user.memberships, user.lastWorkspaceId);
    const fail = (reason: string) =>
      this.audit.record({ workspaceId: wsId, actorKind: 'anonymous', actorId: user.id, action: 'auth.login_failed', targetType: 'user', targetId: user.id, after: { reason }, ip });

    if (user.deactivatedAt || (!wsId && user.platformRole === 'none')) {
      await fail(user.deactivatedAt ? 'banned' : 'no_workspace');
      throw Errors.unauthenticated(BAD_LOGIN);
    }
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      await fail('locked');
      throw Errors.unauthenticated(BAD_LOGIN);
    }
    if (!(await verifyPassword(user.passwordHash, password))) {
      const count = user.failedLoginCount + 1;
      const lock = count >= config.LOCKOUT_THRESHOLD;
      await this.prisma.user.update({
        where: { id: user.id },
        data: lock
          ? { failedLoginCount: 0, lockedUntil: new Date(Date.now() + config.LOCKOUT_MINUTES * 60_000) }
          : { failedLoginCount: count },
      });
      await fail(lock ? 'bad_password_locked' : 'bad_password');
      throw Errors.unauthenticated(BAD_LOGIN);
    }

    await this.prisma.user.update({ where: { id: user.id }, data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() } });
    return { user, wsId };
  }

  /** GET /me: the caller, their current workspace, every workspace they can switch to, and their platform role. */
  async profile(a: AuthContext) {
    return this.profileFor(a.userId, a.workspaceId || null, a.csrfToken, a);
  }

  async profileFor(userId: string, workspaceId: string | null, csrfToken: string, a?: AuthContext) {
    const u = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: {
        memberships: {
          where: { deactivatedAt: null, workspace: { status: { not: 'deleted' } } },
          include: { workspace: { select: { id: true, name: true, status: true, suspendReason: true, deletionDueAt: true, subscription: { select: { planId: true, status: true } } } } },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    const workspaces = u.memberships.map((m) => ({
      id: m.workspace.id,
      name: m.workspace.name,
      role: m.role,
      status: m.workspace.status,
      plan: m.workspace.subscription?.planId ?? null,
    }));
    let current = u.memberships.find((m) => m.workspaceId === workspaceId);
    let impersonation: { by: string; readOnly: boolean; expiresAt: string; reason: string | null } | null = null;
    // docs/35 G36: deletionDueAt = the owner asked to delete the workspace (every page shows a banner until then).
    let currentWs: { id: string; name: string; status: string; suspendReason: string | null; deletionDueAt?: string | null } | null = current
      ? { id: current.workspace.id, name: current.workspace.name, status: current.workspace.status, suspendReason: current.workspace.suspendReason, deletionDueAt: current.workspace.deletionDueAt?.toISOString() ?? null }
      : null;
    let role = current?.role ?? null;
    if (a?.impersonatorUserId && workspaceId) {
      const [ws, sess] = await Promise.all([
        this.prisma.workspace.findUnique({ where: { id: workspaceId }, select: { id: true, name: true, status: true, suspendReason: true } }),
        this.prisma.session.findUnique({ where: { id: a.sessionId }, select: { expiresAt: true, impersonationReason: true } }),
      ]);
      currentWs = ws;
      role = 'owner';
      current = undefined;
      impersonation = { by: u.email, readOnly: a.readOnly, expiresAt: sess?.expiresAt.toISOString() ?? '', reason: sess?.impersonationReason ?? null };
    }
    return {
      id: u.id,
      email: u.email,
      name: u.name,
      locale: u.locale,
      themePref: u.themePref,
      appearance: readAppearance(u.appearance),
      role,
      workspace: currentWs,
      workspaces,
      platformRole: u.platformRole,
      emailVerified: !!u.emailVerifiedAt,
      impersonation,
      csrfToken,
    };
  }

  async updateMe(a: AuthContext, input: z.output<typeof UpdateMeBody>) {
    const before = await this.prisma.user.findUniqueOrThrow({ where: { id: a.userId }, select: { name: true, locale: true, themePref: true, appearance: true } });
    const { appearance, ...rest } = input;
    // Partial appearance updates merge onto what is stored, so two toggles in quick succession never drop each other.
    const data = appearance ? { ...rest, appearance: { ...readAppearance(before.appearance), ...appearance } } : rest;
    await this.prisma.user.update({ where: { id: a.userId }, data });
    await this.audit.record({ workspaceId: a.workspaceId || null, actorKind: 'user', actorId: a.userId, action: 'user.update_self', targetType: 'user', targetId: a.userId, before, after: input, ip: a.ip });
    return this.profile(a);
  }

  // ---------- self-service sign-up (ADR-010) ----------

  /** Creates the user (email unverified), their first workspace (they own it) and sends the verification link. */
  async signup(input: z.output<typeof SignupBody>, ip: string | null, userAgent: string | null) {
    await this.rateLimit(ip, 'signup');
    if (await this.prisma.user.findUnique({ where: { email: input.email }, select: { id: true } })) {
      // Sign-up necessarily reveals that an email is registered (rate-limited); login and reset never do.
      throw Errors.conflict('An account with this email already exists. Sign in or reset your password.');
    }
    const passwordHash = await hashPassword(input.password);
    const { user, ws } = await this.prisma.$transaction(async (tx) => {
      const ws = await tx.workspace.create({ data: { name: input.workspaceName, createdVia: 'signup' } });
      const user = await tx.user.create({
        data: { email: input.email, name: input.name, passwordHash, emailVerifiedAt: null, lastWorkspaceId: ws.id, lastLoginAt: new Date() },
      });
      await tx.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: 'owner' } });
      await this.audit.record({ workspaceId: ws.id, actorKind: 'user', actorId: user.id, action: 'auth.signup', targetType: 'workspace', targetId: ws.id, after: { email: input.email, workspace: input.workspaceName }, ip }, tx);
      return { user, ws };
    });
    const devLink = await this.sendVerification(user.id, user.email, user.name);
    const { token, csrfToken } = await this.sessions.create(user.id, ws.id, ip, userAgent);
    return { token, profile: { ...(await this.profileFor(user.id, ws.id, csrfToken)), devLink } };
  }

  private async issueToken(userId: string, purpose: TokenPurpose, ttlMs: number, newEmail?: string) {
    const token = randomToken(32);
    await this.prisma.$transaction([
      // One live link per purpose: a new one invalidates older ones.
      this.prisma.authToken.updateMany({ where: { userId, purpose, usedAt: null }, data: { usedAt: new Date() } }),
      this.prisma.authToken.create({ data: { userId, purpose, tokenHash: sha256(token), expiresAt: new Date(Date.now() + ttlMs), newEmail: newEmail ?? null } }),
    ]);
    return token;
  }

  private async consumeToken(token: string, purpose: TokenPurpose | TokenPurpose[]) {
    const ok = Array.isArray(purpose) ? purpose : [purpose];
    const row = await this.prisma.authToken.findUnique({ where: { tokenHash: sha256(token) } });
    if (!row || !ok.includes(row.purpose as TokenPurpose) || row.usedAt || row.expiresAt <= new Date()) throw Errors.inviteInvalid('This link is invalid, expired or already used.');
    const claimed = await this.prisma.authToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
    if (claimed.count !== 1) throw Errors.inviteInvalid('This link is invalid, expired or already used.'); // lost a double-click race
    return row;
  }

  /** Returns the link itself only off-production with simulated email (so local testing works without Resend). */
  private async sendVerification(userId: string, email: string, name: string) {
    const token = await this.issueToken(userId, 'verify_email', VERIFY_TTL_MS);
    const link = `${webPublicUrl}/verify-email?token=${encodeURIComponent(token)}`;
    const sent = await this.messages.send({
      workspaceId: null, channel: 'email', to: email, kind: 'auth.verify_email', redact: [token],
      template: 'auth.verify_email', vars: { firstName: name.split(' ')[0] || 'there', link },
    });
    return sent.status === 'simulated' && devLinks() ? link : undefined;
  }

  async resendVerification(a: AuthContext) {
    await this.rateLimit(a.ip, 'verify');
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: a.userId } });
    if (u.emailVerifiedAt) return { sent: false, alreadyVerified: true };
    const devLink = await this.sendVerification(u.id, u.email, u.name);
    return { sent: true, alreadyVerified: false, devLink };
  }

  async verifyEmail(token: string, ip: string | null) {
    await this.rateLimit(ip, 'verify');
    const row = await this.consumeToken(token, ['verify_email', 'change_email']);
    const userId = row.userId;
    if (row.purpose === 'change_email' && row.newEmail) return this.applyEmailChange(userId, row.newEmail, ip);
    const u = await this.prisma.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });
    await this.audit.record({ workspaceId: u.lastWorkspaceId, actorKind: 'user', actorId: userId, action: 'auth.email_verified', targetType: 'user', targetId: userId, ip });
    return { verified: true };
  }

  /** Always answers the same way, so it cannot be used to find out which emails have accounts. */
  async forgotPassword(email: string, ip: string | null) {
    await this.rateLimit(ip, 'reset');
    const u = await this.prisma.user.findUnique({ where: { email } });
    let devLink: string | undefined;
    if (u && !u.deactivatedAt) {
      devLink = await this.sendReset(u.id, u.email, u.name);
      await this.audit.record({ workspaceId: u.lastWorkspaceId, actorKind: 'anonymous', actorId: u.id, action: 'auth.password_reset_requested', targetType: 'user', targetId: u.id, ip });
    }
    return { ok: true, ...(devLink ? { devLink } : {}) };
  }

  /** Also used by the platform admin's "send reset link". */
  async sendReset(userId: string, email: string, name: string) {
    const token = await this.issueToken(userId, 'reset_password', RESET_TTL_MS);
    const link = `${webPublicUrl}/reset-password?token=${encodeURIComponent(token)}`;
    const sent = await this.messages.send({
      workspaceId: null, channel: 'email', to: email, kind: 'auth.reset_password', redact: [token],
      template: 'auth.reset_password', vars: { firstName: name.split(' ')[0] || 'there', link },
    });
    return sent.status === 'simulated' && devLinks() ? link : undefined;
  }

  async resetPassword(token: string, password: string, ip: string | null) {
    await this.rateLimit(ip, 'reset');
    const { userId } = await this.consumeToken(token, 'reset_password');
    const passwordHash = await hashPassword(password);
    const prev = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { emailVerifiedAt: true } });
    const u = await this.prisma.user.update({
      where: { id: userId },
      // Clicking the emailed link also proves the address.
      data: { passwordHash, failedLoginCount: 0, lockedUntil: null, ...(prev.emailVerifiedAt ? {} : { emailVerifiedAt: new Date() }) },
    });
    await this.sessions.revokeAllForUser(userId); // a reset signs out every device
    await this.audit.record({ workspaceId: u.lastWorkspaceId, actorKind: 'user', actorId: userId, action: 'auth.password_reset', targetType: 'user', targetId: userId, ip });
    return { ok: true };
  }

  // ---------- Settings → Security (G27) ----------

  private async checkPassword(a: AuthContext, password: string) {
    if (a.impersonatorUserId) throw Errors.forbidden('Support mode cannot change account security.');
    await this.rateLimit(a.ip, 'security');
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: a.userId } });
    // 403, not 401: a wrong password here must not look like an expired session to the web app.
    if (!(await verifyPassword(u.passwordHash, password))) throw Errors.forbidden('Your current password is incorrect.');
    return u;
  }

  /** Sends a confirmation link to the NEW address; nothing changes until it is clicked (the old address keeps working). */
  async requestEmailChange(a: AuthContext, newEmail: string, password: string) {
    const u = await this.checkPassword(a, password);
    if (newEmail === u.email) throw Errors.conflict('That is already your sign-in email.');
    if (await this.prisma.user.findUnique({ where: { email: newEmail }, select: { id: true } })) {
      throw Errors.conflict('Another account already uses this email.');
    }
    const token = await this.issueToken(u.id, 'change_email', CHANGE_EMAIL_TTL_MS, newEmail);
    const link = `${webPublicUrl}/verify-email?token=${encodeURIComponent(token)}`;
    const sent = await this.messages.send({
      workspaceId: null, channel: 'email', to: newEmail, kind: 'auth.change_email', redact: [token],
      template: 'auth.change_email', vars: { firstName: u.name.split(' ')[0] || 'there', newEmail, link },
    });
    await this.audit.record({ workspaceId: a.workspaceId || null, actorKind: 'user', actorId: u.id, action: 'auth.email_change_requested', targetType: 'user', targetId: u.id, after: { newEmail }, ip: a.ip });
    return { sent: true, newEmail, ...(sent.status === 'simulated' && devLinks() ? { devLink: link } : {}) };
  }

  private async applyEmailChange(userId: string, newEmail: string, ip: string | null) {
    const before = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (before.email !== newEmail) {
      const taken = await this.prisma.user.findUnique({ where: { email: newEmail }, select: { id: true } });
      if (taken) throw Errors.conflict('Another account already uses this email.');
      try {
        await this.prisma.user.update({ where: { id: userId }, data: { email: newEmail, emailVerifiedAt: new Date() } });
      } catch (e) {
        if ((e as { code?: string }).code === 'P2002') throw Errors.conflict('Another account already uses this email.');
        throw e;
      }
      await this.messages.send({
        workspaceId: null, channel: 'email', to: before.email, kind: 'auth.email_changed',
        template: 'auth.email_changed', vars: { firstName: before.name.split(' ')[0] || 'there', newEmail, appUrl: webPublicUrl },
      });
      await this.audit.record({ workspaceId: before.lastWorkspaceId, actorKind: 'user', actorId: userId, action: 'auth.email_changed', targetType: 'user', targetId: userId, before: { email: before.email }, after: { email: newEmail }, ip });
    }
    return { verified: true, emailChanged: true, email: newEmail };
  }

  /** Needs the current password; signs out every OTHER device and emails a notice. */
  async changePassword(a: AuthContext, currentPassword: string, newPassword: string) {
    const u = await this.checkPassword(a, currentPassword);
    if (currentPassword === newPassword) throw Errors.conflict('Choose a password you have not just used.');
    await this.prisma.user.update({ where: { id: u.id }, data: { passwordHash: await hashPassword(newPassword), failedLoginCount: 0, lockedUntil: null } });
    const out = await this.prisma.session.deleteMany({ where: { userId: u.id, id: { not: a.sessionId } } });
    await this.messages.send({
      workspaceId: null, channel: 'email', to: u.email, kind: 'auth.password_changed',
      template: 'auth.password_changed', vars: { firstName: u.name.split(' ')[0] || 'there', appUrl: webPublicUrl },
    });
    await this.audit.record({ workspaceId: a.workspaceId || null, actorKind: 'user', actorId: u.id, action: 'auth.password_changed', targetType: 'user', targetId: u.id, after: { otherSessionsSignedOut: out.count }, ip: a.ip });
    return { ok: true, signedOut: out.count };
  }

  async listSessions(a: AuthContext): Promise<SessionView[]> {
    const rows = await this.prisma.session.findMany({
      where: { userId: a.userId, expiresAt: { gt: new Date() } },
      include: { workspace: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return rows.map((s) => ({
      id: s.id,
      createdAt: s.createdAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(),
      ip: s.ip,
      userAgent: s.userAgent,
      workspaceName: s.workspace?.name ?? null,
      current: s.id === a.sessionId,
      support: !!s.impersonatorUserId,
    }));
  }

  async revokeSession(a: AuthContext, id: string) {
    if (id === a.sessionId) throw Errors.conflict('This is the device you are using. Use Sign out instead.');
    const out = await this.prisma.session.deleteMany({ where: { id, userId: a.userId } });
    if (!out.count) throw Errors.notFound('Session');
    await this.audit.record({ workspaceId: a.workspaceId || null, actorKind: 'user', actorId: a.userId, action: 'auth.session_revoked', targetType: 'user', targetId: a.userId, after: { sessionId: id }, ip: a.ip });
    return { revoked: 1 };
  }

  async revokeOtherSessions(a: AuthContext) {
    if (a.impersonatorUserId) throw Errors.forbidden('Support mode cannot change account security.');
    const out = await this.prisma.session.deleteMany({ where: { userId: a.userId, id: { not: a.sessionId } } });
    await this.audit.record({ workspaceId: a.workspaceId || null, actorKind: 'user', actorId: a.userId, action: 'auth.sessions_revoked', targetType: 'user', targetId: a.userId, after: { count: out.count }, ip: a.ip });
    return { revoked: out.count };
  }

  /**
   * Leave the current workspace. The only owner must hand over first, and a user cannot leave their last workspace
   * (they would be locked out; deleting the account is a support request). This session moves to another workspace.
   */
  async leaveWorkspace(a: AuthContext) {
    if (a.impersonatorUserId) throw Errors.forbidden('End support mode first.');
    if (!a.workspaceId) throw Errors.noWorkspace();
    const wsId = a.workspaceId;
    const memberships = await this.prisma.workspaceMember.findMany({
      where: { userId: a.userId },
      include: { workspace: { select: { status: true } } },
      orderBy: { createdAt: 'asc' },
    });
    const mine = memberships.find((m) => m.workspaceId === wsId);
    if (!mine) throw Errors.notFound('Workspace');
    const next = AuthService.pickWorkspace(memberships.filter((m) => m.workspaceId !== wsId), null);
    if (!next) throw Errors.conflict('This is your only workspace, so you cannot leave it. Create or join another workspace first.');
    if (mine.role === 'owner') {
      const owners = await this.prisma.workspaceMember.count({ where: { workspaceId: wsId, role: 'owner', deactivatedAt: null } });
      if (owners <= 1) throw Errors.conflict('You are the only owner. Transfer ownership to someone else first (Settings → Team).');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.workspaceMember.delete({ where: { workspaceId_userId: { workspaceId: wsId, userId: a.userId } } });
      await this.audit.record({ workspaceId: wsId, actorKind: 'user', actorId: a.userId, action: 'team.leave', targetType: 'user', targetId: a.userId, before: { role: mine.role }, ip: a.ip }, tx);
    });
    const csrfToken = await this.sessions.switchWorkspace(a.sessionId, next);
    await this.sessions.revokeForMember(a.userId, wsId); // other devices still pointed at the workspace
    await this.prisma.user.update({ where: { id: a.userId }, data: { lastWorkspaceId: next } });
    return this.profileFor(a.userId, next, csrfToken);
  }

  // ---------- multiple workspaces ----------

  async switchWorkspace(a: AuthContext, workspaceId: string) {
    if (a.impersonatorUserId) throw Errors.forbidden('End support mode first.');
    const m = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: a.userId } },
      include: { workspace: { select: { status: true } } },
    });
    if (!m || m.deactivatedAt || m.workspace.status === 'deleted') throw Errors.notFound('Workspace');
    const csrfToken = await this.sessions.switchWorkspace(a.sessionId, workspaceId);
    await this.prisma.user.update({ where: { id: a.userId }, data: { lastWorkspaceId: workspaceId } });
    await this.audit.record({ workspaceId, actorKind: 'user', actorId: a.userId, action: 'auth.switch_workspace', targetType: 'workspace', targetId: workspaceId, after: { from: a.workspaceId || null }, ip: a.ip });
    return this.profileFor(a.userId, workspaceId, csrfToken);
  }

  /** Any signed-in user can start another workspace (e.g. a freelancer's own brand); they become its owner. */
  async createWorkspace(a: AuthContext, name: string) {
    if (a.impersonatorUserId) throw Errors.forbidden('End support mode first.');
    const ws = await this.prisma.$transaction(async (tx) => {
      const ws = await tx.workspace.create({ data: { name, createdVia: 'member' } });
      await tx.workspaceMember.create({ data: { workspaceId: ws.id, userId: a.userId, role: 'owner' } });
      await this.audit.record({ workspaceId: ws.id, actorKind: 'user', actorId: a.userId, action: 'workspace.create', targetType: 'workspace', targetId: ws.id, after: { name }, ip: a.ip }, tx);
      return ws;
    });
    return this.switchWorkspace(a, ws.id);
  }
}

/** Stored appearance with defaults for missing or invalid keys (rows from before 0044 hold `{}`). */
export function readAppearance(raw: unknown): AppearancePrefs {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out: Record<string, unknown> = { ...DEFAULT_APPEARANCE };
  for (const k of Object.keys(DEFAULT_APPEARANCE) as (keyof AppearancePrefs)[]) {
    const one = AppearancePrefs.shape[k].safeParse(src[k]);
    if (one.success) out[k] = one.data;
  }
  return out as AppearancePrefs;
}
