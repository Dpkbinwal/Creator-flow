import { Injectable, type OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { estimateStyleCredits, laneVideoMode, nodeDef, NODES, planForTier, PLANS, REGEN_DOWNSTREAM, resolveEnabledNodes, resolveStyleRoute, StartRunBody, TEMPLATES, type NodeId, type QualityTier } from '@cf/shared';
import { aiSimulation } from '../../../platform/config';
import { AppError, Errors } from '../../../platform/errors';
import { PrismaService } from '../../../platform/platform.module';
import { RealtimePublisher } from '../../../platform/realtime';
import { lockApplies, resolveVideo, touchVideo, videoTitle } from '../../../platform/videos';
import { AiGateway, type EstimateShape } from '../../ai-gateway/public';
import { ApprovalService, type ApprovalDecisionEvent } from '../../approval/public';
import { AuditService } from '../../audit/public';
import { CreditsService, EntitlementsService } from '../../billing/public/entitlements';
import { type AuthContext, Policy } from '../../auth/public';
import { SKILL_PINS } from '../../content/public';
import { ACTIVE_STEP, EngineService } from './engine.service';

const conflict = (code: 'RUN_ALREADY_ACTIVE' | 'INVALID_TRANSITION' | 'LIMIT_REACHED', message: string) => new AppError(409, code, message);


@Injectable()
export class RunsService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: EngineService,
    private readonly realtime: RealtimePublisher,
    private readonly audit: AuditService,
    private readonly gateway: AiGateway,
    private readonly approvals: ApprovalService,
    private readonly entitlements: EntitlementsService,
    private readonly credits: CreditsService,
  ) {}

  onModuleInit() {
    this.approvals.onDecision((e) => this.onApprovalDecision(e));
  }

  /**
   * A client decided in the review portal (FR-APR-04). Approve resolves the run's Client approval gate; Request changes
   * keeps it waiting with reason `changes_requested`; re-sending the same version puts it back to `client_approval`.
   * Only the run step that is waiting for THIS approval is touched.
   */
  async onApprovalDecision(e: ApprovalDecisionEvent) {
    if (!e.runId) return;
    const runId = e.runId;
    const step = await this.prisma.workflowStep.findUnique({ where: { runId_node: { runId, node: 'approval' } } });
    if (!step || step.status !== 'waiting_gate' || !step.outputId) return;
    const out = await this.prisma.stepOutput.findUnique({ where: { id: step.outputId } });
    if ((out?.data as { approvalId?: string } | null)?.approvalId !== e.approvalId) return;
    if (e.kind === 'approved') {
      await this.resolveGateAs({ workspaceId: e.workspaceId, actorKind: 'client', actorId: null, ip: null }, runId, 'approval', { decision: 'approved', approvalId: e.approvalId, by: e.by, via: e.via === 'team' ? 'team' : e.via === 'auto' ? 'auto_approve' : 'review_portal' }, e.via === 'auto' ? `Auto-approved: ${e.by}` : `Approved by ${e.by} (${e.via === 'team' ? 'team' : 'client'})`);
      return;
    }
    const reason = e.kind === 'changes_requested' ? 'changes_requested' : 'client_approval';
    await this.engine.tx(runId, e.workspaceId, async (tx, emit) => {
      const status = await this.engine.lockRun(tx, runId);
      if (status !== 'waiting') return;
      const r = await tx.workflowStep.updateMany({ where: { id: step.id, status: 'waiting_gate' }, data: { gateReason: reason, version: { increment: 1 } } });
      if (!r.count) return;
      await tx.workflowRun.updateMany({ where: { id: runId, status: 'waiting' }, data: { gateReason: reason, version: { increment: 1 } } });
      await this.engine.event(tx, emit, {
        runId, workspaceId: e.workspaceId, stepId: step.id, type: e.kind === 'changes_requested' ? 'gate.changes_requested' : 'gate.reopened',
        message: e.kind === 'changes_requested' ? `${e.by} requested changes: ${e.comment ?? ''}`.trim() : 'Sent for review again: waiting for the client',
      });
      emit({ type: 'step.status', payload: { runId, stepId: step.id, node: 'approval', status: 'waiting_gate', gateReason: reason, at: new Date().toISOString() } });
      emit({ type: 'run.status', payload: { runId, status: 'waiting', gateReason: reason, at: new Date().toISOString() } });
    });
  }

  private async findRun(a: AuthContext, runId: string) {
    const run = await this.prisma.workflowRun.findFirst({ where: { id: runId, workspaceId: a.workspaceId } });
    if (!run) throw Errors.notFound('Run');
    return run;
  }

  templates() {
    return Object.entries(TEMPLATES).map(([key, t]) => ({ key, label: t.label, nodes: key === 'custom' ? null : resolveEnabledNodes(key as keyof typeof TEMPLATES) }));
  }

  /** Expected cost with the workspace's current AI routes and prices (Phase 3: from the gateway). */
  async estimate(a: AuthContext, nodes: NodeId[], projectId?: string, videoMode?: 'cheap' | 'motion' | 'premium', videoId?: string, targetSeconds?: number) {
    let shape: EstimateShape | undefined = targetSeconds ? { targetSeconds } : undefined;
    if (videoId || projectId) {
      // docs/23: a video's estimate uses its own mode unless the caller asks for another.
      const { project, video, settings } = await resolveVideo(this.prisma, a.workspaceId, videoId ? { videoId } : { projectId: projectId! });
      projectId = project.id;
      if (videoId) videoMode = videoMode ?? settings.videoMode;
      // docs/35 G22: sized by the video. A length the caller chose (Start run) means a new storyboard; otherwise the
      // video's newest storyboard, each scene in its own mode; no storyboard yet = the scene count for its length.
      const sb = targetSeconds ? null : await this.prisma.storyboard.findFirst({ where: { videoId: video.id }, orderBy: { version: 'desc' }, select: { scenes: { select: { durationMs: true, videoModeOverride: true, assetId: true }, orderBy: { sceneNo: 'asc' } } } });
      shape = { targetSeconds: targetSeconds ?? settings.targetSeconds, scenes: sb?.scenes };
    }
    const e = await this.gateway.estimate(a.workspaceId, nodes, projectId, videoMode, shape);
    return { ...e, note: e.simulated ? 'Simulation mode: realistic prices, no real AI calls yet.' : 'Based on current routes and provider prices.' };
  }

  // ───────────── start (POST /videos/:videoId/runs; POST /projects/:id/runs = the project's newest video) ─────────────

  /** docs/34 §4: the quality tiers this workspace's plan allows (PLAN_TIERS). */
  private async styleTiers(workspaceId: string): Promise<QualityTier[]> {
    return this.credits.tiers(workspaceId);
  }

  /** `stepGuidance` (docs/38 Create chat): a note for a step's first run, e.g. the look the person asked for, read by the storyboard step. */
  async start(a: AuthContext, ref: { videoId: string } | { projectId: string }, input: z.output<typeof StartRunBody>, opts: { stepGuidance?: Partial<Record<NodeId, string>>; stepTimeoutsMs?: Partial<Record<NodeId, number>> } = {}) {
    const { project, video, settings } = await resolveVideo(this.prisma, a.workspaceId, ref);
    const projectId = project.id;
    if (project.status === 'archived') throw conflict('INVALID_TRANSITION', 'This project is archived.');
    if (video.status === 'cancelled' || video.status === 'skipped') throw conflict('INVALID_TRANSITION', `This video is ${video.status}.`);
    const ws =await this.prisma.workspace.findUniqueOrThrow({ where: { id: a.workspaceId } });
    const enabled = new Set(resolveEnabledNodes(input.templateKey, input.nodes));
    // FR-NIC-02: the client locked its niche, so there is nothing to discover: the Niche step is skipped.
    const lock = (await this.prisma.client.findUnique({ where: { id: project.clientId }, select: { lockedNiche: true } }))?.lockedNiche as { title?: string } | null | undefined;
    const nicheLocked = !!lock?.title && enabled.has('niche');
    if (nicheLocked) enabled.delete('niche');

    // docs/35 G8: fault injection and fake media are for rehearsals and tests. With live AI they are dropped, so a
    // switch left on can never break a real client run.
    const simulate = aiSimulation ? input.simulate : undefined;
    // docs/34: a named style is resolved once, here, and kept on the run (provider order, lane, hero seconds), so later
    // settings changes never change a run half-way. No style = the run behaves exactly as before.
    const styleRoute = settings.style
      ? resolveStyleRoute(settings.style, settings.qualityTier, { durationS: input.targetSeconds ?? settings.targetSeconds, ...(settings.heroSeconds !== null ? { heroSeconds: settings.heroSeconds } : {}), allowedTiers: await this.styleTiers(a.workspaceId) })
      : null;
    const videoMode = styleRoute ? laneVideoMode(styleRoute.lane) : settings.videoMode;
    // docs/34 Phase 5: the project's style lock (pilot → series) fixes the character and its reference image too.
    const lockRow = lockApplies(project, video) ? await this.prisma.styleLock.findUnique({ where: { projectId } }) : null;
    const styleLock = lockRow ? { id: lockRow.id, pilotVideoId: lockRow.pilotVideoId, character: lockRow.character ?? null, characterRefAssetId: lockRow.characterRefAssetId, captionStyle: lockRow.captionStyle } : null;
    // docs/34 §4: a paid tier sets its estimated credits aside at start (402 CREDITS_NEEDED when the wallet is short).
    const estimate = styleRoute ? estimateStyleCredits(styleRoute, input.targetSeconds ?? settings.targetSeconds) : null;

    try {
      const run = await this.prisma.$transaction(async (tx) => {
        // Phase C: 402 PLAN_LIMIT at 100%. Checked in this transaction under a per-workspace lock (docs/29 B6), so
        // starts that arrive together are counted one after another, including runs that haven't rendered yet.
        await this.entitlements.assert(a.workspaceId, 'video', { projectId, videoId: video.id }, tx);
        const r = await tx.workflowRun.create({
          data: {
            workspaceId: a.workspaceId, projectId, videoId: video.id, templateKey: input.templateKey, runMode: ws.defaultRunMode,
            videoMode, createdBy: a.userId, options: { skills: SKILL_PINS, ...(styleRoute ? { styleRoute: JSON.parse(JSON.stringify(styleRoute)) as Prisma.InputJsonObject } : {}), ...(styleLock ? { styleLock: JSON.parse(JSON.stringify(styleLock)) as Prisma.InputJsonObject } : {}), ...(simulate ? { simulate } : {}), ...(input.topic ? { topic: input.topic } : {}), ...(input.targetSeconds ? { targetSeconds: input.targetSeconds } : {}), ...(opts.stepTimeoutsMs ? { stepTimeoutsMs: opts.stepTimeoutsMs } : {}) } as Prisma.InputJsonValue,
          },
        });
        await tx.workflowStep.createMany({
          data: NODES.map((n, i) => ({ runId: r.id, workspaceId: a.workspaceId, node: n.id, position: i, status: enabled.has(n.id) ? 'pending' : 'disabled', guidance: opts.stepGuidance?.[n.id]?.slice(0, 1000) ?? null })),
        });
        if (estimate?.credits) await this.credits.hold(tx, a.workspaceId, r.id, estimate.credits, `Estimate: ${estimate.style}, ${estimate.tier}, ${estimate.heroSeconds}s AI motion`);
        await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'run.start', targetType: 'run', targetId: r.id, after: { projectId, videoId: video.id, templateKey: input.templateKey, nodes: [...enabled] }, ip: a.ip }, tx);
        return r;
      });
      await this.engine.tx(run.id, a.workspaceId, async (tx, emit) => {
        await this.engine.event(tx, emit, { runId: run.id, workspaceId: a.workspaceId, type: 'run.started', message: `Run started: ${TEMPLATES[input.templateKey].label}` });
        if (styleRoute?.downgraded) {
          const plan = planForTier(styleRoute.requestedTier);
          await this.engine.event(tx, emit, { runId: run.id, workspaceId: a.workspaceId, type: 'step.event', message: `The ${styleRoute.requestedTier} tier needs the ${PLANS[plan].name} plan or above; this video uses ${styleRoute.tier}.` });
        }
        if (estimate?.credits) await this.engine.event(tx, emit, { runId: run.id, workspaceId: a.workspaceId, type: 'credits.held', message: `${estimate.credits} credits set aside for this video (${estimate.tier}, ${estimate.heroSeconds}s AI motion); unspent credits come back when it ends` });
        if (nicheLocked) await this.engine.event(tx, emit, { runId: run.id, workspaceId: a.workspaceId, type: 'step.event', message: `Niche discovery skipped: the client's niche is locked to "${lock!.title}"` });
        await this.engine.advance(tx, emit, run.id);
      });
      await touchVideo(this.prisma, video.id);
      return { runId: run.id, videoId: video.id };
    } catch (e) {
      // The partial unique index allows only one active run per video (TC-ORC-05; per video since docs/23).
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw conflict('RUN_ALREADY_ACTIVE', 'This video already has an active run. Pause, finish or stop it first.');
      }
      throw e;
    }
  }

  // ───────────── restart (POST /runs/:id/restart, docs/35 G21) ─────────────

  /**
   * A stopped run cannot be resumed (its jobs were aborted and its review closed). Restart makes a new run for the same
   * video with the same steps: steps that finished keep their outputs (and a person's choices at gates), scenes that
   * finished keep their pictures and clips, and the run continues from the first unfinished step.
   */
  async restart(a: AuthContext, runId: string) {
    const old = await this.findRun(a, runId);
    if (old.status !== 'cancelled') throw conflict('INVALID_TRANSITION', old.status === 'failed' ? 'This run failed: retry or skip the failed step instead.' : `Only a stopped run can be restarted (this one is ${old.status}).`);
    const { project, video, settings } = await resolveVideo(this.prisma, a.workspaceId, { videoId: old.videoId });
    if (project.status === 'archived') throw conflict('INVALID_TRANSITION', 'This project is archived.');
    if (video.status === 'cancelled' || video.status === 'skipped') throw conflict('INVALID_TRANSITION', `This video is ${video.status}.`);
    const steps = await this.prisma.workflowStep.findMany({ where: { runId }, orderBy: { position: 'asc' }, include: { tasks: true } });
    const opts: Record<string, unknown> = { ...((old.options ?? {}) as Record<string, unknown>), restartedFrom: old.id };
    if (!aiSimulation) delete opts.simulate; // docs/35 G8
    const kept = steps.filter((s) => s.status === 'succeeded' || s.status === 'skipped');
    try {
      const run = await this.prisma.$transaction(async (tx) => {
        await this.entitlements.assert(a.workspaceId, 'video', { projectId: project.id, videoId: video.id }, tx);
        const r = await tx.workflowRun.create({
          data: { workspaceId: a.workspaceId, projectId: project.id, videoId: video.id, templateKey: old.templateKey, runMode: old.runMode, videoMode: settings.videoMode, createdBy: a.userId, options: opts as Prisma.InputJsonValue },
        });
        for (const s of steps) {
          const keep = s.status === 'succeeded' || s.status === 'skipped';
          const ns = await tx.workflowStep.create({
            data: {
              runId: r.id, workspaceId: a.workspaceId, node: s.node, position: s.position,
              status: s.status === 'disabled' ? 'disabled' : keep ? s.status : 'pending',
              ...(keep ? { outputId: s.outputId, selection: s.selection ?? undefined, guidance: s.guidance, regen: s.regen, attempt: s.attempt, startedAt: s.startedAt, finishedAt: s.finishedAt } : {}),
            },
          });
          // Scenes: finished pictures and clips are kept, the rest run again (fanOut finds the tasks and queues the pending ones).
          if (s.tasks.length && s.status !== 'disabled') {
            await tx.stepTask.createMany({
              data: s.tasks.map((t) => ({
                stepId: ns.id, runId: r.id, workspaceId: a.workspaceId, sceneNo: t.sceneNo, regen: t.regen,
                ...(t.status === 'succeeded' ? { status: 'succeeded' as const, output: t.output ?? undefined, attempt: t.attempt } : { status: 'pending' as const }),
              })),
            });
          }
        }
        await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'run.restart', targetType: 'run', targetId: r.id, after: { restartedFrom: old.id, videoId: video.id, kept: kept.map((s) => s.node) }, ip: a.ip }, tx);
        return r;
      });
      await this.engine.tx(run.id, a.workspaceId, async (tx, emit) => {
        const next = steps.find((s) => s.status !== 'disabled' && s.status !== 'succeeded' && s.status !== 'skipped');
        await this.engine.event(tx, emit, { runId: run.id, workspaceId: a.workspaceId, type: 'run.started', message: `Restarted from a stopped run: ${kept.length} finished step${kept.length === 1 ? '' : 's'} kept${next ? `, continuing at ${nodeDef(next.node)?.label}` : ''}` });
        await this.engine.advance(tx, emit, run.id);
      });
      await touchVideo(this.prisma, video.id);
      return { runId: run.id, videoId: video.id, restartedFrom: old.id };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw conflict('RUN_ALREADY_ACTIVE', 'This video already has an active run. Pause, finish or stop it first.');
      }
      throw e;
    }
  }

  // ───────────────────────── run commands (Pause / Resume / Stop) ─────────────────────────

  async runCommand(a: AuthContext, runId: string, command: 'pause' | 'resume' | 'stop') {
    const run = await this.findRun(a, runId);
    await this.prisma.runCommand.create({ data: { runId, workspaceId: a.workspaceId, command, actorId: a.userId, handledAt: new Date() } });

    let withdrawn: Awaited<ReturnType<ApprovalService['withdrawForVideo']>> = [];
    await this.engine.tx(runId, a.workspaceId, async (tx, emit) => {
      await this.engine.lockRun(tx, runId);
      if (command === 'pause') {
        // Running work finishes its current scene; nothing new is claimed (docs/07 §2.5).
        if (!(await this.engine.setRunStatus(tx, emit, runId, ['running', 'waiting'], 'paused'))) throw conflict('INVALID_TRANSITION', `Cannot pause a ${run.status} run.`);
        await this.engine.event(tx, emit, { runId, workspaceId: a.workspaceId, type: 'run.paused', message: 'Run paused' });
      } else if (command === 'resume') {
        if (!(await this.engine.setRunStatus(tx, emit, runId, ['paused'], 'running'))) throw conflict('INVALID_TRANSITION', `Cannot resume a ${run.status} run.`);
        // Jobs delivered while paused were deferred: give queued work fresh jobs.
        for (const s of await tx.workflowStep.findMany({ where: { runId, status: 'queued' } })) await this.engine.enqueueStep(tx, emit, s, ['queued'], s.jobId ?? undefined);
        for (const t of await tx.stepTask.findMany({ where: { runId, status: { in: ['queued', 'failed_retryable'] } } })) {
          await this.engine.enqueueTask(tx, emit, t, ['queued', 'failed_retryable'], t.jobId ?? undefined);
        }
        await this.engine.event(tx, emit, { runId, workspaceId: a.workspaceId, type: 'run.resumed', message: 'Run resumed' });
        await this.engine.advance(tx, emit, runId);
      } else {
        if (!(await this.engine.setRunStatus(tx, emit, runId, ['running', 'waiting', 'paused'], 'cancelled', { finishedAt: new Date(), gateReason: null }))) {
          throw conflict('INVALID_TRANSITION', `Cannot stop a ${run.status} run.`);
        }
        const terminal = ['succeeded', 'failed', 'skipped', 'disabled', 'cancelled'];
        await tx.workflowStep.updateMany({ where: { runId, status: { notIn: terminal as never } }, data: { status: 'cancelled', finishedAt: new Date(), version: { increment: 1 } } });
        await tx.stepTask.updateMany({ where: { runId, status: { notIn: ['succeeded', 'failed', 'cancelled'] } }, data: { status: 'cancelled', version: { increment: 1 } } });
        await this.engine.event(tx, emit, { runId, workspaceId: a.workspaceId, type: 'run.stopped', message: 'Run stopped' });
        // A stopped video is no longer up for review: close its open approvals and revoke the client's links.
        withdrawn = await this.approvals.withdrawForVideo(tx, run.videoId);
      }
    });
    if (command === 'stop') this.realtime.command(runId, 'stop'); // workers abort in-flight work now (TC-ORC-06)
    if (withdrawn.length) this.approvals.announceWithdrawn(withdrawn);
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: `run.${command}`, targetType: 'run', targetId: runId, ...(withdrawn.length ? { after: { withdrawnApprovals: withdrawn.map((x) => x.id) } } : {}), ip: a.ip });
    return this.get(a, runId);
  }

  // ───────────────────────── step commands (Retry / Skip / Regenerate) ─────────────────────────

