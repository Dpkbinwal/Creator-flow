import { createHash } from 'crypto';
import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleInit } from '@nestjs/common';
import { Prisma, type Competitor, type CompetitorPost } from '@prisma/client';
import {
  IDEA_FORMATS, MAX_COMPETITORS_PER_CLIENT, OUTLIER_MIN_POSTS, OUTLIER_WINDOW_POSTS, RADAR_POLL_HOURS, RADAR_TOPICS, StepError,
  type AddCompetitorBody, type CompetitorPlatform, type CompetitorPostView, type CompetitorStatus, type CompetitorView,
  type OpportunityCitation, type RadarTakeBody, type RadarTakeResult, type RadarTopic, type RadarView, type RadarWhy,
} from '@cf/shared';
import { aiSimulation, config, runsWorker } from '../../../platform/config';
import { AppError, Errors } from '../../../platform/errors';
import { InteractiveJobs } from '../../../platform/interactive';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { RealtimePublisher, type RealtimeEvent } from '../../../platform/realtime';
import { PeriodicJobs } from '../../../platform/scheduler';
import { AiBudget, AiGateway, GateRequired, type CallScope } from '../../ai-gateway/public';
import { AuditService } from '../../audit/public';
import { Policy, type AuthContext } from '../../auth/public';
import { plainFetchError } from './fetch-errors';
import { clampInt, formatFor, median, normaliseHandle, outliers, simulatedPosts, sourcesLabel, topicTrend, whyPrompt, whyRule, whyTags, type WhyInput } from './radar';
import { recentUploads, resolveChannel, videoStats } from './radar-youtube';

const DAY = 86_400_000;
const POLL_MS = RADAR_POLL_HOURS * 3600_000;
const REFRESH_JOB = 'intel.radarRefresh';
/** Posts kept per competitor (older ones are pruned unless an idea was taken from them). */
const KEEP_POSTS = 60;
/** "Why it worked" notes written per competitor per read (the rest follow on the next read). */
const WHYS_PER_POLL = 5;
const FAILS_BEFORE_ERROR = 3;
const OUTLIER_DAYS = 30;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const oppKey = (id: string) => `radar:opportunity:${id}`;
const postKey = (id: string) => `radar:post:${id}`;

type CompetitorWithPosts = Competitor & { posts: CompetitorPost[]; _count: { posts: number } };

/**
 * docs/38 §3.6 Trend and competitor radar, in the intel module:
 * - rising topics = the client's open intel opportunities, fastest-growing first, with a 7-day mention sparkline;
 * - competitor watch = public posts of the competitors the team adds. YouTube is read through the Data API (channel →
 *   uploads → statistics) when a key is set; in simulation, or without a key, deterministic sample posts stand in and
 *   are flagged `simulated` everywhere. Instagram, Facebook and Threads have no public API for another account's
 *   stats, so those competitors are stored as "manual" (not tracked yet) outside simulation;
 * - an outlier beats 1.5× the channel's median over its latest 30 posts (5 minimum); "why it worked" is one gateway
 *   JSON call per outlier on a worker (periodic read or the interactive lane, never in an HTTP request), cached on the post;
 * - "Make our take" writes one ContentIdea per topic or post into a project's backlog (idempotent by source key).
 */
