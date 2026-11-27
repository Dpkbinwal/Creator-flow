// Admin Panel (platform / SaaS operator console, ADR-010): request bodies and views shared by backend and web.
import { z } from 'zod';
import { PLATFORM_ROLES, WORKSPACE_STATUSES, type MemberRole, type PlatformRole, type WorkspaceStatus } from './api';
import { LimitOverrides, PLAN_IDS, SUBSCRIPTION_STATUSES, type PlanId, type SubscriptionStatus } from './billing';

const page = z.coerce.number().int().min(1).max(10_000).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(25);
const q = z.string().trim().max(200).optional();

// ───────────────────────── queries ─────────────────────────
export const PlatformWorkspacesQuery = z
  .object({ q, status: z.enum(WORKSPACE_STATUSES).optional(), plan: z.enum(PLAN_IDS).optional(), sort: z.enum(['created', 'name', 'activity', 'spend']).default('created'), page, pageSize })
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
  })
  .strict();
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
  money: { mrrUsd: number; aiSpendMonthUsd: number; aiSpendLastMonthUsd: number; pastDue: number; trialsEndingIn7d: number };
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
  subscription: { planId: PlanId; status: SubscriptionStatus; periodStart: string; periodEnd: string; trialEndsAt: string | null; cancelAtPeriodEnd: boolean; paymentMethod: string | null } | null;
  usage: { videos: number; clients: number; socialAccounts: number; seats: number };
  limits: { videos: number | null; clients: number | null; socialAccounts: number | null; seats: number | null; maxConcurrentRuns: number | null };
  counts: { clients: number; projects: number; runs: number; publishedPosts: number; mediaVersions: number };
  members: PlatformMemberView[];
  invites: { id: string; email: string; role: MemberRole; status: string; expiresAt: string }[];
  runs: PlatformRunView[];
  aiByProvider: { providerId: string; costUsd: number; calls: number }[];
  aiDaily: { day: string; costUsd: number }[];
  invoices: { id: string; number: string; status: string; planId: string; totalUsd: number; issuedAt: string; paidAt: string | null }[];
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
export interface PlatformBillingView {
  mrrUsd: number; arrUsd: number;
  byPlan: { planId: PlanId; active: number; trialing: number; pastDue: number; canceled: number; mrrUsd: number }[];
  pastDue: { workspaceId: string; name: string; planId: PlanId; since: string; openUsd: number }[];
  trialsEnding: { workspaceId: string; name: string; planId: PlanId; trialEndsAt: string }[];
  invoices: { id: string; number: string; workspaceId: string; workspaceName: string; status: string; planId: string; totalUsd: number; issuedAt: string }[];
}
export interface PlatformMfaStatus { required: boolean; enabled: boolean; verified: boolean; verifiedUntil: string | null }
export interface PlatformMfaSetup { secret: string; otpauthUri: string }
