import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  couponSummary, planPrice, PLANS, type PlatformProfitView, type PlatformRevenueView, type TaxLine, type BillingInterval, type CouponKind, type Currency,
  type PlanId,
  type PlatformAuditEntry,
  type PlatformAuditQuery,
  type PlatformBillingView,
  type PlatformOverview,
  type PlatformPage,
  type PlatformRunView,
  type PlatformRunsQuery,
  type PlatformUsageQuery,
  type PlatformUsageRow,
  type PlatformUserDetail,
  type PlatformUserRow,
  type PlatformUsersQuery,
  type PlatformWorkspaceDetail,
  type PlatformWorkspaceRow,
  type PlatformWorkspacesQuery,
  type SubscriptionStatus,
  type WorkspaceStatus,
} from '@cf/shared';
import { z } from 'zod';
import { config } from '../../../platform/config';
import { Errors } from '../../../platform/errors';
import { PrismaService } from '../../../platform/platform.module';
import { BillingService, EntitlementsService, PlanCatalogService } from '../../billing/public';
import { AlertsService } from '../../ops/public';

const DAY = 86_400_000;
const STUCK_MS = 60 * 60 * 1000; // a running run with no progress for an hour
const round2 = (n: number) => Math.round(n * 100) / 100;
const num = (d: Prisma.Decimal | number | null | undefined) => (d === null || d === undefined ? 0 : Number(d));
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const monthStart = (d = new Date()) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));

type WsQuery = z.output<typeof PlatformWorkspacesQuery>;

/**
 * Read side of the Admin Panel: cross-tenant views for the platform operator (ADR-010). This is the ONE place that
 * queries across workspaces on purpose; every route is @PlatformAdmin and nothing here is reachable from a tenant.
 */
/** What an active subscription pays per period: a negotiated price, the locked price, or the catalog price. */
type PricedSub = { planId: string; price: unknown; customPrice: unknown; currency: string; interval: string };
const paidPrice = (s: PricedSub) =>
  s.customPrice != null ? Number(s.customPrice) : s.price != null ? Number(s.price) : (planPrice(PLANS[s.planId as PlanId], s.currency as Currency, s.interval as BillingInterval) ?? 0);
/** Monthly recurring revenue of one subscription in its own currency: a yearly price counts 1/12 per month. */
const monthly = (s: PricedSub) => paidPrice(s) / (s.interval === 'year' ? 12 : 1);
const num0 = (v: unknown) => (v === null || v === undefined ? null : Number(v));
/** MRR per currency (USD and INR are never added together). */
const mrrOf = (subs: PricedSub[]) => ({
  usd: round2(subs.filter((x) => x.currency !== 'INR').reduce((t, x) => t + monthly(x), 0)),
  inr: round2(subs.filter((x) => x.currency === 'INR').reduce((t, x) => t + monthly(x), 0)),
});

