import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Prisma, type AnalyticsSnapshot, type Post } from '@prisma/client';
import {
  ANALYTICS_TRACK_DAYS,
  type AnalyticsKpi, type AnalyticsQuery, type AnalyticsSummary, type MetricTotals, type PostAnalytics, type ProjectAnalytics, type PullResult, type SocialPlatform, completionOf, hookHoldOf } from '@cf/shared';
import { config, runsWorker } from '../../../platform/config';
import { PeriodicJobs } from '../../../platform/scheduler';
import { Errors } from '../../../platform/errors';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { ReadReplica } from '../../../platform/read-replica';
import { RealtimePublisher } from '../../../platform/realtime';
import type { AuthContext } from '../../auth/public';
import { AccountsService } from '../../publishing/public';

const DAY = 86_400_000;
/** A real post's snapshot for today is re-read at most this often by the background catch-up (API quotas). */
const REAL_REFRESH_MS = 6 * 3600_000;
/** Days a YouTube channel may stay disconnected before its statistics are deleted (policy limit: 30). */
export const YOUTUBE_UNAUTHORIZED_GRACE_DAYS = 7;
const dayStr = (d: Date) => d.toISOString().slice(0, 10);
const dayDate = (s: string) => new Date(`${s}T00:00:00.000Z`);
const addDays = (s: string, n: number) => dayStr(new Date(dayDate(s).getTime() + n * DAY));
const today = () => dayStr(new Date());
const ZERO: MetricTotals = { views: 0, likes: 0, comments: 0, shares: 0, watchTimeS: 0 };
const KEYS = ['views', 'likes', 'comments', 'shares', 'watchTimeS'] as const;
const add = (a: MetricTotals, b: MetricTotals): MetricTotals => ({ views: a.views + b.views, likes: a.likes + b.likes, comments: a.comments + b.comments, shares: a.shares + b.shares, watchTimeS: a.watchTimeS + b.watchTimeS });
const totalsOf = (s: AnalyticsSnapshot): MetricTotals => ({ views: s.views, likes: s.likes, comments: s.comments, shares: s.shares, watchTimeS: s.watchTimeS });
const er = (t: MetricTotals) => (t.views ? (t.likes + t.comments + t.shares) / t.views : 0);
const round = (n: number, d = 4) => Math.round(n * 10 ** d) / 10 ** d;

/**
 * FR-ANL-01..03. Platforms report lifetime totals; we store one snapshot per post per UTC day (unique, upserted, so
 * re-pulls never duplicate) for 30 days after publishing, and compute daily new numbers as differences.
 */
