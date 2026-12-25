import { createHash } from 'crypto';
import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleInit } from '@nestjs/common';
import { Prisma, type Post, type SocialAccount } from '@prisma/client';
import { INBOX_FETCH_DAYS, INBOX_FETCH_MINUTES, StepError, type CommentIntent, type InboxRefreshResult, type SocialPlatform } from '@cf/shared';
import { publishSimulation, runsWorker } from '../../../platform/config';
import { AppError } from '../../../platform/errors';
import { InteractiveJobs } from '../../../platform/interactive';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { RealtimePublisher, type RealtimeEvent } from '../../../platform/realtime';
import { PeriodicJobs } from '../../../platform/scheduler';
import { AiBudget, AiGateway, GateRequired, type CallScope } from '../../ai-gateway/public';
import { Policy, type AuthContext } from '../../auth/public';
import { AccountsService, hasEngagementScope, type RemoteComment } from '../../publishing/public';
import { bannedIn, draftRule, makesPromise, simulatedComments, sortPrompt, sortRule, type SortInput } from './rules';

const DAY = 86_400_000;
const REFRESH_JOB = 'engagement.refresh';
/** Posts read per workspace per pass (newest first). */
const POSTS_PER_PASS = 300;
/** Comments read per post per pass. */
const COMMENTS_PER_POST = 100;
/** Comments sorted per gateway call, and per pass (the rest follow on the next pass). */
const SORT_BATCH = 10;
const SORT_PER_PASS = 200;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

type PostWithAccount = Post & { account: SocialAccount };

/**
 * docs/38 §3.8 Engagement inbox, the reading side: every INBOX_FETCH_MINUTES on one worker (and on "Refresh", on the
 * interactive lane), the comments of every post published in the last INBOX_FETCH_DAYS days are read and upserted on
 * (platform, external id), then new comments are sorted and get a reply draft (one gateway JSON call per batch; never
 * in an HTTP request). Real platform calls happen only outside simulation and when the account's token carries the
 * optional comment permissions; in simulation a deterministic generator stands in, flagged `simulated`.
 */
