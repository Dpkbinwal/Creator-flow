import { Injectable } from '@nestjs/common';
import { Prisma, type PostingSchedule, type Video } from '@prisma/client';
import {
  BEST_TIME_LOOKBACK_DAYS, BEST_TIME_MIN_PER_HOUR, BEST_TIME_MIN_POSTS, expandSlots, localDate, PostingScheduleBody, zonedTimeToUtc,
  type ApproveWeekResult, type AutopilotScheduleItem, type AutopilotSlot, type AutopilotStatus, type AutopilotTopicFrom, type AutopilotWeek, type AutopilotWeeksQuery,
  type AutopilotWeeksView, type BestTimeHint, type BestTimeView, type ScheduleSlot, type TopicSource,
} from '@cf/shared';
import { AppError, Errors } from '../../../platform/errors';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { videoTitle } from '../../../platform/videos';
import { ApprovalService } from '../../approval/public';
import { AuditService } from '../../audit/public';
import type { AuthContext } from '../../auth/public';
import { IntelService } from '../../intel/public';
import { LearningService } from '../../learning/public';
import { ScheduleService } from './schedule.service';

const DAY = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (day: string, n: number) => ymd(new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY));
const weekdayOf = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
/** The Monday on or before `day` (weeks run Monday → Sunday, as on the calendar). */
const mondayOf = (day: string) => addDays(day, -((weekdayOf(day) + 6) % 7));
const startOfDay = (tz: string, day: string) => { const [y, m, d] = day.split('-').map(Number) as [number, number, number]; return zonedTimeToUtc(tz, y, m, d, 0, 0); };
const parseSlots = (s: PostingSchedule) => (Array.isArray(s.slots) ? (s.slots as ScheduleSlot[]) : []);
const toMin = (t: string) => { const [h, m] = t.split(':').map(Number) as [number, number]; return h * 60 + m; };
/** Distance between two times of day on a 24-hour clock, in minutes. */
const clockGap = (a: string, b: string) => { const d = Math.abs(toMin(a) - toMin(b)); return Math.min(d, 1440 - d); };
const localHm = (tz: string, at: Date) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).formatToParts(at).map((x) => [x.type, x.value]));
  return `${pad(Number(p.hour) % 24)}:${pad(Number(p.minute))}`;
};

type BestTimeState = { status: 'applied' | 'dismissed'; time: string; from: string | null; at: string; by: string | null };
type Sched = PostingSchedule & { project: { id: string; title: string; clientId: string; client: { id: string; name: string } } };

/**
 * docs/38 §3.5 Autopilot series, on top of the posting schedule and its planner (ScheduleService):
 *  - a two-week view of a schedule's slots with each slot's draft and a plain status (topic picked → draft ready →
 *    scheduled → posted, or skipped), and, for slots not planned yet, the topic the planner would take now;
 *  - the best-time tip: the client's scored posts by local hour (schedule timezone), shrunken mean score, a minimum
 *    sample; applying it moves the nearest posting time to that wall-clock time (audited);
 *  - "approve the week": every draft of that week that waits for an approval, approved one by one through the same
 *    approval path as a person approving it (same policy action, each decision audited). Videos past their slot are
 *    never bulk-approved: they keep the per-video "post late / skip" decision. Nothing is ever posted unreviewed: a slot
 *    whose video nobody approves becomes late, then skipped (ScheduleService.late).
 */
