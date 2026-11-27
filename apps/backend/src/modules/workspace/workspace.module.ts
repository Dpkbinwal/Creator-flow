import { AnalyticsModule } from '../analytics/public';
import { Module } from '@nestjs/common';
import { DashboardController } from './internal/dashboard.controller';
import { AuditModule } from '../audit/public';
import { EntitlementsModule } from '../billing/public/entitlements';
import { ClientsController } from './internal/clients.controller';
import { ProjectsController } from './internal/projects.controller';
import { WorkspaceController } from './internal/workspace.controller';

@Module({
  imports: [EntitlementsModule, AuditModule, AnalyticsModule],
  controllers: [WorkspaceController, ClientsController, ProjectsController, DashboardController],
})
export class WorkspaceModule {}
