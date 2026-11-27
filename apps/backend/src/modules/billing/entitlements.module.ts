import { Module } from '@nestjs/common';
import { EntitlementsService } from './internal/entitlements.service';

/**
 * Plan enforcement on its own: depends on Prisma only, so orchestration, workspace, publishing and auth can import it
 * without pulling in billing's own dependencies (ops, ai-gateway, audit) and without import cycles.
 */
@Module({ providers: [EntitlementsService], exports: [EntitlementsService] })
export class EntitlementsModule {}
