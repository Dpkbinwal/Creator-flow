import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { AnalyticsQuery, CreateReportLinkBody, PullBody, UpdateReportBrandingBody, UpdateReportLinkBody } from '@cf/shared';
import { parse } from '../../../platform/http';
import { Act, AuthContext, CurrentAuth, Public, Roles } from '../../auth/public';
import { AnalyticsService } from './analytics.service';
import { ClientReportNarrativeService } from './client-report-narrative.service';
import { ClientReportsService } from './client-reports.service';

const PreviewQuery = z.object({ linkId: z.string().uuid().optional() }).strict();
const sendPdf = (res: Response, out: { pdf: Buffer; filename: string }) =>
  res.type('application/pdf').set({ 'Content-Disposition': `attachment; filename="${out.filename}"`, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).send(out.pdf);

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
  constructor(private readonly reports: ClientReportsService, private readonly narratives: ClientReportNarrativeService) {}

  // ── docs/38 §3.9: report v2 (settings, preview, narrative, PDF, send now, agency branding) ──
  @Act('client_report.manage')
  @Patch('report-links/:id')
  update(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.reports.update(a, id, parse(UpdateReportLinkBody, body ?? {}));
  }

  @Act('client_report.send')
  @Post('report-links/:id/send')
  @HttpCode(200)
  send(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.reports.sendNow(a, id);
  }

  @Act('client_report.read')
  @Get('report-links/:id/pdf')
  async pdf(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    sendPdf(res, await this.reports.pdfForTeam(a, id));
  }

  @Act('client_report.read')
  @Get('clients/:id/report/preview')
  preview(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown) {
    return this.reports.preview(a, id, parse(PreviewQuery, q ?? {}).linkId);
  }

  @Act('client_report.manage')
  @Post('clients/:id/report/narrative/refresh')
  @HttpCode(200)
  refreshNarrative(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.narratives.refresh(a, id);
  }

  @Act('client_report.read')
  @Get('report-branding')
  branding(@CurrentAuth() a: AuthContext) {
    return this.reports.branding(a);
  }

  @Act('client_report.manage')
  @Put('report-branding')
  setBranding(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    return this.reports.setBranding(a, parse(UpdateReportBrandingBody, body ?? {}));
  }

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

  /** docs/38 §3.9: the report as a PDF. The token comes in the header, or as `?t=` for a plain link (redacted from logs). */
  @Get('pdf')
  async pdf(@Headers('authorization') auth: string | undefined, @Query('t') t: string | undefined, @Res() res: Response) {
    sendPdf(res, await this.reports.pdfForToken(auth, typeof t === 'string' ? t : undefined));
  }
}
