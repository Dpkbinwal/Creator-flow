import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/public';
import { AuditModule } from '../audit/public';
import { OpsModule } from '../ops/public';
import { BillingController } from './internal/billing.controller';
import { BillingService } from './internal/billing.service';
import { CouponsService } from './internal/coupons.service';
import { CreditsController } from './internal/credits.controller';
import { EntitlementsModule } from './entitlements.module';

/** Billing & usage: subscription, simulated checkout, renewals, invoices, client cost statements. */
@Module({
  imports: [EntitlementsModule, AuditModule, OpsModule, AiGatewayModule],
  controllers: [BillingController, CreditsController],
  providers: [BillingService, CouponsService],
  exports: [BillingService, CouponsService],
})
export class BillingModule {}
