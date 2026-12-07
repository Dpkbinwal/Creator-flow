import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/public';
import { AuditModule } from '../audit/public';
import { NotificationsModule } from '../notifications/public';
import { AlertsService } from './internal/alerts.service';
import { BackupsService } from './internal/backups.service';
import { AlertsController, OpsController } from './internal/ops.controller';
import { OpsService } from './internal/ops.service';
import { PruneService } from './internal/prune.service';
import { RetentionService } from './internal/retention.service';
import { MediaModule } from '../media/public';

/** Phase 9: alerts, notifications, backups + restore drills, the Ops page and the audit log (docs/15). */
@Module({
  imports: [AuditModule, NotificationsModule, AiGatewayModule, MediaModule],
  controllers: [AlertsController, OpsController],
  providers: [AlertsService, BackupsService, OpsService, RetentionService, PruneService],
  exports: [AlertsService, BackupsService, OpsService, RetentionService, PruneService],
})
export class OpsModule {}
