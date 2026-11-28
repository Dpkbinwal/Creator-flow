import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { LateDecisionBody, PostingScheduleBody, SchedulePreviewQuery } from '@cf/shared';
import { parse } from '../../../platform/http';
import { PrismaService } from '../../../platform/platform.module';
import { AuthContext, CurrentAuth, RequireVerifiedEmail } from '../../auth/public';
import { ScheduleService } from './schedule.service';

/** A project's posting schedule (docs/23 §5, ADR-013). Workspace members; changes are audited. */
@Controller()
export class ScheduleController {
  constructor(private readonly schedules: ScheduleService, private readonly prisma: PrismaService) {}

  @Get('projects/:id/schedule')
  get(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.schedules.get(a, id);
  }

  /** Create or replace the schedule. If-Match "v<n>" is honoured when sent. Turning it on refuses (409) with blockers. */
  @Put('projects/:id/schedule')
  @RequireVerifiedEmail() // the planner spends: like starting a run
  save(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch: string | undefined) {
    const v = ifMatch ? Number(/(\d+)/.exec(ifMatch)?.[1] ?? NaN) : null;
    return this.schedules.save(a, id, parse(PostingScheduleBody, body), v === null || Number.isNaN(v) ? null : v);
  }

  @Post('projects/:id/schedule/pause')
  @HttpCode(200)
  pause(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.schedules.setEnabled(a, id, false);
  }

  @Post('projects/:id/schedule/resume')
  @HttpCode(200)
  @RequireVerifiedEmail()
  resume(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.schedules.setEnabled(a, id, true);
  }

  @Get('projects/:id/schedule/preview')
  preview(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown) {
    return this.schedules.preview(a, id, parse(SchedulePreviewQuery, q).days);
  }

  /** Withdraw a video from client review and cancel it: stops its run, revokes review links, cancels unpublished posts. */
  @Post('videos/:videoId/withdraw')
  @HttpCode(200)
  async withdraw(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string) {
    const me = await this.prisma.user.findUnique({ where: { id: a.userId }, select: { name: true } });
    const v = await this.schedules.withdraw(a, videoId, me?.name ?? 'a teammate');
    return { id: v.id, status: v.status, statusReason: v.statusReason };
  }

  /** A late video (missed its slot): post it as soon as it is approved, or skip it. */
  @Post('videos/:videoId/late-decision')
  @HttpCode(200)
  async lateDecision(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string, @Body() body: unknown) {
    const me = await this.prisma.user.findUnique({ where: { id: a.userId }, select: { name: true } });
    const v = await this.schedules.lateDecision(a, videoId, parse(LateDecisionBody, body).decision, { workspaceId: a.workspaceId, name: me?.name ?? 'A teammate', userId: a.userId });
    return { id: v.id, status: v.status, lateDecision: v.lateDecision, statusReason: v.statusReason };
  }
}
