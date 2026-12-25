import { ApprovalModule } from '../approval/public';
import { PublishingModule } from '../publishing/public';
import { AnalyticsModule } from '../analytics/public';
import { OpsModule } from '../ops/public';
import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/public';
import { AuditModule } from '../audit/public';
import { EntitlementsModule } from '../billing/public/entitlements';
import { AuthModule } from '../auth/public';
import { ContentModule } from '../content/public';
import { ProductionModule } from '../production/public';
import { IntelModule } from '../intel/public';
import { LearningModule } from '../learning/public';
import { AutopilotController } from './internal/autopilot.controller';
import { AutopilotService } from './internal/autopilot.service';
import { EngineService } from './internal/engine.service';
import { RealtimeGateway } from './internal/realtime.gateway';
import { RunsController } from './internal/runs.controller';
import { RunsService } from './internal/runs.service';
import { ScheduleController } from './internal/schedule.controller';
import { ScheduleService } from './internal/schedule.service';
import { StepHandlerRegistry } from './internal/step-handlers';
import { OrchestrationWorker } from './internal/worker.service';

@Module({
  imports: [EntitlementsModule, AuditModule, AuthModule, AiGatewayModule, ContentModule, ProductionModule, ApprovalModule, PublishingModule, AnalyticsModule, OpsModule, IntelModule, LearningModule],
  controllers: [RunsController, ScheduleController, AutopilotController],
  providers: [EngineService, RunsService, OrchestrationWorker, RealtimeGateway, ScheduleService, StepHandlerRegistry, AutopilotService],
  exports: [ScheduleService, RunsService],
})
export class OrchestrationModule {}
