import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { NODE_CAPABILITY, providerDef, type BudgetsView, type NodeId, type UsageView } from '@cf/shared';
import { config } from '../../../platform/config';
import { PrismaService } from '../../../platform/platform.module';
import type { RealtimeEvent } from '../../../platform/realtime';
import { month, round6 } from './state.services';

type Tx = Prisma.TransactionClient;
type Emit = (e: RealtimeEvent) => void;
const num = (d: Prisma.Decimal | number | string | null | undefined) => (d === null || d === undefined ? 0 : Number(d));

export interface HoldScope { workspaceId: string; projectId: string; runId: string | null; stepId: string | null; taskId?: string | null; providerId: string }
export type Reserve = { ok: true; holdId: string } | { ok: false; scope: 'workspace' | 'client' | 'run'; cap: number; spent: number; held: number };

const SCOPE_WORDS = { workspace: 'monthly workspace budget', client: "client's monthly budget", run: 'per-run budget' } as const;

/**
 * Budgets (FR-BUD-01..04, docs/08 budgets + budget_reservations). Reserve before a paid call with the budget rows
 * locked, so parallel scenes can't overshoot (TC-BUD-02); settle with the actual cost in the same transaction that
 * writes ai_usage; release on failure; release stale holds from the reconciler (TC-BUD-03).
 */
@Injectable()
export class BudgetService {
  constructor(private readonly prisma: PrismaService) {}

  /** Caps that apply: workspace monthly, client monthly (if set), and per run (project cap or workspace default) for pipeline calls. */
  private async caps(workspaceId: string, projectId: string, runId: string | null) {
    const rows = await this.prisma.$queryRaw<{ ws_cap: Prisma.Decimal; run_cap: Prisma.Decimal; project_cap: Prisma.Decimal | null; client_id: string; client_cap: Prisma.Decimal | null }[]>`
      SELECT w.ai_monthly_cap AS ws_cap, w.ai_run_cap AS run_cap, p.budget_cap AS project_cap, c.id AS client_id, c.ai_monthly_cap AS client_cap
      FROM projects p JOIN clients c ON c.id = p.client_id JOIN workspaces w ON w.id = p.workspace_id
      WHERE p.id = ${projectId}::uuid AND p.workspace_id = ${workspaceId}::uuid`;
    const r = rows[0];
    if (!r) throw new Error(`project ${projectId} not found for budget`);
    const m = month();
    const scopes: { scope: 'workspace' | 'client' | 'run'; scopeId: string; period: string; cap: number | null }[] = [
      { scope: 'workspace', scopeId: workspaceId, period: m, cap: num(r.ws_cap) },
    ];
    if (r.client_cap !== null) scopes.push({ scope: 'client', scopeId: r.client_id, period: m, cap: num(r.client_cap) });
    if (runId) scopes.push({ scope: 'run', scopeId: runId, period: 'run', cap: r.project_cap !== null ? num(r.project_cap) : num(r.run_cap) });
    return scopes;
  }

