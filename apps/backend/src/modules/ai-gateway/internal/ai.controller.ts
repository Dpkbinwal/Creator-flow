import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CAPABILITIES, PRESET_ROUTES, providerDef, PutBudgetsBody, PutProviderOverrideBody, PutRoutesBody, SetKeyBody, SimFaultBody, UsageQuery, type AiRoutesView } from '@cf/shared';
import { aiSimulation, localGpu } from '../../../platform/config';
import { AppError, Errors } from '../../../platform/errors';
import { parse } from '../../../platform/http';
import { PrismaService } from '../../../platform/platform.module';
import { RealtimePublisher } from '../../../platform/realtime';
import { AuditService } from '../../audit/public';
import { AuthContext, CurrentAuth, Roles } from '../../auth/public';
import { BudgetService } from './budget.service';
import { AiGatewayService } from './gateway.service';
import { BreakerService, KeysService, month, OverridesService, RoutesService, SimulationService } from './state.services';

const bad = (message: string) => new AppError(400, 'VALIDATION_FAILED', message);

/** AI gateway, budgets and usage (docs/09 §2.8). Keys are write-only: no response ever contains one. */
@Controller()
export class AiController {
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

  // ───────────────────────── providers & keys ─────────────────────────

  @Get('ai/providers')
  async providers(@CurrentAuth() a: AuthContext) {
    return { items: await this.gateway.providers(a.workspaceId) };
  }

