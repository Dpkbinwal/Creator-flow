import { Injectable } from '@nestjs/common';
import { Prisma, type StepStatus, type TaskStatus, type WorkflowStep, type StepTask } from '@prisma/client';
import { randomUUID } from 'crypto';
import { laneOf, nodeDef, type StepError } from '@cf/shared';
import { sha256 } from '../../../platform/crypto';
import { PrismaService } from '../../../platform/platform.module';
import { RealtimePublisher, type RealtimeEvent } from '../../../platform/realtime';
import { refreshVideoStatus } from '../../../platform/videos';
import { AiBudget, type NodeResult, type UsageCall } from '../../ai-gateway/public';
import { CreditsService } from '../../billing/public/entitlements';
import { creditsFor } from '@cf/shared';
import { currentTraceparent } from '../../../platform/trace';

const GATE_MESSAGE: Record<string, string> = {
  pick_niche: 'Waiting for you to pick a niche',
  client_approval: 'Waiting for client approval',
  changes_requested: 'The client requested changes: regenerate the affected scenes or re-render, then send the new version for review',
  no_provider: 'Waiting: no AI provider is available for this step',
  budget_reached: 'Waiting: the AI budget is reached',
  qc_review: 'Waiting: quality control found a problem — override with a reason, or fix and re-render',
  fact_review: 'Waiting: the fact check found a statement the client’s sources contradict — fix the script, or continue with a reason',
};

export type Tx = Prisma.TransactionClient;
type Emit = (ev: RealtimeEvent) => void;
type StepRef = Pick<WorkflowStep, 'id' | 'runId' | 'workspaceId' | 'node'>;
type TaskRef = Pick<StepTask, 'id' | 'stepId' | 'runId' | 'workspaceId' | 'sceneNo'>;

export const ACTIVE_STEP: StepStatus[] = ['queued', 'running', 'failed_retryable'];
export const CLAIMABLE: (StepStatus & TaskStatus)[] = ['queued', 'running', 'failed_retryable'];
const DEFAULT_SCENES = 8;
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;

/**
 * The orchestration state machine (docs/07 §2–5). Every transition is a conditional
 * update (status + owning job id) committed in the same transaction as its outbox row,
 * so Postgres and Redis can never disagree about which work should exist (proven in S4).
 * Lock order is always run → step → task to avoid deadlocks.
 */
