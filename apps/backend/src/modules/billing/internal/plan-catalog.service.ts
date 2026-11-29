// Admin → Plans & pricing (Phase 1): the live plan catalog and trial settings.
// The database keeps only what a super admin changed (plan_catalog.data = the differences from PLAN_DEFAULTS). Every
// process (API and workers) overlays it on the shared PLANS object at start-up and every REFRESH_MS, so prices, limits
// and the trial apply everywhere within half a minute; the process that saved a change applies it at once.
// A new price reaches an existing subscriber only when they are next charged (renewal or a plan change): the
// subscription keeps the price locked for its current period (subscriptions.price_usd), see BillingService.
import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  applyPlanCatalog, billingSettings, planPrice, type BillingInterval, type Currency, PLAN_DEFAULTS, PLAN_IDS, PLANS, TRIAL_DAYS, TRIAL_PLAN,
  type AdminPlanRow, type AdminPlansView, type BillingSettingsBody, type PlanCatalogEntry, type PlanDef, type PlanId, type UpdatePlanBody,
} from '@cf/shared';
import { Errors } from '../../../platform/errors';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { DEFAULT_TAX, type TaxSettings } from './pricing';

const REFRESH_MS = 30_000;
const PAID_SELF_SERVE: PlanId[] = ['starter', 'creator', 'agency'];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

