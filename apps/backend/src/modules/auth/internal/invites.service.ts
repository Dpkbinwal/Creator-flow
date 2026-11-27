import { Injectable } from '@nestjs/common';
import type { MemberRole } from '@cf/shared';
import { newPassword } from '@cf/shared';
import { webPublicUrl } from '../../../platform/config';
import { randomToken, sha256 } from '../../../platform/crypto';
import { Errors } from '../../../platform/errors';
import { PrismaService } from '../../../platform/platform.module';
import { AuditService } from '../../audit/public';
import { EntitlementsService } from '../../billing/public/entitlements';
import { MessagesService } from '../../notifications/public';
import { AuthService } from './auth.service';
import { hashPassword, verifyPassword } from './password';
import { SessionsService } from './sessions.service';

const INVITE_TTL_MS = 72 * 3600 * 1000; // FR-AUTH-03

export interface InviteActor { userId: string | null; kind: 'user' | 'platform'; ip: string | null }

/**
 * Email invites (FR-AUTH-03, ADR-010). An invite is a 72 h single-use link to one workspace + role. Accepting adds a
 * membership to an existing account (one login, many workspaces) or creates the account. Only the token's SHA-256 is
 * stored; the link is returned to the inviting admin too, so it can be shared by hand when email is not configured.
 */
