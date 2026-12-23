import { Body, Controller, Delete, Get, Headers, HttpCode, Patch, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { DeleteWorkspaceBody, UpdateWorkspaceBody } from '@cf/shared';
import { Errors } from '../../../platform/errors';
import { parse, requireIfMatch, setEtag } from '../../../platform/http';
import { PrismaService } from '../../../platform/platform.module';
import { AuditService } from '../../audit/public';
import { AuthContext, CurrentAuth, Roles } from '../../auth/public';
import { OffboardingService } from './offboarding.service';
import { WorkspaceDeletionService } from './workspace-deletion.service';

@Controller('workspace')
export class WorkspaceController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly offboard: OffboardingService,
    private readonly deletion: WorkspaceDeletionService,
  ) {}

  // ── docs/35 G36: workspace-wide export (owners and admins) and owner "Delete workspace" (30 days' grace) ──
  @Get('export')
  @Roles('admin')
  async latestExport(@CurrentAuth() a: AuthContext) {
    return { export: await this.offboard.latestWorkspaceExport(a) };
  }

  @Post('export')
  @Roles('admin')
  @HttpCode(202)
  startExport(@CurrentAuth() a: AuthContext) {
    return this.offboard.requestWorkspaceExport(a);
  }

  @Get('deletion')
  @Roles('admin')
  async deletionState(@CurrentAuth() a: AuthContext) {
    return { deletion: await this.deletion.get(a) };
  }

  @Post('deletion')
  @Roles('owner')
  @HttpCode(200)
  requestDeletion(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    return this.deletion.request(a, parse(DeleteWorkspaceBody, body).confirmName);
  }

  @Delete('deletion')
  @Roles('owner')
  cancelDeletion(@CurrentAuth() a: AuthContext) {
    return this.deletion.cancel(a);
  }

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
