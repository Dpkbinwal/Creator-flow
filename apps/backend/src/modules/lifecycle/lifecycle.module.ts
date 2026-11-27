import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/public';
import { EntitlementsModule } from '../billing/public/entitlements';
import { NotificationsModule } from '../notifications/public';
import { LifecycleController } from './internal/lifecycle.controller';
import { LifecycleService } from './internal/lifecycle.service';

/** Onboarding checklist + lifecycle emails (welcome, first-run nudge, trial ending, payment reminders, weekly digest). */
@Module({
  imports: [AuditModule, NotificationsModule, EntitlementsModule],
  controllers: [LifecycleController],
  providers: [LifecycleService],
  exports: [LifecycleService],
})
export class LifecycleModule {}
