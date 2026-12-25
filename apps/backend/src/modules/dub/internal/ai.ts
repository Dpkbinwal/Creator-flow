import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { StepError } from '@cf/shared';
import { AppError } from '../../../platform/errors';
import { PrismaService } from '../../../platform/platform.module';
import { RealtimePublisher, type RealtimeEvent } from '../../../platform/realtime';
import { AiBudget, AiGateway, GateRequired, type CallScope } from '../../ai-gateway/public';
import type { Prompt } from './prompts';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/**
 * docs/38 §3.4: one JSON prompt (translate, shorten, back-translate) through the AI gateway outside any run: routed, budget-held, billed as an
 * ai_usage row of the workspace, parsed against the prompt's schema. Always called on a worker, never in a request.
 */
@Injectable()
export class DubAi {
  constructor(private readonly prisma: PrismaService, private readonly gateway: AiGateway, private readonly budget: AiBudget, private readonly realtime: RealtimePublisher) {}

  async json<I, O>(workspaceId: string, prompt: Prompt<I, O>, input: I, label: string, key: string): Promise<{ value: O; providerId: string; simulated: boolean }> {
    const scope: CallScope = { workspaceId, runId: null, node: 'script', attempt: 1, label };
    let call;
    try {
      call = await this.gateway.call<string>(scope, 'text', {
        kind: 'text', promptId: prompt.id, promptVersion: prompt.version, system: prompt.system, user: prompt.render(input),
        maxOutTokens: prompt.maxOutTokens, simulate: () => JSON.stringify(prompt.simulate(input)),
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
        data: [{ workspaceId, runId: null, providerId: call.providerId, model: call.model, units: call.units as Prisma.InputJsonValue, cost: call.costUsd, latencyMs: call.latencyMs, idempotencyKey: sha(`${prompt.id}:${key}:${call.holdId ?? Date.now()}`) }],
        skipDuplicates: true,
      });
      if (call.holdId) await this.budget.settle(tx, (e) => alerts.push(e), call.holdId, call.costUsd, u.count > 0);
    });
    alerts.forEach((e) => this.realtime.workspace(workspaceId, e));
    let parsed;
    try { parsed = prompt.schema.safeParse(JSON.parse(call.data)); } catch { parsed = { success: false as const }; }
    if (!parsed.success) throw new AppError(502, 'DEPENDENCY_UNAVAILABLE', 'The model returned an unusable answer. Try again.');
    return { value: parsed.data, providerId: call.providerId, simulated: call.simulated };
  }
}
