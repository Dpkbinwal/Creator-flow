// docs/27 phase E: style-match scores. The edit step queues one per render made while a Style Pack is active (in its
// own transaction); the worker measures the render like a reference, asks a vision judge to compare its key screens with
// the references (one repair; no judge → measured only), bills the call and stores an advisory score.
import { Injectable, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Prisma, type StyleScore } from '@prisma/client';
import { StepError, StyleJudgement, type StyleMeasurements, type StylePack, type StyleScorePart, type StyleScoreView } from '@cf/shared';
import { config, runsWorker } from '../../../platform/config';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { RealtimePublisher, type RealtimeEvent } from '../../../platform/realtime';
import { AiBudget, AiGateway, GateRequired, type CallScope, type TextImage, type UsageCall } from '../../ai-gateway/public';
import { MediaService } from '../../media/public';
import { RenderService } from '../../render/public';
import { billCall } from './billing';
import { judgedParts, judgeRepairUser, judgeSystem, judgeUser, measuredNotes, measuredParts, overall, simulateJudgement, STYLE_JUDGE_VERSION } from './score';

const STALE_MS = 15 * 60_000;
const MAX_ATTEMPTS = 3;
const RENDER_SHEETS = 2;
const MAX_RENDER_SECONDS = 300;

export interface ScoreRequest { workspaceId: string; projectId: string; videoId: string; mediaVersionId: string; renderAssetId: string; stylePackId: string; stylePackVersion: number }

