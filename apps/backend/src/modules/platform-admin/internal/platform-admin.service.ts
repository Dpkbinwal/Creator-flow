import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { fmtMoney, type CreateTenantBody, type Currency, type PlatformMfaSetup, type PlatformMfaStatus, type PlatformRole, type UpdateTenantBody } from '@cf/shared';
import { z } from 'zod';
import { config, platformTotpRequired, webPublicUrl } from '../../../platform/config';
import { decryptSecret, encryptSecret } from '../../../platform/crypto';
import { Errors } from '../../../platform/errors';
import { PrismaService } from '../../../platform/platform.module';
import { newTotpSecret, otpauthUri, verifyTotp } from '../../../platform/totp';
import { AuditService } from '../../audit/public';
import { AuthService, InvitesService, SessionsService, type AuthContext } from '../../auth/public';
import { BillingService } from '../../billing/public';
import { MessagesService } from '../../notifications/public';

const DAY = 86_400_000;
const SUPPORT_TTL_MS = 30 * 60 * 1000; // support view sessions end after 30 min and never slide
const MFA_WINDOW_MS = 12 * 3600 * 1000;

/**
 * Write side of the Admin Panel (ADR-010): create / change / suspend tenants, platform user actions, the read-only
 * support view (impersonation) and the platform admin's TOTP. Every action is audited; actions on a workspace are
 * written into THAT workspace's audit log as actor "platform", so the customer can see what CreatorFlow staff did.
 */
