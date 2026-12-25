// Light public entry for plan enforcement: loads only EntitlementsModule (Prisma), never the billing module itself,
// so auth / workspace / publishing / orchestration can import it without a circular require at start-up.
export { EntitlementsModule } from '../entitlements.module';
export { EntitlementsService, type AssertOptions } from '../internal/entitlements.service';
export { PlanCatalogService } from '../internal/plan-catalog.service';
export { CreditsService } from '../internal/credits.service';
