import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { DelayedError, Queue, Worker } from 'bullmq';
import type Redis from 'ioredis';
import { randomBytes } from 'crypto';
import { config, servesQueue } from './config';
import { logger } from './logger';
import { metrics } from './metrics';
import { bullRedis } from './queues';

/** BullMQ queue that carries every singleton periodic job (docs/29 §4.2). */
export const SYSTEM_QUEUE = 'system';
/** How many times a tick is handed to another process before it counts as having no handler. */
const HANDOFFS = 20;

/**
 * One scheduler for every periodic job (docs/29 §4.2). `every(name, ms, fn)` replaces a per-process `setInterval`:
 *
 * - `SCHEDULER=bullmq` (default): a BullMQ Job Scheduler on the `system` queue emits ONE job per tick across all worker
 *   replicas, so three workers do not send three backups, three alert emails or three renewal charges. Every worker
 *   upserts every scheduler at boot (idempotent), so a Redis wipe heals on the next start. Jobs show in Bull Board.
 * - `SCHEDULER=local`: the old in-process timer, for a single-process setup without Redis persistence.
 *
 * Either way a run never overlaps itself: a Redis lease (`cf:periodic:<name>`) is held while it runs, and a tick that
 * finds the lease taken is skipped. Only worker processes that serve the `system` queue (WORKER_QUEUES) run them.
 */
@Injectable()
export class PeriodicJobs implements OnModuleDestroy {
  private readonly handlers = new Map<string, { everyMs: number; fn: () => Promise<unknown> }>();
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly conns: Redis[] = [];
  private lockConn?: Redis;
  private queue?: Queue;
  private worker?: Worker;
  private closed = false;

  /** Names registered in this process (for health and tests). */
  names() { return [...this.handlers.keys()]; }

  every(name: string, everyMs: number, fn: () => Promise<unknown>) {
    if (!servesQueue(SYSTEM_QUEUE) || this.closed) return;
    this.handlers.set(name, { everyMs, fn });
    if (config.SCHEDULER === 'local') {
      this.timers.push(setInterval(() => void this.run(name), everyMs));
      return;
    }
    const q = this.ensure();
    // Like setInterval, the first run is one interval after registration: BullMQ fires an `every` scheduler at once,
    // so the worker skips iteration 1 (jobs that must run at boot say so with run()). A scheduler that already exists with the same interval is left alone, so restarts do not keep pushing
    // a 6-hour job into the future; a Redis wipe or a new interval (re)creates it.
    void (async () => {
      const existing = await q.getJobScheduler(name);
      if (existing && Number(existing.every) === everyMs) return;
      await q.upsertJobScheduler(name, { every: everyMs }, { name, opts: { removeOnComplete: 50, removeOnFail: 50 } });
    })().catch((e) => logger.warn({ job: name, err: (e as Error).message }, 'could not register periodic job'));
  }

  /** Runs a registered job now in this process (still under its lease). Returns false when it was skipped. */
  async run(name: string): Promise<boolean> {
    const h = this.handlers.get(name);
    if (!h || this.closed) return false;
    const key = `${config.QUEUE_PREFIX}:periodic:${name}`;
    const token = randomBytes(8).toString('hex');
    const lease = Math.max(60_000, h.everyMs * 3);
    const redis = this.lock();
    let held = false;
    try {
      held = (await redis.set(key, token, 'PX', lease, 'NX')) === 'OK';
    } catch {
      held = true; // Redis is down: run anyway (the jobs are idempotent); the BullMQ path cannot reach here without Redis
    }
    if (!held) { metrics.periodic.inc({ job: name, outcome: 'skipped' }); return false; }
    try {
      await h.fn();
      metrics.periodic.inc({ job: name, outcome: 'ran' });
    } catch (e) {
      metrics.periodic.inc({ job: name, outcome: 'failed' });
      logger.warn({ job: name, err: (e as Error).message }, 'periodic job failed');
    } finally {
      await redis.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", 1, key, token).catch(() => 0);
    }
    return true;
  }

  private lock() {
    if (!this.lockConn) { this.lockConn = bullRedis(); this.conns.push(this.lockConn); }
    return this.lockConn;
  }

  private ensure(): Queue {
    if (this.queue) return this.queue;
    const conn = () => { const c = bullRedis(); this.conns.push(c); return c; };
    this.queue = new Queue(SYSTEM_QUEUE, { connection: conn(), prefix: config.QUEUE_PREFIX });
    this.queue.on('error', () => {});
    this.worker = new Worker(SYSTEM_QUEUE, async (job, token) => {
      if ((job.opts.repeat?.count ?? 2) <= 1) return { ran: false, first: true };
      // A process that does not know this job (a rolling deploy that adds one, or a process with fewer modules) hands
      // the tick back so a process that does can run it, instead of swallowing it. After HANDOFFS tries nobody does.
      if (!this.handlers.has(job.name) && token) {
        const hops = Number((job.data as { hops?: number } | undefined)?.hops ?? 0);
        if (hops < HANDOFFS) {
          await job.updateData({ ...(job.data ?? {}), hops: hops + 1 });
          await job.moveToDelayed(Date.now() + 100, token);
          throw new DelayedError();
        }
        logger.warn({ job: job.name }, 'periodic job has no handler in any process that took it');
        return { ran: false, orphan: true };
      }
      return { ran: await this.run(job.name) };
    }, {
      connection: conn(), prefix: config.QUEUE_PREFIX, concurrency: config.SYSTEM_CONCURRENCY,
    });
    this.worker.on('error', (e) => logger.warn({ err: e.message }, 'system queue worker error'));
    return this.queue;
  }

  async onModuleDestroy() {
    this.closed = true;
    this.timers.forEach(clearInterval);
    await this.worker?.close().catch(() => {});
    await this.queue?.close().catch(() => {});
    this.conns.forEach((c) => c.disconnect());
  }
}
