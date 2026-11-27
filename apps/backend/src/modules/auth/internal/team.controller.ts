import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AcceptInviteBody, InviteBody, TransferOwnershipBody, UpdateMemberBody } from '@cf/shared';
import { Errors } from '../../../platform/errors';
import { parse } from '../../../platform/http';
import { PrismaService } from '../../../platform/platform.module';
import { AuditService } from '../../audit/public';
import { cookieOpts } from './auth.controller';
import { AuthContext, clientIp, CurrentAuth, Public, RequireVerifiedEmail, Roles } from './context';
import { SESSION_COOKIE } from './guards';
import { InvitesService } from './invites.service';
import { SessionsService } from './sessions.service';

/** Team management (docs/09 §2.1) — admin and owner. Membership state is per workspace (ADR-010). */
@Controller('team')
@Roles('admin')
export class TeamController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionsService,
    private readonly audit: AuditService,
    private readonly invites: InvitesService,
  ) {}

  @Get()
  async list(@CurrentAuth() a: AuthContext) {
    const [members, invites] = await Promise.all([
      this.prisma.workspaceMember.findMany({ where: { workspaceId: a.workspaceId }, include: { user: true }, orderBy: { createdAt: 'asc' } }),
      this.invites.listPending(a.workspaceId),
    ]);
    return {
      items: members.map((m) => ({
        userId: m.userId,
        email: m.user.email,
        name: m.user.name,
        role: m.role,
        deactivated: !!m.deactivatedAt,
        lastLoginAt: m.user.lastLoginAt,
        lastActiveAt: m.lastActiveAt,
        joinedAt: m.createdAt,
      })),
      invites,
    };
  }

  /** Email invite with a 72 h link (FR-AUTH-03). The link is also returned so it can be shared by hand. */
  @Post('invites')
  @RequireVerifiedEmail()
  async invite(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    const input = parse(InviteBody, body);
    return this.invites.create(a.workspaceId, input, { userId: a.userId, kind: 'user', ip: a.ip });
  }

  @Get('invites')
  async listInvites(@CurrentAuth() a: AuthContext) {
    return { items: await this.invites.listPending(a.workspaceId) };
  }

  @Post('invites/:id/resend')
  @RequireVerifiedEmail()
  @HttpCode(200)
  resend(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.invites.resend(a.workspaceId, id, { userId: a.userId, kind: 'user', ip: a.ip });
  }

  @Delete('invites/:id')
  @HttpCode(204)
  async revokeInvite(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.invites.revoke(a.workspaceId, id, { userId: a.userId, kind: 'user', ip: a.ip });
  }

  /** Owner only: hands the workspace to another active member; the caller becomes an admin. */
  @Post('transfer-ownership')
  @Roles('owner')
  @HttpCode(200)
  async transferOwnership(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    const { userId } = parse(TransferOwnershipBody, body);
    if (userId === a.userId) throw Errors.conflict('You already own this workspace.');
    const target = await this.prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: a.workspaceId, userId } } });
    if (!target || target.deactivatedAt) throw Errors.notFound('Member');
    await this.prisma.$transaction(async (tx) => {
      await tx.workspaceMember.update({ where: { workspaceId_userId: { workspaceId: a.workspaceId, userId } }, data: { role: 'owner' } });
      await tx.workspaceMember.update({ where: { workspaceId_userId: { workspaceId: a.workspaceId, userId: a.userId } }, data: { role: 'admin' } });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'team.transfer_ownership', targetType: 'user', targetId: userId, before: { owner: a.userId }, after: { owner: userId }, ip: a.ip }, tx);
    });
    return { owner: userId };
  }

  @Patch(':userId')
  async update(@CurrentAuth() a: AuthContext, @Param('userId', ParseUUIDPipe) userId: string, @Body() body: unknown) {
    const input = parse(UpdateMemberBody, body);
    const key = { workspaceId_userId: { workspaceId: a.workspaceId, userId } };
    const member = await this.prisma.workspaceMember.findUnique({ where: key });
    if (!member) throw Errors.notFound('Member');
    if (userId === a.userId && (input.role || input.deactivated)) {
      throw Errors.conflict('You cannot change your own role or deactivate yourself.'); // avoids locking the workspace out
    }
    if (member.role === 'owner') {
      if (a.role !== 'owner') throw Errors.forbidden('Only an owner can change another owner.');
      if (input.role) throw Errors.conflict('Use "Transfer ownership" to change who owns the workspace.');
      if (input.deactivated) {
        const owners = await this.prisma.workspaceMember.count({ where: { workspaceId: a.workspaceId, role: 'owner', deactivatedAt: null } });
        if (owners <= 1) throw Errors.conflict('A workspace needs at least one active owner.');
      }
    }
    const before = { role: member.role, deactivated: !!member.deactivatedAt };
    await this.prisma.$transaction(async (tx) => {
      await tx.workspaceMember.update({
        where: key,
        data: {
          ...(input.role ? { role: input.role } : {}),
          ...(input.deactivated !== undefined ? { deactivatedAt: input.deactivated ? new Date() : null } : {}),
        },
      });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'team.update', targetType: 'user', targetId: userId, before, after: input, ip: a.ip }, tx);
    });
    // docs/08: sessions revoked on deactivate / role change — only this workspace's; their other workspaces keep working.
    if (input.deactivated || input.role) await this.sessions.revokeForMember(userId, a.workspaceId);
    return { userId, role: input.role ?? member.role, deactivated: input.deactivated ?? before.deactivated };
  }
}

/** Public side of invites: the accept page (no session needed; an existing session of the invited user is reused). */
@Controller('invites')
export class InviteAcceptController {
  constructor(
    private readonly invites: InvitesService,
    private readonly sessions: SessionsService,
  ) {}

  @Public()
  @Get(':token')
  preview(@Param('token') token: string) {
    return this.invites.preview(token);
  }

  @Public()
  @Post(':token/accept')
  @HttpCode(200)
  async accept(@Param('token') token: string, @Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const input = parse(AcceptInviteBody, body);
    const current = await this.sessions.resolve(req.cookies?.[SESSION_COOKIE]).catch(() => null);
    const { token: sessionToken, profile } = await this.invites.accept(token, input, current?.impersonatorUserId ? null : current?.userId ?? null, clientIp(req), req.header('user-agent') ?? null);
    res.cookie(SESSION_COOKIE, sessionToken, { ...cookieOpts, maxAge: SessionsService.TTL_MS });
    return profile;
  }
}
