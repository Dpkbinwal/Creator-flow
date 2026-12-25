import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { Prisma, type ClientReportNarrative } from '@prisma/client';
import { createHash } from 'crypto';
import { HOOK_TYPE_LABELS, StepError, type ClientReportNarrativeView, type HookType, type SocialPlatform } from '@cf/shared';
import { AppError, Errors } from '../../../platform/errors';
import { InteractiveJobs } from '../../../platform/interactive';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { QueueService } from '../../../platform/queues';
import { RealtimePublisher, type RealtimeEvent } from '../../../platform/realtime';
import { AiBudget, AiGateway, GateRequired, type CallScope } from '../../ai-gateway/public';
import { AuditService } from '../../audit/public';
import { Policy, type AuthContext } from '../../auth/public';
import { LearningService } from '../../learning/public';
import { AnalyticsService } from './analytics.service';
import {
  checkNarrative, factsHash, monthKey, monthLabel, NarrativeBody, nextMonthKey, reportNarrativePrompt, rulesNarrative,
  type NarrativeFacts, type NarrativeText,
} from './report-narrative';

const DAY = 86_400_000;
const PERIOD = 30;
const JOB = 'analytics.reportNarrative';
const PLATFORM: Record<string, string> = { youtube: 'YouTube', instagram: 'Instagram', facebook: 'Facebook', threads: 'Threads' };
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

interface Job { workspaceId: string; clientId: string; month: string; actorId: string | null }

/**
 * docs/38 §3.9: the client report's narrative. A job writes it (AI through the gateway, simulated in dev and tests) when
 * a report link is made, when the monthly email goes out and when the team presses "Refresh", and caches it per
 * client and month. The report page only reads the cache; before a job has run it shows the same text written from
 * the numbers by rules (no AI call ever happens inside an HTTP request). Every number in the text is one of the
 * computed numbers: sentences with any other number are dropped.
 */
@Injectable()
export class ClientReportNarrativeService implements OnModuleInit {
  @Inject(InteractiveJobs) private readonly jobs!: InteractiveJobs;

  constructor(
    private readonly prisma: PrismaService,
    private readonly analytics: AnalyticsService,
    private readonly learning: LearningService,
    private readonly gateway: AiGateway,
    private readonly budget: AiBudget,
    private readonly queues: QueueService,
    private readonly realtime: RealtimePublisher,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    this.jobs.register<Job>(JOB, (d) => this.generateNow(d.workspaceId, d.clientId, d.month, d.actorId));
  }

  /** The numbers the narrative is written from: the last 30 days, the learning loop, the schedule and rising topics. */
  async facts(workspaceId: string, clientId: string, now = new Date()): Promise<NarrativeFacts> {
    const c = await this.prisma.client.findFirstOrThrow({ where: { id: clientId, workspaceId }, select: { name: true, timezone: true } });
    const s = await this.analytics.summary({ workspaceId } as AuthContext, { range: PERIOD, clientId });
    const kpi = (k: string) => s.kpis.find((x) => x.key === k);
    const views = kpi('views')?.value ?? 0;
    const viewsPrev = kpi('views')?.previous ?? null;
    const er = kpi('engagementRate')?.value ?? null;
    const byPlatform = new Map<SocialPlatform, number>();
    for (const sr of s.series) byPlatform.set(sr.platform, (byPlatform.get(sr.platform) ?? 0) + sr.points.reduce((n, p) => n + p.views, 0));
    const platTotal = [...byPlatform.values()].reduce((a, b) => a + b, 0);
    const platforms = [...byPlatform.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1])
      .map(([p, v]) => ({ name: PLATFORM[p] ?? p, views: v, sharePct: platTotal ? Math.round((v / platTotal) * 100) : 0 }));
    const top = s.top[0];

