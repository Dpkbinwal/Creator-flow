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
  /** INR per month for customers billed in rupees (India); null = custom. */
  priceInr: number | null;
  /** Per year when billed yearly; null = yearly billing not offered for this plan. */
  yearlyPriceUsd: number | null;
  yearlyPriceInr: number | null;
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
  /** INR per extra video; null = none. */
  overageInr: number | null;
  features: string[];
  /** Hidden from new buyers (Billing page, checkout, upgrade hints); existing subscribers keep it. */
  hidden?: boolean;
  /** A price change does not reach existing subscribers at renewal: they keep the price they pay now. */
  grandfather?: boolean;
}

export const PLANS: Record<PlanId, PlanDef> = {
  free: { id: 'free', name: 'Free', priceUsd: 0, priceInr: 0, yearlyPriceUsd: null, yearlyPriceInr: null, videos: 3, socialAccounts: 1, clients: 1, seats: 1, maxConcurrentRuns: 1, videosPerClientPerDay: 1, overageUsd: null, overageInr: null, features: ['3 videos / month', '720p export, watermark', '1 client, 1 social account', 'Community support'] },
  starter: { id: 'starter', name: 'Starter', priceUsd: 29, priceInr: 1999, yearlyPriceUsd: 290, yearlyPriceInr: 19990, videos: 20, socialAccounts: 2, clients: 3, seats: 3, maxConcurrentRuns: 2, videosPerClientPerDay: 2, overageUsd: 1.5, overageInr: 129, features: ['20 videos / month', '1080p export', '2 social accounts', 'Basic analytics'] },
  creator: { id: 'creator', name: 'Creator', priceUsd: 79, priceInr: 5999, yearlyPriceUsd: 790, yearlyPriceInr: 59990, videos: 60, socialAccounts: 8, clients: 10, seats: 5, maxConcurrentRuns: 3, videosPerClientPerDay: 4, overageUsd: 1.25, overageInr: 99, features: ['60 videos / month', 'Brand kits', '8 social accounts', 'Workflow templates'] },
  agency: { id: 'agency', name: 'Agency', priceUsd: 249, priceInr: 19999, yearlyPriceUsd: 2490, yearlyPriceInr: 199990, videos: 250, socialAccounts: null, clients: null, seats: null, maxConcurrentRuns: 5, videosPerClientPerDay: 6, overageUsd: 1, overageInr: 79, features: ['250 videos / month', 'Unlimited clients and accounts', 'Client review portal', 'Team roles and budgets'] },
  enterprise: { id: 'enterprise', name: 'Enterprise', priceUsd: null, priceInr: null, yearlyPriceUsd: null, yearlyPriceInr: null, videos: null, socialAccounts: null, clients: null, seats: null, maxConcurrentRuns: 10, videosPerClientPerDay: 6, overageUsd: null, overageInr: null, features: ['Volume pricing', 'SSO and audit logs', 'Bring your own model keys', 'Dedicated support'] },
};
/** The built-in plan catalog (code defaults). Never mutated. */
export const PLAN_DEFAULTS: Readonly<Record<PlanId, Readonly<PlanDef>>> = JSON.parse(JSON.stringify(PLANS));
/** A super admin's edit of one plan (Admin → Plans & pricing), stored in plan_catalog and overlaid on the defaults. */
export type PlanCatalogEntry = Partial<Omit<PlanDef, 'id'>>;
/**
 * Makes PLANS the live catalog: each plan = its defaults + the stored edit. Mutates PLANS in place so every importer
 * sees the change (the backend reloads it from the database; the web gets the plans from the API).
 */