@Injectable()
export class AnalyticsService implements OnApplicationBootstrap, OnModuleDestroy {
  @Inject(PeriodicJobs) private readonly periodic!: PeriodicJobs;
  private timer?: NodeJS.Timeout;
  private running: Promise<unknown> | null = null;
  /** Read cache (60 s). Analytics only change when metrics are pulled, and every pull clears it. */
  private readonly cache = new Map<string, { at: number; value: Promise<unknown> }>();
  private cached<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < 60_000) return hit.value as Promise<T>;
    const value = fn().catch((e) => { this.cache.delete(key); throw e; });
    this.cache.set(key, { at: Date.now(), value });
    return value;
  }
  private invalidate(workspaceId?: string) {
    for (const k of [...this.cache.keys()]) if (!workspaceId || k.startsWith(`${workspaceId}|`)) this.cache.delete(k);
  }

  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsService,
    private readonly realtime: RealtimePublisher,
    private readonly replica: ReadReplica,
  ) {}

  onApplicationBootstrap() {
    if (!runsWorker) return;
    // The "nightly" pull: catch up every finished day that has no snapshot yet (also after downtime).
    this.periodic.every('analytics.catch-up', config.ANALYTICS_TICK_MS, () => this.catchUp());
    setTimeout(() => void this.periodic.run('analytics.catch-up'), 5_000).unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  // ───────────────────────── pulling ─────────────────────────

  private tracked(workspaceId?: string) {
    return this.prisma.post.findMany({
      where: { status: 'published', publishedAt: { gte: new Date(Date.now() - (ANALYTICS_TRACK_DAYS + 1) * DAY) }, externalPostId: { not: null }, ...(workspaceId ? { workspaceId } : {}) },
      include: { account: true },
    });
  }

  /** Snapshot one post for one day (upsert). Returns a skip reason when it can't. */
  private async pullOne(p: Post & { account: Awaited<ReturnType<PrismaService['socialAccount']['findUniqueOrThrow']>> }, day: string): Promise<string | null> {
    const pubDay = dayStr(p.publishedAt!);
    if (day < pubDay) return 'not published yet that day';
    if (day > addDays(pubDay, ANALYTICS_TRACK_DAYS)) return `tracking ended ${ANALYTICS_TRACK_DAYS} days after publishing`;
    // Real platforms report lifetime totals as of NOW, so only today's snapshot can be taken (no back-fill of past days).
    if (!p.account.simulated && day !== dayStr(new Date())) return 'the platform only reports current totals';
    const token = await this.accounts.accessToken(p.account);
    if (!token) return `${p.account.displayName} needs to be reconnected`;
    const m = await this.accounts.adapterFor(p.account).metrics({ ...this.accounts.ref(p.account), accessToken: token }, p.externalPostId!, new Date(dayDate(day).getTime() + DAY - 1));
    if (!m) {
      // docs/35 G18: deleted on the platform by someone else. Mark it so the calendar and reports stop treating it as live.
      await this.prisma.post.updateMany({ where: { id: p.id, status: 'published' }, data: { status: 'removed', version: { increment: 1 } } });
      return 'the post is no longer on the platform';
    }
    const r = m.rich ?? {};
    const data = {
      views: m.views, likes: m.likes, comments: m.comments, shares: m.shares, watchTimeS: m.watchTimeS, retention: m.retention ?? undefined, fetchedAt: new Date(),
      // docs/29 §9.1 (m2): null when the platform or the account's scopes do not report it.
      engagedViews: r.engagedViews ?? null, avgViewPct: r.avgViewPct ?? null, saves: r.saves ?? null, reach: r.reach ?? null, skipRate: r.skipRate ?? null, follows: r.follows ?? null,
    };
    await this.prisma.analyticsSnapshot.upsert({ where: { postId_day: { postId: p.id, day: dayDate(day) } }, create: { workspaceId: p.workspaceId, postId: p.id, day: dayDate(day), ...data }, update: data });
    await this.recomputeDeltas(p.id, day);
    return null;
  }

  /**
   * Stored daily changes for this day and every later one of the post (a late backfill changes the following change too).
   * Same rule as reading lifetime totals: the change since the previous snapshot, never negative.
   */
  private async recomputeDeltas(postId: string, day: string) {
    await this.prisma.$executeRaw`
      UPDATE analytics_snapshots a SET d_views = x.dv, d_likes = x.dl, d_comments = x.dc, d_shares = x.ds, d_watch_s = x.dw
      FROM (
        SELECT id, day,
          GREATEST(views - COALESCE(LAG(views) OVER w, 0), 0) dv, GREATEST(likes - COALESCE(LAG(likes) OVER w, 0), 0) dl,
          GREATEST(comments - COALESCE(LAG(comments) OVER w, 0), 0) dc, GREATEST(shares - COALESCE(LAG(shares) OVER w, 0), 0) ds,
          GREATEST(watch_time_s - COALESCE(LAG(watch_time_s) OVER w, 0), 0) dw
        FROM analytics_snapshots WHERE post_id = ${postId}::uuid WINDOW w AS (PARTITION BY post_id ORDER BY day)
      ) x
      WHERE a.id = x.id AND x.day >= ${day}::date`;
  }

  /**
   * Simulated posts: fill every missing finished day (publish day … yesterday). Real posts: take today's snapshot
   * (the platforms only report current totals). Idempotent; safe after downtime.
   */
  async catchUp(workspaceId?: string): Promise<{ snapshots: number }> {
    // One pull at a time in this process. A "Sync now" that arrives during the nightly catch-up waits for it and then
    // runs (it used to return 0 at once and pull nothing); a second nightly tick during a run is simply skipped.
    while (this.running) {
      if (!workspaceId) return { snapshots: 0 };
      await this.running.catch(() => undefined);
    }
    const run = this.catchUpOnce(workspaceId);
    this.running = run;
    try {
      return await run;
    } finally {
      if (this.running === run) this.running = null;
    }
  }

  private async catchUpOnce(workspaceId?: string): Promise<{ snapshots: number }> {
    let snapshots = 0;
    try {
      if (!workspaceId) await this.purgeUnauthorizedYouTube();
      const posts = await this.tracked(workspaceId);
      const yesterday = addDays(today(), -1);
      for (const p of posts) {
        // One post's failure (a platform hiccup, a revoked token) never stops the others.
        try {
          const snaps = await this.prisma.analyticsSnapshot.findMany({ where: { postId: p.id }, select: { day: true, fetchedAt: true } });
          if (!p.account.simulated) {
            // docs/29 B3: real platforms only report current lifetime totals, so the catch-up takes TODAY's snapshot
            // (refreshed at most every REAL_REFRESH_MS). Each day keeps the last totals read that day.
            const d = today();
            const mine = snaps.find((s) => dayStr(s.day) === d);
            if (d > addDays(dayStr(p.publishedAt!), ANALYTICS_TRACK_DAYS)) continue;
            if (mine && Date.now() - mine.fetchedAt.getTime() < REAL_REFRESH_MS) continue;
            if (!(await this.pullOne(p, d))) snapshots++;
            continue;
          }
          const have = new Set(snaps.map((s) => dayStr(s.day)));
          const last = [addDays(dayStr(p.publishedAt!), ANALYTICS_TRACK_DAYS), yesterday].sort()[0]!;
          for (let d = dayStr(p.publishedAt!); d <= last; d = addDays(d, 1)) {
            if (have.has(d)) continue;
            if (!(await this.pullOne(p, d))) snapshots++;
          }
        } catch (e) {
          logger.warn({ postId: p.id, err: (e as Error).message }, 'analytics pull failed for one post');
        }
      }
      if (snapshots) this.invalidate();
      if (snapshots) for (const ws of new Set(posts.map((p) => p.workspaceId))) this.realtime.workspace(ws, { type: 'analytics.updated', payload: { day: yesterday, at: new Date().toISOString() } });
    } catch (e) {
      logger.warn({ err: (e as Error).message }, 'analytics catch-up failed');
    }
    return { snapshots };
  }

  /**
   * YouTube API Services Developer Policies III.E.4: data from the API must be deleted within 30 days once the channel
   * owner revokes access or we can no longer verify it. A YouTube channel that has been disconnected, or has needed
   * reconnecting, for YOUTUBE_UNAUTHORIZED_GRACE_DAYS (7) loses its posts' statistics. Reconnecting within the grace
   * keeps them. Other platforms keep their statistics under the normal retention (docs/08 §4).
   */
  async purgeUnauthorizedYouTube(now = new Date()): Promise<number> {
    const before = new Date(now.getTime() - YOUTUBE_UNAUTHORIZED_GRACE_DAYS * DAY);
    const r = await this.prisma.analyticsSnapshot.deleteMany({
      where: { post: { platform: 'youtube', account: { platform: 'youtube', status: { in: ['disconnected', 'needs_reconnect'] }, updatedAt: { lt: before } } } },
    });
    if (r.count) { this.invalidate(); logger.info({ deleted: r.count }, 'deleted statistics of YouTube channels that are no longer authorized'); }
    return r.count;
  }

  /** "Sync now": catch up missing days, then (re)pull the given day (default today: a partial day, upserted again later). */
  async pull(a: AuthContext, day?: string): Promise<PullResult> {
    const d = day ?? today();
    if (d > today()) throw Errors.validation([{ path: ['day'], message: 'Pick today or an earlier day.' }]);
    await this.catchUp(a.workspaceId);
    const posts = await this.tracked(a.workspaceId);
    const skipped: PullResult['skipped'] = [];
    let snapshots = 0;
    for (const p of posts) {
      const why = await this.pullOne(p, d).catch((e: Error) => `the platform did not answer (${e.message})`);
      if (why) skipped.push({ postId: p.id, reason: why }); else snapshots++;
    }
    this.invalidate(a.workspaceId);
    this.realtime.workspace(a.workspaceId, { type: 'analytics.updated', payload: { day: d, posts: posts.length, at: new Date().toISOString() } });
    return { day: d, posts: posts.length, snapshots, skipped };
  }

  // ───────────────────────── reading ─────────────────────────

  /** Daily new numbers per post from its lifetime snapshots (the first snapshot counts in full). */
  private deltas(snaps: AnalyticsSnapshot[]) {
    const byPost = new Map<string, AnalyticsSnapshot[]>();
    for (const s of snaps) { const l = byPost.get(s.postId) ?? []; l.push(s); byPost.set(s.postId, l); }
    const out: { postId: string; day: string; d: MetricTotals }[] = [];
    for (const [postId, list] of byPost) {
      list.sort((x, y) => x.day.getTime() - y.day.getTime());
      let prev = ZERO;
      for (const s of list) {
        const t = totalsOf(s);
        out.push({ postId, day: dayStr(s.day), d: Object.fromEntries(KEYS.map((k) => [k, Math.max(0, t[k] - prev[k])])) as unknown as MetricTotals });
        prev = t;
      }
    }
    return out;
  }

  private async costs(projectIds: string[]) {
    if (!projectIds.length) return new Map<string, number>();
    const rows = await this.prisma.workflowRun.groupBy({ by: ['projectId'], where: { projectId: { in: projectIds } }, _sum: { costActual: true } });
    return new Map(rows.map((r) => [r.projectId, Number(r._sum.costActual ?? 0)]));
  }

  /** SQL filter on posts (alias p) for the summary. */
  private postFilter(a: AuthContext, q: AnalyticsQuery) {
    return Prisma.sql`p.workspace_id = ${a.workspaceId}::uuid AND p.status = 'published'${q.clientId ? Prisma.sql` AND p.client_id = ${q.clientId}::uuid` : Prisma.empty}${q.projectId ? Prisma.sql` AND p.project_id = ${q.projectId}::uuid` : Prisma.empty}${q.platform ? Prisma.sql` AND p.platform = ${q.platform}::"Platform"` : Prisma.empty}`;
  }

  /**
   * Daily new numbers (lifetime total minus the previous snapshot, never negative) computed in Postgres with LAG over
   * each post's history; only small grouped results leave the database (NFR-PERF-02: the old version pulled every
   * snapshot row through the ORM and grew with history).
   */
  private deltaCte(filter: Prisma.Sql, to: string, since?: string) {
    return Prisma.sql`d AS (
      SELECT a.post_id, a.day, a.d_views AS v, a.d_likes AS l, a.d_comments AS c, a.d_shares AS s, a.d_watch_s AS wt
      FROM analytics_snapshots a JOIN posts p ON p.id = a.post_id
      WHERE ${filter} AND a.day <= ${to}::date${since ? Prisma.sql` AND a.day >= ${since}::date` : Prisma.empty})`;
  }


  summary(a: AuthContext, q: AnalyticsQuery): Promise<AnalyticsSummary> {
    return this.cached(`${a.workspaceId}|summary|${q.range}|${q.clientId ?? ''}|${q.projectId ?? ''}|${q.platform ?? ''}|${new Date().toISOString().slice(0, 10)}`, () => this.computeSummary(a, q));
  }

  private async computeSummary(a: AuthContext, q: AnalyticsQuery): Promise<AnalyticsSummary> {
    const rdb = await this.replica.client(); // docs/29 §4.3: report reads may run on the read replica
    const n = q.range;
    const to = today();
    const from = addDays(to, -(n - 1));
    const prevFrom = addDays(from, -n);
    const filter = this.postFilter(a, q);
    const cte = this.deltaCte(filter, to, prevFrom);
    type G = { day: Date; platform: string; project_id: string; v: bigint; l: bigint; c: bigint; s: bigint; wt: bigint };
    const [posts, groups, active, top, cover] = await Promise.all([
      rdb.$queryRaw<{ id: string; project_id: string; client_id: string; platform: string }[]>`SELECT p.id, p.project_id, p.client_id, p.platform FROM posts p WHERE ${filter}`,
      rdb.$queryRaw<G[]>`WITH ${cte}
        SELECT d.day, p.platform, p.project_id, sum(d.v) v, sum(d.l) l, sum(d.c) c, sum(d.s) s, sum(d.wt) wt
        FROM d JOIN posts p ON p.id = d.post_id WHERE d.day >= ${prevFrom}::date GROUP BY d.day, p.platform, p.project_id`,
      rdb.$queryRaw<{ cur: number; prev: number }[]>`WITH ${cte}
        SELECT count(DISTINCT post_id) FILTER (WHERE day >= ${from}::date)::int AS cur, count(DISTINCT post_id) FILTER (WHERE day < ${from}::date AND day >= ${prevFrom}::date)::int AS prev FROM d`,
      rdb.$queryRaw<{ post_id: string; views: number; likes: number; comments: number; shares: number; watch_time_s: number }[]>`
        SELECT * FROM (SELECT DISTINCT ON (a.post_id) a.post_id, a.views, a.likes, a.comments, a.shares, a.watch_time_s
          FROM analytics_snapshots a JOIN posts p ON p.id = a.post_id WHERE ${filter} AND a.day <= ${to}::date ORDER BY a.post_id, a.day DESC) x
        ORDER BY views DESC LIMIT 10`,
      rdb.$queryRaw<{ last: Date | null; with_data: number }[]>`
        SELECT max(a.day) AS last, count(DISTINCT a.post_id)::int AS with_data FROM analytics_snapshots a JOIN posts p ON p.id = a.post_id WHERE ${filter}`,
    ]);
    const num = (x: bigint | number | null) => Number(x ?? 0);
    const totals = (rows: G[]): MetricTotals => rows.reduce((acc, r) => add(acc, { views: num(r.v), likes: num(r.l), comments: num(r.c), shares: num(r.s), watchTimeS: num(r.wt) }), ZERO);
    const cur = groups.filter((g) => dayStr(g.day) >= from);
    const prev = groups.filter((g) => dayStr(g.day) < from);
    const c = totals(cur), pv = totals(prev);
    const hasPrev = prev.length > 0;
    const projectIds = [...new Set(posts.map((p) => p.project_id))];
    const [cost, projects, clients, topPosts] = await Promise.all([
      this.costs(projectIds),
      rdb.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, title: true, clientId: true } }),
      rdb.client.findMany({ where: { id: { in: [...new Set(posts.map((p) => p.client_id))] } }, select: { id: true, name: true } }),
      rdb.post.findMany({ where: { id: { in: top.map((t) => t.post_id) } }, select: { id: true, projectId: true, clientId: true, platform: true, title: true, caption: true, permalink: true, publishedAt: true } }),
    ]);
    const totalCost = [...cost.values()].reduce((x, y) => x + y, 0);
    const kpi = (key: AnalyticsKpi['key'], label: string, value: number, previous: number | null): AnalyticsKpi => ({ key, label, value: round(value), previous: previous === null ? null : round(previous) });
    const kpis: AnalyticsKpi[] = [
      kpi('views', 'Views', c.views, hasPrev ? pv.views : null),
      kpi('likes', 'Likes', c.likes, hasPrev ? pv.likes : null),
      kpi('comments', 'Comments', c.comments, hasPrev ? pv.comments : null),
      kpi('shares', 'Shares', c.shares, hasPrev ? pv.shares : null),
      kpi('watchTimeH', 'Watch time (h)', c.watchTimeS / 3600, hasPrev ? pv.watchTimeS / 3600 : null),
      kpi('engagementRate', 'Engagement rate', er(c), hasPrev ? er(pv) : null),
      kpi('posts', 'Posts tracked', active[0]?.cur ?? 0, hasPrev ? active[0]?.prev ?? 0 : null),
      kpi('viewsPerUsd', 'Views per $', totalCost > 0 ? c.views / totalCost : 0, null),
    ];
    const days: string[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
    const platforms = [...new Set(posts.map((p) => p.platform as SocialPlatform))].sort();
    // Indexed once: a month of a 10k-video workspace is ~1k projects × 30 days of groups (NFR-PERF-02).
    const viewsByPlatformDay = new Map<string, number>();
    const curByProject = new Map<string, G[]>();
    for (const g of cur) {
      const k = `${g.platform}|${dayStr(g.day)}`;
      viewsByPlatformDay.set(k, (viewsByPlatformDay.get(k) ?? 0) + num(g.v));
      const l = curByProject.get(g.project_id);
      if (l) l.push(g); else curByProject.set(g.project_id, [g]);
    }
    const postsByProject = new Map<string, number>();
    for (const p of posts) postsByProject.set(p.project_id, (postsByProject.get(p.project_id) ?? 0) + 1);
    const series = platforms.map((pl) => ({ platform: pl, points: days.map((day) => ({ day, views: viewsByPlatformDay.get(`${pl}|${day}`) ?? 0 })) }));
    const clientById = new Map(clients.map((x) => [x.id, x]));
    const projectById = new Map(projects.map((x) => [x.id, x]));
    const name = (id: string) => clientById.get(id)?.name ?? '';
    const title = (id: string) => projectById.get(id)?.title ?? '';
    const topPostById = new Map(topPosts.map((x) => [x.id, x]));
    const topOut = top.flatMap((t) => {
      const p = topPostById.get(t.post_id);
      if (!p) return [];
      const tt: MetricTotals = { views: t.views, likes: t.likes, comments: t.comments, shares: t.shares, watchTimeS: t.watch_time_s };
      return [{ postId: p.id, projectId: p.projectId, projectTitle: title(p.projectId), clientName: name(p.clientId), platform: p.platform as SocialPlatform, title: p.title ?? p.caption.split('\n')[0]!.slice(0, 80), permalink: p.permalink, publishedAt: p.publishedAt!.toISOString(), totals: tt, engagementRate: round(er(tt)) }];
    });
    const campaigns = projectIds.map((pid) => {
      const t = totals(curByProject.get(pid) ?? []);
      const costUsd = round(cost.get(pid) ?? 0, 6);
      return { projectId: pid, projectTitle: title(pid), clientName: name(projectById.get(pid)?.clientId ?? ''), posts: postsByProject.get(pid) ?? 0, views: t.views, engagementRate: round(er(t)), costUsd, viewsPerUsd: costUsd > 0 ? round(t.views / costUsd, 2) : null };
    }).sort((x, y) => y.views - x.views);
    const pending = posts.length - (cover[0]?.with_data ?? 0);
    const lastPulled = cover[0]?.last ? dayStr(cover[0].last) : null;
    const note = !posts.length ? 'Nothing is published yet. Data appears the day after publishing.'
      : !lastPulled ? 'Data appears the day after publishing (or press Sync now).'
      : pending ? `${pending} recently published post${pending === 1 ? ' has' : 's have'} no data yet; it appears after the next daily pull.`
      : lastPulled < addDays(to, -1) ? `The latest data is from ${lastPulled}.` : null;
    return { range: n, from, to, kpis, series, top: topOut, campaigns, coverage: { trackedPosts: posts.length, lastPulledDay: lastPulled, pendingFirstPull: pending, note } };
  }

  async post(a: AuthContext, postId: string): Promise<PostAnalytics> {
    const p = await this.prisma.post.findFirst({ where: { id: postId, workspaceId: a.workspaceId } });
    if (!p) throw Errors.notFound('Post');
    const snaps = await this.prisma.analyticsSnapshot.findMany({ where: { postId }, orderBy: { day: 'asc' } });
    const last = snaps.at(-1);
    return {
      postId, platform: p.platform as SocialPlatform, publishedAt: p.publishedAt?.toISOString() ?? null,
      trackingUntil: p.publishedAt && p.status === 'published' ? addDays(dayStr(p.publishedAt), ANALYTICS_TRACK_DAYS) : null,
      days: snaps.map((s) => ({ day: dayStr(s.day), ...totalsOf(s), retention: (s.retention as number[] | null) ?? null })),
      totals: last ? totalsOf(last) : null, engagementRate: last ? round(er(totalsOf(last))) : null,
      attention: last ? (() => {
        const rich = { ...last, retention: (last.retention as number[] | null) ?? null };
        const hold = hookHoldOf(rich), done = completionOf(rich);
        return {
          engagedViews: last.engagedViews, hookHold: hold === null ? null : round(hold), completion: done === null ? null : round(done),
          saves: last.saves, reach: last.reach, follows: last.follows, retention: rich.retention,
        };
      })() : null,
    };
  }

  /** FR-ANL-03: what this video cost to make next to how it performs. */
  async project(a: AuthContext, projectId: string): Promise<ProjectAnalytics> {
    const pr = await this.prisma.project.findFirst({ where: { id: projectId, workspaceId: a.workspaceId } });
    if (!pr) throw Errors.notFound('Project');
    const posts = await this.prisma.post.findMany({ where: { projectId, status: 'published' }, include: { account: { select: { displayName: true } } } });
    const snaps = posts.length ? await this.prisma.analyticsSnapshot.findMany({ where: { postId: { in: posts.map((p) => p.id) } }, orderBy: { day: 'desc' } }) : [];
    const latest = (id: string) => snaps.find((s) => s.postId === id);
    const costUsd = round((await this.costs([projectId])).get(projectId) ?? 0, 6);
    const views = posts.reduce((s, p) => s + (latest(p.id)?.views ?? 0), 0);
    return {
      projectId, costUsd, views, viewsPerUsd: costUsd > 0 ? round(views / costUsd, 2) : null, costPer1kViews: views > 0 ? round((costUsd / views) * 1000, 4) : null,
      posts: posts.map((p) => { const s = latest(p.id); return { postId: p.id, platform: p.platform as SocialPlatform, accountName: p.account.displayName, permalink: p.permalink, publishedAt: p.publishedAt?.toISOString() ?? null, totals: s ? totalsOf(s) : null, engagementRate: s ? round(er(totalsOf(s))) : null }; }),
      lastPulledDay: snaps[0] ? dayStr(snaps[0].day) : null,
    };
  }

  /** Table view / export: one row per post per day (FR-ANL-02). */
  async csv(a: AuthContext, q: AnalyticsQuery) {
    const rdb = await this.replica.client(); // docs/29 §4.3: report reads may run on the read replica
    const from = addDays(today(), -(q.range - 1));
    const rows = await rdb.analyticsSnapshot.findMany({
      where: { workspaceId: a.workspaceId, day: { gte: dayDate(from) }, post: { ...(q.clientId ? { clientId: q.clientId } : {}), ...(q.projectId ? { projectId: q.projectId } : {}), ...(q.platform ? { platform: q.platform } : {}) } },
      include: { post: { select: { platform: true, title: true, permalink: true, externalPostId: true } } }, orderBy: [{ day: 'asc' }, { postId: 'asc' }],
    });
    const cell = (v: unknown) => { const s = String(v ?? ''); return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"` : s; };
    const head = 'day,post_id,platform,external_id,title,views,likes,comments,shares,watch_time_s,permalink';
    return [head, ...rows.map((r) => [dayStr(r.day), r.postId, r.post.platform, r.post.externalPostId, r.post.title, r.views, r.likes, r.comments, r.shares, r.watchTimeS, r.post.permalink].map(cell).join(','))].join('\n') + '\n';
  }

  /** Dashboard tile: new views in the last 30 days vs the 30 before (aggregated in SQL). */
  views30(workspaceId: string) {
    return this.cached(`${workspaceId}|views30|${new Date().toISOString().slice(0, 10)}`, () => this.computeViews30(workspaceId));
  }

  private async computeViews30(workspaceId: string) {
    const rdb = await this.replica.client(); // docs/29 §4.3: report reads may run on the read replica
    const to = today();
    const filter = Prisma.sql`p.workspace_id = ${workspaceId}::uuid AND p.status = 'published'`;
    const r = await rdb.$queryRaw<{ last30: bigint | null; previous30: bigint | null }[]>`WITH ${this.deltaCte(filter, to, addDays(to, -59))}
      SELECT sum(v) FILTER (WHERE day >= ${addDays(to, -29)}::date) AS last30, sum(v) FILTER (WHERE day >= ${addDays(to, -59)}::date AND day < ${addDays(to, -29)}::date) AS previous30 FROM d`;
    return { last30: Number(r[0]?.last30 ?? 0), previous30: Number(r[0]?.previous30 ?? 0) };
  }

}