@Injectable()
export class RadarService implements OnModuleInit, OnApplicationBootstrap {
  @Inject(PeriodicJobs) private readonly periodic!: PeriodicJobs;
  @Inject(InteractiveJobs) private readonly jobs!: InteractiveJobs;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly gateway: AiGateway,
    private readonly budget: AiBudget,
    private readonly realtime: RealtimePublisher,
  ) {}

  onModuleInit() {
    this.jobs.register<{ a: AuthContext; id: string }>(REFRESH_JOB, (d) => this.refreshNow(d.a, d.id));
  }

  onApplicationBootstrap() {
    if (!runsWorker) return;
    this.periodic.every('intel.radar', POLL_MS, () => this.tick());
  }

  // ───────────────────────── reads ─────────────────────────

  async radar(a: AuthContext, clientId: string): Promise<RadarView> {
    Policy.assert(a, 'radar.read');
    const db = this.prisma.tenant(a.workspaceId);
    const client = await db.client.findFirst({ where: { id: clientId }, select: { id: true } });
    if (!client) throw Errors.notFound('Client');
    const project = await db.project.findFirst({ where: { clientId, status: { not: 'archived' } }, orderBy: { updatedAt: 'desc' }, select: { id: true, title: true } });
    const [topics, rows] = await Promise.all([
      this.topics(a.workspaceId, clientId),
      db.competitor.findMany({
        where: { clientId }, orderBy: { createdAt: 'asc' },
        include: { posts: { orderBy: { publishedAt: 'desc' }, take: OUTLIER_WINDOW_POSTS }, _count: { select: { posts: true } } },
      }) as Promise<CompetitorWithPosts[]>,
    ]);
    const competitors = rows.map((c) => toCompetitorView(c));
    return {
      clientId, projectId: project?.id ?? null, projectTitle: project?.title ?? null, simulated: competitors.some((c) => c.simulated),
      pollEveryHours: RADAR_POLL_HOURS, topics, competitors,
    };
  }

  /**
   * The client's rising topics: open opportunities (and ones already taken here), by velocity then score. The sparkline
   * is the running total of the topic's mentions (its items' publish or fetch dates) over the last 7 days; there is no
   * per-opportunity score history, so mention dates are the honest signal of growth.
   */
  private async topics(workspaceId: string, clientId: string): Promise<RadarTopic[]> {
    const db = this.prisma.tenant(workspaceId);
    const opps = await db.intelOpportunity.findMany({
      where: { clientId, status: { in: ['new', 'used'] } }, orderBy: [{ velocity: 'desc' }, { score: 'desc' }, { lastSeenAt: 'desc' }], take: 40,
    });
    if (!opps.length) return [];
    const taken = await db.contentIdea.findMany({ where: { sourceKey: { in: opps.map((o) => oppKey(o.id)) }, rank: 1 }, select: { id: true, sourceKey: true } });
    const takenBy = new Map(taken.map((t) => [t.sourceKey.slice('radar:opportunity:'.length), t.id]));
    const list = opps.filter((o) => o.status === 'new' || takenBy.has(o.id)).slice(0, RADAR_TOPICS);
    const ids = [...new Set(list.flatMap((o) => o.itemIds))];
    const items = ids.length
      ? await this.prisma.$queryRaw<{ id: string; at: Date; source: string }[]>`
          SELECT i.id, COALESCE(i.published_at, i.fetched_at) AS at, s.title AS source
          FROM intel_items i JOIN intel_sources s ON s.id = i.source_id
          WHERE i.client_id = ${clientId}::uuid AND i.workspace_id = ${workspaceId}::uuid AND i.id = ANY(${ids}::uuid[])`
      : [];
    const byId = new Map(items.map((i) => [i.id, i]));
    const now = new Date();
    return list.map((o) => {
      const mine = o.itemIds.map((id) => byId.get(id)).filter((x): x is { id: string; at: Date; source: string } => !!x);
      const trend = topicTrend(mine.map((i) => new Date(i.at)), now);
      const cites = (Array.isArray(o.citations) ? o.citations : []) as unknown as OpportunityCitation[];
      const link = cites.find((c) => c?.url && /^https?:\/\//.test(c.url))?.url ?? null;
      return {
        id: o.id, title: o.title, angle: o.angle, sourcesLabel: sourcesLabel(mine.map((i) => i.source)), points: trend.points, upPct: trend.upPct,
        mentions: o.mentions, score: o.score, velocity: o.velocity, url: link, takenIdeaId: takenBy.get(o.id) ?? null,
      };
    });
  }

  // ───────────────────────── competitors ─────────────────────────

  private async competitor(a: AuthContext, id: string): Promise<Competitor> {
    const c = await this.prisma.tenant(a.workspaceId).competitor.findFirst({ where: { id } });
    if (!c) throw Errors.notFound('Competitor');
    return c;
  }

  /** Adds a competitor and reads it at once (on a worker). A YouTube channel that cannot be found is refused here. */
  async add(a: AuthContext, clientId: string, input: AddCompetitorBody): Promise<CompetitorView> {
    Policy.assert(a, 'radar.manage');
    const db = this.prisma.tenant(a.workspaceId);
    const client = await db.client.findFirst({ where: { id: clientId }, select: { id: true, archivedAt: true } });
    if (!client) throw Errors.notFound('Client');
    if (client.archivedAt) throw Errors.conflict('This client is archived.');
    if ((await db.competitor.count({ where: { clientId } })) >= MAX_COMPETITORS_PER_CLIENT) {
      throw Errors.validation([{ path: ['handle'], message: `A client can watch up to ${MAX_COMPETITORS_PER_CLIENT} competitors. Remove one first.` }]);
    }
    const n = normaliseHandle(input.platform, input.handle);
    let row: Competitor;
    try {
      row = await db.competitor.create({
        data: {
          workspaceId: a.workspaceId, clientId, platform: input.platform, handle: n.handle, url: n.url, externalId: n.channelId,
          name: clip(input.name ?? n.handle, 80), status: 'active', createdBy: a.userId,
        },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw Errors.conflict('This client already watches that account.');
      throw e;
    }
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'radar.competitor.add', targetType: 'competitor', targetId: row.id, after: { clientId, platform: input.platform, handle: n.handle }, ip: a.ip });
    try {
      return await this.jobs.run<CompetitorView>(REFRESH_JOB, { a, id: row.id });
    } catch (e) {
      // The first read failed for a reason the team must fix (a channel that does not exist): nothing is kept.
      if (e instanceof AppError && e.status === 400) await db.competitor.delete({ where: { id: row.id } }).catch(() => undefined);
      throw e;
    }
  }

  /** "Refresh": read the competitor again now, on a worker (it may write "why it worked" notes, an AI call). */
  async refresh(a: AuthContext, id: string): Promise<CompetitorView> {
    Policy.assert(a, 'radar.manage');
    await this.competitor(a, id);
    return this.jobs.run<CompetitorView>(REFRESH_JOB, { a, id });
  }

  /** Worker side of add and refresh. A first read that cannot find a YouTube channel is a 400 (add removes the row). */
  async refreshNow(a: AuthContext, id: string): Promise<CompetitorView> {
    Policy.assert(a, 'radar.manage');
    const c = await this.competitor(a, id);
    const error = await this.poll(c);
    if (error && !c.lastPolledAt) throw Errors.validation([{ path: ['handle'], message: error }]);
    return this.view(a.workspaceId, id);
  }

  async remove(a: AuthContext, id: string): Promise<void> {
    Policy.assert(a, 'radar.manage');
    const c = await this.competitor(a, id);
    await this.prisma.tenant(a.workspaceId).competitor.delete({ where: { id } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'radar.competitor.remove', targetType: 'competitor', targetId: id, before: { clientId: c.clientId, platform: c.platform, handle: c.handle }, ip: a.ip });
  }

  private async view(workspaceId: string, id: string): Promise<CompetitorView> {
    const c = await this.prisma.tenant(workspaceId).competitor.findFirstOrThrow({
      where: { id }, include: { posts: { orderBy: { publishedAt: 'desc' }, take: OUTLIER_WINDOW_POSTS }, _count: { select: { posts: true } } },
    }) as CompetitorWithPosts;
    return toCompetitorView(c);
  }

  // ───────────────────────── polling ─────────────────────────

  /** Every RADAR_POLL_HOURS on one worker: read every competitor not read within the interval. */
  async tick(): Promise<{ polled: number }> {
    const due = await this.prisma.competitor.findMany({
      where: { OR: [{ lastPolledAt: null }, { lastPolledAt: { lt: new Date(Date.now() - POLL_MS + 10 * 60_000) } }] },
      orderBy: { lastPolledAt: { sort: 'asc', nulls: 'first' } }, take: 200,
    });
    for (const c of due) await this.poll(c).catch((e: Error) => logger.warn({ competitorId: c.id, err: e.message }, 'radar poll failed'));
    return { polled: due.length };
  }

  /** Read one competitor: store its posts, judge outliers, write missing "why it worked" notes. Returns the error, if any. */
  async poll(c: Competitor): Promise<string | null> {
    const now = new Date();
    const platform = c.platform as CompetitorPlatform;
    const live = !aiSimulation && platform === 'youtube' && !!config.YOUTUBE_API_KEY;
    const simulate = !live && (aiSimulation || platform === 'youtube');
    if (!live && !simulate) {
      // No public API for another account's posts on this platform: kept for the team, not tracked yet.
      await this.prisma.competitor.update({ where: { id: c.id }, data: { status: 'manual', simulated: false, error: null, failCount: 0, lastPolledAt: now } });
      return null;
    }
    try {
      let name = c.name;
      let externalId = c.externalId;
      let fetched: { externalId: string; title: string; url: string | null; publishedAt: Date; views: number; likes: number | null; comments: number | null }[];
      if (simulate) {
        const client = await this.prisma.client.findUnique({ where: { id: c.clientId }, select: { name: true, lockedNiche: true } });
        const niche = (client?.lockedNiche as { title?: string } | null)?.title ?? client?.name ?? '';
        fetched = simulatedPosts(c.handle, niche, platform, now);
      } else {
        const signal = AbortSignal.timeout(20_000);
        const ch = await resolveChannel({ channelId: c.externalId, handle: c.handle }, signal);
        externalId = ch.id;
        if (c.name === c.handle) name = clip(ch.title, 80);
        if (!ch.uploads) throw new Error('This channel has no public uploads.');
        const vids = await recentUploads(ch.uploads, signal, OUTLIER_WINDOW_POSTS);
        const stats = await videoStats(vids.map((v) => v.videoId), signal);
        fetched = vids.map((v) => {
          const s = stats.get(v.videoId);
          return { externalId: v.videoId, title: v.title, url: `https://www.youtube.com/watch?v=${v.videoId}`, publishedAt: v.publishedAt, views: s?.views ?? 0, likes: s?.likes ?? null, comments: s?.comments ?? null };
        });
      }
      // Sample and real posts never mix (a key added later replaces the samples, and the other way round).
      await this.prisma.competitorPost.deleteMany({ where: { competitorId: c.id, simulated: !simulate, takenIdeaId: null } });
      for (const p of fetched) {
        const counts = { views: clampInt(p.views), likes: p.likes === null ? null : clampInt(p.likes), comments: p.comments === null ? null : clampInt(p.comments) };
        await this.prisma.competitorPost.upsert({
          where: { competitorId_externalId: { competitorId: c.id, externalId: p.externalId } },
          create: { workspaceId: c.workspaceId, competitorId: c.id, externalId: p.externalId, title: clip(p.title, 300), url: p.url, publishedAt: p.publishedAt, simulated: simulate, ...counts },
          update: { title: clip(p.title, 300), url: p.url, simulated: simulate, ...counts },
        });
      }
      const med = await this.judge(c.id);
      await this.prune(c.id);
      await this.prisma.competitor.update({ where: { id: c.id }, data: { status: 'active', simulated: simulate, error: null, failCount: 0, lastPolledAt: now, name, externalId } });
      await this.explain({ ...c, name }, med, simulate);
      return null;
    } catch (e) {
      const raw = (e as Error).message ?? '';
      const message = clip(/^YouTube (refused|answered)/.test(raw) ? raw : plainFetchError(e), 300);
      const fails = c.failCount + 1;
      await this.prisma.competitor.update({ where: { id: c.id }, data: { failCount: fails, error: message, status: fails >= FAILS_BEFORE_ERROR ? 'error' : c.status === 'manual' ? 'active' : c.status, ...(c.lastPolledAt ? { lastPolledAt: now } : {}) } });
      logger.info({ competitorId: c.id, err: (e as Error).message, fails }, 'radar competitor read failed');
      return message;
    }
  }

  /** Median rule over the latest posts; posts outside the window keep no ratio. Returns the median (null below the minimum). */
  private async judge(competitorId: string): Promise<number | null> {
    const recent = await this.prisma.competitorPost.findMany({ where: { competitorId }, orderBy: { publishedAt: 'desc' }, take: OUTLIER_WINDOW_POSTS, select: { id: true, views: true, publishedAt: true } });
    const judged = outliers(recent);
    await this.prisma.$transaction([
      this.prisma.competitorPost.updateMany({ where: { competitorId, id: { notIn: recent.map((p) => p.id) } }, data: { medianRatio: null, isOutlier: false } }),
      ...judged.map((j) => this.prisma.competitorPost.update({ where: { id: j.post.id }, data: { medianRatio: j.ratio, isOutlier: j.isOutlier } })),
    ]);
    return recent.length >= OUTLIER_MIN_POSTS ? median(recent.map((p) => p.views)) : null;
  }

  private async prune(competitorId: string) {
    const old = await this.prisma.competitorPost.findMany({ where: { competitorId }, orderBy: { publishedAt: 'desc' }, skip: KEEP_POSTS, select: { id: true } });
    if (old.length) await this.prisma.competitorPost.deleteMany({ where: { id: { in: old.map((p) => p.id) }, takenIdeaId: null } });
  }

  /** Writes the missing "why it worked" notes of recent outliers (cached: a post is explained once). */
  private async explain(c: Competitor, med: number | null, simulated: boolean) {
    const todo = await this.prisma.competitorPost.findMany({
      where: { competitorId: c.id, isOutlier: true, why: { equals: Prisma.DbNull }, publishedAt: { gte: new Date(Date.now() - OUTLIER_DAYS * DAY) } },
      orderBy: { medianRatio: 'desc' }, take: WHYS_PER_POLL,
    });
    for (const p of todo) {
      const input: WhyInput = { platform: c.platform, competitor: c.name, title: p.title, ratio: p.medianRatio, views: p.views, median: med };
      let why: RadarWhy;
      try {
        const r = await this.whyAi(c.workspaceId, input, p.id);
        why = { text: r.value.text, tags: r.value.tags, by: 'ai', simulated: r.simulated || simulated };
      } catch (e) {
        // Budget gate, provider down or an unusable answer: a plain rule-based note, labelled as such.
        logger.info({ postId: p.id, err: (e as Error).message }, 'why-it-worked fell back to rules');
        why = { ...whyRule(p.title, p.medianRatio), by: 'rules', simulated };
      }
      await this.prisma.competitorPost.update({ where: { id: p.id }, data: { why: why as unknown as Prisma.InputJsonValue } });
    }
  }

  /** One JSON prompt through the gateway outside any run (routed, budget-held, billed as the workspace's ai_usage). */
  private async whyAi(workspaceId: string, input: WhyInput, key: string): Promise<{ value: { text: string; tags: RadarWhy['tags'] }; simulated: boolean }> {
    const scope: CallScope = { workspaceId, runId: null, node: 'research', attempt: 1 };
    let call;
    try {
      call = await this.gateway.call<string>(scope, 'text', {
        kind: 'text', promptId: whyPrompt.id, promptVersion: whyPrompt.version, system: whyPrompt.system, user: whyPrompt.render(input),
        maxOutTokens: whyPrompt.maxOutTokens, simulate: () => JSON.stringify(whyPrompt.simulate(input)),
      }, AbortSignal.timeout(60_000));
    } catch (e) {
      if (e instanceof GateRequired) throw new AppError(409, 'CONFLICT', e.message, { gate: e.reason });
      if (e instanceof StepError) throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', e.message);
      throw e;
    }
    const alerts: RealtimeEvent[] = [];
    await this.prisma.$transaction(async (tx) => {
      const u = await tx.aiUsage.createMany({
        data: [{ workspaceId, runId: null, providerId: call.providerId, model: call.model, units: call.units as Prisma.InputJsonValue, cost: call.costUsd, latencyMs: call.latencyMs, idempotencyKey: sha(`${whyPrompt.id}:${key}:${call.holdId ?? Date.now()}`) }],
        skipDuplicates: true,
      });
      if (call.holdId) await this.budget.settle(tx, (e) => alerts.push(e), call.holdId, call.costUsd, u.count > 0);
    });
    alerts.forEach((e) => this.realtime.workspace(workspaceId, e));
    let parsed;
    try { parsed = whyPrompt.schema.safeParse(JSON.parse(call.data)); } catch { parsed = { success: false as const }; }
    if (!parsed.success) throw new Error('unusable why-it-worked answer');
    return { value: parsed.data, simulated: call.simulated };
  }

  // ───────────────────────── make our take ─────────────────────────

  /**
   * "Make our take": one idea in a project's backlog per topic or post (the same request again returns the same idea).
   * The idea names its source and says plainly that it is our own angle, never a copy; the script step's originality
   * and IP checks still run on whatever is written from it.
   */
  async take(a: AuthContext, body: RadarTakeBody): Promise<RadarTakeResult> {
    Policy.assert(a, 'radar.take');
    const db = this.prisma.tenant(a.workspaceId);
    let clientId: string;
    let key: string;
    let draft: { hook: string; angle: string; format: string; whyNow: string; score: number; source: { kind: 'youtube' | 'source' | 'none'; label: string; url: string | null } };
    let opportunity: { id: string; status: string } | null = null;
    let postId: string | null = null;
    if (body.opportunityId) {
      const o = await db.intelOpportunity.findFirst({ where: { id: body.opportunityId } });
      if (!o) throw Errors.notFound('Topic');
      clientId = o.clientId;
      key = oppKey(o.id);
      opportunity = { id: o.id, status: o.status };
      const hooks = (Array.isArray(o.hooks) ? o.hooks : []) as { text?: string }[];
      const cite = ((Array.isArray(o.citations) ? o.citations : []) as unknown as OpportunityCitation[]).find((c) => c?.url);
      draft = {
        hook: clip(hooks.find((h) => h?.text)?.text ?? `Our take on ${o.title}`, 140),
        angle: clip(`Our own angle on "${o.title}": what it means for our audience, with our facts. Not a copy of any source.`, 200),
        format: (IDEA_FORMATS as readonly string[]).includes(o.format) ? o.format : 'explainer',
        whyNow: clip(`Rising topic: ${o.mentions} mention${o.mentions === 1 ? '' : 's'} from ${o.sources} source${o.sources === 1 ? '' : 's'} in the last two weeks.`, 200),
        score: Math.max(0, Math.min(100, o.score)),
        source: { kind: 'source', label: clip(cite?.title ?? o.title, 160), url: cite?.url && /^https?:\/\//.test(cite.url) ? cite.url : null },
      };
    } else {
      const p = await db.competitorPost.findFirst({ where: { id: body.competitorPostId! }, include: { competitor: true } });
      if (!p) throw Errors.notFound('Post');
      clientId = p.competitor.clientId;
      key = postKey(p.id);
      postId = p.id;
      const why = p.why as RadarWhy | null;
      const tags = why?.tags?.length ? why.tags : whyTags(p.title);
      const lift = p.medianRatio ? `${p.medianRatio.toFixed(1)}× their usual views` : 'well above their usual views';
      draft = {
        hook: clip(`Our take on "${clip(p.title, 100)}"`, 140),
        angle: clip(`Our version of a format that worked for ${p.competitor.name} (${lift}): new script, our facts and footage. Use the pattern, never copy the video.`, 200),
        format: formatFor(tags),
        whyNow: clip(`Outlier: ${lift}.${why?.text ? ` ${why.text}` : ''}`, 200),
        score: Math.max(0, Math.min(100, Math.round(40 + 15 * (p.medianRatio ?? 1)))),
        source: {
          kind: p.competitor.platform === 'youtube' && !p.simulated ? 'youtube' : 'none',
          label: clip(`${p.competitor.name}${p.simulated ? ' (sample data)' : ''}: ${p.title}`, 160), url: p.simulated ? null : p.url,
        },
      };
    }

    const existing = await db.contentIdea.findFirst({ where: { sourceKey: key, rank: 1 } });
    if (existing) {
      if (postId) await db.competitorPost.updateMany({ where: { id: postId, takenIdeaId: null }, data: { takenIdeaId: existing.id } });
      return { ideaId: existing.id, projectId: existing.projectId, created: false, hook: existing.hook, angle: existing.angle };
    }
    const project = body.projectId
      ? await db.project.findFirst({ where: { id: body.projectId, clientId }, select: { id: true } })
      : await db.project.findFirst({ where: { clientId, status: { not: 'archived' } }, orderBy: { updatedAt: 'desc' }, select: { id: true } });
    if (body.projectId && !project) throw Errors.notFound('Project');
    if (!project) throw Errors.conflict('Ideas live in a project\'s backlog. Create a project for this client first.');
    const client = await db.client.findFirst({ where: { id: clientId }, select: { lockedNiche: true } });
    const niche = (client?.lockedNiche as { title?: string } | null)?.title ?? null;

    let idea: { id: string; projectId: string; hook: string; angle: string } | null = null;
    let created = false;
    for (let attempt = 0; attempt < 3 && !idea; attempt++) {
      try {
        idea = await db.$transaction(async (tx) => {
          const v = (await tx.contentIdea.aggregate({ where: { projectId: project.id }, _max: { setVersion: true } }))._max.setVersion ?? 0;
          return tx.contentIdea.create({
            data: {
              workspaceId: a.workspaceId, projectId: project.id, setVersion: v + 1, rank: 1, niche, hook: draft.hook, angle: draft.angle, format: draft.format,
              whyNow: draft.whyNow, score: draft.score, source: draft.source as unknown as Prisma.InputJsonValue, sourceKey: key,
            },
            select: { id: true, projectId: true, hook: true, angle: true },
          });
        });
        created = true;
      } catch (e) {
        if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
        // Taken at the same moment by someone else (same source key), or a research set took that set number: look again.
        const race = await db.contentIdea.findFirst({ where: { sourceKey: key, rank: 1 }, select: { id: true, projectId: true, hook: true, angle: true } });
        if (race) idea = race;
      }
    }
    if (!idea) throw Errors.conflict('Could not add the idea right now. Try again.');
    if (postId) await db.competitorPost.updateMany({ where: { id: postId, takenIdeaId: null }, data: { takenIdeaId: idea.id } });
    if (created && opportunity?.status === 'new') await db.intelOpportunity.updateMany({ where: { id: opportunity.id, status: 'new' }, data: { status: 'used', statusBy: a.userId } });
    if (created) {
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'radar.take', targetType: 'project', targetId: idea.projectId, after: { ideaId: idea.id, source: key, hook: idea.hook }, ip: a.ip });
    }
    return { ideaId: idea.id, projectId: idea.projectId, created, hook: idea.hook, angle: idea.angle };
  }
}