@Injectable()
export class PlatformReadService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
    private readonly alerts: AlertsService,
    private readonly catalog: PlanCatalogService,
    private readonly billingSvc: BillingService,
  ) {}

  // ───────────────────────── overview ─────────────────────────

  async overview(): Promise<PlatformOverview> {
    const now = new Date();
    const d7 = new Date(now.getTime() - 7 * DAY);
    const d30 = new Date(now.getTime() - 30 * DAY);
    const day0 = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const m0 = monthStart(now);
    const mPrev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const [wsByStatus, new7, new30, plans, usersTotal, active7, admins, unverified] = await Promise.all([
      this.prisma.workspace.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.workspace.count({ where: { createdAt: { gte: d7 } } }),
      this.prisma.workspace.count({ where: { createdAt: { gte: d30 } } }),
      this.prisma.subscription.groupBy({ by: ['planId', 'status'], _count: { _all: true } }),
      this.prisma.user.count(),
      this.prisma.user.count({ where: { OR: [{ lastLoginAt: { gte: d7 } }, { memberships: { some: { lastActiveAt: { gte: d7 } } } }] } }),
      this.prisma.user.count({ where: { platformRole: { not: 'none' } } }),
      this.prisma.user.count({ where: { emailVerifiedAt: null } }),
    ]);
    const [runsToday, runs7, failed7, activeRuns, stuck, spendMonth, spendPrev, pastDue, trialsEnding, sysAlerts, queues] = await Promise.all([
      this.prisma.workflowRun.count({ where: { startedAt: { gte: day0 } } }),
      this.prisma.workflowRun.count({ where: { startedAt: { gte: d7 } } }),
      this.prisma.workflowRun.count({ where: { status: 'failed', updatedAt: { gte: d7 } } }),
      this.prisma.workflowRun.count({ where: { status: { in: ['running', 'paused', 'waiting'] } } }),
      this.prisma.workflowRun.count({ where: { status: 'running', updatedAt: { lt: new Date(now.getTime() - STUCK_MS) } } }),
      this.prisma.aiUsage.aggregate({ _sum: { cost: true }, where: { at: { gte: m0 } } }),
      this.prisma.aiUsage.aggregate({ _sum: { cost: true }, where: { at: { gte: mPrev, lt: m0 } } }),
      this.prisma.subscription.findMany({ where: { status: 'past_due' }, include: { workspace: { select: { name: true } } }, orderBy: { updatedAt: 'asc' } }),
      this.prisma.subscription.findMany({ where: { status: 'trialing', trialEndsAt: { lte: new Date(now.getTime() + 7 * DAY) } }, include: { workspace: { select: { name: true } } }, orderBy: { trialEndsAt: 'asc' } }),
      this.prisma.alert.findMany({ where: { workspaceId: null, resolvedAt: null }, orderBy: { lastAt: 'desc' }, take: 20 }),
      this.alerts.queueStats().catch(() => []),
    ]);
    const series = await this.prisma.$queryRaw<{ day: Date; signups: number; runs: number; failed: number; cost: Prisma.Decimal | null }[]>`
      SELECT d.day,
        (SELECT count(*) FROM workspaces w WHERE w.created_at >= d.day AND w.created_at < d.day + interval '1 day')::int AS signups,
        (SELECT count(*) FROM workflow_runs r WHERE r.started_at >= d.day AND r.started_at < d.day + interval '1 day')::int AS runs,
        (SELECT count(*) FROM workflow_runs r WHERE r.status = 'failed' AND r.updated_at >= d.day AND r.updated_at < d.day + interval '1 day')::int AS failed,
        (SELECT sum(cost) FROM ai_usage u WHERE u.at >= d.day AND u.at < d.day + interval '1 day') AS cost
      FROM generate_series(date_trunc('day', now() AT TIME ZONE 'UTC') - interval '29 days', date_trunc('day', now() AT TIME ZONE 'UTC'), interval '1 day') AS d(day)
      ORDER BY d.day`;
    const failing = await this.prisma.workflowRun.groupBy({ by: ['workspaceId'], where: { status: 'failed', updatedAt: { gte: new Date(now.getTime() - DAY) } }, _count: { _all: true }, having: { workspaceId: { _count: { gte: 3 } } } });
    const top = await this.prisma.aiUsage.groupBy({ by: ['workspaceId'], where: { at: { gte: m0 } }, _sum: { cost: true }, orderBy: { _sum: { cost: 'desc' } }, take: 5 });
    const suspended = await this.prisma.workspace.findMany({ where: { status: 'suspended' }, select: { id: true, name: true, suspendReason: true, suspendedAt: true }, take: 5, orderBy: { suspendedAt: 'desc' } });
    const names = await this.names([...failing.map((f) => f.workspaceId), ...top.map((t) => t.workspaceId)]);

    const status = (s: WorkspaceStatus) => wsByStatus.find((r) => r.status === s)?._count._all ?? 0;
    void plans;
    const paying = await this.prisma.subscription.findMany({ where: { status: 'active', workspace: { status: { not: 'deleted' } } }, select: { planId: true, price: true, customPrice: true, currency: true, interval: true } });
    const mrr = mrrOf(paying);
    const attention: PlatformOverview['attention'] = [
      ...pastDue.map((p) => ({ kind: 'past_due' as const, workspaceId: p.workspaceId, workspaceName: p.workspace.name, detail: `${PLANS[p.planId as PlanId]?.name ?? p.planId} payment is past due`, at: p.updatedAt.toISOString() })),
      ...trialsEnding.filter((t) => t.trialEndsAt && t.trialEndsAt.getTime() - now.getTime() < 3 * DAY).map((t) => ({ kind: 'trial_ending' as const, workspaceId: t.workspaceId, workspaceName: t.workspace.name, detail: `Trial ends ${t.trialEndsAt!.toISOString().slice(0, 10)}`, at: t.trialEndsAt!.toISOString() })),
      ...failing.map((f) => ({ kind: 'failed_runs' as const, workspaceId: f.workspaceId, workspaceName: names.get(f.workspaceId) ?? null, detail: `${f._count._all} failed runs in 24 h`, at: now.toISOString() })),
      ...sysAlerts.slice(0, 5).map((a) => ({ kind: 'system_alert' as const, workspaceId: null, workspaceName: null, detail: a.title || a.message, at: a.lastAt.toISOString() })),
      ...suspended.map((w) => ({ kind: 'suspended' as const, workspaceId: w.id, workspaceName: w.name, detail: w.suspendReason ? `Suspended: ${w.suspendReason}` : 'Suspended', at: iso(w.suspendedAt) ?? now.toISOString() })),
    ].slice(0, 15);

    return {
      workspaces: { total: wsByStatus.reduce((s, r) => s + r._count._all, 0), active: status('active'), suspended: status('suspended'), deleted: status('deleted'), newLast7d: new7, newLast30d: new30 },
      plans: plans.map((p) => ({ planId: p.planId as PlanId, status: p.status as SubscriptionStatus, count: p._count._all })),
      users: { total: usersTotal, activeLast7d: active7, platformAdmins: admins, unverified },
      runs: { today: runsToday, last7d: runs7, failedLast7d: failed7, active: activeRuns, stuck },
      money: { mrrUsd: mrr.usd, mrrInr: mrr.inr, aiSpendMonthUsd: round2(num(spendMonth._sum.cost)), aiSpendLastMonthUsd: round2(num(spendPrev._sum.cost)), pastDue: pastDue.length, trialsEndingIn7d: trialsEnding.length },
      queues: queues.map((q) => ({ name: q.name, waiting: q.waiting, active: q.active, failed: q.failed, delayed: q.delayed })),
      openSystemAlerts: sysAlerts.length,
      series: series.map((r) => ({ day: r.day.toISOString().slice(0, 10), signups: r.signups, runs: r.runs, failedRuns: r.failed, aiCostUsd: round2(num(r.cost)) })),
      attention,
      topSpenders: top.map((t) => ({ workspaceId: t.workspaceId, name: names.get(t.workspaceId) ?? '—', aiSpendMonthUsd: round2(num(t._sum.cost)) })),
    };
  }

  private async names(ids: string[]) {
    const uniq = [...new Set(ids)];
    if (!uniq.length) return new Map<string, string>();
    const rows = await this.prisma.workspace.findMany({ where: { id: { in: uniq } }, select: { id: true, name: true } });
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  // ───────────────────────── workspaces ─────────────────────────

  async workspaces(q: WsQuery): Promise<PlatformPage<PlatformWorkspaceRow>> {
    const where: Prisma.WorkspaceWhereInput = {
      status: q.status ?? { not: 'deleted' },
      ...(q.plan ? { subscription: { planId: q.plan } } : {}),
      ...(q.tag ? { staffTags: { has: q.tag } } : {}),
      ...(q.q
        ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { members: { some: { user: { email: { contains: q.q, mode: 'insensitive' } } } } }, ...(/^[0-9a-f-]{36}$/i.test(q.q) ? [{ id: q.q }] : [])] }
        : {}),
    };
    const total = await this.prisma.workspace.count({ where });
    if (q.sort === 'created' || q.sort === 'name') {
      const ids = await this.prisma.workspace.findMany({ where, select: { id: true }, orderBy: q.sort === 'name' ? { name: 'asc' } : { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize });
      return { items: await this.rows(ids.map((i) => i.id)), total, page: q.page, pageSize: q.pageSize };
    }
    // Activity / spend are computed values: rank every match (v1 scale: hundreds of tenants), then page.
    const all = await this.prisma.workspace.findMany({ where, select: { id: true }, take: 2000 });
    const rows = await this.rows(all.map((i) => i.id));
    rows.sort((a, b) => (q.sort === 'spend' ? b.aiSpendMonthUsd - a.aiSpendMonthUsd : (b.lastActiveAt ?? '').localeCompare(a.lastActiveAt ?? '')));
    return { items: rows.slice((q.page - 1) * q.pageSize, q.page * q.pageSize), total, page: q.page, pageSize: q.pageSize };
  }

  private async rows(ids: string[]): Promise<PlatformWorkspaceRow[]> {
    if (!ids.length) return [];
    const m0 = monthStart();
    const d30 = new Date(Date.now() - 30 * DAY);
    const [list, spend, active, runs, videos] = await Promise.all([
      this.prisma.workspace.findMany({
        where: { id: { in: ids } },
        include: {
          subscription: true,
          _count: { select: { clients: true, projects: true } },
          members: { where: { deactivatedAt: null }, include: { user: { select: { id: true, name: true, email: true } } }, orderBy: { createdAt: 'asc' } },
        },
      }),
      this.prisma.aiUsage.groupBy({ by: ['workspaceId'], where: { workspaceId: { in: ids }, at: { gte: m0 } }, _sum: { cost: true } }),
      this.prisma.workspaceMember.groupBy({ by: ['workspaceId'], where: { workspaceId: { in: ids } }, _max: { lastActiveAt: true } }),
      this.prisma.workflowRun.groupBy({ by: ['workspaceId'], where: { workspaceId: { in: ids }, startedAt: { gte: d30 } }, _count: { _all: true } }),
      this.prisma.$queryRaw<{ workspace_id: string; n: number }[]>`
        SELECT w.id AS workspace_id, (SELECT count(DISTINCT mv.video_id) FROM media_versions mv
          WHERE mv.workspace_id = w.id AND mv.created_at >= coalesce(s.period_start, w.created_at))::int AS n
        FROM workspaces w LEFT JOIN subscriptions s ON s.workspace_id = w.id
        WHERE w.id = ANY(${ids}::uuid[])`,
    ]);
    const limits = new Map(await Promise.all(ids.map(async (id) => [id, (await this.entitlements.limits(id).catch(() => null))?.videos ?? null] as const)));
    const byId = new Map(list.map((w) => [w.id, w]));
    return ids
      .map((id) => byId.get(id))
      .filter((w): w is NonNullable<typeof w> => !!w)
      .map((w) => {
        const owner = w.members.find((m) => m.role === 'owner') ?? w.members.find((m) => m.role === 'admin');
        return {
          id: w.id, name: w.name, status: w.status, createdVia: w.createdVia, createdAt: w.createdAt.toISOString(),
          owner: owner ? { id: owner.user.id, name: owner.user.name, email: owner.user.email } : null,
          members: w.members.length, clients: w._count.clients, projects: w._count.projects,
          planId: (w.subscription?.planId as PlanId) ?? null, subscriptionStatus: (w.subscription?.status as SubscriptionStatus) ?? null,
          trialEndsAt: iso(w.subscription?.trialEndsAt),
          videosThisPeriod: videos.find((v) => v.workspace_id === w.id)?.n ?? 0, videoLimit: limits.get(w.id) ?? null, staffTags: w.staffTags,
          aiSpendMonthUsd: round2(num(spend.find((s) => s.workspaceId === w.id)?._sum.cost)),
          lastActiveAt: iso(active.find((a) => a.workspaceId === w.id)?._max.lastActiveAt),
          runsLast30d: runs.find((r) => r.workspaceId === w.id)?._count._all ?? 0,
        };
      });
  }

  async workspace(id: string): Promise<PlatformWorkspaceDetail> {
    const w = await this.prisma.workspace.findUnique({ where: { id }, include: { subscription: { include: { coupon: true } }, billingProfile: true } });
    if (!w) throw Errors.notFound('Workspace');
    const m0 = monthStart();
    const d30 = new Date(Date.now() - 30 * DAY);
    const [members, invites, runs, clients, projects, runCount, posts, versions, byProvider, daily, invoices, alerts, audit, limits, usage] = await Promise.all([
      this.prisma.workspaceMember.findMany({ where: { workspaceId: id }, include: { user: true }, orderBy: { createdAt: 'asc' } }),
      this.prisma.invite.findMany({ where: { workspaceId: id, acceptedAt: null, revokedAt: null }, orderBy: { createdAt: 'desc' } }),
      this.runList({ workspaceId: id }, 0, 15),
      this.prisma.client.count({ where: { workspaceId: id } }),
      this.prisma.project.count({ where: { workspaceId: id } }),
      this.prisma.workflowRun.count({ where: { workspaceId: id } }),
      this.prisma.post.count({ where: { workspaceId: id, status: 'published' } }),
      this.prisma.mediaVersion.count({ where: { workspaceId: id } }),
      this.prisma.aiUsage.groupBy({ by: ['providerId'], where: { workspaceId: id, at: { gte: m0 } }, _sum: { cost: true }, _count: { _all: true }, orderBy: { _sum: { cost: 'desc' } } }),
      this.prisma.$queryRaw<{ day: Date; cost: Prisma.Decimal | null }[]>`
        SELECT d.day, (SELECT sum(cost) FROM ai_usage u WHERE u.workspace_id = ${id}::uuid AND u.at >= d.day AND u.at < d.day + interval '1 day') AS cost
        FROM generate_series(date_trunc('day', ${d30}::timestamptz AT TIME ZONE 'UTC'), date_trunc('day', now() AT TIME ZONE 'UTC'), interval '1 day') AS d(day) ORDER BY d.day`,
      this.prisma.invoice.findMany({ where: { workspaceId: id }, orderBy: { issuedAt: 'desc' }, take: 24, include: { creditNotes: { orderBy: { createdAt: 'asc' } } } }),
      this.prisma.alert.findMany({ where: { workspaceId: id }, orderBy: { lastAt: 'desc' }, take: 20 }),
      this.auditRows({ workspaceId: id }, 50),
      this.entitlements.limits(id).catch(() => null),
      this.usageCounts(id, w.subscription?.periodStart ?? w.createdAt),
    ]);
    return {
      workspace: {
        id: w.id, name: w.name, status: w.status, suspendReason: w.suspendReason, suspendedAt: iso(w.suspendedAt), createdVia: w.createdVia, createdAt: w.createdAt.toISOString(),
        timezone: w.timezone, aiMonthlyCap: num(w.aiMonthlyCap), aiRunCap: num(w.aiRunCap), limitOverrides: (w.limitOverrides as PlatformWorkspaceDetail['workspace']['limitOverrides']) ?? null,
        purgeAt: w.status === 'deleted' && w.suspendedAt && !w.purgedAt ? new Date(w.suspendedAt.getTime() + config.WORKSPACE_RETENTION_DAYS * DAY).toISOString() : null,
        purgedAt: iso(w.purgedAt),
      },
      subscription: w.subscription
        ? {
            planId: w.subscription.planId as PlanId, status: w.subscription.status as SubscriptionStatus,
            periodStart: w.subscription.periodStart.toISOString(), periodEnd: w.subscription.periodEnd.toISOString(), trialEndsAt: iso(w.subscription.trialEndsAt),
            cancelAtPeriodEnd: w.subscription.cancelAtPeriodEnd, paymentMethod: w.subscription.pmLast4 ? `${w.subscription.pmBrand ?? 'Card'} •••• ${w.subscription.pmLast4}` : null,
            price: paidPrice(w.subscription), customPrice: w.subscription.customPrice === null ? null : Number(w.subscription.customPrice),
            catalogPrice: planPrice(PLANS[w.subscription.planId as PlanId], w.subscription.currency as Currency, w.subscription.interval as BillingInterval),
            currency: w.subscription.currency as Currency, interval: w.subscription.interval as BillingInterval, scheduledInterval: (w.subscription.scheduledInterval as BillingInterval | null) ?? null,
            coupon: w.subscription.coupon ? { code: w.subscription.coupon.code, summary: couponSummary({ kind: w.subscription.coupon.kind as CouponKind, percentOff: num0(w.subscription.coupon.percentOff), amountOffUsd: num0(w.subscription.coupon.amountOffUsd), amountOffInr: num0(w.subscription.coupon.amountOffInr), durationPeriods: w.subscription.coupon.durationPeriods }), periodsLeft: w.subscription.couponPeriodsLeft } : null,
            creditBalance: num(w.subscription.creditBalance),
          }
        : null,
      billingProfile: w.billingProfile
        ? { legalName: w.billingProfile.legalName, country: w.billingProfile.country, state: w.billingProfile.state, gstin: w.billingProfile.gstin, address: w.billingProfile.address, postalCode: w.billingProfile.postalCode, email: w.billingProfile.email, currency: w.billingProfile.country === 'IN' ? 'INR' : 'USD' }
        : null,
      usage,
      limits: limits
        ? { videos: limits.videos, clients: limits.clients, socialAccounts: limits.socialAccounts, seats: limits.seats, maxConcurrentRuns: limits.maxConcurrentRuns }
        : { videos: null, clients: null, socialAccounts: null, seats: null, maxConcurrentRuns: null },
      counts: { clients, projects, runs: runCount, publishedPosts: posts, mediaVersions: versions },
      members: members.map((m) => ({
        userId: m.userId, name: m.user.name, email: m.user.email, role: m.role, deactivated: !!m.deactivatedAt,
        lastActiveAt: iso(m.lastActiveAt), lastLoginAt: iso(m.user.lastLoginAt), joinedAt: m.createdAt.toISOString(),
      })),
      invites: invites.map((i) => ({ id: i.id, email: i.email, role: i.role, status: i.expiresAt <= new Date() ? 'expired' : 'pending', expiresAt: i.expiresAt.toISOString() })),
      runs: runs.items,
      aiByProvider: byProvider.map((p) => ({ providerId: p.providerId, costUsd: round2(num(p._sum.cost)), calls: p._count._all })),
      aiDaily: daily.map((d) => ({ day: d.day.toISOString().slice(0, 10), costUsd: round2(num(d.cost)) })),
      invoices: invoices.map((i) => ({ id: i.id, number: i.number, status: i.status, planId: i.planId, totalUsd: num(i.total), currency: i.currency as Currency, issuedAt: i.issuedAt.toISOString(), paidAt: iso(i.paidAt), refundedTotal: num(i.refundedTotal), creditApplied: num(i.creditApplied), staffNote: i.staffNote, failureReason: i.failureReason, providerRefundable: this.billingSvc.providerRefundable(i) })),
      creditNotes: invoices.flatMap((i) => i.creditNotes.map((c) => ({
        id: c.id, number: c.number, kind: c.kind as 'refund' | 'credit', currency: c.currency as Currency, invoiceId: i.id, invoiceNumber: i.number,
        subtotal: num(c.subtotal), taxTotal: num(c.taxTotal), taxLines: c.taxLines as unknown as TaxLine[], total: num(c.total), reason: c.reason, createdAt: c.createdAt.toISOString(),
        refundMethod: (c.refundMethod as 'provider' | 'manual' | null) ?? null, refundStatus: (c.refundStatus as 'requested' | 'pending' | 'processed' | 'failed' | null) ?? null,
        providerRefundId: c.providerRefundId, refundError: c.refundError, refundedAt: iso(c.refundedAt),
      }))).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      staffTags: w.staffTags,
      notes: await this.notes(id),
      alerts: alerts.map((a) => ({ id: a.id, kind: a.kind, severity: a.severity, title: a.title || a.message, lastAt: a.lastAt.toISOString(), resolvedAt: iso(a.resolvedAt) })),
      audit,
    };
  }

  private async usageCounts(id: string, periodStart: Date) {
    const r = await this.prisma.$queryRaw<{ videos: number; clients: number; accounts: number; seats: number }[]>`
      SELECT
        (SELECT count(DISTINCT video_id) FROM media_versions WHERE workspace_id = ${id}::uuid AND created_at >= ${periodStart})::int AS videos,
        (SELECT count(*) FROM clients WHERE workspace_id = ${id}::uuid AND archived_at IS NULL)::int AS clients,
        (SELECT count(*) FROM social_accounts WHERE workspace_id = ${id}::uuid AND status <> 'disconnected')::int AS accounts,
        (SELECT count(*) FROM workspace_members WHERE workspace_id = ${id}::uuid AND deactivated_at IS NULL)::int AS seats`;
    const c = r[0]!;
    return { videos: c.videos, clients: c.clients, socialAccounts: c.accounts, seats: c.seats };
  }

  // ───────────────────────── users ─────────────────────────

  async users(q: z.output<typeof PlatformUsersQuery>): Promise<PlatformPage<PlatformUserRow>> {
    const where: Prisma.UserWhereInput = {
      ...(q.q ? { OR: [{ email: { contains: q.q, mode: 'insensitive' } }, { name: { contains: q.q, mode: 'insensitive' } }] } : {}),
      ...(q.platformRole ? { platformRole: q.platformRole } : {}),
      ...(q.banned ? { deactivatedAt: q.banned === 'true' ? { not: null } : null } : {}),
    };
    const [total, users] = await Promise.all([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { _count: { select: { memberships: { where: { deactivatedAt: null } } } } } }),
    ]);
    return { items: users.map((u) => this.userRow(u, u._count.memberships)), total, page: q.page, pageSize: q.pageSize };
  }

  private userRow(u: { id: string; name: string; email: string; platformRole: string; deactivatedAt: Date | null; emailVerifiedAt: Date | null; totpEnabledAt: Date | null; createdAt: Date; lastLoginAt: Date | null }, workspaces: number): PlatformUserRow {
    return {
      id: u.id, name: u.name, email: u.email, platformRole: u.platformRole as PlatformUserRow['platformRole'], banned: !!u.deactivatedAt,
      emailVerified: !!u.emailVerifiedAt, totpEnabled: !!u.totpEnabledAt, createdAt: u.createdAt.toISOString(), lastLoginAt: iso(u.lastLoginAt), workspaces,
    };
  }

  async user(id: string): Promise<PlatformUserDetail> {
    const u = await this.prisma.user.findUnique({
      where: { id },
      include: {
        memberships: { include: { workspace: { select: { id: true, name: true, status: true } } }, orderBy: { createdAt: 'asc' } },
        sessions: { where: { expiresAt: { gt: new Date() } }, include: { workspace: { select: { name: true } } }, orderBy: { createdAt: 'desc' }, take: 20 },
      },
    });
    if (!u) throw Errors.notFound('User');
    const activity = await this.auditRows({ OR: [{ actorId: id }, { targetId: id }] }, 50);
    return {
      user: { ...this.userRow(u, u.memberships.filter((m) => !m.deactivatedAt).length), failedLoginCount: u.failedLoginCount, lockedUntil: iso(u.lockedUntil) },
      memberships: u.memberships.map((m) => ({
        workspaceId: m.workspaceId, workspaceName: m.workspace.name, workspaceStatus: m.workspace.status, role: m.role, deactivated: !!m.deactivatedAt,
        joinedAt: m.createdAt.toISOString(), lastActiveAt: iso(m.lastActiveAt),
      })),
      sessions: u.sessions.map((s) => ({ id: s.id, workspaceName: s.workspace?.name ?? null, createdAt: s.createdAt.toISOString(), expiresAt: s.expiresAt.toISOString(), ip: s.ip, userAgent: s.userAgent, support: !!s.impersonatorUserId })),
      activity,
    };
  }

  // ───────────────────────── runs ─────────────────────────

  async runs(q: z.output<typeof PlatformRunsQuery>) {
    const where: Prisma.WorkflowRunWhereInput = {
      ...(q.workspaceId ? { workspaceId: q.workspaceId } : {}),
      ...(q.status === 'failed' ? { status: 'failed' } : q.status === 'active' ? { status: { in: ['running', 'paused', 'waiting'] } } : q.status === 'stuck' ? { status: 'running', updatedAt: { lt: new Date(Date.now() - STUCK_MS) } } : {}),
    };
    return this.runList(where, (q.page - 1) * q.pageSize, q.pageSize, q.page);
  }

  private async runList(where: Prisma.WorkflowRunWhereInput, skip: number, take: number, page = 1): Promise<PlatformPage<PlatformRunView>> {
    const [total, rows] = await Promise.all([
      this.prisma.workflowRun.count({ where }),
      this.prisma.workflowRun.findMany({ where, orderBy: { updatedAt: 'desc' }, skip, take, include: { steps: { where: { status: 'failed' }, select: { errorMessage: true, node: true }, take: 1 } } }),
    ]);
    const [names, projects] = await Promise.all([
      this.names(rows.map((r) => r.workspaceId)),
      this.prisma.project.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.projectId))] } }, select: { id: true, title: true } }),
    ]);
    return {
      items: rows.map((r) => ({
        id: r.id, workspaceId: r.workspaceId, workspaceName: names.get(r.workspaceId) ?? '—', projectId: r.projectId, projectTitle: projects.find((p) => p.id === r.projectId)?.title ?? '—',
        status: r.status, templateKey: r.templateKey, gateReason: r.gateReason, costUsd: round2(num(r.costActual)), startedAt: r.startedAt.toISOString(),
        finishedAt: iso(r.finishedAt), updatedAt: r.updatedAt.toISOString(), error: r.steps[0] ? `${r.steps[0].node}: ${r.steps[0].errorMessage ?? 'failed'}` : null,
      })),
      total, page, pageSize: take,
    };
  }

  // ───────────────────────── usage & billing ─────────────────────────

  async usage(q: z.output<typeof PlatformUsageQuery>): Promise<{ from: string; to: string; totalUsd: number; rows: PlatformUsageRow[] }> {
    const to = q.to ? new Date(q.to) : new Date();
    const from = q.from ? new Date(q.from) : monthStart(to);
    const where = { at: { gte: from, lt: to } };
    let rows: PlatformUsageRow[];
    if (q.groupBy === 'day') {
      const r = await this.prisma.$queryRaw<{ day: Date; cost: Prisma.Decimal; calls: number }[]>`
        SELECT date_trunc('day', at AT TIME ZONE 'UTC') AS day, sum(cost) AS cost, count(*)::int AS calls FROM ai_usage WHERE at >= ${from} AND at < ${to} GROUP BY 1 ORDER BY 1`;
      rows = r.map((x) => ({ key: x.day.toISOString().slice(0, 10), label: x.day.toISOString().slice(0, 10), costUsd: round2(num(x.cost)), calls: x.calls }));
    } else if (q.groupBy === 'provider') {
      const r = await this.prisma.aiUsage.groupBy({ by: ['providerId'], where, _sum: { cost: true }, _count: { _all: true }, orderBy: { _sum: { cost: 'desc' } } });
      rows = r.map((x) => ({ key: x.providerId, label: x.providerId, costUsd: round2(num(x._sum.cost)), calls: x._count._all }));
    } else {
      const r = await this.prisma.aiUsage.groupBy({ by: ['workspaceId'], where, _sum: { cost: true }, _count: { _all: true }, orderBy: { _sum: { cost: 'desc' } }, take: 500 });
      const names = await this.names(r.map((x) => x.workspaceId));
      rows = r.map((x) => ({ key: x.workspaceId, label: names.get(x.workspaceId) ?? x.workspaceId, costUsd: round2(num(x._sum.cost)), calls: x._count._all }));
    }
    return { from: from.toISOString(), to: to.toISOString(), totalUsd: round2(rows.reduce((s, r) => s + r.costUsd, 0)), rows };
  }

  async billing(): Promise<PlatformBillingView> {
    const now = new Date();
    const [subs, invoices, open, coupons] = await Promise.all([
      this.prisma.subscription.findMany({ include: { workspace: { select: { name: true, status: true } } } }),
      this.prisma.invoice.findMany({ orderBy: { issuedAt: 'desc' }, take: 50, include: { workspace: { select: { name: true } } } }),
      this.prisma.invoice.groupBy({ by: ['workspaceId'], where: { status: { in: ['open', 'failed'] } }, _sum: { total: true } }),
      this.prisma.coupon.count({ where: { active: true } }),
    ]);
    const live = subs.filter((s) => s.workspace.status !== 'deleted');
    const byPlan = (Object.keys(PLANS) as PlanId[]).map((planId) => {
      const mine = live.filter((s) => s.planId === planId);
      const count = (st: string) => mine.filter((s) => s.status === st).length;
      return { planId, active: count('active'), trialing: count('trialing'), pastDue: count('past_due'), canceled: count('canceled'), ...(({ usd, inr }) => ({ mrrUsd: usd, mrrInr: inr }))(mrrOf(mine.filter((s) => s.status === 'active'))), yearly: mine.filter((s) => s.status === 'active' && s.interval === 'year').length };
    });
    const mrr = mrrOf(live.filter((s) => s.status === 'active'));
    return {
      mrrUsd: mrr.usd, arrUsd: round2(mrr.usd * 12), mrrInr: mrr.inr, arrInr: round2(mrr.inr * 12), byPlan,
      coupons: { active: coupons, inUse: live.filter((s) => s.couponId).length },
      pastDue: live.filter((s) => s.status === 'past_due').map((s) => ({ workspaceId: s.workspaceId, name: s.workspace.name, planId: s.planId as PlanId, since: s.updatedAt.toISOString(), openUsd: round2(num(open.find((o) => o.workspaceId === s.workspaceId)?._sum.total)), currency: s.currency as Currency })),
      trialsEnding: live
        .filter((s) => s.status === 'trialing' && s.trialEndsAt && s.trialEndsAt.getTime() < now.getTime() + 14 * DAY)
        .sort((a, b) => a.trialEndsAt!.getTime() - b.trialEndsAt!.getTime())
        .map((s) => ({ workspaceId: s.workspaceId, name: s.workspace.name, planId: s.planId as PlanId, trialEndsAt: s.trialEndsAt!.toISOString() })),
      invoices: invoices.map((i) => ({ id: i.id, number: i.number, workspaceId: i.workspaceId, workspaceName: i.workspace.name, status: i.status, planId: i.planId, totalUsd: num(i.total), currency: i.currency as Currency, issuedAt: i.issuedAt.toISOString() })),
    };
  }

  // ───────────────────────── staff notes ─────────────────────────

  async notes(workspaceId: string) {
    const rows = await this.prisma.workspaceNote.findMany({ where: { workspaceId }, orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }], take: 100 });
    const names = await this.prisma.user.findMany({ where: { id: { in: rows.map((r) => r.authorId).filter((x): x is string => !!x) } }, select: { id: true, name: true, email: true } });
    return rows.map((r) => {
      const a = names.find((u) => u.id === r.authorId);
      return { id: r.id, body: r.body, pinned: r.pinned, authorId: r.authorId, authorName: a ? a.name || a.email : null, createdAt: r.createdAt.toISOString() };
    });
  }

  // ───────────────────────── revenue and profit (Phase 3) ─────────────────────────

  /**
   * Revenue by month and currency. Cash basis: paid (or later refunded) invoices count in the month they were issued;
   * credit notes subtract in the month they were made. "New paying" = first paid invoice; "lapsed" = on Free or
   * canceled now, counted in the month their last paid period ended.
   */
  async revenue(months: number): Promise<PlatformRevenueView> {
    const start = monthStart(new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - (months - 1), 1)));
    const [inv, notes, firsts, lapsed, subs] = await Promise.all([
      this.prisma.$queryRaw<{ month: string; currency: string; total: Prisma.Decimal }[]>`
        SELECT to_char(issued_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month, currency, sum(total) AS total FROM invoices
        WHERE status IN ('paid', 'refunded') AND issued_at >= ${start} GROUP BY 1, 2`,
      this.prisma.$queryRaw<{ month: string; currency: string; kind: string; total: Prisma.Decimal }[]>`
        SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month, currency, kind, sum(total) AS total FROM credit_notes
        WHERE created_at >= ${start} GROUP BY 1, 2, 3`,
      this.prisma.$queryRaw<{ month: string; n: number }[]>`
        SELECT to_char(first AT TIME ZONE 'UTC', 'YYYY-MM') AS month, count(*)::int AS n FROM (
          SELECT workspace_id, min(issued_at) AS first FROM invoices WHERE status IN ('paid', 'refunded') AND total > 0 GROUP BY 1) f
        WHERE first >= ${start} GROUP BY 1`,
      this.prisma.$queryRaw<{ month: string; n: number }[]>`
        SELECT to_char(last_end AT TIME ZONE 'UTC', 'YYYY-MM') AS month, count(*)::int AS n FROM (
          SELECT i.workspace_id, max(i.period_end) AS last_end FROM invoices i JOIN subscriptions s ON s.workspace_id = i.workspace_id
          WHERE i.status IN ('paid', 'refunded') AND i.total > 0 AND (s.plan_id = 'free' OR s.status = 'canceled') GROUP BY 1) l
        WHERE last_end >= ${start} AND last_end <= now() GROUP BY 1`,
      this.prisma.subscription.findMany({ where: { status: 'active', workspace: { status: { not: 'deleted' } } }, select: { planId: true, price: true, customPrice: true, currency: true, interval: true } }),
    ]);
    const list = Array.from({ length: months }, (_, i) => new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + i, 1)).toISOString().slice(0, 7));
    const sum = (rows: { month: string; currency: string; total: Prisma.Decimal; kind?: string }[], m: string, c: string, kind?: string) =>
      round2(rows.filter((r) => r.month === m && r.currency === c && (!kind || r.kind === kind)).reduce((t, r) => t + num(r.total), 0));
    const money = (m: string, c: string) => {
      const invoiced = sum(inv, m, c);
      const refunded = sum(notes, m, c, 'refund');
      const credited = sum(notes, m, c, 'credit');
      return { invoiced, refunded, credited, net: round2(invoiced - refunded - credited) };
    };
    const mrr = mrrOf(subs);
    return {
      fx: this.catalog.tax.reportingInrPerUsd, mrr: { usd: mrr.usd, inr: mrr.inr },
      months: list.map((m) => ({ month: m, usd: money(m, 'USD'), inr: money(m, 'INR'), newPaying: firsts.find((f) => f.month === m)?.n ?? 0, lapsed: lapsed.find((l) => l.month === m)?.n ?? 0 })),
    };
  }

  /**
   * Profit per customer over the last `days`: paid invoices issued in the window minus credit notes made in it, against
   * AI cost (USD) in the window. INR revenue is converted with the reporting rate when one is set; otherwise profit is
   * only shown for USD customers. Sorted least profitable first.
   */
  async profit(days: number): Promise<PlatformProfitView> {
    const to = new Date();
    const from = new Date(to.getTime() - days * DAY);
    const fx = this.catalog.tax.reportingInrPerUsd;
    const [inv, notes, cost, videos] = await Promise.all([
      this.prisma.invoice.groupBy({ by: ['workspaceId', 'currency'], where: { status: { in: ['paid', 'refunded'] }, issuedAt: { gte: from, lt: to } }, _sum: { total: true } }),
      this.prisma.creditNote.groupBy({ by: ['workspaceId', 'currency'], where: { createdAt: { gte: from, lt: to } }, _sum: { total: true } }),
      this.prisma.aiUsage.groupBy({ by: ['workspaceId'], where: { at: { gte: from, lt: to } }, _sum: { cost: true } }),
      this.prisma.$queryRaw<{ workspace_id: string; n: number }[]>`
        SELECT workspace_id, count(DISTINCT video_id)::int AS n FROM media_versions WHERE created_at >= ${from} AND created_at < ${to} GROUP BY 1`,
    ]);
    const ids = [...new Set([...inv.map((r) => r.workspaceId), ...cost.map((r) => r.workspaceId)])];
    const ws = await this.prisma.workspace.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, subscription: { select: { planId: true, currency: true } } } });
    const toUsd = (amount: number, currency: string) => (currency === 'USD' ? amount : fx ? amount / fx : null);
    const rows = ws.map((w) => {
      const currency = (inv.find((r) => r.workspaceId === w.id)?.currency ?? w.subscription?.currency ?? 'USD') as Currency;
      const gross = inv.filter((r) => r.workspaceId === w.id && r.currency === currency).reduce((t, r) => t + num(r._sum.total), 0);
      const back = notes.filter((r) => r.workspaceId === w.id && r.currency === currency).reduce((t, r) => t + num(r._sum.total), 0);
      const revenue = round2(gross - back);
      const revenueUsd = toUsd(revenue, currency);
      const aiCostUsd = round2(num(cost.find((c) => c.workspaceId === w.id)?._sum.cost));
      const profitUsd = revenueUsd === null ? null : round2(revenueUsd - aiCostUsd);
      return {
        workspaceId: w.id, name: w.name, planId: (w.subscription?.planId as PlanId | undefined) ?? null, currency, revenue,
        revenueUsd: revenueUsd === null ? null : round2(revenueUsd), aiCostUsd, profitUsd,
        marginPct: profitUsd === null || !revenueUsd ? null : Math.round((profitUsd / revenueUsd) * 1000) / 10,
        videos: videos.find((v) => v.workspace_id === w.id)?.n ?? 0,
      };
    }).sort((a, b) => (a.profitUsd ?? Infinity) - (b.profitUsd ?? Infinity));
    const revenueUsd = round2(rows.filter((r) => r.currency === 'USD').reduce((t, r) => t + r.revenue, 0));
    const revenueInr = round2(rows.filter((r) => r.currency === 'INR').reduce((t, r) => t + r.revenue, 0));
    const aiCostUsd = round2(rows.reduce((t, r) => t + r.aiCostUsd, 0));
    const allUsd = revenueUsd + (revenueInr ? (fx ? revenueInr / fx : NaN) : 0);
    return { days, from: from.toISOString(), to: to.toISOString(), fx, rows, totals: { revenueUsd, revenueInr, aiCostUsd, profitUsd: Number.isNaN(allUsd) ? null : round2(allUsd - aiCostUsd) } };
  }

  // ───────────────────────── audit, system alerts ─────────────────────────

  private auditWhere(q: Partial<z.output<typeof PlatformAuditQuery>>): Prisma.AuditLogWhereInput {
    return {
      ...(q.workspaceId ? { workspaceId: q.workspaceId } : {}),
      ...(q.scope === 'platform' ? { actorKind: 'platform' } : q.scope === 'system' ? { workspaceId: null } : {}),
      ...(q.actorKind ? { actorKind: q.actorKind } : {}),
      ...(q.action ? { action: { contains: q.action } } : {}),
      ...(q.from || q.to ? { at: { gte: q.from ? new Date(q.from) : undefined, lte: q.to ? new Date(q.to) : undefined } } : {}),
    };
  }

  private async auditRows(where: Prisma.AuditLogWhereInput, take: number, cursor?: string): Promise<PlatformAuditEntry[]> {
    const rows = await this.prisma.auditLog.findMany({ where: { ...where, ...(cursor ? { id: { lt: cursor } } : {}) }, orderBy: { id: 'desc' }, take });
    const userIds = rows.map((r) => r.actorId).filter((x): x is string => !!x && /^[0-9a-f-]{36}$/.test(x));
    const [users, names] = await Promise.all([
      this.prisma.user.findMany({ where: { id: { in: [...new Set(userIds)] } }, select: { id: true, name: true } }),
      this.names(rows.map((r) => r.workspaceId).filter((x): x is string => !!x)),
    ]);
    return rows.map((r) => ({
      id: r.id, at: r.at.toISOString(), workspaceId: r.workspaceId, workspaceName: r.workspaceId ? names.get(r.workspaceId) ?? null : null,
      actorKind: r.actorKind, actorId: r.actorId, actorName: users.find((u) => u.id === r.actorId)?.name ?? (r.actorKind === 'system' ? 'System' : r.actorKind === 'client' ? 'Client' : null),
      action: r.action, targetType: r.targetType, targetId: r.targetId, ip: r.ip, before: r.before, after: r.after,
    }));
  }

  async audit(q: z.output<typeof PlatformAuditQuery>) {
    const items = await this.auditRows(this.auditWhere(q), q.limit + 1, q.cursor);
    return { items: items.slice(0, q.limit), nextCursor: items.length > q.limit ? items[q.limit - 1]!.id : null };
  }

  async auditCsv(q: z.output<typeof PlatformAuditQuery>) {
    const rows = await this.auditRows(this.auditWhere(q), 10_000);
    const cell = (v: unknown) => {
      const s = v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v);
      return /[",\n]/.test(s) || /^[=+\-@\t\r]/.test(s) ? `"${s.replace(/"/g, '""').replace(/^([=+\-@\t\r])/, "'$1")}"` : s;
    };
    const head = 'at,workspace,actor_kind,actor,action,target_type,target_id,ip,before,after';
    return [head, ...rows.map((r) => [r.at, r.workspaceName ?? r.workspaceId, r.actorKind, r.actorName ?? r.actorId, r.action, r.targetType, r.targetId, r.ip, r.before, r.after].map(cell).join(','))].join('\n') + '\n';
  }

  async systemAlerts() {
    const rows = await this.prisma.alert.findMany({ where: { workspaceId: null }, orderBy: [{ resolvedAt: { sort: 'desc', nulls: 'first' } }, { lastAt: 'desc' }], take: 100 });
    return { items: rows.map((a) => ({ id: a.id, kind: a.kind, severity: a.severity, title: a.title || a.message, message: a.message, count: a.count, firstAt: a.at.toISOString(), lastAt: a.lastAt.toISOString(), resolvedAt: iso(a.resolvedAt), link: a.link })) };
  }
}