@Injectable()
export class EngineService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimePublisher,
    private readonly budget: AiBudget,
    private readonly credits: CreditsService,
  ) {}

  /** Transaction wrapper: realtime events are published only after commit. */
  async tx<T>(runId: string, workspaceId: string, fn: (tx: Tx, emit: Emit) => Promise<T>): Promise<T> {
    const events: RealtimeEvent[] = [];
    const result = await this.prisma.$transaction((tx) => fn(tx, (e) => events.push(e)), { timeout: 20_000, maxWait: 10_000 });
    if (events.length) this.realtime.publish(runId, workspaceId, events);
    return result;
  }

  async lockRun(tx: Tx, runId: string, mode: 'UPDATE' | 'SHARE' = 'UPDATE') {
    const rows =
      mode === 'UPDATE'
        ? await tx.$queryRaw<{ status: string }[]>`SELECT status::text AS status FROM workflow_runs WHERE id = ${runId}::uuid FOR UPDATE`
        : await tx.$queryRaw<{ status: string }[]>`SELECT status::text AS status FROM workflow_runs WHERE id = ${runId}::uuid FOR SHARE`;
    return rows[0]?.status ?? null;
  }

  async lockStep(tx: Tx, stepId: string) {
    await tx.$queryRaw`SELECT id FROM workflow_steps WHERE id = ${stepId}::uuid FOR UPDATE`;
  }

  // ───────────────────────── events ─────────────────────────

  async event(
    tx: Tx,
    emit: Emit,
    e: { runId: string; workspaceId: string; stepId?: string; taskId?: string; type: string; message: string; provider?: string; costUsd?: number; latencyMs?: number; payload?: unknown },
  ) {
    await tx.stepEvent.create({
      data: {
        runId: e.runId, workspaceId: e.workspaceId, stepId: e.stepId ?? null, taskId: e.taskId ?? null,
        type: e.type, message: e.message, provider: e.provider ?? null, costUsd: e.costUsd ?? null,
        latencyMs: e.latencyMs ?? null, payload: e.payload === undefined ? Prisma.DbNull : json(e.payload),
      },
    });
    emit({ type: 'step.event', payload: { runId: e.runId, stepId: e.stepId, type: e.type, message: e.message, costUsd: e.costUsd, at: new Date().toISOString() } });
  }

  private stepStatus(emit: Emit, s: StepRef, status: string, extra: Record<string, unknown> = {}) {
    emit({ type: 'step.status', payload: { runId: s.runId, stepId: s.id, node: s.node, status, ...extra, at: new Date().toISOString() } });
  }

  async setRunStatus(tx: Tx, emit: Emit, runId: string, from: string[], to: string, data: Prisma.WorkflowRunUpdateManyMutationInput = {}) {
    const r = await tx.workflowRun.updateMany({
      where: { id: runId, status: { in: from as never } },
      data: { status: to as never, version: { increment: 1 }, ...data },
    });
    if (r.count) {
      emit({ type: 'run.status', payload: { runId, status: to, at: new Date().toISOString() } });
      // docs/34 §4: a run that ends gives back what is left of its credit hold.
      if (to === 'completed' || to === 'failed' || to === 'cancelled') await this.credits.release(tx, runId, `Run ${to}: unspent credits returned`);
      // docs/23: the video's status follows its runs (producing / failed / …).
      const run = await tx.workflowRun.findUnique({ where: { id: runId }, select: { videoId: true } });
      if (run) await refreshVideoStatus(tx, run.videoId);
    }
    return r.count > 0;
  }

  // ───────────────────────── enqueue via outbox ─────────────────────────

  private envelope(kind: string, s: { runId: string; workspaceId: string }, stepId: string, taskId: string | null, data: Record<string, unknown>) {
    // docs/29 §4.4: the job continues the trace of whatever enqueued it (the request that started the run, or the step before).
    return json({ schemaVersion: 1, jobKind: kind, workspaceId: s.workspaceId, runId: s.runId, stepId, taskId, idempotencyKey: `${stepId}:${taskId ?? '-'}`, traceparent: currentTraceparent(), data });
  }

  /** step → queued with a fresh owning job id + outbox row, atomically. False if the step wasn't in `from`. */
  async enqueueStep(tx: Tx, emit: Emit, step: StepRef, from: StepStatus[], expectedJobId?: string) {
    const jobId = randomUUID();
    const r = await tx.workflowStep.updateMany({
      where: { id: step.id, status: { in: from }, ...(expectedJobId ? { jobId: expectedJobId } : {}) },
      data: { status: 'queued', jobId, errorClass: null, errorMessage: null, version: { increment: 1 } },
    });
    if (!r.count) return false;
    await tx.outboxEvent.create({ data: { id: jobId, queue: laneOf(step.node), name: 'step.execute', payload: this.envelope('step.execute', step, step.id, null, { node: step.node }) } });
    this.stepStatus(emit, step, 'queued');
    return true;
  }

  async enqueueTask(tx: Tx, emit: Emit, task: TaskRef, from: TaskStatus[], expectedJobId?: string) {
    const jobId = randomUUID();
    const r = await tx.stepTask.updateMany({
      where: { id: task.id, status: { in: from }, ...(expectedJobId ? { jobId: expectedJobId } : {}) },
      data: { status: 'queued', jobId, errorClass: null, error: null, version: { increment: 1 } },
    });
    if (!r.count) return false;
    await tx.outboxEvent.create({ data: { id: jobId, queue: 'ai-cloud', name: 'task.execute', payload: this.envelope('task.execute', task, task.stepId, task.id, { sceneNo: task.sceneNo }) } });
    emit({ type: 'task.status', payload: { runId: task.runId, stepId: task.stepId, sceneNo: task.sceneNo, status: 'queued', at: new Date().toISOString() } });
    return true;
  }

  // ───────────────────────── advance (the sequencer) ─────────────────────────

  /**
   * Decides what happens next for a run. Called inside every transaction that changes a step.
   * Order: active step → wait; gate → run waiting; failed → run failed; pending → enqueue; else completed.
   */
  async advance(tx: Tx, emit: Emit, runId: string) {
    const status = await this.lockRun(tx, runId);
    if (status !== 'running' && status !== 'waiting') return; // paused / terminal: nothing to schedule
    const steps = await tx.workflowStep.findMany({ where: { runId }, orderBy: { position: 'asc' } });
    const ws = steps[0]?.workspaceId;

    if (steps.some((s) => ACTIVE_STEP.includes(s.status))) {
      if (status === 'waiting') await this.setRunStatus(tx, emit, runId, ['waiting'], 'running', { gateReason: null });
      return;
    }
    const gate = steps.find((s) => s.status === 'waiting_gate');
    if (gate) {
      if (await this.setRunStatus(tx, emit, runId, ['running', 'waiting'], 'waiting', { gateReason: gate.gateReason })) {
        await this.event(tx, emit, { runId, workspaceId: ws, stepId: gate.id, type: 'gate.waiting', message: GATE_MESSAGE[gate.gateReason ?? ''] ?? 'Waiting' });
      }
      return;
    }
    const failed = steps.find((s) => s.status === 'failed');
    if (failed) {
      if (await this.setRunStatus(tx, emit, runId, ['running', 'waiting'], 'failed', { gateReason: null })) {
        await this.event(tx, emit, { runId, workspaceId: ws, stepId: failed.id, type: 'run.failed', message: `Run stopped at "${nodeDef(failed.node)?.label}". Retry or skip the step to continue.` });
      }
      return;
    }
    const next = steps.find((s) => s.status === 'pending');
    if (next) {
      if (status === 'waiting') await this.setRunStatus(tx, emit, runId, ['waiting'], 'running', { gateReason: null });
      await this.enqueueStep(tx, emit, next, ['pending']);
      return;
    }
    if (await this.setRunStatus(tx, emit, runId, ['running', 'waiting'], 'completed', { finishedAt: new Date(), gateReason: null })) {
      await this.event(tx, emit, { runId, workspaceId: ws, type: 'run.completed', message: 'Run completed' });
    }
  }

  // ───────────────────────── step execution ─────────────────────────

  /** Claims a step for this job. Null if superseded, already done, or the run isn't running (paused/gated/cancelled). */
  async claimStep(stepId: string, jobId: string) {
    const step = await this.prisma.workflowStep.findUnique({ where: { id: stepId }, include: { run: true } });
    if (!step) return null;
    return this.tx(step.runId, step.workspaceId, async (tx, emit) => {
      if ((await this.lockRun(tx, step.runId, 'SHARE')) !== 'running') return null;
      const r = await tx.workflowStep.updateMany({
        where: { id: stepId, jobId, status: { in: CLAIMABLE } },
        data: { status: 'running', attempt: { increment: 1 }, startedAt: step.startedAt ?? new Date(), version: { increment: 1 } },
      });
      if (!r.count) return null;
      if (step.status === 'queued') {
        await this.event(tx, emit, { runId: step.runId, workspaceId: step.workspaceId, stepId, type: 'step.started', message: `${nodeDef(step.node)?.label} started` });
      }
      this.stepStatus(emit, step, 'running', { attempt: step.attempt + 1 });
      return { ...step, attempt: step.attempt + 1, status: 'running' as const };
    });
  }

  /** Records output + usage and moves the step on (gate → waiting_gate, else succeeded), then advances. */
  async completeStep(step: StepRef & { regen: number }, jobId: string, inputHash: string, result: NodeResult | null) {
    await this.tx(step.runId, step.workspaceId, async (tx, emit) => {
      await this.lockRun(tx, step.runId);
      if (result) {
        const version = (await tx.stepOutput.count({ where: { stepId: step.id } })) + 1;
        await tx.stepOutput.createMany({ data: [{ stepId: step.id, runId: step.runId, workspaceId: step.workspaceId, node: step.node, version, inputHash, data: json(result.data) }], skipDuplicates: true });
        await this.recordUsage(tx, emit, step, null, inputHash, result);
        if (result.persist) await result.persist(tx); // domain rows (scripts, scenes, …), same transaction
      }
      const out = await tx.stepOutput.findUniqueOrThrow({ where: { inputHash } });
      // A node's own gate (niche, approval), or one the result asks for (docs/29 §8.3: fact_review), also on a replay.
      const gate = nodeDef(step.node)?.gate ?? result?.gate ?? ((out.data as { gate?: string } | null)?.gate === 'fact_review' ? 'fact_review' : undefined);
      const r = await tx.workflowStep.updateMany({
        where: { id: step.id, jobId, status: 'running' },
        data: gate
          ? { status: 'waiting_gate', gateReason: gate, outputId: out.id, version: { increment: 1 } }
          : { status: 'succeeded', outputId: out.id, finishedAt: new Date(), errorClass: null, errorMessage: null, version: { increment: 1 } },
      });
      if (!r.count) return; // superseded (stopped, or another job took over)
      await this.event(tx, emit, {
        runId: step.runId, workspaceId: step.workspaceId, stepId: step.id,
        type: gate ? 'step.output_ready' : 'step.succeeded',
        message: `${nodeDef(step.node)?.label} ${gate ? 'ready for your decision' : 'done'}${out.version > 1 ? ` (version ${out.version})` : ''}`,
        provider: result?.providerId, costUsd: result?.costUsd, latencyMs: result?.latencyMs,
      });
      this.stepStatus(emit, step, gate ? 'waiting_gate' : 'succeeded', gate ? { gateReason: gate } : {});
      await this.advance(tx, emit, step.runId);
    });
  }

  /**
   * ai_usage is unique on the idempotency key: a retried or duplicated call is never charged twice (TC-ORC-07).
   * The budget hold is settled in this same transaction, so budget spend always equals the ai_usage ledger.
   */
  private async recordUsage(tx: Tx, emit: Emit, step: StepRef, taskId: string | null, inputHash: string, result: NodeResult) {
    // One ai_usage row per provider call; a step with several calls (voice = TTS + alignment) bills each once.
    const calls: UsageCall[] = result.calls ?? [result];
    for (const [i, c] of calls.entries()) {
      const key = result.calls ? `${inputHash}#${i}` : inputHash;
      const u = await tx.aiUsage.createMany({
        data: [{
          workspaceId: step.workspaceId, runId: step.runId, stepId: step.id, taskId, providerId: c.providerId, model: c.model,
          units: json(c.units), cost: c.costUsd, latencyMs: c.latencyMs,
          idempotencyKey: sha256(`${step.runId}|${step.id}|${taskId ?? '-'}|${key}`),
        }],
        skipDuplicates: true,
      });
      if (u.count && c.costUsd) await tx.workflowRun.update({ where: { id: step.runId }, data: { costActual: { increment: c.costUsd } } });
      // docs/34 §4: a paid style call is charged in credits with its ai_usage row (same key: never twice).
      if (u.count && c.paidStyle && c.costUsd > 0) {
        const n = await this.credits.spend(tx, { workspaceId: step.workspaceId, runId: step.runId, credits: creditsFor(c.costUsd), costUsd: c.costUsd, key: sha256(`${step.runId}|${step.id}|${taskId ?? '-'}|${key}`), reason: `${nodeDef(step.node)?.label ?? step.node}: ${c.providerId}` });
        if (n) await this.event(tx, emit, { runId: step.runId, workspaceId: step.workspaceId, stepId: step.id, taskId: taskId ?? undefined, type: 'credits.spent', message: `${n} credits: ${nodeDef(step.node)?.label ?? step.node} (${c.providerId})`, provider: c.providerId });
      }
      if (c.holdId) await this.budget.settle(tx, emit, c.holdId, c.costUsd, u.count > 0);
      if (!u.count) continue;
      for (const note of c.notes) {
        const type = /backup provider/.test(note) ? 'ai.fallback' : /repaired/.test(note) ? 'ai.repaired' : 'content.warning';
        await this.event(tx, emit, { runId: step.runId, workspaceId: step.workspaceId, stepId: step.id, taskId: taskId ?? undefined, type, message: note, provider: c.providerId });
      }
    }
  }

  /**
   * No provider may run this step (all down / out of quota / circuit open) or the budget blocks every paid option:
   * the step waits at a gate instead of failing (docs/07 §7.2, FR-BUD-02). Continue with Retry once fixed.
   */
  async gateStep(step: StepRef, jobId: string, reason: string, message: string, result?: NodeResult) {
    await this.tx(step.runId, step.workspaceId, async (tx, emit) => {
      await this.lockRun(tx, step.runId);
      const r = await tx.workflowStep.updateMany({
        where: { id: step.id, jobId, status: 'running' },
        data: { status: 'waiting_gate', gateReason: reason, errorClass: 'ResourceError', errorMessage: message, version: { increment: 1 } },
      });
      if (!r.count) return;
      // What the step did before stopping (QC's report, its paid judge call) is kept and billed with the gate.
      if (result) {
        await this.recordUsage(tx, emit, step, null, `gate:${jobId}`, result);
        if (result.persist) await result.persist(tx);
      }
      await this.event(tx, emit, { runId: step.runId, workspaceId: step.workspaceId, stepId: step.id, type: `gate.${reason}`, message: `${nodeDef(step.node)?.label}: ${message}` });
      this.stepStatus(emit, step, 'waiting_gate', { gateReason: reason });
      await this.advance(tx, emit, step.runId);
    });
  }

  /**
   * docs/29 §7 V8: QC blamed these scenes' pictures. Only they are remade (image, then clip; a Motion scene only its
   * clip), then the video is rendered and checked again; every other scene keeps its media. One transaction, like the
   * person's "regenerate scene" command, and the event records the try so QC stops after SCENE_QC_MAX_AUTO.
   */
  async regenerateScenes(step: StepRef, jobId: string, sceneNos: number[], reason: string, result?: NodeResult) {
    await this.tx(step.runId, step.workspaceId, async (tx, emit) => {
      if ((await this.lockRun(tx, step.runId)) !== 'running') return;
      const r = await tx.workflowStep.updateMany({
        where: { id: step.id, jobId, status: 'running' },
        data: { status: 'pending', regen: { increment: 1 }, gateReason: null, errorClass: null, errorMessage: null, finishedAt: null, version: { increment: 1 } },
      });
      if (!r.count) return;
      if (result) {
        await this.recordUsage(tx, emit, step, null, `autoregen:${jobId}`, result);
        if (result.persist) await result.persist(tx);
      }
      this.stepStatus(emit, step, 'pending');
      const steps = await tx.workflowStep.findMany({ where: { runId: step.runId }, include: { tasks: { where: { sceneNo: { in: sceneNos } } } } });
      const image = steps.find((s) => s.node === 'image');
      const video = steps.find((s) => s.node === 'video');
      const guidance = `Quality control: ${reason}`.slice(0, 1000);
      // Picture scenes get a new image (and so a new clip); a scene without an image (Motion) gets a new clip only.
      const pictured = new Set((image?.tasks ?? []).filter((t) => !!(t.output as { imageAssetId?: string } | null)?.imageAssetId).map((t) => t.sceneNo));
      if (image && pictured.size) {
        const targets = image.tasks.filter((t) => pictured.has(t.sceneNo));
        for (const t of targets) await tx.stepTask.update({ where: { id: t.id }, data: { status: 'pending', regen: { increment: 1 }, output: Prisma.DbNull } });
        await tx.workflowStep.update({ where: { id: image.id }, data: { status: 'running', gateReason: null, errorClass: null, errorMessage: null, finishedAt: null, guidance, version: { increment: 1 } } });
        for (const t of targets) await this.enqueueTask(tx, emit, t, ['pending']);
        this.stepStatus(emit, image, 'running');
      }
      if (video?.tasks.length) {
        for (const t of video.tasks) await tx.stepTask.update({ where: { id: t.id }, data: { status: 'pending', regen: { increment: 1 }, output: Prisma.DbNull } });
        const clipOnly = video.tasks.filter((t) => !pictured.has(t.sceneNo));
        if (image && pictured.size) {
          // The clips wait for their new images: the video step runs again after the image step (it fans out the pending scenes).
          await tx.workflowStep.update({ where: { id: video.id }, data: { status: 'pending', gateReason: null, errorClass: null, errorMessage: null, finishedAt: null, guidance: null, version: { increment: 1 } } });
        } else {
          await tx.workflowStep.update({ where: { id: video.id }, data: { status: 'running', gateReason: null, errorClass: null, errorMessage: null, finishedAt: null, guidance, version: { increment: 1 } } });
          for (const t of clipOnly) await this.enqueueTask(tx, emit, t, ['pending']);
          this.stepStatus(emit, video, 'running');
        }
      }
      await tx.workflowStep.updateMany({
        where: { runId: step.runId, node: { in: ['edit', 'approval'] }, status: { in: ['waiting_gate', 'failed', 'succeeded'] } },
        data: { status: 'pending', gateReason: null, errorClass: null, errorMessage: null, finishedAt: null, regen: { increment: 1 }, version: { increment: 1 } },
      });
      await this.event(tx, emit, { runId: step.runId, workspaceId: step.workspaceId, stepId: step.id, type: 'qc.auto_regenerate', message: reason.slice(0, 500), payload: { scenes: sceneNos, reason } });
      await this.advance(tx, emit, step.runId);
    });
  }

  /** A scene that can't get a provider: the scene stops, its step waits at the gate; sibling scenes finish or defer. */
  async gateTask(task: TaskRef & { step: { node: string } }, jobId: string, reason: string, message: string) {
    await this.tx(task.runId, task.workspaceId, async (tx, emit) => {
      await this.lockRun(tx, task.runId);
      await this.lockStep(tx, task.stepId);
      const r = await tx.stepTask.updateMany({
        where: { id: task.id, jobId, status: 'running' },
        data: { status: 'failed', errorClass: 'ResourceError', error: message, version: { increment: 1 } },
      });
      if (!r.count) return;
      emit({ type: 'task.status', payload: { runId: task.runId, stepId: task.stepId, sceneNo: task.sceneNo, status: 'failed', at: new Date().toISOString() } });
      const s = await tx.workflowStep.updateMany({
        where: { id: task.stepId, status: 'running' },
        data: { status: 'waiting_gate', gateReason: reason, errorClass: 'ResourceError', errorMessage: message, version: { increment: 1 } },
      });
      if (s.count) {
        await this.event(tx, emit, { runId: task.runId, workspaceId: task.workspaceId, stepId: task.stepId, taskId: task.id, type: `gate.${reason}`, message: `${nodeDef(task.step.node)?.label}, scene ${task.sceneNo}: ${message}` });
        this.stepStatus(emit, { id: task.stepId, runId: task.runId, workspaceId: task.workspaceId, node: task.step.node }, 'waiting_gate', { gateReason: reason });
        await this.advance(tx, emit, task.runId);
      }
    });
  }

  async failStep(step: StepRef, jobId: string, err: StepError, final: boolean) {
    await this.tx(step.runId, step.workspaceId, async (tx, emit) => {
      await this.lockRun(tx, step.runId);
      const r = await tx.workflowStep.updateMany({
        where: { id: step.id, jobId, status: 'running' },
        data: final
          ? { status: 'failed', errorClass: err.errorClass, errorMessage: err.message, finishedAt: new Date(), version: { increment: 1 } }
          : { status: 'failed_retryable', errorClass: err.errorClass, errorMessage: err.message, version: { increment: 1 } },
      });
      if (!r.count) return;
      await this.event(tx, emit, {
        runId: step.runId, workspaceId: step.workspaceId, stepId: step.id,
        type: final ? 'step.failed' : 'step.retrying',
        message: `${nodeDef(step.node)?.label}: ${err.message}${final ? '' : ' (retrying automatically)'}`,
        payload: { errorClass: err.errorClass },
      });
      this.stepStatus(emit, step, final ? 'failed' : 'failed_retryable', { errorClass: err.errorClass });
      if (final) await this.advance(tx, emit, step.runId);
    });
  }

  // ───────────────────────── fan-out per scene (docs/07 §2.4) ─────────────────────────

  private async sceneCount(tx: Tx, runId: string) {
    const story = await tx.workflowStep.findUnique({ where: { runId_node: { runId, node: 'story' } } });
    if (story?.outputId) {
      const out = await tx.stepOutput.findUnique({ where: { id: story.outputId } });
      const scenes = (out?.data as { scenes?: unknown[] } | null)?.scenes;
      if (Array.isArray(scenes) && scenes.length) return scenes.length;
    }
    // A run without its own Storyboard step works from the video's latest storyboard.
    const run = await tx.workflowRun.findUnique({ where: { id: runId }, select: { videoId: true } });
    const sb = run ? await tx.storyboard.findFirst({ where: { videoId: run.videoId }, orderBy: { version: 'desc' }, select: { _count: { select: { scenes: true } } } }) : null;
    if (sb?._count.scenes) return sb._count.scenes;
    return DEFAULT_SCENES;
  }

  /**
   * The step job creates one task per scene (idempotently) and enqueues the pending ones through
   * the outbox. The step stays `running` until its tasks finish. (Outbox instead of BullMQ Flows:
   * a Flow cannot be committed atomically with the Postgres state change.)
   */
  async fanOut(step: StepRef, jobId: string) {
    await this.tx(step.runId, step.workspaceId, async (tx, emit) => {
      await this.lockRun(tx, step.runId, 'SHARE');
      await this.lockStep(tx, step.id);
      const current = await tx.workflowStep.findUnique({ where: { id: step.id } });
      if (!current || current.jobId !== jobId || current.status !== 'running') return;
      if (!(await tx.stepTask.count({ where: { stepId: step.id } }))) {
        const n = await this.sceneCount(tx, step.runId);
        await tx.stepTask.createMany({
          data: Array.from({ length: n }, (_, i) => ({ stepId: step.id, runId: step.runId, workspaceId: step.workspaceId, sceneNo: i + 1 })),
          skipDuplicates: true,
        });
        await this.event(tx, emit, { runId: step.runId, workspaceId: step.workspaceId, stepId: step.id, type: 'step.fanout', message: `${nodeDef(step.node)?.label}: ${n} scenes` });
      }
      for (const t of await tx.stepTask.findMany({ where: { stepId: step.id, status: 'pending' }, orderBy: { sceneNo: 'asc' } })) {
        await this.enqueueTask(tx, emit, t, ['pending']);
      }
    });
  }

  async claimTask(taskId: string, jobId: string) {
    const task = await this.prisma.stepTask.findUnique({ where: { id: taskId }, include: { step: { include: { run: true } } } });
    if (!task) return null;
    return this.tx(task.runId, task.workspaceId, async (tx, emit) => {
      if ((await this.lockRun(tx, task.runId, 'SHARE')) !== 'running') return null;
      const step = await tx.workflowStep.findUnique({ where: { id: task.stepId } });
      if (step?.status !== 'running') return null;
      const r = await tx.stepTask.updateMany({
        where: { id: taskId, jobId, status: { in: CLAIMABLE } },
        data: { status: 'running', attempt: { increment: 1 }, version: { increment: 1 } },
      });
      if (!r.count) return null;
      emit({ type: 'task.status', payload: { runId: task.runId, stepId: task.stepId, sceneNo: task.sceneNo, status: 'running', at: new Date().toISOString() } });
      return { ...task, attempt: task.attempt + 1 };
    });
  }

  async completeTask(task: TaskRef & { regen: number; step: { node: string } }, jobId: string, inputHash: string, result: NodeResult) {
    await this.tx(task.runId, task.workspaceId, async (tx, emit) => {
      await this.lockRun(tx, task.runId);
      await this.lockStep(tx, task.stepId); // serialises sibling scenes finishing at the same time
      const step = await tx.workflowStep.findUniqueOrThrow({ where: { id: task.stepId } });
      await this.recordUsage(tx, emit, step, task.id, inputHash, result);
      if (result.persist) await result.persist(tx); // e.g. Motion HTML versions, same transaction
      const r = await tx.stepTask.updateMany({
        where: { id: task.id, jobId, status: 'running' },
        data: { status: 'succeeded', output: json(result.data), errorClass: null, error: null, version: { increment: 1 } },
      });
      if (!r.count) return;
      emit({ type: 'task.status', payload: { runId: task.runId, stepId: task.stepId, sceneNo: task.sceneNo, status: 'succeeded', at: new Date().toISOString() } });
      await this.finishFanOutIfDone(tx, emit, step);
    });
  }

  /** When every scene has succeeded, the step succeeds with an aggregated output version. */
  async finishFanOutIfDone(tx: Tx, emit: Emit, step: WorkflowStep) {
    if (step.status !== 'running') return;
    const tasks = await tx.stepTask.findMany({ where: { stepId: step.id }, orderBy: { sceneNo: 'asc' } });
    if (!tasks.length || tasks.some((t) => t.status !== 'succeeded')) return;
    const inputHash = sha256(`${step.runId}|${step.node}|r${step.regen}|${tasks.map((t) => `${t.sceneNo}:${t.regen}`).join(',')}`);
    const version = (await tx.stepOutput.count({ where: { stepId: step.id } })) + 1;
    await tx.stepOutput.createMany({ data: [{ stepId: step.id, runId: step.runId, workspaceId: step.workspaceId, node: step.node, version, inputHash, data: json({ scenes: tasks.map((t) => t.output) }) }], skipDuplicates: true });
    const out = await tx.stepOutput.findUniqueOrThrow({ where: { inputHash } });
    const r = await tx.workflowStep.updateMany({
      where: { id: step.id, status: 'running' },
      data: { status: 'succeeded', outputId: out.id, finishedAt: new Date(), errorClass: null, errorMessage: null, version: { increment: 1 } },
    });
    if (!r.count) return;
    await this.event(tx, emit, { runId: step.runId, workspaceId: step.workspaceId, stepId: step.id, type: 'step.succeeded', message: `${nodeDef(step.node)?.label} done (${tasks.length} scenes)` });
    this.stepStatus(emit, step, 'succeeded');
    await this.advance(tx, emit, step.runId);
  }

  async failTask(task: TaskRef & { step: { node: string } }, jobId: string, err: StepError, final: boolean) {
    await this.tx(task.runId, task.workspaceId, async (tx, emit) => {
      await this.lockRun(tx, task.runId);
      await this.lockStep(tx, task.stepId);
      const r = await tx.stepTask.updateMany({
        where: { id: task.id, jobId, status: 'running' },
        data: { status: final ? 'failed' : 'failed_retryable', errorClass: err.errorClass, error: err.message, version: { increment: 1 } },
      });
      if (!r.count) return;
      emit({ type: 'task.status', payload: { runId: task.runId, stepId: task.stepId, sceneNo: task.sceneNo, status: final ? 'failed' : 'failed_retryable', at: new Date().toISOString() } });
      const label = nodeDef(task.step.node)?.label;
      await this.event(tx, emit, {
        runId: task.runId, workspaceId: task.workspaceId, stepId: task.stepId, taskId: task.id,
        type: final ? 'task.failed' : 'task.retrying',
        message: `${label}, scene ${task.sceneNo}: ${err.message}${final ? '' : ' (retrying automatically)'}`,
        payload: { errorClass: err.errorClass, sceneNo: task.sceneNo },
      });
      if (!final) return;
      const s = await tx.workflowStep.updateMany({
        where: { id: task.stepId, status: 'running' },
        data: { status: 'failed', errorClass: err.errorClass, errorMessage: `Scene ${task.sceneNo}: ${err.message}`, finishedAt: new Date(), version: { increment: 1 } },
      });
      if (s.count) {
        this.stepStatus(emit, { id: task.stepId, runId: task.runId, workspaceId: task.workspaceId, node: task.step.node }, 'failed', { errorClass: err.errorClass });
        await this.advance(tx, emit, task.runId);
      }
    });
  }
}