export function applyPlanCatalog(entries: Partial<Record<PlanId, PlanCatalogEntry>>): void {
  for (const id of PLAN_IDS) {
    const d = JSON.parse(JSON.stringify(PLAN_DEFAULTS[id])) as PlanDef;
    const target = PLANS[id] as unknown as Record<string, unknown>;
    for (const k of Object.keys(target)) delete target[k];
    Object.assign(target, { ...d, hidden: false, grandfather: false, ...(entries[id] ?? {}), id });
  }
}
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
/** Live trial settings (Admin → Plans & pricing); defaults TRIAL_DAYS / TRIAL_PLAN. Mutated in place by the backend. */
export const billingSettings: { trialDays: number; trialPlan: PlanId } = { trialDays: TRIAL_DAYS, trialPlan: TRIAL_PLAN };
export const TRIAL_PLAN_CHOICES = ['starter', 'creator', 'agency', 'enterprise'] as const;

// ───────────────────────── currency, billing period, GST (Plans & pricing, Phase 2) ─────────────────────────

/** A workspace is billed in one currency: INR when its billing profile is in India, USD otherwise. */
export const CURRENCIES = ['USD', 'INR'] as const;
export type Currency = (typeof CURRENCIES)[number];
export const BILLING_INTERVALS = ['month', 'year'] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];
/** Paid plans a workspace can check out. */
export const CHECKOUT_PLANS = ['starter', 'creator', 'agency'] as const;

/** A plan's catalog price per period in a currency; null = not offered (custom pricing, or no yearly price). */
export function planPrice(p: PlanDef, currency: Currency, interval: BillingInterval = 'month'): number | null {
  if (interval === 'year') return currency === 'INR' ? p.yearlyPriceInr : p.yearlyPriceUsd;
  return currency === 'INR' ? p.priceInr : p.priceUsd;
}
/** Overage per extra video in a currency; null = none. */
export const planOverage = (p: PlanDef, currency: Currency): number | null => (currency === 'INR' ? p.overageInr : p.overageUsd);
/** Months in one billing period. */
export const intervalMonths = (i: BillingInterval) => (i === 'year' ? 12 : 1);
/** Money for people: $1,234.50 (always cents) or ₹19,999 (paise only when there are any; Indian digit grouping). */
export function fmtMoney(amount: number, currency: Currency): string {
  const whole = Math.round(amount * 100) % 100 === 0;
  return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', { style: 'currency', currency, minimumFractionDigits: currency === 'USD' || !whole ? 2 : 0, maximumFractionDigits: 2 }).format(amount);
}

/** GST state / UT codes (the first two digits of a GSTIN). */
export const IN_STATES: { code: string; name: string }[] = [
  { code: '01', name: 'Jammu and Kashmir' }, { code: '02', name: 'Himachal Pradesh' }, { code: '03', name: 'Punjab' }, { code: '04', name: 'Chandigarh' },
  { code: '05', name: 'Uttarakhand' }, { code: '06', name: 'Haryana' }, { code: '07', name: 'Delhi' }, { code: '08', name: 'Rajasthan' },
  { code: '09', name: 'Uttar Pradesh' }, { code: '10', name: 'Bihar' }, { code: '11', name: 'Sikkim' }, { code: '12', name: 'Arunachal Pradesh' },
  { code: '13', name: 'Nagaland' }, { code: '14', name: 'Manipur' }, { code: '15', name: 'Mizoram' }, { code: '16', name: 'Tripura' },
  { code: '17', name: 'Meghalaya' }, { code: '18', name: 'Assam' }, { code: '19', name: 'West Bengal' }, { code: '20', name: 'Jharkhand' },
  { code: '21', name: 'Odisha' }, { code: '22', name: 'Chhattisgarh' }, { code: '23', name: 'Madhya Pradesh' }, { code: '24', name: 'Gujarat' },
  { code: '26', name: 'Dadra and Nagar Haveli and Daman and Diu' }, { code: '27', name: 'Maharashtra' }, { code: '29', name: 'Karnataka' },
  { code: '30', name: 'Goa' }, { code: '31', name: 'Lakshadweep' }, { code: '32', name: 'Kerala' }, { code: '33', name: 'Tamil Nadu' },
  { code: '34', name: 'Puducherry' }, { code: '35', name: 'Andaman and Nicobar Islands' }, { code: '36', name: 'Telangana' },
  { code: '37', name: 'Andhra Pradesh' }, { code: '38', name: 'Ladakh' },
];
export const IN_STATE_NAME: Record<string, string> = Object.fromEntries(IN_STATES.map((s) => [s.code, s.name]));
const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const isGstin = (v: string) => GSTIN.test(v);

