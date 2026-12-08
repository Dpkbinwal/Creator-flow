// G5 (docs/22), NFR-PRV-03 retention: temp frames 24 h; failed intermediate assets 30 days; client export zips
// 30 days; audit log 2 years (logs: 30 days by container log rotation, docker-compose.prod.yml).
//
// - Temp: render scratch files older than 24 h (also purged earlier when the disk runs low, CH-13).
// - Failed intermediates: files made by runs that failed or were cancelled more than 30 days ago, and that NOTHING
//   else references: every column named *asset_id in the live schema is checked (final renders, approvals, scenes,
//   voice tracks, uploads, logos, exports…), so a column added later is respected without changes here.
// - Exports: client offboarding zips 30 days after they were made (they hold the client's personal data).
// - Audit: rows older than 2 years, through the trigger's retention switch (migration 0029); the database itself
//   refuses to delete anything younger.
// Runs on worker processes every RETENTION_TICK_MS; tests call runOnce() directly.
import { Inject, Injectable, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { config, renderWorkDir, runsWorker } from '../../../platform/config';
import { dropMonthsBefore } from '../../../platform/partitions';
import { PeriodicJobs } from '../../../platform/scheduler';
import { purgeTemp } from '../../../platform/disk';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { MediaService } from '../../media/public';

const DAY = 86_400_000;
/** Intermediate kinds a failed run leaves behind (never renders, uploads or exports). */
const INTERMEDIATE = ['image', 'clip', 'motion_html', 'preview', 'thumbnail', 'audio', 'timings'];

export interface RetentionResult { tempFiles: number; failedAssets: number; exports: number; auditRows: number; objects: number }

@Injectable()
export class RetentionService implements OnApplicationBootstrap, OnModuleDestroy {
  @Inject(PeriodicJobs) private readonly periodic!: PeriodicJobs;
  private timer?: NodeJS.Timeout;
  private running = false;
  private refCols: { table: string; column: string }[] | null = null;

  constructor(private readonly prisma: PrismaService, private readonly media: MediaService) {}

  onApplicationBootstrap() {
    if (!runsWorker || config.NODE_ENV === 'test') return;
    this.periodic.every('retention.tick', config.RETENTION_TICK_MS, () => this.tick());
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const r = await this.runOnce();
      if (Object.values(r).some((n) => n > 0)) logger.info(r, 'retention pass');
    } catch (e) {
      logger.warn({ err: (e as Error).message }, 'retention pass failed');
    } finally {
      this.running = false;
    }
  }

  /** Every column that points at a media asset (except media_assets' own id). */
  private async assetRefs() {
    this.refCols ??= (await this.prisma.$queryRaw<{ table_name: string; column_name: string }[]>`
      SELECT c.table_name, c.column_name FROM information_schema.columns c
      JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.table_schema = current_schema() AND c.column_name LIKE '%asset_id' AND c.table_name <> 'media_assets'`).map((r) => ({ table: r.table_name, column: r.column_name }));
    return this.refCols;
  }

  async runOnce(now = new Date()): Promise<RetentionResult> {
    const tempFiles = await purgeTemp(renderWorkDir, config.RETENTION_TEMP_HOURS * 3600_000).catch(() => 0);

    // Failed / cancelled runs' leftovers that nothing references.
    const refs = await this.assetRefs();
    const notReferenced = refs.map((r) => `NOT EXISTS (SELECT 1 FROM "${r.table}" x WHERE x."${r.column}" = a.id)`).join(' AND ');
    const failedCutoff = new Date(now.getTime() - config.RETENTION_FAILED_DAYS * DAY);
    const failed = await this.prisma.$queryRawUnsafe<{ id: string; workspace_id: string; storage_key: string }[]>(
      `SELECT a.id, a.workspace_id, a.storage_key FROM media_assets a
       JOIN workflow_runs r ON r.id = a.run_id
       WHERE r.status IN ('failed', 'cancelled') AND COALESCE(r.finished_at, r.updated_at) < $1
         AND a.kind = ANY($2::text[]) ${notReferenced ? `AND ${notReferenced}` : ''}
       LIMIT 5000`, failedCutoff, INTERMEDIATE);

    // Client export zips older than 30 days (the request row stays; its download goes away).
    const exportCutoff = new Date(now.getTime() - config.RETENTION_EXPORT_DAYS * DAY);
    const exports = await this.prisma.mediaAsset.findMany({ where: { kind: 'export', createdAt: { lt: exportCutoff } }, select: { id: true, workspaceId: true, storageKey: true }, take: 500 });

    let objects = 0;
    const gone = [...failed.map((f) => ({ id: f.id, workspaceId: f.workspace_id, storageKey: f.storage_key })), ...exports];
    if (gone.length) {
      await this.prisma.$transaction(async (tx) => {
        if (exports.length) await tx.clientOffboarding.updateMany({ where: { exportAssetId: { in: exports.map((e) => e.id) } }, data: { exportAssetId: null } });
        await tx.mediaAsset.deleteMany({ where: { id: { in: gone.map((g) => g.id) } } });
      });
      const byWs = new Map<string, string[]>();
      for (const g of gone) byWs.set(g.workspaceId, [...(byWs.get(g.workspaceId) ?? []), g.storageKey]);
      for (const [ws, keys] of byWs) objects += await this.media.deleteUnreferencedObjects(ws, keys);
    }

    // Audit rows past the retention period (the trigger refuses anything younger, whatever this code asks).
    // docs/29 §4.3: once audit_logs is partitioned, whole expired months are dropped (no row-by-row delete).
    await dropMonthsBefore(this.prisma, 'audit_logs', new Date(now.getTime() - config.RETENTION_AUDIT_DAYS * DAY));
    const auditRows = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL cf.audit_retention = 'on'`);
      return tx.$executeRawUnsafe(`DELETE FROM audit_logs WHERE at < $1`, new Date(now.getTime() - config.RETENTION_AUDIT_DAYS * DAY));
    });

    return { tempFiles, failedAssets: failed.length, exports: exports.length, auditRows, objects };
  }
}
