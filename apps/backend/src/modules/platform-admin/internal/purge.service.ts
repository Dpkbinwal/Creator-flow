import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { config, runsWorker } from '../../../platform/config';
import { PeriodicJobs } from '../../../platform/scheduler';
import { logger } from '../../../platform/logger';
import { PrismaService, RedisService } from '../../../platform/platform.module';
import { AuditService } from '../../audit/public';
import { MediaService } from '../../media/public';

const DAY = 86_400_000;
/**
 * Kept after a purge: the workspace row itself (a tombstone), its subscription, invoices and credit notes (financial records) and the
 * append-only audit log. Every other table with a workspace_id is erased for that workspace.
 */
const KEEP = new Set(['workspaces', 'subscriptions', 'invoices', 'credit_notes', 'audit_logs', '_prisma_migrations']);

export interface PurgeResult { workspaceId: string; rows: Record<string, number>; files: number }

/**
 * Retention (ADR-010): a workspace deleted more than WORKSPACE_RETENTION_DAYS ago is purged: its stored files and all
 * its tenant rows are erased, children before parents (order computed from the live foreign keys, so new tables are
 * covered automatically), and the row is kept as an anonymised tombstone with purged_at. Runs on worker processes; a
 * Redis lock makes one purge per workspace at a time; a failure is logged and retried on the next tick.
 */
@Injectable()
export class PurgeService implements OnApplicationBootstrap, OnModuleDestroy {
  @Inject(PeriodicJobs) private readonly periodic!: PeriodicJobs;
  private timer?: NodeJS.Timeout;
  private running = false;
  private order: string[] | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
    private readonly media: MediaService,
  ) {}

  onApplicationBootstrap() {
    if (!runsWorker || config.NODE_ENV === 'test') return;
    this.periodic.every('purge.tick', config.PURGE_TICK_MS, () => this.tick());
    setTimeout(() => void this.periodic.run('purge.tick'), 60_000).unref?.();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try { await this.purgeDue(); } catch (e) { logger.error({ err: e }, 'workspace purge tick failed'); } finally { this.running = false; }
  }

  /** The date a deleted workspace's data will be erased. */
  static purgeAt(deletedAt: Date) { return new Date(deletedAt.getTime() + config.WORKSPACE_RETENTION_DAYS * DAY); }

  /** Purges every workspace whose retention window has ended. */
  async purgeDue(now = new Date()): Promise<PurgeResult[]> {
    const cutoff = new Date(now.getTime() - config.WORKSPACE_RETENTION_DAYS * DAY);
    const due = await this.prisma.workspace.findMany({ where: { status: 'deleted', purgedAt: null, suspendedAt: { lte: cutoff } }, select: { id: true }, take: 50 });
    const out: PurgeResult[] = [];
    for (const { id } of due) {
      try {
        const r = await this.purge(id, now);
        if (r) out.push(r);
      } catch (e) {
        logger.error({ workspaceId: id, err: (e as Error).message }, 'workspace purge failed; will retry');
      }
    }
    return out;
  }

  /** Tables holding tenant rows, children first (a table is deleted before any table it references). */
  private async deleteOrder(): Promise<string[]> {
    if (this.order) return this.order;
    const tables = (await this.prisma.$queryRaw<{ table_name: string }[]>`
      SELECT c.table_name FROM information_schema.columns c
      JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = 'public' AND c.column_name = 'workspace_id' AND t.table_type = 'BASE TABLE'
        AND NOT EXISTS (SELECT 1 FROM pg_class pc JOIN pg_namespace pn ON pn.oid = pc.relnamespace WHERE pn.nspname = 'public' AND pc.relname = c.table_name AND pc.relispartition)`).map((r) => r.table_name).filter((t) => !KEEP.has(t));
    const edges = await this.prisma.$queryRaw<{ child: string; parent: string }[]>`
      SELECT cl.relname AS child, pcl.relname AS parent FROM pg_constraint co
      JOIN pg_class cl ON cl.oid = co.conrelid JOIN pg_class pcl ON pcl.oid = co.confrelid JOIN pg_namespace n ON n.oid = cl.relnamespace
      WHERE co.contype = 'f' AND n.nspname = 'public'`;
    const remaining = new Set(tables);
    const order: string[] = [];
    while (remaining.size) {
      // Next: a table no other remaining table points at.
      const free = [...remaining].filter((t) => !edges.some((e) => e.parent === t && e.child !== t && remaining.has(e.child)));
      const pick = free.length ? free : [...remaining]; // a cycle: delete the rest together and let the FKs decide
      for (const t of pick) { order.push(t); remaining.delete(t); }
    }
    this.order = order;
    return order;
  }

  /** Erases one deleted workspace now (also used by tests). Returns null if it is not deleted / already purged. */
  async purge(workspaceId: string, now = new Date()): Promise<PurgeResult | null> {
    const ws = await this.prisma.workspace.findUnique({ where: { id: workspaceId }, select: { status: true, purgedAt: true, name: true } });
    if (!ws || ws.status !== 'deleted' || ws.purgedAt) return null;
    const lock = `cf:purge:${workspaceId}`;
    if ((await this.redis.set(lock, '1', 'EX', 3600, 'NX')) !== 'OK') return null;
    try {
      const files = await this.media.deleteWorkspaceObjects(workspaceId); // files first: a DB failure retries both
      const order = await this.deleteOrder();
      const rows: Record<string, number> = {};
      await this.prisma.$transaction(async (tx) => {
        for (const t of order) {
          if (!/^[a-z_][a-z0-9_]*$/.test(t)) continue; // table names come from the catalog; never interpolate anything else
          const n = await tx.$executeRawUnsafe(`DELETE FROM "${t}" WHERE workspace_id = $1::uuid`, workspaceId);
          if (n) rows[t] = n;
        }
        await tx.workspace.update({
          where: { id: workspaceId },
          data: { name: `Deleted workspace ${workspaceId.slice(0, 8)}`, purgedAt: now, notificationSettings: Prisma.DbNull, limitOverrides: Prisma.DbNull, version: { increment: 1 } },
        });
        await this.audit.record({ workspaceId, actorKind: 'system', action: 'platform.workspace_purged', targetType: 'workspace', targetId: workspaceId, before: { name: ws.name }, after: { rows, files, retentionDays: config.WORKSPACE_RETENTION_DAYS } }, tx);
      }, { timeout: 120_000, maxWait: 10_000 });
      logger.info({ workspaceId, rows, files }, 'workspace purged');
      return { workspaceId, rows, files };
    } finally {
      await this.redis.del(lock).catch(() => {});
    }
  }
}
