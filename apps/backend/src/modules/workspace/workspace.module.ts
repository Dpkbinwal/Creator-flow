import { AnalyticsModule } from '../analytics/public';
import { Module } from '@nestjs/common';
import { DashboardController } from './internal/dashboard.controller';
import { AuditModule } from '../audit/public';
import { EntitlementsModule } from '../billing/public/entitlements';
import { MediaModule } from '../media/public';
import { ClientsController } from './internal/clients.controller';
import { ClientsService } from './internal/clients.service';
import { OffboardingService } from './internal/offboarding.service';
import { ProjectsController } from './internal/projects.controller';
import { ProjectsService } from './internal/projects.service';
import { StyleLockController } from './internal/style-lock.controller';
import { StyleLockService } from './internal/style-lock.service';
import { VideosController } from './internal/videos.controller';
import { VideosService } from './internal/videos.service';
import { WorkspaceController } from './internal/workspace.controller';
import { WorkspaceDeletionService } from './internal/workspace-deletion.service';

@Module({
  imports: [EntitlementsModule, AuditModule, AnalyticsModule, MediaModule],
  controllers: [WorkspaceController, ClientsController, ProjectsController, VideosController, DashboardController, StyleLockController],
  providers: [OffboardingService, ProjectsService, ClientsService, VideosService, WorkspaceDeletionService, StyleLockService],
  exports: [OffboardingService, ProjectsService, ClientsService, VideosService],
})
export class WorkspaceModule {}
