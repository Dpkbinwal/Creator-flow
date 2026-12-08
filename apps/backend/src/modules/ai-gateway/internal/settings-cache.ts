// docs/29 §5.3 Capability Registry: cache a workspace's AI settings (routes, price/limit overrides, provider keys)
// instead of reading them from Postgres on every provider call (about 15 round trips per call before).
//
// Each process keeps the settings in memory per workspace. A Redis counter per workspace (the "generation") is bumped
// on every change; a cached entry is trusted for FRESH_MS, then re-validated with one GET of that counter, and
// reloaded when the counter moved or MAX_AGE_MS passed. The process that made the change drops its own entry at once,
// so the API that saved a key sees it on the next request; other processes (workers) see it within FRESH_MS.
// Losing Redis only costs the cache: every read then goes to Postgres.
import { Injectable } from '@nestjs/common';
import { config } from '../../../platform/config';
import { RedisService } from '../../../platform/platform.module';

export const FRESH_MS = 3_000;
export const MAX_AGE_MS = 60_000;
const MAX_WORKSPACES = 2_000;

interface Entry<T> { value: Promise<T>; gen: string; checkedAt: number; loadedAt: number }

export interface CacheStats { hits: number; validations: number; loads: number; invalidations: number }

@Injectable()
export class SettingsCache {
  private readonly entries = new Map<string, Entry<unknown>>();
  readonly stats: CacheStats = { hits: 0, validations: 0, loads: 0, invalidations: 0 };
  /**
   * Off in tests by default: many specs change keys and routes straight in the database and expect the next call to
   * see it. The cache's own spec turns it on.
   */
  enabled = config.NODE_ENV !== 'test';

  constructor(private readonly redis: RedisService) {}

  private genKey = (ws: string) => [config.QUEUE_PREFIX, 'ai', 'gen', ws].join(':');

  private async gen(ws: string): Promise<string | null> {
    return ((await this.redis.get(this.genKey(ws)).catch(() => null)) as string | null) ?? '0';
  }

  /** The cached value for (workspace, part), loading it when missing, stale or invalidated. */
  async get<T>(ws: string, part: string, load: () => Promise<T>): Promise<T> {
    if (!this.enabled) return load();
    const key = `${ws}:${part}`;
    const now = Date.now();
    const e = this.entries.get(key) as Entry<T> | undefined;
    if (e && now - e.loadedAt < MAX_AGE_MS) {
      if (now - e.checkedAt < FRESH_MS) { this.stats.hits++; return e.value; }
      this.stats.validations++;
      const g = await this.gen(ws);
      if (g !== null && g === e.gen) { e.checkedAt = Date.now(); return e.value; }
    }
    this.stats.loads++;
    const gen = (await this.gen(ws)) ?? 'x';
    const value = load();
    const entry: Entry<T> = { value, gen, checkedAt: now, loadedAt: now };
    this.entries.set(key, entry);
    value.catch(() => { if (this.entries.get(key) === entry) this.entries.delete(key); }); // never cache a failure
    if (this.entries.size > MAX_WORKSPACES * 4) this.entries.delete(this.entries.keys().next().value!); // oldest first
    return value;
  }

  /** After a change: drop this process's entries for the workspace and tell the other processes. */
  async invalidate(ws: string): Promise<void> {
    this.stats.invalidations++;
    for (const key of [...this.entries.keys()]) if (key.startsWith(`${ws}:`)) this.entries.delete(key);
    await this.redis.incr(this.genKey(ws)).catch(() => undefined);
    await this.redis.expire(this.genKey(ws), 7 * 86_400).catch(() => undefined);
  }

  /** Tests and the workspace purge. */
  clear(): void {
    this.entries.clear();
  }
}