function toPostView(p: CompetitorPost): CompetitorPostView {
  return {
    id: p.id, externalId: p.externalId, title: p.title, url: p.url, publishedAt: p.publishedAt.toISOString(), views: p.views, likes: p.likes, comments: p.comments,
    ratio: p.medianRatio, isOutlier: p.isOutlier, why: (p.why as RadarWhy | null) ?? null, takenIdeaId: p.takenIdeaId,
  };
}

function toCompetitorView(c: CompetitorWithPosts, now = Date.now()): CompetitorView {
  const posts = c.posts;
  const outs = posts.filter((p) => p.isOutlier && now - p.publishedAt.getTime() <= OUTLIER_DAYS * DAY)
    .sort((x, y) => (y.medianRatio ?? 0) - (x.medianRatio ?? 0)).slice(0, 3).map(toPostView);
  return {
    id: c.id, clientId: c.clientId, platform: c.platform as CompetitorPlatform, handle: c.handle, url: c.url, externalId: c.externalId, name: c.name,
    status: c.status as CompetitorStatus, simulated: c.simulated, lastPolledAt: c.lastPolledAt?.toISOString() ?? null, error: c.error,
    postsThisWeek: posts.filter((p) => now - p.publishedAt.getTime() < 7 * DAY).length, posts: c._count.posts,
    medianViews: posts.length >= OUTLIER_MIN_POSTS ? Math.round(median(posts.map((p) => p.views))) : null,
    best: outs[0] ?? null, outliers: outs, createdAt: c.createdAt.toISOString(),
  };
}
