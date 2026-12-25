import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { Prisma, type ClientPlaybook, type Post } from '@prisma/client';
import {
  ANALYTICS_TRACK_DAYS, classifyHook, estimateSpeechMs, HOOK_TYPE_LABELS, HOOK_TYPES, METRIC_DEF_VERSION, OUTCOME_WINDOWS, PLAYBOOK_FEATURES, PLAYBOOK_MIN_PER_VALUE, PLAYBOOK_MIN_POSTS,
  type ContentGoal, type HookType, type OutcomeWindow, type PlaybookFeature, type PlaybookInsight, type PlaybookPatch, type PlaybookSuggestion, type PlaybookSummary, type PlaybookView, type SocialPlatform,
} from '@cf/shared';
import { config, publishSimulation, runsWorker } from '../../../platform/config';
import { Errors } from '../../../platform/errors';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { PeriodicJobs } from '../../../platform/scheduler';
import { settingsOf } from '../../../platform/videos';
import { AuditService } from '../../audit/public';
import type { AuthContext } from '../../auth/public';
import {
  BASELINE_POSTS, compositeScore, hashtagBucket, hookArms, hourBucket, lengthBucket, localTime, MIN_BASELINE, ratesOf, seeded, shrunkMean, thompsonPick, WEEKDAYS, type Arm, type Rates,
} from './stats';
import { HOOK_PRIORS, testObservations, type Basis } from './hook-score';