export const SUBSCRIPTION_STATUSES = ['trialing', 'active', 'past_due', 'canceled'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];
/** refunded = paid, then refunded in full (credit notes). */
export const INVOICE_STATUSES = ['paid', 'open', 'failed', 'void', 'refunded'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];
export const INVOICE_KINDS = ['subscription', 'renewal', 'upgrade', 'credits'] as const;
export type InvoiceKind = (typeof INVOICE_KINDS)[number];
/** Simulated test cards, like a payment provider's test mode. */
export const SIM_CARDS = { '4242': { brand: 'Visa', outcome: 'succeeds' }, '0002': { brand: 'Visa', outcome: 'declines' } } as const;
export type SimCard = keyof typeof SIM_CARDS;

// ───────────────────────── request bodies ─────────────────────────

/** Start a checkout: buy or upgrade to a paid plan, or (mode "card") replace the card and retry unpaid invoices. */
export const CheckoutBody = z.union([
  z.object({
    mode: z.literal('plan'), planId: z.enum(CHECKOUT_PLANS),
    interval: z.enum(BILLING_INTERVALS).default('month'),
    /** A discount code (case-insensitive). */
    coupon: z.string().trim().toUpperCase().max(40).optional(),
  }).strict(),
  z.object({ mode: z.literal('card') }).strict(),
  /** docs/34 §4: buy a credit pack (one-time; GST like a plan). */
  z.object({ mode: z.literal('credits'), packId: z.enum(['pack_1k', 'pack_5k', 'pack_20k']) }).strict(),
]);
export type CheckoutBody = z.infer<typeof CheckoutBody>;
/** Downgrades (and moving to Free) take effect at the end of the period: nothing to pay now. */
export const ChangePlanBody = z.object({ planId: z.enum(SELF_SERVE_PLANS), interval: z.enum(BILLING_INTERVALS).optional() }).strict();
export type ChangePlanBody = z.infer<typeof ChangePlanBody>;
export const StatementsQuery = z
  .object({
    month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
    /** Agency markup on AI cost when rebilling clients, in percent. */
    markupPct: z.coerce.number().min(0).max(500).default(0),
  })
  .strict();
export type StatementsQuery = z.infer<typeof StatementsQuery>;
/** POST /billing/quote: what a checkout would charge now (price, discount, GST). */
export const QuoteBody = z.object({ planId: z.enum(CHECKOUT_PLANS), interval: z.enum(BILLING_INTERVALS).default('month'), coupon: z.string().trim().toUpperCase().max(40).optional() }).strict();
export type QuoteBody = z.infer<typeof QuoteBody>;
export interface QuoteView {
  currency: Currency;
  lines: InvoiceLine[];
  subtotal: number;
  taxLines: TaxLine[];
  total: number;
  /** The coupon applied, or why it was refused. */
  coupon: { code: string; applied: boolean; reason: string | null; summary: string | null } | null;
  periodEnd: string;
}

/** PUT /billing/profile: who the invoices are made out to. India → INR + GST (state required; GSTIN optional, B2B). */
export const BillingProfileBody = z
  .object({
    legalName: z.string().trim().min(2).max(200),
    country: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'Use a 2-letter country code, e.g. IN or US.'),
    state: z.string().trim().regex(/^\d{2}$/).nullable().optional(),
    gstin: z.string().trim().toUpperCase().nullable().optional(),
    address: z.string().trim().max(400).nullable().optional(),
    postalCode: z.string().trim().max(20).nullable().optional(),
    email: z.string().trim().email().max(200).nullable().optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.country === 'IN') {
      if (!b.state || !IN_STATE_NAME[b.state]) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['state'], message: 'Choose the state (needed for GST).' });
      if (b.gstin) {
        if (!isGstin(b.gstin)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['gstin'], message: 'A GSTIN has 15 characters, e.g. 29ABCDE1234F1Z5.' });
        else if (b.state && b.gstin.slice(0, 2) !== b.state) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['gstin'], message: 'The GSTIN belongs to another state.' });
      }
    } else if (b.gstin) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['gstin'], message: 'A GSTIN applies to Indian businesses only.' });
  });
