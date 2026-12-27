import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { HealthController } from './health/health.controller';
import { AiGatewayModule } from './modules/ai-gateway/public';
import { AssistantModule } from './modules/assistant/public';
import { AuditModule } from './modules/audit/public';
import { AuthModule } from './modules/auth/public';
import { ContentModule } from './modules/content/public';
import { MediaModule } from './modules/media/public';
import { ProductionModule } from './modules/production/public';
import { ApprovalModule } from './modules/approval/public';
import { PublishingModule } from './modules/publishing/public';
import { AnalyticsModule } from './modules/analytics/public';
import { NotificationsModule } from './modules/notifications/public';
import { McpModule } from './modules/mcp/public';
import { WebhooksModule } from './modules/webhooks/public';
import { LearningModule } from './modules/learning/public';
import { HookLabModule } from './modules/learning/public/hook-lab';
import { IntelModule } from './modules/intel/public';
import { AgentModule } from './modules/agent/public';
import { AdsModule } from './modules/ads/public';
import { ClipsModule } from './modules/clips/public';
import { DubModule } from './modules/dub/public';
import { EngagementModule } from './modules/engagement/public';
import { OpsModule } from './modules/ops/public';
import { BillingModule } from './modules/billing/public';
import { LaunchModule } from './modules/launch/public';
import { LifecycleModule } from './modules/lifecycle/public';
import { PlatformAdminModule } from './modules/platform-admin/public';
import { RenderModule } from './modules/render/public';
import { OrchestrationModule } from './modules/orchestration/public';
import { WorkspaceModule } from './modules/workspace/public';
import { StyleModule } from './modules/style/public';
import { StoryModule } from './modules/story/public';
import { AudioModule } from './modules/audio/public';
import { AllExceptionsFilter } from './platform/exception.filter';
import { PlatformModule } from './platform/platform.module';

// Modules are added per phase (docs/13): review (6), publishing (7), analytics (8) still to come.
@Module({
  imports: [PlatformModule, AuditModule, AuthModule, WorkspaceModule, RenderModule, AiGatewayModule, MediaModule, ContentModule, NotificationsModule, ApprovalModule, PublishingModule, AnalyticsModule, ProductionModule, OrchestrationModule, OpsModule, BillingModule, LaunchModule, LifecycleModule, AssistantModule, PlatformAdminModule, StyleModule, McpModule, WebhooksModule, LearningModule, HookLabModule, IntelModule, AdsModule, AgentModule, ClipsModule, DubModule, EngagementModule, StoryModule, AudioModule],
  controllers: [HealthController],
  providers: [{ provide: APP_FILTER, useClass: AllExceptionsFilter }],
})
export class AppModule {}
