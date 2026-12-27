import { Injectable, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { DelayedError, Job, Worker } from 'bullmq';
import Redis from 'ioredis';
import { nodeDef, StepError, TransientError, type NodeId } from '@cf/shared';
import { config, runsWorker, servesQueue } from '../../../platform/config';
import { sha256 } from '../../../platform/crypto';
import { addLogContext, withLogContext } from '../../../platform/log-context';
import { spanFrom } from '../../../platform/trace';
import { logger } from '../../../platform/logger';
import { metrics } from '../../../platform/metrics';
import { PrismaService, RedisService } from '../../../platform/platform.module';
import { runVideo } from '../../../platform/videos';
import { bullRedis, channel, QueueService, type QueueName } from '../../../platform/queues';
import { LaneJobs } from '../../../platform/lane-jobs';
import { AiBudget, AiGateway, GateRequired, isProvidersExhausted, RegenerateScenes } from '../../ai-gateway/public';
import { EntitlementsService } from '../../billing/public/entitlements';
import { EngineService } from './engine.service';
import { StepHandlerRegistry } from './step-handlers';

interface Envelope { runId: string; stepId: string; taskId: string | null; workspaceId: string; traceparent?: string | null; data: Record<string, unknown> }

/** The identity a job's log lines carry (NFR-OBS-01); attempt/node/provider are added once known. */
const jobLogFields = (queue: string, job: Job<Envelope>) => ({
  ...spanFrom(job.data?.traceparent), // docs/29 §4.4: a child span of the trace that enqueued the job
  queue, jobId: job.id ?? null, runId: job.data?.runId ?? null, stepId: job.data?.stepId ?? null, taskId: job.data?.taskId ?? null, workspaceId: job.data?.workspaceId ?? null,
});
interface RunOptions { simulate?: Parameters<AiGateway['execute']>[0]['simulate']; /** docs/29 §5.4: skill pinned per step at run start. */ skills?: Record<string, string>; /** docs/39: a run's longer watchdog base per step (a long episode's voice). */ stepTimeoutsMs?: Record<string, number> }

/** Retry schedule for TransientError (docs/07 §6): 10 s, 30 s, 2 m, 10 m, 30 m, ±20 % jitter. */
const SCHEDULE_MS = [10_000, 30_000, 120_000, 600_000, 1_800_000];
const ATTEMPTS = SCHEDULE_MS.length + 1;

/** Per-step watchdog timeouts (docs/07 §6), scaled by STEP_TIMEOUT_SCALE. */
// Voice: local Kokoro on this CPU runs ~1.6× real time, so a 3-minute script needs ~5 min plus alignment.
const TIMEOUT_MS: Partial<Record<NodeId, number>> = { script: 120_000, voice: 1_200_000, image: 180_000, video: 600_000, edit: 900_000, publish: 1_800_000 };
/** Render-heavy steps get at least RENDER_TIMEOUT_FLOOR_MS, so scaled-down test timeouts don't kill real FFmpeg/Chromium work. */
const RENDER_NODES = new Set(['image', 'video', 'edit', 'qc']);
const timeoutFor = (node: string, runBaseMs?: number) => {
  // A run may raise a step's base (never lower it): Audio episodes up to 15 min need more voice time than a short.
  const base = Math.max(TIMEOUT_MS[node as NodeId] ?? 300_000, Number.isFinite(runBaseMs) ? runBaseMs! : 0);
  const scaled = Math.round(base * config.STEP_TIMEOUT_SCALE);
  return RENDER_NODES.has(node) ? Math.max(scaled, config.RENDER_TIMEOUT_FLOOR_MS) : scaled;
};

/** Envelope versions this build understands (engine.service writes 1). */
export const SUPPORTED_SCHEMA_VERSION = 1;

class StopSignal extends Error { constructor() { super('Run stopped'); this.name = 'StopSignal'; } }

/**
 * ROLE=worker side of the orchestrator: BullMQ processors, the outbox relay, the reconciler,
 * and a Redis subscription that aborts in-flight work when a run is stopped.
 */
@Injectable()
export class OrchestrationWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private workers: Worker[] = [];
  private connections: Redis[] = []; // BullMQ does not close connections it was given, so we do
  private timers: NodeJS.Timeout[] = [];
  private sub?: Redis;
  private readonly inflight = new Map<string, Set<AbortController>>();
  private busy = { relay: false, reconcile: false };
  private readonly laneJobAborts = new Set<() => void>();

  constructor(
    private readonly engine: EngineService,
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly gateway: AiGateway,
    private readonly budget: AiBudget,
    private readonly handlers: StepHandlerRegistry,
    private readonly entitlements: EntitlementsService,
    private readonly redis: RedisService,
  ) {}

  onApplicationBootstrap() {
    if (!runsWorker) return;
    const common = {
      prefix: config.QUEUE_PREFIX,
      lockDuration: config.WORKER_LOCK_MS,
      stalledInterval: config.WORKER_STALLED_MS,
      maxStalledCount: 2,
      settings: {
        backoffStrategy: (attemptsMade: number, _type?: string, err?: Error) => {
          const retryAfter = err instanceof StepError ? err.retryAfterMs : undefined;
          const base = retryAfter ?? SCHEDULE_MS[Math.min(attemptsMade - 1, SCHEDULE_MS.length - 1)];
          return Math.round(base * config.BACKOFF_SCALE * (0.8 + Math.random() * 0.4));
        },
      },
    };
    const conn = () => { const c = bullRedis(); this.connections.push(c); return c; };
    // docs/29 §4.1: one queue per kind of work. A process serves only the lanes in WORKER_QUEUES (default: all), so
    // render workers can run on big nodes and scale on their own queue's age.
    // NFR-OBS-01: every log line written while a job runs carries its identity (platform/log-context.ts).
    const lanes: { queue: 'orchestration' | 'render' | 'ai-cloud'; run: (job: Job<Envelope>, token?: string) => Promise<unknown>; concurrency: number }[] = [
      { queue: 'orchestration', run: (job, token) => this.processStep(job, token), concurrency: config.ORCH_CONCURRENCY },
      { queue: 'render', run: (job, token) => this.processStep(job, token), concurrency: config.RENDER_LANE_CONCURRENCY },
      { queue: 'ai-cloud', run: (job, token) => this.processTask(job, token), concurrency: config.AI_CLOUD_CONCURRENCY },
    ];
    for (const l of lanes.filter((x) => servesQueue(x.queue))) {
      const timed = async (job: Job<Envelope>, token?: string) => {
        // docs/29 §7 V2: a registered lane job (e.g. a Motion render helper) is not a step envelope.
        const extra = LaneJobs.get(l.queue, job.name);
        if (extra) {
          const ctl = new AbortController();
          const stop = () => ctl.abort(TransientError('Worker shutting down'));
          this.laneJobAborts.add(stop);
          try { return await extra(job.data, ctl.signal); } finally { this.laneJobAborts.delete(stop); }
        }
        const t0 = performance.now();
        let outcome = 'ok';
        try { return await l.run(job, token); } catch (e) { outcome = 'error'; throw e; } finally {
          // docs/29 §4.4: step p50/p95 per node and lane (scene tasks: per lane).
          const node = String((job.data?.data as { node?: string } | undefined)?.node ?? 'scene');
          (l.queue === 'ai-cloud' ? metrics.taskSeconds : metrics.stepSeconds).observe({ lane: l.queue, node, outcome }, (performance.now() - t0) / 1000);
        }
      };
      this.workers.push(new Worker(l.queue, (job, token) => withLogContext(jobLogFields(l.queue, job), () => timed(job, token)), { ...common, connection: conn(), concurrency: l.concurrency }));
    }
    for (const w of this.workers) w.on('error', (e) => logger.warn({ err: e.message }, 'bullmq worker error'));

    this.loop('relay', config.RELAY_MS, () => this.relayOnce());
    this.loop('reconcile', config.RECONCILE_MS, () => this.reconcileOnce());
    void this.reconcileOnce().catch(() => {}); // also at startup (docs/07 §4)

    this.sub = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
    this.sub.on('error', () => {});
    void this.sub.psubscribe(channel.commandPattern).catch(() => {});
    this.sub.on('pmessage', (_p, ch, msg) => {
      if (msg === 'stop') this.abortRun(ch.slice(ch.lastIndexOf(':') + 1));
    });
    logger.info('[worker] orchestration processors, relay and reconciler started');
  }

  async onModuleDestroy() {
    this.timers.forEach(clearInterval);
    for (const stop of this.laneJobAborts) stop();
    await Promise.all(this.workers.map((w) => w.close().catch(() => {})));
    this.connections.forEach((c) => c.disconnect());
    this.sub?.disconnect();
  }

  private loop(name: keyof typeof this.busy, ms: number, fn: () => Promise<void>) {
    this.timers.push(setInterval(async () => {
      if (this.busy[name]) return;
      this.busy[name] = true;
      try { await fn(); } catch (e) { logger.warn({ err: (e as Error).message }, `${name} pass failed`); } finally { this.busy[name] = false; }
    }, ms));
  }

  // ───────────────────────── abort / watchdog ─────────────────────────

  private watch(runId: string, node: string, options?: unknown) {
    const ctl = new AbortController();
    let set = this.inflight.get(runId);
    if (!set) this.inflight.set(runId, (set = new Set()));
    set.add(ctl);
    const ms = timeoutFor(node, (options as RunOptions | null)?.stepTimeoutsMs?.[node]);
    const signal = AbortSignal.any([ctl.signal, AbortSignal.timeout(ms)]);
    return {
      signal,
      stopped: () => ctl.signal.aborted,
      timedOut: () => signal.aborted && !ctl.signal.aborted,
      seconds: Math.round(ms / 1000),
      done: () => { set!.delete(ctl); if (!set!.size) this.inflight.delete(runId); },
    };
  }

  private abortRun(runId: string) {
    for (const c of this.inflight.get(runId) ?? []) c.abort(new StopSignal());
  }

  /** Maps any failure to a step error class, or null for infrastructure errors (DB/Redis down) that BullMQ should just retry. */
  private classify(e: unknown, w: ReturnType<OrchestrationWorker['watch']>): StepError | null {
    if (w.timedOut()) return TransientError(`Timed out after ${w.seconds} s (watchdog)`);
    if (e instanceof StepError) return e;
    return null;
  }

  private async onFailure(kind: 'step' | 'task', job: Job, e: unknown, w: ReturnType<OrchestrationWorker['watch']>, fail: (err: StepError, final: boolean) => Promise<void>) {
    if (w.stopped()) return; // run was stopped: its steps are already cancelled
    const err = this.classify(e, w);
    if (!err) throw e; // infrastructure hiccup: BullMQ retries the same job; claim accepts 'running'
    const attemptsLeft = (job.opts.attempts ?? 1) - (job.attemptsMade + 1);
    const final = !err.retryable || attemptsLeft <= 0;
    await fail(err, final);
    if (!final) throw err; // BullMQ applies the backoff schedule and retries
    logger.info({ kind, jobId: job.id, errorClass: err.errorClass }, `${kind} failed permanently`);
  }

  // ───────────────────────── processors ─────────────────────────

  private async processStep(job: Job<Envelope>, token?: string) {
    if (await this.tooNew(job, token)) return;
    const step = await this.fairClaim(job, token);
    if (!step) return { skipped: true };
    addLogContext({ node: step.node, attempt: step.attempt });
    if (nodeDef(step.node)?.fanOut) {
      await this.engine.fanOut(step, job.id!);
      return { fannedOut: true };
    }
    const w = this.watch(step.runId, step.node, step.run.options);
    try {
      // docs/29 §5.4: the pinned skill version is part of the step's identity (runs from before pinning keep their old hash).
      const pin = (step.run.options as RunOptions | null)?.skills?.[step.node];
      const inputHash = sha256(`${step.runId}|${step.node}|r${step.regen}${pin ? `|${pin}` : ''}`);
      const existing = await this.prisma.stepOutput.findUnique({ where: { inputHash } });
      const req = { node: step.node as NodeId, runId: step.runId, stepId: step.id, attempt: step.attempt, regen: step.regen, simulate: (step.run.options as RunOptions).simulate, context: await this.context(step.runId) };
      // docs/29 §5.4: the registry maps the node to its processor (or the gateway stand-in).
      const result = existing ? null : await this.handlers.get(req.node, req.simulate).run(req, w.signal);
      await this.engine.completeStep(step, job.id!, inputHash, result);
      return { done: true };
    } catch (e) {
      if (e instanceof GateRequired && !w.stopped()) { await this.engine.gateStep(step, job.id!, e.reason, e.message, e.result); return { gated: e.reason }; }
      if (e instanceof RegenerateScenes && !w.stopped()) { await this.engine.regenerateScenes(step, job.id!, e.scenes, e.message, e.result); return { regenerating: e.scenes }; }
      await this.onFailure('step', job, e, w, (err, final) => (final && isProvidersExhausted(e) ? this.gateNoProvider(job, err.message, () => this.engine.gateStep(step, job.id!, 'no_provider', err.message)) : this.engine.failStep(step, job.id!, err, final)));
      return { failed: true };
    } finally {
      w.done();
    }
  }

  /**
   * Fairness across tenants (SaaS plan, Phase C; ADR-009): at most the plan's maxConcurrentRuns runs of one workspace
   * execute steps at the same time, so one busy tenant cannot starve the shared queues. A step of a run that is already
   * executing always proceeds (its fan-out, the next step); a step that would start one run too many is put back for a
   * few seconds without using a retry attempt. The check and the claim are serialised per workspace with a short lock.
   */
  private async fairClaim(job: Job<Envelope>, token?: string) {
    const { runId, workspaceId } = job.data;
    const key = `cf:fair:${workspaceId}`;
    const me = `${job.id}:${Math.random().toString(36).slice(2)}`;
    let locked = false;
    for (let i = 0; i < 30 && !locked; i++) {
      locked = (await this.redis.set(key, me, 'PX', 5_000, 'NX').catch(() => 'OK')) === 'OK'; // Redis down: fail open
      if (!locked) await new Promise((r) => setTimeout(r, 50 + Math.random() * 50));
    }
    if (!locked) return await this.waitForSlot(job, token, 'busy');
    try {
      const cap = await this.entitlements.maxConcurrentRuns(workspaceId);
      const rows = await this.prisma.$queryRaw<{ run_id: string }[]>`
        SELECT DISTINCT run_id FROM workflow_steps WHERE workspace_id = ${workspaceId}::uuid AND status = 'running'`;
      const others = rows.filter((r) => r.run_id !== runId).length;
      const mine = rows.length > others;
      // await (not return) inside try: the rejection must have a handler while the finally below awaits Redis.
      if (!mine && others >= cap) return await this.waitForSlot(job, token, `${others}/${cap}`);
      return await this.engine.claimStep(job.data.stepId, job.id!);
    } finally {
      if ((await this.redis.get(key).catch(() => null)) === me) await this.redis.del(key).catch(() => {});
    }
  }

  private async waitForSlot(job: Job<Envelope>, token: string | undefined, why: string): Promise<never> {
    logger.info({ jobId: job.id, runId: job.data.runId, workspaceId: job.data.workspaceId, why }, 'workspace at its concurrent-run cap; step waits');
    await job.moveToDelayed(Date.now() + config.FAIR_DELAY_MS + Math.floor(Math.random() * 1_000), token);
    throw new DelayedError();
  }

  /**
   * CH-14 / NFR-REL-10: a job written by a NEWER deploy (higher envelope schemaVersion) is not processed by this older
   * worker: it is put back (delayed) for a compatible worker. Older versions stay supported, so in-flight jobs finish
   * across a deploy.
   */
  private async tooNew(job: Job<Envelope>, token?: string) {
    const v = Number((job.data as { schemaVersion?: number }).schemaVersion ?? 1);
    if (v <= SUPPORTED_SCHEMA_VERSION) return false;
    logger.warn({ jobId: job.id, schemaVersion: v, supported: SUPPORTED_SCHEMA_VERSION }, 'job from a newer deploy; leaving it for a compatible worker');
    await job.moveToDelayed(Date.now() + 30_000, token);
    throw new DelayedError();
  }

  private async processTask(job: Job<Envelope>, token?: string) {
    if (await this.tooNew(job, token)) return;
    const task = await this.engine.claimTask(job.data.taskId!, job.id!);
    if (!task) return { skipped: true };
    addLogContext({ node: task.step.node, sceneNo: task.sceneNo, attempt: task.attempt });
    const w = this.watch(task.runId, task.step.node, task.step.run.options);
    try {
      const inputHash = sha256(`${task.runId}|${task.step.node}|s${task.sceneNo}|r${task.step.regen}.${task.regen}`);
      const req = { node: task.step.node as NodeId, runId: task.runId, stepId: task.stepId, taskId: task.id, sceneNo: task.sceneNo, attempt: task.attempt, regen: task.regen, simulate: (task.step.run.options as RunOptions).simulate };
      // Scene images and clips have real processors (Phase 5); anything else per scene uses the gateway stand-in.
      const result = await this.handlers.get(req.node, req.simulate).run(req, w.signal);
      await this.engine.completeTask(task, job.id!, inputHash, result);
      return { done: true };
    } catch (e) {
      if (e instanceof GateRequired && !w.stopped()) { await this.engine.gateTask(task, job.id!, e.reason, e.message); return { gated: e.reason }; }
      await this.onFailure('task', job, e, w, (err, final) => (final && isProvidersExhausted(e) ? this.gateNoProvider(job, err.message, () => this.engine.gateTask(task, job.id!, 'no_provider', err.message)) : this.engine.failTask(task, job.id!, err, final)));
      return { failed: true };
    } finally {
      w.done();
    }
  }

  /** Gates at no_provider and alerts like the gateway does when nothing is available (TC-AI-03). */
  private async gateNoProvider<T>(job: Job<Envelope>, message: string, gate: () => Promise<T>): Promise<T> {
    const r = await gate();
    const { workspaceId, runId, stepId, taskId } = job.data;
    await this.gateway.noProviderAlert(workspaceId, { runId, stepId, taskId }, message).catch(() => undefined);
    return r;
  }

  private async context(runId: string) {
    const run = await this.prisma.workflowRun.findUnique({ where: { id: runId } });
    // docs/23: the video's platforms (its own, else the project's).
    return { platforms: run ? (await runVideo(this.prisma, run)).settings.platforms : [] };
  }

  // ───────────────────────── outbox relay (docs/07 §3) ─────────────────────────

  async relayOnce() {
    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; queue: string; name: string; payload: unknown }[]>`
        SELECT id, queue, name, payload FROM outbox_events WHERE sent_at IS NULL
        ORDER BY created_at LIMIT 200 FOR UPDATE SKIP LOCKED`;
      if (!rows.length) return;
      for (const r of rows) {
        // jobId = outbox id: relaying the same row twice is a no-op in BullMQ (TC-ORC-10).
        await this.queues.queue(r.queue as QueueName).add(r.name, r.payload, {
          jobId: r.id,
          attempts: ATTEMPTS,
          backoff: { type: 'custom' },
          removeOnComplete: { age: 3600, count: 5000 },
          removeOnFail: { age: 7 * 86400 },
        });
      }
      await tx.outboxEvent.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { sentAt: new Date() } });
    }, { timeout: 30_000 });
  }

  // ───────────────────────── reconciler (docs/07 §4) ─────────────────────────

  private async jobState(queue: QueueName, jobId: string) {
    const job = await this.queues.queue(queue).getJob(jobId);
    return job ? await job.getState() : 'missing';
  }

  /** Postgres is the truth: anything in flight there whose job is gone from Redis gets a fresh job. */
  async reconcileOnce() {
    const grace = new Date(Date.now() - config.RECONCILE_GRACE_MS);
    const lost = ['missing', 'unknown', 'failed', 'completed'];

    const steps = await this.prisma.workflowStep.findMany({
      where: { status: { in: ['queued', 'running', 'failed_retryable'] }, jobId: { not: null }, run: { status: 'running' } },
      include: { _count: { select: { tasks: true } } },
      take: 500,
    });
    for (const s of steps) {
      if (nodeDef(s.node)?.fanOut && s.status === 'running' && s._count.tasks) continue; // its tasks are reconciled below
      const ob = await this.prisma.outboxEvent.findUnique({ where: { id: s.jobId! } });
      if (!ob?.sentAt || ob.sentAt > grace) continue;
      const state = await this.jobState(ob.queue as QueueName, s.jobId!); // the lane it was relayed to
      if (!lost.includes(state)) continue;
      await this.engine.tx(s.runId, s.workspaceId, async (tx, emit) => {
        if (await this.engine.enqueueStep(tx, emit, s, [s.status], s.jobId!)) {
          await this.engine.event(tx, emit, { runId: s.runId, workspaceId: s.workspaceId, stepId: s.id, type: 'reconciler.requeued', message: `${nodeDef(s.node)?.label}: job was ${state}; re-queued` });
        }
      });
    }

    const tasks = await this.prisma.stepTask.findMany({
      where: { status: { in: ['queued', 'running', 'failed_retryable'] }, jobId: { not: null }, step: { status: 'running', run: { status: 'running' } } },
      take: 1000,
    });
    for (const t of tasks) {
      const ob = await this.prisma.outboxEvent.findUnique({ where: { id: t.jobId! } });
      if (!ob?.sentAt || ob.sentAt > grace) continue;
      const state = await this.jobState(ob.queue as QueueName, t.jobId!);
      if (!lost.includes(state)) continue;
      await this.engine.tx(t.runId, t.workspaceId, async (tx, emit) => {
        if (await this.engine.enqueueTask(tx, emit, t, [t.status], t.jobId!)) {
          await this.engine.event(tx, emit, { runId: t.runId, workspaceId: t.workspaceId, stepId: t.stepId, taskId: t.id, type: 'reconciler.requeued', message: `Scene ${t.sceneNo}: job was ${state}; re-queued` });
        }
      });
    }

    // Budget holds whose call died with its process (TC-BUD-03).
    const released = await this.budget.releaseStale();
    if (released) logger.info({ released }, 'released stale budget holds');

    // Safety nets: a fan-out step whose scenes are all done, and running runs with nothing scheduled.
    const runs = await this.prisma.workflowRun.findMany({ where: { status: 'running', updatedAt: { lt: grace } }, select: { id: true, workspaceId: true }, take: 200 });
    for (const r of runs) {
      await this.engine.tx(r.id, r.workspaceId, async (tx, emit) => {
        await this.engine.lockRun(tx, r.id);
        for (const s of await tx.workflowStep.findMany({ where: { runId: r.id, status: 'running' } })) {
          if (nodeDef(s.node)?.fanOut) await this.engine.finishFanOutIfDone(tx, emit, s);
        }
        await this.engine.advance(tx, emit, r.id);
      });
    }
  }
}
