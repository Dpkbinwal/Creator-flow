// docs/29 §4.3: pruning of high-churn operational tables, so they stay small at 10k videos a month. Each table has its
// own retention; deletes run in small batches (by ctid) so no long lock is taken. Billing-relevant rows (ai_usage,
// invoices, payments) and the audit log (2 years, RetentionService) are NOT pruned here.
import { Inject, Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { INTEL_ITEM_DAYS, OPPORTUNITY_WINDOW_DAYS } from '@cf/shared';
import { config } from '../../../platform/config';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { dropMonthsBefore, ensureFuture, PARTITIONED } from '../../../platform/partitions';
import { PeriodicJobs } from '../../../platform/scheduler';

const DAY = 86_400_000;
const BATCH = 5_000;
const MAX_BATCHES = 40; // ≤ 200k rows per table per pass; the next pass continues

export type PruneResult = Record<string, number>;

@Injectable()
export class PruneService implements OnApplicationBootstrap {
  @Inject(PeriodicJobs) private readonly periodic!: PeriodicJobs;
  constructor(private readonly prisma: PrismaService) {}

  onApplicationBootstrap() {
    if (config.NODE_ENV === 'test') return; // tests call runOnce() directly
    this.periodic.every('ops.prune', config.PRUNE_TICK_MS, () => this.runOnce());
    // docs/29 §4.3: keep next months' partitions ready on partitioned tables (no-op until a table is converted).
    this.periodic.every('ops.partitions', 6 * 3_600_000, () => this.partitionMaintenance());
  }

  /** Tops up future monthly partitions of every partitioned table. Returns the partitions made. */
  async partitionMaintenance(now = new Date()): Promise<string[]> {
    const made: string[] = [];
    for (const p of PARTITIONED) {
      try {
        made.push(...(await ensureFuture(this.prisma, p.table, now)));
      } catch (e) {
        logger.warn({ table: p.table, err: (e as Error).message }, 'could not add future partitions');
      }
    }
    if (made.length) logger.info({ made }, 'future partitions added');
    return made;
  }

  /** The rules, oldest-first cut-offs relative to `now`. Table and column names are constants (no user input). */
  private rules(now: Date): { table: string; where: string; before: Date }[] {
    const ago = (days: number) => new Date(now.getTime() - days * DAY);
    return [
      // A row the reconciler may still need (its step or task is in flight) is kept: it proves the job was relayed.
      { table: 'outbox_events', where: `sent_at IS NOT NULL AND sent_at < $1
          AND NOT EXISTS (SELECT 1 FROM workflow_steps w WHERE w.job_id = outbox_events.id AND w.status IN ('queued', 'running', 'failed_retryable'))
          AND NOT EXISTS (SELECT 1 FROM step_tasks t WHERE t.job_id = outbox_events.id AND t.status IN ('queued', 'running', 'failed_retryable'))`, before: ago(config.PRUNE_OUTBOX_DAYS) },
      { table: 'sessions', where: 'expires_at < $1', before: ago(1) },
      { table: 'checkout_sessions', where: 'expires_at < $1', before: ago(7) },
      { table: 'step_events', where: 'at < $1', before: ago(config.PRUNE_STEP_EVENTS_DAYS) },
      { table: 'outbound_messages', where: 'created_at < $1', before: ago(config.PRUNE_MESSAGES_DAYS) },
      { table: 'sim_platform_posts', where: 'created_at < $1', before: ago(config.PRUNE_SIM_POSTS_DAYS) },
      { table: 'webhook_deliveries', where: "status <> 'pending' AND created_at < $1", before: ago(config.PRUNE_MESSAGES_DAYS) },
      { table: 'oauth_tokens', where: 'expires_at < $1', before: ago(1) },
      { table: 'oauth_codes', where: 'expires_at < $1', before: ago(1) },
      // docs/29 §8: fetched articles (chunks go with them) older than the intel window; opportunities nobody decided on.
      { table: 'intel_items', where: "fetched_at < $1 AND url NOT LIKE 'upload://%'", before: ago(INTEL_ITEM_DAYS) }, // uploaded documents stay until removed
      { table: 'intel_opportunities', where: "status = 'new' AND last_seen_at < $1", before: ago(OPPORTUNITY_WINDOW_DAYS * 2) },
    ];
  }

  async runOnce(now = new Date()): Promise<PruneResult> {
    const out: PruneResult = {};
    for (const r of this.rules(now)) {
      let total = 0;
      try {
        // docs/29 §4.3: on a partitioned table whole expired months go by DROP first (instant); rows go one by one only
        // inside the month that straddles the cut-off.
        if (PARTITIONED.some((p) => p.table === r.table)) {
          const dropped = await dropMonthsBefore(this.prisma, r.table, r.before);
          if (dropped.length) logger.info({ table: r.table, dropped }, 'expired partitions dropped');
        }
        for (let i = 0; i < MAX_BATCHES; i++) {
          // (tableoid, ctid): a ctid alone is not unique across partitions, and would delete other months' rows.
          const n = await this.prisma.$executeRawUnsafe(
            `DELETE FROM "${r.table}" WHERE (tableoid, ctid) IN (SELECT tableoid, ctid FROM "${r.table}" WHERE ${r.where} LIMIT ${BATCH})`, r.before);
          total += n;
          if (n < BATCH) break;
        }
      } catch (e) {
        logger.warn({ table: r.table, err: (e as Error).message }, 'prune failed for one table');
      }
      out[r.table] = total;
    }
    if (Object.values(out).some((n) => n > 0)) logger.info({ pruned: out }, 'operational tables pruned');
    return out;
  }
}