  @Put('ai/providers/:id/key')
  @Roles('admin')
  async setKey(@CurrentAuth() a: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    this.provider(id, { cloudOnly: true });
    const { key } = parse(SetKeyBody, body);
    const r = await this.keys.set(a.workspaceId, id, key, a.userId);
    await this.breaker.success(a.workspaceId, id); // a new key gets a clean slate
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'ai.key.set', targetType: 'provider', targetId: id, after: { masked: r.masked }, ip: a.ip });
    this.changed(a);
    return r;
  }

  @Delete('ai/providers/:id/key')
  @Roles('admin')
  @HttpCode(204)
  async removeKey(@CurrentAuth() a: AuthContext, @Param('id') id: string) {
    this.provider(id, { cloudOnly: true });
    if (!(await this.keys.remove(a.workspaceId, id))) throw Errors.notFound('Key');
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'ai.key.remove', targetType: 'provider', targetId: id, ip: a.ip });
    this.changed(a);
  }

  /** FR-AI-07: the workspace's own price and/or daily limit. Applies to the next estimate and call. */
  @Put('ai/providers/:id/override')
  @Roles('admin')
  async setOverride(@CurrentAuth() a: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    const def = this.provider(id);
    const b = parse(PutProviderOverrideBody, body);
    if (b.price && b.price.kind !== 'free' && b.price.kind !== def.price.kind) {
      throw bad(`${def.label} is billed ${def.price.kind === 'free' ? 'as free' : `by ${def.price.kind.replace('_', ' ')}`}; the price must keep that kind (or be free).`);
    }
    if (b.price && def.tier === 'local' && b.price.kind !== 'free') throw bad('Local engines run on this machine and are always free.');
    const before = await this.overrides.effective(a.workspaceId, id);
    await this.overrides.set(a.workspaceId, id, b, a.userId);
    const after = await this.overrides.effective(a.workspaceId, id);
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'ai.provider.override', targetType: 'provider', targetId: id, before: { price: before?.price, rpd: before?.limits.rpd ?? null }, after: { price: after?.price, rpd: after?.limits.rpd ?? null }, ip: a.ip });
    this.changed(a);
    return { price: after!.price, limits: after!.limits };
  }

  @Delete('ai/providers/:id/override')
  @Roles('admin')
  @HttpCode(204)
  async removeOverride(@CurrentAuth() a: AuthContext, @Param('id') id: string) {
    this.provider(id);
    if (!(await this.overrides.remove(a.workspaceId, id))) throw Errors.notFound('Override');
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'ai.provider.override_reset', targetType: 'provider', targetId: id, ip: a.ip });
    this.changed(a);
  }

  @Post('ai/providers/:id/test')
  @Roles('admin')
  @HttpCode(200)
  async test(@CurrentAuth() a: AuthContext, @Param('id') id: string) {
    this.provider(id);
    return this.gateway.testKey(a.workspaceId, id);
  }

  @Put('ai/providers/:id/simulation')
  @Roles('admin')
  async simulate(@CurrentAuth() a: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    if (!aiSimulation) throw Errors.notFound('Simulation lab');
    this.provider(id);
    const { fault } = parse(SimFaultBody, body);
    await this.sim.set(a.workspaceId, id, fault);
    if (fault === 'none') await this.breaker.success(a.workspaceId, id);
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'ai.simulation.set', targetType: 'provider', targetId: id, after: { fault }, ip: a.ip });
    this.changed(a);
    return (await this.gateway.providers(a.workspaceId)).find((p) => p.id === id);
  }

  // ───────────────────────── routes ─────────────────────────

  private async routesView(ws: string): Promise<AiRoutesView> {
    const { preset, routes } = await this.routes.all(ws);
    return { preset, simulation: aiSimulation, machine: { gpu: localGpu }, routes };
  }

  @Get('ai/routes')
  routesGet(@CurrentAuth() a: AuthContext) {
    return this.routesView(a.workspaceId);
  }

  @Put('ai/routes')
  @Roles('admin')
  async routesPut(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    const input = parse(PutRoutesBody, body);
    const before = await this.routesView(a.workspaceId);
    if ('preset' in input) {
      if (input.preset === 'all_local' && !localGpu) {
        throw new AppError(409, 'PRESET_UNAVAILABLE', 'All Local needs an NVIDIA GPU for images, video and text, and this machine has none. Use Hybrid.');
      }
      await this.prisma.$transaction([
        this.prisma.workspace.update({ where: { id: a.workspaceId }, data: { defaultRunMode: input.preset, version: { increment: 1 } } }),
        this.prisma.aiRoute.deleteMany({ where: { workspaceId: a.workspaceId } }),
      ]);
    } else {
      for (const r of input.routes) {
        const wrong = r.order.filter((id) => !providerDef(id)!.capabilities.includes(r.capability));
        if (wrong.length) throw bad(`${wrong.join(', ')} cannot do ${r.capability}.`);
        if (new Set(r.order).size !== r.order.length) throw bad('A provider appears twice in one route.');
      }
      // A route identical to the preset's default is stored as "no custom row", so it reads as not customized.
      const d = PRESET_ROUTES[before.preset];
      const same = (r: (typeof input.routes)[number]) => r.mode === d[r.capability].mode && r.order.join() === d[r.capability].order.join();
      await this.prisma.$transaction(
        input.routes.map((r) =>
          same(r) ? this.prisma.aiRoute.deleteMany({ where: { workspaceId: a.workspaceId, capability: r.capability } }) : this.prisma.aiRoute.upsert({
            where: { workspaceId_capability: { workspaceId: a.workspaceId, capability: r.capability } },
            create: { workspaceId: a.workspaceId, capability: r.capability, mode: r.mode, providerIds: r.order },
            update: { mode: r.mode, providerIds: r.order },
          }),
        ),
      );
    }
    const after = await this.routesView(a.workspaceId);
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'ai.routes.update', targetType: 'workspace', targetId: a.workspaceId, before: before.routes, after: input, ip: a.ip });
    this.changed(a);
    return after;
  }

  // ───────────────────────── budgets & usage ─────────────────────────

  @Get('budgets')
  @Roles('admin')
  budgets(@CurrentAuth() a: AuthContext) {
    return this.budget.view(a.workspaceId);
  }

  @Put('budgets')
  @Roles('admin')
  async budgetsPut(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    const input = parse(PutBudgetsBody, body);
    const before = await this.budget.view(a.workspaceId);
    const m = month();
    if (input.clientCaps?.length) {
      const ids = input.clientCaps.map((c) => c.clientId);
      const found = await this.prisma.client.count({ where: { id: { in: ids }, workspaceId: a.workspaceId } });
      if (found !== new Set(ids).size) throw Errors.notFound('Client');
    }
    await this.prisma.$transaction(async (tx) => {
      if (input.workspaceMonthlyCap !== undefined || input.runCap !== undefined) {
        await tx.workspace.update({ where: { id: a.workspaceId }, data: { aiMonthlyCap: input.workspaceMonthlyCap, aiRunCap: input.runCap, version: { increment: 1 } } });
      }
      if (input.workspaceMonthlyCap !== undefined) await this.applyCap(tx, 'workspace', a.workspaceId, m, input.workspaceMonthlyCap);
      for (const c of input.clientCaps ?? []) {
        await tx.client.update({ where: { id: c.clientId }, data: { aiMonthlyCap: c.cap, version: { increment: 1 } } });
        await this.applyCap(tx, 'client', c.clientId, m, c.cap);
      }
    });
    const after = await this.budget.view(a.workspaceId);
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'budget.update', targetType: 'workspace', targetId: a.workspaceId, before: { workspace: before.workspace.cap, runCap: before.runCap }, after: input, ip: a.ip });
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

  @Get('usage')
  @Roles('admin')
  usage(@CurrentAuth() a: AuthContext, @Query() q: unknown) {
    const { groupBy, month: m } = parse(UsageQuery, q);
    return this.budget.usage(a.workspaceId, groupBy, m);
  }

  @Get('ai/capabilities')
  capabilities() {
    return { items: CAPABILITIES };
  }
}
