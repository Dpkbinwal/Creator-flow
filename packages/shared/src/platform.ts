// Admin Panel (platform / SaaS operator console, ADR-010): request bodies and views shared by backend and web.
import { z } from 'zod';
import { PLATFORM_ROLES, WORKSPACE_STATUSES, type MemberRole, type PlatformRole, type WorkspaceStatus } from './api';
import { LimitOverrides, PLAN_IDS, SUBSCRIPTION_STATUSES, type BillingInterval, type BillingProfileView, type CreditNoteView, type Currency, type PlanId, type SubscriptionStatus } from './billing';

const page = z.coerce.number().int().min(1).max(10_000).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(25);
const q = z.string().trim().max(200).optional();

// ───────────────────────── queries ─────────────────────────
export const PlatformWorkspacesQuery = z
  .object({ q, status: z.enum(WORKSPACE_STATUSES).optional(), plan: z.enum(PLAN_IDS).optional(), tag: z.string().trim().toLowerCase().max(24).optional(), sort: z.enum(['created', 'name', 'activity', 'spend']).default('created'), page, pageSize })
  .strict();
export const PlatformUsersQuery = z.object({ q, platformRole: z.enum(PLATFORM_ROLES).optional(), banned: z.enum(['true', 'false']).optional(), page, pageSize }).strict();
export const PlatformRunsQuery = z
  .object({ status: z.enum(['failed', 'stuck', 'active', 'all']).default('failed'), workspaceId: z.string().uuid().optional(), page, pageSize })
  .strict();
export const PlatformUsageQuery = z
  .object({ from: z.string().datetime().optional(), to: z.string().datetime().optional(), groupBy: z.enum(['workspace', 'provider', 'day']).default('workspace') })
  .strict();
