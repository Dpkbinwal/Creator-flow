import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { AnalyticsQuery, PullBody } from '@cf/shared';
import { parse } from '../../../platform/http';
import { ApiKeyAllowed, AuthContext, CurrentAuth, Roles } from '../../auth/public';
import { AnalyticsService } from './analytics.service';

/** Analytics (FR-ANL-01..03). Reading: any workspace member. "Sync now": admins. */
@Controller()
export class AnalyticsController {
  constructor(private readonly analytics: AnalyticsService) {}

  @ApiKeyAllowed('read')
  @Get('analytics/summary')
  summary(@CurrentAuth() a: AuthContext, @Query() q: unknown) {
    return this.analytics.summary(a, parse(AnalyticsQuery, q));
  }

  @Get('analytics/export.csv')
  async csv(@CurrentAuth() a: AuthContext, @Query() q: unknown, @Res() res: Response) {
    const body = await this.analytics.csv(a, parse(AnalyticsQuery, q));
    res.type('text/csv').set('Content-Disposition', `attachment; filename="creatorflow-analytics-${new Date().toISOString().slice(0, 10)}.csv"`).send(body);
  }

  @Post('analytics/pull')
  @Roles('admin')
  @HttpCode(200)
  pull(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    return this.analytics.pull(a, parse(PullBody, body ?? {}).day);
  }

  @ApiKeyAllowed('read')
  @Get('posts/:id/analytics')
  post(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.analytics.post(a, id);
  }

  @ApiKeyAllowed('read')
  @Get('projects/:id/analytics')
  project(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.analytics.project(a, id);
  }
}
