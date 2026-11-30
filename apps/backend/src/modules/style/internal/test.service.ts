// docs/27 phase C: test rounds for a draft Style Pack. The API queues a round; the worker claims it, draws the original
// character sheet when the pack has a character brief (once per brief, or on request), makes 3 stills for the sample
// sentence and a short clip from the first one, bills every call and stores the round next to the pack.
import { Injectable, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import type { StylePack as StylePackRow } from '@prisma/client';
import { StepError, STYLE_TEST_LIMITS, type RunStyleTestsBody, type StylePack, type StyleTestRound } from '@cf/shared';
import { config, renderFormat, runsWorker } from '../../../platform/config';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { RealtimePublisher, type RealtimeEvent } from '../../../platform/realtime';
import { AiBudget, AiGateway, GateRequired, type CallScope, type UsageCall } from '../../ai-gateway/public';
import { MediaService } from '../../media/public';
import { RenderService } from '../../render/public';
import { billCall, json } from './billing';
import { characterSheetPrompt, clipPrompt, defaultSample, packHash, shotPlans } from './tests';

const STALE_MS = 15 * 60_000;
const MAX_ATTEMPTS = 3;
const DEFAULT_PALETTE = { bg: '#14141a', fg: '#f5f3ee', accent: '#7c6cf0' };

/** A stored round: asset ids (the view turns them into URLs). */
export interface StoredRound extends Omit<StyleTestRound, 'shots' | 'clip'> {
  key: string;
  shots: { label: string; assetId: string; prompt: string; providerId: string; simulated: boolean }[];
  clip: { assetId: string; providerId: string; simulated: boolean } | null;
}
export interface TestRequest { sample: string; newCharacter: boolean; round: number }

const isJpeg = (b: Buffer) => b[0] === 0xff && b[1] === 0xd8;

@Injectable()
export class StyleTestService implements OnApplicationBootstrap, OnModuleDestroy {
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

  /** Queues a test round on a draft pack. Throws StepError (→ 409) when it cannot run now. */
  async queue(p: StylePackRow, body: RunStyleTestsBody): Promise<StylePackRow> {
    if (p.status !== 'draft' || !p.pack) throw new StepError('PermanentError', 'Test shots run on a draft Style Pack.');
    if (p.testStatus === 'queued' || p.testStatus === 'running') throw new StepError('PermanentError', 'Test shots are already being made for this pack.');
    const project = await this.prisma.project.findUniqueOrThrow({ where: { id: p.projectId }, select: { title: true, topic: true, brief: true } });
    const last = p.tests as unknown as StoredRound | null;
    const request: TestRequest = { sample: body.sample ?? last?.sample ?? defaultSample(project), newCharacter: !!body.newCharacter, round: (last?.round ?? 0) + 1 };
    const done = await this.prisma.stylePack.updateMany({
      where: { id: p.id, status: 'draft', testStatus: p.testStatus },
      data: { testStatus: 'queued', testAttempts: 0, testError: null, testLockedAt: null, testRequest: json(request) },
    });
    if (!done.count) throw new StepError('PermanentError', 'The Style Pack changed. Reload and try again.');
    return this.prisma.stylePack.findUniqueOrThrow({ where: { id: p.id } });
  }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (!this.stop.signal.aborted && (await this.runNext())) { /* drain */ }
    } catch (e) {
      logger.warn({ err: (e as Error).message }, 'style test tick failed');
    } finally {
      this.busy = false;
    }
  }

  async runNext(): Promise<boolean> {
    const stale = new Date(Date.now() - STALE_MS);
    const next = await this.prisma.stylePack.findFirst({
      where: { OR: [{ testStatus: 'queued' }, { testStatus: 'running', testLockedAt: { lt: stale } }], testAttempts: { lt: MAX_ATTEMPTS } },
      orderBy: { updatedAt: 'asc' },
    });
    if (!next) {
      await this.prisma.stylePack.updateMany({ where: { testStatus: 'running', testLockedAt: { lt: stale }, testAttempts: { gte: MAX_ATTEMPTS } }, data: { testStatus: 'failed', testError: 'The test shots did not finish. Try again.', testLockedAt: null } });
      return false;
    }
    const claimed = await this.prisma.stylePack.updateMany({
      where: { id: next.id, testStatus: next.testStatus, testAttempts: next.testAttempts },
      data: { testStatus: 'running', testLockedAt: new Date(), testAttempts: { increment: 1 }, testError: null },
    });
    if (!claimed.count) return true;
    await this.run(next.id);
    return true;
  }

  async run(id: string) {
    const p = await this.prisma.stylePack.findUniqueOrThrow({ where: { id } });
    const calls: { key: string; usage: UsageCall }[] = [];
    const req = p.testRequest as unknown as TestRequest;
    const tag = `style-test:${p.id}:r${req.round}:a${p.testAttempts}`;
    try {
      if (!p.pack) throw new StepError('PermanentError', 'The Style Pack has no content.');
      const pack = p.pack as unknown as StylePack;
      const project = await this.prisma.project.findUniqueOrThrow({ where: { id: p.projectId }, include: { client: { include: { brandKit: true } } } });
      const colors = (project.client.brandKit?.colors ?? {}) as Record<string, string>;
      // docs/27 decision 2: brand colours are the default.
      const palette = { bg: colors.background ?? colors.bg ?? DEFAULT_PALETTE.bg, fg: colors.text ?? colors.fg ?? DEFAULT_PALETTE.fg, accent: colors.primary ?? colors.accent ?? DEFAULT_PALETTE.accent };
      const { width, height, fps } = renderFormat;
      const scope: CallScope = { workspaceId: p.workspaceId, projectId: p.projectId, node: 'image', attempt: p.testAttempts, label: 'Style test shots' };
      const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(600_000)]);
      const notes: string[] = [];
      const image = async (key: string, label: string, prompt: string, sceneNo: number, reference?: Buffer) => {
        try {
          const call = await this.gateway.call<Buffer>({ ...scope, label: `Style test: ${label}` }, 'image', {
            kind: 'image', prompt, caption: '', palette, sceneNo, seed: `${p.id}:${key}`, width, height, ...(reference ? { reference } : {}),
          }, signal);
          const { data, capability: _c, ...usage } = call;
          calls.push({ key: `${tag}:${key}`, usage });
          return { data, providerId: call.providerId, simulated: !!call.simulated };
        } catch (e) {
          if (e instanceof GateRequired) throw new StepError('PermanentError', `No image provider can make the test shots: ${e.message}`);
          throw e;
        }
      };
      const put = (key: string, kind: 'image' | 'clip', body: Buffer, providerId: string, durationMs?: number) =>
        this.media.put({
          workspaceId: p.workspaceId, projectId: p.projectId, kind, body, mime: kind === 'clip' ? 'video/mp4' : isJpeg(body) ? 'image/jpeg' : 'image/png',
          providerId, idempotencyKey: `${tag}:${key}`, ...(durationMs ? { durationMs } : {}),
        });

      // The original character: drawn once per brief (or on request) and reused as the character reference image.
      const brief = pack.characterBrief?.trim() || null;
      let sheetId = brief ? p.characterSheetAssetId : null;
      let sheet: Buffer | null = null;
      if (brief && (req.newCharacter || !sheetId || p.characterSheetBrief !== brief)) {
        const img = await image('character', 'character sheet', characterSheetPrompt(pack), 0);
        sheetId = (await put('character', 'image', img.data, img.providerId)).id;
        sheet = img.data;
      } else if (sheetId) {
        sheet = await this.media.getBuffer(sheetId);
      }

      const shots: StoredRound['shots'] = [];
      const bodies: Buffer[] = [];
      for (const [k, plan] of shotPlans(pack, req.sample, !!sheet).entries()) {
        const img = await image(`shot${k + 1}`, plan.label.toLowerCase(), plan.prompt, k + 1, plan.useCharacter && sheet ? sheet : undefined);
        const a = await put(`shot${k + 1}`, 'image', img.data, img.providerId);
        shots.push({ label: plan.label, assetId: a.id, prompt: plan.prompt, providerId: img.providerId, simulated: img.simulated });
        bodies.push(img.data);
      }

      // A short clip from the opening shot. No video provider is not a failure: the stills are still worth reviewing.
      let clip: StoredRound['clip'] = null;
      const durationMs = STYLE_TEST_LIMITS.clipSeconds * 1000;
      try {
        const call = await this.gateway.call<Buffer>({ ...scope, node: 'video', label: 'Style test: clip' }, 'video', {
          kind: 'video', png: bodies[0]!, prompt: clipPrompt(pack, req.sample), durationMs, seed: `${p.id}:clip`, width, height, fps,
        }, signal);
        const { data, capability: _c, ...usage } = call;
        calls.push({ key: `${tag}:clip`, usage });
        const body = call.simulated ? data : await this.render.conformClip(data, { durationMs, width, height, fps }, signal);
        clip = { assetId: (await put('clip', 'clip', body, call.providerId, durationMs)).id, providerId: call.providerId, simulated: !!call.simulated };
      } catch (e) {
        if (this.stop.signal.aborted) throw e;
        const why = e instanceof GateRequired ? `no AI video provider is available (${e.message})` : (e as Error).message;
        notes.push(`No test clip: ${why}`.slice(0, 240));
        logger.info({ stylePackId: id, err: (e as Error).message }, 'style test clip skipped');
      }
      if (shots.some((s) => s.simulated)) notes.push('Simulated images: connect an image provider to see the real look.');

      const round: StoredRound = { round: req.round, sample: req.sample, key: packHash(pack), shots, clip, notes, finishedAt: new Date().toISOString() };
      const alerts: RealtimeEvent[] = [];
      await this.prisma.$transaction(async (tx) => {
        const done = await tx.stylePack.updateMany({
          where: { id, testStatus: 'running' },
          data: { testStatus: 'ready', tests: json(round), testLockedAt: null, testError: null, ...(brief ? { characterSheetAssetId: sheetId, characterSheetBrief: brief } : {}) },
        });
        if (!done.count) return;
        for (const c of calls) await billCall(tx, this.budget, p.workspaceId, c.key, c.usage, alerts);
      });
      alerts.forEach((e) => this.realtime.workspace(p.workspaceId, e));
    } catch (e) {
      if (this.stop.signal.aborted) return;
      const err = e as Error;
      const permanent = e instanceof StepError && !e.retryable;
      logger.warn({ err: err.message, stylePackId: id }, 'style test shots failed');
      const alerts: RealtimeEvent[] = [];
      await this.prisma.$transaction(async (tx) => {
        await tx.stylePack.updateMany({
          where: { id, testStatus: 'running' },
          data: permanent || p.testAttempts >= MAX_ATTEMPTS
            ? { testStatus: 'failed', testError: err.message.slice(0, 500), testLockedAt: null }
            : { testStatus: 'queued', testError: err.message.slice(0, 500), testLockedAt: null },
        });
        for (const c of calls) await billCall(tx, this.budget, p.workspaceId, c.key, c.usage, alerts); // calls that ran are billed
      });
      alerts.forEach((ev) => this.realtime.workspace(p.workspaceId, ev));
    }
  }
}