@Injectable()
export class InvitesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly messages: MessagesService,
    private readonly sessions: SessionsService,
    private readonly auth: AuthService,
    private readonly entitlements: EntitlementsService,
  ) {}

  private link(token: string) {
    return `${webPublicUrl}/invite/${encodeURIComponent(token)}`;
  }

  private async deliver(workspaceId: string, email: string, token: string, role: MemberRole, inviterName: string | null) {
    const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { name: true } });
    const link = this.link(token);
    const sent = await this.messages.send({
      workspaceId, channel: 'email', to: email, kind: 'team.invite', redact: [token],
      subject: `You're invited to ${ws.name} on CreatorFlow`,
      body: `${inviterName ?? 'The CreatorFlow team'} invited you to join "${ws.name}" as ${role}.\n\nAccept the invite (valid for 72 hours):\n${link}`,
    });
    return { link, delivery: sent.status };
  }

  async create(workspaceId: string, input: { email: string; name?: string | null; role: MemberRole }, actor: InviteActor) {
    const existing = await this.prisma.workspaceMember.findFirst({ where: { workspaceId, user: { email: input.email } }, select: { deactivatedAt: true } });
    if (existing && !existing.deactivatedAt) throw Errors.conflict('This person is already a member of the workspace.');
    if (actor.kind !== 'platform') await this.entitlements.assert(workspaceId, 'seat', { email: input.email }); // Phase C
    const token = randomToken(32);
    const invite = await this.prisma.$transaction(async (tx) => {
      // One live invite per email per workspace: re-inviting replaces the old link.
      await tx.invite.updateMany({ where: { workspaceId, email: input.email, acceptedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
      const inv = await tx.invite.create({
        data: { workspaceId, email: input.email, name: input.name ?? null, role: input.role, tokenHash: sha256(token), invitedById: actor.userId, expiresAt: new Date(Date.now() + INVITE_TTL_MS) },
      });
      await this.audit.record({ workspaceId, actorKind: actor.kind === 'platform' ? 'system' : 'user', actorId: actor.userId, action: 'team.invite', targetType: 'invite', targetId: inv.id, after: { email: input.email, role: input.role, by: actor.kind }, ip: actor.ip }, tx);
      return inv;
    });
    const inviter = actor.userId ? await this.prisma.user.findUnique({ where: { id: actor.userId }, select: { name: true } }) : null;
    const { link, delivery } = await this.deliver(workspaceId, input.email, token, input.role, actor.kind === 'platform' ? null : inviter?.name ?? null);
    return { ...this.view(invite), link, delivery };
  }

  view(i: { id: string; email: string; name: string | null; role: MemberRole; expiresAt: Date; createdAt: Date; acceptedAt: Date | null; revokedAt: Date | null }) {
    const status = i.acceptedAt ? 'accepted' : i.revokedAt ? 'revoked' : i.expiresAt <= new Date() ? 'expired' : 'pending';
    return { id: i.id, email: i.email, name: i.name, role: i.role, status, expiresAt: i.expiresAt.toISOString(), createdAt: i.createdAt.toISOString() };
  }

  async listPending(workspaceId: string) {
    const rows = await this.prisma.invite.findMany({ where: { workspaceId, acceptedAt: null, revokedAt: null }, orderBy: { createdAt: 'desc' } });
    return rows.map((r) => this.view(r));
  }

  /** New token + fresh 72 h window; the previous link stops working. */
  async resend(workspaceId: string, id: string, actor: InviteActor) {
    const inv = await this.prisma.invite.findFirst({ where: { id, workspaceId, acceptedAt: null, revokedAt: null } });
    if (!inv) throw Errors.notFound('Invite');
    const token = randomToken(32);
    const updated = await this.prisma.invite.update({ where: { id }, data: { tokenHash: sha256(token), expiresAt: new Date(Date.now() + INVITE_TTL_MS) } });
    await this.audit.record({ workspaceId, actorKind: 'user', actorId: actor.userId, action: 'team.invite_resend', targetType: 'invite', targetId: id, ip: actor.ip });
    const inviter = actor.userId ? await this.prisma.user.findUnique({ where: { id: actor.userId }, select: { name: true } }) : null;
    return { ...this.view(updated), ...(await this.deliver(workspaceId, inv.email, token, inv.role, inviter?.name ?? null)) };
  }

  async revoke(workspaceId: string, id: string, actor: InviteActor) {
    const r = await this.prisma.invite.updateMany({ where: { id, workspaceId, acceptedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!r.count) throw Errors.notFound('Invite');
    await this.audit.record({ workspaceId, actorKind: 'user', actorId: actor.userId, action: 'team.invite_revoke', targetType: 'invite', targetId: id, ip: actor.ip });
  }

  private async live(token: string) {
    const inv = await this.prisma.invite.findUnique({ where: { tokenHash: sha256(token) }, include: { workspace: { select: { id: true, name: true, status: true } } } });
    if (!inv || inv.acceptedAt || inv.revokedAt || inv.expiresAt <= new Date() || inv.workspace.status === 'deleted') throw Errors.inviteInvalid();
    return inv;
  }

  /** Public preview for the accept page. */
  async preview(token: string) {
    const inv = await this.live(token);
    const user = await this.prisma.user.findUnique({ where: { email: inv.email }, select: { id: true, deactivatedAt: true } });
    const inviter = inv.invitedById ? await this.prisma.user.findUnique({ where: { id: inv.invitedById }, select: { name: true } }) : null;
    return {
      workspace: { name: inv.workspace.name },
      email: inv.email,
      name: inv.name,
      role: inv.role,
      invitedBy: inviter?.name ?? null,
      accountExists: !!user && !user.deactivatedAt,
      expiresAt: inv.expiresAt.toISOString(),
    };
  }

  /**
   * Accepts an invite. Existing account: proven by a live session of the same user or by its password.
   * New account: name + password, created already verified (the link came to their inbox).
   * Returns a new session in the invited workspace.
   */
  async accept(token: string, body: { name?: string; password?: string }, signedInUserId: string | null, ip: string | null, userAgent: string | null) {
    await this.auth.rateLimit(ip, 'invite');
    const inv = await this.live(token);
    const user = await this.prisma.user.findUnique({ where: { email: inv.email } });
    if (user?.deactivatedAt) throw Errors.inviteInvalid();

    if (user) {
      const provenBySession = signedInUserId === user.id;
      if (!provenBySession) {
        if (!body.password || !(await verifyPassword(user.passwordHash, body.password))) {
          throw Errors.unauthenticated('This email already has a CreatorFlow account. Enter its password to accept.');
        }
      }
    } else {
      const pw = newPassword.safeParse(body.password ?? '');
      if (!body.name?.trim() || !pw.success) throw Errors.validation({ name: 'required', password: 'at least 12 characters' });
    }

    const userId = await this.prisma.$transaction(async (tx) => {
      // Claim the invite first so a double submit cannot add the member twice.
      const claimed = await tx.invite.updateMany({ where: { id: inv.id, acceptedAt: null, revokedAt: null }, data: { acceptedAt: new Date() } });
      if (claimed.count !== 1) throw Errors.inviteInvalid();
      const u =
        user ??
        (await tx.user.create({ data: { email: inv.email, name: body.name!.trim(), passwordHash: await hashPassword(body.password!), emailVerifiedAt: new Date() } }));
      await tx.workspaceMember.upsert({
        where: { workspaceId_userId: { workspaceId: inv.workspaceId, userId: u.id } },
        create: { workspaceId: inv.workspaceId, userId: u.id, role: inv.role, invitedById: inv.invitedById },
        update: { role: inv.role, deactivatedAt: null, invitedById: inv.invitedById },
      });
      await tx.user.update({ where: { id: u.id }, data: { lastWorkspaceId: inv.workspaceId, lastLoginAt: new Date(), ...(u.emailVerifiedAt ? {} : { emailVerifiedAt: new Date() }) } });
      await this.audit.record({ workspaceId: inv.workspaceId, actorKind: 'user', actorId: u.id, action: 'team.invite_accepted', targetType: 'invite', targetId: inv.id, after: { role: inv.role, newAccount: !user }, ip }, tx);
      return u.id;
    });
    const { token: sessionToken, csrfToken } = await this.sessions.create(userId, inv.workspaceId, ip, userAgent);
    return { token: sessionToken, profile: await this.auth.profileFor(userId, inv.workspaceId, csrfToken) };
  }
}