@Injectable()
export class AutopilotService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly schedules: ScheduleService,
    private readonly approvals: ApprovalService,
    private readonly audit: AuditService,
    private readonly intel: IntelService,
    private readonly learning: LearningService,
  ) {}

  private async schedule(a: AuthContext, id: string): Promise<Sched> {
    const s = await this.prisma.postingSchedule.findFirst({
      where: { id, workspaceId: a.workspaceId },
      include: { project: { select: { id: true, title: true, clientId: true, client: { select: { id: true, name: true } } } } },
    });
    if (!s) throw Errors.notFound('Posting schedule');
    return s;
  }

  /** Every posting schedule of the workspace (the series list), with how many drafts wait for an approval. */
  async list(a: AuthContext): Promise<{ items: AutopilotScheduleItem[] }> {
    const rows = await this.prisma.postingSchedule.findMany({
      where: { workspaceId: a.workspaceId, project: { status: { not: 'archived' } } },
      include: { project: { select: { id: true, title: true, clientId: true, client: { select: { id: true, name: true } } } } },
      orderBy: [{ enabled: 'desc' }, { updatedAt: 'desc' }], take: 200,
    });
    const waiting = rows.length
      ? await this.prisma.approval.groupBy({ by: ['projectId'], where: { workspaceId: a.workspaceId, projectId: { in: rows.map((r) => r.projectId) }, status: 'pending' }, _count: { _all: true } })
      : [];
    const byProject = new Map(waiting.map((w) => [w.projectId, w._count._all]));
    return {
      items: rows.map((s) => ({
        id: s.id, projectId: s.projectId, projectTitle: s.project.title, clientId: s.project.clientId, clientName: s.project.client.name, enabled: s.enabled,
        pausedReason: s.pausedReason, timezone: s.timezone, topicSource: s.topicSource as TopicSource, slots: parseSlots(s), version: s.version, waiting: byProject.get(s.projectId) ?? 0,
      })),
    };
  }

  // ───────────────────────── week view ─────────────────────────

  async weeks(a: AuthContext, id: string, q: AutopilotWeeksQuery, now = new Date()): Promise<AutopilotWeeksView> {
    const s = await this.schedule(a, id);
    const tz = s.timezone;
    const today = localDate(tz, now);
    const monday = mondayOf(q.from ?? today);
    const lastDay = addDays(monday, 7 * q.weeks); // exclusive
    const from = startOfDay(tz, monday);
    const to = startOfDay(tz, lastDay);
    const rules = expandSlots({ timezone: tz, slots: parseSlots(s), startDate: ymd(s.startDate), endDate: s.endDate ? ymd(s.endDate) : null }, from, to);
    const videos = await this.prisma.video.findMany({ where: { projectId: s.projectId, slotAt: { gte: from, lt: to } }, orderBy: { slotAt: 'asc' } });
    const approvals = videos.length
      ? await this.prisma.approval.findMany({ where: { videoId: { in: videos.map((v) => v.id) }, status: 'pending' }, orderBy: { createdAt: 'desc' }, select: { id: true, videoId: true } })
      : [];
    const pending = new Map<string, string>();
    for (const ap of approvals) if (!pending.has(ap.videoId)) pending.set(ap.videoId, ap.id);
    const ideaIds = videos.flatMap((v) => (v.ideaId ? [v.ideaId] : []));
    const ideas = new Map((ideaIds.length ? await this.prisma.contentIdea.findMany({ where: { id: { in: ideaIds } }, select: { id: true, hook: true } }) : []).map((i) => [i.id, i.hook]));

    // Rule slots plus any planned video at an instant the rules no longer have (a posting time that was moved).
    type Raw = { at: Date; platforms: ScheduleSlot['platforms']; video: Video | null };
    const raw: Raw[] = rules.map((r) => ({ at: r.at, platforms: r.platforms, video: videos.find((v) => v.slotAt!.getTime() === r.at.getTime()) ?? null }));
    for (const v of videos) if (!raw.some((r) => r.video?.id === v.id)) raw.push({ at: v.slotAt!, platforms: v.platforms as ScheduleSlot['platforms'], video: v });
    raw.sort((x, y) => x.at.getTime() - y.at.getTime());

    const upcoming = raw.filter((r) => !r.video && r.at > now).length;
    const predicted = upcoming ? await this.predictTopics(s, upcoming) : [];
    let next = 0;
    const slots: AutopilotSlot[] = raw.map((r) => {
      const base = { at: r.at.toISOString(), date: localDate(tz, r.at), time: localHm(tz, r.at), platforms: r.platforms };
      const v = r.video;
      if (!v) {
        if (r.at <= now) return { ...base, status: 'skipped', topic: null, topicFrom: null, predicted: false, video: null };
        const p = predicted[next++] ?? { topic: null, from: 'research' as const };
        return { ...base, status: 'topic_picked', topic: p.topic, topicFrom: p.from, predicted: true, video: null };
      }
      const approvalId = pending.get(v.id) ?? null;
      const topic = v.topic ?? (v.ideaId ? ideas.get(v.ideaId) ?? null : null);
      const topicFrom: AutopilotTopicFrom = v.opportunityId ? 'opportunity' : v.ideaId ? 'backlog' : v.topic ? 'queue' : 'research';
      return {
        ...base, status: statusOf(v, approvalId), topic, topicFrom, predicted: false,
        video: { id: v.id, seq: v.seq, title: v.title ?? topic ?? videoTitle(s.project, v), status: v.status, statusReason: v.statusReason, approvalId },
      };
    });

    const weeks: AutopilotWeek[] = [];
    for (let w = 0; w < q.weeks; w++) {
      const weekStart = addDays(monday, 7 * w);
      const days = Array.from({ length: 7 }, (_, i) => {
        const date = addDays(weekStart, i);
        return { date, weekday: weekdayOf(date), today: date === today, past: date < today, slots: slots.filter((x) => x.date === date) };
      });
      const all = days.flatMap((d) => d.slots);
      weeks.push({
        weekStart, weekEnd: addDays(weekStart, 6),
        waiting: all.filter((x) => x.status === 'draft_ready' && x.video?.approvalId && new Date(x.at) > now).length,
        scheduled: all.filter((x) => x.status === 'scheduled').length,
        posted: all.filter((x) => x.status === 'posted').length,
        skipped: all.filter((x) => x.status === 'skipped').length,
        days,
      });
    }
    return {
      scheduleId: s.id, projectId: s.projectId, projectTitle: s.project.title, clientId: s.project.clientId, clientName: s.project.client.name, timezone: tz,
      topicSource: s.topicSource as TopicSource, enabled: s.enabled, from: monday, to: addDays(lastDay, -1), weeks,
    };
  }

  /** The topics the planner would take for the next `n` unplanned slots, in order (queue, then the topic source). */
  private async predictTopics(s: Sched, n: number): Promise<{ topic: string | null; from: AutopilotTopicFrom }[]> {
    const out: { topic: string | null; from: AutopilotTopicFrom }[] = ((s.topicQueue as string[]) ?? []).slice(0, n).map((t) => ({ topic: t, from: 'queue' as const }));
    if (out.length >= n) return out;
    const left = n - out.length;
    const src = s.topicSource as TopicSource;
    const ideas = (await this.prisma.contentIdea.findMany({ where: { projectId: s.projectId, videoId: null, chosen: false }, orderBy: [{ setVersion: 'desc' }, { score: 'desc' }, { rank: 'asc' }], take: left, select: { hook: true } }))
      .map((i) => ({ topic: i.hook as string | null, from: 'backlog' as const }));
    const opps = src === 'backlog' ? [] : (await this.intel.openForSchedule(s.project.clientId, await this.schedules.recentTopics(s.project.clientId), left))
      .map((o) => ({ topic: o.title as string | null, from: 'opportunity' as const }));
    if (src === 'backlog') out.push(...ideas);
    else if (src === 'opportunities') out.push(...opps, ...ideas);
    else {
      // "both" takes turns, starting with an opportunity; each list continues alone once the other runs out.
      const a = [...opps], b = [...ideas];
      while (a.length || b.length) { const x = a.shift(); if (x) out.push(x); const y = b.shift(); if (y) out.push(y); }
    }
    return out.slice(0, n);
  }

  // ───────────────────────── best time ─────────────────────────

  async bestTime(a: AuthContext, id: string, now = new Date()): Promise<BestTimeView> {
    const s = await this.schedule(a, id);
    return this.computeBestTime(s, now);
  }

  private async computeBestTime(s: Sched, now: Date): Promise<BestTimeView> {
    const st = (s.bestTimeState as BestTimeState | null) ?? null;
    const state = st ? { status: st.status, time: st.time, from: st.from, at: st.at } : null;
    const slots = parseSlots(s);
    if (!slots.length) return { hint: null, why: 'Add a posting time first.', state };
    const { sample, hours } = await this.learning.postingHours(s.project.clientId, s.timezone, new Date(now.getTime() - BEST_TIME_LOOKBACK_DAYS * DAY));
    const eligible = hours.filter((h) => h.n >= BEST_TIME_MIN_PER_HOUR);
    if (sample < BEST_TIME_MIN_POSTS || eligible.length < 2) {
      return { hint: null, why: `The tip needs at least ${BEST_TIME_MIN_POSTS} scored posts of ${s.project.client.name}, with ${BEST_TIME_MIN_PER_HOUR} or more at two different hours (${sample} so far).`, state };
    }
    const best = eligible.reduce((x, y) => (y.mean > x.mean || (y.mean === x.mean && y.n > x.n) ? y : x));
    // Round the usual minute of that hour to a quarter (19:27 → 19:30); 60 rolls back to :45 so the hour stays.
    const minute = Math.min(45, Math.round(best.minute / 15) * 15);
    const time = `${pad(best.hour)}:${pad(minute)}`;
    if (slots.some((x) => Number(x.time.slice(0, 2)) === best.hour)) return { hint: null, why: `Already posting in the best hour (${pad(best.hour)}:00–${pad(best.hour)}:59).`, state };
    const fromSlot = slots.reduce((x, y) => (clockGap(y.time, time) < clockGap(x.time, time) ? y : x));
    const fromBucket = eligible.find((h) => h.hour === Number(fromSlot.time.slice(0, 2))) ?? null;
    // Compared with the hour it would move from when that hour has enough posts, else with every post.
    if (fromBucket && fromBucket.mean >= best.mean) return { hint: null, why: 'The current posting time does as well as any other hour.', state };
    const allViews = hours.reduce((acc, h) => acc + h.views * h.n, 0) / Math.max(1, sample);
    const baseViews = fromBucket ? fromBucket.views : allViews;
    const lift = baseViews > 0 ? Math.round((best.views / baseViews) * 10) / 10 : 1;
    if (lift <= 1) return { hint: null, why: 'No hour clearly does better than the current posting time yet.', state };
    if (st?.status === 'dismissed' && st.time === time) return { hint: null, why: `The tip to post at ${time} was dismissed.`, state };
    const hint: BestTimeHint = {
      hour: best.hour, minute, time, lift, sample, bucketSample: best.n, fromTime: fromSlot.time, fromSample: fromBucket?.n ?? 0, lookbackDays: BEST_TIME_LOOKBACK_DAYS,
    };
    return { hint, why: null, state };
  }

  /** Moves the posting time nearest the tip to it (wall-clock time in the schedule zone). Audited; bumps the version. */
  async applyBestTime(a: AuthContext, id: string, now = new Date()): Promise<{ view: BestTimeView; slots: ScheduleSlot[]; version: number }> {
    const s = await this.schedule(a, id);
    const { hint, why } = await this.computeBestTime(s, now);
    if (!hint) throw new AppError(409, 'CONFLICT', why ?? 'There is no best-time tip for this schedule now.');
    const slots = parseSlots(s).map((x) => (x.time === hint.fromTime ? { ...x, time: hint.time } : x));
    const body = PostingScheduleBody.safeParse({ timezone: s.timezone, slots, startDate: ymd(s.startDate) });
    if (!body.success) throw new AppError(409, 'CONFLICT', `Moving ${hint.fromTime} to ${hint.time} would clash with another posting time: ${body.error.issues[0]?.message ?? 'invalid'}`);
    const state: BestTimeState = { status: 'applied', time: hint.time, from: hint.fromTime, at: now.toISOString(), by: a.userId };
    const r = await this.prisma.postingSchedule.updateMany({
      where: { id: s.id, version: s.version },
      data: { slots: body.data.slots as unknown as Prisma.InputJsonValue, bestTimeState: state as unknown as Prisma.InputJsonValue, version: { increment: 1 } },
    });
    if (!r.count) throw Errors.precondition('Someone else changed this schedule. Reload to see it.');
    await this.audit.record({
      workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'schedule.best_time_apply', targetType: 'project', targetId: s.projectId,
      before: { time: hint.fromTime }, after: { time: hint.time, timezone: s.timezone, lift: hint.lift, sample: hint.sample }, ip: a.ip,
    });
    const fresh = await this.schedule(a, id);
    return { view: await this.computeBestTime(fresh, now), slots: parseSlots(fresh), version: fresh.version };
  }

  /** Hides the current tip; a different best time later shows a new one. */
  async dismissBestTime(a: AuthContext, id: string, now = new Date()): Promise<BestTimeView> {
    const s = await this.schedule(a, id);
    const { hint } = await this.computeBestTime(s, now);
    if (!hint) throw new AppError(409, 'CONFLICT', 'There is no best-time tip to dismiss.');
    const state: BestTimeState = { status: 'dismissed', time: hint.time, from: hint.fromTime, at: now.toISOString(), by: a.userId };
    await this.prisma.postingSchedule.update({ where: { id: s.id }, data: { bestTimeState: state as unknown as Prisma.InputJsonValue } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'schedule.best_time_dismiss', targetType: 'project', targetId: s.projectId, after: { time: hint.time }, ip: a.ip });
    return this.computeBestTime({ ...s, bestTimeState: state as unknown as Prisma.JsonValue }, now);
  }

  // ───────────────────────── approve the week ─────────────────────────

  /**
   * Approves every draft of the week starting `weekStart` (local days, schedule timezone) that waits for an approval
   * and whose slot is still ahead, through ApprovalService.teamDecide (the path of a person approving one video: each
   * decision is audited and moves the video on to its scheduled post).
   */
  async approveWeek(a: AuthContext, id: string, weekStart: string, by: string, now = new Date()): Promise<ApproveWeekResult> {
    const s = await this.schedule(a, id);
    const from = startOfDay(s.timezone, weekStart);
    const to = startOfDay(s.timezone, addDays(weekStart, 7));
    const videos = await this.prisma.video.findMany({ where: { projectId: s.projectId, slotAt: { gte: from, lt: to }, status: { in: ['planned', 'producing', 'in_review', 'late'] } }, orderBy: { slotAt: 'asc' } });
    const approvals = videos.length
      ? await this.prisma.approval.findMany({ where: { videoId: { in: videos.map((v) => v.id) }, status: 'pending' }, orderBy: { createdAt: 'desc' }, select: { id: true, videoId: true } })
      : [];
    const pending = new Map<string, string>();
    for (const ap of approvals) if (!pending.has(ap.videoId)) pending.set(ap.videoId, ap.id);
    const out: ApproveWeekResult = { weekStart, approved: 0, failed: [], late: 0, notReady: 0 };
    const approvedIds: string[] = [];
    for (const v of videos) {
      if (v.status === 'late' || v.slotAt! <= now) { out.late++; continue; }
      const approvalId = pending.get(v.id);
      if (!approvalId) { out.notReady++; continue; }
      try {
        await this.approvals.teamDecide({ workspaceId: a.workspaceId, userId: a.userId, name: by, via: 'team', ip: a.ip }, approvalId, { decision: 'approve' });
        out.approved++;
        approvedIds.push(v.id);
      } catch (e) {
        logger.info({ err: (e as Error).message, videoId: v.id }, 'approve week: one draft could not be approved');
        out.failed.push({ videoId: v.id, reason: (e as Error).message });
      }
    }
    await this.audit.record({
      workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'schedule.approve_week', targetType: 'project', targetId: s.projectId,
      after: { weekStart, approved: out.approved, videoIds: approvedIds, failed: out.failed.length, late: out.late, notReady: out.notReady }, ip: a.ip,
    });
    return out;
  }
}

/** The week view's status of a planned video. */
function statusOf(v: Video, pendingApproval: string | null): AutopilotStatus {
  switch (v.status) {
    case 'published': return 'posted';
    case 'approved': case 'scheduled': return 'scheduled';
    case 'skipped': case 'cancelled': case 'failed': return 'skipped';
    default: return pendingApproval ? 'draft_ready' : 'topic_picked';
  }
}
