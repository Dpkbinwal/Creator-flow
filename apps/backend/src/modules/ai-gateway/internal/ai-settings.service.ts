import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isClaudeCode, PRESET_ROUTES, providerDef, type AiRoutesView, type ClaudeCodeModel, type ClaudeCodeView, type PutBudgetsBody, type PutProviderOverrideBody, type PutRoutesBody, type SimFault, type UsageQuery } from '@cf/shared';
import type { z } from 'zod';
import { aiSimulation, config, localGpu } from '../../../platform/config';
import { AppError, Errors } from '../../../platform/errors';
import { PrismaService } from '../../../platform/platform.module';
import { RealtimePublisher } from '../../../platform/realtime';
import { plainTx } from '../../../platform/tenant';
import { AuditService } from '../../audit/public';
import { Policy, type AuthContext } from '../../auth/public';
import { BudgetService } from './budget.service';
import { claudeCodeStatus } from './engines/claude-code';
import { AiGatewayService } from './gateway.service';
import { BreakerService, KeysService, month, OverridesService, RoutesService, SimulationService } from './state.services';

const bad = (message: string) => new AppError(400, 'VALIDATION_FAILED', message);

/**
 * docs/29 §5.2 application service for a workspace's AI settings (docs/09 §2.8): provider keys, price and limit
 * overrides, the simulation lab, routes and budgets. The one place their rules live (a route only names providers that
 * can do the capability; All Local needs a GPU; a price override keeps the provider's billing kind; client caps only
 * for this workspace's clients; audit and a realtime "ai.changed" on every change). Keys are write-only: nothing here
 * ever returns one.
 */
