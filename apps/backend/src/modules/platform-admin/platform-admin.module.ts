import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/public';
import { AuthModule } from '../auth/public';
import { BillingModule, EntitlementsModule } from '../billing/public';
import { MediaModule } from '../media/public';
import { NotificationsModule } from '../notifications/public';
import { OpsModule } from '../ops/public';
import { EmailTemplatesAdminService } from './internal/email-templates-admin.service';
import { PlatformAdminService } from './internal/platform-admin.service';
import { ImpersonationController, PlatformController } from './internal/platform.controller';
import { PlatformReadService } from './internal/platform-read.service';
import { PurgeService } from './internal/purge.service';

/**
 * Admin Panel for the SaaS operator (ADR-010): cross-tenant reads, tenant and user management, the read-only support
 * view and platform TOTP. Nothing else imports this module; tenants can never reach its routes (@PlatformAdmin).
 */
@Module({
  imports: [AuditModule, AuthModule, BillingModule, EntitlementsModule, OpsModule, NotificationsModule, MediaModule],
  controllers: [PlatformController, ImpersonationController],
  providers: [PlatformReadService, PlatformAdminService, PurgeService, EmailTemplatesAdminService],
  exports: [PurgeService],
})
export class PlatformAdminModule {}
