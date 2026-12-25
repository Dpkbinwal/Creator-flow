import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApproveWeekBody, AutopilotWeeksQuery } from '@cf/shared';
import { parse } from '../../../platform/http';
import { PrismaService } from '../../../platform/platform.module';
import { Act, AuthContext, CurrentAuth } from '../../auth/public';
import { AutopilotService } from './autopilot.service';

/**
 * docs/38 §3.5 Autopilot series: the series list, the two-week view, the learning-loop best-time tip and
 * "approve the week". Approving uses the same policy action as approving one video (a person, never a key or agent).
 */
@Controller('schedules')
export class AutopilotController {
  constructor(private readonly autopilot: AutopilotService, private readonly prisma: PrismaService) {}

  @Act('schedule.read')
  @Get()
  list(@CurrentAuth() a: AuthContext) {
    return this.autopilot.list(a);
  }

  @Act('schedule.read')
  @Get(':id/weeks')
  weeks(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown) {
    return this.autopilot.weeks(a, id, parse(AutopilotWeeksQuery, q));
  }

  @Act('schedule.read')
  @Get(':id/best-time')
  bestTime(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.autopilot.bestTime(a, id);
  }

  @Act('schedule.tune')
  @Post(':id/best-time/apply')
  @HttpCode(200)
  applyBestTime(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.autopilot.applyBestTime(a, id);
  }

  @Act('schedule.tune')
  @Post(':id/best-time/dismiss')
  @HttpCode(200)
  dismissBestTime(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.autopilot.dismissBestTime(a, id);
  }

  @Act('approval.decide')
  @Post(':id/approve-week')
  @HttpCode(200)
  async approveWeek(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { weekStart } = parse(ApproveWeekBody, body);
    const me = await this.prisma.user.findUnique({ where: { id: a.userId }, select: { name: true } });
    return this.autopilot.approveWeek(a, id, weekStart, me?.name ?? 'A teammate');
  }
}
