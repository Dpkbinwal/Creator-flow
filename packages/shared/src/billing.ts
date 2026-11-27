// Billing & usage (docs/18 Admin › Billing, build guide: "billing in 9"). Subscriptions run on a simulated payment
// provider until a real one (Stripe / Razorpay) is configured; plan limits are shown and alerted, never enforced
// (BRD §6.2: plan enforcement is out of v1).
import { z } from 'zod';
import type { UsageRow } from './ai';

export const PLAN_IDS = ['free', 'starter', 'creator', 'agency', 'enterprise'] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export interface PlanDef {
  id: PlanId;
  name: string;
  /** USD per month; null = custom pricing (contact sales). */
  priceUsd: number | null;
  /** Finished videos per billing period; null = unlimited / custom. */
  videos: number | null;
  socialAccounts: number | null;
  clients: number | null;
  /** Team members (active + pending invites); null = unlimited. */
  seats: number | null;
  /** Runs of one workspace that may execute at the same time (fairness on the shared queues, ADR-009). */
  maxConcurrentRuns: number;
  /** Videos posted per client per day, in the client's timezone (ADR-013). Never above MAX_VIDEOS_PER_CLIENT_PER_DAY (6). */
  videosPerClientPerDay: number;
  /** USD per video finished above the plan's videos (work already running when the limit was hit); null = none. */
  overageUsd: number | null;
  features: string[];
}

export const PLANS: Record<PlanId, PlanDef> = {
  free: { id: 'free', name: 'Free', priceUsd: 0, videos: 3, socialAccounts: 1, clients: 1, seats: 1, maxConcurrentRuns: 1, videosPerClientPerDay: 1, overageUsd: null, features: ['3 videos / month', '720p export, watermark', '1 client, 1 social account', 'Community support'] },
  starter: { id: 'starter', name: 'Starter', priceUsd: 29, videos: 20, socialAccounts: 2, clients: 3, seats: 3, maxConcurrentRuns: 2, videosPerClientPerDay: 2, overageUsd: 1.5, features: ['20 videos / month', '1080p export', '2 social accounts', 'Basic analytics'] },
  creator: { id: 'creator', name: 'Creator', priceUsd: 79, videos: 60, socialAccounts: 8, clients: 10, seats: 5, maxConcurrentRuns: 3, videosPerClientPerDay: 4, overageUsd: 1.25, features: ['60 videos / month', 'Brand kits', '8 social accounts', 'Workflow templates'] },
  agency: { id: 'agency', name: 'Agency', priceUsd: 249, videos: 250, socialAccounts: null, clients: null, seats: null, maxConcurrentRuns: 5, videosPerClientPerDay: 6, overageUsd: 1, features: ['250 videos / month', 'Unlimited clients and accounts', 'Client review portal', 'Team roles and budgets'] },
  enterprise: { id: 'enterprise', name: 'Enterprise', priceUsd: null, videos: null, socialAccounts: null, clients: null, seats: null, maxConcurrentRuns: 10, videosPerClientPerDay: 6, overageUsd: null, features: ['Volume pricing', 'SSO and audit logs', 'Bring your own model keys', 'Dedicated support'] },
};
/** Plans a workspace can buy itself (Enterprise goes through sales). */
export const SELF_SERVE_PLANS = ['free', 'starter', 'creator', 'agency'] as const;
export type SelfServePlanId = (typeof SELF_SERVE_PLANS)[number];
export const TRIAL_DAYS = 14;

// ───────────────────────── plan enforcement (soft block, ADR-010) ─────────────────────────

/** What a plan limits. New work is refused at 100% (402 PLAN_LIMIT); work already running is never stopped. */
export const LIMIT_RESOURCES = ['video', 'client', 'social_account', 'seat'] as const;
export type LimitResource = (typeof LIMIT_RESOURCES)[number];
/** A past-due subscription keeps working this long before new runs are refused (resource "past_due"). */
export const PAST_DUE_GRACE_DAYS = 7;
const overrideValue = z.number().int().min(0).max(1_000_000).nullable();
/**
 * Super-admin overrides of a workspace's plan limits (Workspace.limitOverrides). Missing key = the plan's limit,
 * a number = that limit, null = unlimited.
 */
export const LimitOverrides = z
  .object({
    videos: overrideValue, clients: overrideValue, socialAccounts: overrideValue, seats: overrideValue, maxConcurrentRuns: z.number().int().min(1).max(100),
    // ADR-013: a super admin can lower or raise it, never above 6 a day per client.
    videosPerClientPerDay: z.number().int().min(0).max(6),
  })
  .partial()
  .strict();
export type LimitOverrides = z.infer<typeof LimitOverrides>;
/** Effective limits (plan merged with overrides); null = unlimited. */
export interface EffectiveLimits { planId: PlanId; videos: number | null; clients: number | null; socialAccounts: number | null; seats: number | null; maxConcurrentRuns: number; videosPerClientPerDay: number; overridden: (keyof LimitOverrides)[] }
/** GET /billing/limits: what this workspace may use and what it uses now. */
export interface LimitsView { limits: EffectiveLimits; usage: Record<LimitResource, number>; runningRuns: number; periodEnd: string }
/** details of a 402 PLAN_LIMIT (read by the web UpgradeDialog). */
export interface PlanLimitDetails { resource: LimitResource | 'past_due'; used: number; limit: number; plan: PlanId; upgradeTo: string | null }
/** New workspaces try this plan for TRIAL_DAYS. */
export const TRIAL_PLAN: PlanId = 'agency';

