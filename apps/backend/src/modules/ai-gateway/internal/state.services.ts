// Small stateful pieces of the gateway: keys (Postgres, encrypted), routes (Postgres), circuit breakers and
// simulation faults (Redis, rebuildable), daily quotas (Postgres, survives a Redis wipe).
import { Injectable } from '@nestjs/common';
import { CAPABILITIES, keySiblings, maskKey, PRESET_ROUTES, PROVIDERS, providerDef, withClaudeCode, type AiRouteView, type Capability, type ClaudeCodeModel, type Mode, type Preset, type Price, type ProviderDef, type SimFault } from '@cf/shared';
import { aiSimulation, config } from '../../../platform/config';
import { decryptSecret, encryptSecret } from '../../../platform/crypto';
import { PrismaService, RedisService } from '../../../platform/platform.module';
import { SettingsCache } from './settings-cache';

const k = (...parts: string[]) => [config.QUEUE_PREFIX, 'ai', ...parts].join(':');
export const today = () => new Date(new Date().toISOString().slice(0, 10));
export const month = (d = new Date()) => d.toISOString().slice(0, 7);

/** USD for `units` at `price` (docs/10 §2). */
export function costOf(price: Price, units: Record<string, number>): number {
  switch (price.kind) {
    case 'free': return 0;
    case 'tokens': return ((units.tokensIn ?? 0) * price.inPerM + (units.tokensOut ?? 0) * price.outPerM) / 1_000_000;
    case 'per_image': return (units.images ?? 0) * price.usd;
    case 'per_1k_chars': return ((units.chars ?? 0) / 1000) * price.usd;
    case 'per_second': return (units.seconds ?? 0) * price.usd;
    case 'per_minute': return (units.minutes ?? 0) * price.usd;
  }
}
export const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

// ───────────────────────── keys ─────────────────────────

export interface KeyState { configured: boolean; masked: string | null; simulated: boolean; updatedAt: Date | null; secret: string | null; /** docs/34: the workspace's own key (BYOK): it pays the vendor itself, so no credits. */ own?: boolean }

@Injectable()
export class KeysService {
  constructor(private readonly prisma: PrismaService, private readonly cache: SettingsCache) {}

  /** A dummy key is any "sim-…" key; in simulation mode a provider without a key gets an automatic one. */
  static isDummy = (key: string) => key.startsWith('sim-');

  /** docs/29 §5.3: every key of the workspace, decrypted once and cached (SettingsCache) instead of per call. */
  private rows(workspaceId: string) {
    return this.cache.get(workspaceId, 'keys', async () => {
      const rows = await this.prisma.providerKey.findMany({ where: { workspaceId } });
      return new Map(rows.map((r) => [r.providerId, { masked: r.masked, simulated: r.simulated, updatedAt: r.updatedAt, secretEnc: r.secretEnc }]));
    });
  }

  async all(workspaceId: string): Promise<Map<string, KeyState>> {
    const m = new Map<string, KeyState>();
    const rows = await this.rows(workspaceId);
    for (const [id, r] of rows) m.set(id, { configured: true, masked: r.masked, simulated: r.simulated, updatedAt: r.updatedAt, secret: null });
    // docs/34: a key stored on one provider of a key group (e.g. fal) serves the whole group.
    for (const def of PROVIDERS) {
      if (m.has(def.id) || !def.keyGroup) continue;
      const r = KeysService.groupRow(rows, def.id);
      if (r) m.set(def.id, { configured: true, masked: r.masked, simulated: r.simulated, updatedAt: r.updatedAt, secret: null });
    }
    return m;
  }

  /** The key row for `providerId`: its own, else the newest one stored on a provider of its key group. */
  private static groupRow<R extends { updatedAt: Date }>(rows: Map<string, R>, providerId: string): R | undefined {
    const own = rows.get(providerId);
    if (own) return own;
    return keySiblings(providerId).map((id) => rows.get(id)).filter((r): r is R => !!r).sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0];
  }

  async state(workspaceId: string, providerId: string): Promise<KeyState> {
    const r = KeysService.groupRow(await this.rows(workspaceId), providerId);
    if (r) return { configured: true, masked: r.masked, simulated: r.simulated, updatedAt: r.updatedAt, secret: decryptSecret(r.secretEnc), own: true };
    // docs/34: credit-billed style models run on the platform's own fal key when the workspace has none.
    if (config.FAL_KEY && providerDef(providerId)?.keyGroup === 'fal') return { configured: true, masked: maskKey(config.FAL_KEY), simulated: false, updatedAt: null, secret: config.FAL_KEY };
    return aiSimulation
      ? { configured: true, masked: 'sim-…auto', simulated: true, updatedAt: null, secret: `sim-auto-${providerId}` }
      : { configured: false, masked: null, simulated: false, updatedAt: null, secret: null };
  }

  async set(workspaceId: string, providerId: string, key: string, userId: string) {
    const masked = maskKey(key);
    const data = { secretEnc: encryptSecret(key), masked, simulated: KeysService.isDummy(key), updatedBy: userId };
    await this.prisma.providerKey.upsert({ where: { workspaceId_providerId: { workspaceId, providerId } }, create: { workspaceId, providerId, ...data }, update: data });
    await this.cache.invalidate(workspaceId);
    return { masked };
  }

  async remove(workspaceId: string, providerId: string) {
    const r = await this.prisma.providerKey.deleteMany({ where: { workspaceId, providerId } });
    await this.cache.invalidate(workspaceId);
    return r.count > 0;
  }
}

