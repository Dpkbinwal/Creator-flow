import { AnalyticsModule } from '../analytics/public';
import { Module } from '@nestjs/common';
import { DashboardController } from './internal/dashboard.controller';
import { AuditModule } from '../audit/public';
import { EntitlementsModule } from '../billing/public/entitlements';
import { MediaModule } from '../media/public';
import { ClientsController } from './internal/clients.controller';
import { OffboardingService } from './internal/offboarding.service';
import { ProjectsController } from './internal/projects.controller';
import { ProjectsService } from './internal/projects.service';
import { VideosController } from './internal/videos.controller';
import { WorkspaceController } from './internal/workspace.controller';

@Module({
  imports: [EntitlementsModule, AuditModule, AnalyticsModule, MediaModule],
  controllers: [WorkspaceController, ClientsController, ProjectsController, VideosController, DashboardController],
  providers: [OffboardingService, ProjectsService],
  exports: [OffboardingService, ProjectsService],
})
export class WorkspaceModule {}