const DAY = 86_400_000;
const dayStr = (d: Date) => d.toISOString().slice(0, 10);
const dayDate = (s: string) => new Date(`${s}T00:00:00.000Z`);
const addDays = (s: string, n: number) => dayStr(new Date(dayDate(s).getTime() + n * DAY));
/** Days after the tracking period that a post is still looked at for outcomes. */
const GIVE_UP_DAYS = 3;
const MAX_INSIGHTS = 12;
const MIN_EFFECT = 0.1;
const PLATFORM_NAMES: Record<string, string> = { youtube: 'YouTube', instagram: 'Instagram', facebook: 'Facebook', tiktok: 'TikTok', threads: 'Threads', linkedin: 'LinkedIn', x: 'X' };
const fmt = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(1)}σ`;

interface Row { post_id: string; platform: string; score: number; hook_type: string | null; duration_ms: number | null; caption_style: string | null; music: string | null; video_mode: string | null; local_hour: number | null; weekday: number | null; hashtag_count: number | null }

/** The value of one feature for one learning row (null = unknown, not counted). */
function valueOf(r: Row, f: PlaybookFeature): string | null {
  switch (f) {
    case 'hookType': return r.hook_type;
    case 'length': return r.duration_ms == null ? null : lengthBucket(r.duration_ms);
    case 'captionStyle': return r.caption_style;
    case 'music': return r.music;
    case 'videoMode': return r.video_mode;
    case 'postHour': return r.local_hour == null ? null : hourBucket(r.local_hour);
    case 'weekday': return r.weekday == null ? null : WEEKDAYS[r.weekday] ?? null;
    case 'hashtags': return r.hashtag_count == null ? null : hashtagBucket(r.hashtag_count);
  }
}
function labelOf(f: PlaybookFeature, v: string): string {
  switch (f) {
    case 'hookType': return HOOK_TYPE_LABELS[v as HookType] ?? `${v} hooks`;
    case 'length': return `Videos ${v}`;
    case 'captionStyle': return `${v.replace(/_/g, ' ')} captions`;
    case 'music': return `${v} music`;
    case 'videoMode': return `${v} videos`;
    case 'postHour': return `Posting in the ${v}`;
    case 'weekday': return `Posting on ${v}`;
    case 'hashtags': return `${v} hashtags`;
  }
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The performance learning loop (docs/29 §9). Nightly on a worker: freeze each published post's numbers at 72 h, 7 d
 * and 30 d (scored against the same account's last 20 posts, weighted by the client's goal), record what was posted
 * and when, then rebuild each touched client's playbook: shrunken per-feature effects with minimum sample sizes, and
 * hook-type posteriors for Thompson sampling. The numbers come from SQL and these formulas, never from a model.
 */
@Injectable()
export class LearningService implements OnApplicationBootstrap {
  @Inject(PeriodicJobs) private readonly periodic!: PeriodicJobs;
  private running = false;

  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  onApplicationBootstrap() {
    if (!runsWorker) return;
    this.periodic.every('learning.nightly', config.LEARNING_TICK_MS, () => this.nightly());
  }

  /** Freeze every due outcome, then rebuild the playbooks of the clients that got new ones. */
  async nightly(now = new Date()): Promise<{ frozen: number; playbooks: number }> {
    if (this.running) return { frozen: 0, playbooks: 0 };
    this.running = true;
    try {
      const touched = await this.freezeDue(now);
      let playbooks = 0;
      for (const clientId of [...touched.keys()]) {
        try { if (await this.rebuild(clientId)) playbooks++; } catch (e) { logger.warn({ clientId, err: (e as Error).message }, 'playbook rebuild failed'); }
      }
      let frozen = 0;
      for (const n of [...touched.values()]) frozen += n;
      return { frozen, playbooks };
    } finally {
      this.running = false;
    }
  }

  // ───────────────────────── outcomes ─────────────────────────

  /**
   * Returns client id → number of outcomes frozen. Only posts that HAVE numbers near the window's end are selected
   * (so posts the platform never reported cannot crowd out the rest), oldest first so baselines are built in order.
   * Posts past the tracking period plus a grace are not looked at again.
   */
  async freezeDue(now = new Date()): Promise<Map<string, number>> {
    const touched = new Map<string, number>();
    const oldest = new Date(now.getTime() - (ANALYTICS_TRACK_DAYS + GIVE_UP_DAYS + 2) * DAY);
    for (const [window, hours] of Object.entries(OUTCOME_WINDOWS) as [OutcomeWindow, number][]) {
      const due = new Date(now.getTime() - hours * 3600_000);
      const slack = window === '30d' ? 3 : 1;
      for (let page = 0; page < 20; page++) {
        const ids = await this.prisma.$queryRaw<{ id: string }[]>`
          SELECT p.id FROM posts p
          WHERE p.status = 'published' AND p.published_at <= ${due} AND p.published_at >= ${oldest}
            AND NOT EXISTS (SELECT 1 FROM post_outcomes o WHERE o.post_id = p.id AND o."window" = ${window})
            AND EXISTS (SELECT 1 FROM analytics_snapshots a WHERE a.post_id = p.id
              AND a.day <= ((p.published_at AT TIME ZONE 'UTC') + make_interval(hours => ${hours}::int))::date
              AND a.day >= ((p.published_at AT TIME ZONE 'UTC') + make_interval(hours => ${hours}::int))::date - ${slack}::int)
          ORDER BY p.published_at, p.id LIMIT 500`;
        if (!ids.length) break;
        const posts = await this.prisma.post.findMany({ where: { id: { in: ids.map((r) => r.id) } }, orderBy: [{ publishedAt: 'asc' }, { id: 'asc' }] });
        let progressed = false;
        for (const p of posts) {
          try {
            if (await this.freezeOne(p, window, hours)) { progressed = true; touched.set(p.clientId, (touched.get(p.clientId) ?? 0) + 1); }
          } catch (e) {
            logger.warn({ postId: p.id, window, err: (e as Error).message }, 'freezing an outcome failed');
          }
        }
        if (ids.length < 500 || !progressed) break;
      }
    }
    return touched;
  }

  /** Freeze one post's numbers for one window. False = no numbers near the window yet. */
  async freezeOne(p: Post, window: OutcomeWindow, hours: number = OUTCOME_WINDOWS[window]): Promise<boolean> {
    if (!p.publishedAt) return false;
    const target = dayStr(new Date(p.publishedAt.getTime() + hours * 3600_000));
    const snap = await this.prisma.analyticsSnapshot.findFirst({
      where: { postId: p.id, day: { lte: dayDate(target), gte: dayDate(addDays(target, window === '30d' ? -3 : -1)) } },
      orderBy: { day: 'desc' },
    });
    if (!snap) return false;
    const client = await this.prisma.client.findUniqueOrThrow({ where: { id: p.clientId }, select: { contentGoal: true, timezone: true } });
    const goal = client.contentGoal as ContentGoal;
    const baseline = await this.prisma.postOutcome.findMany({
      where: { accountId: p.accountId, window, asOfDay: { lt: snap.day } }, orderBy: { asOfDay: 'desc' }, take: BASELINE_POSTS,
    });
    const m = { views: snap.views, likes: snap.likes, comments: snap.comments, shares: snap.shares, watchTimeS: snap.watchTimeS };
    const r = ratesOf({ ...m, engagedViews: snap.engagedViews, avgViewPct: snap.avgViewPct, saves: snap.saves, reach: snap.reach, skipRate: snap.skipRate, follows: snap.follows, retention: (snap.retention as number[] | null) ?? null });
    const score = compositeScore(r, baseline.map(toRates), goal);
    await this.prisma.postOutcome.createMany({
      data: [{
        workspaceId: p.workspaceId, clientId: p.clientId, accountId: p.accountId, postId: p.id, platform: p.platform, window, asOfDay: snap.day, ...m,
        engagementRate: r.engagementRate, shareRate: r.shareRate, watchPerView: r.watchPerView, score,
        engagedViews: snap.engagedViews, hookHold: r.hookHold ?? null, completion: r.completion ?? null, saveRate: r.saveRate ?? null, followRate: r.followRate ?? null, baselineN: baseline.length, goal, metricDef: METRIC_DEF_VERSION,
      }],
      skipDuplicates: true,
    });
    await this.recordFeatures(p, client.timezone);
    return true;
  }

  /** What was posted and when, written once per media version / post (docs/29 §9.2). */
  async recordFeatures(p: Post, timezone: string) {
    if (p.publishedAt) {
      const t = localTime(p.publishedAt, timezone);
      const tags = p.hashtags.length || (p.caption.match(/#[\p{L}\p{N}_]+/gu)?.length ?? 0);
      await this.prisma.postFeature.createMany({
        data: [{ postId: p.id, workspaceId: p.workspaceId, clientId: p.clientId, platform: p.platform, localHour: t.hour, weekday: t.weekday, timezone: t.zone, captionLen: p.caption.length, hashtagCount: tags, aiDisclosure: p.aiDisclosure }],
        skipDuplicates: true,
      });
    }
    if (await this.prisma.videoFeature.findUnique({ where: { mediaVersionId: p.mediaVersionId }, select: { mediaVersionId: true } })) return;
    const mv = await this.prisma.mediaVersion.findUnique({ where: { id: p.mediaVersionId } });
    if (!mv) return;
    const video = await this.prisma.video.findUnique({ where: { id: mv.videoId }, include: { project: true } });
    if (!video) return;
    const s = settingsOf(video.project, video);
    const before = { videoId: video.id, createdAt: { lte: mv.createdAt } };
    const [script, board, kit] = await Promise.all([
      this.prisma.script.findFirst({ where: { ...before, language: s.language }, orderBy: { version: 'desc' } }),
      this.prisma.storyboard.findFirst({ where: before, orderBy: { version: 'desc' }, include: { scenes: { select: { durationMs: true } } } }),
      this.prisma.brandKit.findUnique({ where: { clientId: video.clientId }, select: { captionStyle: true, musicStyle: true } }),
    ]);
    const scenes = board?.scenes.length ?? (Array.isArray(script?.scenes) ? (script!.scenes as unknown[]).length : null);
    await this.prisma.videoFeature.createMany({
      data: [{
        mediaVersionId: mv.id, workspaceId: mv.workspaceId, clientId: video.clientId, videoId: video.id,
        hookType: script ? script.hookType ?? classifyHook(script.hook) : null, hookTypeSource: script?.hookType ? 'script' : 'guessed',
        hookText: script?.hook ?? null, hookMs: script ? estimateSpeechMs(script.hook, script.language) : null,
        durationMs: mv.durationMs, sceneCount: scenes, avgShotMs: scenes ? Math.round(mv.durationMs / scenes) : null,
        videoMode: s.videoMode, captionStyle: video.captionStyle ?? kit?.captionStyle ?? 'karaoke', voice: s.voice, music: video.music ?? kit?.musicStyle ?? null,
        language: s.language, format: mv.format, promptVersion: script?.promptVersion ?? null, providerId: script?.providerId ?? null,
      }],
      skipDuplicates: true,
    });
  }

  /** The client's goal changed: re-score its frozen outcomes in order (the stored rates make this exact). */
  private async rescore(clientId: string, goal: ContentGoal) {
    const outs = await this.prisma.postOutcome.findMany({ where: { clientId }, orderBy: [{ asOfDay: 'asc' }, { id: 'asc' }] });
    for (const o of outs) {
      const baseline = await this.prisma.postOutcome.findMany({ where: { accountId: o.accountId, window: o.window, asOfDay: { lt: o.asOfDay } }, orderBy: { asOfDay: 'desc' }, take: BASELINE_POSTS });
      await this.prisma.postOutcome.update({ where: { id: o.id }, data: { goal, score: compositeScore(toRates(o), baseline.map(toRates), goal), baselineN: baseline.length } });
    }
  }

  // ───────────────────────── playbooks ─────────────────────────

  /**
   * Recompute the client's playbook. A new version is written only when something changed; a pinned playbook is
   * left alone unless `force`. Returns the new row, or null when nothing was written.
   */
  async rebuild(clientId: string, opts: { force?: boolean } = {}): Promise<ClientPlaybook | null> {
    const client = await this.prisma.client.findUnique({ where: { id: clientId }, select: { workspaceId: true, contentGoal: true } });
    if (!client) return null;
    const current = await this.current(clientId);
    if (current?.pinned && !opts.force) return null;
    // One outcome per post: the 7-day one when there is one (most complete while still fresh), else 30 d, else 72 h.
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT DISTINCT ON (o.post_id) o.post_id, o.platform, o.score, vf.hook_type, vf.duration_ms, vf.caption_style, vf.music, vf.video_mode, pf.local_hour, pf.weekday, pf.hashtag_count
      FROM post_outcomes o JOIN posts p ON p.id = o.post_id
      LEFT JOIN video_features vf ON vf.media_version_id = p.media_version_id
      LEFT JOIN post_features pf ON pf.post_id = o.post_id
      WHERE o.client_id = ${clientId}::uuid AND o.baseline_n >= ${MIN_BASELINE}
      ORDER BY o.post_id, CASE o."window" WHEN '7d' THEN 0 WHEN '30d' THEN 1 ELSE 2 END`;
    const [{ pending }] = await this.prisma.$queryRaw<{ pending: number }[]>`
      SELECT count(*)::int AS pending FROM posts p WHERE p.client_id = ${clientId}::uuid AND p.status = 'published'
        AND NOT EXISTS (SELECT 1 FROM post_outcomes o WHERE o.post_id = p.id)`;
    const goal = client.contentGoal as ContentGoal;
    const ready = rows.length >= PLAYBOOK_MIN_POSTS;
    const insights = ready ? this.insights(rows) : [];
    // docs/38 §3.7: decided Hook lab tests teach the hook arms too (not the per-feature insights or the sample size).
    const arms = hookArms([...rows.map((r) => ({ hookType: r.hook_type, score: r.score })), ...(await this.hookTestRows(clientId))]);
    const status = ready ? 'ready' : 'not_enough_data';
    if (current && current.status === status && current.goal === goal && current.sampleSize === rows.length && current.pending === pending
      && stable(current.insights) === stable(insights) && stable(current.arms) === stable(arms)) return null;
    return this.writeVersion(clientId, client.workspaceId, current, {
      status, goal, sampleSize: rows.length, pending, insights: insights as unknown as Prisma.InputJsonValue, arms: arms as unknown as Prisma.InputJsonValue,
      notes: current?.notes ?? null, pinned: false, editedBy: current?.editedBy ?? null, editedAt: current?.editedAt ?? null,
      // The last summary stays, marked as written for its own version (the UI says the numbers have moved).
      summary: (current?.summary as Prisma.InputJsonValue | null | undefined) ?? Prisma.DbNull,
    });
  }

  private insights(rows: Row[]): PlaybookInsight[] {
    const platforms = [...new Set(rows.map((r) => r.platform))].filter((pl) => rows.filter((r) => r.platform === pl).length >= PLAYBOOK_MIN_POSTS);
    // Per platform only when the client posts on more than one; otherwise "all" already is that platform.
    const scopes: (SocialPlatform | 'all')[] = ['all', ...(platforms.length > 1 || new Set(rows.map((r) => r.platform)).size > 1 ? platforms as SocialPlatform[] : [])];
    const out: PlaybookInsight[] = [];
    for (const scope of scopes) {
      const set = scope === 'all' ? rows : rows.filter((r) => r.platform === scope);
      for (const f of PLAYBOOK_FEATURES) {
        const groups = new Map<string, number[]>();
        for (const r of set) { const v = valueOf(r, f); if (v != null) groups.set(v, [...(groups.get(v) ?? []), r.score]); }
        if (groups.size < 2) continue; // one value only: nothing to compare against
        for (const [v, scores] of groups) {
          if (scores.length < PLAYBOOK_MIN_PER_VALUE) continue;
          const effect = Math.round(shrunkMean(scores) * 100) / 100;
          if (Math.abs(effect) < MIN_EFFECT) continue;
          const label = cap(labelOf(f, v));
          const where = scope === 'all' ? '' : ` on ${PLATFORM_NAMES[scope] ?? scope}`;
          out.push({ feature: f, value: v, label, platform: scope, effect, n: scores.length, text: `${label}: ${fmt(effect)}${where} (n=${scores.length})` });
        }
      }
    }
    return out.sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect) || b.n - a.n).slice(0, MAX_INSIGHTS);
  }

  private current(clientId: string) {
    return this.prisma.clientPlaybook.findFirst({ where: { clientId }, orderBy: { version: 'desc' } });
  }

  private async writeVersion(clientId: string, workspaceId: string, current: ClientPlaybook | null, data: Omit<Prisma.ClientPlaybookUncheckedCreateInput, 'clientId' | 'workspaceId' | 'version'>) {
    // Unique (client_id, version): a concurrent rebuild loses the race and simply retries on the newer version.
    for (let attempt = 0; attempt < 3; attempt++) {
      const latest = attempt === 0 ? current : await this.current(clientId);
      try {
        return await this.prisma.clientPlaybook.create({ data: { ...data, clientId, workspaceId, version: (latest?.version ?? 0) + 1 } });
      } catch (e) {
        if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
      }
    }
    throw Errors.conflict('The playbook changed while it was being saved. Try again.');
  }

  private async client(a: AuthContext, clientId: string) {
    const c = await this.prisma.client.findFirst({ where: { id: clientId, workspaceId: a.workspaceId }, select: { id: true, contentGoal: true } });
    if (!c) throw Errors.notFound('Client');
    return c;
  }

  async view(a: AuthContext, clientId: string): Promise<PlaybookView> {
    const c = await this.client(a, clientId);
    const pb = await this.current(clientId);
    return this.toView(clientId, c.contentGoal as ContentGoal, pb, `${clientId}|${dayStr(new Date())}`);
  }

  /** Rebuild now (the nightly job does this by itself); a pinned playbook is rebuilt too, and stays pinned only if asked again. */
  async refresh(a: AuthContext, clientId: string): Promise<PlaybookView> {
    await this.client(a, clientId);
    await this.freezeDue();
    const before = await this.current(clientId);
    const row = await this.rebuild(clientId, { force: true });
    if (row) await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'playbook.refresh', targetType: 'client', targetId: clientId, before: before ? { version: before.version, pinned: before.pinned } : null, after: { version: row.version, status: row.status, sampleSize: row.sampleSize }, ip: a.ip });
    return this.view(a, clientId);
  }

  async patch(a: AuthContext, clientId: string, input: PlaybookPatch): Promise<PlaybookView> {
    const c = await this.client(a, clientId);
    if (input.goal && input.goal !== c.contentGoal) {
      await this.prisma.client.update({ where: { id: clientId }, data: { contentGoal: input.goal } });
      await this.rescore(clientId, input.goal);
    }
    let cur = await this.current(clientId);
    if (input.goal && input.goal !== c.contentGoal) cur = (await this.rebuild(clientId, { force: true })) ?? cur;
    if (!cur) cur = await this.rebuild(clientId, { force: true });
    if (input.notes !== undefined || input.pinned !== undefined) {
      cur = await this.prisma.clientPlaybook.update({
        where: { id: cur!.id },
        data: { ...(input.notes !== undefined ? { notes: input.notes || null } : {}), ...(input.pinned !== undefined ? { pinned: input.pinned } : {}), editedBy: a.userId, editedAt: new Date() },
      });
    }
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'playbook.update', targetType: 'client', targetId: clientId, before: { goal: c.contentGoal }, after: { goal: input.goal, pinned: input.pinned, notesChanged: input.notes !== undefined }, ip: a.ip });
    return this.view(a, clientId);
  }

  private toView(clientId: string, goal: ContentGoal, pb: ClientPlaybook | null, seed: string): PlaybookView {
    const arms = (pb?.arms as unknown as Arm[] | undefined) ?? [];
    return {
      clientId, goal,
      status: (pb?.status as PlaybookView['status']) ?? 'not_enough_data',
      version: pb?.version ?? 0, sampleSize: pb?.sampleSize ?? 0, pending: pb?.pending ?? 0,
      insights: (pb?.insights as unknown as PlaybookInsight[] | undefined) ?? [],
      suggestion: pb?.status === 'ready' && arms.length ? suggest(arms, seed) : null,
      notes: pb?.notes ?? null, pinned: pb?.pinned ?? false, summary: (pb?.summary as unknown as PlaybookSummary | null) ?? null,
      generatedAt: pb?.generatedAt.toISOString() ?? null, editedAt: pb?.editedAt?.toISOString() ?? null,
    };
  }

  /**
   * docs/29 §9.3: the playbook as context for the script writer. Null when there is nothing to say yet. The lines are
   * advice only: brand rules, banned words and fact checks always win, and the writer is told so.
   */
  /**
   * docs/29 §9.3: stores the insight-summariser's prose on the playbook version it was written for. Refused (409) when
   * the playbook moved on meanwhile, so a summary never sits next to numbers it did not see.
   */
  async saveSummary(a: AuthContext, clientId: string, forVersion: number, summary: Omit<PlaybookSummary, 'forVersion' | 'generatedAt'>): Promise<PlaybookView> {
    const c = await this.client(a, clientId);
    const full: PlaybookSummary = { ...summary, forVersion, generatedAt: new Date().toISOString() };
    const r = await this.prisma.clientPlaybook.updateMany({ where: { clientId, workspaceId: a.workspaceId, version: forVersion }, data: { summary: full as unknown as Prisma.InputJsonValue } });
    const pb = await this.current(clientId);
    if (!r.count || pb?.version !== forVersion) throw Errors.conflict('The playbook changed while the summary was being written. Try again.');
    return this.toView(clientId, c.contentGoal as ContentGoal, pb, `${clientId}|${dayStr(new Date())}`);
  }

  /** docs/29 §8.2: the learning-loop prior for content intelligence (a suggested hook and the best-performing length). */
  async hints(clientId: string, seed: string): Promise<{ hookType: HookType | null; lengthBucket: string | null }> {
    const pb = await this.current(clientId);
    if (!pb || pb.status !== 'ready') return { hookType: null, lengthBucket: null };
    const best = (pb.insights as unknown as PlaybookInsight[]).filter((i) => i.platform === 'all' && i.feature === 'length' && i.effect > 0).sort((a, b) => b.effect - a.effect)[0];
    return { hookType: suggest(pb.arms as unknown as Arm[], seed).hookType, lengthBucket: best?.value ?? null };
  }

  async contextFor(clientId: string, seed: string): Promise<{ lines: string[]; hookType: HookType | null; experiment: boolean } | null> {
    const pb = await this.current(clientId);
    if (!pb) return null;
    const insights = (pb.insights as unknown as PlaybookInsight[]).filter((i) => i.platform === 'all');
    const s = pb.status === 'ready' ? suggest(pb.arms as unknown as Arm[], seed) : null;
    const lines = [
      ...insights.filter((i) => i.effect > 0).slice(0, 3).map((i) => `Worked well: ${i.text}`),
      ...insights.filter((i) => i.effect < 0).slice(0, 2).map((i) => `Worked less well: ${i.text}`),
      ...(pb.notes ? [`Team notes: ${pb.notes}`] : []),
    ];
    if (!lines.length && !s) return null;
    return { lines, hookType: s?.hookType ?? null, experiment: s?.experiment ?? false };
  }

  /**
   * docs/38 §3.5 Autopilot best-time tip: the client's scored posts published since `since`, grouped by the local hour
   * of publishing in `timeZone` (one outcome per post: 7 d, else 30 d, else 72 h; only posts with a baseline). Per hour:
   * posts, the shrunken mean score (small hours pulled toward 0), the average views and the average minute.
   */
  async postingHours(clientId: string, timeZone: string, since: Date): Promise<{ sample: number; hours: { hour: number; n: number; mean: number; views: number; minute: number }[] }> {
    const rows = await this.prisma.$queryRaw<{ score: number; views: number; published_at: Date }[]>`
      SELECT DISTINCT ON (o.post_id) o.score, o.views, p.published_at
      FROM post_outcomes o JOIN posts p ON p.id = o.post_id
      WHERE o.client_id = ${clientId}::uuid AND o.baseline_n >= ${MIN_BASELINE} AND p.published_at IS NOT NULL AND p.published_at >= ${since}
      ORDER BY o.post_id, CASE o."window" WHEN '7d' THEN 0 WHEN '30d' THEN 1 ELSE 2 END`;
    const groups = new Map<number, { scores: number[]; views: number[]; minutes: number[] }>();
    for (const r of rows) {
      const at = new Date(r.published_at);
      const { hour } = localTime(at, timeZone);
      const minute = Number(new Intl.DateTimeFormat('en-US', { timeZone: localTime(at, timeZone).zone, minute: 'numeric' }).format(at)) % 60;
      const g = groups.get(hour) ?? { scores: [], views: [], minutes: [] };
      g.scores.push(r.score); g.views.push(r.views); g.minutes.push(minute);
      groups.set(hour, g);
    }
    const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
    const hours = [...groups.entries()].map(([hour, g]) => ({ hour, n: g.scores.length, mean: Math.round(shrunkMean(g.scores) * 1000) / 1000, views: avg(g.views), minute: avg(g.minutes) }))
      .sort((a, b) => a.hour - b.hour);
    return { sample: rows.length, hours };
  }

  // ───────────────────────── Hook lab (docs/38 §3.7) ─────────────────────────

  /**
   * Observations from the client's decided Hook lab tests, one per variant (testObservations). Simulated tests count
   * only where publishing itself is simulated (dev, tests), so generated numbers never steer a real client's playbook.
   */
  private async hookTestRows(clientId: string): Promise<{ hookType: string; score: number }[]> {
    const tests = await this.prisma.hookTest.findMany({ where: { clientId, status: 'decided', ...(publishSimulation ? {} : { simulated: false }) }, select: { metrics: true } });
    return tests.flatMap((t) => testObservations((t.metrics as unknown as { hookType: string; views: number; hold3s: number }[] | null) ?? []));
  }

  /** Hook-type arms over the whole workspace (one outcome per post, like rebuild), for clients without their own results. */
  private async workspaceArms(workspaceId: string): Promise<Arm[]> {
    const rows = await this.prisma.$queryRaw<{ score: number; hook_type: string | null }[]>`
      SELECT DISTINCT ON (o.post_id) o.score, vf.hook_type
      FROM post_outcomes o JOIN posts p ON p.id = o.post_id
      LEFT JOIN video_features vf ON vf.media_version_id = p.media_version_id
      WHERE o.workspace_id = ${workspaceId}::uuid AND o.baseline_n >= ${MIN_BASELINE}
      ORDER BY o.post_id, CASE o."window" WHEN '7d' THEN 0 WHEN '30d' THEN 1 ELSE 2 END`;
    return hookArms(rows.map((r) => ({ hookType: r.hook_type, score: r.score })));
  }

  /**
   * docs/38 §3.7: the base of a Hook lab score per hook type: the client's own arm (shrunken mean of its scored posts and
   * decided tests) when it has any, else the workspace's, else a small starting prior.
   */
  async hookBasis(workspaceId: string, clientId: string): Promise<Record<HookType, Basis>> {
    const pb = await this.current(clientId);
    const mine = (pb?.arms as unknown as Arm[] | undefined) ?? [];
    let ws: Arm[] | null = null;
    const out = {} as Record<HookType, Basis>;
    for (const h of HOOK_TYPES) {
      const c = mine.find((a) => a.hookType === h);
      if (c && c.n > 0) { out[h] = { source: 'client', n: c.n, mean: c.mean }; continue; }
      ws ??= await this.workspaceArms(workspaceId);
      const w = ws.find((a) => a.hookType === h);
      out[h] = w && w.n > 0 ? { source: 'workspace', n: w.n, mean: w.mean } : { source: 'prior', n: 0, mean: HOOK_PRIORS[h] };
    }
    return out;
  }

  /**
   * docs/38 §3.7: a Hook lab winner. The video's newest master render gets its features with the winning opening
   * (hook_type_source = hook_lab), written or corrected; then the client's playbook is rebuilt so the decided test
   * reaches the hook arms (no PostOutcome is invented: real posts keep their real outcomes).
   */
  async recordHookWinner(w: HookWinner): Promise<{ featureFor: string | null; playbookVersion: number | null }> {
    const mv = await this.prisma.mediaVersion.findFirst({ where: { videoId: w.videoId, workspaceId: w.workspaceId, master: true }, orderBy: { version: 'desc' } });
    let featureFor: string | null = null;
    if (mv) {
      const data = { hookText: w.hookText, hookType: w.hookType, hookTypeSource: 'hook_lab', hookMs: estimateSpeechMs(w.hookText, w.language) };
      const r = await this.prisma.videoFeature.updateMany({ where: { mediaVersionId: mv.id }, data });
      if (!r.count) {
        const video = await this.prisma.video.findUniqueOrThrow({ where: { id: w.videoId }, include: { project: true } });
        const s = settingsOf(video.project, video);
        await this.prisma.videoFeature.createMany({
          data: [{ mediaVersionId: mv.id, workspaceId: w.workspaceId, clientId: w.clientId, videoId: w.videoId, ...data, durationMs: mv.durationMs, videoMode: s.videoMode, voice: s.voice, language: s.language, format: mv.format }],
          skipDuplicates: true,
        });
      }
      featureFor = mv.id;
    }
    // Not forced: a pinned playbook stays as the team left it (the arms catch up when it is unpinned).
    const pb = await this.rebuild(w.clientId).catch((e) => { logger.warn({ clientId: w.clientId, err: (e as Error).message }, 'playbook rebuild after a hook test failed'); return null; });
    return { featureFor, playbookVersion: pb?.version ?? (await this.current(w.clientId))?.version ?? null };
  }
}