// ───────────────────────── routes ─────────────────────────

@Injectable()
export class RoutesService {
  constructor(private readonly prisma: PrismaService, private readonly cache: SettingsCache) {}

  /** Effective route per capability: the custom row if any, else the workspace preset's default. Cached (SettingsCache). */
  all(workspaceId: string): Promise<{ preset: Preset; routes: AiRouteView[]; claudeCode: ClaudeCodeModel | null }> {
    return this.cache.get(workspaceId, 'routes', () => this.load(workspaceId));
  }

  /** After the preset or a route changed. */
  invalidate(workspaceId: string) {
    return this.cache.invalidate(workspaceId);
  }

  private async load(workspaceId: string): Promise<{ preset: Preset; routes: AiRouteView[]; claudeCode: ClaudeCodeModel | null }> {
    const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { defaultRunMode: true, claudeCode: true } });
    const preset = ws.defaultRunMode as Preset;
    // AI models → Claude Code: when on, its provider goes first for writing, Motion and pictures; the switch owns it.
    const claudeCode = (ws.claudeCode as ClaudeCodeModel | null) ?? null;
    const custom = new Map((await this.prisma.aiRoute.findMany({ where: { workspaceId } })).map((r) => [r.capability, r]));
    const routes = CAPABILITIES.map((capability) => {
      const c = custom.get(capability);
      const d = PRESET_ROUTES[preset][capability];
      return c
        ? { capability, mode: c.mode as Mode, order: withClaudeCode(capability, c.providerIds.filter((id) => providerDef(id)?.capabilities.includes(capability)), !!claudeCode), customized: true }
        : { capability, mode: d.mode, order: withClaudeCode(capability, d.order, !!claudeCode), customized: false };
    });
    return { preset, routes, claudeCode };
  }

  async route(workspaceId: string, capability: Capability) {
    return (await this.all(workspaceId)).routes.find((r) => r.capability === capability)!;
  }
}

// ───────────────────────── circuit breaker (NFR-REL-06) ─────────────────────────

export type BreakerState = 'closed' | 'open' | 'half_open';

/**
 * Per workspace + provider. 5 failures in 2 min → open for the cooldown; then half-open: exactly one probe call
 * may pass (SET NX); success closes it, failure re-opens it. Redis only: losing it just closes every breaker.
 */
@Injectable()
export class BreakerService {
  constructor(private readonly redis: RedisService) {}

  private keys(ws: string, id: string) {
    return { fails: k('cb', ws, id, 'fails'), open: k('cb', ws, id, 'open'), tripped: k('cb', ws, id, 'tripped'), probe: k('cb', ws, id, 'probe') };
  }

  /**
   * docs/29 §5.3 platform-wide breaker: when the same provider fails for several workspaces within the window it is a
   * vendor outage, so the circuit opens once for every workspace instead of separately in each of them.
   */
  private globalKeys(id: string) {
    return { workspaces: k('cbg', id, 'ws'), open: k('cbg', id, 'open'), probe: k('cbg', id, 'probe') };
  }

  async globalOpen(id: string): Promise<boolean> {
    return !!(await this.redis.exists(this.globalKeys(id).open).catch(() => 0));
  }

  async state(ws: string, id: string): Promise<BreakerState> {
    const key = this.keys(ws, id);
    const [open, tripped, global] = await Promise.all([this.redis.exists(key.open), this.redis.exists(key.tripped), this.redis.exists(this.globalKeys(id).open)]).catch(() => [0, 0, 0]);
    return open || global ? 'open' : tripped ? 'half_open' : 'closed';
  }