export const PlatformAuditQuery = z
  .object({
    workspaceId: z.string().uuid().optional(),
    scope: z.enum(['all', 'platform', 'system']).default('all'), // platform = staff actions, system = no workspace (failed logins, …)
    action: z.string().max(80).optional(),
    actorKind: z.enum(['user', 'system', 'anonymous', 'client', 'platform']).optional(),
    from: z.string().datetime().optional(),
    to: z.string().datetime().optional(),
    cursor: z.string().uuid().optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

// ───────────────────────── bodies ─────────────────────────
const wsName = z.string().trim().min(1).max(200);
export const CreateTenantBody = z
  .object({
    name: wsName,
    ownerEmail: z.string().trim().toLowerCase().email().max(320),
    ownerName: z.string().trim().min(1).max(200).optional(),
    planId: z.enum(PLAN_IDS).default('agency'),
    /** 0 = start the plan as active (no trial). */
    trialDays: z.number().int().min(0).max(90).default(14),
  })
  .strict();
export const UpdateTenantBody = z
  .object({
    name: wsName.optional(),
    planId: z.enum(PLAN_IDS).optional(),
    subscriptionStatus: z.enum(SUBSCRIPTION_STATUSES).optional(),
    trialEndsAt: z.string().datetime().nullable().optional(),
    limitOverrides: LimitOverrides.nullable().optional(),
    aiMonthlyCap: z.number().min(0).max(1_000_000).optional(),
    aiRunCap: z.number().min(0).max(100_000).optional(),
    /** A negotiated price per period for this workspace's plan, in its billing currency; null = back to the catalog price. Applies from the next charge. */
    customPrice: z.number().min(0).max(100_000_000).nullable().optional(),
  })
  .strict();
/** Staff-only tags on a workspace: lowercase words, e.g. "pilot", "vip", "at-risk". */
const staffTag = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9 _-]{0,23}$/, 'Use up to 24 letters, digits, spaces, - or _.');
export const StaffTagsBody = z.object({ tags: z.array(staffTag).max(10) }).strict();
export const WorkspaceNoteBody = z.object({ body: z.string().trim().min(1).max(4000), pinned: z.boolean().optional() }).strict();
export const UpdateNoteBody = z.object({ pinned: z.boolean() }).strict();
export const RevenueQuery = z.object({ months: z.coerce.number().int().min(3).max(24).default(12) }).strict();
export const ProfitQuery = z.object({ days: z.coerce.number().int().min(7).max(366).default(30) }).strict();
export const SuspendBody = z.object({ reason: z.string().trim().min(3).max(500) }).strict();
export const ImpersonateBody = z.object({ reason: z.string().trim().min(5, 'Say why (at least 5 characters); it is shown to the customer.').max(300) }).strict();
export const UpdatePlatformUserBody = z.object({ platformRole: z.enum(PLATFORM_ROLES) }).strict();
export const TotpCodeBody = z.object({ code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code.') }).strict();

// ───────────────────────── views ─────────────────────────
export interface PlatformSeriesPoint { day: string; signups: number; runs: number; failedRuns: number; aiCostUsd: number }
export interface PlatformOverview {
  workspaces: { total: number; active: number; suspended: number; deleted: number; newLast7d: number; newLast30d: number };
  plans: { planId: PlanId; status: SubscriptionStatus; count: number }[];
  users: { total: number; activeLast7d: number; platformAdmins: number; unverified: number };
  runs: { today: number; last7d: number; failedLast7d: number; active: number; stuck: number };
  /** mrrUsd: USD subscriptions only; mrrInr: INR subscriptions (yearly plans count 1/12 per month). */
  money: { mrrUsd: number; mrrInr: number; aiSpendMonthUsd: number; aiSpendLastMonthUsd: number; pastDue: number; trialsEndingIn7d: number };
  queues: { name: string; waiting: number; active: number; failed: number; delayed: number }[];
  openSystemAlerts: number;
  series: PlatformSeriesPoint[];
  attention: { kind: 'past_due' | 'trial_ending' | 'failed_runs' | 'system_alert' | 'suspended'; workspaceId: string | null; workspaceName: string | null; detail: string; at: string }[];
  topSpenders: { workspaceId: string; name: string; aiSpendMonthUsd: number }[];
}
export interface PlatformWorkspaceRow {
  id: string; name: string; status: WorkspaceStatus; createdVia: string; createdAt: string;
  owner: { id: string; name: string; email: string } | null;
  members: number; clients: number; projects: number;
  planId: PlanId | null; subscriptionStatus: SubscriptionStatus | null; trialEndsAt: string | null;
  videosThisPeriod: number; videoLimit: number | null;
  aiSpendMonthUsd: number; lastActiveAt: string | null; runsLast30d: number;
  staffTags: string[];
}
export interface PlatformPage<T> { items: T[]; total: number; page: number; pageSize: number }
export interface PlatformMemberView { userId: string; name: string; email: string; role: MemberRole; deactivated: boolean; lastActiveAt: string | null; lastLoginAt: string | null; joinedAt: string }
export interface PlatformRunView {
  id: string; workspaceId: string; workspaceName: string; projectId: string; projectTitle: string; status: string; templateKey: string;
  gateReason: string | null; costUsd: number; startedAt: string; finishedAt: string | null; updatedAt: string; error: string | null;
}
export interface PlatformAuditEntry {
  id: string; at: string; workspaceId: string | null; workspaceName: string | null; actorKind: string; actorId: string | null; actorName: string | null;
  action: string; targetType: string | null; targetId: string | null; ip: string | null; before: unknown; after: unknown;
}
export interface PlatformWorkspaceDetail {
  workspace: {
    id: string; name: string; status: WorkspaceStatus; suspendReason: string | null; suspendedAt: string | null; createdVia: string; createdAt: string;
    timezone: string; aiMonthlyCap: number; aiRunCap: number; limitOverrides: LimitOverrides | null;
    /** Deleted workspaces: when the data is (or was) erased for good. */
    purgeAt: string | null; purgedAt: string | null;
  };
  subscription: {
    planId: PlanId; status: SubscriptionStatus; periodStart: string; periodEnd: string; trialEndsAt: string | null; cancelAtPeriodEnd: boolean; paymentMethod: string | null;
    /** What it pays per period now, the negotiated price and the catalog price, all in `currency` per `interval`. */
    price: number | null; customPrice: number | null; catalogPrice: number | null;
    currency: Currency; interval: BillingInterval; scheduledInterval: BillingInterval | null;
    coupon: { code: string; summary: string; periodsLeft: number | null } | null;
    creditBalance: number;
  } | null;
  billingProfile: BillingProfileView | null;
  staffTags: string[];
  notes: { id: string; body: string; pinned: boolean; authorId: string | null; authorName: string | null; createdAt: string }[];
  creditNotes: CreditNoteView[];
  usage: { videos: number; clients: number; socialAccounts: number; seats: number };
  limits: { videos: number | null; clients: number | null; socialAccounts: number | null; seats: number | null; maxConcurrentRuns: number | null };
  counts: { clients: number; projects: number; runs: number; publishedPosts: number; mediaVersions: number };
  members: PlatformMemberView[];
  invites: { id: string; email: string; role: MemberRole; status: string; expiresAt: string }[];
  runs: PlatformRunView[];
  aiByProvider: { providerId: string; costUsd: number; calls: number }[];
  aiDaily: { day: string; costUsd: number }[];
  /** totalUsd is in the invoice's currency (legacy name). */
  invoices: { id: string; number: string; status: string; planId: string; totalUsd: number; currency: Currency; issuedAt: string; paidAt: string | null; refundedTotal: number; creditApplied: number; staffNote: string | null; failureReason: string | null;
    /** Paid through the payment provider: a refund can go back through it. */
    providerRefundable: boolean }[];
  alerts: { id: string; kind: string; severity: string; title: string; lastAt: string; resolvedAt: string | null }[];
  audit: PlatformAuditEntry[];
}
export interface PlatformUserRow {
  id: string; name: string; email: string; platformRole: PlatformRole; banned: boolean; emailVerified: boolean; totpEnabled: boolean;
  createdAt: string; lastLoginAt: string | null; workspaces: number;
}
export interface PlatformUserDetail {
  user: PlatformUserRow & { failedLoginCount: number; lockedUntil: string | null };
  memberships: { workspaceId: string; workspaceName: string; workspaceStatus: WorkspaceStatus; role: MemberRole; deactivated: boolean; joinedAt: string; lastActiveAt: string | null }[];
  sessions: { id: string; workspaceName: string | null; createdAt: string; expiresAt: string; ip: string | null; userAgent: string | null; support: boolean }[];
  activity: PlatformAuditEntry[];
}
export interface PlatformUsageRow { key: string; label: string; costUsd: number; calls: number }
/** Money per currency: USD and INR are never added together. Yearly subscriptions count 1/12 of their price per month. */
export interface PlatformBillingView {
  mrrUsd: number; arrUsd: number; mrrInr: number; arrInr: number;
  byPlan: { planId: PlanId; active: number; trialing: number; pastDue: number; canceled: number; mrrUsd: number; mrrInr: number; yearly: number }[];
  /** openUsd is in `currency` (legacy name). */
  pastDue: { workspaceId: string; name: string; planId: PlanId; since: string; openUsd: number; currency: Currency }[];
  trialsEnding: { workspaceId: string; name: string; planId: PlanId; trialEndsAt: string }[];
  invoices: { id: string; number: string; workspaceId: string; workspaceName: string; status: string; planId: string; totalUsd: number; currency: Currency; issuedAt: string }[];
  coupons: { active: number; inUse: number };
}
/** Revenue by month, per currency (never added together). Cash basis: paid invoices by the month they were issued, credit notes by the month they were made. */
export interface PlatformRevenueView {
  fx: number | null;
  mrr: { usd: number; inr: number };
  months: {
    month: string;
    usd: { invoiced: number; refunded: number; credited: number; net: number };
    inr: { invoiced: number; refunded: number; credited: number; net: number };
    /** Workspaces whose first paid invoice is in this month. */
    newPaying: number;
    /** Workspaces that stopped paying: on Free or canceled now, their last paid period ended in this month. */
    lapsed: number;
  }[];
}
/** Profit per customer over the last `days`: revenue (net of refunds) against AI cost. INR revenue is converted with the reporting rate when set. */
export interface PlatformProfitView {
  days: number; from: string; to: string; fx: number | null;
  rows: { workspaceId: string; name: string; planId: PlanId | null; currency: Currency; revenue: number; revenueUsd: number | null; aiCostUsd: number; profitUsd: number | null; marginPct: number | null; videos: number }[];
  totals: { revenueUsd: number; revenueInr: number; aiCostUsd: number; profitUsd: number | null };
}
export interface PlatformMfaStatus { required: boolean; enabled: boolean; verified: boolean; verifiedUntil: string | null }
export interface PlatformMfaSetup { secret: string; otpauthUri: string }
