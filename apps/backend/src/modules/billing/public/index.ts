// The ONLY importable surface of the billing module (docs/06 §4 boundary rules).
export { BillingModule } from '../billing.module';
export { BillingService } from '../internal/billing.service';
export { CouponsService } from '../internal/coupons.service';
export { EntitlementsModule } from '../entitlements.module';
export { EntitlementsService } from '../internal/entitlements.service';
export { PlanCatalogService } from '../internal/plan-catalog.service';
export { CreditsService } from '../internal/credits.service';
