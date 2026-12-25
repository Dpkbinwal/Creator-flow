import { Controller, Get, HttpCode, NotFoundException, Param, Post, Query } from '@nestjs/common';
import {
  CREDIT_PACKS, CreditLedgerQuery, PLAN_TIERS, QUALITY_TIERS, StyleEstimateQuery, VIDEO_STYLES, creditPack, estimateStyleCredits, planForTier, resolveStyleRoute,
  type CreditPackId,
} from '@cf/shared';
import { parse } from '../../../platform/http';
import { AuthContext, CurrentAuth, Roles } from '../../auth/public';
import { BillingService } from './billing.service';
import { CreditsService } from './credits.service';
import { EntitlementsService } from './entitlements.service';

/**
 * docs/34 §4 / §6b: credits and the style catalog, API-first (the web studio now, the mobile app later).
 * Every member may read the wallet, the catalog and estimates (the studio shows the cost); admins buy packs.
 */
@Controller()
export class CreditsController {
  constructor(private readonly credits: CreditsService, private readonly billing: BillingService, private readonly entitlements: EntitlementsService) {}

  @Get('credits/wallet')
  wallet(@CurrentAuth() a: AuthContext) {
    return this.credits.wallet(a.workspaceId);
  }

  @Get('credits/ledger')
  ledger(@CurrentAuth() a: AuthContext, @Query() q: unknown) {
    return this.credits.ledger(a.workspaceId, parse(CreditLedgerQuery, q));
  }

  @Get('credits/packs')
  packs() {
    return { packs: CREDIT_PACKS };
  }

  /** Buy a pack: the same checkout as a plan (simulated page or a Razorpay payment link); the wallet is credited on payment. */
  @Post('credits/packs/:id/checkout')
  @Roles('admin')
  @HttpCode(200)
  buy(@CurrentAuth() a: AuthContext, @Param('id') id: string) {
    if (!creditPack(id)) throw new NotFoundException('Credit pack not found');
    return this.billing.checkout(a, { mode: 'credits', packId: id as CreditPackId });
  }

  /** What a styled video would cost before it starts: tier after plan gating, hero seconds, credits, models. */
  @Get('credits/estimate')
  async estimate(@CurrentAuth() a: AuthContext, @Query() q: unknown) {
    const b = parse(StyleEstimateQuery, q);
    const tiers = await this.credits.tiers(a.workspaceId);
    const route = resolveStyleRoute(b.style, b.tier, { allowedTiers: tiers, durationS: b.durationS, ...(b.heroSeconds !== undefined ? { heroSeconds: b.heroSeconds } : {}) });
    const est = estimateStyleCredits(route, b.durationS);
    const wallet = await this.credits.wallet(a.workspaceId);
    return { ...est, quotaUse: 1, available: wallet.available, enough: wallet.available >= est.credits, upgradeTo: route.downgraded ? planForTier(b.tier) : null };
  }

  /** GET /styles: the catalog with the tiers this workspace's plan allows. */
  @Get('styles')
  async styles(@CurrentAuth() a: AuthContext) {
    const { planId } = await this.entitlements.plan(a.workspaceId);
    return {
      planId, tiers: PLAN_TIERS[planId], allTiers: QUALITY_TIERS,
      styles: VIDEO_STYLES.map((s) => ({
        id: s.id, label: s.label, description: s.description, kit: s.kit, version: s.version,
        tiers: Object.fromEntries(QUALITY_TIERS.map((t) => [t, { lane: s.tiers[t].lane, heroSeconds: s.tiers[t].heroSeconds, allowed: PLAN_TIERS[planId].includes(t), estimate60s: estimateStyleCredits(resolveStyleRoute(s.id, t), 60).credits }])),
      })),
    };
  }
}
