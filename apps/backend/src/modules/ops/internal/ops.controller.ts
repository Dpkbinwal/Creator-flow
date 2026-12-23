import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { AlertsQuery, AuditQuery, LimitRequestBody, NotificationSettingsBody } from '@cf/shared';
import { parse } from '../../../platform/http';
import { AuthContext, CurrentAuth, PlatformAdmin, Roles } from '../../auth/public';
import { MessagesService } from '../../notifications/public';
import { AlertsService } from './alerts.service';
import { BackupsService } from './backups.service';
import { OpsService } from './ops.service';

/** Alerts: any member reads and acknowledges; admins resolve and test (docs/15 §5). */
@Controller('alerts')
export class AlertsController {
  constructor(private readonly alerts: AlertsService) {}

  @Get()
  list(@CurrentAuth() a: AuthContext, @Query() q: unknown) { return this.alerts.list(a, parse(AlertsQuery, q)); }

  @Post('test')
  @Roles('admin')
  @HttpCode(200)
  test(@CurrentAuth() a: AuthContext) { return this.alerts.test(a); }

  /** docs/35 G31: anyone who hits a plan limit can ask the owners and admins (bell, and email by their alert settings). */
  @Post('limit-request')
  @HttpCode(200)
  limitRequest(@CurrentAuth() a: AuthContext, @Body() body: unknown) { return this.alerts.limitRequest(a, parse(LimitRequestBody, body)); }

  @Post(':id/ack')
  @HttpCode(200)
  ack(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.alerts.ack(a, id); }

  @Post(':id/resolve')
  @Roles('admin')
  @HttpCode(200)
  resolve(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.alerts.resolve(a, id); }
}

/** Ops page, notification settings, backups, audit log (docs/09 §2.8). Admins only. */
@Controller()
@Roles('admin')
export class OpsController {
  constructor(private readonly ops: OpsService, private readonly alerts: AlertsService, private readonly backups: BackupsService, private readonly messages: MessagesService) {}

  @Get('ops/summary')
  summary(@CurrentAuth() a: AuthContext) { return this.ops.summary(a); }

  @Get('ops/messages')
  messagesList(@CurrentAuth() a: AuthContext, @Query('limit') limit?: string) { return this.messages.list(a.workspaceId, Math.min(200, Math.max(1, Number(limit) || 50))); }

  @Get('notification-settings')
  getSettings(@CurrentAuth() a: AuthContext) { return this.alerts.getSettings(a); }

  @Put('notification-settings')
  putSettings(@CurrentAuth() a: AuthContext, @Body() body: unknown) { return this.alerts.putSettings(a, parse(NotificationSettingsBody, body)); }

  // Backups and restore drills cover the whole installation: platform admins only (ADR-010).
  @Get('ops/backups')
  @PlatformAdmin()
  backupsList() { return this.backups.list(); }

  @Post('ops/backups')
  @PlatformAdmin('superadmin')
  @HttpCode(200)
  backup(@CurrentAuth() a: AuthContext) { return this.backups.run('manual', a); }

  @Get('ops/restore-drills')
  @PlatformAdmin()
  drills() { return this.backups.drills(); }

  @Post('ops/restore-drills')
  @PlatformAdmin('superadmin')
  @HttpCode(200)
  drill(@CurrentAuth() a: AuthContext) { return this.backups.drill(a); }

  @Get('audit')
  audit(@CurrentAuth() a: AuthContext, @Query() q: unknown) { return this.ops.auditList(a, parse(AuditQuery, q)); }

  @Get('audit/export.csv')
  async auditCsv(@CurrentAuth() a: AuthContext, @Query() q: unknown, @Res() res: Response) {
    const body = await this.ops.auditCsv(a, parse(AuditQuery, q));
    res.type('text/csv').set('Content-Disposition', `attachment; filename="creatorflow-audit-${new Date().toISOString().slice(0, 10)}.csv"`).send(body);
  }
}
