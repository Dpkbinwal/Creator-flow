import { Injectable } from '@nestjs/common';
import {
  LimitOverrides, MAX_VIDEOS_PER_CLIENT_PER_DAY, PAST_DUE_GRACE_DAYS, PLANS, SELF_SERVE_PLANS, TRIAL_PLAN,
  type EffectiveLimits, type LimitResource, type LimitsView, type PlanDef, type PlanId, type PlanLimitDetails,
} from '@cf/shared';
import type { Prisma } from '@prisma/client';
import { Errors } from '../../../platform/errors';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';

const DAY = 86_400_000;
const KEY: Record<LimitResource, 'videos' | 'clients' | 'socialAccounts' | 'seats'> = { video: 'videos', client: 'clients', social_account: 'socialAccounts', seat: 'seats' };
/** Prisma client or an open transaction: limit checks run inside the transaction that creates the resource. */
type Db = PrismaService | Prisma.TransactionClient;
/** Run states that use up a video right now (a run that failed or stopped before any render does not). */
const ACTIVE_RUN = ['running', 'paused', 'waiting'];
const NOUN: Record<LimitResource, string> = { video: 'videos this period', client: 'clients', social_account: 'connected social accounts', seat: 'team seats' };

export interface AssertOptions {
  /** video: a video already rendered this period does not use up another one (re-renders, edits). */
  videoId?: string;
  /** Kept for callers that only know the project: its newest video. */
  projectId?: string;
  /** seat: re-inviting this email replaces its pending invite, so it is not an extra seat. */
  email?: string;
}

/**
 * Plan enforcement, soft block (SaaS plan, Phase C; ADR-010). `assert()` is called before NEW work is created: a run,
 * a client, a social account connection, an invite. At 100% of the plan's limit it throws 402 PLAN_LIMIT with
 * { resource, used, limit, plan, upgradeTo }, which the web app turns into the upgrade dialog. Work that is already
 * queued or running is never touched. Limits come from PLANS merged with Workspace.limitOverrides (super admin).
 * A subscription that has been past due for more than PAST_DUE_GRACE_DAYS also refuses new runs.
 * Depends on Prisma only, so the modules that call it (orchestration, workspace, publishing, auth) import no cycles.
 */
@Injectable()
export class EntitlementsService {
  constructor(private readonly prisma: PrismaService) {}

  /** The workspace's plan and period (a workspace that never opened Billing is on its trial plan). */
  private async state(workspaceId: string, db: Db = this.prisma) {
    const [sub, ws] = await Promise.all([
      db.subscription.findUnique({ where: { workspaceId } }),
      db.workspace.findUnique({ where: { id: workspaceId }, select: { createdAt: true, limitOverrides: true } }),
    ]);
    if (!ws) throw Errors.notFound('Workspace');
    const planId = (sub?.planId ?? TRIAL_PLAN) as PlanId;
    const periodStart = sub?.periodStart ?? ws.createdAt;
    const periodEnd = sub?.periodEnd ?? new Date(ws.createdAt.getTime() + 14 * DAY);
    let overrides: LimitOverrides = {};
    if (ws.limitOverrides) {
      const p = LimitOverrides.safeParse(ws.limitOverrides);
      if (p.success) overrides = p.data;
      else logger.warn({ workspaceId, issues: p.error.issues }, 'ignoring invalid limitOverrides');
    }
    return { sub, planId, periodStart, periodEnd, overrides };
  }

  /** docs/34: the workspace's plan and billing period (credits are granted per period). */
  async plan(workspaceId: string, db: Db = this.prisma): Promise<{ planId: PlanId; periodStart: Date; periodEnd: Date }> {
    const s = await this.state(workspaceId, db);
    return { planId: s.planId, periodStart: s.periodStart, periodEnd: s.periodEnd };
  }

