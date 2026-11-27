import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Prisma, type Invoice, type Subscription } from '@prisma/client';
import {
  PLANS, SIM_CARDS, TRIAL_DAYS, TRIAL_PLAN,
  type BillingSummary, type ChangePlanBody, type CheckoutBody, type CheckoutResult, type ClientStatementsView, type InvoiceKind,
  type InvoiceLine, type InvoiceStatus, type InvoiceView, type PlanId, type SimCard, type StatementsQuery, type SubscriptionStatus,
  type SubscriptionView,
} from '@cf/shared';
import { billingSimulation, config, runsWorker, webPublicUrl } from '../../../platform/config';
import { randomToken } from '../../../platform/crypto';
import { Errors } from '../../../platform/errors';
import { logger } from '../../../platform/logger';
import { PrismaService, RedisService } from '../../../platform/platform.module';
import { RealtimePublisher } from '../../../platform/realtime';
import { AiBudget } from '../../ai-gateway/public';
import { AuditService } from '../../audit/public';
import type { AuthContext } from '../../auth/public';
import { AlertsService } from '../../ops/public';
import { SimulatedPayments, type Card, type PaymentsProvider } from './payments';
import { razorpayFromConfig } from './razorpay';

const DAY = 86_400_000;
const CHECKOUT_TTL_S = 30 * 60;
const round2 = (n: number) => Math.round(n * 100) / 100;
const usd = (n: number) => `$${n.toFixed(2)}`;
const monthOf = (d: Date) => d.toISOString().slice(0, 7);
const shortDate = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/** Same day next month, clamped to the month's last day (Jan 31 → Feb 28). */
export function addMonths(d: Date, n: number): Date {
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + n;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d.getUTCDate(), last), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()));
}

/**
 * A checkout in progress (Redis). With a hosted provider (Razorpay) the amount and the time it was quoted are fixed at
 * checkout, because the customer pays exactly that on the provider's page, possibly hours later.
 */
