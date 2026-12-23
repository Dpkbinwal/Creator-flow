import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { AnalyticsQuery, CreateReportLinkBody, PullBody } from '@cf/shared';
import { parse } from '../../../platform/http';
import { Act, AuthContext, CurrentAuth, Public, Roles } from '../../auth/public';
import { AnalyticsService } from './analytics.service';
import { ClientReportsService } from './client-reports.service';

/** Analytics (FR-ANL-01..03). Reading: any workspace member. "Sync now": admins. */
@Controller()
export class AnalyticsController {
  constructor(private readonly analytics: AnalyticsService) {}

  @Act('analytics.read')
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

  @Act('analytics.read')
  @Get('posts/:id/analytics')
  post(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.analytics.post(a, id);
  }

  @Act('analytics.read')
  @Get('projects/:id/analytics')
  project(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.analytics.project(a, id);
  }
}

/** docs/35 G14: report links for a client's results (owners and admins make and revoke them). */
@Controller()
export class ClientReportLinksController {
  constructor(private readonly reports: ClientReportsService) {}

  @Roles('admin')
  @Get('clients/:id/report-links')
  list(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.reports.list(a, id);
  }

  @Roles('admin')
  @Post('clients/:id/report-links')
  create(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.reports.create(a, id, parse(CreateReportLinkBody, body ?? {}));
  }

  @Roles('admin')
  @Delete('report-links/:id')
  revoke(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.reports.revoke(a, id);
  }
}

/** docs/35 G14: the client's report page. No session: `Authorization: Report <token>` is the only credential. */
@Public()
@Controller('client-report')
export class ClientReportController {
  constructor(private readonly reports: ClientReportsService) {}

  @Get()
  report(@Headers('authorization') auth: string | undefined) {
    return this.reports.report(auth);
  }
}
