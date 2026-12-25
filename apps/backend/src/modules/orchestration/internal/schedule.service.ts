import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Prisma, type PostingSchedule, type Project, type Video } from '@prisma/client';
import {
  expandSlots, localDate, MAX_VIDEOS_PER_CLIENT_PER_DAY, PostingScheduleBody, slotsPerWeekday, WEEKDAYS, zonedTimeToUtc,
  OPPORTUNITY_REUSE_DAYS, type LateDecision, type NodeId, type PostingScheduleView, type ScheduleCapacity, type SchedulePreview, type ScheduleSlot, type ScheduleView,
  type TopicSource,
} from '@cf/shared';
import { config, runsWorker } from '../../../platform/config';
import { PeriodicJobs } from '../../../platform/scheduler';
import { AppError, Errors } from '../../../platform/errors';
import { logger } from '../../../platform/logger';
import { PrismaService, RedisService } from '../../../platform/platform.module';
import { videoTitle } from '../../../platform/videos';
import { ApprovalService, BatchReviewService } from '../../approval/public';
import { AuditService } from '../../audit/public';
import { AlertsService } from '../../ops/public';
import type { AuthContext } from '../../auth/public';
import { EntitlementsService } from '../../billing/public/entitlements';
import { IntelService } from '../../intel/public';
import { RunsService } from './runs.service';

const DAY = 86_400_000;
const PLATFORM_NAME: Record<string, string> = { youtube: 'YouTube', instagram: 'Instagram', facebook: 'Facebook', threads: 'Threads' };
/** The pipeline a scheduled video runs: no niche gate (decided once for the project); research only without a topic. */
const STEPS_WITH_TOPIC: NodeId[] = ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc', 'approval', 'publish'];
const STEPS_FROM_IDEAS: NodeId[] = ['research', ...STEPS_WITH_TOPIC];
/** Statuses that still owe their slot something; past the slot they become late (or skipped). */
const OPEN: Video['status'][] = ['planned', 'producing', 'in_review'];
const DONE_FOR_CAP: Video['status'][] = ['cancelled', 'skipped'];

const parseSlots = (s: PostingSchedule) => (Array.isArray(s.slots) ? (s.slots as ScheduleSlot[]) : []);
const ymd = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Posting schedules and the planner (docs/23 §4.1, ADR-013). Every SCHEDULE_TICK_MS one worker (Redis lock):
 *  1. plan   — for each enabled schedule, every slot within its lead time gets a video (topic from the topic queue,
 *              else an unused idea of the project, else research) and a run; the per-client daily cap and the plan's
 *              monthly allowance are checked first. One video per slot (unique [project_id, slot_at]) keeps it idempotent.
 *  2. approve — the schedule's auto-approve toggle approves videos whose quality check passed.
 *  3. late   — a video not approved by its slot becomes `late` (the client or team choose post late / skip); with no
 *              answer it is skipped after late_max_hours, or at once when the schedule's late default is "skip".
 */
