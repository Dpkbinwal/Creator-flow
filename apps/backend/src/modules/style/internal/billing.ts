// docs/27: style calls run outside any workflow run, so they are billed here (ai_usage row + settle the budget hold).
import { Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import type { RealtimeEvent } from '../../../platform/realtime';
import type { AiBudget, UsageCall } from '../../ai-gateway/public';

export const sha = (s: string) => createHash('sha256').update(s).digest('hex');
export const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;

/** Records one call (idempotent per key) and settles its budget hold. Realtime alerts are collected for after commit. */
export async function billCall(tx: Prisma.TransactionClient, budget: AiBudget, workspaceId: string, key: string, c: UsageCall, alerts: RealtimeEvent[]) {
  const u = await tx.aiUsage.createMany({
    data: [{ workspaceId, runId: null, providerId: c.providerId, model: c.model, units: json(c.units), cost: c.costUsd, latencyMs: c.latencyMs, idempotencyKey: sha(key) }],
    skipDuplicates: true,
  });
  if (c.holdId) await budget.settle(tx, (e) => alerts.push(e), c.holdId, c.costUsd, u.count > 0);
}