  /** Every circuit that is open or half-open right now, with how long it has been open (Ops page, alerts). */
  async listOpen(): Promise<{ workspaceId: string; providerId: string; state: BreakerState; openForMs: number | null }[]> {
    const out: { workspaceId: string; providerId: string; state: BreakerState; openForMs: number | null }[] = [];
    try {
      let cursor = '0';
      const seen = new Set<string>();
      do {
        const [next, keys] = await this.redis.scan(cursor, 'MATCH', k('cb', '*', '*', 'tripped'), 'COUNT', 200);
        cursor = next;
        for (const key of keys) {
          const parts = key.split(':');
          const ws = parts[parts.length - 3]!, id = parts[parts.length - 2]!;
          if (seen.has(ws + id)) continue;
          seen.add(ws + id);
          const raw = Number(await this.redis.get(key));
          const since = raw > 1e12 ? raw : null;
          out.push({ workspaceId: ws, providerId: id, state: await this.state(ws, id), openForMs: since ? Date.now() - since : null });
        }
      } while (cursor !== '0');
    } catch { /* Redis down: nothing to report */ }
    return out.filter((x) => x.state !== 'closed');
  }

  /**
   * May a call go to this provider now? In half-open only the first caller gets the probe. During a platform-wide
   * outage one probe per cooldown goes through for the whole platform, and its success closes it for everyone.
   */
  async allow(ws: string, id: string): Promise<boolean> {
    if (await this.globalOpen(id)) {
      const probe = await this.redis.set(this.globalKeys(id).probe, ws, 'PX', config.BREAKER_COOLDOWN_MS, 'NX').catch(() => null);
      return probe === 'OK';
    }
    const s = await this.state(ws, id);
    if (s === 'closed') return true;
    if (s === 'open') return false;
    const got = await this.redis.set(this.keys(ws, id).probe, '1', 'PX', config.BREAKER_COOLDOWN_MS, 'NX').catch(() => 'OK');
    return got === 'OK';
  }

  async success(ws: string, id: string) {
    const key = this.keys(ws, id);
    const g = this.globalKeys(id);
    await this.redis.del(key.fails, key.tripped, key.probe, key.open, g.open, g.probe, g.workspaces).catch(() => {});
  }

  /** Records a failure; returns true when this failure opened the circuit. */
  async failure(ws: string, id: string, errorClass?: string): Promise<boolean> {
    const key = this.keys(ws, id);
    // A rejected key or a workspace's own quota is that workspace's problem, never evidence of an outage.
    if (!errorClass || !['AuthError', 'QuotaError', 'PermanentError', 'BadOutputError'].includes(errorClass)) await this.globalFailure(ws, id);
    try {
      const now = Date.now();
      const wasTripped = await this.redis.exists(key.tripped);
      const [, , [, count]] = (await this.redis
        .multi()
        .zadd(key.fails, now, `${now}-${Math.random()}`)
        .zremrangebyscore(key.fails, 0, now - config.BREAKER_WINDOW_MS)
        .zcard(key.fails)
        .pexpire(key.fails, config.BREAKER_WINDOW_MS)
        .exec()) as [unknown, unknown, [unknown, number], unknown];
      if (wasTripped || count >= config.BREAKER_THRESHOLD) {
        await this.redis
          .multi()
          .set(key.open, '1', 'PX', config.BREAKER_COOLDOWN_MS)
          .set(key.tripped, String(Date.now()), 'PX', config.BREAKER_COOLDOWN_MS * 10)
          .del(key.probe)
          .exec();
        return true;
      }
    } catch {
      /* Redis down: breakers are best effort */
    }
    return false;
  }

  private async globalFailure(ws: string, id: string) {
    const g = this.globalKeys(id);
    try {
      const now = Date.now();
      const res = (await this.redis.multi()
        .zadd(g.workspaces, now, ws)
        .zremrangebyscore(g.workspaces, 0, now - config.BREAKER_WINDOW_MS)
        .zcard(g.workspaces)
        .pexpire(g.workspaces, config.BREAKER_WINDOW_MS)
        .exec()) as [unknown, unknown, [unknown, number], unknown];
      const n = res[2][1];
      if (n >= config.BREAKER_GLOBAL_WORKSPACES) await this.redis.set(g.open, String(now), 'PX', config.BREAKER_COOLDOWN_MS);
    } catch { /* Redis down: breakers are best effort */ }
  }

  async lastLatency(ws: string, id: string) {
    const v = await this.redis.get(k('lat', ws, id)).catch(() => null);
    return v ? Number(v) : null;
  }
  async setLatency(ws: string, id: string, ms: number) {
    await this.redis.set(k('lat', ws, id), String(ms), 'EX', 86_400).catch(() => {});
  }
}

// ───────────────────────── quotas ─────────────────────────