interface CheckoutSession { workspaceId: string; userId: string; mode: 'plan' | 'card'; planId?: PlanId; amountUsd?: number; quotedAt?: string; linkId?: string }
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
  ) {}

  onApplicationBootstrap() {
    if (!runsWorker) return;
    setTimeout(() => void this.tick(), 7_000).unref();
    this.timer = setInterval(() => void this.tick(), config.BILLING_TICK_MS);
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
    const end = new Date(now.getTime() + TRIAL_DAYS * DAY);
    await db.subscription.createMany({ data: [{ workspaceId, planId: TRIAL_PLAN, status: 'trialing', periodStart: now, periodEnd: end, trialEndsAt: end, provider: this.payments.id }], skipDuplicates: true });
    return db.subscription.findUniqueOrThrow({ where: { workspaceId } });
  }

  /** Locks the workspace's subscription row for the rest of the transaction (one billing change at a time). */
  private async locked(tx: Tx, workspaceId: string): Promise<Subscription> {
    await this.ensure(workspaceId, tx);
    await tx.$queryRaw`SELECT 1 FROM subscriptions WHERE workspace_id = ${workspaceId}::uuid FOR UPDATE`;
    return tx.subscription.findUniqueOrThrow({ where: { workspaceId } });
  }

  private subView(s: Subscription): SubscriptionView {
    return {
      planId: s.planId as PlanId, status: s.status as SubscriptionStatus,
      periodStart: s.periodStart.toISOString(), periodEnd: s.periodEnd.toISOString(), trialEndsAt: s.trialEndsAt?.toISOString() ?? null,
      cancelAtPeriodEnd: s.cancelAtPeriodEnd, scheduledPlanId: (s.scheduledPlanId as PlanId | null) ?? null,
      paymentMethod: s.pmLast4 ? { brand: s.pmBrand ?? 'Card', last4: s.pmLast4 } : null,
    };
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
      SELECT count(DISTINCT project_id)::int AS n FROM media_versions
      WHERE workspace_id = ${workspaceId}::uuid AND created_at >= ${from} AND created_at < ${to}`;
    return r[0]?.n ?? 0;
  }

  private overage(planId: PlanId, videos: number) {
    const p = PLANS[planId];
    const extra = p.videos === null ? 0 : Math.max(0, videos - p.videos);
    return { videos: extra, usd: p.overageUsd === null ? 0 : round2(extra * p.overageUsd) };
  }

  private planLine(planId: PlanId, from: Date, to: Date, amount?: number, label?: string): InvoiceLine {
    const p = PLANS[planId];
    const unit = amount ?? p.priceUsd ?? 0;
    return { description: label ?? `${p.name} plan, ${shortDate(from)} – ${shortDate(to)}`, quantity: 1, unitUsd: unit, amountUsd: round2(unit) };
  }
  private overageLine(planId: PlanId, extra: number): InvoiceLine {
    const p = PLANS[planId];
    return { description: `Overage: ${extra} video${extra === 1 ? '' : 's'} above the ${p.name} plan's ${p.videos}`, quantity: extra, unitUsd: p.overageUsd ?? 0, amountUsd: round2(extra * (p.overageUsd ?? 0)) };
  }

  // ───────────────────────── summary ─────────────────────────

  async summary(a: AuthContext): Promise<BillingSummary> {
    const ws = a.workspaceId;
    const sub = await this.ensure(ws);
    const plan = PLANS[sub.planId as PlanId];
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const nextMonth = addMonths(monthStart, 1);
    const lastMonthStart = addMonths(monthStart, -1);
    const sixAgo = addMonths(monthStart, -5);

    const [counts, spendRows, videoRows, categories, workspace] = await Promise.all([
      this.prisma.$queryRaw<{ videos: number; accounts: number; clients: number }[]>`
        SELECT
          (SELECT count(DISTINCT project_id) FROM media_versions WHERE workspace_id = ${ws}::uuid AND created_at >= ${sub.periodStart} AND created_at < ${sub.periodEnd})::int AS videos,
          (SELECT count(*) FROM social_accounts WHERE workspace_id = ${ws}::uuid AND status <> 'disconnected')::int AS accounts,
          (SELECT count(*) FROM clients WHERE workspace_id = ${ws}::uuid AND archived_at IS NULL)::int AS clients`,
      this.prisma.$queryRaw<{ month: string; cost: Prisma.Decimal }[]>`
        SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM') AS month, sum(cost) AS cost FROM ai_usage
        WHERE workspace_id = ${ws}::uuid AND at >= ${sixAgo} AND at < ${nextMonth} GROUP BY 1`,
      this.prisma.$queryRaw<{ month: string; videos: number }[]>`
        SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month, count(DISTINCT project_id)::int AS videos FROM media_versions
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

    const over = sub.status === 'active' ? this.overage(plan.id, c.videos) : { videos: 0, usd: 0 };
    let nextInvoice: BillingSummary['nextInvoice'] = null;
    if (sub.status === 'trialing' || sub.status === 'active') {
      const nextPlan = (sub.cancelAtPeriodEnd ? 'free' : (sub.scheduledPlanId ?? sub.planId)) as PlanId;
      const lines: InvoiceLine[] = [];
      if ((PLANS[nextPlan].priceUsd ?? 0) > 0) lines.push(this.planLine(nextPlan, sub.periodEnd, addMonths(sub.periodEnd, 1)));
      if (over.videos > 0 && over.usd > 0) lines.push(this.overageLine(plan.id, over.videos));
      nextInvoice = { at: sub.periodEnd.toISOString(), totalUsd: round2(lines.reduce((s, l) => s + l.amountUsd, 0)), lines };
    }
    void lastMonthStart;
    return {
      payments: this.payments.id === 'simulated' ? 'simulated' : 'live',
      provider: this.payments.id,
      subscription: this.subView(sub),
      plan,
      usage: {
        videos: { used: c.videos, limit: plan.videos },
        socialAccounts: { used: c.accounts, limit: plan.socialAccounts },
        clients: { used: c.clients, limit: plan.clients },
        overageVideos: over.videos, overageUsd: over.usd,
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

  /** Step 1: remember what is being bought (one-time, 30 min), send the browser to the provider's checkout page. */
  async checkout(a: AuthContext, body: CheckoutBody): Promise<CheckoutResult> {
    this.paymentsOn();
    const sub = await this.ensure(a.workspaceId);
    if (body.mode === 'plan') {
      const target = PLANS[body.planId];
      const current = PLANS[sub.planId as PlanId];
      if (sub.status === 'active' && sub.planId === body.planId) throw Errors.conflict(`You are already on the ${target.name} plan.`);
      if (sub.status === 'active' && (target.priceUsd ?? 0) < (current.priceUsd ?? 0)) throw Errors.conflict('Downgrades take effect at the end of the period: use "Switch at renewal" instead of checkout.');
    }
    const token = randomToken(24);
    const s: CheckoutSession = { workspaceId: a.workspaceId, userId: a.userId, mode: body.mode, ...(body.mode === 'plan' ? { planId: body.planId } : {}) };
    if (this.payments.createLink) return this.hostedCheckout(a, sub, s, token);
    await this.redis.set(`cf:checkout:${token}`, JSON.stringify(s), 'EX', CHECKOUT_TTL_S);
    return { url: `/api/v1/billing/sim-checkout/${token}` };
  }

  /**
   * Razorpay: a Payment Link for exactly what is due now. "plan" = the plan (or the prorated upgrade); "card" = every
   * unpaid invoice (pay-by-link has no stored card). The link returns to /billing/checkout/return?session=…
   */
  private async hostedCheckout(a: AuthContext, sub: Subscription, s: CheckoutSession, token: string): Promise<CheckoutResult> {
    const now = new Date();
    let amount: number;
    let description: string;
    if (s.mode === 'plan') {
      const q = this.quote(sub, s, now);
      amount = q.amount;
      description = `CreatorFlow: ${q.lines[0]?.description ?? PLANS[s.planId!].name}`;
    } else {
      const unpaid = await this.prisma.invoice.findMany({ where: { workspaceId: a.workspaceId, status: { in: ['open', 'failed'] } }, orderBy: { issuedAt: 'asc' } });
      amount = round2(unpaid.reduce((t, i) => t + Number(i.total), 0));
      if (amount <= 0) throw Errors.conflict('There is nothing to pay right now.');
      description = `CreatorFlow invoice${unpaid.length === 1 ? '' : 's'} ${unpaid.map((i) => i.number).join(', ')}`;
    }
    if (amount <= 0) throw Errors.conflict('Nothing is due for this change.');
    const user = await this.prisma.user.findUnique({ where: { id: a.userId }, select: { name: true, email: true } });
    const link = await this.payments.createLink!({
      amountUsd: amount, description, reference: token,
      callbackUrl: `${webPublicUrl}/api/v1/billing/checkout/return?session=${encodeURIComponent(token)}`,
      customer: user ? { name: user.name, email: user.email } : null,
      expiresAt: new Date(now.getTime() + LINK_TTL_MS),
    });
    const stored: CheckoutSession = { ...s, amountUsd: amount, quotedAt: now.toISOString(), linkId: link.id };
    await this.redis.set(`cf:checkout:${token}`, JSON.stringify(stored), 'PX', LINK_TTL_MS + 3_600_000);
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'billing.payment_link', targetType: 'workspace', targetId: a.workspaceId, after: { mode: s.mode, planId: s.planId ?? null, amountUsd: amount, linkId: link.id }, ip: a.ip });
    return { url: link.url };
  }

  /** What the checkout would charge now. */
  private quote(sub: Subscription, s: CheckoutSession, now = new Date()) {
    if (s.mode === 'card') return { kind: null, amount: 0, lines: [] as InvoiceLine[], periodStart: sub.periodStart, periodEnd: sub.periodEnd };
    const planId = s.planId!;
    const target = PLANS[planId];
    if (sub.status === 'active' && (PLANS[sub.planId as PlanId].priceUsd ?? 0) > 0) {
      const cur = PLANS[sub.planId as PlanId];
      const left = Math.max(0, sub.periodEnd.getTime() - now.getTime()) / (sub.periodEnd.getTime() - sub.periodStart.getTime());
      const amount = round2(((target.priceUsd ?? 0) - (cur.priceUsd ?? 0)) * left);
      const line = this.planLine(planId, now, sub.periodEnd, amount, `Upgrade ${cur.name} → ${target.name}, prorated for ${Math.round(left * 100)}% of the period left (to ${shortDate(sub.periodEnd)})`);
      return { kind: 'upgrade' as InvoiceKind, amount, lines: [line], periodStart: now, periodEnd: sub.periodEnd };
    }
    const end = addMonths(now, 1);
    return { kind: 'subscription' as InvoiceKind, amount: target.priceUsd ?? 0, lines: [this.planLine(planId, now, end)], periodStart: now, periodEnd: end };
  }

  /** Simulation only: the stand-in for the provider's hosted checkout (test cards, Pay / Cancel). */
  async checkoutPage(token: string): Promise<string> {
    const raw = /^[\w-]{20,64}$/.test(token) ? await this.redis.get(`cf:checkout:${token}`) : null;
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
    const s = JSON.parse(raw) as CheckoutSession;
    const sub = await this.ensure(s.workspaceId);
    const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: s.workspaceId }, select: { name: true } });
    const q = this.quote(sub, s);
    const ret = (extra: string) => `/api/v1/billing/checkout/return?session=${encodeURIComponent(token)}${extra}`;
    const title = s.mode === 'card' ? 'Update your card' : `Subscribe to ${PLANS[s.planId!].name}`;
    const rows = q.lines.map((l) => `<tr><td>${esc(l.description)}</td><td class="r">${usd(l.amountUsd)}</td></tr>`).join('');
    return page(`<span class="sim">Simulated checkout · no money moves</span>
      <h1>${esc(title)}</h1><p>${esc(ws.name)}</p>
      ${s.mode === 'card' ? '<p>The new card is saved and any unpaid invoices are retried with it.</p>' : `<table>${rows}<tr class="total"><td>Due today</td><td class="r">${usd(q.amount)}</td></tr></table>`}
      <fieldset><legend>Test card</legend>
        <label><input type="radio" name="card" value="4242" checked onchange="sync()"> Visa •••• 4242 <span class="sim">succeeds</span></label>
        <label><input type="radio" name="card" value="0002" onchange="sync()"> Visa •••• 0002 <span class="sim">declined</span></label>
      </fieldset>
      <div class="row"><a class="btn cancel" href="${ret('&cancel=1')}">Cancel</a><a class="btn pay" id="pay" href="${ret('&card=4242')}">${s.mode === 'card' ? 'Save card' : `Pay ${usd(q.amount)}`}</a></div>
      <script>function sync(){var c=document.querySelector('input[name=card]:checked').value;document.getElementById('pay').href=${JSON.stringify(ret('&card='))}+c}</script>`);
  }

  /** Step 2: the provider sends the browser back. Applies the purchase (or the card) and answers where to go next. */
  async complete(a: AuthContext, q: Record<string, string | undefined>): Promise<string> {
    if (this.payments.verifyReturn) return this.completeHosted(a, q);
    const raw = q.session && /^[\w-]{20,64}$/.test(q.session) ? await this.redis.getdel(`cf:checkout:${q.session}`) : null;
    if (!raw) return '/billing?checkout=expired';
    const s = JSON.parse(raw) as CheckoutSession;
    if (s.workspaceId !== a.workspaceId) throw Errors.forbidden('This checkout belongs to another workspace.');
    if (q.cancel) return '/billing?checkout=canceled';
    const sim = SIM_CARDS[q.card as SimCard];
    if (!sim) return '/billing?checkout=canceled';
    const card: Card = { brand: sim.brand, last4: q.card! };

    const result = await this.prisma.$transaction(async (tx) => {
      const sub = await this.locked(tx, a.workspaceId);
      if (s.mode === 'card') {
        // A declined card is not saved; a good one is, and every unpaid invoice is retried with it.
        const probe = await this.payments.charge(card, 0.5, `cardcheck:${q.session}`);
        if (!probe.ok || sim.outcome === 'declines') return { status: 'declined' as const, invoiceId: null };
        await tx.subscription.update({ where: { workspaceId: sub.workspaceId }, data: { pmBrand: card.brand, pmLast4: card.last4, version: { increment: 1 } } });
        const paid = await this.retryUnpaid(tx, { ...sub, pmBrand: card.brand, pmLast4: card.last4 });
        return { status: 'card_saved' as const, invoiceId: paid };
      }
      const quote = this.quote(sub, s);
      const charge = await this.payments.charge(card, quote.amount, `checkout:${q.session}`);
      if (!charge.ok) return { status: 'declined' as const, invoiceId: null };
      const inv = await this.createInvoice(tx, {
        workspaceId: a.workspaceId, kind: quote.kind!, planId: s.planId!, periodStart: quote.periodStart, periodEnd: quote.periodEnd,
        lines: quote.lines, key: `checkout:${q.session}`, card, paid: charge.ref,
      });
      if (quote.kind === 'subscription') {
        // A fresh paid period replaces the trial, a canceled subscription or a past-due one (its unpaid invoices are voided).
        await tx.invoice.updateMany({ where: { workspaceId: a.workspaceId, status: { in: ['open', 'failed'] } }, data: { status: 'void' } });
        await tx.subscription.update({
          where: { workspaceId: a.workspaceId },
          data: { planId: s.planId!, status: 'active', periodStart: quote.periodStart, periodEnd: quote.periodEnd, trialEndsAt: null, cancelAtPeriodEnd: false, scheduledPlanId: null, planAlertedAt: null, pmBrand: card.brand, pmLast4: card.last4, version: { increment: 1 } },
        });
      } else {
        await tx.subscription.update({ where: { workspaceId: a.workspaceId }, data: { planId: s.planId!, cancelAtPeriodEnd: false, scheduledPlanId: null, pmBrand: card.brand, pmLast4: card.last4, version: { increment: 1 } } });
      }
      return { status: 'paid' as const, invoiceId: inv.id, before: sub.planId };
    });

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
    const raw = await this.redis.getdel(`cf:checkout:${token}`);
    if (!raw) {
      const done = await this.prisma.invoice.findUnique({ where: { idempotencyKey: `checkout:${token}` }, select: { id: true } });
      return done ? { status: 'paid' as const, invoiceId: done.id } : { status: 'expired' as const, invoiceId: null };
    }
    const s = JSON.parse(raw) as CheckoutSession;
    if (actor.workspaceId && s.workspaceId !== actor.workspaceId) throw Errors.forbidden('This checkout belongs to another workspace.');
    if (paidMinor !== undefined && this.payments.minorUnits && paidMinor !== this.payments.minorUnits(s.amountUsd ?? 0)) {
      // The amount paid is not the amount quoted: never apply it silently.
      logger.error({ token, paidMinor, expected: this.payments.minorUnits(s.amountUsd ?? 0) }, 'razorpay amount mismatch; payment not applied');
      await this.audit.record({ workspaceId: s.workspaceId, actorKind: 'system', action: 'billing.amount_mismatch', targetType: 'workspace', targetId: s.workspaceId, after: { paymentId, paidMinor, amountUsd: s.amountUsd } });
      return { status: 'declined' as const, invoiceId: null };
    }
    const brand = this.payments.id === 'razorpay' ? 'Razorpay' : 'Card';
    const result = await this.prisma.$transaction(async (tx) => {
      const sub = await this.locked(tx, s.workspaceId);
      if (s.mode === 'card') {
        const unpaid = await tx.invoice.findMany({ where: { workspaceId: s.workspaceId, status: { in: ['open', 'failed'] } }, select: { id: true } });
        await tx.invoice.updateMany({ where: { id: { in: unpaid.map((u) => u.id) } }, data: { status: 'paid', paidAt: new Date(), paymentRef: paymentId, failureReason: null, attempts: { increment: 1 }, pmBrand: brand, pmLast4: null } });
        if (sub.status === 'past_due') await tx.subscription.update({ where: { workspaceId: s.workspaceId }, data: { status: 'active', version: { increment: 1 } } });
        return { status: 'paid' as const, invoiceId: unpaid.at(-1)?.id ?? null };
      }
      const quote = this.quote(sub, s, s.quotedAt ? new Date(s.quotedAt) : new Date());
      const inv = await this.createInvoice(tx, {
        workspaceId: s.workspaceId, kind: quote.kind!, planId: s.planId!, periodStart: quote.periodStart, periodEnd: quote.periodEnd,
        lines: quote.lines, key: `checkout:${token}`, card: { brand, last4: '' }, paid: paymentId,
      });
      if (quote.kind === 'subscription') {
        await tx.invoice.updateMany({ where: { workspaceId: s.workspaceId, status: { in: ['open', 'failed'] } }, data: { status: 'void' } });
        await tx.subscription.update({
          where: { workspaceId: s.workspaceId },
          data: { planId: s.planId!, status: 'active', periodStart: quote.periodStart, periodEnd: quote.periodEnd, trialEndsAt: null, cancelAtPeriodEnd: false, scheduledPlanId: null, planAlertedAt: null, version: { increment: 1 } },
        });
      } else {
        await tx.subscription.update({ where: { workspaceId: s.workspaceId }, data: { planId: s.planId!, cancelAtPeriodEnd: false, scheduledPlanId: null, version: { increment: 1 } } });
      }
      return { status: 'paid' as const, invoiceId: inv.id };
    });
    await this.audit.record({
      workspaceId: s.workspaceId, actorKind: actor.kind, actorId: actor.userId ?? null, action: s.mode === 'card' ? 'billing.invoices_paid' : 'billing.checkout',
      targetType: 'workspace', targetId: s.workspaceId, after: { provider: this.payments.id, paymentId, planId: s.planId ?? null, amountUsd: s.amountUsd, invoiceId: result.invoiceId, via: actor.kind === 'system' ? 'webhook' : 'return' }, ip: actor.ip ?? null,
    });
    await this.alerts.resolveKey(`billing:payment:${s.workspaceId}`);
    this.changed(s.workspaceId);
    return result;
  }

  /** Razorpay webhook (payment_link.paid): verified with the webhook secret over the raw body, applied once. */
  async razorpayWebhook(raw: Buffer, signature: string | undefined): Promise<{ ok: true; applied: string }> {
    if (!this.payments.verifyWebhook || !this.payments.verifyWebhook(raw, signature)) throw Errors.validation([{ path: ['signature'], message: 'Invalid webhook signature' }]);
    const evt = JSON.parse(raw.toString('utf8')) as { event?: string; payload?: { payment_link?: { entity?: { reference_id?: string } }; payment?: { entity?: { id?: string; amount?: number } } } };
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

  private async createInvoice(tx: Tx, i: { workspaceId: string; kind: InvoiceKind; planId: PlanId; periodStart: Date; periodEnd: Date; lines: InvoiceLine[]; key: string; card: Card | null; paid?: string; failure?: string; note?: string }): Promise<Invoice> {
    const seq = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('invoice_number_seq') AS n`;
    const total = round2(i.lines.reduce((s, l) => s + l.amountUsd, 0));
    const status: InvoiceStatus = i.paid ? 'paid' : i.failure ? 'failed' : 'open';
    return tx.invoice.create({
      data: {
        workspaceId: i.workspaceId, number: `CF-${i.periodStart.getUTCFullYear()}-${String(seq[0]!.n).padStart(5, '0')}`, kind: i.kind, status, planId: i.planId,
        periodStart: i.periodStart, periodEnd: i.periodEnd, total, lines: i.lines as unknown as Prisma.InputJsonValue,
        pmBrand: i.card?.brand ?? null, pmLast4: i.card?.last4 || null, paymentRef: i.paid ?? null, failureReason: i.failure ?? i.note ?? null,
        attempts: 1, idempotencyKey: i.key, simulated: this.payments.id === 'simulated', paidAt: i.paid ? new Date() : null,
      },
    });
  }

  // ───────────────────────── plan changes without paying now ─────────────────────────

  /** Downgrades wait for the end of the period; moving to Free from a trial, canceled or past-due state is immediate. */
  async changePlan(a: AuthContext, body: ChangePlanBody): Promise<BillingSummary> {
    const target = PLANS[body.planId];
    const before = await this.prisma.$transaction(async (tx) => {
      const sub = await this.locked(tx, a.workspaceId);
      const cur = PLANS[sub.planId as PlanId];
      if (sub.status === 'active' && (cur.priceUsd ?? 0) > 0) {
        if ((target.priceUsd ?? 0) > (cur.priceUsd ?? 0)) throw Errors.conflict('Upgrades are paid now: use checkout.');
        await tx.subscription.update({ where: { workspaceId: sub.workspaceId }, data: { scheduledPlanId: body.planId === sub.planId ? null : body.planId, cancelAtPeriodEnd: false, version: { increment: 1 } } });
        return sub;
      }
      if (body.planId !== 'free') throw Errors.conflict(`${target.name} is a paid plan: use checkout.`);
      if (sub.planId === 'free' && sub.status === 'active') throw Errors.conflict('You are already on the Free plan.');
      const now = new Date();
      await tx.invoice.updateMany({ where: { workspaceId: sub.workspaceId, status: { in: ['open', 'failed'] } }, data: { status: 'void' } });
      await tx.subscription.update({ where: { workspaceId: sub.workspaceId }, data: { planId: 'free', status: 'active', periodStart: now, periodEnd: addMonths(now, 1), trialEndsAt: null, cancelAtPeriodEnd: false, scheduledPlanId: null, planAlertedAt: null, version: { increment: 1 } } });
      return sub;
    });
    await this.alerts.resolveKey(`billing:payment:${a.workspaceId}`);
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'billing.plan_change', targetType: 'workspace', targetId: a.workspaceId, before: { planId: before.planId, status: before.status }, after: body, ip: a.ip });
    this.changed(a.workspaceId);
    return this.summary(a);
  }

  /** Cancel at the end of the period (a trial ends now and moves to Free). */
  async cancel(a: AuthContext): Promise<BillingSummary> {
    await this.prisma.$transaction(async (tx) => {
      const sub = await this.locked(tx, a.workspaceId);
      if (sub.status === 'trialing') {
        const now = new Date();
        await tx.subscription.update({ where: { workspaceId: sub.workspaceId }, data: { planId: 'free', status: 'active', periodStart: now, periodEnd: addMonths(now, 1), trialEndsAt: null, scheduledPlanId: null, version: { increment: 1 } } });
        return;
      }
      if (sub.status !== 'active' || sub.planId === 'free') throw Errors.conflict('There is no paid subscription to cancel.');
      await tx.subscription.update({ where: { workspaceId: sub.workspaceId }, data: { cancelAtPeriodEnd: true, scheduledPlanId: null, version: { increment: 1 } } });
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
          const ending = sub.planId as PlanId;
          const over = sub.status === 'active' ? this.overage(ending, await this.videos(ws, sub.periodStart, sub.periodEnd, tx)) : { videos: 0, usd: 0 };
          const nextPlan = (sub.cancelAtPeriodEnd ? 'free' : (sub.scheduledPlanId ?? sub.planId)) as PlanId;
          const start = sub.periodEnd;
          const end = addMonths(start, 1);
          const lines: InvoiceLine[] = [];
          if ((PLANS[nextPlan].priceUsd ?? 0) > 0) lines.push(this.planLine(nextPlan, start, end));
          if (over.usd > 0) lines.push(this.overageLine(ending, over.videos));
          let status: SubscriptionStatus = 'active';
          let failed: string | null = null;
          let pending = false;
          if (lines.length) {
            const key = `renewal:${ws}:${start.toISOString()}`;
            const exists = await tx.invoice.findUnique({ where: { idempotencyKey: key } });
            if (!exists) {
              const total = round2(lines.reduce((s, l) => s + l.amountUsd, 0));
              const r = await this.payments.charge(this.card(sub), total, key);
              // Pay-by-link providers answer "pending": the invoice stays open (not failed) until it is paid by link.
              await this.createInvoice(tx, { workspaceId: ws, kind: 'renewal', planId: nextPlan, periodStart: start, periodEnd: end, lines, key, card: this.card(sub), ...(r.ok ? { paid: r.ref } : r.pending ? { note: r.reason } : { failure: r.reason }) });
              if (!r.ok) { status = 'past_due'; failed = r.reason; pending = !!r.pending; }
            } else if (exists.status !== 'paid') { status = 'past_due'; failed = exists.failureReason; pending = exists.status === 'open'; }
          }
          await tx.subscription.update({
            where: { workspaceId: ws },
            data: { planId: nextPlan, status, periodStart: start, periodEnd: end, trialEndsAt: null, cancelAtPeriodEnd: false, scheduledPlanId: null, planAlertedAt: null, version: { increment: 1 } },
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
        message: `${used} of ${limit} videos used this period on the ${p.name} plan.${p.overageUsd ? ` Extra videos are billed at ${usd(p.overageUsd)} each at renewal.` : ' Upgrade for more videos.'}`,
      });
    }
  }

  // ───────────────────────── invoices ─────────────────────────

  private invoiceView(i: Invoice, workspaceName: string): InvoiceView {
    return {
      id: i.id, number: i.number, kind: i.kind as InvoiceKind, status: i.status as InvoiceStatus, planId: i.planId as PlanId,
      periodStart: i.periodStart.toISOString(), periodEnd: i.periodEnd.toISOString(), issuedAt: i.issuedAt.toISOString(), paidAt: i.paidAt?.toISOString() ?? null,
      totalUsd: Number(i.total), lines: i.lines as unknown as InvoiceLine[], paymentMethod: i.pmLast4 ? { brand: i.pmBrand ?? 'Card', last4: i.pmLast4 } : null,
      failureReason: i.failureReason, attempts: i.attempts, simulated: i.simulated, workspaceName,
    };
  }

  async invoices(a: AuthContext): Promise<{ items: InvoiceView[] }> {
    const [ws, rows] = await Promise.all([
      this.prisma.workspace.findUniqueOrThrow({ where: { id: a.workspaceId }, select: { name: true } }),
      this.prisma.invoice.findMany({ where: { workspaceId: a.workspaceId }, orderBy: { issuedAt: 'desc' }, take: 60 }),
    ]);
    return { items: rows.map((r) => this.invoiceView(r, ws.name)) };
  }

  async invoice(a: AuthContext, id: string): Promise<InvoiceView> {
    const r = await this.prisma.invoice.findFirst({ where: { id, workspaceId: a.workspaceId }, include: { workspace: { select: { name: true } } } });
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
        (SELECT count(DISTINCT project_id) FROM media_versions WHERE workspace_id = ${workspaceId}::uuid AND created_at >= ${sub.periodStart} AND created_at < ${sub.periodEnd})::int AS videos,
        (SELECT count(*) FROM social_accounts WHERE workspace_id = ${workspaceId}::uuid AND status <> 'disconnected')::int AS accounts,
        (SELECT count(*) FROM clients WHERE workspace_id = ${workspaceId}::uuid AND archived_at IS NULL)::int AS clients,
        (SELECT count(*) FROM workspace_members WHERE workspace_id = ${workspaceId}::uuid AND deactivated_at IS NULL)::int AS seats`;
    const c = r[0]!;
    return { subscription: this.subView(sub), plan: PLANS[sub.planId as PlanId], videos: c.videos, socialAccounts: c.accounts, clients: c.clients, seats: c.seats };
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
}
