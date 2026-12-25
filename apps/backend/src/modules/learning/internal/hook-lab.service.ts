import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleInit } from '@nestjs/common';
import { Prisma, type HookTest, type HookVariant, type Script } from '@prisma/client';
import { createHash } from 'crypto';
import {
  classifyHook, HOOK_AUTO_PICK_HOURS, HOOK_AUTO_PICK_VIEWS, HOOK_LABELS, HOOK_SIM_TIME_SCALE, HOOK_TYPE_LABELS, HOOK_TYPES, StepError,
  type EditHookVariantBody, type GenerateHooksBody, type HookLabel, type HookLabView, type HookScoreFactor, type HookTestView, type HookType,
  type HookVariantView, type PatchHookTestBody, type PickHookWinnerResult, type SocialPlatform,
} from '@cf/shared';
import { runsWorker } from '../../../platform/config';
import { AppError, Errors } from '../../../platform/errors';
import { InteractiveJobs } from '../../../platform/interactive';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { RealtimePublisher, type RealtimeEvent } from '../../../platform/realtime';
import { PeriodicJobs } from '../../../platform/scheduler';
import { resolveVideo, type VideoScope } from '../../../platform/videos';
import { AiBudget, AiGateway, GateRequired, type CallScope } from '../../ai-gateway/public';
import { AuditService } from '../../audit/public';
import { Policy, type AuthContext } from '../../auth/public';
import { ContentService } from '../../content/public';
import { MediaService } from '../../media/public';
import { RunsService } from '../../orchestration/public';
import { hookWriterPrompt } from './hook-prompts';
import { leaderOf, scoreHook, simulateMetrics, type Basis, type StoredMetrics, type WriterInput } from './hook-score';
import { LearningService } from './learning.service';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const HOUR = 3600_000;
export const GENERATE_JOB = 'hooks.generate';
/** How often the worker refreshes running tests and decides the ones that are due. */
const TICK_MS = 5 * 60_000;
/** Posts that can still take a new cover (not yet uploading or out). */
const COVERABLE = ['scheduled', 'queued', 'held', 'needs_decision'];

/** The opening line replaced in scene 1's narration: the old hook where it appears, else the first sentence. */
export function withOpening(text: string, oldHook: string, newHook: string): string {
  if (oldHook && text.includes(oldHook)) return text.replace(oldHook, newHook).slice(0, 600);
  const m = text.match(/^[^.!?]*[.!?]+\s*/);
  const rest = m ? text.slice(m[0].length) : '';
  return `${newHook}${/[.!?]$/.test(newHook) ? '' : '.'} ${rest}`.trim().slice(0, 600);
}

/**
 * docs/38 §3.7 Hook lab. For one video: write three openings (hook line + cover text) on a worker, score each with the
 * learning loop (the client's hook-type arm, else the workspace's, else a prior; plus named heuristics), run a live test
 * (simulated until platform split-test access, and labelled so), pick the winner by hand or on its own after 48 h or
 * 2,000 views, rewrite the script's opening line as a new version, and feed the result to the learning loop.
 */