export type BillingProfileBody = z.infer<typeof BillingProfileBody>;
export interface BillingProfileView {
  legalName: string; country: string; state: string | null; gstin: string | null; address: string | null; postalCode: string | null; email: string | null;
  /** The currency this profile bills in. */
  currency: Currency;
}

// ───────────────────────── plan catalog (super admin) ─────────────────────────

const catalogLimit = z.number().int().min(0).max(1_000_000).nullable();
/** PUT /platform/plans/:id: any subset of a plan's settings. */
export const UpdatePlanBody = z
  .object({
    name: z.string().trim().min(1).max(40),
    priceUsd: z.number().min(0).max(100_000).nullable(),
    priceInr: z.number().min(0).max(10_000_000).nullable(),
    yearlyPriceUsd: z.number().min(0).max(1_000_000).nullable(),
    yearlyPriceInr: z.number().min(0).max(100_000_000).nullable(),
    overageUsd: z.number().min(0).max(1_000).nullable(),
    overageInr: z.number().min(0).max(100_000).nullable(),
    videos: catalogLimit, socialAccounts: catalogLimit, clients: catalogLimit, seats: catalogLimit,
    maxConcurrentRuns: z.number().int().min(1).max(100),
    videosPerClientPerDay: z.number().int().min(0).max(6),
    features: z.array(z.string().trim().min(1).max(80)).max(8),
    hidden: z.boolean(),
    grandfather: z.boolean(),
  })
  .partial()
  .strict();
export type UpdatePlanBody = z.infer<typeof UpdatePlanBody>;
/** PUT /platform/billing-settings */
export const BillingSettingsBody = z
  .object({
    trialDays: z.number().int().min(1).max(90),
    trialPlan: z.enum(TRIAL_PLAN_CHOICES),
    /** GST on invoices to Indian customers (CGST + SGST in the seller state, IGST elsewhere). */
    gstRatePct: z.number().min(0).max(28),
    sellerLegalName: z.string().trim().max(200).nullable(),
    sellerGstin: z.string().trim().toUpperCase().refine(isGstin, 'A GSTIN has 15 characters, e.g. 29ABCDE1234F1Z5.').nullable(),
    sellerState: z.string().trim().regex(/^\d{2}$/).refine((v) => !!IN_STATE_NAME[v], 'Unknown state code.').nullable(),
    sellerAddress: z.string().trim().max(400).nullable(),
    /** Reports only: rupees per dollar, to compare INR revenue with USD AI cost. */
    reportingInrPerUsd: z.number().positive().max(10_000).nullable(),
  })
  .partial()
  .strict();
export interface TaxSettingsView { gstRatePct: number; sellerLegalName: string | null; sellerGstin: string | null; sellerState: string | null; sellerAddress: string | null; reportingInrPerUsd: number | null }

// ───────────────────────── invoice actions (super admin, Phase 3) ─────────────────────────

/** POST /platform/invoices/:id/mark-paid: paid outside the app (bank transfer, cheque). */
export const MarkPaidBody = z.object({ reference: z.string().trim().min(2, 'Say how it was paid, e.g. NEFT UTR 1234.').max(200) }).strict();
/** POST /platform/invoices/:id/void */
export const VoidInvoiceBody = z.object({ reason: z.string().trim().min(3).max(300) }).strict();
/**
 * POST /platform/invoices/:id/credit-note: return part or all of a paid invoice, as a refund (money back, made in the
 * payment provider or by bank) or as account credit (used up by the next charges). `amount` includes GST.
 */
export const CreditNoteBody = z
  .object({
    kind: z.enum(['refund', 'credit']), amount: z.number().positive().max(100_000_000), reason: z.string().trim().min(3).max(300),
    /** Refunds: "provider" sends the money back through the payment provider (Razorpay); "manual" records a refund made by bank. Default: provider when the invoice was paid through it. */
    method: z.enum(['provider', 'manual']).optional(),
  })
  .strict();