    // Learning loop (read-only): the best opening style and the best posting hour, when there is enough data.
    let bestHook: NarrativeFacts['bestHook'] = null;
    let bestHour: NarrativeFacts['bestHour'] = null;
    try {
      const pb = await this.learning.view({ workspaceId, role: 'owner' } as AuthContext, clientId);
      const h = pb.insights.filter((i) => i.platform === 'all' && i.feature === 'hookType' && i.effect > 0).sort((a, b) => b.effect - a.effect)[0];
      if (h) bestHook = { label: HOOK_TYPE_LABELS[h.value as HookType] ?? h.label, posts: h.n };
      const hours = await this.learning.postingHours(clientId, c.timezone || 'UTC', new Date(now.getTime() - 90 * DAY));
      const bh = hours.hours.filter((x) => x.n >= 2 && x.mean > 0).sort((a, b) => b.mean - a.mean)[0];
      if (bh) bestHour = { time: `${String(bh.hour).padStart(2, '0')}:00`, posts: bh.n };
    } catch (e) {
      logger.warn({ clientId, err: (e as Error).message }, 'client report: learning hints unavailable');
    }

    const scheduled = await this.prisma.post.count({ where: { workspaceId, clientId, status: 'scheduled', publishAt: { gte: now, lt: new Date(now.getTime() + 30 * DAY) } } });
    const schedules = await this.prisma.postingSchedule.findMany({ where: { workspaceId, enabled: true, project: { clientId } }, select: { slots: true } });
    const perWeek = schedules.length
      ? schedules.reduce((n, x) => n + ((x.slots as { days?: number[] }[] | null) ?? []).reduce((m, sl) => m + (Array.isArray(sl.days) ? sl.days.length : 0), 0), 0) || null
      : null;
    const opp = await this.prisma.intelOpportunity.findFirst({ where: { workspaceId, clientId, status: 'new' }, orderBy: [{ velocity: 'desc' }, { score: 'desc' }], select: { title: true } });

