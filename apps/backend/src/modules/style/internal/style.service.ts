// docs/27 phase A: project style references. The API adds/removes them; the worker claims queued ones from the database
// (crash-safe: a stale claim is taken again), measures them with ffmpeg and stores keyframe contact sheets.
import { Injectable, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import type { StyleReference } from '@prisma/client';
import { STYLE_REF_LIMITS, StepError, type StyleMeasurements, type StyleReferenceView } from '@cf/shared';
import { config, runsWorker } from '../../../platform/config';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { MediaService } from '../../media/public';
import { RenderService } from '../../render/public';

const STALE_MS = 10 * 60_000; // a claim older than this belongs to a worker that died
const MAX_ATTEMPTS = 3;

/** What is stored in `measurements`: the public numbers plus the time span of each contact sheet. */
type Stored = StyleMeasurements & { sheetSpans?: [number | null, number | null][] };

@Injectable()
export class StyleService implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private busy = false;
  private readonly stop = new AbortController();

  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    private readonly render: RenderService,
  ) {}

  onApplicationBootstrap() {
    if (runsWorker) this.timer = setInterval(() => void this.tick(), config.STYLE_TICK_MS);
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.stop.abort();
  }

  view(r: StyleReference): StyleReferenceView {
    const m = (r.measurements as Stored | null) ?? null;
    const spans = m?.sheetSpans ?? [];
    const { sheetSpans: _s, ...measurements } = m ?? ({} as Stored);
    return {
      id: r.id, assetId: r.assetId, kind: r.kind as 'video' | 'image', name: r.name, status: r.status as StyleReferenceView['status'], error: r.error,
      fileUrl: this.media.fileUrl(r.assetId),
      measurements: m ? (measurements as StyleMeasurements) : null,
      sheets: r.sheetAssetIds.map((id, i) => ({ url: this.media.fileUrl(id), fromS: spans[i]?.[0] ?? null, toS: spans[i]?.[1] ?? null })),
      createdAt: r.createdAt.toISOString(),
    };
  }

  /** One claim per tick; the loop never overlaps itself. */
  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (!this.stop.signal.aborted && (await this.analyseNext())) { /* drain the queue */ }
    } catch (e) {
      logger.warn({ err: (e as Error).message }, 'style reference tick failed');
    } finally {
      this.busy = false;
    }
  }

  /** Claims and analyses one reference; false when there is nothing to do. */
  async analyseNext(): Promise<boolean> {
    const stale = new Date(Date.now() - STALE_MS);
    const next = await this.prisma.styleReference.findFirst({
      where: { OR: [{ status: 'queued' }, { status: 'analysing', lockedAt: { lt: stale } }], attempts: { lt: MAX_ATTEMPTS } },
      orderBy: { createdAt: 'asc' },
    });
    if (!next) {
      // Out of attempts while stuck: say so instead of spinning forever.
      await this.prisma.styleReference.updateMany({ where: { status: 'analysing', lockedAt: { lt: stale }, attempts: { gte: MAX_ATTEMPTS } }, data: { status: 'failed', error: 'The analysis did not finish. Try again.', lockedAt: null } });
      return false;
    }
    const claimed = await this.prisma.styleReference.updateMany({
      where: { id: next.id, status: next.status, attempts: next.attempts },
      data: { status: 'analysing', lockedAt: new Date(), attempts: { increment: 1 }, error: null },
    });
    if (!claimed.count) return true; // another worker took it; look again
    await this.analyse(next.id);
    return true;
  }

  /** Measures one claimed reference and stores the result (or a readable error). */
  async analyse(id: string) {
    const r = await this.prisma.styleReference.findUniqueOrThrow({ where: { id } });
    try {
      const file = await this.media.getBuffer(r.assetId);
      const out = await this.render.measureReference(file, r.kind as 'video' | 'image', { maxVideoSeconds: STYLE_REF_LIMITS.maxVideoSeconds, maxKeyframes: STYLE_REF_LIMITS.maxKeyframes }, this.stop.signal);
      const sheets = [];
      for (let i = 0; i < out.sheets.length; i++) {
        sheets.push(await this.media.put({
          workspaceId: r.workspaceId, projectId: r.projectId, kind: 'preview', body: out.sheets[i]!.jpeg, mime: 'image/jpeg', providerId: 'style-reference',
          idempotencyKey: `style-ref:${r.id}:a${r.attempts + 1}:sheet:${i}`,
        }));
      }
      const stored: Stored = { ...out.measurements, sheetSpans: out.sheets.map((s) => [s.fromS, s.toS]) };
      await this.prisma.styleReference.updateMany({
        where: { id, status: 'analysing' }, // removed or reset meanwhile: drop the result
        data: { status: 'ready', measurements: stored as object, sheetAssetIds: sheets.map((s) => s.id), lockedAt: null, error: null },
      });
    } catch (e) {
      if (this.stop.signal.aborted) return; // shutting down: the stale claim is retried by the next worker
      const err = e as Error;
      const permanent = e instanceof StepError && !e.retryable; // bad file, too long: retrying cannot help
      logger.warn({ err: err.message, styleReferenceId: id }, 'style reference analysis failed');
      await this.prisma.styleReference.updateMany({
        where: { id, status: 'analysing' },
        data: permanent || r.attempts + 1 >= MAX_ATTEMPTS
          ? { status: 'failed', error: err.message.slice(0, 500), lockedAt: null }
          : { status: 'queued', error: err.message.slice(0, 500), lockedAt: null },
      });
    }
  }
}