export const REFUND_STATUSES = ['requested', 'pending', 'processed', 'failed'] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];
export type CreditNoteBody = z.infer<typeof CreditNoteBody>;
/** POST /platform/workspaces/:id/credit: goodwill credit (positive) or a correction (negative), no invoice. */
export const AccountCreditBody = z.object({ amount: z.number().min(-100_000_000).max(100_000_000).refine((n) => n !== 0, 'Enter an amount.'), reason: z.string().trim().min(3).max(300) }).strict();
export interface CreditNoteView {
  id: string; number: string; kind: 'refund' | 'credit'; currency: Currency; invoiceId: string; invoiceNumber: string;
  subtotal: number; taxTotal: number; taxLines: TaxLine[]; total: number; reason: string; createdAt: string;
  /** Refunds: how the money goes back, and where it is (provider refunds settle in days). */
  refundMethod: 'provider' | 'manual' | null; refundStatus: RefundStatus | null; providerRefundId: string | null; refundError: string | null; refundedAt: string | null;
}
export type BillingSettingsBody = z.infer<typeof BillingSettingsBody>;
export interface AdminPlanRow {
  plan: PlanDef;
  defaults: PlanDef;
  /** Settings that differ from the built-in defaults. */
  changed: string[];
  updatedAt: string | null;
  updatedBy: string | null;
  subscribers: { active: number; trialing: number; pastDue: number };
  /** Active subscribers on a locked price other than the catalog price (they move at renewal unless grandfathered). */
  onOldPrice: number;
  /** Workspaces with a negotiated price on this plan. */
  customPriced: number;
}
export interface AdminPlansView { plans: AdminPlanRow[]; settings: { trialDays: number; trialPlan: PlanId } & TaxSettingsView }

// ───────────────────────── coupons (super admin) ─────────────────────────

export const COUPON_KINDS = ['percent', 'amount'] as const;
export type CouponKind = (typeof COUPON_KINDS)[number];
const couponCode = z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{3,32}$/, 'Use 3–32 letters, digits, - or _.');
/** POST /platform/coupons */
export const CreateCouponBody = z
  .object({
    code: couponCode,
    description: z.string().trim().max(200).nullable().optional(),
    kind: z.enum(COUPON_KINDS),
    percentOff: z.number().min(1).max(100).nullable().optional(),
    amountOffUsd: z.number().min(0.01).max(1_000_000).nullable().optional(),
    amountOffInr: z.number().min(1).max(100_000_000).nullable().optional(),
    /** Plan charges it discounts per workspace; null = forever. */
    durationPeriods: z.number().int().min(1).max(36).nullable(),
    maxRedemptions: z.number().int().min(1).max(1_000_000).nullable().optional(),
    expiresAt: z.string().datetime().nullable().optional(),
    planIds: z.array(z.enum(CHECKOUT_PLANS)).max(3).default([]),
    intervals: z.array(z.enum(BILLING_INTERVALS)).max(2).default([]),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.kind === 'percent' && !b.percentOff) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['percentOff'], message: 'Enter the % off.' });
    if (b.kind === 'amount' && (!b.amountOffUsd || !b.amountOffInr)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [!b.amountOffUsd ? 'amountOffUsd' : 'amountOffInr'], message: 'Enter the amount off in both USD and INR.' });
  });
export type CreateCouponBody = z.infer<typeof CreateCouponBody>;
/** PATCH /platform/coupons/:id: switch on/off, or change the limits. The discount itself never changes once created. */
export const UpdateCouponBody = z
  .object({ active: z.boolean(), description: z.string().trim().max(200).nullable(), maxRedemptions: z.number().int().min(1).max(1_000_000).nullable(), expiresAt: z.string().datetime().nullable() })
  .partial()
  .strict();