@Injectable()
export class PlanCatalogService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  /** GST rate and the seller on tax invoices (billing_settings). */
  tax: TaxSettings = { ...DEFAULT_TAX };
  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    await this.reload().catch((e) => logger.warn({ err: (e as Error).message }, 'plan catalog: using the built-in defaults'));
    this.timer = setInterval(() => void this.reload().catch(() => undefined), REFRESH_MS);
    this.timer.unref?.();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  /** Reads plan_catalog + billing_settings and applies them to PLANS / billingSettings in this process. */
  async reload() {
    const [rows, s] = await Promise.all([this.prisma.planCatalog.findMany(), this.prisma.billingSettings.findUnique({ where: { id: 'default' } })]);
    const entries: Partial<Record<PlanId, PlanCatalogEntry>> = {};
    for (const r of rows) if ((PLAN_IDS as readonly string[]).includes(r.planId)) entries[r.planId as PlanId] = r.data as PlanCatalogEntry;
    applyPlanCatalog(entries);
    billingSettings.trialDays = s?.trialDays ?? TRIAL_DAYS;
    billingSettings.trialPlan = (s?.trialPlan as PlanId | undefined) ?? TRIAL_PLAN;
    this.tax = s ? { gstRatePct: Number(s.gstRatePct), sellerLegalName: s.sellerLegalName, sellerGstin: s.sellerGstin, sellerState: s.sellerState, sellerAddress: s.sellerAddress, reportingInrPerUsd: s.reportingInrPerUsd === null ? null : Number(s.reportingInrPerUsd) } : { ...DEFAULT_TAX };
  }

  // ───────────────────────── admin ─────────────────────────

  async view(): Promise<AdminPlansView> {
    await this.reload();
    const [rows, groups, custom] = await Promise.all([
      this.prisma.planCatalog.findMany(),
      this.prisma.subscription.groupBy({ by: ['planId', 'status', 'price', 'currency', 'interval'], where: { customPrice: null, workspace: { status: { not: 'deleted' } } }, _count: { _all: true } }),
      this.prisma.subscription.groupBy({ by: ['planId'], where: { customPrice: { not: null }, workspace: { status: { not: 'deleted' } } }, _count: { _all: true } }),
    ]);
    const editors = await this.prisma.user.findMany({ where: { id: { in: rows.map((r) => r.updatedBy).filter((x): x is string => !!x) } }, select: { id: true, name: true, email: true } });
    const plans: AdminPlanRow[] = PLAN_IDS.map((id) => {
      const row = rows.find((r) => r.planId === id);
      const editor = editors.find((u) => u.id === row?.updatedBy);
      const mine = groups.filter((g) => g.planId === id);
      const n = (status: string) => mine.filter((g) => g.status === status).reduce((t, g) => t + g._count._all, 0);
      return {
        plan: { ...PLANS[id] },
        defaults: { ...PLAN_DEFAULTS[id], hidden: false, grandfather: false } as PlanDef,
        changed: Object.keys((row?.data as object | undefined) ?? {}),
        updatedAt: row?.updatedAt.toISOString() ?? null,
        updatedBy: editor ? editor.name || editor.email : null,
        subscribers: { active: n('active'), trialing: n('trialing'), pastDue: n('past_due') },
        onOldPrice: mine.filter((g) => ['active', 'past_due'].includes(g.status) && g.price !== null && Number(g.price) !== (planPrice(PLANS[id], g.currency as Currency, g.interval as BillingInterval) ?? 0)).reduce((t, g) => t + g._count._all, 0),
        customPriced: custom.find((c) => c.planId === id)?._count._all ?? 0,
      };
    });
    return { plans, settings: { ...billingSettings, ...this.tax } };
  }

  /** Saves a plan edit (stored as the differences from the defaults). Returns the plan before and after. */
  async update(id: PlanId, body: UpdatePlanBody, userId: string): Promise<{ before: PlanDef; after: PlanDef }> {
    await this.reload();
    const before = { ...PLANS[id] };
    const merged: PlanDef = { ...before, ...body, id };
    this.validate(id, merged);
    await this.save(id, merged, userId);
    return { before, after: { ...PLANS[id] } };
  }

  /** Back to the built-in defaults. */
  async reset(id: PlanId): Promise<{ before: PlanDef; after: PlanDef }> {
    await this.reload();
    const before = { ...PLANS[id] };
    await this.prisma.planCatalog.deleteMany({ where: { planId: id } });
    await this.reload();
    return { before, after: { ...PLANS[id] } };
  }

  async updateSettings(body: BillingSettingsBody, userId: string) {
    await this.reload();
    const before = { ...billingSettings, ...this.tax };
    const next = { ...before, ...body };
    if (PLANS[next.trialPlan].hidden) throw Errors.conflict(`${PLANS[next.trialPlan].name} is hidden from new buyers, so it cannot be the trial plan.`);
    await this.prisma.billingSettings.upsert({
      where: { id: 'default' },
      create: { id: 'default', ...this.settingsData(next), updatedBy: userId },
      update: { ...this.settingsData(next), updatedBy: userId },
    });
    await this.reload();
    return { before, after: { ...billingSettings, ...this.tax } };
  }

  private settingsData(n: { trialDays: number; trialPlan: PlanId } & TaxSettings) {
    return { trialDays: n.trialDays, trialPlan: n.trialPlan, gstRatePct: n.gstRatePct, sellerLegalName: n.sellerLegalName, sellerGstin: n.sellerGstin, sellerState: n.sellerState, sellerAddress: n.sellerAddress, reportingInrPerUsd: n.reportingInrPerUsd };
  }

  private validate(id: PlanId, p: PlanDef) {
    const bad = (message: string, path = 'priceUsd') => Errors.validation([{ path: [path], message }]);
    if (id === 'free') {
      if (p.priceUsd !== 0) throw bad('The Free plan always costs $0.');
      if (p.hidden) throw bad('The Free plan cannot be hidden: workspaces fall back to it.', 'hidden');
    }
    if (id === 'free' && p.priceInr !== 0) throw bad('The Free plan always costs ₹0.', 'priceInr');
    if (PAID_SELF_SERVE.includes(id) && !(p.priceUsd && p.priceUsd > 0)) throw bad(`${p.name} is bought by checkout, so it needs a price above $0.`);
    if (PAID_SELF_SERVE.includes(id) && !(p.priceInr && p.priceInr > 0)) throw bad(`${p.name} is bought by checkout, so it needs a rupee price above ₹0.`, 'priceInr');
    for (const k of ['yearlyPriceUsd', 'yearlyPriceInr'] as const) if (p[k] !== null && !(p[k]! > 0)) throw bad('A yearly price must be above 0, or blank to not offer yearly billing.', k);
    if ((p.yearlyPriceUsd === null) !== (p.yearlyPriceInr === null)) throw bad('Set the yearly price in both USD and INR, or neither.', p.yearlyPriceUsd === null ? 'yearlyPriceUsd' : 'yearlyPriceInr');
    if (id === billingSettings.trialPlan && p.hidden) throw bad(`${p.name} is the trial plan; choose another trial plan before hiding it.`, 'hidden');
    if (p.priceUsd !== null) p.priceUsd = Math.round(p.priceUsd * 100) / 100;
    for (const k of ['overageUsd', 'overageInr', 'priceInr', 'yearlyPriceUsd', 'yearlyPriceInr'] as const) if (p[k] !== null) p[k] = Math.round(p[k]! * 100) / 100;
  }

  private async save(id: PlanId, merged: PlanDef, userId: string) {
    const d = { ...PLAN_DEFAULTS[id], hidden: false, grandfather: false } as Record<string, unknown>;
    const diff: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(merged)) if (k !== 'id' && !same(v, d[k])) diff[k] = v;
    if (!Object.keys(diff).length) await this.prisma.planCatalog.deleteMany({ where: { planId: id } });
    else {
      const data = diff as Prisma.InputJsonValue;
      await this.prisma.planCatalog.upsert({ where: { planId: id }, create: { planId: id, data, updatedBy: userId }, update: { data, updatedBy: userId } });
    }
    await this.reload();
  }
}