/**
   * docs/35 G23 (FR-BUD-04 loop guard): a person may regenerate one step of one run at most the workspace's
   * maxRegenerations times (0 = no limit). Steps that rerun because an earlier step changed do not count.
   */
  async assertRegenLimit(workspaceId: string, runId: string, node: string, label: string) {
    const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { maxRegenerations: true } });
    if (!ws.maxRegenerations) return;
    const used = await this.prisma.runCommand.count({ where: { runId, targetNode: node, command: 'regenerate' } });
    if (used >= ws.maxRegenerations) {
      throw conflict('LIMIT_REACHED', `${label} was already regenerated ${used} times in this run, the workspace limit. An admin can raise it in Settings → Workspace, or start a new run.`);
    }
  }

  async stepCommand(a: AuthContext, runId: string, node: string, command: 'retry' | 'skip' | 'regenerate', scenes?: number | number[], guidance?: string, withClips?: boolean) {
    // docs/35 G2: one scene, or several (Regenerate N changed scenes).
    const sceneList = scenes === undefined ? undefined : Array.isArray(scenes) ? [...new Set(scenes)] : [scenes];
    const sceneNo = sceneList?.length === 1 ? sceneList[0] : undefined;
    const run = await this.findRun(a, runId);
    const def = nodeDef(node);
    if (!def) throw Errors.notFound('Step');
    let withdrawn: Awaited<ReturnType<ApprovalService['withdrawForVideo']>> = [];
    // docs/35 G21: a stopped run cannot be changed; say how to go on instead of "resume" (a stopped run cannot resume).
    if (run.status === 'cancelled') throw conflict('INVALID_TRANSITION', 'This run was stopped. Restart it to continue: finished steps are kept.');
    if (command === 'regenerate') await this.assertRegenLimit(a.workspaceId, runId, node, def.label);
    await this.prisma.runCommand.create({ data: { runId, workspaceId: a.workspaceId, command, targetNode: node, sceneNo: sceneNo ?? null, actorId: a.userId, handledAt: new Date() } });

    await this.engine.tx(runId, a.workspaceId, async (tx, emit) => {
      const runStatus = await this.engine.lockRun(tx, runId);
      if (runStatus === 'cancelled') throw conflict('INVALID_TRANSITION', 'This run was stopped. Restart it to continue: finished steps are kept.');
      if (runStatus === 'paused') throw conflict('INVALID_TRANSITION', 'Resume the run first (it is paused).');
      const step = await tx.workflowStep.findUniqueOrThrow({ where: { runId_node: { runId, node } } });
      const steps = await tx.workflowStep.findMany({ where: { runId } });
      const label = def.label;
      const reopen = () => this.engine.setRunStatus(tx, emit, runId, ['failed', 'completed', 'waiting'], 'running', { finishedAt: null, gateReason: null });

      if (command === 'retry') {
        // Retry also continues a step waiting for a provider or budget (after the cause was fixed in AI models).
        const providerGate = step.status === 'waiting_gate' && (step.gateReason === 'no_provider' || step.gateReason === 'budget_reached' || step.gateReason === 'qc_review');
        if (step.status !== 'failed' && !providerGate) throw conflict('INVALID_TRANSITION', `Only a failed or provider-blocked step can be retried (${label} is ${step.status}).`);
        await reopen();
        if (def.fanOut) {
          // Only the failed scene(s) rerun; finished scenes keep their outputs (TC-ORC-03).
          const failed = await tx.stepTask.findMany({ where: { stepId: step.id, status: 'failed', ...(sceneNo ? { sceneNo } : {}) } });
          if (!failed.length) throw conflict('INVALID_TRANSITION', 'No failed scene to retry.');
          await tx.stepTask.updateMany({ where: { id: { in: failed.map((t) => t.id) } }, data: { status: 'pending' } });
          await tx.workflowStep.update({ where: { id: step.id }, data: { status: 'running', gateReason: null, errorClass: null, errorMessage: null, finishedAt: null, version: { increment: 1 } } });
          for (const t of failed) await this.engine.enqueueTask(tx, emit, t, ['pending']);
          // Sibling scenes whose jobs were delivered while the run was failed were deferred (claimTask refuses
          // non-running runs), so give them fresh jobs now instead of waiting for the reconciler. A new jobId
          // means any old job still in Redis can no longer claim the task: no double execution.
          for (const t of await tx.stepTask.findMany({ where: { stepId: step.id, status: { in: ['queued', 'failed_retryable'] } } })) {
            await this.engine.enqueueTask(tx, emit, t, ['queued', 'failed_retryable'], t.jobId ?? undefined);
          }
          await this.engine.event(tx, emit, { runId, workspaceId: a.workspaceId, stepId: step.id, type: 'command.retry', message: `Retrying ${label}: scene${failed.length > 1 ? 's' : ''} ${failed.map((t) => t.sceneNo).join(', ')}` });
        } else {
          await this.engine.enqueueStep(tx, emit, step, ['failed', 'waiting_gate']);
          if (providerGate) await tx.workflowStep.update({ where: { id: step.id }, data: { gateReason: null } });
          await this.engine.event(tx, emit, { runId, workspaceId: a.workspaceId, stepId: step.id, type: 'command.retry', message: `Retrying ${label}` });
        }
      } else if (command === 'skip') {
        if (node === 'start') throw conflict('INVALID_TRANSITION', 'The start step cannot be skipped.');
        if (!['pending', 'failed', 'waiting_gate'].includes(step.status)) throw conflict('INVALID_TRANSITION', `${label} cannot be skipped while ${step.status}.`);
        const publish = steps.find((s) => s.node === 'publish');
        if (node === 'approval' && publish && !['disabled', 'skipped', 'cancelled'].includes(publish.status)) {
          throw conflict('INVALID_TRANSITION', 'Client approval cannot be skipped while Publish is on (nothing goes live unapproved).');
        }
        await tx.workflowStep.update({ where: { id: step.id }, data: { status: 'skipped', gateReason: null, finishedAt: new Date(), version: { increment: 1 } } });
        await tx.stepTask.updateMany({ where: { stepId: step.id, status: { notIn: ['succeeded'] } }, data: { status: 'cancelled' } });
        await reopen();
        await this.engine.event(tx, emit, { runId, workspaceId: a.workspaceId, stepId: step.id, type: 'command.skip', message: `${label} skipped` });
        await this.engine.advance(tx, emit, runId);
      } else {
        if (step.status !== 'succeeded' && !(step.status === 'waiting_gate' && step.outputId)) throw conflict('INVALID_TRANSITION', `Only a finished step can be regenerated (${label} is ${step.status}).`);
        if (steps.some((s) => s.id !== step.id && ACTIVE_STEP.includes(s.status))) throw conflict('INVALID_TRANSITION', 'Wait for the current step to finish before regenerating.');
        await reopen();
        if (def.fanOut) {
          const targets = await tx.stepTask.findMany({ where: { stepId: step.id, ...(sceneList ? { sceneNo: { in: sceneList } } : {}) } });
          if (sceneList && targets.length !== sceneList.length) throw Errors.notFound('Scene');
          for (const t of targets) await tx.stepTask.update({ where: { id: t.id }, data: { status: 'pending', regen: { increment: 1 }, output: Prisma.DbNull } });
          await tx.workflowStep.update({ where: { id: step.id }, data: { status: 'running', finishedAt: null, guidance: guidance ?? null, version: { increment: 1 } } });
          for (const t of targets) await this.engine.enqueueTask(tx, emit, t, ['pending']);
          // docs/27 phase E: new images also remake those scenes' clips (picture scenes only: a Motion scene has no image).
          if (withClips && node === 'image') {
            const scenes = targets.filter((t) => !!(t.output as { imageAssetId?: string } | null)?.imageAssetId).map((t) => t.sceneNo);
            const video = steps.find((s) => s.node === 'video');
            if (video && scenes.length && ['succeeded', 'failed', 'waiting_gate'].includes(video.status)) {
              const vt = await tx.stepTask.findMany({ where: { stepId: video.id, sceneNo: { in: scenes } } });
              for (const t of vt) await tx.stepTask.update({ where: { id: t.id }, data: { status: 'pending', regen: { increment: 1 }, output: Prisma.DbNull } });
              await tx.workflowStep.update({ where: { id: video.id }, data: { status: 'pending', gateReason: null, errorClass: null, errorMessage: null, finishedAt: null, guidance: null, version: { increment: 1 } } });
            }
          }
          // New scene media makes the final video stale: re-render and re-check it once the scenes finish.
          if (node === 'image' || node === 'video') {
            await tx.workflowStep.updateMany({
              where: { runId, node: { in: ['edit', 'qc', 'approval'] }, status: { in: ['waiting_gate', 'failed', 'succeeded'] } },
              data: { status: 'pending', gateReason: null, errorClass: null, errorMessage: null, finishedAt: null, regen: { increment: 1 }, version: { increment: 1 } },
            });
          }
        } else {
          const later = command === 'regenerate' ? REGEN_DOWNSTREAM[node as NodeId] : undefined;
          if (later && steps.some((s) => s.node === 'publish' && s.status === 'succeeded')) {
            throw conflict('INVALID_TRANSITION', `This video was already handed to publishing, so ${label} cannot be regenerated here. Start a new run for a new version.`);
          }
          // New input hash → new output version; previous versions are kept (TC-ORC-04).
          await tx.workflowStep.update({ where: { id: step.id }, data: { regen: { increment: 1 }, selection: Prisma.DbNull, gateReason: null, guidance: guidance ?? null } });
          await this.engine.enqueueStep(tx, emit, step, ['succeeded', 'waiting_gate']);
          if (later) {
            // docs/35 G1: every later step built on this one reruns after it. Scene tasks are dropped so the image and
            // clip steps rebuild them from the new storyboard's scene count (fanOut), with fresh task ids and seeds.
            const stale = steps.filter((s) => later.includes(s.node as NodeId) && ['succeeded', 'failed', 'waiting_gate', 'pending'].includes(s.status));
            const fan = stale.filter((s) => nodeDef(s.node)?.fanOut).map((s) => s.id);
            if (fan.length) await tx.stepTask.deleteMany({ where: { stepId: { in: fan } } });
            const reset = stale.filter((s) => s.status !== 'pending').map((s) => s.id);
            if (reset.length) {
              await tx.workflowStep.updateMany({
                where: { id: { in: reset } },
                data: { status: 'pending', gateReason: null, errorClass: null, errorMessage: null, finishedAt: null, regen: { increment: 1 }, version: { increment: 1 } },
              });
            }
            // The client must not approve a video built from what was just replaced.
            if (later.includes('approval')) withdrawn = await this.approvals.withdrawForVideo(tx, run.videoId);
          }
          // A new render must be checked again: QC goes back to pending (with a new input) behind the re-render.
          if (node === 'edit') {
            await tx.workflowStep.updateMany({
              where: { runId, node: { in: ['qc', 'approval'] }, status: { in: ['waiting_gate', 'failed', 'succeeded'] } }, // a new render needs a new QC and a new client approval
              data: { status: 'pending', gateReason: null, errorClass: null, errorMessage: null, finishedAt: null, regen: { increment: 1 }, version: { increment: 1 } },
            });
          }
        }
        await this.engine.event(tx, emit, { runId, workspaceId: a.workspaceId, stepId: step.id, type: 'command.regenerate', message: `Regenerating ${label}${sceneList?.length ? `, scene${sceneList.length > 1 ? 's' : ''} ${sceneList.join(', ')}` : ''}`, payload: guidance ? { guidance } : undefined });
      }
    });
    if (withdrawn.length) this.approvals.announceWithdrawn(withdrawn);
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: `step.${command}`, targetType: 'run', targetId: runId, after: { node, sceneNo, ...(sceneList && sceneList.length > 1 ? { sceneNos: sceneList } : {}), ...(withdrawn.length ? { withdrawnApprovals: withdrawn.map((x) => x.id) } : {}) }, ip: a.ip });
    return this.get(a, runId);
  }

  // ───────────────────────── gates ─────────────────────────

  /** Dev/test shortcut (ALLOW_INTERNAL_APPROVAL): an admin approves for the client; the approval row records it too. */
  async approveInternally(a: AuthContext, runId: string) {
    Policy.assert(a, 'approval.decide'); // docs/29 §5.1: never an agent, app or key, whatever the entry point
    await this.findRun(a, runId);
    const step = await this.prisma.workflowStep.findUnique({ where: { runId_node: { runId, node: 'approval' } } });
    const out = step?.outputId ? await this.prisma.stepOutput.findUnique({ where: { id: step.outputId } }) : null;
    const approvalId = (out?.data as { approvalId?: string } | null)?.approvalId;
    const r = await this.resolveGate(a, runId, 'approval', { decision: 'approved', by: a.userId, via: 'internal', approvalId: approvalId ?? null }, 'Approved internally by the team');
    if (approvalId) await this.approvals.approveInternally(a, approvalId);
    return r;
  }

  async resolveGate(a: AuthContext, runId: string, node: 'niche' | 'approval' | 'qc' | 'script', selection: Record<string, unknown>, message: string) {
    await this.findRun(a, runId);
    await this.resolveGateAs({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, ip: a.ip }, runId, node, selection, message);
    return this.get(a, runId);
  }

  private async resolveGateAs(a: { workspaceId: string; actorKind: 'user' | 'client'; actorId: string | null; ip: string | null }, runId: string, node: 'niche' | 'approval' | 'qc' | 'script', selection: Record<string, unknown>, message: string) {
    await this.engine.tx(runId, a.workspaceId, async (tx, emit) => {
      const status = await this.engine.lockRun(tx, runId);
      if (status !== 'waiting' && status !== 'running') throw conflict('INVALID_TRANSITION', `The run is ${status}.`);
      const step = await tx.workflowStep.findUniqueOrThrow({ where: { runId_node: { runId, node } } });
      const r = await tx.workflowStep.updateMany({
        where: { id: step.id, status: 'waiting_gate' },
        data: { status: 'succeeded', selection: selection as Prisma.InputJsonValue, gateReason: null, finishedAt: new Date(), version: { increment: 1 } },
      });
      if (!r.count) throw conflict('INVALID_TRANSITION', `${nodeDef(node)?.label} is not waiting for a decision.`);
      await this.engine.event(tx, emit, { runId, workspaceId: a.workspaceId, stepId: step.id, type: 'gate.resolved', message });
      emit({ type: 'step.status', payload: { runId, stepId: step.id, node, status: 'succeeded', at: new Date().toISOString() } });
      await this.engine.advance(tx, emit, runId);
    });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: a.actorKind, actorId: a.actorId, action: `gate.${node}`, targetType: 'run', targetId: runId, after: selection, ip: a.ip });
  }

  /**
   * FR-QC-02: an editor or admin overrides a failing QC report with a reason (audited). The version is marked
   * "overridden" and, if its run is waiting at the QC review gate, the run continues.
   */
  async overrideQc(a: AuthContext, versionId: string, reason: string) {
    Policy.assert(a, 'qc.override');
    const v = await this.prisma.mediaVersion.findFirst({ where: { id: versionId, workspaceId: a.workspaceId }, include: { qc: true } });
    if (!v) throw Errors.notFound('Media version');
    if (!v.qc) throw conflict('INVALID_TRANSITION', 'This version has no QC report yet.');
    if (v.qc.overall !== 'fail') throw conflict('INVALID_TRANSITION', `QC did not fail (it is ${v.qc.overall}); there is nothing to override.`);
    if (v.qc.overriddenAt) throw conflict('INVALID_TRANSITION', 'This QC report was already overridden.');
    await this.prisma.$transaction([
      this.prisma.qcReport.update({ where: { id: v.qc.id }, data: { overriddenBy: a.userId, overrideReason: reason, overriddenAt: new Date() } }),
      this.prisma.mediaVersion.update({ where: { id: v.id }, data: { qcStatus: 'overridden' } }),
    ]);
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'qc.override', targetType: 'media_version', targetId: v.id, before: { qcStatus: v.qcStatus }, after: { qcStatus: 'overridden', reason }, ip: a.ip });
    if (v.runId) {
      const qcStep = await this.prisma.workflowStep.findFirst({ where: { runId: v.runId, node: 'qc', status: 'waiting_gate', gateReason: 'qc_review' } });
      if (qcStep) return this.resolveGate(a, v.runId, 'qc', { override: true, mediaVersionId: v.id, reason }, `QC overridden: ${reason}`);
    }
    return v.runId ? this.get(a, v.runId) : null;
  }

  /**
   * docs/29 §8.3: the script step is held at fact_review because the client's sources contradict a statement. A person
   * continues anyway with a reason: the open contradicted claims of the run's newest script are marked overridden
   * (who, when, why) and the run moves on. Fixing the script instead means regenerating the step or editing it first.
   */
  async overrideFacts(a: AuthContext, runId: string, reason: string) {
    Policy.assert(a, 'facts.override');
    const run = await this.prisma.workflowRun.findFirst({ where: { id: runId, workspaceId: a.workspaceId }, select: { id: true, videoId: true } });
    if (!run) throw Errors.notFound('Run');
    const step = await this.prisma.workflowStep.findFirst({ where: { runId, node: 'script', status: 'waiting_gate', gateReason: 'fact_review' } });
    if (!step) throw conflict('INVALID_TRANSITION', 'The script is not waiting for a fact review.');
    const script = await this.prisma.script.findFirst({ where: { runId, videoId: run.videoId }, orderBy: { version: 'desc' }, select: { id: true, version: true } });
    const open = script ? await this.prisma.claim.findMany({ where: { scriptId: script.id, verdict: 'contradicted', overriddenAt: null }, select: { id: true, text: true } }) : [];
    if (open.length) await this.prisma.claim.updateMany({ where: { id: { in: open.map((c) => c.id) } }, data: { overriddenBy: a.userId, overrideReason: reason, overriddenAt: new Date() } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'facts.override', targetType: 'script', targetId: script?.id ?? runId, after: { reason, claims: open.map((c) => c.text) }, ip: a.ip });
    return this.resolveGate(a, runId, 'script', { override: true, scriptId: script?.id ?? null, reason, claims: open.length }, `Fact check overridden: ${reason}`);
  }

  async pickNiche(a: AuthContext, runId: string, nicheIndex: number) {
    const step = await this.prisma.workflowStep.findFirst({ where: { runId, node: 'niche', workspaceId: a.workspaceId } });
    const out = step?.outputId ? await this.prisma.stepOutput.findUnique({ where: { id: step.outputId } }) : null;
    const niche = (out?.data as { niches?: { title: string }[] } | null)?.niches?.[nicheIndex];
    if (!niche) throw Errors.validation([{ path: 'nicheIndex', message: 'No niche with that index is available.' }]);
    return this.resolveGate(a, runId, 'niche', { nicheIndex, niche }, `Niche picked: ${niche.title}`);
  }

  // ───────────────────────── reads ─────────────────────────

  /** Authoritative run state from Postgres (docs/09: the UI refetches this after any event or reconnect). */
  async get(a: AuthContext, runId: string) {
    const run = await this.prisma.workflowRun.findFirst({
      where: { id: runId, workspaceId: a.workspaceId },
      include: { steps: { orderBy: { position: 'asc' }, include: { tasks: { orderBy: { sceneNo: 'asc' } } } } },
    });
    if (!run) throw Errors.notFound('Run');
    // docs/29 §4.3: only each step's CURRENT output is loaded; older versions are only counted.
    const currentIds = run.steps.map((s) => s.outputId).filter((x): x is string => !!x);
    const outputs = currentIds.length ? await this.prisma.stepOutput.findMany({ where: { id: { in: currentIds } }, select: { id: true, data: true } }) : [];
    const versions = await this.prisma.stepOutput.groupBy({ by: ['stepId'], where: { runId }, _count: { _all: true } });
    const versionsByStep = new Map(versions.map((v) => [v.stepId, v._count._all]));
    const outputById = new Map(outputs.map((o) => [o.id, o.data]));
    const project = await this.prisma.project.findUnique({ where: { id: run.projectId }, select: { title: true } });
    const video = await this.prisma.video.findUnique({ where: { id: run.videoId }, select: { title: true, seq: true } });
    // Actual spend per step, including every scene of a fan-out step (ai_usage is the ledger of record).
    const spend = await this.prisma.aiUsage.groupBy({ by: ['stepId'], where: { runId }, _sum: { cost: true } });
    const costByStep = new Map(spend.map((x) => [x.stepId, Number(x._sum.cost ?? 0)]));
    const regens = await this.prisma.runCommand.groupBy({ by: ['targetNode'], where: { runId, command: 'regenerate' }, _count: { _all: true } });
    const regensByNode = new Map(regens.map((x) => [x.targetNode, x._count._all]));
    const ws = await this.prisma.workspace.findUnique({ where: { id: run.workspaceId }, select: { maxRegenerations: true } });
    const expected = await this.expectedMs(run.workspaceId, run.steps.filter((s) => s.status === 'running' || s.status === 'queued').map((s) => s.node));
    return {
      ...run,
      projectTitle: project?.title,
      videoTitle: project && video ? videoTitle(project, video) : project?.title,
      videoSeq: video?.seq ?? null,
      costActual: Number(run.costActual),
      regenLimit: ws?.maxRegenerations ?? 0,
      steps: run.steps.map((s) => {
        return {
          ...s,
          label: nodeDef(s.node)?.label ?? s.node,
          fanOut: !!nodeDef(s.node)?.fanOut,
          output: (s.outputId ? outputById.get(s.outputId) : null) ?? null,
          outputVersions: versionsByStep.get(s.id) ?? 0,
          costUsd: Number((costByStep.get(s.id) ?? 0).toFixed(6)),
          regenerations: regensByNode.get(s.node) ?? 0,
          expectedMs: expected.get(s.node) ?? null,
          tasks: s.tasks.map(({ output, ...t }) => ({ ...t, hasOutput: !!output })),
        };
      }),
    };
  }

  /**
   * docs/35 G25: how long each of these steps usually takes: the median of its last 20 successful runs in this workspace
   * (or across all workspaces while this one has fewer than 3). Gives the "about N min left" estimate.
   */
  private async expectedMs(workspaceId: string, nodes: string[]): Promise<Map<string, number>> {
    if (!nodes.length) return new Map();
    const rows = await this.prisma.$queryRaw<{ node: string; scope: string; n: number; ms: number }[]>`
      SELECT node, scope, COUNT(*)::int n, (PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY ms))::float8 ms FROM (
        SELECT node, 'ws' scope, EXTRACT(EPOCH FROM (finished_at - started_at)) * 1000 ms,
               ROW_NUMBER() OVER (PARTITION BY node ORDER BY finished_at DESC) rn
          FROM workflow_steps WHERE workspace_id = ${workspaceId}::uuid AND node = ANY(${nodes}) AND status = 'succeeded' AND started_at IS NOT NULL AND finished_at IS NOT NULL
        UNION ALL
        SELECT node, 'all' scope, EXTRACT(EPOCH FROM (finished_at - started_at)) * 1000 ms,
               ROW_NUMBER() OVER (PARTITION BY node ORDER BY finished_at DESC) rn
          FROM workflow_steps WHERE node = ANY(${nodes}) AND status = 'succeeded' AND started_at IS NOT NULL AND finished_at IS NOT NULL
      ) x WHERE rn <= 20 GROUP BY node, scope`;
    const out = new Map<string, number>();
    for (const node of nodes) {
      const mine = rows.find((r) => r.node === node && r.scope === 'ws');
      const any = rows.find((r) => r.node === node && r.scope === 'all');
      const pick = mine && mine.n >= 3 ? mine : any;
      if (pick && pick.ms > 0) out.set(node, Math.round(pick.ms));
    }
    return out;
  }

  async events(a: AuthContext, runId: string, cursor?: string, limit = 100) {
    await this.findRun(a, runId);
    const rows = await this.prisma.stepEvent.findMany({
      where: { runId, ...(cursor ? { id: { lt: cursor } } : {}) },
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    const items = rows.slice(0, limit).map((e) => ({ ...e, costUsd: e.costUsd === null ? null : Number(e.costUsd) }));
    return { items, nextCursor: rows.length > limit ? items[items.length - 1].id : null };
  }

  async list(a: AuthContext, where: { projectId?: string; videoId?: string; clientId?: string; status?: 'active' | 'finished' | 'completed' | 'failed' | 'cancelled'; q?: string; cursor?: string; limit?: number }) {
    const LIVE = ['running', 'paused', 'waiting'] as const;
    const limit = where.limit ?? 50;
    // docs/35 G24: client and title search narrow by project first (runs carry no client).
    let projectIds: string[] | undefined;
    if (where.clientId || where.q) {
      projectIds = (await this.prisma.project.findMany({
        where: { workspaceId: a.workspaceId, ...(where.clientId ? { clientId: where.clientId } : {}), ...(where.q ? { OR: [{ title: { contains: where.q, mode: 'insensitive' } }, { client: { name: { contains: where.q, mode: 'insensitive' } } }] } : {}) },
        select: { id: true },
      })).map((p) => p.id);
      if (!projectIds.length) return { items: [], nextCursor: null };
    }
    const status = where.status === 'active' ? { in: [...LIVE] } : where.status === 'finished' ? { notIn: [...LIVE] } : where.status ? where.status : undefined;
    const rows = await this.prisma.workflowRun.findMany({
      where: {
        workspaceId: a.workspaceId,
        ...(where.projectId ? { projectId: where.projectId } : projectIds ? { projectId: { in: projectIds } } : {}),
        ...(where.videoId ? { videoId: where.videoId } : {}),
        ...(status ? { status: status as never } : {}),
        ...(where.cursor ? { id: { lt: where.cursor } } : {}),
      },
      orderBy: { id: 'desc' },
      take: limit + 1,
      include: { steps: { select: { node: true, status: true }, orderBy: { position: 'asc' } } },
    });
    const runs = rows.slice(0, limit);
    const nextCursor = rows.length > limit ? runs[runs.length - 1]!.id : null;
    const projs = new Map((await this.prisma.project.findMany({ where: { id: { in: runs.map((r) => r.projectId) } }, select: { id: true, title: true, kind: true } })).map((p) => [p.id, p]));
    return {
      items: runs.map((r) => {
        const enabled = r.steps.filter((s) => s.status !== 'disabled');
        const current = enabled.find((s) => !['succeeded', 'skipped'].includes(s.status));
        return {
          id: r.id, projectId: r.projectId, videoId: r.videoId, projectTitle: projs.get(r.projectId)?.title, projectKind: projs.get(r.projectId)?.kind ?? 'shorts', status: r.status, gateReason: r.gateReason,
          templateKey: r.templateKey, costActual: Number(r.costActual), startedAt: r.startedAt, finishedAt: r.finishedAt,
          progress: { done: enabled.filter((s) => ['succeeded', 'skipped'].includes(s.status)).length, total: enabled.length },
          currentNode: current?.node ?? null,
        };
      }),
      nextCursor,
    };
  }

  /** docs/35 G24: counts and spend over every run (not a page), per project and in total; optionally one client or project. */
  async stats(a: AuthContext, f: { clientId?: string; projectId?: string }) {
    const rows = await this.prisma.$queryRaw<{ project_id: string; runs: number; completed: number; failed: number; live: number; spend: number | null; last: Date | null }[]>(Prisma.sql`
      SELECT r.project_id, count(*)::int AS runs,
        count(*) FILTER (WHERE r.status = 'completed')::int AS completed, count(*) FILTER (WHERE r.status = 'failed')::int AS failed,
        count(*) FILTER (WHERE r.status IN ('running', 'paused', 'waiting'))::int AS live,
        sum(r.cost_actual)::float AS spend, max(r.started_at) AS last
      FROM workflow_runs r JOIN projects p ON p.id = r.project_id
      WHERE r.workspace_id = ${a.workspaceId}::uuid
        ${f.clientId ? Prisma.sql`AND p.client_id = ${f.clientId}::uuid` : Prisma.empty}
        ${f.projectId ? Prisma.sql`AND r.project_id = ${f.projectId}::uuid` : Prisma.empty}
      GROUP BY r.project_id`);
    const byProject = rows.map((r) => ({ projectId: r.project_id, runs: r.runs, completed: r.completed, failed: r.failed, live: r.live, spendUsd: Math.round((r.spend ?? 0) * 1e6) / 1e6, lastRunAt: r.last?.toISOString() ?? null }));
    const sum = (k: 'runs' | 'completed' | 'failed' | 'live' | 'spendUsd') => byProject.reduce((t, r) => t + r[k], 0);
    return { runs: sum('runs'), completed: sum('completed'), failed: sum('failed'), live: sum('live'), spendUsd: Math.round(sum('spendUsd') * 1e6) / 1e6, byProject };
  }
}