export type UpdateCouponBody = z.infer<typeof UpdateCouponBody>;
/** POST /platform/workspaces/:id/coupon */
export const ApplyCouponBody = z.object({ code: couponCode }).strict();
export interface CouponView {
  id: string; code: string; description: string | null; kind: CouponKind;
  percentOff: number | null; amountOffUsd: number | null; amountOffInr: number | null;
  durationPeriods: number | null; maxRedemptions: number | null; redemptions: number; expiresAt: string | null;
  planIds: PlanId[]; intervals: BillingInterval[]; active: boolean; createdAt: string;
  /** Workspaces it still discounts. */
  inUse: number;
  /** Human summary, e.g. "20% off for 3 charges". */
  summary: string;
}
/** "20% off for 3 charges", "₹500 / $6 off forever". */
export function couponSummary(c: Pick<CouponView, 'kind' | 'percentOff' | 'amountOffUsd' | 'amountOffInr' | 'durationPeriods'>): string {
  const off = c.kind === 'percent' ? `${c.percentOff}% off` : `${fmtMoney(c.amountOffUsd ?? 0, 'USD')} / ${fmtMoney(c.amountOffInr ?? 0, 'INR')} off`;
  return `${off} ${c.durationPeriods === null ? 'forever' : c.durationPeriods === 1 ? 'the first charge' : `for ${c.durationPeriods} charges`}`;
}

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
  /** What this workspace pays per period for its plan now (custom, locked or catalog price), in `currency`; null = contact sales. */
  price: number | null;
  /** A negotiated price set by CreatorFlow. */
  customPrice: boolean;
  currency: Currency;
  interval: BillingInterval;
  /** A switch of billing period waiting for the end of the period. */
  scheduledInterval: BillingInterval | null;
  /** The coupon discounting plan charges, and how many charges it still covers (null = forever). */
  coupon: { code: string; summary: string; periodsLeft: number | null } | null;
  /** Account credit in `currency`, used up by the next charges. */
  creditBalance: number;
}
export interface LimitUsage { used: number; limit: number | null }
/**
 * Amounts in BillingSummary and InvoiceView are in their `currency` (USD or INR). Field names ending in "Usd"
 * (nextInvoice.totalUsd, usage.overageUsd, InvoiceLine.unitUsd / amountUsd, InvoiceView.totalUsd) are kept from
 * when billing was USD-only; spend.* is AI cost and is always USD.
 */
export interface BillingSummary {
  /** The currency plan charges and invoices use. */
  currency: Currency;
  profile: BillingProfileView | null;
  /** "simulated": test-mode checkout, no money moves; "live": a real provider is configured. */
  payments: 'simulated' | 'live';
  /** Who takes the money: simulated test cards, or Razorpay Payment Links (cards, UPI, netbanking; pay-by-link renewals). */
  provider: 'simulated' | 'razorpay';
  subscription: SubscriptionView;
  plan: PlanDef;
  /** The live plan catalog (prices and limits are editable by CreatorFlow; never use the built-in defaults). */
  plans: PlanDef[];
  usage: {
    /** Projects that produced a final video in the current period. */
    videos: LimitUsage;
    socialAccounts: LimitUsage;
    clients: LimitUsage;
    overageVideos: number;
    overageUsd: number;
  };
  /** What the next invoice will be if nothing changes (plan for the next period + this period's overage). */
  nextInvoice: { at: string; totalUsd: number; lines: InvoiceLine[]; taxLines: TaxLine[]; creditApplied: number } | null;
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
/** A tax on an invoice: IGST 18%, or CGST 9% + SGST 9%. */
export interface TaxLine { label: string; ratePct: number; amount: number }
/** Buyer / seller as printed on a tax invoice. */
export interface InvoiceParty { legalName: string; country: string; state: string | null; gstin: string | null; address: string | null; postalCode?: string | null; email?: string | null }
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
  currency: Currency;
  subtotal: number;
  taxTotal: number;
  taxLines: TaxLine[];
  buyer: InvoiceParty | null;
  seller: InvoiceParty | null;
  /** Account credit used on this invoice (already taken off totalUsd). */
  creditApplied: number;
  refundedTotal: number;
  creditNotes: CreditNoteView[];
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
