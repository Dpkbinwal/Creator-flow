// docs/27 phase B: building Style Packs. The API queues a new version; the worker claims it, sends every analysed
// reference's contact sheets to a vision model in one call, validates the JSON (one repair), pulls the chosen key screens
// out of the originals at full size as style reference frames, bills the call, and stores a draft.
import { Injectable, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import type { StylePack as StylePackRow, StyleReference } from '@prisma/client';
import { StepError, StyleRead, type StyleMeasurements, type StylePack, type StylePackView, type StyleTestsView, type UpdateStylePackBody } from '@cf/shared';
import { config, runsWorker } from '../../../platform/config';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { RealtimePublisher, type RealtimeEvent } from '../../../platform/realtime';
import { AiBudget, AiGateway, GateRequired, type CallScope, type TextImage, type UsageCall } from '../../ai-gateway/public';
import { MediaService } from '../../media/public';
import { RenderService } from '../../render/public';
import { billCall, json, sha } from './billing';
import type { StoredRound, TestRequest } from './test.service';
import { packHash } from './tests';
import { readFromMeasurements, styleRepairUser, styleSystem, styleUser, STYLE_PROMPT_VERSION, tileTime, toPack, type RefInput } from './pack';

const STALE_MS = 15 * 60_000;
const MAX_ATTEMPTS = 3;
const MAX_REFS = 3;
const MAX_SHEETS_PER_REF = 3;

/** The references a pack is built from, as a key: a change (add, remove, re-analyse) makes older packs stale. */
export const refsKey = (refs: Pick<StyleReference, 'id' | 'updatedAt'>[]) => sha(refs.map((r) => `${r.id}@${r.updatedAt.toISOString()}`).sort().join('|'));

@Injectable()
export class StylePackService implements OnApplicationBootstrap, OnModuleDestroy {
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

  readyRefs(projectId: string) {
    return this.prisma.styleReference.findMany({ where: { projectId, status: 'ready' }, orderBy: { createdAt: 'asc' }, take: MAX_REFS });
  }

  async view(p: StylePackRow, currentKey?: string): Promise<StylePackView> {
    const key = currentKey ?? refsKey(await this.readyRefs(p.projectId));
    return {
      id: p.id, version: p.version, status: p.status as StylePackView['status'], error: p.error,
      pack: (p.pack as unknown as StylePack | null) ?? null,
      styleRefs: p.styleRefAssetIds.map((id, i) => ({ url: this.media.fileUrl(id), role: (p.styleRefRoles[i] ?? 'scene') as 'character' | 'scene' | 'graphic' })),
      providerId: p.providerId, stale: p.sourceKey !== key, editedAt: p.editedAt?.toISOString() ?? null, approvedAt: p.approvedAt?.toISOString() ?? null,
      createdAt: p.createdAt.toISOString(),
      characterSheet: p.characterSheetAssetId ? this.media.fileUrl(p.characterSheetAssetId) : null,
      tests: this.testsView(p),
    };
  }

  private testsView(p: StylePackRow): StyleTestsView {
    const last = p.tests as unknown as StoredRound | null;
    const req = p.testRequest as unknown as TestRequest | null;
    const pack = p.pack as unknown as StylePack | null;
    const running = p.testStatus === 'queued' || p.testStatus === 'running';
    return {
      status: p.testStatus as StyleTestsView['status'],
      error: p.testError,
      sample: (running ? req?.sample : last?.sample) ?? req?.sample ?? null,
      last: last ? {
        round: last.round, sample: last.sample, notes: last.notes, finishedAt: last.finishedAt,
        shots: last.shots.map(({ assetId, ...x }) => ({ ...x, url: this.media.fileUrl(assetId) })),
        clip: last.clip ? { url: this.media.fileUrl(last.clip.assetId), providerId: last.clip.providerId, simulated: last.clip.simulated } : null,
      } : null,
      outdated: !!last && !!pack && last.key !== packHash(pack),
    };
  }

  /**
   * Approves a draft: it becomes the project's active pack (new videos follow it; docs/27 phase D) and the previous
   * active one is archived. Versions stay, so an older look can be brought back with "copy to a draft" and approve.
   */
  async approve(p: StylePackRow, userId: string): Promise<StylePackRow> {
    if (p.status !== 'draft' || !p.pack) throw new StepError('PermanentError', 'Only a draft Style Pack can be approved.');
    return this.prisma.$transaction(async (tx) => {
      await tx.stylePack.updateMany({ where: { projectId: p.projectId, status: 'active' }, data: { status: 'archived' } });
      const done = await tx.stylePack.updateMany({ where: { id: p.id, status: 'draft' }, data: { status: 'active', approvedBy: userId, approvedAt: new Date() } });
      if (!done.count) throw new StepError('PermanentError', 'The Style Pack changed. Reload and try again.');
      return tx.stylePack.findUniqueOrThrow({ where: { id: p.id } });
    });
  }

  /** Stops using the active pack: new videos go back to the brand kit and defaults. */
  async retire(p: StylePackRow): Promise<StylePackRow> {
    if (p.status !== 'active') throw new StepError('PermanentError', 'Only the active Style Pack can be turned off.');
    await this.prisma.stylePack.updateMany({ where: { id: p.id, status: 'active' }, data: { status: 'archived' } });
    return this.prisma.stylePack.findUniqueOrThrow({ where: { id: p.id } });
  }

  /**
   * A new draft version with the same content as an approved or older pack (no AI call), to change it or bring an
   * older look back. The character sheet and the last test round come along.
   */
  async copyToDraft(p: StylePackRow, userId: string): Promise<StylePackRow> {
    if (!p.pack || !['active', 'archived'].includes(p.status)) throw new StepError('PermanentError', 'Only an approved or older Style Pack can be copied.');
    return this.prisma.$transaction(async (tx) => {
      const open = await tx.stylePack.findFirst({ where: { projectId: p.projectId, status: { in: ['queued', 'building', 'draft'] } }, select: { version: true, status: true } });
      if (open) throw new StepError('PermanentError', open.status === 'draft' ? `Version ${open.version} is already a draft: edit or approve that one.` : 'A Style Pack is being built for this project.');
      const v = (await tx.stylePack.aggregate({ where: { projectId: p.projectId }, _max: { version: true } }))._max.version ?? 0;
      return tx.stylePack.create({
        data: {
          workspaceId: p.workspaceId, projectId: p.projectId, version: v + 1, status: 'draft', pack: json(p.pack), styleRefAssetIds: p.styleRefAssetIds, styleRefRoles: p.styleRefRoles,
          sourceKey: p.sourceKey, providerId: p.providerId, createdBy: userId,
          characterSheetAssetId: p.characterSheetAssetId, characterSheetBrief: p.characterSheetBrief,
          ...(p.tests ? { tests: json(p.tests), testStatus: 'ready' } : {}),
        },
      });
    });
  }

  /** Queues a new version built from the project's analysed references. */
  async queue(workspaceId: string, projectId: string, userId: string): Promise<StylePackRow> {
    const refs = await this.readyRefs(projectId);
    if (!refs.length) throw new StepError('PermanentError', 'Add a style reference and wait for its analysis first.');
    return this.prisma.$transaction(async (tx) => {
      const busy = await tx.stylePack.findFirst({ where: { projectId, status: { in: ['queued', 'building'] } }, select: { id: true } });
      if (busy) throw new StepError('PermanentError', 'A Style Pack is already being built for this project.');
      const v = (await tx.stylePack.aggregate({ where: { projectId }, _max: { version: true } }))._max.version ?? 0;
      return tx.stylePack.create({ data: { workspaceId, projectId, version: v + 1, sourceKey: refsKey(refs), createdBy: userId } });
    });
  }

  /** Edits a draft in place (the version stays; who and when is recorded). */
  async edit(p: StylePackRow, userId: string, b: UpdateStylePackBody): Promise<StylePackRow> {
    const cur = p.pack as unknown as StylePack;
    const next: StylePack = {
      ...cur,
      ...(b.summary !== undefined ? { summary: b.summary } : {}),
      ...(b.stylePrompt !== undefined ? { stylePrompt: b.stylePrompt } : {}),
      ...(b.negativePrompt !== undefined ? { negativePrompt: b.negativePrompt } : {}),
      ...(b.characterBrief !== undefined ? { characterBrief: b.characterBrief } : {}),
      ...(b.presets !== undefined ? { presets: toPack({ ...cur, presets: b.presets }, [], cur.source).presets } : {}),
      graphics: { ...cur.graphics, ...(b.captionStyle ? { captionStyle: b.captionStyle } : {}), ...(b.motionEasing ? { motionEasing: b.motionEasing } : {}), ...(b.overlays ? { overlays: b.overlays } : {}) },
      music: { ...cur.music, ...(b.musicMood ? { mood: b.musicMood } : {}) },
    };
    return this.prisma.stylePack.update({ where: { id: p.id }, data: { pack: json(next), editedBy: userId, editedAt: new Date() } });
  }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (!this.stop.signal.aborted && (await this.buildNext())) { /* drain */ }
    } catch (e) {
      logger.warn({ err: (e as Error).message }, 'style pack tick failed');
    } finally {
      this.busy = false;
    }
  }

  async buildNext(): Promise<boolean> {
    const stale = new Date(Date.now() - STALE_MS);
    const next = await this.prisma.stylePack.findFirst({
      where: { OR: [{ status: 'queued' }, { status: 'building', lockedAt: { lt: stale } }], attempts: { lt: MAX_ATTEMPTS } },
      orderBy: { createdAt: 'asc' },
    });
    if (!next) {
      await this.prisma.stylePack.updateMany({ where: { status: 'building', lockedAt: { lt: stale }, attempts: { gte: MAX_ATTEMPTS } }, data: { status: 'failed', error: 'The build did not finish. Try again.', lockedAt: null } });
      return false;
    }
    const claimed = await this.prisma.stylePack.updateMany({ where: { id: next.id, status: next.status, attempts: next.attempts }, data: { status: 'building', lockedAt: new Date(), attempts: { increment: 1 }, error: null } });
    if (!claimed.count) return true;
    await this.build(next.id);
    return true;
  }

  async build(id: string) {
    const p = await this.prisma.stylePack.findUniqueOrThrow({ where: { id } });
    const calls: UsageCall[] = [];
    try {
      const rows = await this.readyRefs(p.projectId);
      if (!rows.length) throw new StepError('PermanentError', 'The project has no analysed style references any more.');
      const refs: (RefInput & { row: StyleReference; sheetBufs: Buffer[] })[] = [];
      for (const [i, r] of rows.entries()) {
        const sheetBufs = await Promise.all(r.sheetAssetIds.slice(0, MAX_SHEETS_PER_REF).map((a) => this.media.getBuffer(a)));
        refs.push({ index: i + 1, kind: r.kind as 'video' | 'image', name: r.name, measurements: r.measurements as unknown as StyleMeasurements, sheets: sheetBufs.length, row: r, sheetBufs });
      }
      const images: TextImage[] = refs.flatMap((r) => r.sheetBufs.map((data) => ({ mime: 'image/jpeg' as const, data })));
      const user = styleUser(refs);
      const scope: CallScope = { workspaceId: p.workspaceId, projectId: p.projectId, node: 'story', attempt: p.attempts, label: 'Style analysis' };
      const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(240_000)]);
      const ask = async (prompt: string) => {
        const call = await this.gateway.call<string>(scope, 'text', {
          kind: 'text', promptId: 'style-read', promptVersion: STYLE_PROMPT_VERSION, system: styleSystem, user: prompt, maxOutTokens: 4_000, images,
          simulate: () => JSON.stringify(readFromMeasurements(refs)),
        }, signal);
        const { data, capability: _c, ...usage } = call;
        calls.push(usage);
        let parsed;
        try { parsed = StyleRead.safeParse(JSON.parse(data)); } catch { parsed = null; }
        return { call, parsed };
      };

      let read: StyleRead;
      let source: StylePack['source'];
      let providerId: string | null;
      try {
        let a = await ask(user);
        if (!a.parsed?.success) {
          const problems = a.parsed ? a.parsed.error.issues.map((x) => `${x.path.join('.') || '(root)'}: ${x.message}`) : ['The answer was not JSON'];
          a = await ask(styleRepairUser(user, problems));
          if (!a.parsed?.success) throw new StepError('BadOutputError', `The AI could not describe the style in the required shape (${problems.slice(0, 3).join('; ')}).`);
        }
        read = a.parsed.data;
        source = a.call.simulated ? 'measurements' : 'ai';
        providerId = a.call.providerId;
      } catch (e) {
        // No vision-capable provider (or the budget is spent): build from the measurements so the team still gets a pack.
        if (!(e instanceof GateRequired)) throw e;
        read = readFromMeasurements(refs);
        read.gaps = [`No AI read: ${e.message}`.slice(0, 160), ...read.gaps].slice(0, 5);
        source = 'measurements';
        providerId = null;
      }

      // The chosen key screens, pulled from the originals at full size (the sheets are thumbnails).
      const files = new Map<string, Buffer>();
      const picks: { assetId: string; role: string }[] = [];
      const seen = new Set<string>();
      for (const [k, t] of read.keyScreens.entries()) {
        const r = refs[t.ref - 1];
        if (!r) continue;
        const at = tileTime(t, r.kind, r.measurements);
        const key = `${t.ref}:${at}`;
        if (at === undefined || seen.has(key)) continue;
        seen.add(key);
        if (!files.has(r.row.assetId)) files.set(r.row.assetId, await this.media.getBuffer(r.row.assetId));
        const jpeg = await this.render.thumbnail(files.get(r.row.assetId)!, { atMs: at === null ? 0 : Math.round(at * 1000), maxWidth: 1080 });
        const put = await this.media.put({ workspaceId: p.workspaceId, projectId: p.projectId, kind: 'preview', body: jpeg, mime: 'image/jpeg', providerId: 'style-pack', idempotencyKey: `style-pack:${p.id}:a${p.attempts}:ref:${k}` });
        picks.push({ assetId: put.id, role: t.role });
      }

      const pack = toPack(read, refs, source);
      const alerts: RealtimeEvent[] = [];
      await this.prisma.$transaction(async (tx) => {
        const done = await tx.stylePack.updateMany({
          where: { id, status: 'building' },
          data: { status: 'draft', pack: json(pack), styleRefAssetIds: picks.map((x) => x.assetId), styleRefRoles: picks.map((x) => x.role), providerId, lockedAt: null, error: null, sourceKey: refsKey(rows) },
        });
        if (!done.count) return;
        // Older drafts give way to this one (an approved pack stays until a new one is approved).
        await tx.stylePack.updateMany({ where: { projectId: p.projectId, status: 'draft', id: { not: id } }, data: { status: 'archived' } });
        for (const [i, c] of calls.entries()) await billCall(tx, this.budget, p.workspaceId, `style-pack:${p.id}:a${p.attempts}:${i}`, c, alerts);
      });
      alerts.forEach((e) => this.realtime.workspace(p.workspaceId, e));
    } catch (e) {
      if (this.stop.signal.aborted) return;
      const err = e as Error;
      const permanent = e instanceof StepError && !e.retryable;
      logger.warn({ err: err.message, stylePackId: id }, 'style pack build failed');
      const alerts: RealtimeEvent[] = [];
      await this.prisma.$transaction(async (tx) => {
        await tx.stylePack.updateMany({
          where: { id, status: 'building' },
          data: permanent || p.attempts >= MAX_ATTEMPTS ? { status: 'failed', error: err.message.slice(0, 500), lockedAt: null } : { status: 'queued', error: err.message.slice(0, 500), lockedAt: null },
        });
        // Calls that did run are still billed.
        for (const [i, c] of calls.entries()) await billCall(tx, this.budget, p.workspaceId, `style-pack:${p.id}:a${p.attempts}:${i}`, c, alerts);
      });
      alerts.forEach((ev) => this.realtime.workspace(p.workspaceId, ev));
    }
  }
}
