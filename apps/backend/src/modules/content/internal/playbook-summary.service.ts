import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { HOOK_TYPE_LABELS, StepError, type PlaybookView } from '@cf/shared';
import { AppError, Errors } from '../../../platform/errors';
import { InteractiveJobs } from '../../../platform/interactive';
import { PrismaService } from '../../../platform/platform.module';
import { RealtimePublisher, type RealtimeEvent } from '../../../platform/realtime';
import { AiBudget, AiGateway, GateRequired, type CallScope } from '../../ai-gateway/public';
import { AuditService } from '../../audit/public';
import { Policy, type AuthContext } from '../../auth/public';
import { LearningService } from '../../learning/public';
import { insightSummaryPrompt, inventedNumbers, type InsightSummaryInput } from './prompts';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/**
 * docs/29 §9.3: the insight-summariser skill writes the playbook's prose; the numbers stay the SQL-computed insights.
 * The team asks for it from the playbook card; it runs on a worker's interactive lane (no AI call in an HTTP request),
 * is billed like other editor actions (an ai_usage row outside any run, settled against the budget hold), and is
 * refused when the model used a number the insights do not contain.
 */
@Injectable()
export class PlaybookSummaryService implements OnModuleInit {
  @Inject(InteractiveJobs) private readonly jobs!: InteractiveJobs;

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: AiGateway,
    private readonly budget: AiBudget,
    private readonly learning: LearningService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimePublisher,
  ) {}

  onModuleInit() {
    this.jobs.register<{ a: AuthContext; clientId: string }>('content.summarisePlaybook', (d) => this.summariseNow(d.a, d.clientId));
  }

  summarise(a: AuthContext, clientId: string) {
    Policy.assert(a, 'playbook.edit');
    return this.jobs.run<PlaybookView>('content.summarisePlaybook', { a, clientId });
  }

  async summariseNow(a: AuthContext, clientId: string): Promise<PlaybookView> {
    Policy.assert(a, 'playbook.edit');
    const pb = await this.learning.view(a, clientId);
    if (pb.status !== 'ready') throw Errors.conflict('There are not enough posts with results to summarise yet.');
    const client = await this.prisma.client.findFirstOrThrow({ where: { id: clientId, workspaceId: a.workspaceId }, select: { name: true } });
    const input: InsightSummaryInput = {
      client: client.name, goal: pb.goal, sampleSize: pb.sampleSize, seed: `${clientId}:v${pb.version}`, notes: pb.notes,
      insights: pb.insights.map((i) => i.text),
      suggestion: pb.suggestion ? `${HOOK_TYPE_LABELS[pb.suggestion.hookType]}${pb.suggestion.experiment ? ' (an experiment)' : ''}` : null,
    };
    const scope: CallScope = { workspaceId: a.workspaceId, runId: null, node: 'analytics', attempt: 1, label: 'Playbook summary' };
    let call;
    try {
      call = await this.gateway.call<string>(scope, 'text', {
        kind: 'text', promptId: insightSummaryPrompt.id, promptVersion: insightSummaryPrompt.version, system: insightSummaryPrompt.system,
        user: insightSummaryPrompt.render(input), maxOutTokens: insightSummaryPrompt.maxOutTokens, simulate: () => JSON.stringify(insightSummaryPrompt.simulate(input)),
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
        data: [{ workspaceId: a.workspaceId, runId: null, providerId: call.providerId, model: call.model, units: call.units as Prisma.InputJsonValue, cost: call.costUsd, latencyMs: call.latencyMs, idempotencyKey: sha(`playbook-summary:${clientId}:${pb.version}:${call.holdId ?? Date.now()}`) }],
        skipDuplicates: true,
      });
      if (call.holdId) await this.budget.settle(tx, (e) => alerts.push(e), call.holdId, call.costUsd, u.count > 0);
    });
    alerts.forEach((e) => this.realtime.workspace(a.workspaceId, e));
    let parsed;
    try { parsed = insightSummaryPrompt.schema.safeParse(JSON.parse(call.data)); } catch { parsed = { success: false as const }; }
    if (!parsed.success) throw new AppError(502, 'DEPENDENCY_UNAVAILABLE', 'The model returned an unusable summary. Try again.');
    const invented = inventedNumbers(input, parsed.data);
    if (invented.length) throw new AppError(502, 'DEPENDENCY_UNAVAILABLE', `The summary used numbers that are not in the playbook (${invented.slice(0, 3).join(', ')}), so it was not saved. Try again.`);
    const view = await this.learning.saveSummary(a, clientId, pb.version, {
      text: parsed.data.summary, bullets: parsed.data.bullets, skill: insightSummaryPrompt.version, providerId: call.providerId, simulated: call.simulated,
    });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'playbook.summary', targetType: 'client', targetId: clientId, after: { version: pb.version, skill: insightSummaryPrompt.version, providerId: call.providerId }, ip: a.ip });
    return view;
  }
}
