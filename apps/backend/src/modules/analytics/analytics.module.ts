import { Module } from '@nestjs/common';
import { PublishingModule } from '../publishing/public';
import { AnalyticsController } from './internal/analytics.controller';
import { AnalyticsService } from './internal/analytics.service';
import { AnalyticsProcessor } from './internal/processor.service';

/** Phase 8: daily metric pulls and performance views (docs/03 FR-ANL). */
@Module({
  imports: [PublishingModule],
  controllers: [AnalyticsController],
  providers: [AnalyticsService, AnalyticsProcessor],
  exports: [AnalyticsService, AnalyticsProcessor],
})
export class AnalyticsModule {}
