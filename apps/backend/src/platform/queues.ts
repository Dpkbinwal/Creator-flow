import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { config } from './config';
import { addGauges } from './metrics';

/** Queue lanes (docs/06 §6, docs/29 §4.1). `system` carries the periodic singleton jobs (platform/scheduler.ts). */
// `interactive`: AI work a person is waiting for (platform/interactive.ts), never behind bulk pipeline work.
export const QUEUES = ['orchestration', 'render', 'ai-cloud', 'system', 'interactive'] as const;
export type QueueName = (typeof QUEUES)[number];

/** BullMQ needs maxRetriesPerRequest: null so blocking commands survive Redis restarts (CH-04). */
export const bullRedis = () => {
  const r = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  r.on('error', () => {});
  return r;
};

export const channel = {
  run: (runId: string) => `${config.QUEUE_PREFIX}:rt:run:${runId}`,
  workspace: (wsId: string) => `${config.QUEUE_PREFIX}:rt:ws:${wsId}`,
  realtimePattern: `${config.QUEUE_PREFIX}:rt:*`,
  command: (runId: string) => `${config.QUEUE_PREFIX}:cmd:${runId}`,
  commandPattern: `${config.QUEUE_PREFIX}:cmd:*`,
};

@Injectable()
export class QueueService implements OnModuleDestroy {
  private readonly connection = bullRedis();
  private readonly queues = new Map<QueueName, Queue>();
  private readonly dropGauges: () => void;

  constructor() {
    // docs/29 §4.4: queue depth and the age of the oldest waiting job per lane (autoscale workers on age, not CPU).
    this.dropGauges = addGauges(async () => {
      const depth = ['# HELP cf_queue_jobs Jobs per queue and state', '# TYPE cf_queue_jobs gauge'];
      const age = ['# HELP cf_queue_oldest_waiting_seconds Age of the oldest waiting job', '# TYPE cf_queue_oldest_waiting_seconds gauge'];
      for (const name of QUEUES) {
        const q = this.queue(name);
        const c = await q.getJobCounts('waiting', 'paused', 'active', 'delayed', 'failed');
        for (const [state, n] of Object.entries(c)) depth.push(`cf_queue_jobs{queue="${name}",state="${state}"} ${n}`);
        const [oldest] = await q.getJobs(['wait', 'paused'], 0, 0, true);
        age.push(`cf_queue_oldest_waiting_seconds{queue="${name}"} ${oldest ? Math.max(0, (Date.now() - oldest.timestamp) / 1000) : 0}`);
      }
      return [...depth, ...age].join('\n');
    });
  }

  queue(name: QueueName): Queue {
    let q = this.queues.get(name);
    if (!q) {
      q = new Queue(name, { connection: this.connection, prefix: config.QUEUE_PREFIX });
      q.on('error', () => {});
      this.queues.set(name, q);
    }
    return q;
  }

  all() {
    return QUEUES.map((n) => this.queue(n));
  }

  async onModuleDestroy() {
    this.dropGauges();
    await Promise.all([...this.queues.values()].map((q) => q.close().catch(() => {})));
    this.connection.disconnect();
  }
}