@Injectable()
export class PlatformAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly billing: BillingService,
    private readonly invites: InvitesService,
    private readonly sessions: SessionsService,
    private readonly auth: AuthService,
    private readonly messages: MessagesService,
  ) {}

  // ───────────────────────── staff notes and tags (Phase 3) ─────────────────────────

  async addNote(a: AuthContext, workspaceId: string, body: string, pinned = false) {
    await this.ws(workspaceId);
    const n = await this.prisma.workspaceNote.create({ data: { workspaceId, authorId: a.userId, body, pinned } });
    await this.record(a, null, 'platform.note_add', { type: 'workspace', id: workspaceId }, undefined, { noteId: n.id, pinned });
    return n;
  }

  /** Pin or unpin. Anyone on the staff may pin; only the author or a super admin may delete. */
  async pinNote(a: AuthContext, workspaceId: string, noteId: string, pinned: boolean) {
    const r = await this.prisma.workspaceNote.updateMany({ where: { id: noteId, workspaceId }, data: { pinned } });
    if (!r.count) throw Errors.notFound('Note');
  }

  async deleteNote(a: AuthContext, workspaceId: string, noteId: string) {
    const n = await this.prisma.workspaceNote.findFirst({ where: { id: noteId, workspaceId } });
    if (!n) throw Errors.notFound('Note');
    if (n.authorId !== a.userId && a.platformRole !== 'superadmin') throw Errors.forbidden('Only the author or a super admin can delete a note.');
    await this.prisma.workspaceNote.delete({ where: { id: noteId } });
    await this.record(a, null, 'platform.note_delete', { type: 'workspace', id: workspaceId }, { noteId, body: n.body.slice(0, 200) });
  }

  async setTags(a: AuthContext, workspaceId: string, tags: string[]) {
    const w = await this.ws(workspaceId);
    const next = [...new Set(tags)];
    await this.prisma.workspace.update({ where: { id: workspaceId }, data: { staffTags: next } });
    await this.record(a, null, 'platform.tags_set', { type: 'workspace', id: workspaceId }, { tags: w.staffTags }, { tags: next });
    return next;
  }

  /** E-mails the invoice link to the billing e-mail, or else to the workspace's owners and admins. */
  async resendInvoice(a: AuthContext, invoiceId: string) {
    const inv = await this.prisma.invoice.findUnique({ where: { id: invoiceId }, include: { workspace: { select: { name: true, billingProfile: { select: { email: true } } } } } });
    if (!inv) throw Errors.notFound('Invoice');
    const owners = await this.prisma.workspaceMember.findMany({ where: { workspaceId: inv.workspaceId, deactivatedAt: null, role: { in: ['owner', 'admin'] } }, include: { user: { select: { email: true } } } });
    const to = inv.workspace.billingProfile?.email ? [inv.workspace.billingProfile.email] : owners.map((o) => o.user.email);
    if (!to.length) throw Errors.conflict('This workspace has no billing e-mail and no owner or admin to send to.');
    const amount = fmtMoney(Number(inv.total), inv.currency as Currency);
    const link = `${webPublicUrl}/billing/invoices/${inv.id}`;
    const due = inv.status === 'open' || inv.status === 'failed';
    const results = await Promise.all(to.map((email) => this.messages.send({
      workspaceId: inv.workspaceId, channel: 'email', to: email, kind: 'billing.invoice_resend',
      subject: `CreatorFlow invoice ${inv.number} (${amount})${due ? ': payment due' : ''}`,
      body: `Hello,\n\nHere is invoice ${inv.number} for "${inv.workspace.name}": ${amount}, ${inv.status}.\n\nOpen it, print it or save it as a PDF: ${link}${due ? '\nYou can pay it from Billing in the app.' : ''}\n\nCreatorFlow`,
    })));
    await this.record(a, inv.workspaceId, 'platform.invoice_resend', { type: 'invoice', id: inv.id }, undefined, { to, statuses: results.map((r) => r.status) });
    return { sentTo: to, status: results.every((r) => r.status === 'sent') ? 'sent' : results.some((r) => r.status === 'failed') ? 'failed' : 'simulated' };
  }

  /** Platform-wide changes (no workspace), e.g. the plan catalog. */
  recordPlatform(a: AuthContext, action: string, target: { type: string; id: string }, before?: unknown, after?: unknown) {
    return this.record(a, null, action, target, before, after);
  }

  private record(a: AuthContext, workspaceId: string | null, action: string, target: { type: string; id: string }, before?: unknown, after?: unknown) {
    return this.audit.record({ workspaceId, actorKind: 'platform', actorId: a.userId, action, targetType: target.type, targetId: target.id, before, after, ip: a.ip });
  }

  private async ws(id: string) {
    const w = await this.prisma.workspace.findUnique({ where: { id } });
    if (!w) throw Errors.notFound('Workspace');
    return w;
  }

  // ───────────────────────── tenants ─────────────────────────

  /** New customer from the Admin Panel: workspace + plan (trial or active) + an owner invite to their email. */
  async createTenant(a: AuthContext, body: z.output<typeof CreateTenantBody>) {
    const ws = await this.prisma.workspace.create({ data: { name: body.name, createdVia: 'platform' } });
    await this.billing.adminSetPlan(
      ws.id,
      body.trialDays > 0 ? { planId: body.planId, status: 'trialing', trialEndsAt: new Date(Date.now() + body.trialDays * DAY).toISOString() } : { planId: body.planId, status: 'active', trialEndsAt: null },
      { userId: a.userId, ip: a.ip },
    );
    const invite = await this.invites.create(ws.id, { email: body.ownerEmail, name: body.ownerName ?? null, role: 'owner' }, { userId: a.userId, kind: 'platform', ip: a.ip });
    await this.record(a, ws.id, 'platform.workspace_created', { type: 'workspace', id: ws.id }, undefined, { name: body.name, ownerEmail: body.ownerEmail, planId: body.planId, trialDays: body.trialDays });
    return { workspaceId: ws.id, invite };
  }

  async updateTenant(a: AuthContext, id: string, body: z.output<typeof UpdateTenantBody>) {
    const w = await this.ws(id);
    if (w.status === 'deleted') throw Errors.conflict('Restore the workspace before changing it.');
    const data: Prisma.WorkspaceUpdateInput = {};
    if (body.name !== undefined) data.name = body.name;
    if (body.aiMonthlyCap !== undefined) data.aiMonthlyCap = body.aiMonthlyCap;
    if (body.aiRunCap !== undefined) data.aiRunCap = body.aiRunCap;
    if (body.limitOverrides !== undefined) data.limitOverrides = body.limitOverrides === null || !Object.keys(body.limitOverrides).length ? Prisma.DbNull : body.limitOverrides;
    if (Object.keys(data).length) {
      await this.prisma.workspace.update({ where: { id }, data: { ...data, version: { increment: 1 } } });
      const before = { name: w.name, aiMonthlyCap: Number(w.aiMonthlyCap), aiRunCap: Number(w.aiRunCap), limitOverrides: w.limitOverrides };
      await this.record(a, id, 'platform.workspace_update', { type: 'workspace', id }, before, { name: body.name, aiMonthlyCap: body.aiMonthlyCap, aiRunCap: body.aiRunCap, limitOverrides: body.limitOverrides });
    }
    if (body.planId !== undefined || body.subscriptionStatus !== undefined || body.trialEndsAt !== undefined) {
      await this.billing.adminSetPlan(id, { planId: body.planId, status: body.subscriptionStatus, trialEndsAt: body.trialEndsAt }, { userId: a.userId, ip: a.ip });
    }
    // After a plan change, so the negotiated price belongs to the new plan.
    if (body.customPrice !== undefined) await this.billing.adminSetCustomPrice(id, body.customPrice, { userId: a.userId, ip: a.ip });
    return { ok: true };
  }

  /** Nobody can work in a suspended workspace (data kept, publishing paused); its sessions end now. */
  async suspend(a: AuthContext, id: string, reason: string) {
    const w = await this.ws(id);
    if (w.status !== 'active') throw Errors.conflict(`The workspace is already ${w.status}.`);
    await this.prisma.workspace.update({ where: { id }, data: { status: 'suspended', suspendedAt: new Date(), suspendReason: reason, version: { increment: 1 } } });
    await this.sessions.revokeAllForWorkspace(id);
    await this.record(a, id, 'platform.workspace_suspend', { type: 'workspace', id }, { status: w.status }, { status: 'suspended', reason });
    return { status: 'suspended' as const };
  }

  /** Reactivates a suspended workspace, or restores a deleted one (inside the 30-day window). */
  async reactivate(a: AuthContext, id: string) {
    const w = await this.ws(id);
    if (w.status === 'active') throw Errors.conflict('The workspace is already active.');
    if (w.purgedAt) throw Errors.conflict('This workspace was purged (its data is erased) and cannot be restored.');
    if (w.status === 'deleted' && w.suspendedAt && Date.now() - w.suspendedAt.getTime() > config.WORKSPACE_RETENTION_DAYS * DAY) {
      throw Errors.conflict(`This workspace was deleted more than ${config.WORKSPACE_RETENTION_DAYS} days ago and can no longer be restored.`);
    }
    await this.prisma.workspace.update({ where: { id }, data: { status: 'active', suspendedAt: null, suspendReason: null, version: { increment: 1 } } });
    await this.record(a, id, 'platform.workspace_reactivate', { type: 'workspace', id }, { status: w.status, reason: w.suspendReason }, { status: 'active' });
    return { status: 'active' as const };
  }

  /** Soft delete: hidden from the owner, kept for 30 days so it can be restored, then purged by retention. */
  async remove(a: AuthContext, id: string, reason: string) {
    const w = await this.ws(id);
    if (w.status === 'deleted') throw Errors.conflict('The workspace is already deleted.');
    await this.prisma.workspace.update({ where: { id }, data: { status: 'deleted', suspendedAt: new Date(), suspendReason: reason, version: { increment: 1 } } });
    await this.sessions.revokeAllForWorkspace(id);
    await this.record(a, id, 'platform.workspace_delete', { type: 'workspace', id }, { status: w.status }, { status: 'deleted', reason });
    return { status: 'deleted' as const };
  }

  // ───────────────────────── users ─────────────────────────

  private async user(id: string) {
    const u = await this.prisma.user.findUnique({ where: { id } });
    if (!u) throw Errors.notFound('User');
    return u;
  }

  /** Platform ban: signs the person out everywhere and blocks sign-in to every workspace. */
  async ban(a: AuthContext, id: string, banned: boolean) {
    if (id === a.userId) throw Errors.conflict('You cannot ban yourself.');
    const u = await this.user(id);
    if (banned && u.platformRole === 'superadmin') await this.keepOneSuperadmin(id);
    await this.prisma.user.update({ where: { id }, data: { deactivatedAt: banned ? new Date() : null } });
    if (banned) await this.sessions.revokeAllForUser(id);
    await this.record(a, null, banned ? 'platform.user_ban' : 'platform.user_unban', { type: 'user', id }, { banned: !!u.deactivatedAt }, { banned });
    return { banned };
  }

  async revokeSessions(a: AuthContext, id: string) {
    await this.user(id);
    await this.sessions.revokeAllForUser(id);
    await this.record(a, null, 'platform.user_sessions_revoked', { type: 'user', id });
    return { ok: true };
  }

  async sendReset(a: AuthContext, id: string) {
    const u = await this.user(id);
    const devLink = await this.auth.sendReset(u.id, u.email, u.name);
    await this.record(a, null, 'platform.user_reset_sent', { type: 'user', id });
    return { sent: true, devLink };
  }

  async setPlatformRole(a: AuthContext, id: string, role: PlatformRole) {
    if (id === a.userId) throw Errors.conflict('You cannot change your own platform role.');
    const u = await this.user(id);
    if (u.platformRole === 'superadmin' && role !== 'superadmin') await this.keepOneSuperadmin(id);
    await this.prisma.user.update({ where: { id }, data: { platformRole: role, ...(role === 'none' ? { totpSecretEnc: null, totpEnabledAt: null } : {}) } });
    if (role === 'none') await this.prisma.session.deleteMany({ where: { userId: id, impersonatorUserId: { not: null } } });
    await this.record(a, null, 'platform.role_granted', { type: 'user', id }, { role: u.platformRole }, { role });
    return { platformRole: role };
  }

  /** Lets another super admin start over after a lost phone. */
  async resetTotp(a: AuthContext, id: string) {
    if (id === a.userId) throw Errors.conflict('Ask another super admin to reset your two-factor setup.');
    await this.user(id);
    await this.prisma.user.update({ where: { id }, data: { totpSecretEnc: null, totpEnabledAt: null } });
    await this.prisma.session.updateMany({ where: { userId: id }, data: { platformVerifiedAt: null } });
    await this.record(a, null, 'platform.totp_reset', { type: 'user', id });
    return { ok: true };
  }

  private async keepOneSuperadmin(exceptId: string) {
    const others = await this.prisma.user.count({ where: { platformRole: 'superadmin', deactivatedAt: null, id: { not: exceptId } } });
    if (!others) throw Errors.conflict('The platform needs at least one active super admin.');
  }

  // ───────────────────────── support view (impersonation) ─────────────────────────

  /**
   * A 30-minute, read-only session inside the customer's workspace. The platform admin stays themselves (userId), the
   * session carries impersonator + reason, the guard refuses every write, and the start is written to the customer's
   * own audit log with the reason.
   */
  async impersonate(a: AuthContext, workspaceId: string, reason: string, userAgent: string | null) {
    const w = await this.ws(workspaceId);
    if (w.status === 'deleted') throw Errors.conflict('Restore the workspace first.');
    const { token, csrfToken } = await this.sessions.create(a.userId, workspaceId, a.ip, userAgent, { impersonatorUserId: a.userId, readOnly: true, reason, ttlMs: SUPPORT_TTL_MS });
    await this.record(a, workspaceId, 'platform.impersonation_started', { type: 'workspace', id: workspaceId }, undefined, { reason, readOnly: true, minutes: SUPPORT_TTL_MS / 60_000 });
    return { token, csrfToken };
  }

  /** Called from the support session itself: ends it and records the end in the customer's log. */
  async endImpersonation(a: AuthContext) {
    if (!a.impersonatorUserId) throw Errors.conflict('This is not a support session.');
    await this.sessions.revoke(a.sessionId);
    await this.record(a, a.workspaceId || null, 'platform.impersonation_ended', { type: 'workspace', id: a.workspaceId });
  }

  // ───────────────────────── TOTP for platform admins ─────────────────────────

  async mfaStatus(a: AuthContext): Promise<PlatformMfaStatus> {
    const [u, s] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({ where: { id: a.userId }, select: { totpEnabledAt: true } }),
      this.prisma.session.findUnique({ where: { id: a.sessionId }, select: { platformVerifiedAt: true } }),
    ]);
    const until = s?.platformVerifiedAt ? new Date(s.platformVerifiedAt.getTime() + MFA_WINDOW_MS) : null;
    const verified = !!until && until > new Date();
    return { required: platformTotpRequired, enabled: !!u.totpEnabledAt, verified, verifiedUntil: verified ? until!.toISOString() : null };
  }

  /** Starts (or restarts, while not yet confirmed) the TOTP setup: returns the secret once. */
  async mfaSetup(a: AuthContext, email: string): Promise<PlatformMfaSetup> {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: a.userId }, select: { totpEnabledAt: true } });
    if (u.totpEnabledAt) throw Errors.conflict('Two-factor is already on. Ask another super admin to reset it.');
    const secret = newTotpSecret();
    await this.prisma.user.update({ where: { id: a.userId }, data: { totpSecretEnc: encryptSecret(secret) } });
    return { secret, otpauthUri: otpauthUri(secret, email) };
  }

  /** Confirms the setup (first code) or verifies this session; both open the Admin Panel for 12 h on this session. */
  async mfaVerify(a: AuthContext, code: string) {
    await this.auth.rateLimit(a.ip, 'totp');
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: a.userId }, select: { totpSecretEnc: true, totpEnabledAt: true } });
    if (!u.totpSecretEnc) throw Errors.conflict('Set up two-factor first.');
    if (!verifyTotp(decryptSecret(u.totpSecretEnc), code)) {
      await this.audit.record({ workspaceId: null, actorKind: 'platform', actorId: a.userId, action: 'platform.totp_failed', ip: a.ip });
      throw Errors.validation([{ path: 'code', message: 'That code is not right. Check the time on your phone and try again.' }]);
    }
    if (!u.totpEnabledAt) await this.prisma.user.update({ where: { id: a.userId }, data: { totpEnabledAt: new Date() } });
    await this.sessions.markPlatformVerified(a.sessionId);
    await this.audit.record({ workspaceId: null, actorKind: 'platform', actorId: a.userId, action: u.totpEnabledAt ? 'platform.totp_verified' : 'platform.totp_enabled', ip: a.ip });
    return this.mfaStatus(a);
  }
}