    const month = monthKey(now);
    return {
      client: c.name, month, monthLabel: monthLabel(month), nextMonthLabel: monthLabel(nextMonthKey(month)), periodDays: PERIOD,
      views, viewsPrev, viewsChangePct: viewsPrev && viewsPrev > 0 ? Math.round(((views - viewsPrev) / viewsPrev) * 100) : null,
      posts: kpi('posts')?.value ?? 0, postsPrev: kpi('posts')?.previous ?? null,
      engagementPct: er !== null && views > 0 ? Math.round(er * 1000) / 10 : null,
      platforms, topVideo: top ? { title: top.title || top.projectTitle, views: top.totals.views } : null,
      bestHook, bestHour, scheduled, perWeek, opportunity: opp ? { title: opp.title } : null,
    };
  }

  private view(month: string, t: NarrativeText, row: Pick<ClientReportNarrative, 'source' | 'simulated' | 'updatedAt'> | null): ClientReportNarrativeView {
    return {
      month, monthLabel: monthLabel(month), summary: t.summary, worked: t.worked, next: t.next,
      source: (row?.source as 'ai' | 'rules' | undefined) ?? 'rules', simulated: row?.simulated ?? false, generatedAt: row?.updatedAt.toISOString() ?? null,
    };
  }

  /** What the report shows: this month's cached narrative, else the rule-based one from the numbers (no AI). */
  async current(workspaceId: string, clientId: string, now = new Date()): Promise<ClientReportNarrativeView> {
    const month = monthKey(now);
    const row = await this.prisma.clientReportNarrative.findFirst({ where: { workspaceId, clientId, month } });
    if (row) return this.view(month, { summary: row.summary, worked: row.worked as string[], next: row.next as string[] }, row);
    return this.view(month, rulesNarrative(await this.facts(workspaceId, clientId, now)), null);
  }

  /** Queues a narrative for this month without waiting (a new link). Failure to queue only means rules text for now. */
  async enqueue(workspaceId: string, clientId: string, actorId: string | null = null) {
    try {
      await this.queues.queue('interactive').add(JOB, { workspaceId, clientId, month: monthKey(new Date()), actorId } satisfies Job, { attempts: 1, removeOnComplete: { age: 300 }, removeOnFail: { age: 3600 } });
    } catch (e) {
      logger.warn({ clientId, err: (e as Error).message }, 'client report: narrative not queued');
    }
  }

  /** "Refresh": the narrative is rewritten on a worker (interactive lane); the request waits for it. */
  async refresh(a: AuthContext, clientId: string): Promise<ClientReportNarrativeView> {
    Policy.assert(a, 'client_report.manage');
    const c = await this.prisma.client.findFirst({ where: { id: clientId, workspaceId: a.workspaceId }, select: { id: true } });
    if (!c) throw Errors.notFound('Client');
    return this.jobs.run<ClientReportNarrativeView>(JOB, { workspaceId: a.workspaceId, clientId, month: monthKey(new Date()), actorId: a.userId } satisfies Job);
  }

  /**
   * Writes and caches the narrative (runs on a worker or in the monthly job, never in an HTTP request). The AI answer
   * is checked against the numbers; if the call fails, the rule-based text is cached instead so the month still has one.
   */
  async generateNow(workspaceId: string, clientId: string, month = monthKey(new Date()), actorId: string | null = null): Promise<ClientReportNarrativeView> {
    const facts = await this.facts(workspaceId, clientId);
    if (facts.month !== month) month = facts.month; // a job queued just before midnight on the last day writes the new month
    const hash = factsHash(facts);
    let text: NarrativeText = rulesNarrative(facts);
    let source: 'ai' | 'rules' = 'rules';
    let simulated = false;
    let dropped = 0;
    const scope: CallScope = { workspaceId, runId: null, node: 'analytics', attempt: 1, label: 'Client report narrative' };
    try {
      const call = await this.gateway.call<string>(scope, 'text', {
        kind: 'text', promptId: reportNarrativePrompt.id, promptVersion: reportNarrativePrompt.version, system: reportNarrativePrompt.system,
        user: reportNarrativePrompt.render(facts), maxOutTokens: reportNarrativePrompt.maxOutTokens, simulate: () => JSON.stringify(rulesNarrative(facts)),
      }, AbortSignal.timeout(90_000));
      const alerts: RealtimeEvent[] = [];
      // Billed whatever the answer: the provider was paid for it.
      await this.prisma.$transaction(async (tx) => {
        const u = await tx.aiUsage.createMany({
          data: [{ workspaceId, runId: null, providerId: call.providerId, model: call.model, units: call.units as Prisma.InputJsonValue, cost: call.costUsd, latencyMs: call.latencyMs, idempotencyKey: sha(`client-report:${clientId}:${month}:${call.holdId ?? `${Date.now()}:${Math.random()}`}`) }],
          skipDuplicates: true,
        });
        if (call.holdId) await this.budget.settle(tx, (e) => alerts.push(e), call.holdId, call.costUsd, u.count > 0);
      });
      alerts.forEach((e) => this.realtime.workspace(workspaceId, e));
      let parsed;
      try { parsed = NarrativeBody.safeParse(JSON.parse(call.data)); } catch { parsed = { success: false as const }; }
      if (parsed.success) {
        const checked = checkNarrative(facts, parsed.data);
        dropped = checked.dropped;
        text = { summary: checked.summary, worked: checked.worked, next: checked.next };
        source = 'ai';
        simulated = call.simulated;
      } else {
        logger.warn({ clientId }, 'client report: unusable narrative from the model; using the rule-based text');
      }
    } catch (e) {
      if (!(e instanceof GateRequired) && !(e instanceof StepError) && !(e instanceof AppError)) logger.warn({ clientId, err: (e as Error).message }, 'client report: narrative call failed');
      // Budget reached, no provider, a failing provider: the month gets the rule-based text (no AI) instead.
    }
    const data = { summary: text.summary, worked: text.worked, next: text.next, numbersHash: hash, source, simulated, dropped };
    const row = await this.prisma.clientReportNarrative.upsert({
      where: { clientId_month: { clientId, month } },
      create: { workspaceId, clientId, month, ...data },
      update: data,
    });
    if (actorId) await this.audit.record({ workspaceId, actorKind: 'user', actorId, action: 'client_report.narrative', targetType: 'client', targetId: clientId, after: { month, source, dropped } });
    return this.view(month, text, row);
  }
}
