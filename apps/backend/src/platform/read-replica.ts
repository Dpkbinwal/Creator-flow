// docs/29 §4.3 growth stage: a read replica for analytics, dashboards and admin reports.
//
// DATABASE_READ_URL set → those reads go to the replica (its own small pool, DB_READ_POOL_SIZE); unset → they use the
// primary, so nothing changes on a single-database install. Only reads that tolerate a few seconds of replication lag
// belong here (charts, totals, admin lists). Anything a person just wrote and expects to see, anything inside a
// transaction, and every write stays on the primary PrismaService.
//
// If the replica is down or too far behind (REPLICA_MAX_LAG_S), reads fall back to the primary instead of failing or
// showing stale numbers; the fallback is counted (cf_db_reads_total{target="primary_fallback"}).
import type { OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { config } from './config';
import { logger } from './logger';
import { addGauges } from './metrics';
import type { PrismaService } from './platform.module';
import { tenantExtension } from './tenant';

const LAG_CHECK_MS = 10_000;

/** Provided by PlatformModule through a factory (it needs PrismaService, which lives in that file). */
export class ReadReplica implements OnModuleDestroy {
  private readonly replica: PrismaClient | null;
  private lagS: number | null = null;
  private checkedAt = 0;
  private healthy = true;
  private checking: Promise<void> | null = null;
  readonly reads = { replica: 0, primary: 0, primary_fallback: 0 };
  private readonly dropGauges: () => void;

  constructor(private readonly primary: PrismaService) {
    const url = config.DATABASE_READ_URL;
    this.replica = url
      ? new PrismaClient({ datasources: { db: { url: /[?&]connection_limit=/.test(url) ? url : `${url}${url.includes('?') ? '&' : '?'}connection_limit=${config.DB_READ_POOL_SIZE}` } } })
      : null;
    this.dropGauges = addGauges(async () => [
      '# HELP cf_db_reads_total Report reads by the database that served them', '# TYPE cf_db_reads_total counter',
      ...Object.entries(this.reads).map(([k, n]) => `cf_db_reads_total{target="${k}"} ${n}`),
      '# HELP cf_db_replica_lag_seconds Replication lag seen by this process (-1 = no replica)', '# TYPE cf_db_replica_lag_seconds gauge',
      `cf_db_replica_lag_seconds ${this.replica ? (this.lagS ?? -1) : -1}`,
    ].join('\n'));
  }

  /** Whether a separate replica is configured. */
  get enabled(): boolean {
    return !!this.replica;
  }

  /** Lag in seconds of the replica (null before the first check or on a primary). Cached for LAG_CHECK_MS. */
  private async check(): Promise<void> {
    if (!this.replica || Date.now() - this.checkedAt < LAG_CHECK_MS) return;
    this.checking ??= (async () => {
      try {
        const [r] = await this.replica!.$queryRawUnsafe<{ lag: number | null; standby: boolean }[]>(
          `SELECT pg_is_in_recovery() AS standby, EXTRACT(EPOCH FROM (now() - pg_last_xact_replay_timestamp()))::float8 AS lag`);
        // A standby with no replayed transaction yet reports null: treat as caught up only if it is not a standby.
        this.lagS = r?.standby ? Math.max(0, r.lag ?? 0) : 0;
        const was = this.healthy;
        this.healthy = this.lagS <= config.REPLICA_MAX_LAG_S;
        if (was !== this.healthy) logger.warn({ lagS: this.lagS }, this.healthy ? 'read replica caught up' : 'read replica too far behind: reads go to the primary');
      } catch (e) {
        if (this.healthy) logger.warn({ err: (e as Error).message }, 'read replica unreachable: reads go to the primary');
        this.healthy = false;
      } finally {
        this.checkedAt = Date.now();
        this.checking = null;
      }
    })();
    await this.checking;
  }

  /** The client for a lag-tolerant report read. */
  async client(): Promise<PrismaClient> {
    if (!this.replica) { this.reads.primary++; return this.primary; }
    await this.check();
    if (this.healthy) { this.reads.replica++; return this.replica; }
    this.reads.primary_fallback++;
    return this.primary;
  }

  /** The same, confined to one workspace (platform/tenant.ts). */
  async tenant(workspaceId: string) {
    return (await this.client()).$extends(tenantExtension(workspaceId));
  }

  /** Runs `fn` on the replica; a replica error (not a query bug) retries once on the primary. */
  async read<T>(fn: (db: PrismaClient) => Promise<T>): Promise<T> {
    const db = await this.client();
    if (db === this.primary) return fn(db);
    try {
      return await fn(db);
    } catch (e) {
      const msg = (e as Error).message ?? '';
      if (!/connect|ECONNREFUSED|terminating connection|recovery|Can't reach database|P1001|P1017/i.test(msg)) throw e;
      this.healthy = false;
      this.checkedAt = Date.now();
      this.reads.primary_fallback++;
      return fn(this.primary);
    }
  }

  async onModuleDestroy() {
    this.dropGauges();
    await this.replica?.$disconnect();
  }
}