export const SUBSCRIPTION_STATUSES = ['trialing', 'active', 'past_due', 'canceled'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];
export const INVOICE_STATUSES = ['paid', 'open', 'failed', 'void'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];
export const INVOICE_KINDS = ['subscription', 'renewal', 'upgrade'] as const;
export type InvoiceKind = (typeof INVOICE_KINDS)[number];
/** Simulated test cards, like a payment provider's test mode. */
export const SIM_CARDS = { '4242': { brand: 'Visa', outcome: 'succeeds' }, '0002': { brand: 'Visa', outcome: 'declines' } } as const;
export type SimCard = keyof typeof SIM_CARDS;

// ───────────────────────── request bodies ─────────────────────────

/** Start a checkout: buy or upgrade to a paid plan, or (mode "card") replace the card and retry unpaid invoices. */
export const CheckoutBody = z.union([
  z.object({ mode: z.literal('plan'), planId: z.enum(['starter', 'creator', 'agency']) }).strict(),
  z.object({ mode: z.literal('card') }).strict(),
]);
export type CheckoutBody = z.infer<typeof CheckoutBody>;
/** Downgrades (and moving to Free) take effect at the end of the period: nothing to pay now. */
export const ChangePlanBody = z.object({ planId: z.enum(SELF_SERVE_PLANS) }).strict();
export type ChangePlanBody = z.infer<typeof ChangePlanBody>;
export const StatementsQuery = z
  .object({
    month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
    /** Agency markup on AI cost when rebilling clients, in percent. */
    markupPct: z.coerce.number().min(0).max(500).default(0),
  })
  .strict();
export type StatementsQuery = z.infer<typeof StatementsQuery>;

// ───────────────────────── views ─────────────────────────

export interface PaymentMethodView { brand: string; last4: string }
export interface SubscriptionView {
  planId: PlanId;
  status: SubscriptionStatus;
  periodStart: string;
  periodEnd: string;
  trialEndsAt: string | null;
  cancelAtPeriodEnd: boolean;
  /** A downgrade waiting for the end of the period. */
  scheduledPlanId: PlanId | null;
  paymentMethod: PaymentMethodView | null;
}
export interface LimitUsage { used: number; limit: number | null }
export interface BillingSummary {
  /** "simulated": test-mode checkout, no money moves; "live": a real provider is configured. */
  payments: 'simulated' | 'live';
  /** Who takes the money: simulated test cards, or Razorpay Payment Links (cards, UPI, netbanking; pay-by-link renewals). */
  provider: 'simulated' | 'razorpay';
  subscription: SubscriptionView;
  plan: PlanDef;
  usage: {
    /** Projects that produced a final video in the current period. */
    videos: LimitUsage;
    socialAccounts: LimitUsage;
    clients: LimitUsage;
    overageVideos: number;
    overageUsd: number;
  };
  /** What the next invoice will be if nothing changes (plan for the next period + this period's overage). */
  nextInvoice: { at: string; totalUsd: number; lines: InvoiceLine[] } | null;
  spend: {
    month: string;
    monthToDateUsd: number;
    projectedUsd: number;
    lastMonthUsd: number;
    videosThisMonth: number;
    costPerVideoUsd: number | null;
    costPerVideoLastMonthUsd: number | null;
    aiCapUsd: number;
  };
  /** AI spend and finished videos for the last 6 months, oldest first; the last one is month to date. */
  months: { month: string; costUsd: number; videos: number }[];
  /** This month's AI spend by capability. */
  categories: UsageRow[];
}
export interface InvoiceLine { description: string; quantity: number; unitUsd: number; amountUsd: number }
export interface InvoiceView {
  id: string;
  number: string;
  kind: InvoiceKind;
  status: InvoiceStatus;
  planId: PlanId;
  periodStart: string;
  periodEnd: string;
  issuedAt: string;
  paidAt: string | null;
  totalUsd: number;
  lines: InvoiceLine[];
  paymentMethod: PaymentMethodView | null;
  failureReason: string | null;
  attempts: number;
  simulated: boolean;
  workspaceName: string;
}
export interface CheckoutResult { url: string }
export interface ClientStatementRow {
  clientId: string;
  name: string;
  projects: number;
  videos: number;
  published: number;
  aiCostUsd: number;
  billableUsd: number;
}
export interface ClientStatementsView {
  month: string;
  markupPct: number;
  rows: ClientStatementRow[];
  /** AI spend in the month that belongs to no client (interactive edits outside runs, internal steps). */
  unassignedUsd: number;
  /** Clients with no projects, posts or cost in the month (left out of rows). */
  idleClients: number;
  total: { projects: number; videos: number; published: number; aiCostUsd: number; billableUsd: number };
}
