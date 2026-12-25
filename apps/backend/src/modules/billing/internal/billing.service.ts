import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Prisma, type BillingProfile, type Coupon, type Invoice, type Subscription } from '@prisma/client';
import {
  billingSettings, creditPack, fmtMoney, intervalMonths, PLAN_IDS, planOverage, planPrice, PLANS, SIM_CARDS,
  type BillingInterval, type BillingProfileBody, type BillingProfileView, type BillingSummary, type ChangePlanBody, type CheckoutBody, type CheckoutResult,
  type ClientStatementsView, type Currency, type InvoiceKind, type InvoiceLine, type InvoiceParty, type InvoiceStatus, type InvoiceView, type PlanId,
  type CreditNoteBody, type CreditNoteView, type QuoteBody, type QuoteView, type SimCard, type StatementsQuery, type SubscriptionStatus, type SubscriptionView, type TaxLine,
} from '@cf/shared';
import { billingSimulation, config, runsWorker, webPublicUrl } from '../../../platform/config';
import { PeriodicJobs } from '../../../platform/scheduler';
import { randomToken } from '../../../platform/crypto';
import { Errors } from '../../../platform/errors';
import { logger } from '../../../platform/logger';
import { PrismaService, RedisService } from '../../../platform/platform.module';
import { RealtimePublisher } from '../../../platform/realtime';
import { AiBudget } from '../../ai-gateway/public';
import { AuditService } from '../../audit/public';
import type { AuthContext } from '../../auth/public';
import { AlertsService } from '../../ops/public';
import { CreditsService } from './credits.service';
import { SimulatedPayments, type Card, type PaymentsProvider } from './payments';
import { PlanCatalogService } from './plan-catalog.service';
import { couponDiscount, couponMismatch, couponRefusal, couponText, creditSplit, discountLine, gstLines, sellerParty } from './pricing';
import type { CreditNote } from '@prisma/client';
import { razorpayFromConfig } from './razorpay';

const DAY = 86_400_000;
const CHECKOUT_TTL_S = 30 * 60;
const round2 = (n: number) => Math.round(n * 100) / 100;
const monthOf = (d: Date) => d.toISOString().slice(0, 7);
const shortDate = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const periodWord = (i: BillingInterval) => (i === 'year' ? 'yearly' : 'monthly');

/** Same day next month, clamped to the month's last day (Jan 31 → Feb 28). */
export function addMonths(d: Date, n: number): Date {
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + n;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d.getUTCDate(), last), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()));
}

/** Subtotal, GST (Indian buyers only) and total of a set of invoice lines, with the parties a tax invoice prints. */
/** total = what is due: subtotal + GST − account credit (credit comes off after tax, so the taxable value is unchanged). */
interface Bill { subtotal: number; taxLines: TaxLine[]; taxTotal: number; creditApplied: number; total: number; buyer: InvoiceParty | null; seller: InvoiceParty | null }
/** What a checkout charges, worked out once when it starts. */
interface Quote {
  kind: InvoiceKind | null;
  currency: Currency;
  interval: BillingInterval;
  lines: InvoiceLine[];
  bill: Bill;
  /** The plan price per period this purchase locks in. */
  price: number;
  periodStart: Date;
  periodEnd: Date;
  /** The coupon discounting this charge: a code entered now (new) or one the workspace already has. */
  coupon: Coupon | null;
  couponNew: boolean;
  /** Charges the coupon covers from this one on; null = forever. */
  couponPeriods: number | null;
  couponRefusal: string | null;
}
type StoredQuote = Omit<Quote, 'periodStart' | 'periodEnd' | 'coupon'> & { periodStart: string; periodEnd: string; couponId: string | null };
/**
 * A checkout in progress (Postgres `checkout_sessions`, docs/29 B7; it was Redis). The quote is fixed when the checkout
 * starts: the customer pays exactly that, on our simulated page within 30 minutes or on the provider's page possibly
 * hours later, and the invoice records it. The session is consumed in the transaction that applies the payment.
 */
interface CheckoutSession { workspaceId: string; userId: string; mode: 'plan' | 'card' | 'credits'; planId?: PlanId; packId?: string; interval?: BillingInterval; quote?: StoredQuote; amount?: number; currency?: Currency; quotedAt?: string; linkId?: string }
/** Pay-by-link sessions live as long as the link (24 h) plus a margin for the webhook. */
const LINK_TTL_MS = 24 * 3_600_000;
type Tx = Prisma.TransactionClient;

/**
 * Billing (docs/18 Admin › Billing). One subscription per workspace: a 14-day Agency trial, then a paid plan through
 * checkout. Upgrades are immediate and prorated; downgrades and cancellations take effect at the end of the period.
 * Renewals run from the database (catch-up after downtime, idempotent per period) and bill the next period plus the
 * ending period's overage. A declined renewal makes the subscription past due and raises an alert; a new card retries
 * the unpaid invoices. Plan limits are measured and alerted, never enforced (BRD §6.2).
 */