@Injectable()
export class StyleScoreService implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private busy = false;
  private readonly stop = new AbortController();

  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    private readonly render: RenderService,
    private readonly gateway: AiGateway,
    private readonly budget: AiBudget,
    private readonly realtime: RealtimePublisher,
  ) {}

  onApplicationBootstrap() {
    if (runsWorker) this.timer = setInterval(() => void this.tick(), config.STYLE_TICK_MS);
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.stop.abort();
  }

  /** Queues a score for a new render (call inside the transaction that creates the media version; idempotent). */
  async enqueue(tx: Prisma.TransactionClient, r: ScoreRequest) {
    await tx.styleScore.createMany({ data: [{ ...r }], skipDuplicates: true });
  }

  view(s: StyleScore): StyleScoreView {
    return {
      id: s.id, status: s.status as StyleScoreView['status'], error: s.error, score: s.score, parts: (s.parts as unknown as StyleScorePart[] | null) ?? [],
      notes: s.notes, guidance: s.guidance, source: s.source as StyleScoreView['source'], providerId: s.providerId,
      stylePackVersion: s.stylePackVersion, mediaVersionId: s.mediaVersionId, createdAt: s.createdAt.toISOString(),
    };
  }

  /** Scores the same render again (e.g. after the references changed). */
  async rescore(s: StyleScore): Promise<StyleScore> {
    if (s.status === 'queued' || s.status === 'running') throw new StepError('PermanentError', 'This render is being scored now.');
    await this.prisma.styleScore.updateMany({ where: { id: s.id, status: s.status }, data: { status: 'queued', attempts: 0, error: null, lockedAt: null } });
    return this.prisma.styleScore.findUniqueOrThrow({ where: { id: s.id } });
  }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (!this.stop.signal.aborted && (await this.runNext())) { /* drain */ }
    } catch (e) {
      logger.warn({ err: (e as Error).message }, 'style score tick failed');
    } finally {
      this.busy = false;
    }
  }

  async runNext(): Promise<boolean> {
    const stale = new Date(Date.now() - STALE_MS);
    const next = await this.prisma.styleScore.findFirst({
      where: { OR: [{ status: 'queued' }, { status: 'running', lockedAt: { lt: stale } }], attempts: { lt: MAX_ATTEMPTS } },
      orderBy: { createdAt: 'asc' },
    });
    if (!next) {
      await this.prisma.styleScore.updateMany({ where: { status: 'running', lockedAt: { lt: stale }, attempts: { gte: MAX_ATTEMPTS } }, data: { status: 'failed', error: 'Scoring did not finish. Try again.', lockedAt: null } });
      return false;
    }
    const claimed = await this.prisma.styleScore.updateMany({ where: { id: next.id, status: next.status, attempts: next.attempts }, data: { status: 'running', lockedAt: new Date(), attempts: { increment: 1 }, error: null } });
    if (!claimed.count) return true;
    await this.run(next.id);
    return true;
  }

  async run(id: string) {
    const s = await this.prisma.styleScore.findUniqueOrThrow({ where: { id } });
    const calls: UsageCall[] = [];
    const tag = `style-score:${s.id}:a${s.attempts}`;
    try {
      const packRow = await this.prisma.stylePack.findUnique({ where: { id: s.stylePackId }, select: { pack: true } });
      if (!packRow?.pack) throw new StepError('PermanentError', 'The Style Pack this render followed no longer exists.');
      const pack = packRow.pack as unknown as StylePack;
      const refs = await this.prisma.styleReference.findMany({ where: { projectId: s.projectId, status: 'ready' }, orderBy: { createdAt: 'asc' }, take: 3 });
      if (!refs.length) throw new StepError('PermanentError', 'The project has no analysed style references to compare with.');
      const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(300_000)]);

      // ① Measure the render like a reference.
      const measured = await this.render.measureReference(await this.media.getBuffer(s.renderAssetId), 'video', { maxVideoSeconds: MAX_RENDER_SECONDS, maxKeyframes: RENDER_SHEETS * 9 }, signal);
      const refMs = refs.map((r) => r.measurements as unknown as StyleMeasurements);
      const mParts = measuredParts(measured.measurements, refMs);
      const mScore = overall(mParts);

      // ② The vision judge: the render's sheets, then each reference's first sheet.
      const refSheets = await Promise.all(refs.map(async (r) => (r.sheetAssetIds[0] ? [await this.media.getBuffer(r.sheetAssetIds[0])] : [])));
      const images: TextImage[] = [...measured.sheets.slice(0, RENDER_SHEETS).map((x) => x.jpeg), ...refSheets.flat()].map((data) => ({ mime: 'image/jpeg' as const, data }));
      const user = judgeUser(pack, Math.min(RENDER_SHEETS, measured.sheets.length), refs.map((r, i) => ({ index: i + 1, kind: r.kind as 'video' | 'image', sheets: refSheets[i]!.length })));
      const scope: CallScope = { workspaceId: s.workspaceId, projectId: s.projectId, node: 'qc', attempt: s.attempts, label: 'Style match check' };
      let judgement: StyleJudgement | null = null;
      let simulated = false;
      let providerId: string | null = null;
      const notes: string[] = [];
      try {
        const ask = async (prompt: string) => {
          const call = await this.gateway.call<string>(scope, 'text', {
            kind: 'text', promptId: 'style-judge', promptVersion: STYLE_JUDGE_VERSION, system: judgeSystem, user: prompt, maxOutTokens: 800, images,
            simulate: () => JSON.stringify(simulateJudgement(mScore, pack)),
          }, signal);
          const { data, capability: _c, ...usage } = call;
          calls.push(usage);
          let parsed;
          try { parsed = StyleJudgement.safeParse(JSON.parse(data)); } catch { parsed = null; }
          return { call, parsed };
        };
        let a = await ask(user);
        if (!a.parsed?.success) {
          const problems = a.parsed ? a.parsed.error.issues.map((x) => `${x.path.join('.') || '(root)'}: ${x.message}`) : ['The answer was not JSON'];
          a = await ask(judgeRepairUser(user, problems));
        }
        if (a.parsed?.success) {
          judgement = a.parsed.data;
          simulated = !!a.call.simulated;
          providerId = a.call.providerId;
        } else notes.push('The AI comparison did not come back in the right shape; this score is measured only.');
      } catch (e) {
        if (!(e instanceof GateRequired)) throw e;
        notes.push(`No AI comparison (${e.message}); this score is measured only.`.slice(0, 200));
      }

      const real = judgement && !simulated;
      const parts = real ? [...judgedParts(judgement!), ...mParts] : mParts;
      const allNotes = [...(real ? judgement!.notes : []), ...measuredNotes(mParts, measured.measurements, refMs), ...(judgement && simulated ? judgement.notes : []), ...notes].slice(0, 6);
      const alerts: RealtimeEvent[] = [];
      await this.prisma.$transaction(async (tx) => {
        const done = await tx.styleScore.updateMany({
          where: { id, status: 'running' },
          data: {
            status: 'ready', score: overall(parts), parts: JSON.parse(JSON.stringify(parts)), notes: allNotes, guidance: judgement?.guidance || null,
            source: real ? 'ai' : 'measured', providerId, lockedAt: null, error: null,
          },
        });
        if (!done.count) return;
        for (const [i, c] of calls.entries()) await billCall(tx, this.budget, s.workspaceId, `${tag}:${i}`, c, alerts);
      });
      alerts.forEach((e) => this.realtime.workspace(s.workspaceId, e));
    } catch (e) {
      if (this.stop.signal.aborted) return;
      const err = e as Error;
      const permanent = e instanceof StepError && !e.retryable;
      logger.warn({ err: err.message, styleScoreId: id }, 'style score failed');
      const alerts: RealtimeEvent[] = [];
      await this.prisma.$transaction(async (tx) => {
        await tx.styleScore.updateMany({
          where: { id, status: 'running' },
          data: permanent || s.attempts >= MAX_ATTEMPTS ? { status: 'failed', error: err.message.slice(0, 500), lockedAt: null } : { status: 'queued', error: err.message.slice(0, 500), lockedAt: null },
        });
        for (const [i, c] of calls.entries()) await billCall(tx, this.budget, s.workspaceId, `${tag}:${i}`, c, alerts);
      });
      alerts.forEach((ev) => this.realtime.workspace(s.workspaceId, ev));
    }
  }
}