@Injectable()
export class InboxSyncService implements OnModuleInit, OnApplicationBootstrap {
  @Inject(PeriodicJobs) private readonly periodic!: PeriodicJobs;
  @Inject(InteractiveJobs) private readonly jobs!: InteractiveJobs;

  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsService,
    private readonly gateway: AiGateway,
    private readonly budget: AiBudget,
    private readonly realtime: RealtimePublisher,
  ) {}

  onModuleInit() {
    this.jobs.register<{ a: AuthContext; clientId?: string }>(REFRESH_JOB, (d) => this.refreshNow(d.a, d.clientId));
  }

  onApplicationBootstrap() {
    if (!runsWorker) return;
    this.periodic.every('engagement.fetch', INBOX_FETCH_MINUTES * 60_000, () => this.tick());
  }

  /** "Refresh": read and sort now, on a worker (the person waits for the result). */
  refresh(a: AuthContext, clientId?: string): Promise<InboxRefreshResult> {
    Policy.assert(a, 'inbox.manage');
    return this.jobs.run<InboxRefreshResult>(REFRESH_JOB, { a, clientId });
  }

  async refreshNow(a: AuthContext, clientId?: string): Promise<InboxRefreshResult> {
    Policy.assert(a, 'inbox.manage');
    const s = await this.prisma.inboxSetting.findUnique({ where: { workspaceId: a.workspaceId } });
    if (!s?.enabled) throw new AppError(409, 'CONFLICT', 'The inbox is off. An admin can turn it on.');
    if (clientId && !(await this.prisma.client.count({ where: { id: clientId, workspaceId: a.workspaceId } }))) throw new AppError(404, 'NOT_FOUND', 'Client not found.');
    return this.syncWorkspace(a.workspaceId, clientId);
  }

  async tick(): Promise<{ workspaces: number }> {
    const on = await this.prisma.inboxSetting.findMany({ where: { enabled: true }, select: { workspaceId: true } });
    for (const w of on) await this.syncWorkspace(w.workspaceId).catch((e: Error) => logger.warn({ workspaceId: w.workspaceId, err: e.message }, 'inbox sync failed'));
    return { workspaces: on.length };
  }

  /** One pass over a workspace (or one client of it): read comments, then sort what is new. */
  async syncWorkspace(workspaceId: string, clientId?: string): Promise<InboxRefreshResult> {
    const s = await this.prisma.inboxSetting.findUnique({ where: { workspaceId } });
    const archived = await this.prisma.client.findMany({ where: { workspaceId, archivedAt: { not: null } }, select: { id: true } });
    const excluded = [...(s?.disabledClientIds ?? []), ...archived.map((c) => c.id)];
    if (clientId && excluded.includes(clientId)) return { posts: 0, fetched: 0, added: 0, sorted: 0, skipped: 0 };
    const posts = await this.prisma.post.findMany({
      where: {
        workspaceId, status: 'published', externalPostId: { not: null }, publishedAt: { gte: new Date(Date.now() - INBOX_FETCH_DAYS * DAY) },
        ...(clientId ? { clientId } : excluded.length ? { clientId: { notIn: excluded } } : {}),
      },
      include: { account: true }, orderBy: { publishedAt: 'desc' }, take: POSTS_PER_PASS,
    }) as PostWithAccount[];
    const out: InboxRefreshResult = { posts: posts.length, fetched: 0, added: 0, sorted: 0, skipped: 0 };
    const titles = await this.titles(posts);
    for (const p of posts) {
      try {
        const r = await this.fetchPost(p, titles.get(p.id) ?? '');
        if (r === null) { out.skipped++; continue; }
        out.fetched += r.fetched;
        out.added += r.added;
      } catch (e) {
        out.skipped++;
        logger.info({ postId: p.id, platform: p.platform, err: (e as Error).message }, 'inbox: reading comments failed');
      }
    }
    out.sorted = await this.sortPending(workspaceId);
    await this.prisma.inboxSetting.updateMany({ where: { workspaceId }, data: { lastFetchedAt: new Date() } });
    return out;
  }

  /** The title shown for a post's video: the post's own, else the video's, else the project's. */
  async titles(posts: Pick<Post, 'id' | 'title' | 'videoId' | 'projectId'>[]): Promise<Map<string, string>> {
    const [videos, projects] = await Promise.all([
      this.prisma.video.findMany({ where: { id: { in: [...new Set(posts.map((p) => p.videoId))] } }, select: { id: true, title: true, seq: true } }),
      this.prisma.project.findMany({ where: { id: { in: [...new Set(posts.map((p) => p.projectId))] } }, select: { id: true, title: true } }),
    ]);
    return new Map(posts.map((p) => {
      const v = videos.find((x) => x.id === p.videoId);
      const pr = projects.find((x) => x.id === p.projectId)?.title ?? 'Video';
      return [p.id, p.title?.trim() || v?.title?.trim() || (v && v.seq > 1 ? `${pr} #${v.seq}` : pr)];
    }));
  }

  /** null = not readable yet (no comment permission, account needs a reconnect, or no adapter support). */
  private async fetchPost(p: PostWithAccount, title: string): Promise<{ fetched: number; added: number } | null> {
    const acc = p.account;
    if (acc.status === 'needs_reconnect' || acc.status === 'disconnected') return null;
    const platform = p.platform as SocialPlatform;
    const simulate = acc.simulated || publishSimulation;
    let list: RemoteComment[];
    if (simulate) {
      list = simulatedComments({ platform, externalId: p.externalPostId!, title, publishedAt: p.publishedAt ?? p.createdAt }, new Date());
    } else {
      if (!hasEngagementScope(platform, acc.scopes)) return null;
      const adapter = this.accounts.adapterFor(acc);
      if (!adapter.comments) return null;
      const token = await this.accounts.accessToken(acc);
      if (!token) return null;
      const own = acc.handle?.toLowerCase() ?? null;
      list = (await adapter.comments({ ...this.accounts.ref(acc), accessToken: token }, p.externalPostId!, { limit: COMMENTS_PER_POST }))
        .filter((c) => !own || c.authorHandle?.toLowerCase() !== own);
    }
    const rows = list.filter((c) => c.text.trim()).map((c) => ({
      workspaceId: p.workspaceId, clientId: p.clientId, postId: p.id, videoId: p.videoId, platform, externalId: clip(c.externalId, 300),
      parentExternalId: c.parentExternalId, authorName: clip(c.authorName.trim() || 'Someone', 120), authorHandle: c.authorHandle ? clip(c.authorHandle, 120) : null,
      text: clip(c.text.trim(), 4000), publishedAt: c.publishedAt, simulated: simulate,
    }));
    // Upsert on (platform, external id): a comment read again is left as it is (its sorting and draft stay).
    const r = rows.length ? await this.prisma.engagementComment.createMany({ data: rows, skipDuplicates: true }) : { count: 0 };
    return { fetched: rows.length, added: r.count };
  }

  /** Sorts unsorted comments (oldest first), a batch per client so each batch uses that client's brand kit. */
  async sortPending(workspaceId: string): Promise<number> {
    const todo = await this.prisma.engagementComment.findMany({ where: { workspaceId, intent: null }, orderBy: { publishedAt: 'asc' }, take: SORT_PER_PASS });
    if (!todo.length) return 0;
    const posts = await this.prisma.post.findMany({ where: { id: { in: [...new Set(todo.map((c) => c.postId))] } }, select: { id: true, title: true, videoId: true, projectId: true } });
    const titles = await this.titles(posts);
    let sorted = 0;
    for (const clientId of [...new Set(todo.map((c) => c.clientId))]) {
      const [client, kit] = await Promise.all([
        this.prisma.client.findUnique({ where: { id: clientId }, select: { name: true } }),
        this.prisma.brandKit.findUnique({ where: { clientId }, select: { tone: true, bannedWords: true } }),
      ]);
      const mine = todo.filter((c) => c.clientId === clientId);
      for (let i = 0; i < mine.length; i += SORT_BATCH) {
        const batch = mine.slice(i, i + SORT_BATCH);
        const input: SortInput = {
          brand: client?.name ?? 'the brand', tone: kit?.tone ?? null, bannedWords: kit?.bannedWords ?? [],
          comments: batch.map((c) => ({ id: c.id, platform: c.platform as SocialPlatform, video: titles.get(c.postId) ?? '', author: c.authorName, text: c.text })),
        };
        let answer: { items: { id: string; intent: CommentIntent; reason: string; reply: string }[] } | null = null;
        let by: 'ai' | 'rules' = 'rules';
        try {
          const r = await this.sortAi(workspaceId, input, batch.map((c) => c.id).join(','));
          answer = r.value;
          by = r.simulated ? 'rules' : 'ai';
        } catch (e) {
          // Budget gate, provider down or an unusable answer: keyword rules, labelled as such.
          logger.info({ workspaceId, err: (e as Error).message }, 'inbox sorting fell back to rules');
        }
        for (const c of batch) {
          const got = answer?.items.find((x) => x.id === c.id);
          const rule = sortRule(c.text);
          const intent = got?.intent ?? rule.intent;
          const reason = clip((got?.reason ?? rule.reason).replace(/\s+/g, ' ').trim(), 160);
          // The draft must keep the brand's rules whoever wrote it: no banned words, no promised prices or dates.
          let reply = intent === 'spam' ? '' : (got?.reply ?? '').trim();
          if (intent !== 'spam' && (!reply || makesPromise(reply) || bannedIn(reply, input.bannedWords).length)) reply = draftRule(intent, { author: c.authorName, tone: input.tone, bannedWords: input.bannedWords });
          const u = await this.prisma.engagementComment.updateMany({
            where: { id: c.id, intent: null },
            data: { intent, reason, sortedBy: got ? by : 'rules', replyDraft: clip(reply, 2000) },
          });
          sorted += u.count;
        }
      }
    }
    return sorted;
  }

  /** One JSON prompt through the gateway outside any run (routed, budget-held, billed as the workspace's ai_usage). */
  private async sortAi(workspaceId: string, input: SortInput, key: string) {
    const scope: CallScope = { workspaceId, runId: null, node: 'script', attempt: 1, label: 'Inbox sorting' };
    let call;
    try {
      call = await this.gateway.call<string>(scope, 'text', {
        kind: 'text', promptId: sortPrompt.id, promptVersion: sortPrompt.version, system: sortPrompt.system, user: sortPrompt.render(input),
        maxOutTokens: sortPrompt.maxOutTokens, simulate: () => JSON.stringify(sortPrompt.simulate(input)),
      }, AbortSignal.timeout(90_000));
    } catch (e) {
      if (e instanceof GateRequired) throw new AppError(409, 'CONFLICT', e.message, { gate: e.reason });
      if (e instanceof StepError) throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', e.message);
      throw e;
    }
    const alerts: RealtimeEvent[] = [];
    await this.prisma.$transaction(async (tx) => {
      const u = await tx.aiUsage.createMany({
        data: [{ workspaceId, runId: null, providerId: call.providerId, model: call.model, units: call.units as Prisma.InputJsonValue, cost: call.costUsd, latencyMs: call.latencyMs, idempotencyKey: sha(`${sortPrompt.id}:${key}:${call.holdId ?? Date.now()}`) }],
        skipDuplicates: true,
      });
      if (call.holdId) await this.budget.settle(tx, (e) => alerts.push(e), call.holdId, call.costUsd, u.count > 0);
    });
    alerts.forEach((e) => this.realtime.workspace(workspaceId, e));
    let parsed;
    try { parsed = sortPrompt.schema.safeParse(JSON.parse(call.data)); } catch { parsed = { success: false as const }; }
    if (!parsed.success) throw new Error('unusable inbox sorting answer');
    return { value: parsed.data, simulated: call.simulated };
  }
}