  private merge(plan: PlanDef, o: LimitOverrides): EffectiveLimits {
    const pick = <K extends 'videos' | 'clients' | 'socialAccounts' | 'seats'>(k: K) => (k in o ? (o[k] ?? null) : plan[k]);
    return {
      planId: plan.id, videos: pick('videos'), clients: pick('clients'), socialAccounts: pick('socialAccounts'), seats: pick('seats'),
      maxConcurrentRuns: o.maxConcurrentRuns ?? plan.maxConcurrentRuns,
      videosPerClientPerDay: Math.min(MAX_VIDEOS_PER_CLIENT_PER_DAY, o.videosPerClientPerDay ?? plan.videosPerClientPerDay),
      overridden: Object.keys(o) as (keyof LimitOverrides)[],
    };
  }

  /** Effective limits for a workspace (plan + overrides); null = unlimited. */
  async limits(workspaceId: string): Promise<EffectiveLimits> {
    const s = await this.state(workspaceId);
    return this.merge(PLANS[s.planId], s.overrides);
  }

  /** Current use of one resource, counted the same way Billing shows it. */
  async usage(workspaceId: string, resource: LimitResource, opts: AssertOptions = {}, period?: { start: Date; end: Date }, db: Db = this.prisma): Promise<number> {
    const ws = workspaceId;
    switch (resource) {
      case 'video': {
        let start: Date;
        let end: Date;
        if (period) ({ start, end } = period);
        else { const s = await this.state(ws, db); start = s.periodStart; end = s.periodEnd; }
        // docs/29 B6: a video counts from the moment a run for it is active, not only once it has rendered; otherwise
        // any number of runs started before the first render all pass the limit.
        const r = await db.$queryRaw<{ n: number }[]>`
          SELECT count(DISTINCT video_id)::int AS n FROM (
            SELECT video_id FROM media_versions WHERE workspace_id = ${ws}::uuid AND created_at >= ${start} AND created_at < ${end}
            UNION
            SELECT video_id FROM workflow_runs WHERE workspace_id = ${ws}::uuid AND created_at >= ${start} AND created_at < ${end}
              AND status::text = ANY(${ACTIVE_RUN})
          ) v`;
        return r[0]?.n ?? 0;
      }
      case 'client':
        return db.client.count({ where: { workspaceId: ws, archivedAt: null } });
      case 'social_account':
        return db.socialAccount.count({ where: { workspaceId: ws, status: { not: 'disconnected' } } });
      case 'seat': {
        const [members, invites] = await Promise.all([
          db.workspaceMember.count({ where: { workspaceId: ws, deactivatedAt: null } }),
          db.invite.count({ where: { workspaceId: ws, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() }, ...(opts.email ? { NOT: { email: opts.email.toLowerCase() } } : {}) } }),
        ]);
        return members + invites;
      }
    }
  }

  /** The cheapest self-serve plan whose limit for this resource is higher than `limit`. */
  private upgradeTo(resource: LimitResource, limit: number, current: PlanId): string | null {
    const k = KEY[resource];
    const cur = PLANS[current].priceUsd ?? 0;
    for (const id of SELF_SERVE_PLANS) {
      const p = PLANS[id];
      const l = p[k];
      if (!p.hidden && (p.priceUsd ?? 0) > cur && (l === null || l > limit)) return p.name;
    }
    return PLANS.enterprise.name;
  }

  /**
   * Throws 402 PLAN_LIMIT if creating one more `resource` would go over the plan (or, for runs, if the subscription has
   * been past due for more than the grace period). Call it before the work is created; never for work in flight.
   */
  async assert(workspaceId: string, resource: LimitResource, opts: AssertOptions = {}, tx?: Prisma.TransactionClient): Promise<void> {
    // docs/29 B6: called inside the creating transaction, checks are serialised per workspace + resource. The lock is
    // held until commit, so the next request's count already includes this one (check-then-insert can't be raced).
    const db: Db = tx ?? this.prisma;
    if (tx) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`cf:limit:${workspaceId}:${resource}`}))`;
    const s = await this.state(workspaceId, db);
    const lim = this.merge(PLANS[s.planId], s.overrides);

    if (resource === 'video' && s.sub?.status === 'past_due') {
      const oldest = await db.invoice.findFirst({ where: { workspaceId, status: { in: ['open', 'failed'] } }, orderBy: { issuedAt: 'asc' }, select: { issuedAt: true } });
      const since = oldest?.issuedAt ?? s.sub.updatedAt;
      const days = Math.floor((Date.now() - since.getTime()) / DAY);
      if (days >= PAST_DUE_GRACE_DAYS) {
        const details: PlanLimitDetails = { resource: 'past_due', used: days, limit: PAST_DUE_GRACE_DAYS, plan: s.planId, upgradeTo: null };
        throw Errors.planLimit(details, `Payment has been overdue for ${days} days. Update the card in Billing to start new videos; nothing already running is affected.`);
      }
    }

    const limit = lim[KEY[resource]];
    if (limit === null) return;
    // docs/23 / ADR-013: charged per video — one video counts once a period however often it is re-rendered.
    const videoId = opts.videoId ?? (opts.projectId ? (await db.video.findFirst({ where: { projectId: opts.projectId }, orderBy: { seq: 'desc' }, select: { id: true } }))?.id : undefined);
    if (resource === 'video' && videoId) {
      const again = await db.mediaVersion.findFirst({ where: { workspaceId, videoId, createdAt: { gte: s.periodStart, lt: s.periodEnd } }, select: { id: true } });
      if (again) return; // this video is already counted this period
    }
    const used = await this.usage(workspaceId, resource, opts, { start: s.periodStart, end: s.periodEnd }, db);
    if (used < limit) return;
    const upgradeTo = this.upgradeTo(resource, limit, s.planId);
    const details: PlanLimitDetails = { resource, used, limit, plan: s.planId, upgradeTo };
    throw Errors.planLimit(details, `Your ${PLANS[s.planId].name} plan includes ${limit} ${NOUN[resource]}, and all are in use. ${upgradeTo ? `Upgrade to ${upgradeTo} to add more.` : 'Contact us to raise the limit.'}`);
  }

  // ───────────────────────── fairness ─────────────────────────

  private readonly capCache = new Map<string, { at: number; cap: number }>();
  /** Runs of this workspace that may execute at once (cached 30 s: it is read before every step). */
  async maxConcurrentRuns(workspaceId: string): Promise<number> {
    const hit = this.capCache.get(workspaceId);
    if (hit && Date.now() - hit.at < 30_000) return hit.cap;
    const cap = await this.limits(workspaceId).then((l) => l.maxConcurrentRuns).catch(() => PLANS[TRIAL_PLAN].maxConcurrentRuns);
    this.capCache.set(workspaceId, { at: Date.now(), cap });
    return cap;
  }

  /** Runs of this workspace executing a step right now (what the fairness cap counts). */
  async runningRuns(workspaceId: string): Promise<number> {
    const r = await this.prisma.$queryRaw<{ n: number }[]>`
      SELECT count(DISTINCT run_id)::int AS n FROM workflow_steps WHERE workspace_id = ${workspaceId}::uuid AND status = 'running'`;
    return r[0]?.n ?? 0;
  }

  /** Effective limits and current use of every limited resource (Billing page, admin panel). */
  async snapshot(workspaceId: string): Promise<LimitsView> {
    const s = await this.state(workspaceId);
    const period = { start: s.periodStart, end: s.periodEnd };
    const [video, client, socialAccount, seat, runningRuns] = await Promise.all([
      this.usage(workspaceId, 'video', {}, period), this.usage(workspaceId, 'client'), this.usage(workspaceId, 'social_account'),
      this.usage(workspaceId, 'seat'), this.runningRuns(workspaceId),
    ]);
    return {
      limits: this.merge(PLANS[s.planId], s.overrides),
      usage: { video, client, social_account: socialAccount, seat },
      runningRuns, periodEnd: s.periodEnd.toISOString(),
    };
  }
}
