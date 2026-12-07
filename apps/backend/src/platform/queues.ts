import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { config } from './config';

/** Queue lanes (docs/06 §6, docs/29 §4.1). `system` carries the periodic singleton jobs (platform/scheduler.ts). */
export const QUEUES = ['orchestration', 'render', 'ai-cloud', 'system'] as const;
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
    await Promise.all([...this.queues.values()].map((q) => q.close().catch(() => {})));
    this.connection.disconnect();
  }
}