@Injectable()
export class AiSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimePublisher,
    private readonly gateway: AiGatewayService,
    private readonly keys: KeysService,
    private readonly routes: RoutesService,
    private readonly breaker: BreakerService,
    private readonly sim: SimulationService,
    private readonly budget: BudgetService,
    private readonly overrides: OverridesService,
  ) {}

  private provider(id: string, { cloudOnly = false } = {}) {
    const def = providerDef(id);
    if (!def) throw Errors.notFound('Provider');
    if (cloudOnly && def.tier === 'local') throw bad('Local engines run on this machine and have no API key.');
    return def;
  }
  private changed(a: AuthContext) {
    this.realtime.workspace(a.workspaceId, { type: 'ai.changed', payload: { at: new Date().toISOString() } });
  }
  private record(a: AuthContext, action: string, targetType: string, targetId: string, extra: { before?: unknown; after?: unknown } = {}) {
    return this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action, targetType, targetId, ...extra, ip: a.ip });
  }

  // ───────────────────────── providers & keys ─────────────────────────

  async providers(a: AuthContext) {
    Policy.assert(a, 'ai.read');
    return { items: await this.gateway.providers(a.workspaceId) };
  }

  async setKey(a: AuthContext, id: string, key: string) {
    Policy.assert(a, 'ai.manage');
    this.provider(id, { cloudOnly: true });
    const r = await this.keys.set(a.workspaceId, id, key, a.userId);
    await this.breaker.success(a.workspaceId, id); // a new key gets a clean slate
    await this.record(a, 'ai.key.set', 'provider', id, { after: { masked: r.masked } });
    this.changed(a);
    return r;
  }

  async removeKey(a: AuthContext, id: string): Promise<void> {
    Policy.assert(a, 'ai.manage');
    this.provider(id, { cloudOnly: true });
    if (!(await this.keys.remove(a.workspaceId, id))) throw Errors.notFound('Key');
    await this.record(a, 'ai.key.remove', 'provider', id);
    this.changed(a);
  }

  /** FR-AI-07: the workspace's own price and/or daily limit. Applies to the next estimate and call. */
  async setOverride(a: AuthContext, id: string, b: z.infer<typeof PutProviderOverrideBody>) {
    Policy.assert(a, 'ai.manage');
    const def = this.provider(id);
    if (b.price && b.price.kind !== 'free' && b.price.kind !== def.price.kind) {
      throw bad(`${def.label} is billed ${def.price.kind === 'free' ? 'as free' : `by ${def.price.kind.replace('_', ' ')}`}; the price must keep that kind (or be free).`);
    }
    if (b.price && def.tier === 'local' && b.price.kind !== 'free') throw bad('Local engines run on this machine and are always free.');
    const before = await this.overrides.effective(a.workspaceId, id);
    await this.overrides.set(a.workspaceId, id, b, a.userId);
    const after = await this.overrides.effective(a.workspaceId, id);
    await this.record(a, 'ai.provider.override', 'provider', id, { before: { price: before?.price, rpd: before?.limits.rpd ?? null }, after: { price: after?.price, rpd: after?.limits.rpd ?? null } });
    this.changed(a);
    return { price: after!.price, limits: after!.limits };
  }

  async removeOverride(a: AuthContext, id: string): Promise<void> {
    Policy.assert(a, 'ai.manage');
    this.provider(id);
    if (!(await this.overrides.remove(a.workspaceId, id))) throw Errors.notFound('Override');
    await this.record(a, 'ai.provider.override_reset', 'provider', id);
    this.changed(a);
  }

  async test(a: AuthContext, id: string) {
    Policy.assert(a, 'ai.manage');
    this.provider(id);
    return this.gateway.testKey(a.workspaceId, id);
  }

  async simulate(a: AuthContext, id: string, fault: SimFault) {
    Policy.assert(a, 'ai.manage');
    if (!aiSimulation) throw Errors.notFound('Simulation lab');
    this.provider(id);
    await this.sim.set(a.workspaceId, id, fault);
    if (fault === 'none') await this.breaker.success(a.workspaceId, id);
    await this.record(a, 'ai.simulation.set', 'provider', id, { after: { fault } });
    this.changed(a);
    return (await this.gateway.providers(a.workspaceId)).find((p) => p.id === id);
  }

  // ───────────────────────── routes ─────────────────────────

  private async routesView(ws: string): Promise<AiRoutesView> {
    const { preset, routes, claudeCode } = await this.routes.all(ws);
    return { preset, simulation: aiSimulation, machine: { gpu: localGpu }, routes, claudeCode: await this.claudeCodeView(claudeCode) };
  }

  private async claudeCodeView(model: ClaudeCodeModel | null): Promise<ClaudeCodeView> {
    const st = await claudeCodeStatus();
    const blocked = config.NODE_ENV === 'production' ? 'Claude Code runs only on a developer laptop, never in production.'
      : !st.installed ? `${st.reason ?? 'Claude Code is not installed on this machine'}. Install it, run \`claude\` once to sign in, then try again.`
      : null;
    return { model, installed: st.installed, version: st.version, blocked };
  }

  /**
   * AI models → Claude Code: on (with a model) or off. When on, writing, Motion scenes and pictures go to the signed-in
   * `claude` CLI on this machine first (billed to that person's subscription); the rest of each route stays as the fallback.
   */
  async putClaudeCode(a: AuthContext, model: ClaudeCodeModel | null): Promise<AiRoutesView> {
    Policy.assert(a, 'ai.manage');
    const before = (await this.routes.all(a.workspaceId)).claudeCode;
    if (model) {
      const view = await this.claudeCodeView(model);
      if (view.blocked) throw new AppError(409, 'CLAUDE_CODE_UNAVAILABLE', view.blocked);
    }
    if (before !== model) {
      await this.prisma.workspace.update({ where: { id: a.workspaceId }, data: { claudeCode: model, version: { increment: 1 } } });
      await this.routes.invalidate(a.workspaceId);
      await this.record(a, 'ai.claude_code.set', 'workspace', a.workspaceId, { before: { model: before }, after: { model } });
      this.changed(a);
    }
    return this.routesView(a.workspaceId);
  }

  async getRoutes(a: AuthContext): Promise<AiRoutesView> {
    Policy.assert(a, 'ai.read');
    return this.routesView(a.workspaceId);
  }

  async putRoutes(a: AuthContext, input: z.infer<typeof PutRoutesBody>): Promise<AiRoutesView> {
    Policy.assert(a, 'ai.manage');
    const before = await this.routesView(a.workspaceId);
    const db = this.prisma.tenant(a.workspaceId);
    if ('preset' in input) {
      if (input.preset === 'all_local' && !localGpu) {
        throw new AppError(409, 'PRESET_UNAVAILABLE', 'All Local needs an NVIDIA GPU for images, video and text, and this machine has none. Use Hybrid.');
      }
      await this.prisma.$transaction([
        this.prisma.workspace.update({ where: { id: a.workspaceId }, data: { defaultRunMode: input.preset, version: { increment: 1 } } }),
        this.prisma.aiRoute.deleteMany({ where: { workspaceId: a.workspaceId } }),
      ]);
    } else {
      // The Claude Code switch owns its providers' place in the routes; a saved route never holds them.
      const routesIn = input.routes.map((r) => ({ ...r, order: r.order.filter((id) => !isClaudeCode(id)) }));
      for (const r of routesIn) {
        const wrong = r.order.filter((id) => !providerDef(id)!.capabilities.includes(r.capability));
        if (wrong.length) throw bad(`${wrong.join(', ')} cannot do ${r.capability}.`);
        if (new Set(r.order).size !== r.order.length) throw bad('A provider appears twice in one route.');
      }
      // A route identical to the preset's default is stored as "no custom row", so it reads as not customized.
      const d = PRESET_ROUTES[before.preset];
      const same = (r: (typeof routesIn)[number]) => r.mode === d[r.capability].mode && r.order.join() === d[r.capability].order.join();
      await db.$transaction(async (tx) => {
        for (const r of routesIn) {
          if (same(r)) await tx.aiRoute.deleteMany({ where: { capability: r.capability } });
          else {
            await tx.aiRoute.upsert({
              where: { workspaceId_capability: { workspaceId: a.workspaceId, capability: r.capability } },
              create: { workspaceId: a.workspaceId, capability: r.capability, mode: r.mode, providerIds: r.order },
              update: { mode: r.mode, providerIds: r.order },
            });
          }
        }
      });
    }
    await this.routes.invalidate(a.workspaceId);
    const after = await this.routesView(a.workspaceId);
    await this.record(a, 'ai.routes.update', 'workspace', a.workspaceId, { before: before.routes, after: input });
    this.changed(a);
    return after;
  }

  // ───────────────────────── budgets & usage ─────────────────────────

  async budgets(a: AuthContext) {
    Policy.assert(a, 'budget.manage');
    return this.budget.view(a.workspaceId);
  }

  async putBudgets(a: AuthContext, input: z.infer<typeof PutBudgetsBody>) {
    Policy.assert(a, 'budget.manage');
    const before = await this.budget.view(a.workspaceId);
    const m = month();
    const db = this.prisma.tenant(a.workspaceId);
    if (input.clientCaps?.length) {
      const ids = input.clientCaps.map((c) => c.clientId);
      const found = await db.client.count({ where: { id: { in: ids } } });
      if (found !== new Set(ids).size) throw Errors.notFound('Client');
    }
    await db.$transaction(async (tx) => {
      if (input.workspaceMonthlyCap !== undefined || input.runCap !== undefined) {
        await tx.workspace.update({ where: { id: a.workspaceId }, data: { aiMonthlyCap: input.workspaceMonthlyCap, aiRunCap: input.runCap, version: { increment: 1 } } });
      }
      if (input.workspaceMonthlyCap !== undefined) await this.applyCap(plainTx(tx), 'workspace', a.workspaceId, m, input.workspaceMonthlyCap);
      for (const c of input.clientCaps ?? []) {
        await tx.client.update({ where: { id: c.clientId }, data: { aiMonthlyCap: c.cap, version: { increment: 1 } } });
        await this.applyCap(plainTx(tx), 'client', c.clientId, m, c.cap);
      }
    });
    const after = await this.budget.view(a.workspaceId);
    await this.record(a, 'budget.update', 'workspace', a.workspaceId, { before: { workspace: before.workspace.cap, runCap: before.runCap }, after: input });
    this.changed(a);
    return after;
  }

  /** New caps apply to the current month at once; raising a cap re-arms its 80 % / 100 % alerts. */
  private async applyCap(tx: Prisma.TransactionClient, scope: 'workspace' | 'client', scopeId: string, period: string, cap: number | null) {
    await tx.$executeRaw`
      UPDATE budgets SET cap = ${cap},
        alert_80_at  = CASE WHEN ${cap}::numeric IS NULL OR spent < ${cap}::numeric * 0.8 THEN NULL ELSE alert_80_at END,
        alert_100_at = CASE WHEN ${cap}::numeric IS NULL OR spent < ${cap}::numeric THEN NULL ELSE alert_100_at END,
        updated_at = now()
      WHERE scope = ${scope}::"BudgetScope" AND scope_id = ${scopeId}::uuid AND period = ${period}`;
  }

  async usage(a: AuthContext, q: z.infer<typeof UsageQuery>) {
    Policy.assert(a, 'budget.manage');
    return this.budget.usage(a.workspaceId, q.groupBy, q.month);
  }
}