@Injectable()
export class QuotaService {
  constructor(private readonly prisma: PrismaService) {}

  async usedToday(ws: string): Promise<Map<string, number>> {
    const rows = await this.prisma.providerQuota.findMany({ where: { workspaceId: ws, day: today() } });
    return new Map(rows.map((r) => [r.providerId, r.used]));
  }

  /** `def` is the EFFECTIVE provider (OverridesService.apply): a workspace can change the daily limit (FR-AI-07). */
  async exhausted(ws: string, def: ProviderDef): Promise<boolean> {
    const rpd = def.limits.rpd;
    if (rpd === undefined) return false;
    const r = await this.prisma.providerQuota.findUnique({ where: { workspaceId_providerId_day: { workspaceId: ws, providerId: def.id, day: today() } } });
    return (r?.used ?? 0) >= rpd;
  }

  async count(ws: string, def: ProviderDef) {
    if (def.limits.rpd === undefined) return;
    await this.prisma.$executeRaw`
      INSERT INTO provider_quotas (workspace_id, provider_id, day, used) VALUES (${ws}::uuid, ${def.id}, ${today()}::date, 1)
      ON CONFLICT (workspace_id, provider_id, day) DO UPDATE SET used = provider_quotas.used + 1`;
  }
}

// ───────────────────────── price and limit overrides (FR-AI-07) ─────────────────────────

export interface ProviderOverrideState { price: Price | null; rpd: number | null; hasRpd: boolean; updatedAt: Date }

/** The catalog is code (packages/shared ai.ts); a workspace may set its own price and daily limit per provider. */
@Injectable()
export class OverridesService {
  constructor(private readonly prisma: PrismaService, private readonly cache: SettingsCache) {}

  all(ws: string): Promise<Map<string, ProviderOverrideState>> {
    return this.cache.get(ws, 'overrides', async () => {
      const rows = await this.prisma.providerOverride.findMany({ where: { workspaceId: ws } });
      return new Map(rows.map((r) => [r.providerId, { price: (r.price as Price | null) ?? null, rpd: r.rpd, hasRpd: r.hasRpd, updatedAt: r.updatedAt }]));
    });
  }

  /** The catalog entry with the workspace's overrides applied (a copy; the catalog is never mutated). */
  static apply(def: ProviderDef, o: ProviderOverrideState | undefined): ProviderDef {
    if (!o) return def;
    const limits = { ...def.limits };
    if (o.hasRpd) { if (o.rpd === null) delete limits.rpd; else limits.rpd = o.rpd; }
    return { ...def, price: o.price ?? def.price, limits };
  }

  async effective(ws: string, id: string): Promise<ProviderDef | undefined> {
    const def = providerDef(id);
    if (!def) return undefined;
    return OverridesService.apply(def, (await this.all(ws)).get(id));
  }

  async set(ws: string, id: string, body: { price?: Price; rpd?: number | null }, userId: string) {
    const data = {
      ...(body.price !== undefined ? { price: body.price as object } : {}),
      ...(body.rpd !== undefined ? { rpd: body.rpd, hasRpd: true } : {}),
      updatedBy: userId,
    };
    const r = await this.prisma.providerOverride.upsert({ where: { workspaceId_providerId: { workspaceId: ws, providerId: id } }, create: { workspaceId: ws, providerId: id, ...data }, update: data });
    await this.cache.invalidate(ws);
    return r;
  }

  async remove(ws: string, id: string): Promise<boolean> {
    const n = (await this.prisma.providerOverride.deleteMany({ where: { workspaceId: ws, providerId: id } })).count;
    await this.cache.invalidate(ws);
    return n > 0;
  }
}

// ───────────────────────── simulation lab ─────────────────────────

@Injectable()
export class SimulationService {
  constructor(private readonly redis: RedisService) {}

  async fault(ws: string, id: string): Promise<SimFault> {
    if (!aiSimulation) return 'none';
    return ((await this.redis.get(k('sim', ws, id)).catch(() => null)) as SimFault | null) ?? 'none';
  }
  async faults(ws: string, ids: string[]): Promise<Map<string, SimFault>> {
    if (!aiSimulation || !ids.length) return new Map();
    const vals = await this.redis.mget(ids.map((id) => k('sim', ws, id))).catch(() => ids.map(() => null));
    return new Map(ids.map((id, i) => [id, (vals[i] as SimFault | null) ?? 'none']));
  }
  async set(ws: string, id: string, fault: SimFault) {
    if (fault === 'none') await this.redis.del(k('sim', ws, id));
    else await this.redis.set(k('sim', ws, id), fault, 'EX', 7 * 86_400); // a forgotten fault clears itself
  }
}