@Injectable()
export class ScheduleService implements OnApplicationBootstrap, OnModuleDestroy {
  @Inject(PeriodicJobs) private readonly periodic!: PeriodicJobs;
  private timer?: NodeJS.Timeout;
  private ticking = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly runs: RunsService,
    private readonly entitlements: EntitlementsService,
    private readonly approvals: ApprovalService,
    private readonly audit: AuditService,
    private readonly batch: BatchReviewService,
    private readonly alerts: AlertsService,
    private readonly intel: IntelService,
  ) {}

  onApplicationBootstrap() {
    // The client answers a late video from the project review link (docs/23 P5): same path as the team's answer.
    this.batch.onLateDecision((e) => this.lateDecision(null, e.videoId, e.decision, { workspaceId: e.workspaceId, name: `${e.by} (client)`, userId: null }));
    this.periodic.every('schedule.tick', config.SCHEDULE_TICK_MS, () => this.tick());
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  // ───────────────────────── API ─────────────────────────

  private async project(a: AuthContext, projectId: string) {
    const p = await this.prisma.project.findFirst({ where: { id: projectId, workspaceId: a.workspaceId }, include: { client: true } });
    if (!p) throw Errors.notFound('Project');
    return p;
  }

  private view(s: PostingSchedule): PostingScheduleView {
    return {
      id: s.id, projectId: s.projectId, version: s.version, enabled: s.enabled, timezone: s.timezone, slots: parseSlots(s), accountIds: s.accountIds,
      startDate: ymd(s.startDate), endDate: s.endDate ? ymd(s.endDate) : null, leadHours: s.leadHours, topicQueue: (s.topicQueue as string[]) ?? [],
      topicSource: s.topicSource as TopicSource,
      approvalMode: s.approvalMode as PostingScheduleView['approvalMode'], autoApprove: s.autoApprove, lateDefault: s.lateDefault as PostingScheduleView['lateDefault'],
      lateMaxHours: s.lateMaxHours, dailyBudgetCap: s.dailyBudgetCap === null ? null : Number(s.dailyBudgetCap), pausedReason: s.pausedReason,
      lastPlannedAt: s.lastPlannedAt?.toISOString() ?? null, updatedAt: s.updatedAt.toISOString(),
    };
  }

  private defaults(p: Project & { client: { timezone: string } }): PostingScheduleBody {
    return PostingScheduleBody.parse({ timezone: p.client.timezone, startDate: localDate(p.client.timezone, new Date()), slots: [] });
  }

  /** What the schedule needs against what the plan, the client's other schedules and the connected accounts allow. */
  async capacity(p: Project & { client: { id: string; name: string } }, body: Pick<PostingScheduleBody, 'slots' | 'accountIds' | 'enabled'>): Promise<ScheduleCapacity> {
    const lim = await this.entitlements.limits(p.workspaceId);
    const others = await this.prisma.postingSchedule.findMany({ where: { enabled: true, projectId: { not: p.id }, project: { clientId: p.clientId, status: { not: 'archived' } } } });
    const mine = slotsPerWeekday(body.slots);
    const all = others.reduce((acc, o) => slotsPerWeekday(parseSlots(o)).map((n, d) => n + acc[d]), mine);
    const busiest = Math.max(...all);
    const busiestDay = all.indexOf(busiest);
    const used = await this.entitlements.usage(p.workspaceId, 'video');
    const perMonth = Math.round((mine.reduce((x, y) => x + y, 0) * 30) / 7);
    const accounts = await this.prisma.socialAccount.groupBy({ by: ['platform'], where: { clientId: p.clientId, status: { not: 'disconnected' } }, _count: { _all: true } });
    const connected = new Map(accounts.map((x) => [x.platform as string, x._count._all]));
    const wanted = [...new Set(body.slots.flatMap((s) => s.platforms))];
    const chosen = body.accountIds.length ? await this.prisma.socialAccount.findMany({ where: { id: { in: body.accountIds } }, select: { id: true, platform: true, clientId: true, status: true } }) : [];

    const blockers: string[] = [];
    const warnings: string[] = [];
    if (!body.slots.length) blockers.push('Add at least one posting time.');
    if (busiest > lim.videosPerClientPerDay) {
      blockers.push(`${p.client.name} can post ${lim.videosPerClientPerDay} video${lim.videosPerClientPerDay === 1 ? '' : 's'} a day on your plan; with this schedule ${WEEKDAYS[busiestDay]} has ${busiest}.${lim.videosPerClientPerDay < MAX_VIDEOS_PER_CLIENT_PER_DAY ? ' A higher plan allows more (up to 6).' : ''}`);
    }
    for (const pf of wanted) if (!connected.get(pf)) blockers.push(`Connect a ${PLATFORM_NAME[pf] ?? pf} account for ${p.client.name} first (Social Accounts).`);
    if (chosen.some((x) => x.clientId !== p.clientId)) blockers.push('Some chosen accounts belong to another client.');
    if (body.accountIds.length && chosen.length !== body.accountIds.length) blockers.push('Some chosen accounts no longer exist.');
    for (const pf of wanted) if (body.accountIds.length && !chosen.some((x) => x.platform === pf)) blockers.push(`Choose a ${PLATFORM_NAME[pf] ?? pf} account, or post to all of the client's accounts.`);
    if (p.status === 'archived') blockers.push('This project is archived.');
    if (lim.videos !== null && perMonth > Math.max(0, lim.videos - used)) {
      warnings.push(`This schedule makes about ${perMonth} videos a month; your plan has ${Math.max(0, lim.videos - used)} of ${lim.videos} left this period. Videos above the allowance are charged as overage, or the schedule pauses on plans without overage.`);
    }
    const ytPerDay = Math.max(0, ...[0, 1, 2, 3, 4, 5, 6].map((d) => body.slots.filter((s) => s.days.includes(d) && s.platforms.includes('youtube')).length));
    if (ytPerDay > config.YOUTUBE_DAILY_UPLOADS) warnings.push(`YouTube accepts about ${config.YOUTUBE_DAILY_UPLOADS} uploads a day for the whole app; extra YouTube posts wait for the next day.`);
    return {
      perClientPerDay: lim.videosPerClientPerDay, clientBusiestDay: busiest, monthly: { used, limit: lim.videos }, perMonth,
      accounts: [...connected.entries()].map(([platform, n]) => ({ platform, connected: n })), blockers, warnings,
    };
  }

  async get(a: AuthContext, projectId: string): Promise<ScheduleView> {
    const p = await this.project(a, projectId);
    const s = await this.prisma.postingSchedule.findUnique({ where: { projectId } });
    const defaults = this.defaults(p);
    const body = s ? { slots: parseSlots(s), accountIds: s.accountIds, enabled: s.enabled } : defaults;
    return { schedule: s ? this.view(s) : null, defaults, capacity: await this.capacity(p, body) };
  }

  async save(a: AuthContext, projectId: string, input: PostingScheduleBody, ifVersion: number | null): Promise<ScheduleView> {
    const p = await this.project(a, projectId);
    const cap = await this.capacity(p, input);
    if (input.enabled && cap.blockers.length) throw new AppError(409, 'CONFLICT', cap.blockers[0]!, { blockers: cap.blockers });
    const data = {
      enabled: input.enabled, timezone: input.timezone, slots: input.slots as unknown as Prisma.InputJsonValue, accountIds: input.accountIds,
      startDate: new Date(`${input.startDate}T00:00:00Z`), endDate: input.endDate ? new Date(`${input.endDate}T00:00:00Z`) : null,
      leadHours: input.leadHours, topicQueue: input.topicQueue as Prisma.InputJsonValue, topicSource: input.topicSource, approvalMode: input.approvalMode, autoApprove: input.autoApprove,
      lateDefault: input.lateDefault, lateMaxHours: input.lateMaxHours, dailyBudgetCap: input.dailyBudgetCap, createdBy: a.userId,
      ...(input.enabled ? { pausedReason: null, failuresInRow: 0 } : {}),
    };
    const existing = await this.prisma.postingSchedule.findUnique({ where: { projectId } });
    let saved: PostingSchedule;
    if (existing) {
      if (ifVersion !== null && ifVersion !== existing.version) throw Errors.precondition('Someone else changed this schedule. Reload to see it.');
      const r = await this.prisma.postingSchedule.updateMany({ where: { id: existing.id, version: existing.version }, data: { ...data, version: { increment: 1 } } });
      if (!r.count) throw Errors.precondition('Someone else changed this schedule. Reload to see it.');
      saved = await this.prisma.postingSchedule.findUniqueOrThrow({ where: { id: existing.id } });
    } else {
      saved = await this.prisma.postingSchedule.create({ data: { ...data, workspaceId: a.workspaceId, projectId } });
    }
    if (input.enabled && existing && !existing.enabled) await this.alerts.resolveKey(`schedule_paused:${existing.id}`).catch(() => {});
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: existing ? 'schedule.update' : 'schedule.create', targetType: 'project', targetId: projectId, after: { enabled: input.enabled, slots: input.slots.length, autoApprove: input.autoApprove, approvalMode: input.approvalMode, topicSource: input.topicSource }, ip: a.ip });
    return { schedule: this.view(saved), defaults: this.defaults(p), capacity: cap };
  }

  async setEnabled(a: AuthContext, projectId: string, enabled: boolean): Promise<ScheduleView> {
    const p = await this.project(a, projectId);
    const s = await this.prisma.postingSchedule.findUnique({ where: { projectId } });
    if (!s) throw Errors.notFound('Posting schedule');
    if (enabled) {
      const cap = await this.capacity(p, { slots: parseSlots(s), accountIds: s.accountIds, enabled: true });
      if (cap.blockers.length) throw new AppError(409, 'CONFLICT', cap.blockers[0]!, { blockers: cap.blockers });
    }
    const saved = await this.prisma.postingSchedule.update({ where: { id: s.id }, data: { enabled, ...(enabled ? { pausedReason: null, failuresInRow: 0, createdBy: a.userId } : {}), version: { increment: 1 } } });
    if (enabled) await this.alerts.resolveKey(`schedule_paused:${s.id}`).catch(() => {});
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: enabled ? 'schedule.resume' : 'schedule.pause', targetType: 'project', targetId: projectId, ip: a.ip });
    return { schedule: this.view(saved), defaults: this.defaults(p), capacity: await this.capacity(p, { slots: parseSlots(saved), accountIds: saved.accountIds, enabled }) };
  }

  /** The slots of the next `days` days, the videos already planned for them, and what would stop the planner. */
  async preview(a: AuthContext, projectId: string, days: number, now = new Date()): Promise<SchedulePreview> {
    const p = await this.project(a, projectId);
    const s = await this.prisma.postingSchedule.findUnique({ where: { projectId } });
    const body = s ? { timezone: s.timezone, slots: parseSlots(s), startDate: ymd(s.startDate), endDate: s.endDate ? ymd(s.endDate) : null, accountIds: s.accountIds, enabled: s.enabled } : { ...this.defaults(p) };
    const to = new Date(now.getTime() + days * DAY);
    const slots = expandSlots(body, now, to);
    const videos = slots.length ? await this.prisma.video.findMany({ where: { projectId, slotAt: { in: slots.map((x) => x.at) } } }) : [];
    const lim = await this.entitlements.limits(p.workspaceId);
    const budget = s ? await this.budgetToday(s, now) : { over: false, spent: 0, cap: null as number | null };
    const dayCount = new Map<string, number>();
    const out = [];
    for (const x of slots) {
      const v = videos.find((y) => y.slotAt?.getTime() === x.at.getTime());
      const key = localDate(p.client.timezone, x.at);
      const before = dayCount.get(key) ?? (await this.clientDayCount(p.clientId, p.client.timezone, x.at));
      const blocked = !v && before >= lim.videosPerClientPerDay ? `${p.client.name}'s ${lim.videosPerClientPerDay} videos for ${key} are already planned.`
        // Over today's budget the planner starts nothing, so every unplanned slot waits (tomorrow's ones until the budget resets).
        : !v && budget.over ? `Today's AI budget is used ($${budget.spent.toFixed(2)} of $${(budget.cap ?? 0).toFixed(2)}); new videos start tomorrow.` : null;
      if (!v && !blocked) dayCount.set(key, before + 1); else dayCount.set(key, before);
      out.push({ at: x.at.toISOString(), date: x.date, time: x.time, platforms: x.platforms, video: v ? { id: v.id, seq: v.seq, status: v.status, title: videoTitle(p, v) } : null, blockedBy: blocked });
    }
    return { timezone: body.timezone, from: now.toISOString(), to: to.toISOString(), slots: out, capacity: await this.capacity(p, body) };
  }

  /** Videos of a client posting on the local day of `at` (client timezone); cancelled / skipped ones do not count. */
  private async clientDayCount(clientId: string, tz: string, at: Date) {
    const [y, m, d] = localDate(tz, at).split('-').map(Number) as [number, number, number];
    const start = zonedTimeToUtc(tz, y, m, d, 0, 0);
    const next = new Date(Date.UTC(y, m - 1, d + 1));
    const end = zonedTimeToUtc(tz, next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 0, 0);
    return this.prisma.video.count({ where: { clientId, slotAt: { gte: start, lt: end }, status: { notIn: DONE_FOR_CAP } } });
  }

  /** AI spend today (schedule timezone) on this schedule's videos, and whether it reached the daily cap (docs/23 P6). */
  async budgetToday(s: Pick<PostingSchedule, 'projectId' | 'timezone' | 'dailyBudgetCap'>, now = new Date()) {
    if (s.dailyBudgetCap === null) return { spent: 0, cap: null as number | null, over: false };
    const [y, m, d] = localDate(s.timezone, now).split('-').map(Number) as [number, number, number];
    const since = zonedTimeToUtc(s.timezone, y, m, d, 0, 0);
    const r = await this.prisma.$queryRaw<{ spent: number }[]>(Prisma.sql`
      SELECT COALESCE(sum(u.cost), 0)::float AS spent FROM ai_usage u JOIN workflow_runs r ON r.id = u.run_id JOIN videos v ON v.id = r.video_id
      WHERE v.project_id = ${s.projectId}::uuid AND v.origin = 'schedule' AND u.at >= ${since}`);
    const cap = Number(s.dailyBudgetCap);
    const spent = r[0]?.spent ?? 0;
    return { spent, cap, over: spent >= cap };
  }

  /** The client (portal) or the team answers a late video: post it as soon as it is approved, or skip it. */
  async lateDecision(a: AuthContext | null, videoId: string, decision: LateDecision, by: { workspaceId: string; name: string; userId: string | null }) {
    const v = await this.prisma.video.findFirst({ where: { id: videoId, workspaceId: by.workspaceId } });
    if (!v) throw Errors.notFound('Video');
    if (v.status !== 'late') throw new AppError(409, 'INVALID_TRANSITION', v.slotAt && v.slotAt > new Date() ? 'This video has not missed its slot.' : `This video is ${v.status}; there is nothing to decide.`);
    await this.prisma.video.update({ where: { id: v.id }, data: { lateDecision: decision, lateDecidedBy: by.userId ?? 'client', lateDecidedAt: new Date(), version: { increment: 1 } } });
    await this.audit.record({ workspaceId: v.workspaceId, actorKind: a ? 'user' : 'client', actorId: by.userId, action: `video.late_${decision}`, targetType: 'project', targetId: v.projectId, after: { videoId, seq: v.seq, by: by.name }, ip: a?.ip ?? null });
    await this.alerts.resolveKey(`video_late:${v.id}`).catch(() => {});
    if (decision === 'skip') await this.skip(v, `Skipped by ${by.name} after it missed its slot.`, false);
    return this.prisma.video.findUniqueOrThrow({ where: { id: videoId } });
  }

  /**
   * Withdraw a video from client review and drop it in one step: stop its active runs, close its open approvals
   * (the client's review links stop working), cancel its unpublished posts, and mark it cancelled. Everything it made
   * stays in the project. Refused once any post has started going out.
   */
  async withdraw(a: AuthContext, videoId: string, by: string) {
    const v = await this.prisma.video.findFirst({ where: { id: videoId, workspaceId: a.workspaceId } });
    if (!v) throw Errors.notFound('Video');
    if (v.status === 'cancelled' || v.status === 'skipped') return v;
    if (v.status === 'published') throw new AppError(409, 'INVALID_TRANSITION', 'This video is already published.');
    const out = await this.prisma.post.count({ where: { videoId, status: { in: ['queued', 'uploading', 'processing', 'published'] } } });
    if (out) throw new AppError(409, 'INVALID_TRANSITION', 'A post of this video is already going out or published, so it can no longer be withdrawn.');
    const runs = await this.prisma.workflowRun.findMany({ where: { videoId, status: { in: ['running', 'paused', 'waiting'] } }, select: { id: true } });
    for (const r of runs) await this.runs.runCommand(a, r.id, 'stop'); // also closes the run's approvals
    const reason = `Withdrawn from review by ${by}`;
    const { closed, posts } = await this.prisma.$transaction(async (tx) => {
      const closed = await this.approvals.withdrawForVideo(tx, videoId); // approvals left open without an active run
      const posts = await tx.post.updateMany({ where: { videoId, status: { in: ['scheduled', 'held', 'needs_decision'] } }, data: { status: 'cancelled', version: { increment: 1 } } });
      await tx.video.update({ where: { id: videoId }, data: { status: 'cancelled', statusReason: reason, version: { increment: 1 } } });
      return { closed, posts: posts.count };
    });
    if (closed.length) this.approvals.announceWithdrawn(closed);
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'video.withdraw', targetType: 'project', targetId: v.projectId, after: { videoId, seq: v.seq, stoppedRuns: runs.map((r) => r.id), closedApprovals: closed.map((c) => c.id), cancelledPosts: posts }, ip: a.ip });
    return this.prisma.video.findUniqueOrThrow({ where: { id: videoId } });
  }

  // ───────────────────────── planner ─────────────────────────

  /** One planner pass (also called by tests with a fixed `now`). Only one worker runs it at a time. */
  async tick(now = new Date()) {
    if (this.ticking) return;
    this.ticking = true;
    // Per environment (tests use their own prefix), and never held longer than 10 min: a pass killed mid-way must not
    // silence the planner for a whole tick interval.
    const lock = `${config.QUEUE_PREFIX}:schedule:planner`;
    const got = (await this.redis.set(lock, '1', 'PX', Math.min(600_000, Math.max(30_000, config.SCHEDULE_TICK_MS)), 'NX').catch(() => 'OK')) === 'OK';
    try {
      if (!got) return;
      await this.plan(now);
      await this.autoApprove();
      await this.late(now);
      await this.digest(now);
    } catch (e) {
      logger.warn({ err: (e as Error).message }, 'schedule planner pass failed');
    } finally {
      if (got) await this.redis.del(lock).catch(() => {});
      this.ticking = false;
    }
  }

  private async pause(s: PostingSchedule, reason: string) {
    await this.prisma.postingSchedule.update({ where: { id: s.id }, data: { enabled: false, pausedReason: reason, version: { increment: 1 } } });
    await this.audit.record({ workspaceId: s.workspaceId, actorKind: 'system', action: 'schedule.auto_pause', targetType: 'project', targetId: s.projectId, after: { reason } });
    logger.info({ projectId: s.projectId, reason }, 'posting schedule paused');
    // docs/35 G7: nobody was told before. Resolved when someone turns the schedule on again.
    const p = await this.prisma.project.findUnique({ where: { id: s.projectId }, select: { title: true } });
    await this.alerts.raise({ workspaceId: s.workspaceId, kind: 'schedule_paused', title: 'Schedule paused', message: `The posting schedule of "${p?.title ?? 'a project'}" was switched off: ${reason}`, dedupeKey: `schedule_paused:${s.id}`, link: `/projects/${s.projectId}/automation` })
      .catch((e) => logger.warn({ err: (e as Error).message, projectId: s.projectId }, 'schedule paused alert failed'));
  }

  /** The schedule's owner as the actor of the runs it starts (their access, their audit trail). */
  private async actor(s: PostingSchedule): Promise<AuthContext | null> {
    if (!s.createdBy) return null;
    const m = await this.prisma.workspaceMember.findFirst({ where: { workspaceId: s.workspaceId, userId: s.createdBy, deactivatedAt: null }, include: { user: { select: { emailVerifiedAt: true } } } });
    if (!m) return null;
    return {
      userId: s.createdBy, workspaceId: s.workspaceId, role: m.role, platformRole: 'none', emailVerified: !!m.user.emailVerifiedAt, impersonatorUserId: null,
      readOnly: false, sessionId: 'schedule-planner', csrfToken: '', ip: null,
    } as AuthContext;
  }

  async plan(now: Date) {
    const schedules = await this.prisma.postingSchedule.findMany({
      where: { enabled: true, project: { status: { not: 'archived' }, workspace: { status: 'active' } } },
      include: { project: { include: { client: true } } },
    });
    for (const s of schedules) {
      try { await this.planOne(s, now); } catch (e) { logger.warn({ err: (e as Error).message, projectId: s.projectId }, 'planning a schedule failed'); }
    }
  }

  private async planOne(s: PostingSchedule & { project: Project & { client: { id: string; name: string; timezone: string } } }, now: Date) {
    const actor = await this.actor(s);
    if (!actor) return this.pause(s, 'The teammate who turned this schedule on is no longer in the workspace. Turn it on again.');
    // Three scheduled videos failing one after another pause the schedule (something is wrong with the pipeline).
    const recent = await this.prisma.video.findMany({ where: { projectId: s.projectId, origin: 'schedule', status: { in: ['failed', 'published', 'scheduled', 'approved'] } }, orderBy: { slotAt: 'desc' }, take: 3, select: { status: true } });
    if (recent.length === 3 && recent.every((r) => r.status === 'failed')) return this.pause(s, 'The last 3 scheduled videos failed. Check the runs, then turn the schedule on again.');

    const slots = expandSlots({ timezone: s.timezone, slots: parseSlots(s), startDate: ymd(s.startDate), endDate: s.endDate ? ymd(s.endDate) : null }, now, new Date(now.getTime() + s.leadHours * 3_600_000));
    if (!slots.length) { await this.prisma.postingSchedule.update({ where: { id: s.id }, data: { lastPlannedAt: now } }); return; }
    const taken = new Set((await this.prisma.video.findMany({ where: { projectId: s.projectId, slotAt: { in: slots.map((x) => x.at) } }, select: { slotAt: true } })).map((v) => v.slotAt!.getTime()));
    const cap = (await this.entitlements.limits(s.workspaceId)).videosPerClientPerDay;
    // docs/23 P6: the schedule's daily AI budget. Over it, no new video starts today; its slots wait for tomorrow's budget.
    const budget = await this.budgetToday(s, now);
    if (budget.over) {
      logger.info({ projectId: s.projectId, spent: budget.spent, cap: budget.cap }, 'schedule waits: daily AI budget reached');
      await this.prisma.postingSchedule.update({ where: { id: s.id }, data: { lastPlannedAt: now } });
      return;
    }

    for (const slot of slots) {
      if (taken.has(slot.at.getTime())) continue;
      const full = (await this.clientDayCount(s.project.clientId, s.project.client.timezone, slot.at)) >= cap;
      const video = await this.createVideo(s, slot, full ? `${s.project.client.name} already has ${cap} video${cap === 1 ? '' : 's'} on ${localDate(s.project.client.timezone, slot.at)} (daily cap).` : null);
      if (!video || full) continue;
      try {
        const steps = video.topic || video.ideaId ? STEPS_WITH_TOPIC : STEPS_FROM_IDEAS;
        await this.startRun(actor, video.id, steps);
      } catch (e) {
        const err = e as AppError;
        await this.prisma.video.update({ where: { id: video.id }, data: { status: 'failed', statusReason: `The run could not start: ${err.message}`, version: { increment: 1 } } });
        if (err.code === 'PLAN_LIMIT') return this.pause(s, `Your plan's limit is reached: ${err.message}`);
      }
    }
    await this.prisma.postingSchedule.update({ where: { id: s.id }, data: { lastPlannedAt: now } });
  }

  /**
   * The slot's video. Topic: the next one in the schedule's topic queue, else (docs/38 §3.5) by the schedule's topic
   * source: the best unused idea of the project's backlog (claimed for this video), the client's best open intel
   * opportunity not used in the last 60 days (marked used and linked to the video), or both taking turns, each falling
   * back to the other; else none (its run researches ideas on the project brief). A slot over the client's daily cap
   * still gets a (skipped) video, so the slot is decided once and shows why.
   */
  private async createVideo(s: PostingSchedule & { project: Project }, slot: { at: Date; platforms: ScheduleSlot['platforms'] }, skippedBecause: string | null): Promise<Video | null> {
    // The opportunity belongs to the intel module, so it is claimed before the transaction and given back if unused.
    const opp = skippedBecause ? null : await this.claimOpportunity(s);
    let usedOpp = false;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const fresh = await tx.postingSchedule.findUniqueOrThrow({ where: { id: s.id } });
        const queue = [...((fresh.topicQueue as string[]) ?? [])];
        const topic = skippedBecause ? null : queue.shift() ?? null;
        const fromOpp = !skippedBecause && !topic && opp ? opp : null;
        const idea = skippedBecause || topic || fromOpp ? null : await tx.contentIdea.findFirst({ where: { projectId: s.projectId, videoId: null, chosen: false }, orderBy: [{ setVersion: 'desc' }, { score: 'desc' }, { rank: 'asc' }] });
        const seq = ((await tx.video.aggregate({ where: { projectId: s.projectId }, _max: { seq: true } }))._max.seq ?? 0) + 1;
        const v = await tx.video.create({
          data: {
            workspaceId: s.workspaceId, projectId: s.projectId, clientId: s.project.clientId, seq, origin: 'schedule', slotAt: slot.at, platforms: slot.platforms,
            topic: topic ?? fromOpp?.title ?? null, ideaId: idea?.id ?? null, opportunityId: fromOpp?.id ?? null, createdBy: s.createdBy,
            ...(skippedBecause ? { status: 'skipped' as const, statusReason: skippedBecause } : {}),
          },
        });
        if (idea) await tx.contentIdea.update({ where: { id: idea.id }, data: { videoId: v.id, chosen: true, chosenBy: 'auto', chosenAt: new Date() } });
        if (topic) await tx.postingSchedule.update({ where: { id: s.id }, data: { topicQueue: queue } });
        usedOpp = !!fromOpp;
        return v;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return null; // another worker planned this slot (or the same seq) first
      throw e;
    } finally {
      if (opp && !usedOpp) await this.intel.releaseForSchedule(opp.id, s.workspaceId).catch(() => {});
    }
  }

  /**
   * docs/38 §3.5: the opportunity this slot takes, claimed (marked used), or null. Only when the topic queue is empty
   * and the topic source includes opportunities; with "both", the backlog goes first when the last scheduled video
   * took an opportunity and an unused idea is waiting.
   */
  private async claimOpportunity(s: PostingSchedule & { project: Project }): Promise<{ id: string; title: string } | null> {
    const fresh = await this.prisma.postingSchedule.findUnique({ where: { id: s.id }, select: { topicQueue: true, topicSource: true } });
    if (!fresh || ((fresh.topicQueue as string[]) ?? []).length || fresh.topicSource === 'backlog') return null;
    if (fresh.topicSource === 'both') {
      const last = await this.prisma.video.findFirst({ where: { projectId: s.projectId, origin: 'schedule', OR: [{ ideaId: { not: null } }, { opportunityId: { not: null } }] }, orderBy: { slotAt: 'desc' }, select: { opportunityId: true } });
      const idea = await this.prisma.contentIdea.count({ where: { projectId: s.projectId, videoId: null, chosen: false } });
      if (last?.opportunityId && idea) return null;
    }
    const exclude = await this.recentTopics(s.project.clientId);
    for (const o of await this.intel.openForSchedule(s.project.clientId, exclude, 5)) {
      if (await this.intel.claimForSchedule(o.id, { workspaceId: s.workspaceId, projectId: s.projectId })) return { id: o.id, title: o.title };
    }
    return null;
  }

  /** Opportunities and topics the client's videos used in the last 60 days: never picked again in that time. */
  async recentTopics(clientId: string): Promise<{ ids: string[]; titles: string[] }> {
    const since = new Date(Date.now() - OPPORTUNITY_REUSE_DAYS * DAY);
    const rows = await this.prisma.video.findMany({ where: { clientId, createdAt: { gte: since }, OR: [{ opportunityId: { not: null } }, { topic: { not: null } }] }, select: { opportunityId: true, topic: true }, take: 1000 });
    return { ids: [...new Set(rows.flatMap((r) => (r.opportunityId ? [r.opportunityId] : [])))], titles: [...new Set(rows.flatMap((r) => (r.topic ? [r.topic] : [])))] };
  }

  /** Starts the video's run as the schedule owner (a seam: tests record the steps instead of producing videos). */
  async startRun(actor: AuthContext, videoId: string, steps: NodeId[]) {
    return this.runs.start(actor, { videoId }, { templateKey: 'custom', nodes: steps });
  }

  /** ADR-013 auto-approve: pending approvals of scheduled videos whose schedule has it on and whose QC passed. */
  async autoApprove() {
    const rows = await this.prisma.approval.findMany({
      where: { status: 'pending', mediaVersion: { qcStatus: 'pass' } },
      select: { id: true, workspaceId: true, videoId: true, projectId: true }, take: 50,
    });
    if (!rows.length) return;
    const schedules = await this.prisma.postingSchedule.findMany({ where: { projectId: { in: [...new Set(rows.map((r) => r.projectId))] }, autoApprove: true, enabled: true }, select: { projectId: true } });
    const on = new Set(schedules.map((x) => x.projectId));
    const videos = await this.prisma.video.findMany({ where: { id: { in: rows.map((r) => r.videoId) }, origin: 'schedule' }, select: { id: true } });
    const scheduled = new Set(videos.map((v) => v.id));
    for (const r of rows) {
      if (!on.has(r.projectId) || !scheduled.has(r.videoId)) continue;
      await this.approvals.teamDecide({ workspaceId: r.workspaceId, userId: null, name: 'Auto-approve (quality check passed)', via: 'auto', ip: null }, r.id, { decision: 'approve' })
        .catch((e) => logger.warn({ err: (e as Error).message, approvalId: r.id }, 'auto-approve failed'));
    }
  }

  /** Scheduled videos past their slot and not approved: late (ask), or skipped (schedule says skip / no answer in time). */
  async late(now: Date) {
    const due = await this.prisma.video.findMany({
      where: { origin: 'schedule', slotAt: { lt: now }, OR: [{ status: { in: OPEN } }, { status: 'late' }] },
      include: { project: { select: { title: true, postingSchedule: true } } }, take: 200,
    });
    for (const v of due) {
      const s = v.project.postingSchedule;
      const lateDefault = s?.lateDefault ?? 'post_late';
      const maxH = s?.lateMaxHours ?? 24;
      if (v.status !== 'late') {
        if (!v.lateDecision && lateDefault === 'skip') { await this.skip(v, 'Missed its slot; this schedule skips late videos.'); continue; }
        const when = v.slotAt!.toISOString();
        await this.prisma.video.updateMany({ where: { id: v.id, status: v.status }, data: { status: 'late', statusReason: `Missed its slot (${when}). Post late or skip?`, version: { increment: 1 } } });
        await this.audit.record({ workspaceId: v.workspaceId, actorKind: 'system', action: 'video.late', targetType: 'project', targetId: v.projectId, after: { videoId: v.id, seq: v.seq, slotAt: when } });
        // docs/35 G7: ask a person now, not only when they happen to open the project.
        await this.alerts.raise({
          workspaceId: v.workspaceId, kind: 'video_late', title: 'Video late',
          message: `"${videoTitle(v.project, v)}" missed its slot. Post it late or skip it; with no answer within ${maxH} hours it is skipped.`,
          dedupeKey: `video_late:${v.id}`, link: `/projects/${v.projectId}/videos/${v.id}`,
        }).catch((e) => logger.warn({ err: (e as Error).message, videoId: v.id }, 'late video alert failed'));
        continue;
      }
      if (v.lateDecision !== 'post_late' && v.slotAt!.getTime() + maxH * 3_600_000 < now.getTime()) {
        await this.skip(v, `No decision within ${maxH} hours of its slot, so it was skipped. It is kept for later use.`);
      }
    }
  }

  /**
   * Client-approval mode (docs/23 P5): at most once a day, the client's contact e-mail gets a fresh project review
   * link when videos wait for review or a late video waits for an answer.
   */
  async digest(now: Date) {
    const due = await this.prisma.postingSchedule.findMany({
      where: { enabled: true, approvalMode: 'client', OR: [{ digestSentAt: null }, { digestSentAt: { lt: new Date(now.getTime() - 20 * 3_600_000) } }], project: { client: { contactEmail: { not: null } } } },
      include: { project: { select: { client: { select: { contactEmail: true } } } } }, take: 50,
    });
    for (const s of due) {
      const waiting = await this.prisma.approval.count({ where: { projectId: s.projectId, status: 'pending' } });
      const late = await this.prisma.video.count({ where: { projectId: s.projectId, status: 'late', lateDecision: null } });
      if (!waiting && !late) continue;
      const claimed = await this.prisma.postingSchedule.updateMany({ where: { id: s.id, digestSentAt: s.digestSentAt }, data: { digestSentAt: now } });
      if (!claimed.count) continue;
      await this.batch.create(null, s.projectId, s.workspaceId, { expiresInDays: 7, clientEmail: s.project.client.contactEmail! }, 'digest')
        .catch((e) => logger.warn({ err: (e as Error).message, projectId: s.projectId }, 'review digest failed'));
    }
  }

  /** Skip a video: stop its run, cancel its unpublished posts, keep everything it made. */
  private async skip(v: Video, reason: string, auto = true) {
    const runs = await this.prisma.workflowRun.findMany({ where: { videoId: v.id, status: { in: ['running', 'paused', 'waiting'] } }, select: { id: true, createdBy: true } });
    for (const r of runs) {
      const actor = await this.prisma.workspaceMember.findFirst({ where: { workspaceId: v.workspaceId, userId: r.createdBy } });
      if (actor) {
        await this.runs.runCommand({ userId: r.createdBy, workspaceId: v.workspaceId, role: actor.role, platformRole: 'none', emailVerified: true, impersonatorUserId: null, readOnly: false, sessionId: 'schedule-planner', csrfToken: '', ip: null } as AuthContext, r.id, 'stop')
          .catch((e) => logger.warn({ err: (e as Error).message, runId: r.id }, 'stopping a skipped video run failed'));
      }
    }
    await this.prisma.post.updateMany({ where: { videoId: v.id, status: { in: ['scheduled', 'held', 'needs_decision'] } }, data: { status: 'cancelled', version: { increment: 1 } } });
    await this.prisma.video.update({ where: { id: v.id }, data: { status: 'skipped', statusReason: reason, version: { increment: 1 } } });
    await this.audit.record({ workspaceId: v.workspaceId, actorKind: 'system', action: 'video.skip', targetType: 'project', targetId: v.projectId, after: { videoId: v.id, seq: v.seq, reason } });
    await this.alerts.resolveKey(`video_late:${v.id}`).catch(() => {});
    if (!auto) return; // a person chose to skip it: nothing to tell them
    // docs/35 G7: the planner skipped it (and cancelled its posts) on its own, so say so.
    const p = await this.prisma.project.findUnique({ where: { id: v.projectId }, select: { title: true } });
    await this.alerts.raise({
      workspaceId: v.workspaceId, kind: 'video_skipped', title: 'Video skipped',
      message: `"${p ? videoTitle(p, v) : 'A video'}" was skipped and its scheduled posts cancelled. ${reason}`,
      dedupeKey: `video_skipped:${v.id}`, link: `/projects/${v.projectId}/videos/${v.id}`,
    }).catch((e) => logger.warn({ err: (e as Error).message, videoId: v.id }, 'skipped video alert failed'));
  }
}