@Injectable()
export class BillingService implements OnApplicationBootstrap, OnModuleDestroy {
  @Inject(PeriodicJobs) private readonly periodic!: PeriodicJobs;
  private timer?: NodeJS.Timeout;
  private running = false;
  /** Razorpay when its keys are set, otherwise simulated test cards. */
  private readonly payments: PaymentsProvider = razorpayFromConfig() ?? new SimulatedPayments();

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly realtime: RealtimePublisher,
    private readonly audit: AuditService,
    private readonly alerts: AlertsService,
    private readonly budget: AiBudget,
    private readonly catalog: PlanCatalogService,
    private readonly credits: CreditsService,
  ) {}

  onApplicationBootstrap() {
    if (!runsWorker) return;
    this.periodic.every('billing.tick', config.BILLING_TICK_MS, () => this.tick());
    setTimeout(() => void this.periodic.run('billing.tick'), 7_000).unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.renew();
      await this.checkPlanLimits();
    } catch (e) {
      logger.error({ err: e }, 'billing tick failed');
    } finally {
      this.running = false;
    }
  }

  // ───────────────────────── subscription ─────────────────────────

  /** Every workspace has a subscription; the first read starts the trial. */
  async ensure(workspaceId: string, db: Tx | PrismaService = this.prisma): Promise<Subscription> {
    const found = await db.subscription.findUnique({ where: { workspaceId } });
    if (found) return found;
    const now = new Date();
    const end = new Date(now.getTime() + billingSettings.trialDays * DAY);
    await db.subscription.createMany({ data: [{ workspaceId, planId: billingSettings.trialPlan, status: 'trialing', periodStart: now, periodEnd: end, trialEndsAt: end, provider: this.payments.id }], skipDuplicates: true });
    return db.subscription.findUniqueOrThrow({ where: { workspaceId } });
  }

  /** Locks the workspace's subscription row for the rest of the transaction (one billing change at a time). */
  private async locked(tx: Tx, workspaceId: string): Promise<Subscription> {
    await this.ensure(workspaceId, tx);
    await tx.$queryRaw`SELECT 1 FROM subscriptions WHERE workspace_id = ${workspaceId}::uuid FOR UPDATE`;
    return tx.subscription.findUniqueOrThrow({ where: { workspaceId } });
  }

  private subView(s: Subscription, coupon: Coupon | null): SubscriptionView {
    return {
      planId: s.planId as PlanId, status: s.status as SubscriptionStatus,
      periodStart: s.periodStart.toISOString(), periodEnd: s.periodEnd.toISOString(), trialEndsAt: s.trialEndsAt?.toISOString() ?? null,
      cancelAtPeriodEnd: s.cancelAtPeriodEnd, scheduledPlanId: (s.scheduledPlanId as PlanId | null) ?? null,
      paymentMethod: s.pmLast4 ? { brand: s.pmBrand ?? 'Card', last4: s.pmLast4 } : null,
      price: this.currentPrice(s), customPrice: s.customPrice !== null,
      currency: s.currency as Currency, interval: s.interval as BillingInterval, scheduledInterval: (s.scheduledInterval as BillingInterval | null) ?? null,
      coupon: coupon ? { code: coupon.code, summary: couponText(coupon), periodsLeft: s.couponPeriodsLeft } : null,
      creditBalance: Number(s.creditBalance),
    };
  }
  private couponOf(s: Subscription, db: Tx | PrismaService = this.prisma) {
    return s.couponId ? db.coupon.findUnique({ where: { id: s.couponId } }) : Promise.resolve(null);
  }
  private catalogPrice(planId: PlanId, currency: Currency, interval: BillingInterval): number | null {
    return planPrice(PLANS[planId], currency, interval);
  }
  /** What the subscription pays per period for its plan now: a negotiated price, the price locked for this period, or the catalog. */
  private currentPrice(s: Subscription): number | null {
    if (s.customPrice !== null) return Number(s.customPrice);
    if (s.price !== null) return Number(s.price);
    return this.catalogPrice(s.planId as PlanId, s.currency as Currency, s.interval as BillingInterval);
  }
  /**
   * The plan price for the next period. Staying on the same plan and period keeps a negotiated price, and on a
   * grandfathered plan the price locked now; otherwise the catalog price applies (catalog changes land here, at renewal).
   */
  private renewalPrice(s: Subscription, next: PlanId, interval: BillingInterval): number {
    const catalog = this.catalogPrice(next, s.currency as Currency, interval) ?? 0;
    if (next !== s.planId || interval !== s.interval) return catalog;
    if (s.customPrice !== null) return Number(s.customPrice);
    if (PLANS[next].grandfather && s.price !== null) return Number(s.price);
    return catalog;
  }
  /** A paid plan is running: its currency stays fixed until it ends. */
  private paying(s: Subscription) {
    return (s.status === 'active' || s.status === 'past_due') && s.planId !== 'free' && (this.currentPrice(s) ?? 0) > 0;
  }
  private currencyFor(p: Pick<BillingProfile, 'country'> | null): Currency {
    return p?.country === 'IN' ? 'INR' : 'USD';
  }
  private profileOf(workspaceId: string, db: Tx | PrismaService = this.prisma) {
    return db.billingProfile.findUnique({ where: { workspaceId } });
  }
  private profileView(p: BillingProfile | null): BillingProfileView | null {
    return p ? { legalName: p.legalName, country: p.country, state: p.state, gstin: p.gstin, address: p.address, postalCode: p.postalCode, email: p.email, currency: this.currencyFor(p) } : null;
  }
  private party(p: BillingProfile | null): InvoiceParty | null {
    return p ? { legalName: p.legalName, country: p.country, state: p.state, gstin: p.gstin, address: p.address, postalCode: p.postalCode, email: p.email } : null;
  }
  /** Subtotal, GST for Indian buyers (CGST + SGST in the seller's state, IGST elsewhere) and the total due. */
  private async bill(db: Tx | PrismaService, workspaceId: string, lines: InvoiceLine[], credit = 0): Promise<Bill> {
    const buyer = this.party(await this.profileOf(workspaceId, db));
    const subtotal = round2(lines.reduce((t, l) => t + l.amountUsd, 0));
    const taxLines = gstLines(subtotal, buyer, this.catalog.tax);
    const taxTotal = round2(taxLines.reduce((t, l) => t + l.amount, 0));
    const gross = round2(subtotal + taxTotal);
    const creditApplied = round2(Math.max(0, Math.min(credit, gross)));
    return { subtotal, taxLines, taxTotal, creditApplied, total: round2(gross - creditApplied), buyer, seller: taxLines.length ? sellerParty(this.catalog.tax) : null };
  }
  private card(s: Pick<Subscription, 'pmBrand' | 'pmLast4'>): Card | null {
    return s.pmLast4 ? { brand: s.pmBrand ?? 'Card', last4: s.pmLast4 } : null;
  }
  private changed(workspaceId: string) {
    this.realtime.workspace(workspaceId, { type: 'billing.updated', payload: { at: new Date().toISOString() } });
  }

  /** Projects that produced a final video in [from, to). */
  private async videos(workspaceId: string, from: Date, to: Date, db: Tx | PrismaService = this.prisma) {
    const r = await db.$queryRaw<{ n: number }[]>`
      SELECT count(DISTINCT video_id)::int AS n FROM media_versions
      WHERE workspace_id = ${workspaceId}::uuid AND created_at >= ${from} AND created_at < ${to}`;
    return r[0]?.n ?? 0;
  }

  private overage(planId: PlanId, currency: Currency, videos: number) {
    const p = PLANS[planId];
    const unit = planOverage(p, currency);
    const extra = p.videos === null ? 0 : Math.max(0, videos - p.videos);
    return { videos: extra, unit: unit ?? 0, amount: unit === null ? 0 : round2(extra * unit) };
  }

  private planLine(planId: PlanId, from: Date, to: Date, amount: number, interval: BillingInterval = 'month', label?: string): InvoiceLine {
    const p = PLANS[planId];
    return { description: label ?? `${p.name} plan${interval === 'year' ? ' (yearly)' : ''}, ${shortDate(from)} – ${shortDate(to)}`, quantity: 1, unitUsd: amount, amountUsd: round2(amount) };
  }
  private overageLine(planId: PlanId, extra: number, unit: number): InvoiceLine {
    const p = PLANS[planId];
    return { description: `Overage: ${extra} video${extra === 1 ? '' : 's'} above the ${p.name} plan's ${p.videos}`, quantity: extra, unitUsd: unit, amountUsd: round2(extra * unit) };
  }

  /**
   * What the next renewal charges: the next period's plan (a scheduled plan or period, or Free after a cancel), the
   * coupon's discount while it still covers that plan and period, and the ending period's overage.
   */
  private async renewalLines(db: Tx | PrismaService, sub: Subscription, videos: number) {
    const ending = sub.planId as PlanId;
    const currency = sub.currency as Currency;
    const nextPlan = (sub.cancelAtPeriodEnd ? 'free' : (sub.scheduledPlanId ?? sub.planId)) as PlanId;
    const nextInterval: BillingInterval = nextPlan === 'free' ? 'month' : ((sub.scheduledInterval ?? sub.interval) as BillingInterval);
    const start = sub.periodEnd;
    const end = addMonths(start, intervalMonths(nextInterval));
    const price = this.renewalPrice(sub, nextPlan, nextInterval);
    const lines: InvoiceLine[] = [];
    let couponUsed = false;
    if (price > 0) {
      lines.push(this.planLine(nextPlan, start, end, price, nextInterval));
      const c = await this.couponOf(sub, db);
      if (c && !couponMismatch(c, nextPlan, nextInterval)) {
        const d = couponDiscount(c, price, currency);
        if (d > 0) { lines.push(discountLine(c, d, currency)); couponUsed = true; }
      }
    }
    const over = sub.status === 'active' ? this.overage(ending, currency, videos) : { videos: 0, unit: 0, amount: 0 };
    if (over.amount > 0) lines.push(this.overageLine(ending, over.videos, over.unit));
    return { nextPlan, nextInterval, start, end, price, lines, couponUsed, over };
  }
  /** After a discounted charge: one charge fewer left on the coupon; none left → the coupon comes off. */
  private couponAfterUse(left: number | null, couponId: string | null) {
    if (!couponId) return { couponId: null, couponPeriodsLeft: null };
    if (left === null) return { couponId, couponPeriodsLeft: null };
    return left - 1 > 0 ? { couponId, couponPeriodsLeft: left - 1 } : { couponId: null, couponPeriodsLeft: null };
  }

  // ───────────────────────── summary ─────────────────────────

  async summary(a: AuthContext): Promise<BillingSummary> {
    const ws = a.workspaceId;
    const sub = await this.ensure(ws);
    const plan = PLANS[sub.planId as PlanId];
    const [profile, coupon] = await Promise.all([this.profileOf(ws), this.couponOf(sub)]);
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const nextMonth = addMonths(monthStart, 1);
    const lastMonthStart = addMonths(monthStart, -1);
    const sixAgo = addMonths(monthStart, -5);

    const [counts, spendRows, videoRows, categories, workspace] = await Promise.all([
      this.prisma.$queryRaw<{ videos: number; accounts: number; clients: number }[]>`
        SELECT
          (SELECT count(DISTINCT video_id) FROM media_versions WHERE workspace_id = ${ws}::uuid AND created_at >= ${sub.periodStart} AND created_at < ${sub.periodEnd})::int AS videos,
          (SELECT count(*) FROM social_accounts WHERE workspace_id = ${ws}::uuid AND status <> 'disconnected')::int AS accounts,
          (SELECT count(*) FROM clients WHERE workspace_id = ${ws}::uuid AND archived_at IS NULL)::int AS clients`,
      this.prisma.$queryRaw<{ month: string; cost: Prisma.Decimal }[]>`
        SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM') AS month, sum(cost) AS cost FROM ai_usage
        WHERE workspace_id = ${ws}::uuid AND at >= ${sixAgo} AND at < ${nextMonth} GROUP BY 1`,
      this.prisma.$queryRaw<{ month: string; videos: number }[]>`
        SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month, count(DISTINCT video_id)::int AS videos FROM media_versions
        WHERE workspace_id = ${ws}::uuid AND created_at >= ${sixAgo} AND created_at < ${nextMonth} GROUP BY 1`,
      this.budget.usage(ws, 'capability'),
      this.prisma.workspace.findUniqueOrThrow({ where: { id: ws }, select: { aiMonthlyCap: true } }),
    ]);
    const c = counts[0]!;
    const cost = new Map(spendRows.map((r) => [r.month, Number(r.cost)]));
    const vids = new Map(videoRows.map((r) => [r.month, r.videos]));
    const months = Array.from({ length: 6 }, (_, i) => {
      const m = monthOf(addMonths(sixAgo, i));
      return { month: m, costUsd: round2(cost.get(m) ?? 0), videos: vids.get(m) ?? 0 };
    });
    const cur = months[5]!;
    const prev = months[4]!;
    const elapsed = Math.max((now.getTime() - monthStart.getTime()) / (nextMonth.getTime() - monthStart.getTime()), 1 / 31);

    const next = sub.status === 'trialing' || sub.status === 'active' ? await this.renewalLines(this.prisma, sub, c.videos) : null;
    let nextInvoice: BillingSummary['nextInvoice'] = null;
    if (next) {
      const b = await this.bill(this.prisma, ws, next.lines, Number(sub.creditBalance));
      nextInvoice = { at: sub.periodEnd.toISOString(), totalUsd: b.total, lines: next.lines, taxLines: b.taxLines, creditApplied: b.creditApplied };
    }
    const over = next?.over ?? { videos: 0, amount: 0 };
    void lastMonthStart;
    return {
      currency: this.paying(sub) ? (sub.currency as Currency) : this.currencyFor(profile),
      profile: this.profileView(profile),
      payments: this.payments.id === 'simulated' ? 'simulated' : 'live',
      provider: this.payments.id,
      subscription: this.subView(sub, coupon),
      plan,
      plans: PLAN_IDS.map((id) => ({ ...PLANS[id] })),
      usage: {
        videos: { used: c.videos, limit: plan.videos },
        socialAccounts: { used: c.accounts, limit: plan.socialAccounts },
        clients: { used: c.clients, limit: plan.clients },
        overageVideos: over.videos, overageUsd: over.amount,
      },
      nextInvoice,
      spend: {
        month: cur.month,
        monthToDateUsd: cur.costUsd,
        projectedUsd: round2(cur.costUsd / elapsed),
        lastMonthUsd: prev.costUsd,
        videosThisMonth: cur.videos,
        costPerVideoUsd: cur.videos ? round2(cur.costUsd / cur.videos) : null,
        costPerVideoLastMonthUsd: prev.videos ? round2(prev.costUsd / prev.videos) : null,
        aiCapUsd: Number(workspace.aiMonthlyCap),
      },
      months,
      categories: categories.rows,
    };
  }

  // ───────────────────────── checkout (simulated provider page) ─────────────────────────

  private paymentsOn() {
    if (this.payments.id === 'simulated' && !billingSimulation) throw Errors.conflict('Payments are not connected yet. Configure a payment provider to change plans.');
  }

  /**
   * Step 1: work out what is due now (plan, discount, GST), remember it (one-time, 30 min) and send the browser to the
   * provider's checkout page. A purchase that costs nothing (a 100% coupon) is applied at once.
   */
  async checkout(a: AuthContext, body: CheckoutBody): Promise<CheckoutResult> {
    this.paymentsOn();
    const sub = await this.ensure(a.workspaceId);
    const s: CheckoutSession = { workspaceId: a.workspaceId, userId: a.userId, mode: body.mode };
    if (body.mode === 'plan') {
      this.checkPlanChoice(sub, body.planId, body.interval, body.coupon);
      const q = await this.quote(this.prisma, sub, body.planId, body.interval, body.coupon);
      if (q.couponRefusal) throw Errors.conflict(q.couponRefusal);
      Object.assign(s, { planId: body.planId, interval: body.interval, quote: this.storeQuote(q) });
      if (q.bill.total <= 0) return { url: await this.applyFree(a, s) };
    } else if (body.mode === 'credits') {
      // docs/34 §4: a credit pack, one-time, in the buyer's currency (GST for Indian buyers, like a plan).
      const q = await this.creditsQuote(this.prisma, sub, body.packId);
      Object.assign(s, { packId: body.packId, quote: this.storeQuote(q) });
      if (q.bill.total <= 0) return { url: await this.applyFree(a, s) };
    }
    const token = randomToken(24);
    if (this.payments.createLink) return this.hostedCheckout(a, s, token);
    await this.saveSession(token, s, CHECKOUT_TTL_S * 1000);
    return { url: `/api/v1/billing/sim-checkout/${token}` };
  }

  // ───────────── checkout sessions (Postgres, docs/29 B7) ─────────────

  private async saveSession(token: string, s: CheckoutSession, ttlMs: number) {
    await this.prisma.checkoutSession.create({ data: { token, workspaceId: s.workspaceId, data: s as unknown as Prisma.InputJsonValue, expiresAt: new Date(Date.now() + ttlMs) } });
  }

  /** The session if it exists and is unused; `anyAge` ignores expiry (money already captured must still be applied). */
  private async readSession(token: string, anyAge = false): Promise<{ s: CheckoutSession; consumed: boolean } | null> {
    if (!/^[\w-]{20,64}$/.test(token)) return null;
    const row = await this.prisma.checkoutSession.findUnique({ where: { token } });
    if (!row || (!anyAge && row.expiresAt <= new Date())) return null;
    return { s: row.data as unknown as CheckoutSession, consumed: !!row.consumedAt };
  }

  /** Marks the session used, once. Inside the applying transaction: a rollback leaves it for the next try. */
  private async consumeSession(db: Tx | PrismaService, token: string, anyAge = false): Promise<boolean> {
    const r = await db.checkoutSession.updateMany({ where: { token, consumedAt: null, ...(anyAge ? {} : { expiresAt: { gt: new Date() } }) }, data: { consumedAt: new Date() } });
    return r.count === 1;
  }

  /** The rules a new plan or an upgrade must meet (checkout and the price preview). */
  private checkPlanChoice(sub: Subscription, planId: PlanId, interval: BillingInterval, coupon?: string) {
    const target = PLANS[planId];
    const curPrice = this.currentPrice(sub) ?? 0;
    const paying = sub.status === 'active' && curPrice > 0;
    if (target.hidden && sub.planId !== planId) throw Errors.conflict(`The ${target.name} plan is no longer offered.`);
    if (sub.status === 'active' && sub.planId === planId && sub.interval === interval) throw Errors.conflict(`You are already on the ${target.name} plan.`);
    if (paying) {
      if (interval !== sub.interval) throw Errors.conflict(`You are billed ${periodWord(sub.interval as BillingInterval)}. Switch the billing period at renewal from the plan list.`);
      if ((this.catalogPrice(planId, sub.currency as Currency, interval) ?? 0) < curPrice) throw Errors.conflict('Downgrades take effect at the end of the period: use "Switch at renewal" instead of checkout.');
      if (coupon) throw Errors.conflict('Discount codes apply to new subscriptions, not to upgrades.');
    }
    if (this.catalogPrice(planId, 'USD', interval) === null) throw Errors.conflict(`${target.name} is not offered with ${periodWord(interval)} billing.`);
  }

  /** POST /billing/quote: what a checkout would charge now; a refused code is explained, not an error. */
  async quotePreview(a: AuthContext, body: QuoteBody): Promise<QuoteView> {
    const sub = await this.ensure(a.workspaceId);
    this.checkPlanChoice(sub, body.planId, body.interval);
    const q = await this.quote(this.prisma, sub, body.planId, body.interval, body.coupon);
    return {
      currency: q.currency, lines: q.lines, subtotal: q.bill.subtotal, taxLines: q.bill.taxLines, total: q.bill.total, periodEnd: q.periodEnd.toISOString(),
      coupon: body.coupon ? { code: body.coupon, applied: !!q.coupon && q.couponNew, reason: q.couponRefusal, summary: q.coupon && q.couponNew ? couponText(q.coupon) : null } : null,
    };
  }

  /**
   * Razorpay: a Payment Link for exactly what is due now, in the customer's currency. "plan" = the quote; "card" =
   * every unpaid invoice (pay-by-link has no stored card). The link returns to /billing/checkout/return?session=…
   */
  private async hostedCheckout(a: AuthContext, s: CheckoutSession, token: string): Promise<CheckoutResult> {
    const now = new Date();
    let amount: number;
    let currency: Currency;
    let description: string;
    if (s.mode === 'plan' || s.mode === 'credits') {
      amount = s.quote!.bill.total;
      currency = s.quote!.currency;
      description = `CreatorFlow: ${s.quote!.lines[0]?.description ?? (s.planId ? PLANS[s.planId].name : 'credits')}`;
    } else {
      const unpaid = await this.prisma.invoice.findMany({ where: { workspaceId: a.workspaceId, status: { in: ['open', 'failed'] } }, orderBy: { issuedAt: 'asc' } });
      amount = round2(unpaid.reduce((t, i) => t + Number(i.total), 0));
      currency = (unpaid[0]?.currency as Currency | undefined) ?? 'USD';
      if (amount <= 0) throw Errors.conflict('There is nothing to pay right now.');
      description = `CreatorFlow invoice${unpaid.length === 1 ? '' : 's'} ${unpaid.map((i) => i.number).join(', ')}`;
    }
    if (amount <= 0) throw Errors.conflict('Nothing is due for this change.');
    const user = await this.prisma.user.findUnique({ where: { id: a.userId }, select: { name: true, email: true } });
    const link = await this.payments.createLink!({
      amount, currency, description, reference: token,
      callbackUrl: `${webPublicUrl}/api/v1/billing/checkout/return?session=${encodeURIComponent(token)}`,
      customer: user ? { name: user.name, email: user.email } : null,
      expiresAt: new Date(now.getTime() + LINK_TTL_MS),
    });
    const stored: CheckoutSession = { ...s, amount, currency, quotedAt: now.toISOString(), linkId: link.id };
    await this.saveSession(token, stored, LINK_TTL_MS + 3_600_000);
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'billing.payment_link', targetType: 'workspace', targetId: a.workspaceId, after: { mode: s.mode, planId: s.planId ?? null, amount, currency, linkId: link.id }, ip: a.ip });
    return { url: link.url };
  }

  /**
   * What buying `planId` costs now. A new subscription: the catalog price for the period in the buyer's currency
   * (INR for India), minus a coupon (one entered now, or one the workspace was given). An upgrade: the price difference
   * for the rest of the period, in the subscription's currency. GST is added for Indian buyers.
   */
  private async quote(db: Tx | PrismaService, sub: Subscription, planId: PlanId, interval: BillingInterval, couponCode?: string, now = new Date()): Promise<Quote> {
    const target = PLANS[planId];
    const curPrice = this.currentPrice(sub) ?? 0;
    let q: Omit<Quote, 'bill'>;
    if (sub.status === 'active' && curPrice > 0) {
      const currency = sub.currency as Currency;
      const iv = sub.interval as BillingInterval;
      const price = this.catalogPrice(planId, currency, iv) ?? 0;
      const cur = PLANS[sub.planId as PlanId];
      const left = Math.max(0, sub.periodEnd.getTime() - now.getTime()) / (sub.periodEnd.getTime() - sub.periodStart.getTime());
      const amount = round2(Math.max(0, price - curPrice) * left);
      const line = this.planLine(planId, now, sub.periodEnd, amount, iv, `Upgrade ${cur.name} → ${target.name}, prorated for ${Math.round(left * 100)}% of the period left (to ${shortDate(sub.periodEnd)})`);
      q = {
        kind: 'upgrade', currency, interval: iv, lines: [line], price, periodStart: now, periodEnd: sub.periodEnd,
        coupon: null, couponNew: false, couponPeriods: null, couponRefusal: couponCode ? 'Discount codes apply to new subscriptions, not to upgrades.' : null,
      };
    } else {
      const currency = this.currencyFor(await this.profileOf(sub.workspaceId, db));
      const price = this.catalogPrice(planId, currency, interval);
      if (price === null) throw Errors.conflict(`${target.name} is not offered with ${periodWord(interval)} billing.`);
      const end = addMonths(now, intervalMonths(interval));
      const lines = [this.planLine(planId, now, end, price, interval)];
      let coupon: Coupon | null = null;
      let couponNew = false;
      let couponPeriods: number | null = null;
      let refusal: string | null = null;
      if (couponCode) {
        const c = await db.coupon.findUnique({ where: { code: couponCode } });
        refusal = !c ? 'This code does not exist.' : couponRefusal(c, planId, interval, now);
        if (c && !refusal && (await db.couponRedemption.findUnique({ where: { couponId_workspaceId: { couponId: c.id, workspaceId: sub.workspaceId } } }))) refusal = 'This workspace has already used this code.';
        if (c && !refusal) { coupon = c; couponNew = true; couponPeriods = c.durationPeriods; }
      } else if (sub.couponId) {
        // A coupon given by CreatorFlow before the first purchase.
        const c = await this.couponOf(sub, db);
        if (c && !couponMismatch(c, planId, interval)) { coupon = c; couponPeriods = sub.couponPeriodsLeft; }
      }
      if (coupon) {
        const d = couponDiscount(coupon, price, currency);
        if (d > 0) lines.push(discountLine(coupon, d, currency));
      }
      q = { kind: 'subscription', currency, interval, lines, price, periodStart: now, periodEnd: end, coupon, couponNew, couponPeriods, couponRefusal: refusal };
    }
    // Account credit is in the subscription's currency: it only pays for charges in that currency.
    const credit = sub.currency === q.currency ? Number(sub.creditBalance) : 0;
    return { ...q, bill: await this.bill(db, sub.workspaceId, q.lines, credit) };
  }
  /** What a credit pack costs now: its price in the buyer's currency (+ GST), less account credit in that currency. */
  private async creditsQuote(db: Tx | PrismaService, sub: Subscription, packId: string, now = new Date()): Promise<Quote> {
    const pack = creditPack(packId);
    if (!pack) throw Errors.notFound('Credit pack');
    const currency = this.paying(sub) ? (sub.currency as Currency) : this.currencyFor(await this.profileOf(sub.workspaceId, db));
    const price = currency === 'INR' ? pack.priceInr : pack.priceUsd;
    const lines: InvoiceLine[] = [{ description: `${pack.label} (valid 12 months)`, quantity: 1, unitUsd: price, amountUsd: price }];
    const credit = sub.currency === currency ? Number(sub.creditBalance) : 0;
    return {
      kind: 'credits', currency, interval: 'month', lines, price: 0, periodStart: now, periodEnd: new Date(now.getTime() + 365 * DAY),
      coupon: null, couponNew: false, couponPeriods: null, couponRefusal: null, bill: await this.bill(db, sub.workspaceId, lines, credit),
    };
  }
  private storeQuote(q: Quote): StoredQuote {
    const { coupon, periodStart, periodEnd, ...rest } = q;
    return { ...rest, periodStart: periodStart.toISOString(), periodEnd: periodEnd.toISOString(), couponId: coupon?.id ?? null };
  }

  /**
   * Records a paid checkout in one transaction: the invoice (exactly the quote) and the subscription change. A new
   * subscription locks its price, currency, period and coupon; a code used now is redeemed once per workspace.
   */
  private async applyPaidQuote(tx: Tx, s: CheckoutSession, key: string, payment: { ref: string; card: Card | null; saveCard: boolean }): Promise<Invoice> {
    const q = s.quote!;
    if (s.mode === 'credits') {
      // docs/34 §4: a credit pack. The invoice is the tax record; the wallet is credited in the same transaction.
      const sub = await tx.subscription.findUniqueOrThrow({ where: { workspaceId: s.workspaceId }, select: { planId: true } });
      const inv = await this.createInvoice(tx, {
        workspaceId: s.workspaceId, kind: 'credits', planId: sub.planId as PlanId, periodStart: new Date(q.periodStart), periodEnd: new Date(q.periodEnd),
        currency: q.currency, lines: q.lines, bill: q.bill, key, card: payment.card, paid: payment.ref,
      });
      if (q.bill.creditApplied > 0) await tx.subscription.update({ where: { workspaceId: s.workspaceId }, data: { creditBalance: { decrement: q.bill.creditApplied } } });
      await this.credits.purchase(tx, { workspaceId: s.workspaceId, packId: s.packId!, invoiceId: inv.id, amount: q.bill.total, currency: q.currency, paymentRef: payment.ref });
      return inv;
    }
    const inv = await this.createInvoice(tx, {
      workspaceId: s.workspaceId, kind: q.kind!, planId: s.planId!, periodStart: new Date(q.periodStart), periodEnd: new Date(q.periodEnd),
      currency: q.currency, lines: q.lines, bill: q.bill, key, card: payment.card, paid: payment.ref,
    });
    const card = payment.saveCard && payment.card ? { pmBrand: payment.card.brand, pmLast4: payment.card.last4 } : {};
    if (q.bill.creditApplied > 0) await tx.subscription.update({ where: { workspaceId: s.workspaceId }, data: { creditBalance: { decrement: q.bill.creditApplied } } });
    if (q.kind === 'subscription') {
      // A fresh paid period replaces the trial, a canceled subscription or a past-due one (its unpaid invoices are voided).
      await tx.invoice.updateMany({ where: { workspaceId: s.workspaceId, status: { in: ['open', 'failed'] } }, data: { status: 'void' } });
      const discounted = q.lines.some((l) => l.amountUsd < 0);
      const coupon = discounted ? this.couponAfterUse(q.couponPeriods, q.couponId) : { couponId: q.couponId, couponPeriodsLeft: q.couponPeriods };
      await tx.subscription.update({
        where: { workspaceId: s.workspaceId },
        data: {
          planId: s.planId!, status: 'active', periodStart: new Date(q.periodStart), periodEnd: new Date(q.periodEnd), trialEndsAt: null, cancelAtPeriodEnd: false,
          scheduledPlanId: null, scheduledInterval: null, planAlertedAt: null, price: q.price, customPrice: null, currency: q.currency, interval: q.interval,
          ...coupon, ...card, version: { increment: 1 },
        },
      });
      if (q.couponId && q.couponNew) {
        const r = await tx.couponRedemption.createMany({ data: [{ couponId: q.couponId, workspaceId: s.workspaceId }], skipDuplicates: true });
        if (r.count) await tx.coupon.update({ where: { id: q.couponId }, data: { redemptions: { increment: 1 } } });
      }
    } else {
      await tx.subscription.update({ where: { workspaceId: s.workspaceId }, data: { planId: s.planId!, cancelAtPeriodEnd: false, scheduledPlanId: null, price: q.price, customPrice: null, ...card, version: { increment: 1 } } });
    }
    return inv;
  }

  /** A purchase with nothing to pay (a 100% discount): applied now, no payment page. */
  private async applyFree(a: AuthContext, s: CheckoutSession): Promise<string> {
    const key = `checkout:free:${randomToken(12)}`;
    const inv = await this.prisma.$transaction(async (tx) => {
      await this.locked(tx, a.workspaceId);
      return this.applyPaidQuote(tx, s, key, { ref: `free_${key.slice(-12)}`, card: null, saveCard: false });
    });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'billing.checkout', targetType: 'workspace', targetId: a.workspaceId, after: { planId: s.planId, interval: s.interval, amount: 0, invoiceId: inv.id, coupon: s.quote?.couponId ?? null }, ip: a.ip });
    await this.alerts.resolveKey(`billing:payment:${a.workspaceId}`);
    this.changed(a.workspaceId);
    return `/billing?checkout=paid&invoice=${inv.id}`;
  }

  /** Simulation only: the stand-in for the provider's hosted checkout (test cards, Pay / Cancel). */
  async checkoutPage(token: string): Promise<string> {
    const open = await this.readSession(token);
    const raw = open && !open.consumed ? open.s : null;
    const esc = (t: string) => t.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
    const page = (body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Checkout (simulated)</title><style>
      :root{color-scheme:light dark;--bg:#f6f6f7;--card:#fff;--fg:#111113;--fg2:#56575f;--line:#e3e3e6;--acc:#5a46d4}
      @media (prefers-color-scheme:dark){:root{--bg:#0c0c0e;--card:#16161a;--fg:#ededef;--fg2:#a1a2a9;--line:#2d2d32;--acc:#9e91f7}}
      *{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif;padding:16px}
      main{width:100%;max-width:440px;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:24px}
      .sim{display:inline-block;font-size:12px;border:1px solid var(--line);border-radius:99px;padding:2px 10px;color:var(--fg2)}
      h1{font-size:20px;margin:12px 0 4px}p{color:var(--fg2);margin:0 0 12px}table{width:100%;border-collapse:collapse;margin:12px 0}
      td{padding:8px 0;border-bottom:1px solid var(--line);vertical-align:top}td.r{text-align:right;white-space:nowrap;padding-left:12px}
      .total td{font-weight:600;border:0}fieldset{border:1px solid var(--line);border-radius:10px;padding:10px 14px;margin:16px 0}
      legend{font-size:13px;color:var(--fg2);padding:0 4px}label{display:flex;gap:10px;align-items:center;padding:6px 0;cursor:pointer}
      .row{display:flex;gap:10px;margin-top:16px}a.btn{flex:1;text-align:center;padding:11px;border-radius:9px;text-decoration:none;font-weight:600}
      .pay{background:var(--acc);color:#fff}.cancel{border:1px solid var(--line);color:var(--fg)}</style></head><body><main>${body}</main></body></html>`;
    if (!raw) return page('<span class="sim">Simulated checkout</span><h1>This checkout has expired</h1><p>Checkout links work once and for 30 minutes. Go back to Billing and start again.</p><div class="row"><a class="btn cancel" href="/billing">Back to Billing</a></div>');
    const s = raw;
    const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: s.workspaceId }, select: { name: true } });
    const q = s.quote;
    const money = (n: number) => fmtMoney(n, q?.currency ?? 'USD');
    const ret = (extra: string) => `/api/v1/billing/checkout/return?session=${encodeURIComponent(token)}${extra}`;
    const title = s.mode === 'card' ? 'Update your card' : s.mode === 'credits' ? `Buy ${creditPack(s.packId!)?.label ?? 'credits'}` : `Subscribe to ${PLANS[s.planId!].name}`;
    const rows = [...(q?.lines ?? []).map((l) => [l.description, l.amountUsd] as const), ...(q?.bill.taxLines ?? []).map((t) => [t.label, t.amount] as const)].map(([d, n]) => `<tr><td>${esc(d)}</td><td class="r">${money(n)}</td></tr>`).join('');
    return page(`<span class="sim">Simulated checkout · no money moves</span>
      <h1>${esc(title)}</h1><p>${esc(ws.name)}</p>
      ${s.mode === 'card' ? '<p>The new card is saved and any unpaid invoices are retried with it.</p>' : `<table>${rows}<tr class="total"><td>Due today</td><td class="r">${money(q?.bill.total ?? 0)}</td></tr></table>`}
      <fieldset><legend>Test card</legend>
        <label><input type="radio" name="card" value="4242" checked onchange="sync()"> Visa •••• 4242 <span class="sim">succeeds</span></label>
        <label><input type="radio" name="card" value="0002" onchange="sync()"> Visa •••• 0002 <span class="sim">declined</span></label>
      </fieldset>
      <div class="row"><a class="btn cancel" href="${ret('&cancel=1')}">Cancel</a><a class="btn pay" id="pay" href="${ret('&card=4242')}">${s.mode === 'card' ? 'Save card' : `Pay ${money(q?.bill.total ?? 0)}`}</a></div>
      <script>function sync(){var c=document.querySelector('input[name=card]:checked').value;document.getElementById('pay').href=${JSON.stringify(ret('&card='))}+c}</script>`);
  }

  /** Step 2: the provider sends the browser back. Applies the purchase (or the card) and answers where to go next. */
  async complete(a: AuthContext, q: Record<string, string | undefined>): Promise<string> {
    if (this.payments.verifyReturn) return this.completeHosted(a, q);
    const open = q.session ? await this.readSession(q.session) : null;
    if (!open || open.consumed) return '/billing?checkout=expired';
    const s = open.s;
    if (s.workspaceId !== a.workspaceId) throw Errors.forbidden('This checkout belongs to another workspace.');
    const sim = SIM_CARDS[q.card as SimCard];
    if (q.cancel || !sim) {
      await this.consumeSession(this.prisma, q.session!);
      return '/billing?checkout=canceled';
    }
    const card: Card = { brand: sim.brand, last4: q.card! };

    const result = await this.prisma.$transaction(async (tx) => {
      // Used once, in this transaction: a failure below rolls back and the session can be completed again.
      if (!(await this.consumeSession(tx, q.session!))) return { status: 'expired' as const, invoiceId: null };
      const sub = await this.locked(tx, a.workspaceId);
      if (s.mode === 'card') {
        // A declined card is not saved; a good one is, and every unpaid invoice is retried with it.
        const probe = await this.payments.charge(card, 0.5, `cardcheck:${q.session}`);
        if (!probe.ok || sim.outcome === 'declines') return { status: 'declined' as const, invoiceId: null };
        await tx.subscription.update({ where: { workspaceId: sub.workspaceId }, data: { pmBrand: card.brand, pmLast4: card.last4, version: { increment: 1 } } });
        const paid = await this.retryUnpaid(tx, { ...sub, pmBrand: card.brand, pmLast4: card.last4 });
        return { status: 'card_saved' as const, invoiceId: paid };
      }
      const charge = await this.payments.charge(card, s.quote!.bill.total, `checkout:${q.session}`);
      if (!charge.ok) return { status: 'declined' as const, invoiceId: null };
      const inv = await this.applyPaidQuote(tx, s, `checkout:${q.session}`, { ref: charge.ref, card, saveCard: true });
      return { status: 'paid' as const, invoiceId: inv.id, before: sub.planId };
    });
    if (result.status === 'expired') return '/billing?checkout=expired'; // a second tab used it first

    await this.audit.record({
      workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId,
      action: s.mode === 'card' ? 'billing.card_update' : 'billing.checkout', targetType: 'workspace', targetId: a.workspaceId,
      after: { mode: s.mode, planId: s.planId ?? null, result: result.status, invoiceId: result.invoiceId, card: `•••• ${card.last4}` }, ip: a.ip,
    });
    if (result.status !== 'declined') {
      await this.alerts.resolveKey(`billing:payment:${a.workspaceId}`);
      this.changed(a.workspaceId);
    }
    return `/billing?checkout=${result.status}${result.invoiceId ? `&invoice=${result.invoiceId}` : ''}`;
  }

  /**
   * Razorpay browser return. The signature (key secret) is checked before anything is trusted. The webhook may have
   * applied the payment already: the session is consumed atomically, and the plan invoice is keyed by the session.
   */
  private async completeHosted(a: AuthContext, q: Record<string, string | undefined>): Promise<string> {
    const token = q.session && /^[\w-]{20,64}$/.test(q.session) ? q.session : null;
    if (!token) return '/billing?checkout=expired';
    const v = this.payments.verifyReturn!(q);
    if (!v.valid || v.reference !== token) {
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'billing.return_rejected', targetType: 'workspace', targetId: a.workspaceId, after: { reason: v.valid ? 'reference mismatch' : 'bad signature', linkId: v.linkId }, ip: a.ip });
      return '/billing?checkout=declined';
    }
    if (!v.paid) return '/billing?checkout=canceled';
    const outcome = await this.applyHostedPayment(token, v.paymentId!, { kind: 'user', userId: a.userId, ip: a.ip, workspaceId: a.workspaceId });
    if (outcome.status === 'expired') return '/billing?checkout=expired';
    return `/billing?checkout=${outcome.status}${outcome.invoiceId ? `&invoice=${outcome.invoiceId}` : ''}`;
  }

  /**
   * Applies a paid hosted checkout exactly once (browser return or webhook, whichever comes first):
   * - plan: a paid invoice (key "checkout:<token>") and the plan change, quoted at the time of checkout;
   * - card (pay now): every unpaid invoice is marked paid and a past-due subscription is active again.
   */
  private async applyHostedPayment(token: string, paymentId: string, actor: { kind: 'user' | 'system'; userId?: string; ip?: string | null; workspaceId?: string }, paidMinor?: number) {
    const already = async () => {
      const done = await this.prisma.invoice.findUnique({ where: { idempotencyKey: `checkout:${token}` }, select: { id: true } });
      return done ? { status: 'paid' as const, invoiceId: done.id } : { status: 'expired' as const, invoiceId: null };
    };
    // docs/29 B7: the money is captured, so an old session still applies (anyAge); only "never existed" is expired.
    const open = await this.readSession(token, true);
    if (!open || open.consumed) return already();
    const s = open.s;
    if (actor.workspaceId && s.workspaceId !== actor.workspaceId) throw Errors.forbidden('This checkout belongs to another workspace.');
    if (paidMinor !== undefined && this.payments.minorUnits && paidMinor !== this.payments.minorUnits(s.amount ?? 0)) {
      // The amount paid is not the amount quoted: never apply it silently.
      logger.error({ token, paidMinor, expected: this.payments.minorUnits(s.amount ?? 0), currency: s.currency }, 'razorpay amount mismatch; payment not applied');
      await this.audit.record({ workspaceId: s.workspaceId, actorKind: 'system', action: 'billing.amount_mismatch', targetType: 'workspace', targetId: s.workspaceId, after: { paymentId, paidMinor, amount: s.amount, currency: s.currency } });
      return { status: 'declined' as const, invoiceId: null };
    }
    const brand = this.payments.id === 'razorpay' ? 'Razorpay' : 'Card';
    const result = await this.prisma.$transaction(async (tx) => {
      // Consumed with the payment applied, or not at all (rollback → the webhook retry applies it).
      if (!(await this.consumeSession(tx, token, true))) return null;
      const sub = await this.locked(tx, s.workspaceId);
      if (s.mode === 'card') {
        const unpaid = await tx.invoice.findMany({ where: { workspaceId: s.workspaceId, status: { in: ['open', 'failed'] } }, select: { id: true } });
        await tx.invoice.updateMany({ where: { id: { in: unpaid.map((u) => u.id) } }, data: { status: 'paid', paidAt: new Date(), paymentRef: paymentId, failureReason: null, attempts: { increment: 1 }, pmBrand: brand, pmLast4: null } });
        if (sub.status === 'past_due') await tx.subscription.update({ where: { workspaceId: s.workspaceId }, data: { status: 'active', version: { increment: 1 } } });
        return { status: 'paid' as const, invoiceId: unpaid.at(-1)?.id ?? null };
      }
      const inv = await this.applyPaidQuote(tx, s, `checkout:${token}`, { ref: paymentId, card: { brand, last4: '' }, saveCard: false });
      return { status: 'paid' as const, invoiceId: inv.id };
    });
    if (!result) return already(); // the return and the webhook raced; the other one applied it
    await this.audit.record({
      workspaceId: s.workspaceId, actorKind: actor.kind, actorId: actor.userId ?? null, action: s.mode === 'card' ? 'billing.invoices_paid' : 'billing.checkout',
      targetType: 'workspace', targetId: s.workspaceId, after: { provider: this.payments.id, paymentId, planId: s.planId ?? null, amount: s.amount, currency: s.currency, invoiceId: result.invoiceId, via: actor.kind === 'system' ? 'webhook' : 'return' }, ip: actor.ip ?? null,
    });
    await this.alerts.resolveKey(`billing:payment:${s.workspaceId}`);
    this.changed(s.workspaceId);
    return result;
  }

  /** Razorpay webhook (payment_link.paid): verified with the webhook secret over the raw body, applied once. */
  async razorpayWebhook(raw: Buffer, signature: string | undefined): Promise<{ ok: true; applied: string }> {
    if (!this.payments.verifyWebhook || !this.payments.verifyWebhook(raw, signature)) throw Errors.validation([{ path: ['signature'], message: 'Invalid webhook signature' }]);
    const evt = JSON.parse(raw.toString('utf8')) as { event?: string; payload?: { payment_link?: { entity?: { reference_id?: string } }; payment?: { entity?: { id?: string; amount?: number } }; refund?: { entity?: { id?: string; status?: string; error_description?: string } } } };
    if (evt.event === 'refund.processed' || evt.event === 'refund.failed') return { ok: true, applied: await this.refundEvent(evt.event, evt.payload?.refund?.entity) };
    if (evt.event !== 'payment_link.paid') return { ok: true, applied: 'ignored' };
    const token = evt.payload?.payment_link?.entity?.reference_id;
    const payment = evt.payload?.payment?.entity;
    if (!token || !payment?.id) return { ok: true, applied: 'ignored' };
    const r = await this.applyHostedPayment(token, payment.id, { kind: 'system' }, payment.amount);
    return { ok: true, applied: r.status };
  }

  /** Charges every open/failed invoice with the subscription's card; all paid → active again. Returns the last paid id. */
  private async retryUnpaid(tx: Tx, sub: Subscription): Promise<string | null> {
    const unpaid = await tx.invoice.findMany({ where: { workspaceId: sub.workspaceId, status: { in: ['open', 'failed'] } }, orderBy: { issuedAt: 'asc' } });
    let last: string | null = null;
    let allPaid = true;
    for (const inv of unpaid) {
      const r = await this.payments.charge(this.card(sub), Number(inv.total), inv.idempotencyKey);
      await tx.invoice.update({
        where: { id: inv.id },
        data: r.ok ? { status: 'paid', paidAt: new Date(), paymentRef: r.ref, failureReason: null, attempts: { increment: 1 }, pmBrand: sub.pmBrand, pmLast4: sub.pmLast4 } : { status: 'failed', failureReason: r.reason, attempts: { increment: 1 } },
      });
      if (r.ok) last = inv.id; else allPaid = false;
    }
    if (allPaid && sub.status === 'past_due') await tx.subscription.update({ where: { workspaceId: sub.workspaceId }, data: { status: 'active', version: { increment: 1 } } });
    return last;
  }

  private async createInvoice(tx: Tx, i: { workspaceId: string; kind: InvoiceKind; planId: PlanId; periodStart: Date; periodEnd: Date; currency: Currency; lines: InvoiceLine[]; bill: Bill; key: string; card: Card | null; paid?: string; failure?: string; note?: string }): Promise<Invoice> {
    const seq = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('invoice_number_seq') AS n`;
    const status: InvoiceStatus = i.paid ? 'paid' : i.failure ? 'failed' : 'open';
    const json = (v: unknown) => (v === null ? Prisma.DbNull : (v as Prisma.InputJsonValue));
    return tx.invoice.create({
      data: {
        workspaceId: i.workspaceId, number: `CF-${i.periodStart.getUTCFullYear()}-${String(seq[0]!.n).padStart(5, '0')}`, kind: i.kind, status, planId: i.planId,
        periodStart: i.periodStart, periodEnd: i.periodEnd, currency: i.currency, subtotal: i.bill.subtotal, taxTotal: i.bill.taxTotal, total: i.bill.total, creditApplied: i.bill.creditApplied,
        taxLines: i.bill.taxLines as unknown as Prisma.InputJsonValue, buyer: json(i.bill.buyer), seller: json(i.bill.seller), lines: i.lines as unknown as Prisma.InputJsonValue,
        pmBrand: i.card?.brand ?? null, pmLast4: i.card?.last4 || null, paymentRef: i.paid ?? null, failureReason: i.failure ?? i.note ?? null,
        attempts: 1, idempotencyKey: i.key, simulated: this.payments.id === 'simulated', paidAt: i.paid ? new Date() : null,
      },
    });
  }

  // ───────────────────────── plan changes without paying now ─────────────────────────

  /**
   * Downgrades and billing-period switches wait for the end of the period (nothing to pay now); moving to Free from a
   * trial, canceled or past-due state is immediate.
   */
  async changePlan(a: AuthContext, body: ChangePlanBody): Promise<BillingSummary> {
    const target = PLANS[body.planId];
    const before = await this.prisma.$transaction(async (tx) => {
      const sub = await this.locked(tx, a.workspaceId);
      const curPrice = this.currentPrice(sub) ?? 0;
      if (sub.status === 'active' && curPrice > 0) {
        if (target.hidden && body.planId !== sub.planId) throw Errors.conflict(`The ${target.name} plan is no longer offered.`);
        const currency = sub.currency as Currency;
        const interval: BillingInterval = body.planId === 'free' ? 'month' : (body.interval ?? ((sub.scheduledInterval ?? sub.interval) as BillingInterval));
        if (body.planId !== sub.planId && (this.catalogPrice(body.planId, currency, sub.interval as BillingInterval) ?? 0) > curPrice) throw Errors.conflict('Upgrades are paid now: use checkout.');
        if (body.planId !== 'free' && this.catalogPrice(body.planId, currency, interval) === null) throw Errors.conflict(`${target.name} is not offered with ${periodWord(interval)} billing.`);
        await tx.subscription.update({
          where: { workspaceId: sub.workspaceId },
          data: { scheduledPlanId: body.planId === sub.planId ? null : body.planId, scheduledInterval: interval === sub.interval ? null : interval, cancelAtPeriodEnd: false, version: { increment: 1 } },
        });
        return sub;
      }
      if (body.planId !== 'free') throw Errors.conflict(`${target.name} is a paid plan: use checkout.`);
      if (sub.planId === 'free' && sub.status === 'active') throw Errors.conflict('You are already on the Free plan.');
      const now = new Date();
      await tx.invoice.updateMany({ where: { workspaceId: sub.workspaceId, status: { in: ['open', 'failed'] } }, data: { status: 'void' } });
      await tx.subscription.update({ where: { workspaceId: sub.workspaceId }, data: { planId: 'free', status: 'active', periodStart: now, periodEnd: addMonths(now, 1), trialEndsAt: null, cancelAtPeriodEnd: false, scheduledPlanId: null, scheduledInterval: null, planAlertedAt: null, price: 0, customPrice: null, interval: 'month', version: { increment: 1 } } });
      return sub;
    });
    await this.alerts.resolveKey(`billing:payment:${a.workspaceId}`);
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'billing.plan_change', targetType: 'workspace', targetId: a.workspaceId, before: { planId: before.planId, status: before.status, interval: before.interval }, after: body, ip: a.ip });
    this.changed(a.workspaceId);
    return this.summary(a);
  }

  /** Cancel at the end of the period (a trial ends now and moves to Free). */
  async cancel(a: AuthContext): Promise<BillingSummary> {
    await this.prisma.$transaction(async (tx) => {
      const sub = await this.locked(tx, a.workspaceId);
      if (sub.status === 'trialing') {
        const now = new Date();
        await tx.subscription.update({ where: { workspaceId: sub.workspaceId }, data: { planId: 'free', status: 'active', periodStart: now, periodEnd: addMonths(now, 1), trialEndsAt: null, scheduledPlanId: null, scheduledInterval: null, price: 0, customPrice: null, interval: 'month', version: { increment: 1 } } });
        return;
      }
      if (sub.status !== 'active' || sub.planId === 'free') throw Errors.conflict('There is no paid subscription to cancel.');
      await tx.subscription.update({ where: { workspaceId: sub.workspaceId }, data: { cancelAtPeriodEnd: true, scheduledPlanId: null, scheduledInterval: null, version: { increment: 1 } } });
    });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'billing.cancel', targetType: 'workspace', targetId: a.workspaceId, ip: a.ip });
    this.changed(a.workspaceId);
    return this.summary(a);
  }

  async resume(a: AuthContext): Promise<BillingSummary> {
    const r = await this.prisma.subscription.updateMany({ where: { workspaceId: a.workspaceId, cancelAtPeriodEnd: true, status: 'active' }, data: { cancelAtPeriodEnd: false, version: { increment: 1 } } });
    if (!r.count) throw Errors.conflict('The subscription is not set to cancel.');
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'billing.resume', targetType: 'workspace', targetId: a.workspaceId, ip: a.ip });
    this.changed(a.workspaceId);
    return this.summary(a);
  }

  // ───────────────────────── renewals ─────────────────────────

  /**
   * Renews every subscription whose period has ended (catching up several periods after downtime). Each period
   * renews at most once: the renewal invoice's idempotency key is the period's end, and the row lock serialises
   * workers. Returns the number of periods renewed.
   */
  async renew(now = new Date(), workspaceId?: string): Promise<number> {
    let renewed = 0;
    // Suspended / deleted workspaces are not renewed (ADR-010); after a reactivation the loop below catches up.
    const due = await this.prisma.subscription.findMany({ where: { periodEnd: { lte: now }, status: { in: ['trialing', 'active'] }, workspace: { status: 'active' }, ...(workspaceId ? { workspaceId } : {}) }, select: { workspaceId: true } });
    for (const { workspaceId: ws } of due) {
      for (let i = 0; i < 24; i++) {
        const outcome = await this.prisma.$transaction(async (tx) => {
          const sub = await this.locked(tx, ws);
          if (sub.periodEnd > now || !['trialing', 'active'].includes(sub.status)) return null;
          const r = await this.renewalLines(tx, sub, sub.status === 'active' ? await this.videos(ws, sub.periodStart, sub.periodEnd, tx) : 0);
          const { nextPlan, nextInterval, start, end, price, lines } = r;
          let status: SubscriptionStatus = 'active';
          let failed: string | null = null;
          let pending = false;
          let creditUsed = 0;
          if (lines.length) {
            const key = `renewal:${ws}:${start.toISOString()}`;
            const exists = await tx.invoice.findUnique({ where: { idempotencyKey: key } });
            if (!exists) {
              const bill = await this.bill(tx, ws, lines, Number(sub.creditBalance));
              creditUsed = bill.creditApplied;
              const res = await this.payments.charge(this.card(sub), bill.total, key);
              // Pay-by-link providers answer "pending": the invoice stays open (not failed) until it is paid by link.
              await this.createInvoice(tx, { workspaceId: ws, kind: 'renewal', planId: nextPlan, periodStart: start, periodEnd: end, currency: sub.currency as Currency, lines, bill, key, card: this.card(sub), ...(res.ok ? { paid: res.ref } : res.pending ? { note: res.reason } : { failure: res.reason }) });
              if (!res.ok) { status = 'past_due'; failed = res.reason; pending = !!res.pending; }
            } else if (exists.status !== 'paid') { status = 'past_due'; failed = exists.failureReason; pending = exists.status === 'open'; }
          }
          const coupon = r.couponUsed ? this.couponAfterUse(sub.couponPeriodsLeft, sub.couponId) : { couponId: sub.couponId, couponPeriodsLeft: sub.couponPeriodsLeft };
          const samePlan = nextPlan === sub.planId && nextInterval === sub.interval;
          await tx.subscription.update({
            where: { workspaceId: ws },
            data: {
              planId: nextPlan, status, periodStart: start, periodEnd: end, trialEndsAt: null, cancelAtPeriodEnd: false, scheduledPlanId: null, scheduledInterval: null,
              planAlertedAt: null, price, customPrice: samePlan ? sub.customPrice : null, interval: nextInterval, ...coupon,
              ...(creditUsed > 0 ? { creditBalance: { decrement: creditUsed } } : {}), version: { increment: 1 },
            },
          });
          return { failed, pending, wasTrial: sub.status === 'trialing', plan: nextPlan };
        });
        if (!outcome) break;
        renewed++;
        if (outcome.failed) {
          const plan = PLANS[outcome.plan].name;
          await this.alerts.raise({
            workspaceId: ws, kind: 'payment_failed', dedupeKey: `billing:payment:${ws}`, link: '/billing',
            title: outcome.pending ? (outcome.wasTrial ? 'Trial ended: invoice due' : 'Invoice due') : outcome.wasTrial ? 'Trial ended: payment needed' : 'Payment failed',
            message: outcome.pending
              ? `${outcome.wasTrial ? 'The trial ended. ' : ''}The ${plan} invoice is due: pay it in Billing by card, UPI or netbanking.`
              : `${outcome.wasTrial ? 'The trial ended and the first invoice could not be paid' : 'The renewal could not be charged'}: ${outcome.failed} Add a card in Billing to keep the ${plan} plan.`,
          });
        }
        await this.alerts.resolveKey(`billing:plan:${ws}`);
        this.changed(ws);
        if (outcome.failed) break; // past due: no further periods until a card is added
      }
    }
    return renewed;
  }

  /** Alert once per period when a workspace has used 80 % of its plan's videos (limits are not enforced). */
  async checkPlanLimits(workspaceId?: string) {
    const subs = await this.prisma.subscription.findMany({ where: { status: { in: ['trialing', 'active'] }, planAlertedAt: null, ...(workspaceId ? { workspaceId } : {}) } });
    for (const s of subs) {
      const limit = PLANS[s.planId as PlanId].videos;
      if (!limit) continue;
      const used = await this.videos(s.workspaceId, s.periodStart, s.periodEnd);
      if (used < limit * 0.8) continue;
      const claimed = await this.prisma.subscription.updateMany({ where: { workspaceId: s.workspaceId, planAlertedAt: null }, data: { planAlertedAt: new Date() } });
      if (!claimed.count) continue;
      const p = PLANS[s.planId as PlanId];
      await this.alerts.raise({
        workspaceId: s.workspaceId, kind: 'plan_limit', dedupeKey: `billing:plan:${s.workspaceId}`, link: '/billing',
        title: used >= limit ? 'Plan videos used up' : 'Plan videos 80% used',
        message: `${used} of ${limit} videos used this period on the ${p.name} plan.${planOverage(p, s.currency as Currency) ? ` Extra videos are billed at ${fmtMoney(planOverage(p, s.currency as Currency)!, s.currency as Currency)} each at renewal.` : ' Upgrade for more videos.'}`,
      });
    }
  }

  // ───────────────────────── invoices ─────────────────────────

  creditNoteView(c: CreditNote, invoiceNumber: string): CreditNoteView {
    return {
      id: c.id, number: c.number, kind: c.kind as 'refund' | 'credit', currency: c.currency as Currency, invoiceId: c.invoiceId, invoiceNumber,
      subtotal: Number(c.subtotal), taxTotal: Number(c.taxTotal), taxLines: c.taxLines as unknown as TaxLine[], total: Number(c.total), reason: c.reason, createdAt: c.createdAt.toISOString(),
      refundMethod: (c.refundMethod as 'provider' | 'manual' | null) ?? null, refundStatus: (c.refundStatus as CreditNoteView['refundStatus']) ?? null,
      providerRefundId: c.providerRefundId, refundError: c.refundError, refundedAt: c.refundedAt?.toISOString() ?? null,
    };
  }
  /** Whether an invoice was paid through the payment provider, so a refund can go back through it. */
  providerRefundable(i: Pick<Invoice, 'status' | 'paymentRef'>) {
    return (i.status === 'paid' || i.status === 'refunded') && this.payments.canRefund(i.paymentRef);
  }

  private invoiceView(i: Invoice & { creditNotes?: CreditNote[] }, workspaceName: string): InvoiceView {
    return {
      id: i.id, number: i.number, kind: i.kind as InvoiceKind, status: i.status as InvoiceStatus, planId: i.planId as PlanId,
      periodStart: i.periodStart.toISOString(), periodEnd: i.periodEnd.toISOString(), issuedAt: i.issuedAt.toISOString(), paidAt: i.paidAt?.toISOString() ?? null,
      totalUsd: Number(i.total), currency: i.currency as Currency, subtotal: Number(i.subtotal), taxTotal: Number(i.taxTotal), taxLines: i.taxLines as unknown as TaxLine[],
      buyer: (i.buyer as unknown as InvoiceParty | null) ?? null, seller: (i.seller as unknown as InvoiceParty | null) ?? null, lines: i.lines as unknown as InvoiceLine[],
      creditApplied: Number(i.creditApplied), refundedTotal: Number(i.refundedTotal), creditNotes: (i.creditNotes ?? []).map((c) => this.creditNoteView(c, i.number)), paymentMethod: i.pmLast4 ? { brand: i.pmBrand ?? 'Card', last4: i.pmLast4 } : null,
      failureReason: i.failureReason, attempts: i.attempts, simulated: i.simulated, workspaceName,
    };
  }

  async invoices(a: AuthContext): Promise<{ items: InvoiceView[] }> {
    const [ws, rows] = await Promise.all([
      this.prisma.workspace.findUniqueOrThrow({ where: { id: a.workspaceId }, select: { name: true } }),
      this.prisma.invoice.findMany({ where: { workspaceId: a.workspaceId }, orderBy: { issuedAt: 'desc' }, take: 60, include: { creditNotes: { orderBy: { createdAt: 'asc' } } } }),
    ]);
    return { items: rows.map((r) => this.invoiceView(r, ws.name)) };
  }

  async invoice(a: AuthContext, id: string): Promise<InvoiceView> {
    const r = await this.prisma.invoice.findFirst({ where: { id, workspaceId: a.workspaceId }, include: { workspace: { select: { name: true } }, creditNotes: { orderBy: { createdAt: 'asc' } } } });
    if (!r) throw Errors.notFound('Invoice');
    return this.invoiceView(r, r.workspace.name);
  }

  // ───────────────────────── client cost statements ─────────────────────────

  /** What each client cost in a month (AI spend through their runs, videos, posts), with an optional markup for rebilling. */
  async statements(a: AuthContext, q: StatementsQuery): Promise<ClientStatementsView> {
    const now = new Date();
    const m = q.month ?? monthOf(now);
    const start = new Date(`${m}-01T00:00:00.000Z`);
    if (Number.isNaN(start.getTime())) throw Errors.validation([{ path: 'month', message: 'Invalid month' }]);
    const end = addMonths(start, 1);
    const ws = a.workspaceId;
    const rows = await this.prisma.$queryRaw<{ id: string; name: string; archived: boolean; projects: number; videos: number; published: number; cost: Prisma.Decimal }[]>`
      WITH usage AS (
        SELECT p.client_id, p.id AS project_id, sum(u.cost) AS cost FROM ai_usage u
        JOIN workflow_runs r ON r.id = u.run_id JOIN projects p ON p.id = r.project_id
        WHERE u.workspace_id = ${ws}::uuid AND u.at >= ${start} AND u.at < ${end} GROUP BY 1, 2
      ), media AS (
        SELECT DISTINCT p.client_id, mv.project_id FROM media_versions mv JOIN projects p ON p.id = mv.project_id
        WHERE mv.workspace_id = ${ws}::uuid AND mv.created_at >= ${start} AND mv.created_at < ${end}
      ), pub AS (
        SELECT client_id, count(*)::int AS n FROM posts
        WHERE workspace_id = ${ws}::uuid AND status = 'published' AND published_at >= ${start} AND published_at < ${end} GROUP BY 1
      )
      SELECT c.id, c.name, c.archived_at IS NOT NULL AS archived,
        (SELECT count(*) FROM (SELECT project_id FROM usage WHERE client_id = c.id UNION SELECT project_id FROM media WHERE client_id = c.id) x)::int AS projects,
        (SELECT count(*) FROM media WHERE client_id = c.id)::int AS videos,
        coalesce((SELECT n FROM pub WHERE client_id = c.id), 0)::int AS published,
        coalesce((SELECT sum(cost) FROM usage WHERE client_id = c.id), 0) AS cost
      FROM clients c WHERE c.workspace_id = ${ws}::uuid
      ORDER BY 7 DESC, c.name`;
    const totalRow = await this.prisma.$queryRaw<{ cost: Prisma.Decimal | null }[]>`
      SELECT sum(cost) AS cost FROM ai_usage WHERE workspace_id = ${ws}::uuid AND at >= ${start} AND at < ${end}`;
    const k = 1 + q.markupPct / 100;
    const active = (r: (typeof rows)[number]) => r.projects > 0 || r.published > 0 || Number(r.cost) > 0;
    const idleClients = rows.filter((r) => !r.archived && !active(r)).length;
    const out = rows
      .filter(active)
      .map((r) => {
        const cost = round2(Number(r.cost));
        return { clientId: r.id, name: r.name, projects: r.projects, videos: r.videos, published: r.published, aiCostUsd: cost, billableUsd: round2(cost * k) };
      });
    const assigned = out.reduce((s, r) => s + r.aiCostUsd, 0);
    return {
      month: m, markupPct: q.markupPct, rows: out, idleClients,
      unassignedUsd: round2(Math.max(0, Number(totalRow[0]?.cost ?? 0) - assigned)),
      total: {
        projects: out.reduce((s, r) => s + r.projects, 0), videos: out.reduce((s, r) => s + r.videos, 0), published: out.reduce((s, r) => s + r.published, 0),
        aiCostUsd: round2(assigned), billableUsd: round2(out.reduce((s, r) => s + r.billableUsd, 0)),
      },
    };
  }

  async statementsCsv(a: AuthContext, q: StatementsQuery): Promise<string> {
    const v = await this.statements(a, q);
    const cell = (x: string | number) => { const s = String(x); return /^[=+\-@\t\r]/.test(s) ? `'${s}` : /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines = [['Month', 'Client', 'Projects', 'Videos', 'Published posts', 'AI cost (USD)', `Billable (USD, +${v.markupPct}%)`].join(',')];
    for (const r of v.rows) lines.push([v.month, r.name, r.projects, r.videos, r.published, r.aiCostUsd.toFixed(2), r.billableUsd.toFixed(2)].map(cell).join(','));
    lines.push([v.month, 'Total', v.total.projects, v.total.videos, v.total.published, v.total.aiCostUsd.toFixed(2), v.total.billableUsd.toFixed(2)].map(cell).join(','));
    if (v.unassignedUsd > 0) lines.push([v.month, 'Not assigned to a client (edits outside runs)', '', '', '', v.unassignedUsd.toFixed(2), ''].map(cell).join(','));
    return `${lines.join('\n')}\n`;
  }

  // ───────────────────────── platform admin (ADR-010) ─────────────────────────

  /** Usage in the current period for one workspace (Admin Panel lists and detail). */
  async usageFor(workspaceId: string) {
    const sub = await this.ensure(workspaceId);
    const r = await this.prisma.$queryRaw<{ videos: number; accounts: number; clients: number; seats: number }[]>`
      SELECT
        (SELECT count(DISTINCT video_id) FROM media_versions WHERE workspace_id = ${workspaceId}::uuid AND created_at >= ${sub.periodStart} AND created_at < ${sub.periodEnd})::int AS videos,
        (SELECT count(*) FROM social_accounts WHERE workspace_id = ${workspaceId}::uuid AND status <> 'disconnected')::int AS accounts,
        (SELECT count(*) FROM clients WHERE workspace_id = ${workspaceId}::uuid AND archived_at IS NULL)::int AS clients,
        (SELECT count(*) FROM workspace_members WHERE workspace_id = ${workspaceId}::uuid AND deactivated_at IS NULL)::int AS seats`;
    const c = r[0]!;
    return { subscription: this.subView(sub, await this.couponOf(sub)), plan: PLANS[sub.planId as PlanId], videos: c.videos, socialAccounts: c.accounts, clients: c.clients, seats: c.seats };
  }

  /**
   * Super admin sets a workspace's plan without a payment (sales deals, comps, support fixes). Optional status and trial
   * end; open invoices are voided when moving off a paid state so the renewal loop does not chase them.
   */
  async adminSetPlan(workspaceId: string, body: { planId?: PlanId; status?: SubscriptionStatus; trialEndsAt?: string | null }, actor: { userId: string; ip: string | null }) {
    const before = await this.prisma.$transaction(async (tx) => {
      const sub = await this.locked(tx, workspaceId);
      const now = new Date();
      const planId = body.planId ?? (sub.planId as PlanId);
      const status = body.status ?? (body.trialEndsAt ? 'trialing' : body.planId ? 'active' : (sub.status as SubscriptionStatus));
      const trialEnd = body.trialEndsAt === undefined ? sub.trialEndsAt : body.trialEndsAt ? new Date(body.trialEndsAt) : null;
      const fresh = body.planId && body.planId !== sub.planId;
      await tx.subscription.update({
        where: { workspaceId },
        data: {
          planId, status,
          trialEndsAt: status === 'trialing' ? trialEnd : null,
          ...(status === 'trialing' && trialEnd ? { periodEnd: trialEnd } : {}),
          ...(fresh && status === 'active' ? { periodStart: now, periodEnd: addMonths(now, 1) } : {}),
          ...(fresh ? { price: null, customPrice: null, scheduledInterval: null } : {}),
          scheduledPlanId: null, cancelAtPeriodEnd: false, planAlertedAt: null, version: { increment: 1 },
        },
      });
      if (status !== 'past_due') await tx.invoice.updateMany({ where: { workspaceId, status: { in: ['open', 'failed'] } }, data: { status: 'void' } });
      return sub;
    });
    await this.alerts.resolveKey(`billing:payment:${workspaceId}`);
    await this.audit.record({ workspaceId, actorKind: 'platform', actorId: actor.userId, action: 'platform.plan_set', targetType: 'workspace', targetId: workspaceId, before: { planId: before.planId, status: before.status, trialEndsAt: before.trialEndsAt }, after: body, ip: actor.ip });
    this.changed(workspaceId);
    return this.usageFor(workspaceId);
  }

  /** Admin Panel: a negotiated price per period for this workspace's plan, in its currency (null = the catalog price). Applies from the next charge. */
  async adminSetCustomPrice(workspaceId: string, price: number | null, actor: { userId: string; ip: string | null }) {
    const sub = await this.ensure(workspaceId);
    const value = price === null ? null : round2(price);
    await this.prisma.subscription.update({ where: { workspaceId }, data: { customPrice: value, version: { increment: 1 } } });
    await this.audit.record({
      workspaceId, actorKind: 'platform', actorId: actor.userId, action: 'platform.custom_price', targetType: 'workspace', targetId: workspaceId,
      before: { planId: sub.planId, currency: sub.currency, customPrice: sub.customPrice === null ? null : Number(sub.customPrice) }, after: { planId: sub.planId, currency: sub.currency, customPrice: value }, ip: actor.ip,
    });
    this.changed(workspaceId);
  }

  /** Admin Panel: give a workspace a coupon. It discounts its next plan charges (first checkout or renewals). */
  async adminApplyCoupon(workspaceId: string, code: string, actor: { userId: string; ip: string | null }) {
    const c = await this.prisma.$transaction(async (tx) => {
      const sub = await this.locked(tx, workspaceId);
      const coupon = await tx.coupon.findUnique({ where: { code } });
      if (!coupon) throw Errors.notFound('Coupon');
      // A workspace not yet paying for a plan may get any code; one on a plan must get a code that covers it.
      const onPlan = sub.status === 'active' && sub.planId !== 'free';
      const refusal = onPlan ? couponRefusal(coupon, sub.planId as PlanId, sub.interval as BillingInterval) : couponRefusal({ ...coupon, planIds: [], intervals: [] }, 'starter', 'month');
      if (refusal) throw Errors.conflict(refusal);
      const r = await tx.couponRedemption.createMany({ data: [{ couponId: coupon.id, workspaceId }], skipDuplicates: true });
      if (!r.count) throw Errors.conflict('This workspace has already used this code.');
      await tx.coupon.update({ where: { id: coupon.id }, data: { redemptions: { increment: 1 } } });
      await tx.subscription.update({ where: { workspaceId }, data: { couponId: coupon.id, couponPeriodsLeft: coupon.durationPeriods, version: { increment: 1 } } });
      return coupon;
    });
    await this.audit.record({ workspaceId, actorKind: 'platform', actorId: actor.userId, action: 'platform.coupon_apply', targetType: 'coupon', targetId: c.id, after: { code: c.code, summary: couponText(c) }, ip: actor.ip });
    this.changed(workspaceId);
  }

  /** Admin Panel: take a coupon off a workspace (future charges are full price; the redemption stays used). */
  async adminRemoveCoupon(workspaceId: string, actor: { userId: string; ip: string | null }) {
    const sub = await this.ensure(workspaceId);
    if (!sub.couponId) throw Errors.conflict('This workspace has no coupon.');
    await this.prisma.subscription.update({ where: { workspaceId }, data: { couponId: null, couponPeriodsLeft: null, version: { increment: 1 } } });
    await this.audit.record({ workspaceId, actorKind: 'platform', actorId: actor.userId, action: 'platform.coupon_remove', targetType: 'coupon', targetId: sub.couponId, ip: actor.ip });
    this.changed(workspaceId);
  }

  // ───────────────────────── invoice actions (Admin Panel, Phase 3) ─────────────────────────

  /** After an invoice is settled by hand: a past-due subscription with nothing left unpaid is active again. */
  private async settle(tx: Tx, workspaceId: string) {
    const sub = await this.locked(tx, workspaceId);
    const unpaid = await tx.invoice.count({ where: { workspaceId, status: { in: ['open', 'failed'] } } });
    if (!unpaid && sub.status === 'past_due') await tx.subscription.update({ where: { workspaceId }, data: { status: 'active', version: { increment: 1 } } });
    return !unpaid;
  }
  private async unpaidInvoice(id: string) {
    const inv = await this.prisma.invoice.findUnique({ where: { id } });
    if (!inv) throw Errors.notFound('Invoice');
    if (inv.status !== 'open' && inv.status !== 'failed') throw Errors.conflict(`Invoice ${inv.number} is ${inv.status}: only open or failed invoices can be changed this way.`);
    return inv;
  }

  /** The customer paid outside the app (bank transfer, cheque): the invoice is paid, with the reference kept. */
  async adminMarkPaid(id: string, reference: string, actor: { userId: string; ip: string | null }) {
    const inv = await this.unpaidInvoice(id);
    const cleared = await this.prisma.$transaction(async (tx) => {
      await tx.invoice.update({ where: { id }, data: { status: 'paid', paidAt: new Date(), paymentRef: `manual: ${reference}`.slice(0, 200), staffNote: reference, failureReason: null, pmBrand: 'Bank transfer', pmLast4: null } });
      return this.settle(tx, inv.workspaceId);
    });
    if (cleared) await this.alerts.resolveKey(`billing:payment:${inv.workspaceId}`);
    await this.audit.record({ workspaceId: inv.workspaceId, actorKind: 'platform', actorId: actor.userId, action: 'platform.invoice_mark_paid', targetType: 'invoice', targetId: id, before: { status: inv.status }, after: { status: 'paid', reference, amount: Number(inv.total), currency: inv.currency }, ip: actor.ip });
    this.changed(inv.workspaceId);
  }

  /** Cancel an unpaid invoice (it is not due any more). */
  async adminVoid(id: string, reason: string, actor: { userId: string; ip: string | null }) {
    const inv = await this.unpaidInvoice(id);
    const cleared = await this.prisma.$transaction(async (tx) => {
      await tx.invoice.update({ where: { id }, data: { status: 'void', staffNote: reason } });
      // Account credit used on it goes back to the customer.
      if (Number(inv.creditApplied) > 0) await tx.subscription.update({ where: { workspaceId: inv.workspaceId }, data: { creditBalance: { increment: Number(inv.creditApplied) } } });
      return this.settle(tx, inv.workspaceId);
    });
    if (cleared) await this.alerts.resolveKey(`billing:payment:${inv.workspaceId}`);
    await this.audit.record({ workspaceId: inv.workspaceId, actorKind: 'platform', actorId: actor.userId, action: 'platform.invoice_void', targetType: 'invoice', targetId: id, before: { status: inv.status }, after: { status: 'void', reason }, ip: actor.ip });
    this.changed(inv.workspaceId);
  }

  /**
   * A credit note against a paid invoice: a refund or account credit (used up by the next charges, same currency). The
   * GST share follows the invoice; a full refund marks the invoice refunded.
   * A refund goes back through the payment provider (Razorpay) when the invoice was paid through it: the credit note is
   * recorded first as "requested" (so two clicks can never refund more than was paid), then the provider is called; if
   * it refuses, the note is marked failed and the amount goes back on the invoice. Razorpay settles in days: the final
   * state comes from the refund.processed / refund.failed webhook. A "manual" refund only records money returned by bank.
   */
  async adminCreditNote(id: string, b: CreditNoteBody, actor: { userId: string; ip: string | null }): Promise<CreditNoteView> {
    const found = await this.prisma.invoice.findUnique({ where: { id } });
    if (!found) throw Errors.notFound('Invoice');
    const viaProvider = b.kind === 'refund' && (b.method ?? (this.payments.canRefund(found.paymentRef) ? 'provider' : 'manual')) === 'provider';
    if (viaProvider && !this.payments.canRefund(found.paymentRef)) {
      throw Errors.conflict(`Invoice ${found.number} was not paid through ${this.payments.id === 'razorpay' ? 'Razorpay' : 'the payment provider'} (${found.pmBrand ?? 'unknown method'}). Return the money by bank and record it as a manual refund.`);
    }
    const note = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM invoices WHERE id = ${id}::uuid FOR UPDATE`;
      const inv = await tx.invoice.findUnique({ where: { id } });
      if (!inv) throw Errors.notFound('Invoice');
      if (inv.status !== 'paid') throw Errors.conflict(`Invoice ${inv.number} is ${inv.status}: only paid invoices can be refunded or credited.`);
      const left = round2(Number(inv.total) - Number(inv.refundedTotal));
      const amount = round2(b.amount);
      if (amount > left) throw Errors.validation([{ path: ['amount'], message: `At most ${fmtMoney(left, inv.currency as Currency)} is left on this invoice.` }]);
      const sub = await this.locked(tx, inv.workspaceId);
      if (b.kind === 'credit' && sub.currency !== inv.currency) throw Errors.conflict(`The account is billed in ${sub.currency} now; credit in ${inv.currency} cannot be used. Refund it instead.`);
      const split = creditSplit(amount, { subtotal: Number(inv.subtotal), taxTotal: Number(inv.taxTotal), taxLines: inv.taxLines as unknown as TaxLine[] });
      const seq = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('credit_note_number_seq') AS n`;
      const cn = await tx.creditNote.create({
        data: {
          workspaceId: inv.workspaceId, invoiceId: id, number: `CN-${new Date().getUTCFullYear()}-${String(seq[0]!.n).padStart(5, '0')}`, kind: b.kind, currency: inv.currency,
          subtotal: split.subtotal, taxTotal: split.taxTotal, taxLines: split.taxLines as unknown as Prisma.InputJsonValue, total: amount, reason: b.reason, createdBy: actor.userId,
          ...(b.kind === 'refund' ? (viaProvider ? { refundMethod: 'provider', refundStatus: 'requested' } : { refundMethod: 'manual', refundStatus: 'processed', refundedAt: new Date() }) : {}),
        },
      });
      const refunded = round2(Number(inv.refundedTotal) + amount);
      await tx.invoice.update({ where: { id }, data: { refundedTotal: refunded, ...(refunded >= Number(inv.total) ? { status: 'refunded' } : {}) } });
      if (b.kind === 'credit') await tx.subscription.update({ where: { workspaceId: inv.workspaceId }, data: { creditBalance: { increment: amount }, version: { increment: 1 } } });
      return { cn, inv };
    });
    let cn = note.cn;
    if (viaProvider) {
      const r = await this.payments.refund({ paymentRef: note.inv.paymentRef!, amount: Number(cn.total), currency: cn.currency as Currency, receipt: cn.number, notes: { invoice: note.inv.number, creditNote: cn.number } });
      if (r.ok) {
        cn = await this.prisma.creditNote.update({ where: { id: cn.id }, data: { providerRefundId: r.id, refundStatus: r.status, ...(r.status === 'processed' ? { refundedAt: new Date() } : {}) } });
      } else {
        cn = await this.failRefund(cn.id, r.reason);
        await this.audit.record({ workspaceId: note.inv.workspaceId, actorKind: 'platform', actorId: actor.userId, action: 'platform.refund_failed', targetType: 'invoice', targetId: id, after: { creditNote: cn.number, amount: b.amount, reason: r.reason }, ip: actor.ip });
        this.changed(note.inv.workspaceId);
        throw Errors.conflict(`${r.reason} Credit note ${cn.number} is marked failed and the invoice is unchanged.`);
      }
    }
    await this.audit.record({ workspaceId: note.inv.workspaceId, actorKind: 'platform', actorId: actor.userId, action: `platform.credit_note_${b.kind}`, targetType: 'invoice', targetId: id, after: { creditNote: cn.number, amount: b.amount, currency: note.inv.currency, reason: b.reason, method: cn.refundMethod, providerRefundId: cn.providerRefundId, status: cn.refundStatus }, ip: actor.ip });
    this.changed(note.inv.workspaceId);
    return this.creditNoteView(cn, note.inv.number);
  }

  /** A refund that did not go back: the credit note is marked failed and its amount returns to the invoice. Once only. */
  private async failRefund(creditNoteId: string, reason: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM credit_notes WHERE id = ${creditNoteId}::uuid FOR UPDATE`;
      const cn = await tx.creditNote.findUniqueOrThrow({ where: { id: creditNoteId } });
      if (cn.refundStatus === 'failed') return cn;
      const inv = await tx.invoice.findUniqueOrThrow({ where: { id: cn.invoiceId } });
      const refunded = round2(Math.max(0, Number(inv.refundedTotal) - Number(cn.total)));
      await tx.invoice.update({ where: { id: inv.id }, data: { refundedTotal: refunded, ...(inv.status === 'refunded' && refunded < Number(inv.total) ? { status: 'paid' } : {}) } });
      return tx.creditNote.update({ where: { id: creditNoteId }, data: { refundStatus: 'failed', refundError: reason.slice(0, 500) } });
    });
  }

  /** Razorpay refund webhooks: refund.processed settles the credit note; refund.failed reverses it and alerts staff. */
  private async refundEvent(event: string, refund: { id?: string; status?: string; error_description?: string } | undefined): Promise<string> {
    if (!refund?.id) return 'ignored';
    const cn = await this.prisma.creditNote.findUnique({ where: { providerRefundId: refund.id }, include: { invoice: { select: { number: true } } } });
    if (!cn) return 'ignored';
    if (event === 'refund.processed') {
      if (cn.refundStatus !== 'processed') await this.prisma.creditNote.update({ where: { id: cn.id }, data: { refundStatus: 'processed', refundedAt: new Date(), refundError: null } });
      this.changed(cn.workspaceId);
      return 'processed';
    }
    if (cn.refundStatus === 'failed') return 'failed';
    const reason = refund.error_description || 'Razorpay could not complete the refund.';
    await this.failRefund(cn.id, reason);
    await this.alerts.raise({
      workspaceId: null, kind: 'refund_failed', dedupeKey: `billing:refund:${cn.id}`, link: `/admin/workspaces/${cn.workspaceId}`,
      title: `Refund failed: ${cn.number}`, message: `The refund of ${fmtMoney(Number(cn.total), cn.currency as Currency)} on invoice ${cn.invoice.number} failed: ${reason} The invoice shows the amount as not refunded again; refund it another way.`,
    });
    await this.audit.record({ workspaceId: cn.workspaceId, actorKind: 'system', action: 'billing.refund_failed', targetType: 'invoice', targetId: cn.invoiceId, after: { creditNote: cn.number, providerRefundId: refund.id, reason } });
    this.changed(cn.workspaceId);
    return 'failed';
  }

  /** Goodwill credit (positive) or a correction (negative) on the account, without an invoice. Never below zero. */
  async adminAccountCredit(workspaceId: string, amount: number, reason: string, actor: { userId: string; ip: string | null }) {
    const r = await this.prisma.$transaction(async (tx) => {
      const sub = await this.locked(tx, workspaceId);
      const next = round2(Number(sub.creditBalance) + amount);
      if (next < 0) throw Errors.validation([{ path: ['amount'], message: `The balance is ${fmtMoney(Number(sub.creditBalance), sub.currency as Currency)}; it cannot go below zero.` }]);
      await tx.subscription.update({ where: { workspaceId }, data: { creditBalance: next, version: { increment: 1 } } });
      return { before: Number(sub.creditBalance), after: next, currency: sub.currency };
    });
    await this.audit.record({ workspaceId, actorKind: 'platform', actorId: actor.userId, action: 'platform.account_credit', targetType: 'workspace', targetId: workspaceId, before: { creditBalance: r.before, currency: r.currency }, after: { creditBalance: r.after, amount, reason }, ip: actor.ip });
    this.changed(workspaceId);
    return r;
  }

  // ───────────────────────── billing profile (who invoices are made out to) ─────────────────────────

  async profile(a: AuthContext): Promise<BillingProfileView | null> {
    return this.profileView(await this.profileOf(a.workspaceId));
  }

  /**
   * Saves the billing profile. India → billed in INR with GST from the next purchase; elsewhere → USD. While a paid plan
   * runs its currency cannot change (the next invoices must match what was bought).
   */
  async saveProfile(a: AuthContext, body: BillingProfileBody): Promise<BillingSummary> {
    const next = this.currencyFor(body);
    await this.prisma.$transaction(async (tx) => {
      const sub = await this.locked(tx, a.workspaceId);
      if (this.paying(sub) && sub.currency !== next) {
        throw Errors.conflict(`Your plan is billed in ${sub.currency}. To be billed in ${next}, cancel and choose a plan again after the period ends, or contact support.`);
      }
      const data = { legalName: body.legalName, country: body.country, state: body.country === 'IN' ? body.state ?? null : null, gstin: body.country === 'IN' ? body.gstin || null : null, address: body.address ?? null, postalCode: body.postalCode ?? null, email: body.email ?? null, updatedBy: a.userId };
      await tx.billingProfile.upsert({ where: { workspaceId: a.workspaceId }, create: { workspaceId: a.workspaceId, ...data }, update: data });
      if (!this.paying(sub) && sub.currency !== next) await tx.subscription.update({ where: { workspaceId: a.workspaceId }, data: { currency: next, price: null, customPrice: null, version: { increment: 1 } } });
    });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'billing.profile_update', targetType: 'workspace', targetId: a.workspaceId, after: { country: body.country, state: body.state ?? null, gstin: body.gstin ?? null, currency: next }, ip: a.ip });
    this.changed(a.workspaceId);
    return this.summary(a);
  }
}