// ───────────────────────── Hook lab (docs/38 §3.7) ─────────────────────────

export interface HookWinner { workspaceId: string; clientId: string; videoId: string; hookText: string; hookType: HookType; language: string }

/** JSON with sorted keys: jsonb does not keep key order, so plain JSON.stringify would see every row as changed. */
function stable(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
}

function toRates(o: Rates): Rates {
  return { views: o.views, engagementRate: o.engagementRate, shareRate: o.shareRate, watchPerView: o.watchPerView, hookHold: o.hookHold ?? null, completion: o.completion ?? null, saveRate: o.saveRate ?? null, followRate: o.followRate ?? null };
}

function suggest(arms: Arm[], seed: string): PlaybookSuggestion {
  const pick = thompsonPick(arms, seeded(seed));
  const arm = arms.find((x) => x.hookType === pick.hookType)!;
  const label = HOOK_TYPE_LABELS[pick.hookType];
  const reason = pick.experiment
    ? `Testing ${label.toLowerCase()} (${arm.n ? `only ${arm.n} post${arm.n === 1 ? '' : 's'} so far` : 'not tried yet'}) so the playbook keeps learning.`
    : `${label} have done best for this client so far (${fmt(arm.mean)}, n=${arm.n}).`;
  return { hookType: pick.hookType, experiment: pick.experiment, reason };
}

