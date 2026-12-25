import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/public';
import { AuditModule } from '../audit/public';
import { LearningModule } from '../learning/public';
import { MediaModule } from '../media/public';
import { NotificationsModule } from '../notifications/public';
import { PublishingModule } from '../publishing/public';
import { RenderModule } from '../render/public';
import { AnalyticsController, ClientReportController, ClientReportLinksController } from './internal/analytics.controller';
import { AnalyticsService } from './internal/analytics.service';
import { ClientReportNarrativeService } from './internal/client-report-narrative.service';
import { ClientReportsService } from './internal/client-reports.service';
import { AnalyticsProcessor } from './internal/processor.service';

/** Phase 8: daily metric pulls and performance views (docs/03 FR-ANL). */
@Module({
  imports: [PublishingModule, AuditModule, NotificationsModule, AiGatewayModule, LearningModule, MediaModule, RenderModule],
  controllers: [AnalyticsController, ClientReportLinksController, ClientReportController],
  providers: [AnalyticsService, AnalyticsProcessor, ClientReportsService, ClientReportNarrativeService],
  exports: [AnalyticsService, AnalyticsProcessor],
})
export class AnalyticsModule {}