  /**
   * Every path that changes budget rows locks them first with this, in id order. One global lock order means
   * reservations, settlements and releases running in parallel can never deadlock each other.
   */
  private async lock(tx: Tx, ids: string[]) {
    return tx.$queryRaw<{ id: string; scope: 'workspace' | 'client' | 'run'; cap: Prisma.Decimal | null; spent: Prisma.Decimal; held: Prisma.Decimal }[]>`
      SELECT id, scope::text AS scope, cap, spent, held FROM budgets WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
  }

  async reserve(h: HoldScope, estimate: number): Promise<Reserve> {
    const scopes = await this.caps(h.workspaceId, h.projectId, h.runId);
    // Make sure the rows exist, outside the locking transaction (DO NOTHING takes no lock on an existing row).
    for (const s of scopes) {
      await this.prisma.$executeRaw`
        INSERT INTO budgets (id, workspace_id, scope, scope_id, period, cap, updated_at)
        VALUES (${randomUUID()}::uuid, ${h.workspaceId}::uuid, ${s.scope}::"BudgetScope", ${s.scopeId}::uuid, ${s.period}, ${s.cap}, now())
        ON CONFLICT (scope, scope_id, period) DO NOTHING`;
    }
    const keyed = await this.prisma.budget.findMany({
      where: { OR: scopes.map((s) => ({ scope: s.scope, scopeId: s.scopeId, period: s.period })) },
      select: { id: true, scope: true },
    });
    const ids = keyed.map((k) => k.id);
    const capOf = new Map(keyed.map((k) => [k.id, scopes.find((s) => s.scope === k.scope)!.cap]));
    return this.prisma.$transaction(async (tx) => {
      const rows = await this.lock(tx, ids);
      for (const r of rows) {
        const cap = capOf.get(r.id) ?? null; // the current setting wins over the stored copy
        if (cap !== (r.cap === null ? null : num(r.cap))) await tx.$executeRaw`UPDATE budgets SET cap = ${cap}, updated_at = now() WHERE id = ${r.id}::uuid`;
        if (cap === null) continue;
        if (num(r.spent) + num(r.held) + estimate > cap + 1e-9) {
          return { ok: false as const, scope: r.scope, cap, spent: num(r.spent), held: num(r.held) };
        }
      }
      await tx.$executeRaw`UPDATE budgets SET held = held + ${estimate}, updated_at = now() WHERE id = ANY(${ids}::uuid[])`;
      const hold = await tx.budgetHold.create({
        data: { workspaceId: h.workspaceId, runId: h.runId, stepId: h.stepId, taskId: h.taskId ?? null, providerId: h.providerId, budgetIds: ids, estimate },
      });
      return { ok: true as const, holdId: hold.id };
    });
  }

  static blockedMessage(b: Extract<Reserve, { ok: false }>, estimate: number) {
    return `The ${SCOPE_WORDS[b.scope]} ($${b.cap.toFixed(2)}) would be exceeded: $${(b.spent + b.held).toFixed(2)} used or reserved, this call needs ~$${estimate.toFixed(2)}.`;
  }

  /**
   * Inside the caller's transaction: the hold becomes the actual charge (or is dropped if this call was a duplicate
   * and ai_usage already had it). Emits 80 % / 100 % alerts once each (TC-BUD-04).
   */
  async settle(tx: Tx, emit: Emit, holdId: string, actual: number, charged: boolean) {
    const amount = charged ? round6(actual) : 0;
    const settled = await tx.$queryRaw<{ budget_ids: string[]; estimate: Prisma.Decimal }[]>`
      UPDATE budget_holds SET status = 'settled', actual = ${amount}, closed_at = now()
      WHERE id = ${holdId}::uuid AND status = 'held' RETURNING budget_ids, estimate`;
    let ids: string[];
    if (settled.length) {
      ids = settled[0].budget_ids;
      await this.lock(tx, ids);
      await tx.$executeRaw`UPDATE budgets SET held = GREATEST(held - ${num(settled[0].estimate)}, 0), spent = spent + ${amount}, updated_at = now() WHERE id = ANY(${ids}::uuid[])`;
    } else {
      // Already released (stale reaper ran while the call was still going): still record a real charge.
      const late = await tx.$queryRaw<{ budget_ids: string[] }[]>`
        UPDATE budget_holds SET status = 'settled', actual = ${amount}, closed_at = now() WHERE id = ${holdId}::uuid AND status = 'released' RETURNING budget_ids`;
      if (!late.length) return;
      ids = late[0].budget_ids;
      await this.lock(tx, ids);
      if (amount) await tx.$executeRaw`UPDATE budgets SET spent = spent + ${amount}, updated_at = now() WHERE id = ANY(${ids}::uuid[])`;
    }
    await this.thresholds(tx, emit, ids);
  }

  private async thresholds(tx: Tx, emit: Emit, ids: string[]) {
    const rows = await tx.$queryRaw<{ id: string; workspace_id: string; scope: string; scope_id: string; cap: Prisma.Decimal; spent: Prisma.Decimal }[]>`
      SELECT id, workspace_id, scope::text AS scope, scope_id, cap, spent FROM budgets WHERE id = ANY(${ids}::uuid[]) AND cap > 0 AND scope <> 'run'`;
    for (const b of rows) {
      const pct = num(b.spent) / num(b.cap);
      for (const level of [80, 100] as const) {
        if (pct * 100 < level) continue;
        const col = level === 80 ? Prisma.sql`alert_80_at` : Prisma.sql`alert_100_at`;
        const hit = await tx.$executeRaw`UPDATE budgets SET ${col} = now() WHERE id = ${b.id}::uuid AND ${col} IS NULL`;
        if (!hit) continue;
        const what = b.scope === 'workspace' ? 'Monthly AI budget' : "A client's monthly AI budget";
        const message = `${what} is at ${level}%: $${num(b.spent).toFixed(2)} of $${num(b.cap).toFixed(2)}.${level === 100 ? ' Paid AI calls now wait until the budget is raised.' : ''}`;
        await tx.alert.createMany({ data: [{ workspaceId: b.workspace_id, kind: `budget.${level}`, message, payload: { budgetId: b.id, scope: b.scope, scopeId: b.scope_id, level }, dedupeKey: `budget:${b.id}:${level}` }], skipDuplicates: true });
        // The bell and toasts listen for alert.raised (docs/35 G20), same shape as AlertsService.raise.
        emit({ type: 'alert.raised', payload: { alertId: `budget:${b.id}:${level}`, kind: level === 100 ? 'budget_100' : 'budget_80', severity: level === 100 ? 'high' : 'medium', title: level === 100 ? 'Budget reached' : 'Budget 80%', at: new Date().toISOString() } });
      }
    }
  }

  /** Returns the hold's money to the budget (call failed or was abandoned). Idempotent. */
  async release(holdId: string) {
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.$queryRaw<{ budget_ids: string[]; estimate: Prisma.Decimal }[]>`
        UPDATE budget_holds SET status = 'released', closed_at = now() WHERE id = ${holdId}::uuid AND status = 'held' RETURNING budget_ids, estimate`;
      if (!r.length) return;
      await this.lock(tx, r[0].budget_ids);
      await tx.$executeRaw`UPDATE budgets SET held = GREATEST(held - ${num(r[0].estimate)}, 0), updated_at = now() WHERE id = ANY(${r[0].budget_ids}::uuid[])`;
    });
  }

  /** Holds left behind by a crash (nothing running for them any more) — released by the reconciler. */
  async releaseStale(): Promise<number> {
    const cutoff = new Date(Date.now() - config.HOLD_TTL_MS);
    const stale = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT h.id FROM budget_holds h
      LEFT JOIN step_tasks t ON t.id = h.task_id
      LEFT JOIN workflow_steps s ON s.id = h.step_id
      WHERE h.status = 'held' AND h.created_at < ${cutoff}
        AND COALESCE(t.status::text, s.status::text, 'gone') <> 'running'
      LIMIT 200`;
    for (const s of stale) await this.release(s.id);
    return stale.length;
  }