@Injectable()
export class HookLabService implements OnModuleInit, OnApplicationBootstrap {
  @Inject(PeriodicJobs) private readonly periodic!: PeriodicJobs;
  private inflight: Promise<string[]> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: InteractiveJobs,
    private readonly gateway: AiGateway,
    private readonly budget: AiBudget,
    private readonly realtime: RealtimePublisher,
    private readonly audit: AuditService,
    private readonly media: MediaService,
    private readonly content: ContentService,
    private readonly learning: LearningService,
    private readonly runs: RunsService,
  ) {}

  onModuleInit() {
    this.jobs.register<{ a: AuthContext; videoId: string; guidance?: string }>(GENERATE_JOB, (d) => this.generateNow(d.a, d.videoId, d.guidance));
  }

  onApplicationBootstrap() {
    if (!runsWorker) return;
    this.periodic.every('hooks.autopick', TICK_MS, () => this.tick());
  }

  // ───────────────────────── reads ─────────────────────────

  private latestScript(sc: VideoScope) {
    return this.prisma.script.findFirst({ where: { videoId: sc.video.id, language: sc.settings.language }, orderBy: { version: 'desc' } });
  }

  /** Hours a test has run: simulated tests on the fast clock (HOOK_SIM_TIME_SCALE), real ones on the wall clock. */
  private hoursIn(t: Pick<HookTest, 'startedAt' | 'decidedAt' | 'simulated'>, now = new Date()): number {
    if (!t.startedAt) return 0;
    const end = t.decidedAt ?? now;
    const h = Math.max(0, end.getTime() - t.startedAt.getTime()) / HOUR;
    return Math.round(h * (t.simulated ? HOOK_SIM_TIME_SCALE : 1) * 10) / 10;
  }

  private shownAs(platforms: SocialPlatform[], label: HookLabel): string {
    if (platforms.includes('instagram')) return label === 'A' ? 'Main post' : 'Trial reel';
    if (platforms.includes('youtube')) return 'Test & Compare';
    return label === 'A' ? 'Main post' : 'Trial post';
  }

  /** A running simulated test's numbers as of now; a decided (or real) test's stored numbers. */
  private metricsOf(t: HookTest, variants: HookVariant[], platforms: SocialPlatform[], now = new Date()): StoredMetrics[] {
    if (t.status === 'running' && t.simulated) {
      return simulateMetrics(t.id, variants.map((v) => ({ label: v.label as HookLabel, score: v.predictedScore, hookText: v.hookText, coverText: v.coverText, hookType: v.hookType as HookType, shownAs: this.shownAs(platforms, v.label as HookLabel) })), this.hoursIn(t, now));
    }
    return (t.metrics as unknown as StoredMetrics[] | null) ?? [];
  }

  private testView(t: HookTest, variants: HookVariant[], platforms: SocialPlatform[], now = new Date()): HookTestView {
    const rows = this.metricsOf(t, variants, platforms, now).sort((a, b) => a.label.localeCompare(b.label));
    const span = (HOOK_AUTO_PICK_HOURS * HOUR) / (t.simulated ? HOOK_SIM_TIME_SCALE : 1);
    return {
      id: t.id, status: t.status as HookTestView['status'], startedAt: t.startedAt?.toISOString() ?? null, decidedAt: t.decidedAt?.toISOString() ?? null,
      hoursIn: this.hoursIn(t, now), totalViews: rows.reduce((s, r) => s + r.views, 0),
      winnerLabel: (t.winnerLabel as HookLabel | null) ?? null, decidedBy: (t.decidedBy as 'manual' | 'auto' | null) ?? null,
      leader: leaderOf(rows), autoPick: t.autoPick,
      autoPickAt: t.status === 'running' && t.autoPick && t.startedAt ? new Date(t.startedAt.getTime() + span).toISOString() : null,
      simulated: t.simulated, appliedScriptVersion: t.appliedScriptVersion,
      metrics: rows.map(({ label, shownAs, views, hold3s, avgWatched, shares }) => ({ label, shownAs, views, hold3s, avgWatched, shares })),
    };
  }

  private async variantView(v: HookVariant, basis: Record<HookType, Basis>): Promise<HookVariantView> {
    const t = (HOOK_TYPES as readonly string[]).includes(v.hookType) ? (v.hookType as HookType) : classifyHook(v.hookText);
    return {
      label: v.label as HookLabel, hookText: v.hookText, coverText: v.coverText, hookType: t, hookTypeLabel: HOOK_TYPE_LABELS[t],
      score: v.predictedScore, why: v.why, factors: (v.factors as unknown as HookScoreFactor[]) ?? [], basis: basis[t],
      coverAssetId: v.coverAssetId, coverUrl: v.coverAssetId ? this.media.fileUrl(v.coverAssetId) : null,
      scriptVersion: v.scriptVersion, simulated: v.simulated, createdAt: v.createdAt.toISOString(),
    };
  }

  async view(a: AuthContext, videoId: string): Promise<HookLabView> {
    Policy.assert(a, 'hooks.read');
    const sc = await resolveVideo(this.prisma, a.workspaceId, { videoId });
    return this.render(a.workspaceId, sc);
  }

  private async render(workspaceId: string, sc: VideoScope, now = new Date()): Promise<HookLabView> {
    const db = this.prisma.tenant(workspaceId);
    const [script, mv, rows, test, basis] = await Promise.all([
      this.latestScript(sc),
      db.mediaVersion.findFirst({ where: { videoId: sc.video.id, master: true }, orderBy: { version: 'desc' }, select: { thumbAssetId: true } }),
      db.hookVariant.findMany({ where: { videoId: sc.video.id } }),
      db.hookTest.findFirst({ where: { videoId: sc.video.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }),
      this.learning.hookBasis(workspaceId, sc.video.clientId),
    ]);
    const variants = rows.sort((x, y) => y.predictedScore - x.predictedScore || x.label.localeCompare(y.label));
    const writtenAt = Math.min(...variants.map((v) => v.createdAt.getTime()));
    // A test of an earlier set of openings is history: new openings start without one.
    const current = test && variants.length && test.createdAt.getTime() >= writtenAt ? test : null;
    return {
      videoId: sc.video.id, projectId: sc.project.id,
      thumbUrl: mv?.thumbAssetId ? this.media.fileUrl(mv.thumbAssetId) : null,
      currentHook: script?.hook ?? null, scriptVersion: script?.version ?? null,
      blocked: script ? null : 'Write or generate the script first: the openings are rewrites of its first line.',
      variants: await Promise.all(variants.map((v) => this.variantView(v, basis))),
      test: current ? this.testView(current, variants, sc.settings.platforms, now) : null,
      simulatedTests: true,
    };
  }

  // ───────────────────────── generate ─────────────────────────

  /** Runs on a worker's interactive lane (no AI call in the request); the request waits for the result. */
  generate(a: AuthContext, videoId: string, body: GenerateHooksBody) {
    Policy.assert(a, 'hooks.generate');
    return this.jobs.run<HookLabView>(GENERATE_JOB, { a, videoId, guidance: body.guidance });
  }

  async generateNow(a: AuthContext, videoId: string, guidance?: string): Promise<HookLabView> {
    Policy.assert(a, 'hooks.generate');
    const sc = await resolveVideo(this.prisma, a.workspaceId, { videoId });
    if (sc.project.status === 'archived') throw Errors.conflict('This project is archived.');
    const db = this.prisma.tenant(a.workspaceId);
    if (await db.hookTest.findFirst({ where: { videoId, status: 'running' }, select: { id: true } })) {
      throw Errors.conflict('A live test of these openings is running. Pick a winner (or let it finish) before writing new ones.');
    }
    const script = await this.latestScript(sc);
    if (!script) throw new AppError(409, 'CONFLICT', 'Write or generate the script first: the openings are rewrites of its first line.', { reason: 'no_script' });
    const ctx = await this.learning.contextFor(sc.video.clientId, `${videoId}:hooks`).catch(() => null);
    const input: WriterInput = {
      hook: script.hook, topic: sc.settings.topic ?? script.title, title: script.title, seed: `${videoId}:v${script.version}:${Date.now()}`,
      guidance: guidance ?? null, context: ctx?.lines ?? [],
    };
    const out = await this.write(a, sc, input);
    const basis = await this.learning.hookBasis(a.workspaceId, sc.video.clientId);
    const rows = out.value.variants.map((v, i) => {
      const s = scoreHook(v, basis[v.hookType]);
      return {
        workspaceId: a.workspaceId, clientId: sc.video.clientId, videoId, label: HOOK_LABELS[i]!, hookText: v.hookText, coverText: v.coverText, hookType: v.hookType,
        predictedScore: s.score, why: s.why, factors: s.factors as unknown as Prisma.InputJsonValue, scriptVersion: script.version,
        providerId: out.providerId, simulated: out.simulated, createdBy: a.userId,
      };
    });
    await this.prisma.$transaction(async (tx) => {
      await tx.hookVariant.deleteMany({ where: { videoId, workspaceId: a.workspaceId } });
      await tx.hookVariant.createMany({ data: rows });
    });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'hooks.generate', targetType: 'video', targetId: videoId, after: { scriptVersion: script.version, providerId: out.providerId, scores: rows.map((r) => `${r.label}:${r.predictedScore}`) }, ip: a.ip });
    return this.render(a.workspaceId, sc);
  }

  /** One JSON call through the gateway outside any run: routed, budget-held, billed to the workspace. */
  private async write(a: AuthContext, sc: VideoScope, input: WriterInput) {
    const p = hookWriterPrompt;
    const scope: CallScope = { workspaceId: a.workspaceId, projectId: sc.project.id, runId: null, node: 'script', attempt: 1, label: 'Hook lab openings' };
    let call;
    try {
      call = await this.gateway.call<string>(scope, 'text', {
        kind: 'text', promptId: p.id, promptVersion: p.version, system: p.system, user: p.render(input), maxOutTokens: p.maxOutTokens,
        simulate: () => JSON.stringify(p.simulate(input)),
      }, AbortSignal.timeout(90_000));
    } catch (e) {
      if (e instanceof GateRequired) throw new AppError(409, 'CONFLICT', e.message, { gate: e.reason });
      if (e instanceof StepError) throw new AppError(e.errorClass === 'TransientError' ? 503 : 422, e.errorClass === 'TransientError' ? 'DEPENDENCY_UNAVAILABLE' : 'VALIDATION_FAILED', e.message);
      throw e;
    }
    const alerts: RealtimeEvent[] = [];
    // Billed whatever the answer: the provider was paid for it.
    await this.prisma.$transaction(async (tx) => {
      const u = await tx.aiUsage.createMany({
        data: [{ workspaceId: a.workspaceId, runId: null, providerId: call.providerId, model: call.model, units: call.units as Prisma.InputJsonValue, cost: call.costUsd, latencyMs: call.latencyMs, idempotencyKey: sha(`hook-writer:${sc.video.id}:${input.seed}:${call.holdId ?? Date.now()}`) }],
        skipDuplicates: true,
      });
      if (call.holdId) await this.budget.settle(tx, (e) => alerts.push(e), call.holdId, call.costUsd, u.count > 0);
    });
    alerts.forEach((e) => this.realtime.workspace(a.workspaceId, e));
    let parsed;
    try { parsed = p.schema.safeParse(JSON.parse(call.data)); } catch { parsed = { success: false as const }; }
    if (!parsed.success) throw new AppError(502, 'DEPENDENCY_UNAVAILABLE', 'The model returned unusable openings. Try again.');
    return { value: parsed.data, providerId: call.providerId, simulated: call.simulated };
  }

  // ───────────────────────── edit ─────────────────────────

  /** Edit an opening before testing it; the score is worked out again (no AI involved, so it runs in the request). */
  async edit(a: AuthContext, videoId: string, label: HookLabel, body: EditHookVariantBody): Promise<HookLabView> {
    Policy.assert(a, 'hooks.test');
    const sc = await resolveVideo(this.prisma, a.workspaceId, { videoId });
    const db = this.prisma.tenant(a.workspaceId);
    const v = await db.hookVariant.findFirst({ where: { videoId, label } });
    if (!v) throw Errors.notFound('Opening');
    if (await db.hookTest.findFirst({ where: { videoId, status: 'running' }, select: { id: true } })) throw Errors.conflict('Openings cannot change while their live test runs.');
    if (body.coverAssetId) {
      const asset = await this.media.findInWorkspace(body.coverAssetId, a.workspaceId);
      if (!asset) throw Errors.notFound('Media asset');
      if (!/^image\/(jpeg|png)$/.test(asset.mime)) throw new AppError(400, 'VALIDATION_FAILED', 'A cover must be a JPEG or PNG picture.');
    }
    const hookText = body.hookText ?? v.hookText;
    const coverText = body.coverText ?? v.coverText;
    // A new line keeps its declared type unless the words clearly say otherwise (bold_claim is the classifier's "no signal").
    const guessed = body.hookText && body.hookText !== v.hookText ? classifyHook(hookText) : null;
    const hookType: HookType = body.hookType ?? (guessed && guessed !== 'bold_claim' ? guessed : (v.hookType as HookType));
    const basis = await this.learning.hookBasis(a.workspaceId, sc.video.clientId);
    const s = scoreHook({ hookText, coverText, hookType }, basis[hookType]);
    await db.hookVariant.update({
      where: { id: v.id },
      data: { hookText, coverText, hookType, predictedScore: s.score, why: s.why, factors: s.factors as unknown as Prisma.InputJsonValue, ...(body.coverAssetId !== undefined ? { coverAssetId: body.coverAssetId } : {}) },
    });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'hooks.edit', targetType: 'video', targetId: videoId, before: { label, hookText: v.hookText, coverText: v.coverText }, after: { label, hookText, coverText, score: s.score }, ip: a.ip });
    return this.render(a.workspaceId, sc);
  }

  // ───────────────────────── test ─────────────────────────

  async startTest(a: AuthContext, videoId: string, autoPick: boolean): Promise<HookLabView> {
    Policy.assert(a, 'hooks.test');
    const sc = await resolveVideo(this.prisma, a.workspaceId, { videoId });
    const db = this.prisma.tenant(a.workspaceId);
    const variants = await db.hookVariant.findMany({ where: { videoId } });
    if (variants.length < 2) throw Errors.conflict('Write the openings first: a test needs at least two.');
    try {
      // Split testing on the platforms (Instagram trial reels, YouTube Test & Compare) is manual until the API access is
      // approved, so every test is simulated for now and says so.
      await db.hookTest.create({ data: { workspaceId: a.workspaceId, clientId: sc.video.clientId, videoId, status: 'running', startedAt: new Date(), autoPick, simulated: true, metrics: [], createdBy: a.userId } });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw Errors.conflict('A live test of this video is already running.');
      throw e;
    }
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'hooks.test.start', targetType: 'video', targetId: videoId, after: { autoPick, simulated: true, labels: variants.map((v) => v.label) }, ip: a.ip });
    return this.render(a.workspaceId, sc);
  }

  async patchTest(a: AuthContext, videoId: string, body: PatchHookTestBody): Promise<HookLabView> {
    Policy.assert(a, 'hooks.test');
    const sc = await resolveVideo(this.prisma, a.workspaceId, { videoId });
    const r = await this.prisma.tenant(a.workspaceId).hookTest.updateMany({ where: { videoId, status: 'running' }, data: { autoPick: body.autoPick } });
    if (!r.count) throw Errors.conflict('There is no running test to change.');
    return this.render(a.workspaceId, sc);
  }

  // ───────────────────────── winner ─────────────────────────

  async pickWinner(a: AuthContext, videoId: string, label: HookLabel, rerender: boolean): Promise<PickHookWinnerResult> {
    Policy.assert(a, 'hooks.decide');
    if (rerender) Policy.assert(a, 'run.control');
    const sc = await resolveVideo(this.prisma, a.workspaceId, { videoId });
    const db = this.prisma.tenant(a.workspaceId);
    const variants = await db.hookVariant.findMany({ where: { videoId } });
    if (!variants.some((v) => v.label === label)) throw Errors.notFound('Opening');
    let test = await db.hookTest.findFirst({ where: { videoId, status: 'running' } });
    if (!test) {
      // No live test: the team picks an opening straight from the predicted scores (nothing for the learning loop to learn).
      test = await db.hookTest.create({ data: { workspaceId: a.workspaceId, clientId: sc.video.clientId, videoId, status: 'running', autoPick: false, simulated: false, metrics: [], createdBy: a.userId } });
    }
    const applied = await this.decide(test, variants, sc, label, 'manual', a);
    let re: PickHookWinnerResult['rerender'] = null;
    if (rerender) re = await this.rerender(a, videoId, applied.scriptVersion);
    return { view: await this.render(a.workspaceId, sc), applied, rerender: re };
  }

  /**
   * Freezes the test's numbers and winner, rewrites the script's opening (a new version), sets the winner's cover
   * picture on posts that have not gone out, and records the result for the learning loop. Idempotent under races:
   * only the call that moves the test from running to decided applies anything.
   */
  private async decide(test: HookTest, variants: HookVariant[], sc: VideoScope, label: HookLabel, by: 'manual' | 'auto', actor: AuthContext | null): Promise<PickHookWinnerResult['applied']> {
    const now = new Date();
    const metrics = this.metricsOf(test, variants, sc.settings.platforms, now);
    const won = await this.prisma.hookTest.updateMany({
      where: { id: test.id, status: 'running' },
      data: { status: 'decided', decidedAt: now, winnerLabel: label, decidedBy: by, metrics: metrics as unknown as Prisma.InputJsonValue },
    });
    if (!won.count) throw Errors.conflict('This test was just decided. Reload to see the winner.');
    const v = variants.find((x) => x.label === label)!;
    let scriptVersion: number | null = null;
    let note: string | null = null;
    const script = await this.latestScript(sc);
    if (!script) note = 'The video has no script, so only the learning loop was updated.';
    else if (!actor) note = 'The person who started the test is no longer in the workspace, so the script was left as it was.';
    else if (script.hook === v.hookText) { scriptVersion = script.version; note = 'The script already opens with this line.'; }
    else {
      try {
        const saved = await this.content.saveScript(actor, { videoId: sc.video.id }, this.rewrite(script, v.hookText));
        scriptVersion = saved.version;
      } catch (e) {
        note = `The script was not changed: ${(e as Error).message}`;
        logger.warn({ videoId: sc.video.id, err: (e as Error).message }, 'hook winner: script not rewritten');
      }
    }
    if (scriptVersion !== null) await this.prisma.hookTest.update({ where: { id: test.id }, data: { appliedScriptVersion: scriptVersion } });
    if (v.coverAssetId) {
      await this.prisma.post.updateMany({ where: { videoId: sc.video.id, workspaceId: sc.video.workspaceId, status: { in: COVERABLE } }, data: { coverAssetId: v.coverAssetId, version: { increment: 1 } } });
    }
    const learned = await this.learning.recordHookWinner({ workspaceId: sc.video.workspaceId, clientId: sc.video.clientId, videoId: sc.video.id, hookText: v.hookText, hookType: v.hookType as HookType, language: script?.language ?? sc.settings.language });
    await this.audit.record({
      workspaceId: sc.video.workspaceId, actorKind: by === 'auto' || !actor ? 'system' : 'user', actorId: actor?.userId ?? null, action: 'hooks.winner', targetType: 'video', targetId: sc.video.id,
      after: { label, by, hookText: v.hookText, scriptVersion, simulated: test.simulated, views: metrics.reduce((s, r) => s + r.views, 0), playbookVersion: learned.playbookVersion }, ip: actor?.ip ?? null,
    });
    return { scriptVersion, note };
  }

  /** The script's next version with the winning hook as its opening line (scene 1 narration follows). */
  private rewrite(script: Script, hook: string) {
    const scenes = (script.scenes as { text: string; caption: string; assetId?: string | null }[]).map((s, i) => ({
      text: i === 0 ? withOpening(s.text, script.hook, hook) : s.text, caption: s.caption, ...(s.assetId ? { assetId: s.assetId } : {}),
    }));
    return { language: script.language as never, basedOnVersion: script.version, title: script.title, hook, body: script.body, cta: script.cta, scenes };
  }

  /** "Apply and re-render": regenerate the voice step of the video's newest run from the new script (regen limit applies). */
  private async rerender(a: AuthContext, videoId: string, scriptVersion: number | null): Promise<{ started: boolean; message: string }> {
    if (scriptVersion === null) return { started: false, message: 'Nothing to re-render: the script did not change.' };
    const run = await this.prisma.tenant(a.workspaceId).workflowRun.findFirst({ where: { videoId }, orderBy: { startedAt: 'desc' }, select: { id: true } });
    if (!run) return { started: false, message: 'This video has no run yet. Start one from the Script tab to render the new opening.' };
    try {
      await this.runs.stepCommand(a, run.id, 'voice', 'regenerate', undefined, 'Hook lab: new opening line');
      return { started: true, message: 'The voice is being remade from the new opening; the video re-renders after it.' };
    } catch (e) {
      return { started: false, message: e instanceof AppError ? e.message : 'The re-render could not start. Try it from the run page.' };
    }
  }

  // ───────────────────────── auto-pick ─────────────────────────

  /** The test starter as the actor that applies an automatic winner (their access, their audit trail). */
  private async actor(t: HookTest): Promise<AuthContext | null> {
    if (!t.createdBy) return null;
    const m = await this.prisma.workspaceMember.findFirst({ where: { workspaceId: t.workspaceId, userId: t.createdBy, deactivatedAt: null }, include: { user: { select: { emailVerifiedAt: true } } } });
    if (!m) return null;
    return { userId: t.createdBy, workspaceId: t.workspaceId, role: m.role, platformRole: 'none', emailVerified: !!m.user.emailVerifiedAt, impersonatorUserId: null, readOnly: false, sessionId: 'hook-lab-autopick', csrfToken: '', ip: null } as AuthContext;
  }

  /**
   * Periodic (worker): every running test with auto-pick on is decided once it has run HOOK_AUTO_PICK_HOURS or its
   * variants together reach HOOK_AUTO_PICK_VIEWS views; the winner is the leader (best 3-second hold). Returns decided ids.
   */
  async tick(now = new Date()): Promise<string[]> {
    // One pass at a time in this process: a caller arriving mid-pass waits for it, then runs its own.
    while (this.inflight) await this.inflight.catch(() => undefined);
    this.inflight = this.tickOnce(now);
    try { return await this.inflight; } finally { this.inflight = null; }
  }

  private async tickOnce(now: Date): Promise<string[]> {
    const decided: string[] = [];
    const tests = await this.prisma.hookTest.findMany({ where: { status: 'running', autoPick: true, startedAt: { not: null } }, orderBy: { startedAt: 'asc' }, take: 200 });
    for (const t of tests) {
      try {
        const variants = await this.prisma.hookVariant.findMany({ where: { videoId: t.videoId, workspaceId: t.workspaceId } });
        const sc = await resolveVideo(this.prisma, t.workspaceId, { videoId: t.videoId });
        const rows = this.metricsOf(t, variants, sc.settings.platforms, now);
        const views = rows.reduce((s, r) => s + r.views, 0);
        if (this.hoursIn(t, now) < HOOK_AUTO_PICK_HOURS && views < HOOK_AUTO_PICK_VIEWS) continue;
        const leader = leaderOf(rows);
        if (!leader) continue;
        await this.decide(t, variants, sc, leader, 'auto', await this.actor(t));
        decided.push(t.id);
      } catch (e) {
        logger.warn({ testId: t.id, err: (e as Error).message }, 'hook test auto-pick failed');
      }
    }
    return decided;
  }
}
