import { Module } from '@nestjs/common';
import { CreditsService } from './internal/credits.service';
import { EntitlementsService } from './internal/entitlements.service';
import { PlanCatalogService } from './internal/plan-catalog.service';

/**
 * Plan enforcement on its own: depends on Prisma only, so orchestration, workspace, publishing and auth can import it
 * without pulling in billing's own dependencies (ops, ai-gateway, audit) and without import cycles.
 */
// PlanCatalogService lives here so every process that enforces limits also loads the live plan catalog.
// docs/34: CreditsService (wallet, ledger, run holds) too: orchestration spends credits in its own transactions.
@Module({ providers: [EntitlementsService, PlanCatalogService, CreditsService], exports: [EntitlementsService, PlanCatalogService, CreditsService] })
export class EntitlementsModule {}