  // ───────────────────────── views ─────────────────────────

  async view(workspaceId: string): Promise<BudgetsView> {
    const m = month();
    const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { aiMonthlyCap: true, aiRunCap: true } });
    const row = await this.prisma.budget.findUnique({ where: { scope_scopeId_period: { scope: 'workspace', scopeId: workspaceId, period: m } } });
    const clients = await this.prisma.client.findMany({ where: { workspaceId, archivedAt: null }, select: { id: true, name: true, aiMonthlyCap: true }, orderBy: { name: 'asc' } });
    const spentByClient = new Map(
      (await this.prisma.$queryRaw<{ client_id: string; cost: Prisma.Decimal }[]>`
        SELECT p.client_id, SUM(u.cost) AS cost FROM ai_usage u JOIN workflow_runs r ON r.id = u.run_id JOIN projects p ON p.id = r.project_id
        WHERE u.workspace_id = ${workspaceId}::uuid AND to_char(u.at AT TIME ZONE 'UTC', 'YYYY-MM') = ${m} GROUP BY p.client_id`).map((r) => [r.client_id, num(r.cost)]),
    );
    const alerts = await this.prisma.alert.findMany({ where: { workspaceId }, orderBy: { at: 'desc' }, take: 10 });
    return {
      month: m,
      workspace: { cap: num(ws.aiMonthlyCap), spent: round6(num(row?.spent)), held: round6(num(row?.held)) },
      runCap: num(ws.aiRunCap),
      clients: clients.map((c) => ({ clientId: c.id, name: c.name, cap: c.aiMonthlyCap === null ? null : num(c.aiMonthlyCap), spent: round6(spentByClient.get(c.id) ?? 0) })),
      alerts: alerts.map((a) => ({ id: a.id, kind: a.kind, message: a.message, at: a.at.toISOString() })),
    };
  }

  async usage(workspaceId: string, groupBy: UsageView['groupBy'], m = month()): Promise<UsageView> {
    const rows = await this.prisma.$queryRaw<{ provider_id: string; node: string | null; client: string | null; day: string; calls: bigint; cost: Prisma.Decimal }[]>`
      SELECT u.provider_id, s.node, c.name AS client, to_char(u.at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, COUNT(*) AS calls, SUM(u.cost) AS cost
      FROM ai_usage u
      LEFT JOIN workflow_steps s ON s.id = u.step_id
      LEFT JOIN workflow_runs r ON r.id = u.run_id
      LEFT JOIN projects p ON p.id = r.project_id
      LEFT JOIN clients c ON c.id = p.client_id
      WHERE u.workspace_id = ${workspaceId}::uuid AND to_char(u.at AT TIME ZONE 'UTC', 'YYYY-MM') = ${m}
      GROUP BY 1, 2, 3, 4`;
    const groups = new Map<string, { label: string; calls: number; cost: number }>();
    for (const r of rows) {
      const cap = r.node ? NODE_CAPABILITY[r.node as NodeId] : null;
      const [key, label] =
        groupBy === 'provider' ? [r.provider_id, providerDef(r.provider_id)?.label ?? (r.provider_id === 'internal' ? 'Internal steps (no AI)' : r.provider_id === 'fake' ? 'Phase 2 simulator (before routing)' : r.provider_id)]
        : groupBy === 'capability' ? [cap ?? 'internal', cap ?? 'Internal steps (no AI)']
        : groupBy === 'client' ? [r.client ?? '—', r.client ?? 'No client']
        : [r.day, r.day];
      const g = groups.get(key) ?? { label, calls: 0, cost: 0 };
      g.calls += Number(r.calls);
      g.cost += num(r.cost);
      groups.set(key, g);
    }
    const out = [...groups.entries()].map(([key, g]) => ({ key, label: g.label, calls: g.calls, cost: round6(g.cost) }));
    out.sort((a, b) => (groupBy === 'day' ? a.key.localeCompare(b.key) : b.cost - a.cost || b.calls - a.calls));
    return { month: m, groupBy, rows: out, total: { calls: out.reduce((s, r) => s + r.calls, 0), cost: round6(out.reduce((s, r) => s + r.cost, 0)) } };
  }
}
