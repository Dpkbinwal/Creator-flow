import { Body, Controller, Get, Headers, Patch, Res } from '@nestjs/common';
import type { Response } from 'express';
import { UpdateWorkspaceBody } from '@cf/shared';
import { Errors } from '../../../platform/errors';
import { parse, requireIfMatch, setEtag } from '../../../platform/http';
import { PrismaService } from '../../../platform/platform.module';
import { AuditService } from '../../audit/public';
import { AuthContext, CurrentAuth, Roles } from '../../auth/public';

@Controller('workspace')
export class WorkspaceController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  async get(@CurrentAuth() a: AuthContext, @Res({ passthrough: true }) res: Response) {
    const w = await this.prisma.workspace.findUniqueOrThrow({ where: { id: a.workspaceId } });
    setEtag(res, w.version);
    return w;
  }

  @Patch()
  @Roles('admin')
  async update(
    @CurrentAuth() a: AuthContext,
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const input = parse(UpdateWorkspaceBody, body);
    const version = requireIfMatch(ifMatch);
    const updated = await this.prisma.$transaction(async (tx) => {
      const before = await tx.workspace.findUniqueOrThrow({ where: { id: a.workspaceId } });
      const r = await tx.workspace.updateMany({ where: { id: a.workspaceId, version }, data: { ...input, version: { increment: 1 } } });
      if (r.count === 0) throw Errors.precondition('The workspace was changed by someone else. Reload and try again.', { currentVersion: before.version });
      const after = await tx.workspace.findUniqueOrThrow({ where: { id: a.workspaceId } });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'workspace.update', targetType: 'workspace', targetId: a.workspaceId, before, after: input, ip: a.ip }, tx);
      return after;
    });
    setEtag(res, updated.version);
    return updated;
  }
}
